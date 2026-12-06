// STEEL MEN: Crew - touch input source (landscape, multi-touch via pointer events with pointerId).
//   Move half (left; right when leftHanded): floating joystick created under the finger - Y = throttle, X = leg turn,
//     a strong forward drag (beyond radius x sprintOverreach) = sprint.
//   Aim half: drag = torso aim. Fire buttons (left / right arm): hold = fire, and dragging the held button aims too
//     (fire and aim with one thumb). Small buttons: centre torso, pause.
// Zones come from controlLayout.js (they sit over the cockpit levers). The visuals are drawn by TouchControlsView,
// which reads `this.view`.

import { ActionState } from './ActionState.js';
import { inCircle } from './controlLayout.js';

const ROLE = Object.freeze({ NONE: 0, MOVE: 1, AIM: 2, FIRE_LEFT: 3, FIRE_RIGHT: 4, CENTER: 5, PAUSE: 6 });
const MAX_POINTERS = 10;

export class TouchSource {
  /**
   * @param {{ element: HTMLElement, layout: object, controls: object, radPerPx: number, onFirstTouch?: () => void }} opts
   */
  constructor({ element, layout, controls, radPerPx, onFirstTouch = null }) {
    this.element = element;
    this.layout = layout;
    this.controls = controls;
    this.radPerPx = radPerPx;
    this.onFirstTouch = onFirstTouch;
    this.state = new ActionState();
    this.enabled = true;
    this.originX = 0;
    this.originY = 0;
    this.slots = [];
    for (let i = 0; i < MAX_POINTERS; i++) this.slots.push({ id: -1, role: ROLE.NONE, x: 0, y: 0, ox: 0, oy: 0 });
    // read by TouchControlsView (no allocation per frame)
    this.view = {
      joystick: false, baseX: 0, baseY: 0, knobX: 0, knobY: 0, sprint: false,
      fireLeft: false, fireRight: false, center: false, pause: false,
    };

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
    else if (inCircle(L.fireLeft, x, y, L.buttonHitScale)) role = ROLE.FIRE_LEFT;
    else if (inCircle(L.fireRight, x, y, L.buttonHitScale)) role = ROLE.FIRE_RIGHT;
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
    try { this.element.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
    const s = this.state;
    const v = this.view;
    switch (role) {
      case ROLE.MOVE:
        v.joystick = true; v.baseX = x; v.baseY = y; v.knobX = x; v.knobY = y; v.sprint = false;
        break;
      case ROLE.FIRE_LEFT: s.fireLeft = true; s.fireLeftPressed = true; v.fireLeft = true; break;
      case ROLE.FIRE_RIGHT: s.fireRight = true; s.fireRightPressed = true; v.fireRight = true; break;
      case ROLE.CENTER: s.centerTorso = true; v.center = true; break;
      case ROLE.PAUSE: s.pause = true; v.pause = true; break;
      default: break;
    }
  }

  handleMove(e) {
    if (!TouchSource.isTouch(e)) return;
    const slot = this.slotOf(e.pointerId);
    if (!slot) return;
    e.preventDefault();
    const px = slot.x, py = slot.y;
    this.localXY(e, slot);
    if (!this.enabled) return;
    const s = this.state;
    switch (slot.role) {
      case ROLE.MOVE: this.updateJoystick(slot); break;
      case ROLE.AIM:
      case ROLE.FIRE_LEFT:
      case ROLE.FIRE_RIGHT: {
        const c = this.controls;
        s.aimYaw -= (slot.x - px) * this.radPerPx * c.mouseSensX;
        s.aimPitch -= (slot.y - py) * this.radPerPx * c.mouseSensY * (c.invertY ? -1 : 1);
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
    this.endSlot(slot);
  }

  endSlot(slot) {
    const s = this.state;
    const v = this.view;
    switch (slot.role) {
      case ROLE.MOVE: s.moveY = 0; s.turnX = 0; s.sprint = false; v.joystick = false; v.sprint = false; break;
      case ROLE.FIRE_LEFT: s.fireLeft = false; v.fireLeft = false; break;
      case ROLE.FIRE_RIGHT: s.fireRight = false; v.fireRight = false; break;
      case ROLE.CENTER: v.center = false; break;
      case ROLE.PAUSE: v.pause = false; break;
      default: break;
    }
    slot.id = -1;
    slot.role = ROLE.NONE;
  }

  releaseAll() {
    for (let i = 0; i < MAX_POINTERS; i++) if (this.slots[i].id !== -1) this.endSlot(this.slots[i]);
  }

  setEnabled(on) {
    this.enabled = on;
    if (!on) this.releaseAll();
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
