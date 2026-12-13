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
//   [C76] Building (Defense with structures): buttons offered by setBuildUi (BuildControl decides, per frame): the build
//   toggle (open / close the bar; buildMenu), in the bar the type icons (buildSelect), rotate (buildRotate) and place
//   (buildPlace - a button, never a tap into the 3D view), out of the bar the context buttons repair (buildRepair) and
//   demolish (buildDemolish held). They are hit-tested before the joystick / aim halves, only while offered.
//   [C85] Torso / legs slot buttons (layout.aux, setAuxButtons): held + press latch of ability1 / ability2, only while
//   the slot holds something.

import { ActionState } from './ActionState.js';
import { inCircle, placeBuildTypes } from './controlLayout.js';
import { TOUCH_FIRE } from '../config.js';

const ROLE = Object.freeze({ NONE: 0, MOVE: 1, AIM: 2, FIRE_LEFT: 3, FIRE_RIGHT: 4, CENTER: 5, PAUSE: 6, SERVICE: 7,
  BUILD_TOGGLE: 8, BUILD_ROTATE: 9, BUILD_PLACE: 10, BUILD_REPAIR: 11, BUILD_DEMOLISH: 12, BUILD_TYPE: 13,   // [C76]
  AUX_TORSO: 14, AUX_LEGS: 15 });   // [C85] torso / legs slot buttons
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
      // arg = [C76] the type icon of a BUILD_TYPE touch
      this.slots.push({ id: -1, role: ROLE.NONE, x: 0, y: 0, ox: 0, oy: 0, t0: 0, moved2: 0, arm: ARM.NONE, arg: -1 });
    }
    // last short tap per side (move half / aim half), waiting for its double tap
    this.tapMove = { valid: false, t: 0, x: 0, y: 0 };
    this.tapAim = { valid: false, t: 0, x: 0, y: 0 };
    // read by TouchControlsView (no allocation per frame); doubleTapFired stays true once the gesture was used
    this.view = {
      joystick: false, baseX: 0, baseY: 0, knobX: 0, knobY: 0, sprint: false,
      fireLeft: false, fireRight: false, center: false, pause: false, doubleTapFired: false,
      serviceAvail: false, service: false,   // [C60] context button offered / held
      auxAvail: [false, false], auxHeld: [false, false],   // [C85] torso / legs slot buttons offered / held
      // [C108] the left / right fire button belongs to a shield arm (setShieldArms): TouchControlsView draws a shield icon
      // (i18n arena.touch.shield) instead of the weapon letter - the button raises the shield while held
      shieldArm: [false, false],
      // [C76] building buttons: offered (setBuildUi) and held; typeCount icons, selected = the bar's type, typeHeld = icon held
      build: { toggle: false, open: false, typeCount: 0, selected: -1, rotate: false, place: false, repair: false,
        demolish: false, placeOk: false,
        held: { toggle: false, rotate: false, place: false, repair: false, demolish: false }, typeHeld: -1 },
    };
    this.serviceButton = false;   // [C60] setServiceButton
    this.onFoot = false;          // [C94] setOnFoot: no weapons (fire buttons, centre, double tap)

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
    else if (L.fireButtons && !this.onFoot && inCircle(L.fireLeft, x, y, L.buttonHitScale)) role = ROLE.FIRE_LEFT;   // [C94] not on foot
    else if (L.fireButtons && !this.onFoot && inCircle(L.fireRight, x, y, L.buttonHitScale)) role = ROLE.FIRE_RIGHT;
    else if (this.serviceButton && L.service && inCircle(L.service, x, y, L.buttonHitScale)) role = ROLE.SERVICE;   // [C60]
    else if (this.view.auxAvail[0] && L.aux && inCircle(L.aux[0], x, y, L.buttonHitScale)) role = ROLE.AUX_TORSO;   // [C85]
    else if (this.view.auxAvail[1] && L.aux && inCircle(L.aux[1], x, y, L.buttonHitScale)) role = ROLE.AUX_LEGS;
    else if ((role = this.buildRole(x, y, slot)) !== ROLE.NONE) { /* [C76] a build button */ }
    else if (!this.onFoot && inCircle(L.centerTorso, x, y, L.buttonHitScale)) role = ROLE.CENTER;   // [C94] not on foot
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
    if ((role === ROLE.MOVE || role === ROLE.AIM) && !this.onFoot) {   // [C94] on foot: no fire gesture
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
      case ROLE.AUX_TORSO: s.ability1 = true; s.ability1Pressed = true; v.auxHeld[0] = true; break;   // [C85]
      case ROLE.AUX_LEGS: s.ability2 = true; s.ability2Pressed = true; v.auxHeld[1] = true; break;
      // [C76] building buttons: edges on the press, demolish held while the finger stays
      case ROLE.BUILD_TOGGLE: s.buildMenu = true; v.build.held.toggle = true; break;
      case ROLE.BUILD_ROTATE: s.buildRotate += 1; v.build.held.rotate = true; break;
      case ROLE.BUILD_PLACE: s.buildPlace = true; v.build.held.place = true; break;
      case ROLE.BUILD_REPAIR: s.buildRepair = true; v.build.held.repair = true; break;
      case ROLE.BUILD_DEMOLISH: s.buildDemolish = true; v.build.held.demolish = true; break;
      case ROLE.BUILD_TYPE: s.buildSelect = slot.arg; v.build.typeHeld = slot.arg; break;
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
      case ROLE.AUX_TORSO: s.ability1 = false; v.auxHeld[0] = false; break;   // [C85]
      case ROLE.AUX_LEGS: s.ability2 = false; v.auxHeld[1] = false; break;
      case ROLE.BUILD_TOGGLE: v.build.held.toggle = false; break;   // [C76]
      case ROLE.BUILD_ROTATE: v.build.held.rotate = false; break;
      case ROLE.BUILD_PLACE: v.build.held.place = false; break;
      case ROLE.BUILD_REPAIR: v.build.held.repair = false; break;
      case ROLE.BUILD_DEMOLISH: s.buildDemolish = false; v.build.held.demolish = false; break;
      case ROLE.BUILD_TYPE: v.build.typeHeld = -1; break;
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
    slot.arg = -1;
    this.refreshFire();
  }

  /** [C76] Build button under (x, y) among those offered (setBuildUi), or ROLE.NONE; a type icon sets slot.arg */
  buildRole(x, y, slot) {
    const b = this.view.build;
    const L = this.layout;
    const lb = L.build;
    if (!lb) return ROLE.NONE;
    const k = L.buttonHitScale;
    if (b.toggle && inCircle(lb.toggle, x, y, k)) return ROLE.BUILD_TOGGLE;
    if (b.open) {
      if (inCircle(lb.place, x, y, k)) return ROLE.BUILD_PLACE;
      if (inCircle(lb.rotate, x, y, k)) return ROLE.BUILD_ROTATE;
      for (let i = 0; i < lb.typeCount; i++) {
        if (inCircle(lb.types[i], x, y, k)) { slot.arg = i; return ROLE.BUILD_TYPE; }
      }
      return ROLE.NONE;
    }
    if (b.repair && inCircle(lb.repair, x, y, k)) return ROLE.BUILD_REPAIR;
    if (b.demolish && inCircle(lb.demolish, x, y, k)) return ROLE.BUILD_DEMOLISH;
    return ROLE.NONE;
  }

  /**
   * [C76] Building buttons offered this frame (BuildControl.touchUi, call every frame like setServiceButton): toggle =
   * the build button, open = the bar is open (type icons, rotate, place), typeCount / selected = the bar's types,
   * placeOk = the hologram may be placed (look only), repair / demolish = context buttons out of the bar. A touch already
   * on a button keeps its role until lifted.
   */
  setBuildUi(ui) {
    const b = this.view.build;
    b.toggle = ui.toggle === true;
    b.open = ui.open === true;
    b.selected = ui.selected;
    b.placeOk = ui.placeOk === true;
    b.repair = ui.repair === true;
    b.demolish = ui.demolish === true;
    const n = ui.typeCount | 0;
    if (n !== b.typeCount && this.layout.build) placeBuildTypes(this.layout, n);
    b.typeCount = this.layout.build ? this.layout.build.typeCount : 0;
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

  /**
   * [C85] Offer the torso / legs slot buttons (call every frame like setServiceButton: true while the slot holds a
   * weapon or ability of the own mech). A touch already on a button keeps its role until lifted.
   */
  setAuxButtons(torso, legs) {
    this.view.auxAvail[0] = torso === true;
    this.view.auxAvail[1] = legs === true;
  }

  /**
   * [C108] Which fire buttons belong to a shield arm (the player's def.mounts[i].shieldRaise by trigger fireLeft /
   * fireRight): look only - the button still sends fireLeft / fireRight, the simulation raises the shield with it.
   * Call on change (or every frame: no allocation).
   */
  setShieldArms(left, right) {
    this.view.shieldArm[0] = left === true;
    this.view.shieldArm[1] = right === true;
  }

  /**
   * [C94] On foot (campaign): no weapons - the big fire buttons, the centre button and the double-tap fire are off (a
   * second tap only moves / looks); the joystick (walk, X = side steps, pushed far = run), the look drag and pause stay.
   * Call every frame or on change; a touch already firing keeps its role until lifted.
   */
  setOnFoot(on) {
    this.onFoot = on === true;
    this.view.onFoot = this.onFoot;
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
