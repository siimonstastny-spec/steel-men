// Controls settings (settings.controls in the profile). Shape and ranges are fixed by docs/blocks/_interface.md;
// the arena reads only settings.controls and fills missing fields from CONTROLS_DEFAULTS.
import { LENS } from './lens.js';   // [C64] default lens strength (one place: LENS.defaultStrength)

/**
 * [C38] Version of the saved controls settings (settings.controls.version; the pattern of graphics.version). A saved
 * group without it (or older) is migrated once by Profile.js cleanControls (CONTROLS_MIGRATIONS), then the player's
 * choices hold. Not the transfer code's PROFILE.version (the transfer code carries no settings).
 */
export const CONTROLS_SETTINGS_VERSION = 1;

/** [C38] One-time migrations: a saved controls group older than `version` gets `set` (user 2026-12-07: legs default =
 *  side-step with the legs turning towards the aim; old profiles had the old default 'turn' saved with the rest) */
export const CONTROLS_MIGRATIONS = [
  { version: 1, set: { legsMode: 'strafeAlign' } },
];

export const CONTROLS_DEFAULTS = {
  version: CONTROLS_SETTINGS_VERSION,   // [C38] see CONTROLS_SETTINGS_VERSION
  mouseSensX: 1.0,   // 0.1-3
  mouseSensY: 1.0,   // 0.1-3
  invertY: false,
  legsMode: 'strafeAlign',  // 'turn' | 'strafe' | 'strafeAlign' - what A/D, joystick X and left pad stick do (see LEGS_MODES); [C38] default strafeAlign
  touchFireButtons: false, // show the big L / R fire buttons on the touch screen (default: double tap + hold fires)
  touchSens: 1.0,    // 0.1-3 aim sensitivity of the touch drag (separate from the mouse)
  touchScale: 1.0,   // 0.7-1.4 size of the touch controls
  leftHanded: false, // mirrors the touch layout
  gyroMode: 'off',   // 'off' | 'whileFiring' | 'always' (phone tilt adds fine aim, see src/input/GyroSource.js)
  gyroSens: 1.0,     // 0.1-3 (aim: turn per degree of phone rotation; walk: tilt -> joystick slope)
  gyroTarget: 'aim', // [C47] 'aim' | 'walk' - what the gyroscope controls (see GYRO_TARGETS): the aim, or the legs (tilt = joystick)
  walkBob: 0.2,      // 0-1 cockpit bob while walking
  cabinMotion: 0.25, // [C58] 0-1 share of the animated torso motion the cabin follows; keep = COCKPIT_ARMS.anim.cabinMotion
  aimAssist: 'low',  // 'off' | 'low' | 'medium' | 'high' - aim assist for touch and gamepad (AIM_ASSIST; the mouse has none)
  hudLevel: 'full',  // [C32] 'full' | 'light' | 'clear' - cockpit / HUD level (see HUD_LEVELS); [C38] shown in the Game tab
  hudScale: 1.0,     // [C38] 0.7-1.4 size of the 2D HUD (DOM HUD + glass HUD; not the 3D cockpit, not the touch controls)
  crosshair: 'gapCross',      // [C38] crosshair shape (CROSSHAIRS)
  crosshairColor: 'cockpit',  // [C38] crosshair colour (CROSSHAIR_COLORS; 'cockpit' = the glass glow of the cockpit in use)
  lens: LENS.defaultStrength, // [C64] 0-1 curved screen edges ([C73] barrel, world only; 0 = off: no extra pass), src/config/lens.js
  rearView: false,   // [C65] small rear camera picture at the screen edge (src/view/RearView.js, REAR_VIEW); off = no cost
  healthBars: true,  // [C142 round 2] Steelfront HP bars over units (src/view/SteelfrontHealthBars.js; user 2026-12-17: own switch)
};

/** [C38] Controls fields edited in the Game tab (HUD section): the Controls tab's reset leaves them alone; [C64] + lens;
 *  [C65] + rearView; [C142] + healthBars */
export const HUD_SETTING_KEYS = ['hudLevel', 'hudScale', 'crosshair', 'crosshairColor', 'lens', 'rearView', 'healthBars'];

/** Allowed ranges of the numeric controls (min, max, step of the sliders; Profile.js clamps saved values) */
export const CONTROLS_RANGES = {
  mouseSensX: { min: 0.1, max: 3, step: 0.1 },
  mouseSensY: { min: 0.1, max: 3, step: 0.1 },
  touchSens: { min: 0.1, max: 3, step: 0.1 },
  touchScale: { min: 0.7, max: 1.4, step: 0.1 },
  gyroSens: { min: 0.1, max: 3, step: 0.1 },
  walkBob: { min: 0, max: 1, step: 0.05 },
  cabinMotion: { min: 0, max: 1, step: 0.05 },   // [C58]
  hudScale: { min: 0.7, max: 1.4, step: 0.05 },   // [C38]
  lens: { min: 0, max: 1, step: 0.05 },           // [C64] curved screen edges, 0 = off
};

/**
 * [C38] HUD size (settings.controls.hudScale): shapes (crosshair, rings, bars, glass drawings) follow the value, text
 * never goes below minTextScale of its design size (the smallest DOM HUD text is 10 px -> 8.5 px; glass labels the same
 * share) so 0.7 stays readable. Glass HUD groups scale around their own anchors (side clusters around the rail of their
 * side, so they grow inwards and never past the screen edge).
 * [C46] The DOM HUD also scales with the view (ARENA_HUD.view): both floors apply to the product view x hudScale in real
 * CSS px (text never below minTextScale of its design size, DOM shapes - crosshair, lock ring, hit arcs - never below
 * minShapeScale). On a 360-390 px high phone the DOM text therefore sits at the floor for every hudScale.
 */
export const HUD_SCALE = {
  minTextScale: 0.85,
  minShapeScale: 0.6,
};

/** [C38] Crosshair shapes in display order (i18n: settings.game.crosshair.<key>); drawing: CROSSHAIR_SHAPES */
export const CROSSHAIRS = ['gapCross', 'dot', 'ringDot', 'chevron', 'brackets', 'crossDot'];

/**
 * [C38] Crosshair drawings: inline SVG in a box of `size` CSS px around the centre (viewBox -half..half), stroked with the
 * crosshair colour over a dark rim. lines: path data (stroke), dots: [x, y, r] (filled), rings: [x, y, r] (stroke).
 * The DOM HUD and the settings preview both draw them (arenaStyles.js crosshairSvg).
 */
export const CROSSHAIR_SHAPES = {
  size: 32,
  stroke: 2,
  rim: 1.5,                       // dark rim added on each side of a stroke
  rimColor: 'rgba(0, 0, 0, 0.55)',
  shapes: {
    gapCross: { lines: ['M-12 0H-4M4 0H12M0 -12V-4M0 4V12'], dots: [], rings: [] },
    dot: { lines: [], dots: [[0, 0, 2.5]], rings: [] },
    ringDot: { lines: [], dots: [[0, 0, 1.6]], rings: [[0, 0, 10]] },
    chevron: { lines: ['M-8 7L0 0L8 7'], dots: [], rings: [] },
    brackets: { lines: ['M-11 -6V-11H-6M6 -11H11V-6M11 6V11H6M-6 11H-11V6'], dots: [], rings: [] },
    crossDot: { lines: ['M-12 0H-5M5 0H12M0 -12V-5M0 5V12'], dots: [[0, 0, 1.6]], rings: [] },
  },
};

/** [C38] Crosshair colours in display order (i18n: settings.game.crosshairColor.<key>); 'cockpit' = the cockpit's
 *  glass glow (data/cockpit.json, the cockpit of the torso in use), the rest = CROSSHAIR_COLOR_VALUES */
export const CROSSHAIR_COLORS = ['cockpit', 'white', 'green', 'cyan', 'yellow', 'orange', 'red', 'magenta'];
export const CROSSHAIR_COLOR_VALUES = {
  white: '#f2f4f6',
  green: '#5cff7a',
  cyan: '#46e8ff',
  yellow: '#ffe14a',
  orange: '#ff9a3c',
  red: '#ff4a4a',
  magenta: '#ff5ce1',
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
  // [C47] gyroTarget 'walk': the tilt of the phone from its rest pose is a joystick (forward / back -> moveY, sideways
  // -> turnX). deflection = (|tilt| - walkDeadZoneDeg) / (walkFullDeg - walkDeadZoneDeg), clamped to 0..1, x gyroSens
  // (the sensitivity steepens the slope; the dead zone stays the same, it is hand tremor), the sign is the tilt side.
  walkDeadZoneDeg: 4,      // tilt from the rest pose that does nothing (deg)
  walkFullDeg: 25,         // tilt from the rest pose that is the full deflection at gyroSens 1 (deg)
  walkSmoothSeconds: 0.06, // low-pass time constant of the tilt angles (0 = no smoothing)
};

/** Values of gyroMode in display order (i18n: settings.controls.gyroMode.<value>) */
export const GYRO_MODES = ['off', 'whileFiring', 'always'];

/** [C47] Values of gyroTarget in display order (i18n: settings.controls.gyroTarget.<value>): aim = the phone's rotation
 *  adds fine aim (as before), walk = the phone's tilt is the leg joystick (legsMode still decides what its X axis does) */
export const GYRO_TARGETS = ['aim', 'walk'];

/** Values of aimAssist in display order (i18n: settings.controls.aimAssist.<value>) */
export const AIM_ASSIST_LEVELS = ['off', 'low', 'medium', 'high'];

/**
 * [C32] Values of hudLevel in display order (i18n: [C38] settings.game.hudLevel.<value>): full = the faction's helmet
 * with the mask console (screens, ears, joysticks), light = only the helmet's visor edge, instruments and control
 * targets projected on the glass, clear = only the glass projection. Switchable in the pause Settings at once.
 */
export const HUD_LEVELS = ['full', 'light', 'clear'];

/**
 * Aim assist (block C8, src/game/AimAssist.js): client side only - it moves the aim target (and with `turnLegs` the
 * leg turn) of the player's command, the simulation is unchanged. Active for touch (without pointer lock) and gamepad;
 * the mouse aims precisely by itself and gets none (also fair in network play).
 * Target = the visible living enemy mech closest to the crosshair inside the cone and range; aim point = its torso.
 * Per level:
 *   coneDeg       a new target must be this close to the crosshair (yaw and pitch, degrees)
 *   keepConeDeg   the current target is kept while within this (hysteresis: larger than coneDeg)
 *   range         m
 *   strength      share of the aim error removed per second (exponential pull; higher = stickier)
 *   maxRateDeg    the pull never turns the aim faster than this (deg/s); the torso's own turn rate limits it too
 *   turnLegs      the legs turn towards the target once it is turnLegsBeyondDeg off the legs (the torso never hits ±90°)
 * Breaking away (block C23): the player's own aim with a part AWAY from the target (faster than awayDeadDegPerSec)
 * gets no pull that frame; once breakAwayDeg of such aim add up the target is let go and not taken again for
 * releaseSeconds (the same after it left keepConeDeg). Aiming towards the target / holding still pulls as before.
 * C23 levels (user: medium was too sticky): medium strength 6 -> 3.5, maxRateDeg 45 -> 25, keepConeDeg 16 -> 12.5
 * (coneDeg 12 -> 10 to stay inside it); low and high scaled by the same shares (strength ~0.6, rate ~0.55, keep ~0.8).
 */
export const AIM_ASSIST = {
  retargetSeconds: 0.1,    // target choice / line of sight checked this often (raycasts)
  switchShare: 0.6,        // another target takes over only when it is this share closer to the crosshair (no jumping)
  overrideDegPerSec: 150,  // the player's own aim faster than this (flick to another target) suspends the pull that frame
  awayDeadDegPerSec: 3,    // [C23] own aim away from the target slower than this counts as holding (finger tremor)
  breakAwayDeg: 3,         // [C23] this much own aim away from the target (summed) lets the target go
  awayDecayPerSec: 4,      // [C23] the sum fades this fast (1/s) while the player holds / aims towards the target
  releaseSeconds: 0.8,     // [C23] a target let go is not taken again for this long
  turnLegsBeyondDeg: 45,   // high: legs start turning when the target is this far off the legs ...
  turnLegsStopDeg: 10,     // ... and stop once it is this close again
  turnLegsGain: 2.5,       // leg turn command per radian of target bearing off the legs
  levels: {
    low: { coneDeg: 4.5, keepConeDeg: 5.5, range: 220, strength: 1.5, maxRateDeg: 7, turnLegs: false },
    medium: { coneDeg: 10, keepConeDeg: 12.5, range: 260, strength: 3.5, maxRateDeg: 25, turnLegs: false },
    high: { coneDeg: 25, keepConeDeg: 55, range: 320, strength: 12, maxRateDeg: 200, turnLegs: true },
  },
};
