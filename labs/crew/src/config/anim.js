// Mech animation on the RTS MechRig (block C121, src/anim/**; before: C57 RobotSkeleton). Clips, sections, mounts, gaits =
// RTS data (data/rts/anim.json, data/rts/stats.json rules.anim, synced); Crew view parameters = data/animation.json; here
// only code constants of the view. Re-exported by src/config.js.

/** Crew animation view data (attack phase timing, shield procedural pose, knock-down tilt; path from the project root) */
export const ANIM_DATA_PATH = 'data/animation.json';

/**
 * Drawing of animated mechs (MechAnimatorV2, MechsView). Graphics level: GRAPHICS.anim[effectDensity] (src/config/graphics.js)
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
 * [C121] MechRig kit of the RTS (block AN1; copies of RTS models/animbase/MechRig.glb, MechClips.glb, data/anim.json made
 * by tools/sync-from-rts.ps1 - never edit them). Values marked "RTS ANIM_V2" are copies of RTS src/config.js ANIM_V2
 * (compare after a sync: docs/notes/c121-anim-v2.md, section on places that drift apart).
 * SIDES (RTS rig.md "Strany"): rig _L = +X = the ROBOT's left. A Crew model faces +Z inside its wraps and its armL / legL
 * sit at model +X (MechV2.js) = the robot's (pilot's) left = sim part leftArm. So Crew armL <-> rig _L, armR <-> rig _R
 * (RTS slot 'rightArm' is RTS naming of +X; it does not exist in Crew). The ONE place of this mapping: sideOfArm.
 */
export const ANIM_RIG = {
  rigFile: 'models/rts/anim/MechRig.glb',     // path from the project root (MODEL_ROOT_URL)
  clipFile: 'models/rts/anim/MechClips.glb',
  dataPath: 'data/rts/anim.json',             // clips meta (sections, layer, feet), gaits, mounts, rig limits, aliases
  rigHipHeight: 18.22,                        // RTS ANIM_V2.rigHipHeight: leg scale = hip height of the leg set / this
  basicSet: 'Basic',                          // arm set of a Basic arm / no part (armSet.js)
  sideOfArm: { armL: 'L', armR: 'R' },        // Crew side -> rig suffix (see SIDES above)
  // rig node -> group of a MechModel (MechV2.js V2_NODES; the thighs are renamed legL / legR by MechModel). The torso is
  // special: its rotation (with the pelvis') goes to MechModel.torsoLean, the pelvis offset to torsoBase. The head stays
  // fixed (V2 head group is not pivoted at the neck).
  nodeOfRig: {
    pelvis: 'V2_Pelvis',
    thigh_L: 'legL', shin_L: 'V2L_Shin', foot_L: 'V2L_Foot',
    thigh_R: 'legR', shin_R: 'V2R_Shin', foot_R: 'V2R_Foot',
    shoulder_L: 'V2L_Upper', forearm_L: 'V2L_Fore', hand_L: 'V2L_Fist',
    shoulder_R: 'V2R_Upper', forearm_R: 'V2R_Fore', hand_R: 'V2R_Fist',
  },
  defaultGait: 'standard',                    // RTS ANIM_V2.defaultGait (legs without rules.anim.rig.<set>.legs.gait)
  moveOn: 0.5,                                // m/s of the legs above which the gait plays (below: idle / turn)
  moveFade: 0.2,                              // s: idle <-> gait weight
  sprintFade: 0.3,                            // s: walk <-> run weight (run = the sim's sprint, Shift; user C121)
  turnOn: 0.4, turnOff: 0.2,                  // rad/s of the legs' yaw standing: turn_<gait> on / off (hysteresis)
  yawSmooth: 0.12,                            // s: low-pass of the measured leg yaw rate
  torsoShare: 1,                              // share of the clips' torso turn (pelvis x torso) the torsoLean group takes
  armTorsoShare: 1,                           // share of an arm clip's torso keys (melee lean / turn, aim_heavy brace)
  // aim (RTS ANIM_V2.aimSmooth / aimFeedback): the hold clip points the barrel straight ahead (mounts.<m>.holdPitch =
  // its own pitch); the shoulder turns by the sim's aim pitch clamped to mounts.<m>.aimLimits, smoothed by aimSmooth;
  // every pose the barrel axis (mounts.<m>.axisGltf on its joint) is measured and the pitch bias follows the error by gain
  aimSmooth: 0.12,
  aimFeedback: { gain: 0.3, maxDeg: 40 },
  timeEps: 1e-4,                              // s: clips are sampled at most at duration - timeEps (last key, no wrap)
  weightEps: 1e-4,                            // a layer weight at or below this counts as off (air layer)
  fullWeight: 0.99,                           // a layer weight at or above this counts as fully on (aim feedback, IK off in air)
  // [C139] drawn muzzle (view only) = the launch sockets of the drawn arm model (V2 GLB socket_Muzzle_1, socket_Muzzle_1L ...
  // kept by MechV2.js under V2*_Fore / V2*_Fist), name order, shot n of an arm uses socket n % count (RTS rule: copy of RTS
  // src/config.js SHOT_ORIGIN_V2.socketPattern). Mechs whose arm file has none (Earth GunIonPulse / RocketVolley /
  // CannonTank) fall back to muzzleReach: mount joint + axisGltf x reach (V2 file units, an estimate measured from the
  // Earth weapon arms, docs/notes/c121-anim-v2.md)
  muzzleSocket: /^socket_(Muzzle|Missile|Rocket|Laser|LaserLeg|PlasmaLeg|PlasmaGun|Flak|Howitzer|Arc|Torch|EMP)_/i,
  muzzleReach: { forearm: 7, fist: 3, top: 5, heavy: 7 },
  // Crew weapon type -> mount when the drawn arm set has no rules.anim.rig entry (Basic arm with a gun: bots by type)
  mountOfType: { rapid: 'forearm', projectile: 'forearm', missile: 'top', laser: 'fist' },
  defaultMelee: 'fist',                       // melee family of a melee weapon on an arm without rig.melee
  // melee family -> clip bases, the ORDER must match data/rts/stats.json rules.anim.meleeHitTypes.<family> (RTS ANIM_V2.melee);
  // the simulation picks the variant (arm.meleeVariant), the animation plays family[variant % length]
  melee: {
    fist: ['fist_jab', 'fist_hook', 'fist_uppercut'],
    blade: ['blade_slashDiag', 'blade_sweep', 'blade_thrust'],
    blunt: ['blunt_overhead', 'blunt_side'],
    claw: ['claw_grab', 'claw_rake'],
    shield: ['shield_bash'],
    shieldMars: ['shieldMars_bash'],
  },
  recoilOfMount: { forearm: 'rapid', fist: 'beam', top: 'rocket', heavy: 'heavy' },   // RTS ANIM_V2.recoilOfMount
  recoilRapidHold: 1.5,                       // rapid recoil loops while the last shot is younger than this x the interval
  shieldPrefix: 'shield',                     // shield clips <prefix>Raise/Hold/Lower_<rig side> (approved pose L3)
  shieldOfFaction: { mars: 'shieldMars' },    // RTS ANIM_V2.clips.shieldOfFaction (Mars giant plate)
  shieldFadeShare: 0.25,                      // the shield layer eases in over this share of the raise
  air: { prefix: 'jetpack_', phases: { takeoff: 'takeOff', fly: 'fly', land: 'land' } },   // RTS ANIM_V2.clips.air
  // [C133] phase names a flight ability without its own `clips` plays (the RTS dropped the old skeleton clip names
  // RobotPartsJetPack_* from stats.json parts.Jetpack.torso; MechsView.airClip -> setAir maps them to jetpack_<phase>)
  airDefaultClips: Object.freeze({ takeOff: 'takeOff', fly: 'fly', land: 'land' }),
  hitClip: 'hit_front',                       // additive hit reaction (hit())
  // two-bone leg IK (src/anim/v2/LegRetarget.js) - RTS ANIM_V2.legIk (= blender clip_lib.py KNEE_MAX / HIP_PITCH)
  // [C139] coarseIterations: knee bisection steps of the cheap IK (far mechs, graphics GRAPHICS.anim.legIk false): the legs
  // are ALWAYS retargeted - plain rig rotations on V2 legs of other proportions slide the feet (Mercury 13-31 % of the body
  // speed, docs/notes/c139-pre-release-fixes.md); 8 steps = knee within 0.6 deg, the ankle within ~4 cm along the leg
  legIk: { kneeMaxDeg: 145, hipPitchMinDeg: -115, hipPitchMaxDeg: 50, iterations: 24, coarseIterations: 8,
    rollEpsilon: 1e-5, epsilon: 1e-9 },
};

/**
 * [C121] Melee variant counter of the simulation (src/sim/weapons.js, arm.meleeVariant; network snapshot u8): it wraps at
 * this number, a multiple of every family length (1, 2, 3), so variant % length stays the same after the wrap.
 */
export const MELEE_VARIANTS = { wrap: 12 };

/**
 * [C84] Hover legs (data/rts/stats.json parts.<Set>.legs.mobility.movementType === hoverType, e.g. JetPhoton): the legs
 * play the RTS hover_* clips ([C121] in MechClips.glb, converted by RTS AN1 F2 from the old HoverClips.glb), the
 * torso and arms stand (+ attack clips). Clip choice = copy of the RTS rule (RTS docs/notes/ab1-w4-hover-anim.md, RTS
 * src/config.js HOVER_ANIM): measured from the DRAWN motion in the SKELETON frame (forward = skeleton +Z, side = skeleton
 * +X = the Crew pilot's LEFT, turn + = forward towards skeleton +X = Crew turn left), so hover_strafe / hover_spin /
 * hover_turn (RTS "right" = skeleton +X) play when a Crew mech moves / turns to the pilot's LEFT. Speeds in m/s of the
 * arena (RTS: units/s; Crew walk 11 m/s), rates in rad/s (same as RTS). docs/notes/c84-hover-legs.md.
 */
export const HOVER_ANIM = {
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
