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
