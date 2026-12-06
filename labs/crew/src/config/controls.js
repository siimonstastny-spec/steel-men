// Controls settings (settings.controls in the profile). Shape and ranges are fixed by docs/blocks/_interface.md;
// the arena reads only settings.controls and fills missing fields from CONTROLS_DEFAULTS.

export const CONTROLS_DEFAULTS = {
  mouseSensX: 1.0,   // 0.1-3
  mouseSensY: 1.0,   // 0.1-3
  invertY: false,
  legsMode: 'turn',  // 'turn' | 'strafe' | 'strafeAlign' - what A/D, joystick X and left pad stick do (see LEGS_MODES)
  touchFireButtons: false, // show the big L / R fire buttons on the touch screen (default: double tap + hold fires)
  touchSens: 1.0,    // 0.1-3 aim sensitivity of the touch drag (separate from the mouse)
  touchScale: 1.0,   // 0.7-1.4 size of the touch controls
  leftHanded: false, // mirrors the touch layout
  gyroMode: 'off',   // 'off' | 'whileFiring' | 'always' (phone tilt adds fine aim, see src/input/GyroSource.js)
  gyroSens: 1.0,     // 0.1-3
  walkBob: 0.2,      // 0-1 cockpit bob while walking
};

/** Allowed ranges of the numeric controls (min, max, step of the sliders; Profile.js clamps saved values) */
export const CONTROLS_RANGES = {
  mouseSensX: { min: 0.1, max: 3, step: 0.1 },
  mouseSensY: { min: 0.1, max: 3, step: 0.1 },
  touchSens: { min: 0.1, max: 3, step: 0.1 },
  touchScale: { min: 0.7, max: 1.4, step: 0.1 },
  gyroSens: { min: 0.1, max: 3, step: 0.1 },
  walkBob: { min: 0, max: 1, step: 0.05 },
};

/** Values of legsMode in display order (i18n: settings.controls.legsMode.<value>): turn the legs / side-step /
 *  side-step with the legs turning towards the aim direction. The command (turn / strafe / legsAlign) is built by C2. */
export const LEGS_MODES = ['turn', 'strafe', 'strafeAlign'];

/** Gyroscope tuning (src/input/GyroSource.js); the player's part is settings.controls.gyroMode / gyroSens / invertY */
export const GYRO_TUNING = {
  aimScale: 1.0,           // x gyroSens: 1 = turning the phone by N degrees turns the aim by N degrees
  deadZoneDps: 1.0,        // soft dead zone on the rotation rate (deg/s): hand tremor / sensor noise
  smoothSeconds: 0.03,     // low-pass time constant of the rotation rate (0 = no smoothing)
  maxEventSeconds: 0.1,    // longest gap between sensor events that is integrated (after a stall the gap is cut)
  maxRadPerFrame: 0.35,    // sanity cap of the gyro aim delta per frame (~20 degrees)
};

/** Values of gyroMode in display order (i18n: settings.controls.gyroMode.<value>) */
export const GYRO_MODES = ['off', 'whileFiring', 'always'];
