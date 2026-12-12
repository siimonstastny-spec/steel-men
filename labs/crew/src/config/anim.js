// Mech animation from the RTS skeleton (block C57, src/anim/**). The clips, sides, marks and timing are data
// (data/animation.json); here only code constants of the view. Re-exported by src/config.js (until the coordinator adds
// the line, src/anim and src/view import this file directly).

/** Animation data file (path from the project root, MODEL_ROOT_URL) */
export const ANIM_DATA_PATH = 'data/animation.json';

/**
 * Drawing of animated mechs (MechAnimator, MechsView). Graphics level: GRAPHICS.anim[effectDensity] (src/config/graphics.js)
 * says how often far / off-screen mechs recompute their pose; the distances are here.
 */
export const ANIM_VIEW = {
  farDistance: 70,          // m from the own mech (or the camera) beyond which a mech counts as far
  offscreenRadius: 8,       // m: bounding sphere of a mech for the off-screen test (MechsView.setCamera)
  maxFrameDt: 0.1,          // s: a longer frame (hidden tab) advances the animation by at most this
  maxInterpTicks: 8,        // ArmTracker: samples further apart than this (ticks) jump instead of interpolating
                            // (network client: snapshots come every 2 ticks, a lost packet makes 4-6)
};

/**
 * Source reference check (src/anim/source.js): the fingerprint of each used clip in data/animation.json 'clips' is
 * compared with the loaded skeleton. tracks / keys must match exactly; duration and sum (sum of |values|) with these
 * tolerances (float rounding differs between the measuring script and the browser).
 */
export const ANIM_SOURCE = {
  durationEps: 1e-3,        // s
  sumRelEps: 1e-3,          // relative difference of the value sum
  sumDecimals: 3,           // rounding of a printed sum (anim-lab "re-measure")
  timeDecimals: 4,          // rounding of a printed duration
  sectionDecimals: 3,       // rounding of printed section from / to
};

/**
 * [C71] Attack clips by the ARM SET the model draws (as RTS MechAnimator.attack / clipsForSet). AnimLibrary.attackFor(type,
 * set, side): set redirect (data/rts/stats.json rules.combat.attackClipSet) -> own clips 'RobotParts<Set>_*' moving that arm -> the set's stand-in
 * (data/rts/stats.json standInSet / standInModel, a Crew deviation) -> the weapon type table (data weapons). Measured
 * sections (data sets) win; without them only autoTypes get automatic sections from the RTS hitAt:
 *   hit = hitAt x clip length, ready = hit x readyShare, end = hit + (clip end - hit) x endShare, raise from raiseFrom.
 * Shares measured 2026-12-11 on the hand-measured sets (Basic, HammerHand, KatanaSword, LaserSword): ready / hit 0.53-0.74,
 * (end - hit) / (clip end - hit) 0.33-0.91. docs/anim/GUIDE.md section 3.
 */
export const ANIM_SETS = {
  basicSet: 'Basic',          // set of a Basic arm / no part: plays the weapon type table (weapons.melee = the Basic set, measured)
  clipPrefix: 'RobotParts',   // RTS clip names of a set: RobotParts<Set>_RobotSkeleton_animNN
  autoTypes: ['melee'],       // Crew weapon types that take a set's clips with AUTOMATIC sections (others: measured only)
  typeOnlyTypes: ['laser'],   // Crew weapon types that never take set clips (a beam holds the hit pose: weapons.<type> only)
  raiseFrom: 0,               // s: every RTS attack clip starts in the combat stance
  readyShare: 0.68,           // ready (end of raise = start of wind-up) as a share of hit
  endShare: 0.6,              // end of the follow-through as a share of hit -> clip end
  defaultHitAt: 0.5,          // RTS data/stats.json defaults.weapon.hitAt - only when stats.json cannot be read
  defaultAttackTime: 1.5,     // RTS data/stats.json defaults.weapon.attackTime - the same
  bothArmsRatio: 1.1,         // RTS src/anim/AnimLibrary.js BOTH_ARMS_RATIO: arms moving within this ratio = a two-handed clip
  standInModelSet: /^RobotParts([^/]+)\//,   // set of a stats.json standInModel path ('RobotPartsLaserSword/{side}...')
};

/**
 * [C84] Hover legs (data/rts/stats.json parts.<Set>.legs.mobility.movementType === hoverType, e.g. PhotonJetLegs): the legs
 * play the RTS hover_* clips (models/rts/anim/HoverClips.glb, a sync copy of RTS models/animbase/HoverClips.glb), the
 * torso and arms stand (+ attack clips). Clip choice = copy of the RTS rule (RTS docs/notes/ab1-w4-hover-anim.md, RTS
 * src/config.js HOVER_ANIM): measured from the DRAWN motion in the SKELETON frame (forward = skeleton +Z, side = skeleton
 * +X = the Crew pilot's LEFT, turn + = forward towards skeleton +X = Crew turn left), so hover_strafe / hover_spin /
 * hover_turn (RTS "right" = skeleton +X) play when a Crew mech moves / turns to the pilot's LEFT. Speeds in m/s of the
 * arena (RTS: units/s; Crew walk 11 m/s), rates in rad/s (same as RTS). docs/notes/c84-hover-legs.md.
 */
export const HOVER_ANIM = {
  clipsFile: 'models/rts/anim/HoverClips.glb',   // path from the project root (MODEL_ROOT_URL); missing = hover legs walk
  hoverType: 'hover',          // mobility.movementType of hover legs
  clips: {
    idle: 'hover_idle', move: 'hover_move', back: 'hover_back',
    strafe: 'hover_strafe', strafeLeft: 'hover_strafe_left', spin: 'hover_spin', spinLeft: 'hover_spin_left',
    turn: 'hover_turn', turnLeft: 'hover_turn_left', hit: 'hover_hit', death: 'hover_death',
  },
  velocitySmooth: 0.12,  // s: low-pass time constant of the measured speed / yaw rate (RTS 0.12)
  maxDrawnSpeed: 60,     // m/s: a drawn move faster than this is a position jump (respawn, lift, network snap): ignored (RTS 80 u/s)
  moveOn: 1.5,           // m/s: speed above which the mech counts as moving (RTS 2.5 u/s; Crew accel 5-6 m/s2)
  moveOff: 0.7,          // m/s: ...and below which it stops (hysteresis; RTS 1.2 u/s)
  strafeRatio: 1,        // sideways / forward speed above which the move is a strafe (1 = beyond 45 deg, RTS 1)
  spinOn: 0.7,           // rad/s: yaw rate that starts the turn on the spot (RTS 0.7; Crew legs 0.96 rad/s, hover x2)
  spinOff: 0.35,         // rad/s
  turnOn: 0.4,           // rad/s: yaw rate that turns forward flight into hover_turn (RTS 0.4)
  turnOff: 0.2,          // rad/s
  minHold: 0.3,          // s: a chosen leg clip is kept at least this long (no flicker on the thresholds)
  fade: 0.25,            // s: cross-fade between the leg clips
  hitFade: 0.1,          // s: into / out of hover_hit
  deathFade: 0.2,        // s: into hover_death
  fps: 30,               // frame rate of the clips (RTS blender/notes/hover-clips.md)
  deathLandFrame: 68,    // hover_death: the mech has fallen and lies - the wreck burst comes then (deathLandTime 2.27 s)
};

/**
 * [C84] Cockpit of a hover mech (ArenaView): no step bob - a slow hover instead, scaled by the same setting as the walk
 * bob (settings.controls.walkBob) and the gyroscope damping. The bob frame factor (VIEW bobFrameFactor) still applies.
 */
export const HOVER_VIEW = {
  bobHeight: 0.06,       // m: up / down amplitude of the camera
  bobPeriod: 2.6,        // s: one slow rise and fall
  rollDeg: 0.4,          // deg: slight roll amplitude (period bobPeriod x rollPeriodShare)
  rollPeriodShare: 1.7,  // the roll runs slower than the rise and fall (not in step with it)
};

/** Names given to the extra groups of a MechModel that the clips drive (MechModel.torsoBase / torsoLean) */
export const ANIM_NODES = {
  torsoBase: 'animTorsoBase',   // follows the pelvis (walk bob / sway), parent of model.torso
  torsoLean: 'animTorsoLean',   // the clip's torso rotation, child of model.torso, parent of the torso body and the arms
  headSuffix: '_Head',          // torso node of the head (C58: camera of the head view); same rule as COSMETICS_VIEW.headNodeSuffix
};

/** Dev pages (dev/anim-lab.html, dev/anim-test.html) */
export const ANIM_DEV = {
  background: 0x8a9096,
  groundColor: 0x6b7075,
  fovDeg: 50,
  headFovDeg: 75,
  near: 0.05,
  far: 1000,
  maxPixelRatio: 2,
  teamColor: 0x3a78c8,
  cameraDistance: 22,
  cameraHeight: 9,
  cameraTargetY: 6,
  headForward: 0.15,        // m in front of the head mesh's front edge (anim-lab headReach) for the head view camera
  groundSize: 400,          // m of the ground plane and grid
  gridDivisions: 80,        // grid cells (cell = groundSize / gridDivisions, also the wrap of the moving grid)
  gridCenterColor: 0x50555a,
  gridColor: 0x5c6166,
  gridLift: 0.01,           // m above the ground (no z-fighting)
  slowFactor: 0.25,         // "slow" button time scale
  variantJumpMax: 0.5,      // m: anim-test - largest fist step per frame (1/120 s) allowed outside wind-up / blow
                            // (the variant-switch bug made 2 m; raising / lowering moves ~0.1-0.2 m per frame)
  maxFrameDt: 0.1,          // s: longest frame step of the lab (hidden tab)
  maxSpeed: 20,             // m/s of the speed slider
  timelineHeight: 48,       // px of the clip time line canvas
  testTickHz: 30,           // ticks per second of the phase tests (= rules.sim.hz)
};
