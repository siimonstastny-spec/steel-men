// STEEL MEN: Crew - the action layer: owns the input sources (keyboard + mouse, touch, gamepad) and merges them into
// one ActionState per frame (`actions`). The game reads only `actions`; it never sees devices.
//   update(dt)     once per drawn frame, before the simulation ticks
//   consumeTick()  after each simulation tick (clears the "pressed since the last tick" latches)
//   endFrame()     after the frame (clears aim deltas and edges)
// Fire for a tick = held OR pressed since the last tick, so a click shorter than one tick still fires.

import { ActionState } from './ActionState.js';
import { KeyboardMouseSource } from './KeyboardMouseSource.js';
import { TouchSource } from './TouchSource.js';
import { GamepadSource } from './GamepadSource.js';
import { GyroSource, requestGyroPermission } from './GyroSource.js';
import { computeControlLayout, createControlLayout } from './controlLayout.js';

const clamp1 = (v) => (v < -1 ? -1 : v > 1 ? 1 : v);

/**
 * Asks for gyroscope access (iOS needs it from a user gesture). Safe to call repeatedly, before the arena exists and on
 * devices without a gyroscope; resolves to 'granted' | 'denied' | 'unsupported', never rejects. Call it synchronously
 * inside the click handler (not after an await / dynamic import).
 */
export { requestGyroPermission };

export class InputManager {
  /** Same as the exported requestGyroPermission() (kept on the class for callers that already hold InputManager) */
  static requestGyroPermission() { return requestGyroPermission(); }

  /**
   * @param {{ element: HTMLElement, keybindings: object, controls: object, inputCfg: object, layoutCfg: object,
   *           onPointerLockLost?: () => void, onTouchActive?: () => void, onTap?: (x: number, y: number) => void }} opts
   *   element: full-screen layer that receives pointer events (touch-action: none); inputCfg = ARENA_INPUT,
   *   layoutCfg = CONTROL_LAYOUT; controls = merged settings.controls; onTap = touch tap (local px, block C4 lock).
   */
  constructor({ element, keybindings, controls, inputCfg, layoutCfg, onPointerLockLost = null, onTouchActive = null,
    onTap = null }) {
    this.element = element;
    this.controls = controls;
    this.layoutCfg = layoutCfg;
    this.layout = createControlLayout();
    this.actions = new ActionState();
    this.touchActive = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
    this.onTouchActive = onTouchActive;
    this.enabled = true;
    this.pauseFromKeyboard = false;   // this frame's pause edge came from the keyboard

    this.keyboardMouse = new KeyboardMouseSource({
      element, keybindings, controls, radPerPx: inputCfg.mouseRadPerPx, onPointerLockLost,
      isTouchActive: () => this.touchActive,
    });
    this.touch = new TouchSource({
      element, layout: this.layout, controls, radPerPx: inputCfg.touchAimRadPerPx,
      onTap: (x, y) => { if (this.enabled) onTap?.(x, y); },
      onFirstTouch: () => {
        if (this.touchActive) return;
        this.touchActive = true;
        this.onTouchActive?.();
      },
    });
    this.gamepad = new GamepadSource({ controls, cfg: inputCfg });
    this.gyro = new GyroSource({ controls });
    this.sources = [this.keyboardMouse.state, this.touch.state, this.gamepad.state, this.gyro.state];
  }

  /** See the exported requestGyroPermission() */
  requestGyroPermission() { return requestGyroPermission(); }

  /** Screen size changed: recompute the touch layout (CSS px) */
  resize(w, h) {
    computeControlLayout(w, h, this.controls, this.layoutCfg, this.layout);
    this.touch.updateOrigin();
  }

  /** Merges the sources into `actions` (call once per frame) */
  update(dt) {
    this.gamepad.update(dt);
    // gyroscope (whileFiring mode): any weapon held, or pressed since the last tick, by a source other than the gyro
    const km = this.keyboardMouse.state, ts = this.touch.state, gp = this.gamepad.state;
    this.gyro.update(km.fireLeft || km.fireRight || ts.fireLeft || ts.fireRight || gp.fireLeft || gp.fireRight
      || km.fireLeftPressed || km.fireRightPressed || ts.fireLeftPressed || ts.fireRightPressed
      || gp.fireLeftPressed || gp.fireRightPressed, dt);
    const a = this.actions;
    let moveY = 0, turnX = 0, aimYaw = 0, aimPitch = 0, gyroYaw = 0, gyroPitch = 0;
    let sprint = false, fireL = false, fireR = false, center = false, pause = false, firedL = false, firedR = false;
    let lock = false, lockPressed = false, preset = null, freeCursor = false;
    let service = false, servicePressed = false;   // [C60]
    let ab1 = false, ab2 = false, ab1Pressed = false, ab2Pressed = false;   // [C85] torso / legs slot
    let bash = false, bashPressed = false;   // [C108] shield bash (no default binding)
    const src = this.sources;
    a.clearBuildEdges();   // [C76] build actions of this frame (edges; buildDemolish = held by any source)
    a.buildDemolish = false;
    this.pauseFromKeyboard = this.keyboardMouse.state.pause;   // Esc (PC) vs. the touch / gamepad pause button
    for (let i = 0; i < src.length; i++) {
      const s = src[i];
      moveY += s.moveY; turnX += s.turnX;
      aimYaw += s.aimYaw; aimPitch += s.aimPitch;
      gyroYaw += s.gyroYaw; gyroPitch += s.gyroPitch;
      sprint = sprint || s.sprint;
      fireL = fireL || s.fireLeft;
      fireR = fireR || s.fireRight;
      firedL = firedL || s.fireLeftPressed;
      firedR = firedR || s.fireRightPressed;
      center = center || s.centerTorso;
      pause = pause || s.pause;
      lock = lock || s.lockTarget;
      lockPressed = lockPressed || s.lockPressed;
      if (s.energyPreset !== null) preset = s.energyPreset;
      freeCursor = freeCursor || s.freeCursor;
      service = service || s.service;
      servicePressed = servicePressed || s.servicePressed;
      ab1 = ab1 || s.ability1; ab2 = ab2 || s.ability2;   // [C85]
      ab1Pressed = ab1Pressed || s.ability1Pressed; ab2Pressed = ab2Pressed || s.ability2Pressed;
      bash = bash || s.shieldBash; bashPressed = bashPressed || s.shieldBashPressed;   // [C108]
      if (this.enabled) a.mergeBuild(s);   // [C76]
      s.endFrame();
      s.fireLeftPressed = false;
      s.fireRightPressed = false;
      s.lockPressed = false;
      s.servicePressed = false;
      s.ability1Pressed = false; s.ability2Pressed = false;   // [C85]
      s.shieldBashPressed = false;   // [C108]
    }
    a.moveY = clamp1(moveY);
    a.turnX = clamp1(turnX);
    a.sprint = sprint;
    a.aimYaw = this.enabled ? aimYaw + gyroYaw : 0;
    a.aimPitch = this.enabled ? aimPitch + gyroPitch : 0;
    a.fireLeft = fireL;
    a.fireRight = fireR;
    a.fireLeftPressed = a.fireLeftPressed || firedL;
    a.fireRightPressed = a.fireRightPressed || firedR;
    a.centerTorso = center;
    if (center) this.gyro.recalibrate();   // [C47] the centre button also takes the phone's current pose as the walk's rest pose
    a.pause = pause;
    a.lockTarget = this.enabled && lock;
    a.lockPressed = this.enabled && (a.lockPressed || lockPressed);
    a.energyPreset = this.enabled ? preset : null;
    a.freeCursor = freeCursor;
    // [C60] service at the building: held + pressed since the last tick (PlayerController -> cmd.service)
    a.service = this.enabled && service;
    a.servicePressed = this.enabled && (a.servicePressed || servicePressed);
    // [C85] torso / legs slot (Q / E): held + pressed since the last tick (Arena -> cmd.ability1 / ability2)
    a.ability1 = this.enabled && ab1;
    a.ability2 = this.enabled && ab2;
    a.ability1Pressed = this.enabled && (a.ability1Pressed || ab1Pressed);
    a.ability2Pressed = this.enabled && (a.ability2Pressed || ab2Pressed);
    // [C108] shield bash: held + pressed since the last tick (-> cmd.shieldBash: shieldBashForTick)
    a.shieldBash = this.enabled && bash;
    a.shieldBashPressed = this.enabled && (a.shieldBashPressed || bashPressed);
  }

  /** [C108] Shield bash for the coming tick (cmd.shieldBash): held, or pressed since the last tick */
  shieldBashForTick() { return this.actions.shieldBash || this.actions.shieldBashPressed; }

  /** [C85] Torso (k = 0, Q) / legs (k = 1, E) slot for the coming tick: held, or pressed since the last tick */
  abilityForTick(k) {
    const a = this.actions;
    return k === 0 ? a.ability1 || a.ability1Pressed : a.ability2 || a.ability2Pressed;
  }

  /** Fire for the coming tick */
  fireLeftForTick() { return this.actions.fireLeft || this.actions.fireLeftPressed; }
  fireRightForTick() { return this.actions.fireRight || this.actions.fireRightPressed; }
  /** Lock pressed since the last tick (block C4; PlayerController turns it into a one-tick press) */
  lockPressedForTick() { return this.actions.lockPressed; }

  consumeTick() {
    this.actions.fireLeftPressed = false;
    this.actions.fireRightPressed = false;
    this.actions.lockPressed = false;
    this.actions.servicePressed = false;   // [C60]
    this.actions.ability1Pressed = false; this.actions.ability2Pressed = false;   // [C85]
    this.actions.shieldBashPressed = false;   // [C108]
  }

  endFrame() { this.actions.endFrame(); }

  /** Paused: devices are ignored (except pause) and everything held is released */
  setEnabled(on) {
    this.enabled = on;
    this.keyboardMouse.setEnabled(on);
    this.touch.setEnabled(on);
    this.gamepad.setEnabled(on);
    this.gyro.setEnabled(on);
    if (!on) {
      const a = this.actions;
      a.moveY = 0; a.turnX = 0; a.sprint = false; a.fireLeft = false; a.fireRight = false;
      a.fireLeftPressed = false; a.fireRightPressed = false;
      a.lockTarget = false; a.lockPressed = false;
      a.service = false; a.servicePressed = false;   // [C60]
      a.ability1 = false; a.ability2 = false; a.ability1Pressed = false; a.ability2Pressed = false;   // [C85]
      a.shieldBash = false; a.shieldBashPressed = false;   // [C108]
      a.clearBuildEdges(); a.buildDemolish = false;   // [C76]
    }
  }

  /** A gamepad is connected (it fires its connected event on the first input from it) */
  gamepadActive() { return this.gamepad.connected > 0; }

  requestPointerLock() { if (!this.touchActive) this.keyboardMouse.requestLock(); }
  exitPointerLock() { this.keyboardMouse.exitLock(); }
  isPointerLocked() { return this.keyboardMouse.isLocked(); }

  dispose() {
    this.keyboardMouse.dispose();
    this.touch.dispose();
    this.gamepad.dispose();
    this.gyro.dispose();
  }
}
