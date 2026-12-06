// Controls settings (settings.controls in the profile). Shape and ranges are fixed by docs/blocks/_interface.md;
// the arena reads only settings.controls and fills missing fields from CONTROLS_DEFAULTS.

export const CONTROLS_DEFAULTS = {
  mouseSensX: 1.0,   // 0.1-3
  mouseSensY: 1.0,   // 0.1-3
  invertY: false,
  touchScale: 1.0,   // 0.7-1.4 size of the touch controls
  leftHanded: false, // mirrors the touch layout
  gyroMode: 'off',   // 'off' | 'whileFiring' | 'always' (used from F1 on)
  gyroSens: 1.0,     // 0.1-3
  walkBob: 0.2,      // 0-1 cockpit bob while walking
};

/** Allowed ranges of the numeric controls (min, max, step of the sliders; Profile.js clamps saved values) */
export const CONTROLS_RANGES = {
  mouseSensX: { min: 0.1, max: 3, step: 0.1 },
  mouseSensY: { min: 0.1, max: 3, step: 0.1 },
  touchScale: { min: 0.7, max: 1.4, step: 0.1 },
  gyroSens: { min: 0.1, max: 3, step: 0.1 },
  walkBob: { min: 0, max: 1, step: 0.05 },
};

/** Values of gyroMode in display order (i18n: settings.controls.gyroMode.<value>) */
export const GYRO_MODES = ['off', 'whileFiring', 'always'];
