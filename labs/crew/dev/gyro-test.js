// STEEL MEN: Crew - checks of block C47 (what the gyroscope controls): aim = as before (rotation rate adds fine aim, no
// stick), walk = the tilt from the rest pose is the leg stick (dead zone, full deflection, clipping, sign, gyroSens, rest
// pose taken at the start / by the centre button / after the listeners were off), the sum with the touch joystick, legsMode
// turns the stick's X axis into turn / strafe, Profile validation of gyroTarget. Synthetic values: events are fed to the
// GyroSource handlers (or dispatched on window), nothing needs a real sensor. Open dev/gyro-test.html (port 8090).
import { CONTROLS_DEFAULTS, GYRO_TARGETS, GYRO_TUNING, KEYBINDINGS, ARENA_INPUT, CONTROL_LAYOUT } from '../src/config.js';
import { GyroSource, tiltToStick } from '../src/input/GyroSource.js';
import { InputManager } from '../src/input/InputManager.js';
import { PlayerController } from '../src/game/PlayerController.js';
import { cleanControls } from '../src/core/Profile.js';

const out = document.getElementById('out');
const lines = [];
let failures = 0;
const log = (s) => { lines.push(s); out.innerHTML = lines.join('\n'); };
const check = (ok, label, detail = '') => {
  if (!ok) failures++;
  log(`<span class="${ok ? 'ok' : 'bad'}">${ok ? 'OK  ' : 'FAIL'}</span> ${label}${detail ? ` - ${detail}` : ''}`);
};
const info = (s) => log(`<span class="info">INFO</span> ${s}`);
const section = (title) => log(`\n<b>${title}</b>`);
const near = (v, want, tol = 0.02) => Math.abs(v - want) <= tol;
const f = (v) => (Math.round(v * 1000) / 1000).toString();

const DEG = Math.PI / 180;
const NO_SMOOTH = { ...GYRO_TUNING, walkSmoothSeconds: 0 };   // deterministic: one update = the final value
const REST_BETA = 60;   // phone held leaned back (beta 90 is the gimbal lock of the Euler angles)

const mkControls = (over = {}) => ({ ...CONTROLS_DEFAULTS, gyroMode: 'always', gyroTarget: 'walk', gyroSens: 1, ...over });
/** Phone pose as a deviceorientation reading; screen axes are set by hand (the desktop's orientation is not reliable) */
const pose = (g, beta, gamma = 0) => g.handleOrientation({ beta, gamma, alpha: 0 });
function mkGyro(over = {}, cfg = NO_SMOOTH) {
  const g = new GyroSource({ controls: mkControls(over), cfg });
  g.screenAngle = 0; g.screenRightX = 1; g.screenRightY = 0;   // natural orientation: screen right = device x
  return g;
}
const walkOf = (g, dt = 0.016) => { g.update(false, dt); return [g.state.moveY, g.state.turnX]; };
let stamp = 1000;
const motion = (g, rate) => { stamp += 16; g.handleMotion({ rotationRate: rate, timeStamp: stamp }); };

// ---- 1. defaults, validation ----
section('1. Setting and validation');
check(CONTROLS_DEFAULTS.gyroTarget === 'aim', 'default gyroTarget is aim');
check(GYRO_TARGETS.join() === 'aim,walk', 'GYRO_TARGETS = aim, walk');
check(cleanControls({ gyroTarget: 'walk' }).gyroTarget === 'walk', 'Profile keeps walk');
check(cleanControls({ gyroTarget: 'banana' }).gyroTarget === 'aim', 'Profile: an unknown value = aim');
check(cleanControls({ gyroMode: 'always' }).gyroTarget === 'aim', 'Profile: an old profile (no gyroTarget) = aim, the rest unchanged',
  `gyroMode ${cleanControls({ gyroMode: 'always' }).gyroMode}`);
check(cleanControls(null).gyroTarget === 'aim', 'Profile: no saved group = aim');

// ---- 2. tilt -> stick ----
section('2. Tilt -> stick (tiltToStick)');
const T = GYRO_TUNING;
const mid = T.walkDeadZoneDeg + (T.walkFullDeg - T.walkDeadZoneDeg) / 2;
check(tiltToStick(0, T, 1) === 0 && tiltToStick(T.walkDeadZoneDeg - 0.1, T, 1) === 0 && tiltToStick(-T.walkDeadZoneDeg + 0.1, T, 1) === 0,
  `dead zone: 0 .. ${T.walkDeadZoneDeg} deg = 0`);
check(near(tiltToStick(mid, T, 1), 0.5, 1e-9) && near(tiltToStick(-mid, T, 1), -0.5, 1e-9), `halfway (${mid} deg) = +-0.5 (soft dead zone: no jump at the edge)`);
check(tiltToStick(T.walkFullDeg, T, 1) === 1 && tiltToStick(-T.walkFullDeg, T, 1) === -1, `${T.walkFullDeg} deg = full deflection`);
check(tiltToStick(90, T, 1) === 1 && tiltToStick(-90, T, 1) === -1, 'beyond the full range is clipped to -1..1');
check(near(tiltToStick(mid, T, 2), 1, 1e-9) && near(tiltToStick(T.walkDeadZoneDeg + 5, T, 2), 10 / 21 * 1, 1e-9),
  'gyroSens 2 = twice the slope, dead zone unchanged');
check(near(tiltToStick(mid, T, 0.5), 0.25, 1e-9), 'gyroSens 0.5 = half the slope');

// ---- 3. aim mode = as before ----
section('3. gyroTarget aim = the behaviour as before');
const sensorPossible = typeof window.DeviceMotionEvent !== 'undefined';
if (!sensorPossible) {
  info('this browser has no DeviceMotionEvent: the GyroSource does not listen, aim / walk checks through update() are skipped (NELZE)');
} else {
  const ga = mkGyro({ gyroTarget: 'aim' });
  pose(ga, 90, 0);   // phone upright: "up" = device y
  let yaw = 0, stick = 0;
  for (let i = 0; i < 62; i++) {   // ~1 s turning left at 30 deg/s about the world vertical (rotationRate.gamma = about device y)
    motion(ga, { alpha: 0, beta: 0, gamma: 30 });
    ga.update(false, 0.016);
    yaw += ga.state.gyroYaw; stick += Math.abs(ga.state.moveY) + Math.abs(ga.state.turnX);
    ga.state.gyroYaw = 0; ga.state.gyroPitch = 0;
  }
  check(ga.listening, 'aim: listening');
  check(yaw > 0.40 && yaw < 0.55, 'aim: 30 deg/s for 1 s turns the aim by ~0.5 rad to the left', `gyroYaw sum ${f(yaw)}`);
  check(stick === 0, 'aim: moveY / turnX stay 0');
  // tilting the phone (orientation only) does not walk in aim mode
  pose(ga, 20, 40); ga.update(false, 0.016);
  check(ga.state.moveY === 0 && ga.state.turnX === 0, 'aim: a tilted phone gives no stick');

  const gw = mkGyro({ gyroTarget: 'aim', gyroMode: 'whileFiring' });
  pose(gw, 90, 0);
  motion(gw, { alpha: 0, beta: 0, gamma: 30 }); gw.update(false, 0.016);
  const idle = gw.state.gyroYaw;
  motion(gw, { alpha: 0, beta: 0, gamma: 30 }); gw.update(true, 0.016);
  check(idle === 0 && gw.state.gyroYaw > 0, 'aim + whileFiring: aims only while firing', `idle ${f(idle)}, firing ${f(gw.state.gyroYaw)}`);
  ga.dispose(); gw.dispose();

  // ---- 4. walk ----
  section('4. gyroTarget walk (no smoothing): the stick from the tilt');
  const g = mkGyro();
  let r = walkOf(g);
  check(r[0] === 0 && r[1] === 0, 'no orientation reading yet: stick 0');
  pose(g, REST_BETA); r = walkOf(g);
  check(g.restValid && r[0] === 0 && r[1] === 0, 'the first reading is the rest pose: stick 0');
  pose(g, REST_BETA - 3); r = walkOf(g);
  check(r[0] === 0, 'forward 3 deg: inside the dead zone', f(r[0]));
  pose(g, REST_BETA - 14.5); r = walkOf(g);
  check(near(r[0], 0.5), 'top edge away 14.5 deg = forward 0.5 (moveY +)', f(r[0]));
  pose(g, REST_BETA - 25); r = walkOf(g);
  check(near(r[0], 1), 'top edge away 25 deg = forward 1', f(r[0]));
  pose(g, REST_BETA - 50); r = walkOf(g);
  check(r[0] === 1, 'top edge away 50 deg = clipped to 1', f(r[0]));
  pose(g, REST_BETA + 15); r = walkOf(g);
  check(near(r[0], -0.524, 0.03), 'top edge towards me 15 deg = back (moveY -0.52)', f(r[0]));
  pose(g, REST_BETA + 25); r = walkOf(g);
  check(near(r[0], -1), 'top edge towards me 25 deg = back 1', f(r[0]));
  pose(g, REST_BETA, 30); r = walkOf(g);
  check(near(r[1], 0.5, 0.03) && Math.abs(r[0]) < 0.02, 'right edge down (gamma 30, ~14.5 deg) = right 0.5 (turnX +), no moveY', `${f(r[0])} / ${f(r[1])}`);
  pose(g, REST_BETA, -30); r = walkOf(g);
  check(near(r[1], -0.5, 0.03), 'left edge down = left (turnX -0.5)', f(r[1]));
  pose(g, REST_BETA, 70); r = walkOf(g);
  check(r[1] === 1, 'a big sideways tilt = clipped to 1', f(r[1]));
  pose(g, REST_BETA - 20, 30); r = walkOf(g);
  check(r[0] > 0.4 && r[1] > 0.6, 'forward and right together: both axes', `${f(r[0])} / ${f(r[1])}`);

  section('5. gyroSens, mode, target switch');
  const gs = mkGyro({ gyroSens: 2 });
  pose(gs, REST_BETA); walkOf(gs); pose(gs, REST_BETA - 14.5); r = walkOf(gs);
  check(near(r[0], 1), 'gyroSens 2: 14.5 deg = full deflection', f(r[0]));
  const gf = mkGyro({ gyroMode: 'whileFiring' });
  pose(gf, REST_BETA); gf.update(false, 0.016); pose(gf, REST_BETA - 25); gf.update(false, 0.016);
  check(near(gf.state.moveY, 1), 'whileFiring in walk behaves as always (not firing, stick still works)', f(gf.state.moveY));
  const go = mkGyro({ gyroMode: 'off' });
  pose(go, REST_BETA); go.update(false, 0.016); pose(go, REST_BETA - 25); go.update(false, 0.016);
  check(!go.listening && go.state.moveY === 0, 'gyroMode off: no listeners, no stick');
  // switch to aim and back: the stick is released, the rest pose is taken again
  g.controls.gyroTarget = 'aim'; g.update(false, 0.016);
  check(g.state.moveY === 0 && g.state.turnX === 0, 'switched to aim (pause settings): the stick is released');
  g.controls.gyroTarget = 'walk'; pose(g, 30); g.update(false, 0.016);
  check(g.state.moveY === 0, 'back to walk: the current pose is the new rest pose (no jump)', f(g.state.moveY));
  pose(g, 15); r = walkOf(g);
  check(near(r[0], (15 - T.walkDeadZoneDeg) / (T.walkFullDeg - T.walkDeadZoneDeg), 0.03), 'and the tilt counts from it', f(r[0]));

  section('6. Rest pose: recalibrate(), pause, smoothing');
  const gr = mkGyro();
  pose(gr, REST_BETA); walkOf(gr); pose(gr, REST_BETA - 25); r = walkOf(gr);
  check(near(r[0], 1), 'before: forward 1', f(r[0]));
  gr.recalibrate(); r = walkOf(gr);
  check(r[0] === 0 && r[1] === 0, 'recalibrate(): the current pose becomes the rest pose, stick 0', f(r[0]));
  pose(gr, REST_BETA - 25 - 15); r = walkOf(gr);
  check(near(r[0], 0.524, 0.03), 'and 15 deg further = 0.52 from the new rest pose', f(r[0]));
  gr.setEnabled(false); gr.update(false, 0.016);
  check(gr.state.moveY === 0 && !gr.listening, 'paused: stick released, listeners removed');
  gr.setEnabled(true); r = walkOf(gr);
  check(r[0] === 0 && !gr.restValid, 'resumed: no reading yet, stick 0');
  pose(gr, 10); r = walkOf(gr);
  check(gr.restValid && r[0] === 0, 'the first reading after the resume is the new rest pose (the phone may have moved in the pause)');
  gr.dispose();
  check(!gr.listening, 'dispose(): no listeners');

  const gm = mkGyro({}, GYRO_TUNING);   // with the default smoothing
  pose(gm, REST_BETA); walkOf(gm); pose(gm, REST_BETA - 25);
  const first = walkOf(gm)[0];
  let settled = first;
  for (let i = 0; i < 40; i++) settled = walkOf(gm)[0];
  check(first > 0 && first < 0.5 && near(settled, 1, 0.01), 'smoothing: the first frame moves only part of the way, then settles at 1', `${f(first)} -> ${f(settled)}`);

  // ---- 7. InputManager: sum with the touch joystick, centre button ----
  section('7. InputManager: sum with the joystick, centre button recalibrates');
  const el = document.createElement('div');
  const controls = mkControls({ legsMode: 'strafeAlign' });
  let im = null;
  try {
    im = new InputManager({ element: el, keybindings: KEYBINDINGS, controls, inputCfg: ARENA_INPUT, layoutCfg: CONTROL_LAYOUT });
    im.gyro.cfg = NO_SMOOTH;
    im.gyro.screenAngle = 0; im.gyro.screenRightX = 1; im.gyro.screenRightY = 0;   // natural orientation, whatever the desktop reports
    const orient = (beta, gamma = 0) => window.dispatchEvent(new DeviceOrientationEvent('deviceorientation', { beta, gamma, alpha: 0 }));
    const frame = () => im.update(0.016);
    orient(REST_BETA); frame();   // rest pose
    orient(REST_BETA - 14.5); frame();
    check(near(im.actions.moveY, 0.5), 'gyro alone: actions.moveY 0.5', f(im.actions.moveY));
    im.touch.state.moveY = 0.3; frame();
    check(near(im.actions.moveY, 0.8), 'plus the touch joystick 0.3: 0.8', f(im.actions.moveY));
    im.touch.state.moveY = 0.9; frame();
    check(im.actions.moveY === 1, 'plus 0.9: clipped to 1', f(im.actions.moveY));
    im.touch.state.moveY = -0.3; frame();
    check(near(im.actions.moveY, 0.2), 'opposite joystick -0.3: 0.2', f(im.actions.moveY));
    im.touch.state.moveY = 0;
    orient(REST_BETA, 30); frame();
    check(near(im.actions.turnX, 0.5, 0.03) && Math.abs(im.actions.moveY) < 0.02, 'sideways tilt goes to actions.turnX', `${f(im.actions.moveY)} / ${f(im.actions.turnX)}`);
    check(im.actions.aimYaw === 0 && im.actions.aimPitch === 0, 'walk adds nothing to the aim', `${f(im.actions.aimYaw)} / ${f(im.actions.aimPitch)}`);
    orient(REST_BETA - 25); frame();
    check(near(im.actions.moveY, 1) && near(im.actions.turnX, 0), 'forward 25 deg: moveY 1', `${f(im.actions.moveY)} / ${f(im.actions.turnX)}`);
    im.keyboardMouse.state.centerTorso = true; frame();   // the centre button (the stick still reads the old rest pose this frame)
    frame();
    check(im.actions.moveY === 0 && im.actions.turnX === 0, 'the centre button: the current pose is the new rest pose, stick 0', `${f(im.actions.moveY)} / ${f(im.actions.turnX)}`);
    orient(REST_BETA - 25 - 15); frame();
    check(near(im.actions.moveY, 0.524, 0.03), 'and the tilt counts from the new rest pose (15 deg = 0.52)', f(im.actions.moveY));
    im.setEnabled(false);
    check(im.actions.moveY === 0 && im.gyro.state.moveY === 0, 'paused: moveY 0');
  } catch (e) {
    check(false, 'InputManager part threw', String(e && e.stack || e));
  } finally {
    if (im) im.dispose();
  }
  [g, gs, gf, go, gm].forEach((x) => x.dispose());
}

// ---- 8. PlayerController: the stick's X axis follows legsMode ----
section('8. PlayerController: turnX of the gyro stick follows legsMode');
try {
  const a = { moveY: 0.5, turnX: 0.5 };
  const pcTurn = new PlayerController({}, 1, 'turn');
  const pcStrafe = new PlayerController({}, 1, 'strafe');
  const pcAlign = new PlayerController({}, 1, 'strafeAlign');
  check(pcTurn.turnInput(a) === 0.5 && pcTurn.strafeInput(a) === 0, 'turn: turnX turns the legs');
  check(pcStrafe.turnInput(a) === 0 && pcStrafe.strafeInput(a) === 0.5, 'strafe: turnX side-steps');
  check(pcAlign.turnInput(a) === 0 && pcAlign.strafeInput(a) === 0.5, 'strafeAlign: turnX side-steps (the legs follow the aim)');
} catch (e) {
  check(false, 'PlayerController part threw', String(e && e.stack || e));
}

log(`\n<b>${failures === 0 ? '<span class="ok">ALL OK</span>' : `<span class="bad">${failures} FAILED</span>`}</b>`);
window.gyroTestFailures = failures;
