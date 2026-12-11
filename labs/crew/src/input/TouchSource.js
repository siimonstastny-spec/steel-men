// STEEL MEN: Crew - touch input source (landscape, multi-touch via pointer events with pointerId).
//   Move half (left; right when leftHanded): floating joystick created under the finger - Y = throttle, X = leg turn,
//     a strong forward drag (beyond radius x sprintOverreach) = sprint.
//   Aim half: drag = torso aim (sensitivity settings.controls.touchSens).
//   Fire = double tap + hold: the move half (leg joystick) fires the LEFT arm, the aim half (torso drag) the RIGHT arm.
//   The first touch only steers; a quick second tap on the same side (TOUCH_FIRE: window + max distance, the first touch
//   must have been a short tap) steers AND fires that arm until the finger is lifted. The joystick then simply starts
//   under the second touch. (Mirrored layout: the joystick is on the right but still fires the left arm.)
//   Optional big fire buttons (settings.controls.touchFireButtons, layout.fireButtons): hold = fire, dragging the
//   held button aims too. Small buttons: centre torso, pause.
//   [C60] Service context button (layout.service): hit-tested and drawn only while setServiceButton(true) (the HUD
//   offers the service: own mech in the zone with something to repair, or servicing). Press = service held + latch.
//   While servicing the joystick and fire gestures still send their actions - the simulation ignores movement and the
//   triggers then and lets turning through, so nothing here has to be blocked.
// Zones come from controlLayout.js (they sit over the cockpit levers). The visuals are drawn by TouchControlsView,
// which reads `this.view`.

import { ActionState } from './ActionState.js';
import { inCircle } from './controlLayout.js';
import { TOUCH_FIRE } from '../config.js';

const ROLE = Object.freeze({ NONE: 0, MOVE: 1, AIM: 2, FIRE_LEFT: 3, FIRE_RIGHT: 4, CENTER: 5, PAUSE: 6, SERVICE: 7 });
const MAX_POINTERS = 10;
const ARM = Object.freeze({ NONE: 0, LEFT: 1, RIGHT: 2 });

export class TouchSource {
  /**
   * @param {{ element: HTMLElement, layout: object, controls: object, radPerPx: number, onFirstTouch?: () => void,
   *           onTap?: (x: number, y: number) => void }} opts
   *   onTap: a short, nearly still touch on either half that fired nothing (x, y = local CSS px; block C4 tap-to-lock)
   */
  constructor({ element, layout, controls, radPerPx, onFirstTouch = null, onTap = null }) {
    this.element = element;
    this.onTap = onTap;
    this.layout = layout;
    this.controls = controls;
    this.radPerPx = radPerPx;
    this.onFirstTouch = onFirstTouch;
    this.state = new ActionState();
    this.enabled = true;
    this.originX = 0;
    this.originY = 0;
    this.slots = [];
    for (let i = 0; i < MAX_POINTERS; i++) {
      // t0 = event time of the touch start, moved2 = largest squared travel from the start, arm = the arm this touch fires
      this.slots.push({ id: -1, role: ROLE.NONE, x: 0, y: 0, ox: 0, oy: 0, t0: 0, moved2: 0, arm: ARM.NONE });
    }
    // last short tap per side (move half / aim half), waiting for its double tap
    this.tapMove = { valid: false, t: 0, x: 0, y: 0 };
    this.tapAim = { valid: false, t: 0, x: 0, y: 0 };
    // read by TouchControlsView (no allocation per frame); doubleTapFired stays true once the gesture was used
    this.view = {
      joystick: false, baseX: 0, baseY: 0, knobX: 0, knobY: 0, sprint: false,
      fireLeft: false, fireRight: false, center: false, pause: false, doubleTapFired: false,
      serviceAvail: false, service: false,   // [C60] context button offered / held
    };
    this.serviceButton = false;   // [C60] setServiceButton

    this.onDown = (e) => this.handleDown(e);
    this.onMove = (e) => this.handleMove(e);
    this.onUp = (e) => this.handleUp(e);
    element.addEventListener('pointerdown', this.onDown);
    element.addEventListener('pointermove', this.onMove);
    element.addEventListener('pointerup', this.onUp);
    element.addEventListener('pointercancel', this.onUp);
    element.addEventListener('lostpointercapture', this.onUp);
  }

  static isTouch(e) { return e.pointerType === 'touch' || e.pointerType === 'pen'; }

  slotOf(id) {
    for (let i = 0; i < MAX_POINTERS; i++) if (this.slots[i].id === id) return this.slots[i];
    return null;
  }

  freeSlot() {
    for (let i = 0; i < MAX_POINTERS; i++) if (this.slots[i].id === -1) return this.slots[i];
    return null;
  }

  hasRole(role) {
    for (let i = 0; i < MAX_POINTERS; i++) if (this.slots[i].id !== -1 && this.slots[i].role === role) return true;
    return false;
  }

  /** Re-reads the element's page position (call on resize; events then need no layout query) */
  updateOrigin() {
    const r = this.element.getBoundingClientRect();
    this.originX = r.left;
    this.originY = r.top;
  }

  localXY(e, out) {
    out.x = e.clientX - this.originX;
    out.y = e.clientY - this.originY;
  }

  handleDown(e) {
    if (!TouchSource.isTouch(e)) return;
    e.preventDefault();   // no page scroll / zoom, no compatibility mouse events
    this.onFirstTouch?.();
    const slot = this.freeSlot();
    if (!slot) return;
    this.localXY(e, slot);
    const L = this.layout;
    const x = slot.x, y = slot.y;
    let role = ROLE.NONE;
    if (inCircle(L.pause, x, y, L.buttonHitScale)) role = ROLE.PAUSE;
    else if (!this.enabled) role = ROLE.NONE;
    else if (L.fireButtons && inCircle(L.fireLeft, x, y, L.buttonHitScale)) role = ROLE.FIRE_LEFT;
    else if (L.fireButtons && inCircle(L.fireRight, x, y, L.buttonHitScale)) role = ROLE.FIRE_RIGHT;
    else if (this.serviceButton && L.service && inCircle(L.service, x, y, L.buttonHitScale)) role = ROLE.SERVICE;   // [C60]
    else if (inCircle(L.centerTorso, x, y, L.buttonHitScale)) role = ROLE.CENTER;
    else if (y >= L.topDeadBand) {
      const moveSide = L.moveOnLeft ? x < L.splitX : x >= L.splitX;
      if (moveSide) role = this.hasRole(ROLE.MOVE) ? ROLE.NONE : ROLE.MOVE;
      else role = ROLE.AIM;
    }
    if (role === ROLE.NONE) return;
    slot.id = e.pointerId;
    slot.role = role;
    slot.ox = x; slot.oy = y;
    slot.t0 = e.timeStamp;
    slot.moved2 = 0;
    slot.arm = ARM.NONE;
    // double tap + hold: a second quick tap on the same side of a short first tap fires (move half = left arm)
    if (role === ROLE.MOVE || role === ROLE.AIM) {
      const tap = role === ROLE.MOVE ? this.tapMove : this.tapAim;
      if (tap.valid) {
        tap.valid = false;
        const dx = x - tap.x, dy = y - tap.y;
        const maxD = TOUCH_FIRE.doubleTapMaxDistU * L.u;
        if (e.timeStamp - tap.t <= TOUCH_FIRE.doubleTapWindowMs && dx * dx + dy * dy <= maxD * maxD) {
          slot.arm = role === ROLE.MOVE ? ARM.LEFT : ARM.RIGHT;
        }
      }
    } else if (role === ROLE.FIRE_LEFT) slot.arm = ARM.LEFT;
    else if (role === ROLE.FIRE_RIGHT) slot.arm = ARM.RIGHT;
    try { this.element.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
    const s = this.state;
    const v = this.view;
    switch (role) {
      case ROLE.MOVE:
        v.joystick = true; v.baseX = x; v.baseY = y; v.knobX = x; v.knobY = y; v.sprint = false;
        break;
      case ROLE.CENTER: s.centerTorso = true; v.center = true; break;
      case ROLE.PAUSE: s.pause = true; v.pause = true; break;
      case ROLE.SERVICE: s.service = true; s.servicePressed = true; v.service = true; break;   // [C60]
      default: break;
    }
    if (slot.arm !== ARM.NONE) {
      if (slot.arm === ARM.LEFT) s.fireLeftPressed = true; else s.fireRightPressed = true;
      if (role === ROLE.MOVE || role === ROLE.AIM) v.doubleTapFired = true;
      this.refreshFire();
    }
  }

  /** fire = some live touch fires that arm (double tap + hold, or a big fire button) */
  refreshFire() {
    let left = false, right = false;
    for (let i = 0; i < MAX_POINTERS; i++) {
      const sl = this.slots[i];
      if (sl.id === -1) continue;
      if (sl.arm === ARM.LEFT) left = true;
      else if (sl.arm === ARM.RIGHT) right = true;
    }
    const s = this.state, v = this.view;
    s.fireLeft = left; s.fireRight = right;
    v.fireLeft = left; v.fireRight = right;
  }

  handleMove(e) {
    if (!TouchSource.isTouch(e)) return;
    const slot = this.slotOf(e.pointerId);
    if (!slot) return;
    e.preventDefault();
    const px = slot.x, py = slot.y;
    this.localXY(e, slot);
    const mx = slot.x - slot.ox, my = slot.y - slot.oy;
    const m2 = mx * mx + my * my;
    if (m2 > slot.moved2) slot.moved2 = m2;
    if (!this.enabled) return;
    const s = this.state;
    switch (slot.role) {
      case ROLE.MOVE: this.updateJoystick(slot); break;
      case ROLE.AIM:
      case ROLE.FIRE_LEFT:
      case ROLE.FIRE_RIGHT: {
        const c = this.controls;
        s.aimYaw -= (slot.x - px) * this.radPerPx * c.touchSens;
        s.aimPitch -= (slot.y - py) * this.radPerPx * c.touchSens * (c.invertY ? -1 : 1);
        break;
      }
      default: break;
    }
  }

  updateJoystick(slot) {
    const L = this.layout;
    const r = L.joystickRadius;
    const dx = slot.x - slot.ox;
    const dy = slot.y - slot.oy;
    const s = this.state;
    let nx = dx / r;
    let ny = -dy / r;
    const len = Math.sqrt(nx * nx + ny * ny);
    s.sprint = -dy > r * L.sprintOverreach;
    if (len > 1) { nx /= len; ny /= len; }
    s.turnX = nx;
    s.moveY = ny;
    const v = this.view;
    v.knobX = slot.ox + nx * r;
    v.knobY = slot.oy - ny * r;
    v.sprint = s.sprint;
  }

  handleUp(e) {
    const slot = this.slotOf(e.pointerId);
    if (!slot) return;
    this.endSlot(slot, e.timeStamp);
  }

  /** time = event time of the release (ms), or -1 when the touch is dropped (pause, dispose: it is no tap) */
  endSlot(slot, time = -1) {
    const s = this.state;
    const v = this.view;
    switch (slot.role) {
      case ROLE.MOVE: s.moveY = 0; s.turnX = 0; s.sprint = false; v.joystick = false; v.sprint = false; break;
      case ROLE.CENTER: v.center = false; break;
      case ROLE.PAUSE: v.pause = false; break;
      case ROLE.SERVICE: s.service = false; v.service = false; break;   // [C60]
      default: break;
    }
    if (slot.role === ROLE.MOVE || slot.role === ROLE.AIM) {
      // a short, nearly still touch that did not fire is the first tap of a possible double tap
      const tap = slot.role === ROLE.MOVE ? this.tapMove : this.tapAim;
      const maxMove = TOUCH_FIRE.tapMaxMoveU * this.layout.u;
      tap.valid = slot.arm === ARM.NONE && time >= 0 && time - slot.t0 <= TOUCH_FIRE.tapMaxMs
        && slot.moved2 <= maxMove * maxMove;
      tap.t = time; tap.x = slot.ox; tap.y = slot.oy;
      if (tap.valid) this.onTap?.(slot.ox, slot.oy);   // block C4: a tap on an enemy marker locks it (Arena hit-tests)
    }
    slot.id = -1;
    slot.role = ROLE.NONE;
    slot.arm = ARM.NONE;
    this.refreshFire();
  }

  releaseAll() {
    for (let i = 0; i < MAX_POINTERS; i++) if (this.slots[i].id !== -1) this.endSlot(this.slots[i]);
    this.tapMove.valid = false;
    this.tapAim.valid = false;
  }

  setEnabled(on) {
    this.enabled = on;
    if (!on) this.releaseAll();
  }

  /**
   * [C60] Offer the service context button (call every frame, e.g. from HudDefense.serviceButton). A touch already on
   * the button keeps its role until lifted; new touches there are ordinary aim / joystick touches while it is off.
   */
  setServiceButton(on) {
    const v = on === true;
    this.serviceButton = v;
    this.view.serviceAvail = v;
  }

  dispose() {
    const el = this.element;
    el.removeEventListener('pointerdown', this.onDown);
    el.removeEventListener('pointermove', this.onMove);
    el.removeEventListener('pointerup', this.onUp);
    el.removeEventListener('pointercancel', this.onUp);
    el.removeEventListener('lostpointercapture', this.onUp);
    this.releaseAll();
  }
}
