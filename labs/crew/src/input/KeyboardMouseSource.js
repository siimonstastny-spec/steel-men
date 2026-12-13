// STEEL MEN: Crew - keyboard + mouse input source. Keys and mouse buttons come only from the keybindings
// ({ action: [KeyboardEvent.code | 'Mouse0'..'Mouse2'] }); aim = mouse movement under pointer lock, scaled by
// settings.controls.mouseSensX / mouseSensY / invertY. The first click only captures the pointer (no shot).

// Block C4: lockTarget (held + pressed latch), energy presets (edges), freeCursor (edge: releases pointer lock without
// pausing, so the cockpit instruments can be used with the mouse; a click on the view captures it again).

// [C76] building (Defense): buildMenu, buildRotate (+ the mouse wheel, one quarter turn per wheel step while the pointer
// is captured), structureRepair (edges), structureDemolish (held); the energy preset keys also give buildSelect (their
// order) - the build bar decides what counts (BuildControl).

import { ActionState, ENERGY_PRESET_ACTIONS, BUILD_SELECT_OF_PRESET } from './ActionState.js';

const MOUSE_PREFIX = 'Mouse';
const ACTIONS = ['moveForward', 'moveBack', 'turnLeft', 'turnRight', 'sprint', 'fireLeft', 'fireRight', 'centerTorso', 'pause',
  'lockTarget', 'freeCursor', 'service', ...Object.keys(ENERGY_PRESET_ACTIONS),   // [C60] service (held + latch)
  'buildMenu', 'buildRotate', 'structureRepair', 'structureDemolish',              // [C76]
  'ready',                                                                          // [C79] first Defense countdown
  'ability1', 'ability2',                                                           // [C85] torso / legs slot (held + latch)
  'shieldBash'];                                                                    // [C108] no default key (held + latch)

export class KeyboardMouseSource {
  /**
   * @param {{ element: HTMLElement, keybindings: object, controls: object, radPerPx: number,
   *           onPointerLockLost?: () => void, isTouchActive?: () => boolean }} opts
   */
  constructor({ element, keybindings, controls, radPerPx, onPointerLockLost = null, isTouchActive = null }) {
    this.element = element;
    this.state = new ActionState();
    this.controls = controls;
    this.radPerPx = radPerPx;
    this.onPointerLockLost = onPointerLockLost;
    this.isTouchActive = isTouchActive;
    this.enabled = true;
    this.lockWanted = false;          // we asked for pointer lock and still want it (a loss = the player pressed Esc)
    this.codeActions = new Map();     // code -> [action]
    this.held = Object.create(null);  // action -> number of its codes held
    this.pressed = new Set();         // codes held
    for (const a of ACTIONS) this.held[a] = 0;
    for (const [action, codes] of Object.entries(keybindings || {})) {
      if (!(action in this.held)) continue;   // reserved actions (abilities) are not used yet
      for (const code of codes || []) {
        if (!code) continue;
        if (!this.codeActions.has(code)) this.codeActions.set(code, []);
        this.codeActions.get(code).push(action);
      }
    }

    this.onKeyDown = (e) => {
      if (!this.enabled && !this.isPauseCode(e.code)) return;
      if (this.codeActions.has(e.code)) e.preventDefault();
      if (e.repeat) return;
      this.press(e.code);
    };
    this.onKeyUp = (e) => { this.release(e.code); };
    this.onMouseDown = (e) => {
      if (this.isTouchActive?.() && e.sourceCapabilities?.firesTouchEvents) return;
      if (!this.enabled) return;
      if (!this.isLocked()) {
        if (e.target === this.element) this.requestLock();
        return;
      }
      e.preventDefault();
      this.press(MOUSE_PREFIX + e.button);
    };
    this.onMouseUp = (e) => { this.release(MOUSE_PREFIX + e.button); };
    this.onMouseMove = (e) => {
      if (!this.enabled || !this.isLocked()) return;
      const c = this.controls;
      this.state.aimYaw -= e.movementX * this.radPerPx * c.mouseSensX;
      this.state.aimPitch -= e.movementY * this.radPerPx * c.mouseSensY * (c.invertY ? -1 : 1);
    };
    this.onContextMenu = (e) => { e.preventDefault(); };
    // [C76] wheel = rotate the structure in the build bar (only while the pointer is captured: a free cursor may scroll
    // a menu); one step per wheel event, the direction by its sign
    this.onWheel = (e) => {
      if (!this.enabled || !this.isLocked() || e.deltaY === 0) return;
      e.preventDefault();
      this.state.buildRotate += e.deltaY > 0 ? 1 : -1;
    };
    this.onLockChange = () => {
      if (this.isLocked()) return;
      if (this.lockWanted) {
        this.releaseAll();
        this.lockWanted = false;
        this.onPointerLockLost?.();
      } else {
        this.releaseMouse();   // our own release (freeCursor): held keys keep walking, mouse buttons let go
      }
    };
    this.onBlur = () => { this.releaseAll(); };

    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);
    element.addEventListener('mousedown', this.onMouseDown);
    document.addEventListener('mouseup', this.onMouseUp);
    document.addEventListener('mousemove', this.onMouseMove);
    element.addEventListener('contextmenu', this.onContextMenu);
    element.addEventListener('wheel', this.onWheel, { passive: false });   // [C76]
    document.addEventListener('pointerlockchange', this.onLockChange);
  }

  isPauseCode(code) { return this.codeActions.get(code)?.includes('pause') === true; }

  isLocked() { return document.pointerLockElement === this.element; }

  /** Asks for pointer lock (call from a user gesture). Silently ignored when the browser refuses. */
  requestLock() {
    if (this.isLocked() || !this.element.requestPointerLock) return;
    this.lockWanted = true;
    try {
      const r = this.element.requestPointerLock();
      if (r && typeof r.catch === 'function') r.catch(() => { this.lockWanted = false; });
    } catch {
      this.lockWanted = false;
    }
  }

  /** Releases pointer lock without reporting it as a loss */
  exitLock() {
    this.lockWanted = false;
    if (this.isLocked()) document.exitPointerLock?.();
  }

  press(code) {
    if (this.pressed.has(code)) return;
    const actions = this.codeActions.get(code);
    if (!actions) return;
    this.pressed.add(code);
    const s = this.state;
    for (let i = 0; i < actions.length; i++) {
      const a = actions[i];
      this.held[a]++;
      if (a === 'pause') s.pause = true;
      else if (a === 'centerTorso') s.centerTorso = true;
      else if (a === 'fireLeft') s.fireLeftPressed = true;
      else if (a === 'fireRight') s.fireRightPressed = true;
      else if (a === 'lockTarget') s.lockPressed = true;
      else if (a === 'service') s.servicePressed = true;   // [C60]
      else if (a === 'freeCursor') { s.freeCursor = true; this.toggleCursor(); }
      else if (a in ENERGY_PRESET_ACTIONS) {
        s.energyPreset = ENERGY_PRESET_ACTIONS[a];
        s.buildSelect = BUILD_SELECT_OF_PRESET[s.energyPreset];   // [C76] the same key picks a type in the build bar
      }
      else if (a === 'buildMenu') s.buildMenu = true;              // [C76]
      else if (a === 'buildRotate') s.buildRotate += 1;
      else if (a === 'structureRepair') s.buildRepair = true;
      else if (a === 'ready') s.ready = true;   // [C79]
      else if (a === 'ability1') s.ability1Pressed = true;   // [C85]
      else if (a === 'ability2') s.ability2Pressed = true;
      else if (a === 'shieldBash') s.shieldBashPressed = true;   // [C108]
    }
    this.syncHeld();
  }

  /** freeCursor key: captured pointer -> free cursor (no pause, no loss report); free -> captured again (key = gesture) */
  toggleCursor() {
    if (this.isLocked()) this.exitLock();
    else if (!this.isTouchActive?.()) this.requestLock();
  }

  release(code) {
    if (!this.pressed.delete(code)) return;
    const actions = this.codeActions.get(code);
    for (let i = 0; i < actions.length; i++) this.held[actions[i]] = Math.max(0, this.held[actions[i]] - 1);
    this.syncHeld();
  }

  /** Releases the held mouse buttons only (no mouseup may come once the pointer is free) */
  releaseMouse() {
    for (const code of [...this.pressed]) if (code.startsWith(MOUSE_PREFIX)) this.release(code);
  }

  releaseAll() {
    this.pressed.clear();
    for (const a of ACTIONS) this.held[a] = 0;
    this.syncHeld();
  }

  syncHeld() {
    const s = this.state;
    const h = this.held;
    s.moveY = (h.moveForward > 0 ? 1 : 0) - (h.moveBack > 0 ? 1 : 0);
    s.turnX = (h.turnRight > 0 ? 1 : 0) - (h.turnLeft > 0 ? 1 : 0);
    s.sprint = h.sprint > 0;
    s.fireLeft = h.fireLeft > 0;
    s.fireRight = h.fireRight > 0;
    s.lockTarget = h.lockTarget > 0;
    s.service = h.service > 0;   // [C60]
    s.buildDemolish = h.structureDemolish > 0;   // [C76]
    s.ability1 = h.ability1 > 0; s.ability2 = h.ability2 > 0;   // [C85]
    s.shieldBash = h.shieldBash > 0;   // [C108]
  }

  setEnabled(on) {
    this.enabled = on;
    if (!on) this.releaseAll();
  }

  dispose() {
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onBlur);
    this.element.removeEventListener('mousedown', this.onMouseDown);
    document.removeEventListener('mouseup', this.onMouseUp);
    document.removeEventListener('mousemove', this.onMouseMove);
    this.element.removeEventListener('contextmenu', this.onContextMenu);
    this.element.removeEventListener('wheel', this.onWheel, { passive: false });   // [C76]
    document.removeEventListener('pointerlockchange', this.onLockChange);
    this.exitLock();
  }
}
