// STEEL MEN: Crew - gamepad input source (standard mapping, polled each frame only while a pad is connected).
// Left stick: throttle / leg turn; right stick: aim; LT / RT: left / right arm; L3: sprint; Y: centre torso; Start: pause;
// RB: lock target; D-pad: energy presets (block C4); X: service at the building (block C60, Defense).
// Button indices and tuning in ARENA_INPUT (config/arena.js).

import { ActionState } from './ActionState.js';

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
    if (s.lockTarget && !this.prevLock) s.lockPressed = true;
    this.prevLock = s.lockTarget;
    // [C60] service (held + press latch)
    if (m.service !== undefined) {
      s.service = this.pressed(pad, m.service);
      if (s.service && !this.prevService) s.servicePressed = true;
      this.prevService = s.service;
    }
    let preset = -1;
    for (let i = 0; i < this.presetButtons.length; i++) {
      if (this.pressed(pad, this.presetButtons[i])) { preset = this.presetButtons[i]; break; }
    }
    if (preset >= 0 && preset !== this.prevPreset) s.energyPreset = m.energyPresets[preset];
    this.prevPreset = preset;
  }

  releaseAll() {
    const s = this.state;
    s.moveY = 0; s.turnX = 0; s.sprint = false; s.fireLeft = false; s.fireRight = false; s.lockTarget = false;
    s.service = false;   // [C60]
    this.prevFireLeft = false; this.prevFireRight = false; this.prevLock = false; this.prevPreset = -1;
    this.prevService = false;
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
