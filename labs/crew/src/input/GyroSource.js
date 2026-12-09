// STEEL MEN: Crew - gyroscope input source: fine aim added on top of the finger / mouse aim (never instead of it).
// Reads `devicemotion` (rotationRate, deg/s, device axes) and `deviceorientation` (beta / gamma = where "up" is in the
// device frame). Rates are projected onto
//   yaw   = the world vertical axis (so it works however the phone is tilted),
//   pitch = the screen's horizontal axis (depends on screen.orientation.angle: landscape both ways, portrait too),
// soft dead zone (hand tremor) and a low-pass filter are applied per event, the angle is accumulated and handed out
// once per frame as gyroYaw / gyroPitch (radians; + = left / up, like the other aim deltas).
// [C47] settings.controls.gyroTarget 'walk': instead of the aim, the tilt of the phone from its rest pose is the leg
// joystick (forward / back -> moveY, sideways -> turnX, written into `state` and merged like the touch joystick).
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
    // [C47] gyroTarget 'walk': the tilt of the phone from its rest pose. Rest pose = "up" in the device frame at the moment
    // of calibration (start of walking, after a screen rotation / listeners re-attached, or recalibrate()) plus a basis of
    // two axes perpendicular to it (rest right = screen right with the rest "up" taken out, rest forward = up x right).
    this.hasOrientation = false;   // a deviceorientation event with real numbers has arrived
    this.walkActive = false;       // walk was driving the legs in the last update()
    this.restValid = false;        // the rest pose below is captured
    this.restUpX = 0; this.restUpY = 0; this.restUpZ = 1;
    this.restRightX = 1; this.restRightY = 0; this.restRightZ = 0;
    this.restFwdX = 0; this.restFwdY = 0; this.restFwdZ = -1;
    this.tiltFwd = 0;              // smoothed tilt from the rest pose (rad): + = top edge away from the player (forward)
    this.tiltSide = 0;             // + = right edge down (right)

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
    this.restValid = false;   // [C47] the phone may have been put down meanwhile: take a new rest pose
    this.hasOrientation = false;   // ... from a fresh deviceorientation event, not from the pose kept from before
    this.walkActive = false;
    this.writeWalk(0, 0);
  }

  /** [C47] Takes the current pose as the rest pose of the walk (the centre button does it too); done at the next update() */
  recalibrate() {
    this.restValid = false;
  }

  /** [C47] Writes the walk joystick into `state` (moveY forward +, turnX right +) */
  writeWalk(moveY, turnX) {
    this.state.moveY = moveY;
    this.state.turnX = turnX;
  }

  /** [C47] Captures the rest pose from the current "up" and the current screen axes */
  captureRest() {
    const ux = this.upX, uy = this.upY, uz = this.upZ;
    this.restUpX = ux; this.restUpY = uy; this.restUpZ = uz;
    // screen right in the device frame = (screenRightX, screenRightY, 0), minus its part along "up" (so the axes are square)
    let rx = this.screenRightX, ry = this.screenRightY, rz = 0;
    const d = rx * ux + ry * uy + rz * uz;
    rx -= d * ux; ry -= d * uy; rz -= d * uz;
    const len = Math.hypot(rx, ry, rz);
    if (len > 1e-6) { rx /= len; ry /= len; rz /= len; } else { rx = 1; ry = 0; rz = 0; }
    this.restRightX = rx; this.restRightY = ry; this.restRightZ = rz;
    // forward = up x right (for an upright phone: away from the player, into the screen)
    this.restFwdX = uy * rz - uz * ry;
    this.restFwdY = uz * rx - ux * rz;
    this.restFwdZ = ux * ry - uy * rx;
    this.tiltFwd = 0; this.tiltSide = 0;
    this.restValid = true;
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
    if (angle !== this.screenAngle) this.restValid = false;   // [C47] the axes turned: the rest pose is taken again
    this.screenAngle = angle;
    if (angle === 90) { this.screenRightX = 0; this.screenRightY = -1; }
    else if (angle === 270) { this.screenRightX = 0; this.screenRightY = 1; }
    else if (angle === HALF_TURN) { this.screenRightX = -1; this.screenRightY = 0; }
    else { this.screenRightX = 1; this.screenRightY = 0; }
  }

  handleOrientation(e) {
    const b = e.beta, g = e.gamma;
    if (typeof b !== 'number' || typeof g !== 'number') return;   // desktop browsers fire it with nulls
    this.hasOrientation = true;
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

  /** [C47] The gyroscope drives the legs instead of the aim */
  walkTarget() { return this.controls.gyroTarget === 'walk'; }

  /**
   * [C47] Walk: tilt of the phone from the rest pose -> joystick (moveY / turnX in `state`, -1..1). Called from update()
   * every frame while the target is 'walk' and the gyroscope is on.
   */
  updateWalk(dt) {
    if (!this.walkActive) { this.walkActive = true; this.restValid = false; }   // just switched on: new rest pose
    this.accYaw = 0; this.accPitch = 0;   // the rotation rates are not used here
    if (!this.hasOrientation) { this.writeWalk(0, 0); return; }
    if (!this.restValid) this.captureRest();
    const ux = this.upX, uy = this.upY, uz = this.upZ;
    const h = ux * this.restUpX + uy * this.restUpY + uz * this.restUpZ;
    const side = ux * this.restRightX + uy * this.restRightY + uz * this.restRightZ;
    const fwd = ux * this.restFwdX + uy * this.restFwdY + uz * this.restFwdZ;
    const tSide = Math.atan2(-side, h);   // + = right edge down
    const tFwd = Math.atan2(-fwd, h);     // + = top edge away from the player
    const cfg = this.cfg;
    const k = cfg.walkSmoothSeconds > 0 && dt > 0 ? 1 - Math.exp(-dt / cfg.walkSmoothSeconds) : 1;
    this.tiltSide += (tSide - this.tiltSide) * k;
    this.tiltFwd += (tFwd - this.tiltFwd) * k;
    const sens = this.controls.gyroSens;
    this.writeWalk(tiltToStick(this.tiltFwd / DEG, cfg, sens), tiltToStick(this.tiltSide / DEG, cfg, sens));
  }

  /**
   * Once per frame, before the sources are merged. firing = any weapon held (whileFiring mode; the walk ignores it and
   * works as 'always'). dt = frame time (s), smooths the walk tilt.
   * Aim: writes gyroYaw / gyroPitch (radians) into `state`. Walk [C47]: writes moveY / turnX (-1..1) into `state`.
   */
  update(firing, dt = 0) {
    const s = this.state;
    this.syncListeners();
    if (!this.listening) return;   // (removing the listeners already released the walk stick, see resetMotion)
    const walk = this.walkTarget();
    if (walk && this.enabled && this.modeOn()) { this.updateWalk(dt); return; }
    if (this.walkActive) {
      this.walkActive = false;
      this.writeWalk(0, 0);   // switched back to aim: the legs stick is released
    }
    const active = !walk && this.enabled && (this.controls.gyroMode === 'always' || (this.controls.gyroMode === 'whileFiring' && firing));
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

/**
 * [C47] Tilt from the rest pose (deg, signed) -> stick deflection -1..1: soft dead zone, linear up to the full range
 * (GYRO_TUNING.walkDeadZoneDeg .. walkFullDeg), x sens (steeper slope, the dead zone stays), clipped.
 */
export function tiltToStick(deg, cfg, sens) {
  const span = cfg.walkFullDeg - cfg.walkDeadZoneDeg;
  const v = softDeadZone(deg, cfg.walkDeadZoneDeg) / (span > 0 ? span : 1) * sens;
  return v > 1 ? 1 : v < -1 ? -1 : v;
}

/** Dead zone that eats the small part of the value instead of cutting a step (no jump at the edge) */
function softDeadZone(v, dz) {
  if (v > dz) return v - dz;
  if (v < -dz) return v + dz;
  return 0;
}
