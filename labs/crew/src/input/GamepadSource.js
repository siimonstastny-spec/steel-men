// STEEL MEN: Crew - gamepad input source (standard mapping, polled each frame only while a pad is connected).
// Left stick: throttle / leg turn; right stick: aim; LT / RT: left / right arm; L3: sprint; Y: centre torso; Start: pause;
// RB: lock target; D-pad: energy presets (block C4); X: service at the building (block C60, Defense).
// Button indices and tuning in ARENA_INPUT (config/arena.js).
// [C76] building (Defense): LB = build bar; A = buildRotate + buildRepair, B = buildCancel (edge) + buildDemolish (held),
// RB press also gives buildCycle +1, the D-pad presets also buildSelect - the build bar decides what counts.
// [C79] Back / Select = 'ready' in the first Defense countdown.
// [C85] R3 = torso slot (ability1), hold Y + R3 = legs slot (ability2) - AUX_GAMEPAD (config/auxWeapons.js; every other
// button is taken, B would demolish own structures in Defense).

import { ActionState, BUILD_SELECT_OF_PRESET } from './ActionState.js';
import { AUX_GAMEPAD } from '../config.js';

export class GamepadSource {
  /** @param {{ controls: object, cfg: object }} opts  cfg = ARENA_INPUT */
  constructor({ controls, cfg }) {
    this.state = new ActionState();
    this.controls = controls;
    this.cfg = cfg;
    this.enabled = true;
    this.connected = 0;   // pads connected before the arena mounted are counted here, later ones by the events
    if (navigator.getGamepads) for (const p of navigator.getGamepads()) if (p && p.connected) this.connected++;
    this.prevCenter = false;
    this.prevPause = false;
    this.prevFireLeft = false;
    this.prevFireRight = false;
    this.prevLock = false;
    this.prevService = false;   // [C60]
    this.prevBuildMenu = false;   // [C76]
    this.prevBuildA = false;
    this.prevBuildB = false;
    this.prevReady = false;   // [C79]
    this.prevAbility1 = false;   // [C85]
    this.prevAbility2 = false;
    this.prevShieldBash = false;   // [C108] (optional button, no default)
    this.prevPreset = -1;
    this.presetButtons = Object.keys(cfg.gamepad.energyPresets || {}).map(Number);
    this.onConnect = () => { this.connected++; };
    this.onDisconnect = () => { this.connected = Math.max(0, this.connected - 1); if (!this.connected) this.releaseAll(); };
    window.addEventListener('gamepadconnected', this.onConnect);
    window.addEventListener('gamepaddisconnected', this.onDisconnect);
  }

  deadZone(v) {
    const dz = this.cfg.gamepadDeadZone;
    if (Math.abs(v) < dz) return 0;
    return (v - Math.sign(v) * dz) / (1 - dz);
  }

  pressed(pad, index) {
    const b = pad.buttons[index];
    return b ? (b.pressed || b.value > this.cfg.gamepadTriggerThreshold) : false;
  }

  /** Polls the first standard-mapped pad; dt = frame seconds (aim rate) */
  update(dt) {
    if (!this.connected || !navigator.getGamepads) return;
    const pads = navigator.getGamepads();
    let pad = null;
    for (let i = 0; i < pads.length; i++) {
      if (pads[i] && pads[i].connected) { pad = pads[i]; break; }
    }
    const s = this.state;
    if (!pad) { this.releaseAll(); return; }
    const m = this.cfg.gamepad;
    const ax = pad.axes;
    const pause = this.pressed(pad, m.pause);
    if (pause && !this.prevPause) s.pause = true;
    this.prevPause = pause;
    if (!this.enabled) return;

    s.turnX = this.deadZone(ax[m.moveAxisX] || 0);
    s.moveY = -this.deadZone(ax[m.moveAxisY] || 0);
    s.sprint = this.pressed(pad, m.sprint);
    const c = this.controls;
    const rate = this.cfg.gamepadAimRadPerSec * dt;
    s.aimYaw -= this.deadZone(ax[m.aimAxisX] || 0) * rate * c.mouseSensX;
    s.aimPitch -= this.deadZone(ax[m.aimAxisY] || 0) * rate * c.mouseSensY * (c.invertY ? -1 : 1);
    s.fireLeft = this.pressed(pad, m.fireLeft);
    s.fireRight = this.pressed(pad, m.fireRight);
    if (s.fireLeft && !this.prevFireLeft) s.fireLeftPressed = true;
    if (s.fireRight && !this.prevFireRight) s.fireRightPressed = true;
    this.prevFireLeft = s.fireLeft;
    this.prevFireRight = s.fireRight;
    const center = this.pressed(pad, m.centerTorso);
    if (center && !this.prevCenter) s.centerTorso = true;
    this.prevCenter = center;
    // block C4: lock (held + press latch), energy presets on the D-pad (edges)
    s.lockTarget = this.pressed(pad, m.lockTarget);
    if (s.lockTarget && !this.prevLock) { s.lockPressed = true; s.buildCycle += 1; }   // [C76] next type in the build bar
    this.prevLock = s.lockTarget;
    // [C76] building: LB bar, A rotate / repair, B cancel (edge) / demolish (held)
    if (m.buildMenu !== undefined) {
      const menu = this.pressed(pad, m.buildMenu);
      if (menu && !this.prevBuildMenu) s.buildMenu = true;
      this.prevBuildMenu = menu;
      const ba = this.pressed(pad, m.buildA);
      if (ba && !this.prevBuildA) { s.buildRotate += 1; s.buildRepair = true; }
      this.prevBuildA = ba;
      const bb = this.pressed(pad, m.buildB);
      if (bb && !this.prevBuildB) s.buildCancel = true;
      s.buildDemolish = bb;
      this.prevBuildB = bb;
    }
    // [C60] service (held + press latch)
    if (m.service !== undefined) {
      s.service = this.pressed(pad, m.service);
      if (s.service && !this.prevService) s.servicePressed = true;
      this.prevService = s.service;
    }
    // [C85] torso / legs slot (held + press latch): R3 alone = torso, Y held + R3 = legs (AUX_GAMEPAD);
    // ARENA_INPUT.gamepad.ability1 / ability2 (plain buttons) override when set
    const slotBtn = this.pressed(pad, AUX_GAMEPAD.button);
    const legsMod = this.pressed(pad, AUX_GAMEPAD.legsModifier);
    s.ability1 = m.ability1 !== undefined ? this.pressed(pad, m.ability1) : slotBtn && !legsMod;
    s.ability2 = m.ability2 !== undefined ? this.pressed(pad, m.ability2) : slotBtn && legsMod;
    if (s.ability1 && !this.prevAbility1) s.ability1Pressed = true;
    if (s.ability2 && !this.prevAbility2) s.ability2Pressed = true;
    this.prevAbility1 = s.ability1;
    this.prevAbility2 = s.ability2;
    // [C108] shield bash (held + press latch): only when ARENA_INPUT.gamepad.shieldBash names a button - no default
    // (the shield itself is raised with the shield arm's own trigger, LT / RT)
    if (m.shieldBash !== undefined) {
      s.shieldBash = this.pressed(pad, m.shieldBash);
      if (s.shieldBash && !this.prevShieldBash) s.shieldBashPressed = true;
      this.prevShieldBash = s.shieldBash;
    }
    // [C79] Back / Select = 'ready' in the first Defense countdown (edge)
    if (m.ready !== undefined) {
      const rd = this.pressed(pad, m.ready);
      if (rd && !this.prevReady) s.ready = true;
      this.prevReady = rd;
    }
    let preset = -1;
    for (let i = 0; i < this.presetButtons.length; i++) {
      if (this.pressed(pad, this.presetButtons[i])) { preset = this.presetButtons[i]; break; }
    }
    if (preset >= 0 && preset !== this.prevPreset) {
      s.energyPreset = m.energyPresets[preset];
      s.buildSelect = BUILD_SELECT_OF_PRESET[s.energyPreset] ?? -1;   // [C76] type in the build bar
    }
    this.prevPreset = preset;
  }

  releaseAll() {
    const s = this.state;
    s.moveY = 0; s.turnX = 0; s.sprint = false; s.fireLeft = false; s.fireRight = false; s.lockTarget = false;
    s.service = false;   // [C60]
    s.buildDemolish = false;   // [C76]
    this.prevFireLeft = false; this.prevFireRight = false; this.prevLock = false; this.prevPreset = -1;
    this.prevService = false;
    this.prevBuildMenu = false; this.prevBuildA = false; this.prevBuildB = false;
    this.prevReady = false;   // [C79]
    s.ability1 = false; s.ability2 = false; this.prevAbility1 = false; this.prevAbility2 = false;   // [C85]
    s.shieldBash = false; this.prevShieldBash = false;   // [C108]
  }

  setEnabled(on) {
    this.enabled = on;
    if (!on) this.releaseAll();
  }

  dispose() {
    window.removeEventListener('gamepadconnected', this.onConnect);
    window.removeEventListener('gamepaddisconnected', this.onDisconnect);
  }
}
