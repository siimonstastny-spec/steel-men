// STEEL MEN: Crew - gyroscope input source: fine aim added on top of the finger / mouse aim (never instead of it).
// Reads `devicemotion` (rotationRate, deg/s, device axes) and `deviceorientation` (beta / gamma = where "up" is in the
// device frame). Rates are projected onto
//   yaw   = the world vertical axis (so it works however the phone is tilted),
//   pitch = the screen's horizontal axis (depends on screen.orientation.angle: landscape both ways, portrait too),
// soft dead zone (hand tremor) and a low-pass filter are applied per event, the angle is accumulated and handed out
// once per frame as gyroYaw / gyroPitch (radians; + = left / up, like the other aim deltas).
// Listeners exist only while the source is active (mode != 'off' and the arena is running); dispose() removes them.
// No allocations in the handlers or in update().

import { ActionState } from './ActionState.js';
import { GYRO_TUNING } from '../config.js';

const DEG = Math.PI / 180;
const HALF_TURN = 180;
const FULL_TURN = 360;

export class GyroSource {
  /**
   * @param {{ controls: object, cfg?: object }} opts  controls = merged settings.controls (gyroMode, gyroSens, invertY),
   *   cfg = tuning, default GYRO_TUNING (src/config/controls.js)
   */
  constructor({ controls, cfg = GYRO_TUNING }) {
    this.state = new ActionState();
    this.controls = controls;
    this.cfg = cfg;
    this.enabled = true;         // false while the game is paused / not in the arena
    this.listening = false;
    this.hasSensor = false;      // a devicemotion event with real numbers has arrived
    // "up" in the device frame (unit vector), from deviceorientation; flat on the table until the first event
    this.upX = 0; this.upY = 0; this.upZ = 1;
    // screen axes in the device frame, from screen.orientation.angle (landscape = angle 90 / 270)
    this.screenRightX = 1; this.screenRightY = 0;
    this.screenAngle = 0;
    // filtered rates (rad/s) and accumulated angles since the last frame (rad)
    this.rateYaw = 0; this.ratePitch = 0;
    this.accYaw = 0; this.accPitch = 0;
    this.lastStamp = -1;

    this.onMotion = (e) => this.handleMotion(e);
    this.onOrientation = (e) => this.handleOrientation(e);
    this.onScreen = () => this.readScreenAngle();

    this.readScreenAngle();
    this.syncListeners();
  }

  /** The mode lets the gyroscope act (mode is read live: the settings object is not changed during the arena) */
  modeOn() { return this.controls.gyroMode === 'always' || this.controls.gyroMode === 'whileFiring'; }

  /** Adds / removes the sensor listeners so they exist only while the gyroscope can be used */
  syncListeners() {
    const want = this.enabled && this.modeOn() && gyroPermission !== 'denied' && gyroPermission !== 'unsupported'
      && gyroSupported();
    if (want === this.listening) return;
    this.listening = want;
    if (want) {
      window.addEventListener('devicemotion', this.onMotion);
      window.addEventListener('deviceorientation', this.onOrientation);
      window.addEventListener('orientationchange', this.onScreen);
      this.readScreenAngle();
    } else {
      window.removeEventListener('devicemotion', this.onMotion);
      window.removeEventListener('deviceorientation', this.onOrientation);
      window.removeEventListener('orientationchange', this.onScreen);
      this.resetMotion();
    }
  }

  resetMotion() {
    this.rateYaw = 0; this.ratePitch = 0;
    this.accYaw = 0; this.accPitch = 0;
    this.lastStamp = -1;
  }

  /** Screen rotation (0 / 90 / 180 / 270) -> screen "right" axis in the device frame (x, y components) */
  readScreenAngle() {
    let angle = 0;
    if (typeof screen !== 'undefined' && screen.orientation && typeof screen.orientation.angle === 'number') {
      angle = screen.orientation.angle;
    } else if (typeof window !== 'undefined' && typeof window.orientation === 'number') {
      angle = -window.orientation;   // old iOS: -90 / 0 / 90 / 180, the opposite sign to screen.orientation.angle
    }
    angle = ((angle % FULL_TURN) + FULL_TURN) % FULL_TURN;
    this.screenAngle = angle;
    if (angle === 90) { this.screenRightX = 0; this.screenRightY = -1; }
    else if (angle === 270) { this.screenRightX = 0; this.screenRightY = 1; }
    else if (angle === HALF_TURN) { this.screenRightX = -1; this.screenRightY = 0; }
    else { this.screenRightX = 1; this.screenRightY = 0; }
  }

  handleOrientation(e) {
    const b = e.beta, g = e.gamma;
    if (typeof b !== 'number' || typeof g !== 'number') return;   // desktop browsers fire it with nulls
    const br = b * DEG, gr = g * DEG;
    const cb = Math.cos(br);
    this.upX = -cb * Math.sin(gr);
    this.upY = Math.sin(br);
    this.upZ = cb * Math.cos(gr);
  }

  handleMotion(e) {
    const r = e.rotationRate;
    if (!r || typeof r.alpha !== 'number' || typeof r.beta !== 'number' || typeof r.gamma !== 'number') return;
    this.hasSensor = true;
    const stamp = e.timeStamp;
    let dt = this.lastStamp < 0 ? 0 : (stamp - this.lastStamp) / 1000;
    this.lastStamp = stamp;
    if (dt <= 0) return;
    const cfg = this.cfg;
    if (dt > cfg.maxEventSeconds) dt = cfg.maxEventSeconds;   // after a stall do not integrate the gap

    // rotationRate (deg/s): alpha = about z, beta = about x, gamma = about y; right-hand rule
    // yaw about world "up" (+ = counter-clockwise from above = turning left)
    const yaw = r.beta * this.upX + r.gamma * this.upY + r.alpha * this.upZ;
    // pitch about the screen's horizontal axis (+ = view up)
    const pitch = r.beta * this.screenRightX + r.gamma * this.screenRightY;

    const dz = cfg.deadZoneDps;
    const ty = softDeadZone(yaw, dz) * DEG;
    const tp = softDeadZone(pitch, dz) * DEG;
    // one-pole low-pass: k = 1 - exp(-dt / tau)
    const k = cfg.smoothSeconds > 0 ? 1 - Math.exp(-dt / cfg.smoothSeconds) : 1;
    this.rateYaw += (ty - this.rateYaw) * k;
    this.ratePitch += (tp - this.ratePitch) * k;
    this.accYaw += this.rateYaw * dt;
    this.accPitch += this.ratePitch * dt;
  }

  /**
   * Once per frame, before the sources are merged. firing = any weapon held (whileFiring mode).
   * Writes gyroYaw / gyroPitch (radians) into `state`.
   */
  update(firing) {
    const s = this.state;
    this.syncListeners();
    if (!this.listening) return;
    const active = this.enabled && (this.controls.gyroMode === 'always' || (this.controls.gyroMode === 'whileFiring' && firing));
    if (!active) {
      // not aiming with the gyroscope: drop what accumulated so it does not jump in when it switches on
      this.accYaw = 0; this.accPitch = 0;
      return;
    }
    const c = this.controls;
    const k = c.gyroSens * this.cfg.aimScale;
    const maxStep = this.cfg.maxRadPerFrame;
    let y = this.accYaw * k;
    let p = this.accPitch * k * (c.invertY ? -1 : 1);
    y = y > maxStep ? maxStep : y < -maxStep ? -maxStep : y;
    p = p > maxStep ? maxStep : p < -maxStep ? -maxStep : p;
    s.gyroYaw += y;
    s.gyroPitch += p;
    this.accYaw = 0;
    this.accPitch = 0;
  }

  setEnabled(on) {
    this.enabled = on;
    if (!on) { this.state.gyroYaw = 0; this.state.gyroPitch = 0; }
    this.syncListeners();
  }

  dispose() {
    this.enabled = false;
    this.syncListeners();
  }
}

// ---- sensor permission: module-level, because the iOS prompt is asked from the Play button BEFORE the arena (and so
// before any GyroSource) exists. 'unknown' (not asked yet / nothing to ask) | 'granted' | 'denied' | 'unsupported'.
let gyroPermission = 'unknown';

function gyroSupported() {
  return typeof window !== 'undefined' && typeof window.DeviceMotionEvent !== 'undefined';
}

function askOne(eventClass) {
  try {
    return Promise.resolve(eventClass.requestPermission()).catch(() => 'denied');
  } catch {
    return Promise.resolve('denied');
  }
}

/**
 * Asks for sensor access. iOS 13+ allows it only from a user gesture and only when called synchronously in the handler
 * (not after an await / dynamic import); elsewhere it resolves at once. Safe to call repeatedly and on devices without a
 * gyroscope. Resolves to 'granted' | 'denied' | 'unsupported'; never rejects.
 */
export function requestGyroPermission() {
  if (!gyroSupported()) { gyroPermission = 'unsupported'; return Promise.resolve(gyroPermission); }
  const motion = window.DeviceMotionEvent;
  const orient = typeof window.DeviceOrientationEvent !== 'undefined' ? window.DeviceOrientationEvent : null;
  // both calls start synchronously inside the gesture; Safari shows a single prompt for both
  const asks = [];
  if (typeof motion.requestPermission === 'function') asks.push(askOne(motion));
  if (orient && typeof orient.requestPermission === 'function') asks.push(askOne(orient));
  if (!asks.length) { gyroPermission = 'granted'; return Promise.resolve(gyroPermission); }
  return Promise.all(asks).then((results) => {
    gyroPermission = results.every((r) => r === 'granted') ? 'granted' : 'denied';
    return gyroPermission;
  });
}

/** Last known permission state (see requestGyroPermission) */
export function gyroPermissionState() { return gyroPermission; }

/** Dead zone that eats the small part of the value instead of cutting a step (no jump at the edge) */
function softDeadZone(v, dz) {
  if (v > dz) return v - dz;
  if (v < -dz) return v + dz;
  return 0;
}
