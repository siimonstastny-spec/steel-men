// Arena (blocks C1, C2): simulation rules that are geometry rather than balance, AI tuning, view, cockpit, HUD and
// input constants. Balance (speeds, turn rates, weapons, heat, part HP, AI difficulty, modes) lives in
// data/balance.json, arena layouts in data/arenas/<id>.json.
// Units: metres, seconds, radians unless the name says Deg / Px. Angles: yaw 0 = facing -Z, positive yaw = turn left
// (counter-clockwise seen from above), positive pitch = up. Colours are 0xRRGGBB (grey PoC, tuned at the end).

/** Fixed-step simulation (src/sim). Passed into ArenaSim by Arena.js - the simulation imports no config itself. */
export const ARENA_SIM = {
  hz: 30,                    // ticks per second
  maxFrameSeconds: 0.25,     // a longer frame (hidden tab, stall) is cut to this, the rest of the time is dropped
  maxTicksPerFrame: 8,       // safety cap of fixed steps per drawn frame
  maxProjectiles: 256,       // projectile pool (player + enemies)
  maxEvents: 128,            // events per tick (fire, hit, impact...) read by the view
  maxShotsPerTick: 4,        // a weapon firing faster than the tick rate fires up to this many shots in one tick
  aimRange: 600,             // the arms converge on the first thing along the aim ray up to this distance
  aimMinDistance: 12,        // convergence point never closer than this (muzzles sit beside the eye)
  spreadSigmas: 2,           // spread = sum of this many uniform rolls (a cheap bell curve), scaled to the weapon spread
  losClearance: 0.5,         // line-of-sight ray of the turret ends this far before the player (no self-hit)
  turretAimHeight: 0.6,      // the turret aims at this share of the player mech's height
  wallThickness: 2,          // boundary walls (projectile hits, view)
  startSeed: 'crew-arena',   // seed when Arena.js is not given one (a fresh random seed is used per round)
};

/**
 * Mech body (block C2: the player and the AI mechs are the same entity), shared by sim and view: collision circle,
 * eye, hit zones (= parts) and weapon mounts. Part HP comes from balance.mechs.<id>.parts[part id].
 * Part box = [minX, minY, minZ, maxX, maxY, maxZ] in the mech's local frame (-Z = front, x = right, pivot on the ground).
 * frame: 'legs' (turns with the legs) | 'torso' (turns with the torso). role: 'leg' (slows the mech when damaged),
 * 'core' (destroyed = mech destroyed), 'arm' (destroyed = falls off with its weapons, gone from hit tests).
 * Mount = a weapon slot: the part that carries it, the command flag that fires it, and the muzzle relative to the eye
 * in the torso frame (x right, y up, z back = +Z). balance.mechs.<id>.weapons[i] goes into mounts[i].
 */
export const MECH_SHAPE = {
  radius: 3.2,               // collision circle on the ground
  height: 10,                // overall height (turret aim)
  eyeHeight: 8,              // cockpit eye above the ground
  eyeForward: 0.8,           // eye ahead of the torso pivot (torso frame, -Z forward)
  parts: [
    { id: 'leftLeg', role: 'leg', frame: 'legs', box: [-2.0, 0, -1.1, -0.35, 4.6, 1.1] },
    { id: 'rightLeg', role: 'leg', frame: 'legs', box: [0.35, 0, -1.1, 2.0, 4.6, 1.1] },
    { id: 'torso', role: 'core', frame: 'torso', box: [-2.3, 4.6, -1.8, 2.3, 9.4, 1.6] },
    { id: 'leftArm', role: 'arm', frame: 'torso', box: [-3.8, 4.9, -2.8, -2.3, 8.4, 1.0] },
    { id: 'rightArm', role: 'arm', frame: 'torso', box: [2.3, 4.9, -2.8, 3.8, 8.4, 1.0] },
  ],
  mounts: [
    { part: 'leftArm', trigger: 'fireLeft', muzzle: { x: -3.0, y: -2.2, z: -1.5 } },
    { part: 'rightArm', trigger: 'fireRight', muzzle: { x: 3.0, y: -2.2, z: -1.5 } },
  ],
};

/**
 * AI tuning (src/ai) that is behaviour geometry rather than balance; the difficulty levels (reaction, aim error, heat
 * discipline, retreat...) live in balance.ai.difficulty. Passed in through rules.ai (the AI imports no config).
 */
export const ARENA_AI = {
  thinkSeconds: 0.2,           // perception / decision interval (staggered per mech)
  feelerSeconds: 1.0,          // obstacle look-ahead = current speed x this ...
  feelerMin: 9,                // ... but at least this many metres
  feelerStepDeg: 30,           // blocked heading: alternatives are tried in steps of this angle ...
  feelerSteps: 5,              // ... this many to each side
  feelerRadiusShare: 0.9,      // feelers test obstacles grown by this share of the mech radius (a touching mech can leave)
  turnGain: 2.5,               // leg turn command per radian of heading error
  turnInPlaceDeg: 75,          // heading error above which the mech stops to turn
  reverseBeyondDeg: 95,        // a heading further than this from the threat is walked backwards (legs face the threat,
                               // so the target stays within the torso's ±90°)
  arriveDistance: 6,           // a goal point closer than this is reached
  rangeBand: 15,               // distance error (m) for a full approach / back-off heading
  closeInBeyond: 30,           // engaging a target this far (m) past the preferred distance: run straight at it (approach
                               // heading, sprint, move energy) instead of circling - a brawler must reach fist range
  orbitAngleDeg: 65,           // heading off the threat bearing at the preferred distance (target stays in torso reach)
  approachAngleDeg: 20,        // heading off the bearing when far too far
  backOffAngleDeg: 160,        // heading off the bearing when far too close (walked backwards)
  orbitFlipSeconds: [4, 9],    // orbit direction flips after a random time in this range
  engageStrafe: true,          // engaging mechs that can strafe (balance strafeSpeedShare > 0) keep their legs on the
                               // threat and combine throttle + side step towards the orbit heading
  coverMinHeight: 6.5,         // only obstacles at least this high hide a mech
  coverMargin: 2.0,            // cover point this far behind the obstacle (plus the mech radius)
  coverRecheckSeconds: 2.5,    // cover point is searched again this often while it is used
  stuckSeconds: 1.5,           // moving this long ...
  stuckDistance: 2,            // ... less than this far = stuck (orbit flips, new goal)
  memorySeconds: 6,            // a target out of sight is chased to where it was seen for this long, then hunted
  aimWanderSeconds: 0.9,       // aim error picks a new random offset this often (it drifts towards it)
  aimWanderRate: 3,            // drift speed of the aim error towards its target offset (1/s)
  sprintBeyond: 60,            // sprint towards a goal further than this ...
  sprintHeatShare: 0.45,       // ... while the heat is below this share
  coverExitHeatShare: 0.35,    // leaves cover when the heat dropped below this share
  coverArriveDistance: 1.5,    // a cover point is reached this close (well under coverMargin + radius: still hidden)
  retreatWeight: 0.6,          // retreating: cover points score better by this x their distance from the threat
  retreatMaxSeconds: 12,       // a retreat ends after this long (once the heat is below coverExitHeatShare) ...
  retreatCooldownSeconds: 20,  // ... and starts again at the earliest this long after it ended
  seedMix: 0x9e3779b1,         // golden-ratio mix of the mech index into the round seed (brain rng)
  errPitchShare: 0.6,          // vertical aim error vs. horizontal
  wanderJitter: 0.4,           // aim error re-roll interval varies by ± this share
  minThrottle: 0.3,            // throttle never drops below this while walking (except turning in place)
  turnThrottle: 0.15,          // throttle while turning in place
  sprintAlignDeg: 20,          // sprints only when the legs are within this of the heading
  aimMinDistance: 1,           // aim pitch is computed over at least this ground distance (m; no division by ~0)
  feelerHeight: 1,             // feelers run at this height through the obstacle boxes (any obstacle blocks walking)
  feelerTop: 1e4,              // obstacle boxes count as this high for walking (infinitely high)
  laserHeatLookahead: 0.5,     // a beam is started only when this many seconds of its heat stay under the heat cap
  energyAttackBelowHeat: 0.5,  // engaging: attack energy split below this heat share, balanced above
  threatMemorySeconds: 3,      // [C20] free for all: a mech that hit the bot this recently ...
  threatDistanceShare: 0.5,    // ... counts as this much nearer when the bot picks its target (most dangerous first)
};

/**
 * Target bodies (sim hit zones + view boxes). Box = [minX, minY, minZ, maxX, maxY, maxZ] in the target's local frame
 * (-Z = its front). `critical`: the target is destroyed when this zone reaches 0 HP. `turns`: the zone rotates with the
 * turret head (target.aimYaw) instead of the body (target.yaw). Zone HP comes from balance.targets.<kind>.hp[zone id].
 */
export const TARGET_SHAPES = {
  mech: {
    radius: 3.0,             // collision circle (the player cannot walk through)
    zones: [
      { id: 'legs', box: [-1.8, 0, -1.0, 1.8, 4.2, 1.0], critical: true },
      { id: 'torso', box: [-2.0, 4.2, -1.4, 2.0, 7.6, 1.4], critical: true },
      { id: 'leftArm', box: [-3.4, 4.6, -1.0, -2.0, 7.2, 1.0], critical: false },
      { id: 'rightArm', box: [2.0, 4.6, -1.0, 3.4, 7.2, 1.0], critical: false },
    ],
  },
  turret: {
    radius: 3.2,
    muzzleHeight: 5.0,       // shots leave from here (turret centre, local y)
    muzzleForward: 2.6,      // ... and this far in front of the head
    zones: [
      { id: 'base', box: [-2.6, 0, -2.6, 2.6, 3.6, 2.6], critical: true },
      { id: 'head', box: [-1.8, 3.6, -1.8, 1.8, 6.0, 1.8], critical: true, turns: true },
      { id: 'barrel', box: [-0.4, 4.4, -5.0, 0.4, 5.2, -1.8], critical: false, turns: true },
    ],
  },
};

/**
 * The simulation's rules (ArenaSim / buildWorld / createStepContext `rules`), block C4b: plain data, no three.js, so the
 * host, the client's prediction and the tests take the same object (src/game/Arena.js re-exports it).
 */
export const ARENA_RULES = Object.freeze({ sim: ARENA_SIM, mech: MECH_SHAPE, targets: TARGET_SHAPES, ai: ARENA_AI });

/** World view (src/view) */
export const ARENA_VIEW = {
  fovDeg: 70,
  near: 0.3,
  far: 900,
  background: 0x8a9096,
  fogNear: 140,
  fogFar: 520,
  groundColor: 0x6b7075,
  gridColor: 0x4d5257,
  gridStep: 10,              // metres between grid lines
  gridLift: 0.02,            // grid lines above the ground (no z-fighting)
  boxBaseColor: 0xffffff,    // obstacle material colour (tinted per instance)
  groundMargin: 300,         // ground plane extends this far past the walls (horizon)
  wallColor: 0x585d62,
  obstacleColor: 0x7d8288,
  hemiSky: 0xd8dde2,
  hemiGround: 0x3c4044,
  hemiIntensity: 1.6,
  sunColor: 0xffffff,
  sunIntensity: 1.4,
  sunDir: { x: 0.45, y: 1.0, z: 0.3 },
  targetColor: 0x9aa0a6,
  targetZoneColors: { legs: 0x80868c, torso: 0xa4aab0, leftArm: 0x8e949a, rightArm: 0x8e949a,
    base: 0x7a8086, head: 0x9ca2a8, barrel: 0x60666c },
  zoneDestroyedColor: 0x3a3d40,
  hitFlashColor: 0xf2f2f2,
  hitFlashSeconds: 0.08,
  hitFlashEmissive: 0.6,     // emissive intensity of the hit flash material
  wreckSink: 1.5,            // a destroyed target sinks this far into the ground (cheap "wreck" look)
  // walk bob (amplitude x settings.controls.walkBob); the phase advances with distance walked
  bobStepLength: 6,          // metres per step (one bob cycle = two steps)
  bobHeight: 0.35,           // vertical bob at walkBob = 1
  bobRollDeg: 1.2,           // roll at walkBob = 1
  bobSpeedRef: 12,           // speed at which the bob reaches full amplitude
  bobFrameFactor: 0.4,       // the upper cockpit frame lags the head by this share of the bob (moves "with the head")
  gyroBobDamp: 0.35,         // block C4: bob x this while the gyroscope aims (controls.gyroMode !== 'off')
  // camera shake when the player is hit
  shakeMeters: 0.25,
  shakeSeconds: 0.25,
  // recoil kick of the view per shot (pitch, decays); by weapon type (balance weapon "type"), missing = none
  recoilDeg: { projectile: 0.6, rapid: 0.12, missile: 0.3, melee: 0.8, laser: 0 },
  recoilReturnPerSec: 8,
  viewSeed: 'crew-view',     // seed of the view's own PRNG (shake, sparks): repeatable, never the simulation's
  // own mech destroyed: the camera sinks and rolls over this time
  deathSeconds: 1.4,
  deathDrop: 3.5,
  deathRollDeg: 28,
  deathPitchDeg: -12,
  markerLosSeconds: 0.15,    // enemy markers re-check the line of sight this often
  // [C20] spectator: a destroyed player watches a living mech until the round is over (team match: teammates, free for
  // all: anyone) through a chase camera (ArenaView.setSpectate, PlayerController.updateSpectate). Rates are 1/s.
  spectate: Object.freeze({
    delaySeconds: 2.5,       // the own wreck (cockpit sinking, deathSeconds) before the view moves on
    switchSeconds: 2,        // a watched mech destroyed: its wreck this long, then its killer / the next mech
    chaseDistance: 18,       // camera behind the watched mech's torso ...
    chaseHeight: 12,         // ... this high above the ground ...
    lookHeight: 7,           // ... looking at this height over the mech (its torso)
    minDistance: 4,          // a wall / obstacle behind the mech pulls the camera in, never closer than this
    wallMargin: 1.2,         // the camera stays this far in front of the wall / obstacle it was pulled in by
    followRate: 6,           // position follow (a switch snaps)
    yawFollowRate: 5,        // turn follow of the camera behind the torso
  }),
};

/**
 * Mech bodies of the other mechs (MechsView): grey boxes, one InstancedMesh for all. The hit zones of MECH_SHAPE.parts
 * are drawn as they are; `details` add boxes per part (feet, cockpit, barrels). Frames: legL / legR (swing at the hip),
 * torso (twist), arms (torso + aim pitch at the shoulder).
 */
export const MECH_VIEW = {
  teamColors: [0x9aa6b2, 0xb09488],   // per team (0 = player side, 1 = hostile), grey PoC tint
  damagedColor: 0x45484b,    // parts darken towards this as they lose HP ...
  damagedTint: 0.65,         // ... up to this share at 0 HP
  destroyedColor: 0x2c2e30,  // destroyed leg stumps, wrecks
  detailColor: 0x50555a,     // feet / barrels / cockpit glass (not tinted by team)
  flashColor: 0xf4f4f4,
  flashSeconds: 0.08,
  hipHeight: 4.6,            // legs swing around this height
  shoulderHeight: 7.4,       // arms pitch around this height
  stepLength: 5,             // metres per step (one swing cycle = two steps)
  legSwingDeg: 24,           // leg swing at full walk speed
  swingSpeedRef: 11,         // speed of the full swing
  fallSeconds: 1.3,          // a destroyed mech tips over in this time ...
  fallTiltDeg: 78,           // ... by this angle (backwards) ...
  fallSink: 0.8,             // ... and sinks this far
  debrisMax: 12,             // falling arm pieces (pool, oldest reused)
  debrisSpeed: 6,            // outward speed of a shot-off arm
  debrisUp: 5,
  debrisSpinDeg: 220,        // tumble speed while falling (deg/s)
  debrisGravity: 22,
  // RTS models (ModelLibrary / MechModel, block C2M) replace the boxes of a mech once its type is loaded
  modelTeamColors: [0x3a78c8, 0xc8302c],   // team paint per team (0 = player side, 1 = hostile)
  modelTypes: ['earth', 'mars', 'mercury'], // enemy N without a type in the data (arena spawn / balance mech) cycles these
  modelArmRaiseDeg: 80,      // arm raise at aim pitch 0 (0 = hanging down, 90 = pointing forward); + the aim pitch
  modelParts: { leftLeg: 'legL', rightLeg: 'legR', torso: 'torso', leftArm: 'armL', rightArm: 'armR' },   // sim part -> model
  modelDebrisRest: 0.7,      // a shot-off model arm stops falling when its pivot (shoulder) is this high
  details: [
    { part: 'leftLeg', frame: 'legL', box: [-2.2, 0, -2.0, -0.15, 0.7, 1.4] },     // foot
    { part: 'rightLeg', frame: 'legR', box: [0.15, 0, -2.0, 2.2, 0.7, 1.4] },
    { part: 'torso', frame: 'torso', box: [-1.4, 7.6, -2.0, 1.4, 8.6, -1.7], color: 0x2a3138 },   // cockpit glass
    { part: 'leftArm', frame: 'arms', box: [-3.35, 5.6, -5.4, -2.75, 6.2, -2.8] },  // barrel
    { part: 'rightArm', frame: 'arms', box: [2.75, 5.6, -5.4, 3.35, 6.2, -2.8] },
  ],
};

/** Projectiles and impacts (InstancedMesh pools) */
export const ARENA_FX = {
  tracerWidth: 0.25,
  tracerLength: { projectile: 6, rapid: 3.5, enemy: 5 },
  tracerColor: { player: 0xfff2c0, enemy: 0xff9a7a },
  sparksMax: 192,            // impact particle pool at effect density 1 (scaled by the graphics effect density)
  sparksPerImpact: 6,
  sparksPerHit: 10,
  sparkSize: 0.35,
  sparkSpeed: 14,
  sparkUp: 6,
  sparkGravity: 22,
  sparkSeconds: 0.45,
  sparkColor: 0xffe2a0,
  sparksPerEnemyShot: 4,     // small burst at a turret / enemy mech muzzle (the player's own muzzles are hidden by the console)
  sparksPerWreck: 24,        // burst when another mech is destroyed
  sparksMin: 16,             // spark pool never smaller than this, whatever the effect density
  sparkSpread: 2,            // horizontal spark velocity = (random - 0.5) x this x sparkSpeed
  sparkUpMinShare: 0.5,      // vertical velocity = sparkUp x (this + random)
  sparkLifeMinShare: 0.5,    // life = sparkSeconds x (this + random x (1 - this))
  sparkFadeShare: 0.5,       // sparks shrink during the last share of sparkSeconds
  // block C4
  missileLength: 1.8,        // missile body (drawn like a thick tracer, own colour)
  missileWidth: 0.45,
  missileColor: { player: 0xe8f4ff, enemy: 0xffc8a0 },
  laserWidth: 0.16,          // beam thickness (m)
  laserColor: { player: 0x8fe8ff, enemy: 0xff6a5a },
  laserSparksPerSec: 28,     // sparks where a beam touches something (x the effect density)
  sparksPerMelee: 18,        // burst of a melee strike that hit
  sparksPerMissile: 16,      // burst of a missile hit
  sparksPerShield: 3,        // small burst when another mech's shield takes a hit
};

/** Upper cockpit frame (window struts) - a child of the world camera, positions in camera space */
export const COCKPIT_FRAME = {
  color: 0x3f4347,
  depth: 1.2,                // distance of the frame from the eye
  strutWidth: 0.12,
  topBarHeight: 0.14,
  // the frame's opening relative to the view at `depth`: share of half-width / half-height kept free
  sideStrutX: 0.86,
  topBarY: 0.78,
  slant: 0.18,               // side struts lean inwards at the top by this share of the half-width
};

/**
 * Lower console (a separate layer fixed to the screen, orthographic camera in CSS px). Sizes are shares of
 * u = min(width, height) x settings.controls.touchScale, so the levers stay under the touch zones on every aspect ratio.
 */
export const COCKPIT_CONSOLE = {
  color: 0x4a4e52,
  topColor: 0x565a5e,
  leverColor: 0x2e3134,
  knobColor: 0x6a6e72,
  triggerColor: 0x5c6064,
  triggerFireColor: 0xd8c27a,
  buttonColor: 0x50545a,
  sideWidth: 0.62,           // left / right console width
  sideHeight: 0.40,          // left / right console height (screen)
  centerHeight: 0.13,        // centre strip height (stretches between the side consoles)
  stripHeight: 0.025,        // lighter edge strip along the top of each console
  depthPx: 0.25,             // console thickness (z) in u
  leverRestLeanDeg: 25,      // sticks lean towards the viewer at rest (reads as seen from above)
  leverLength: 0.20,
  leverWidth: 0.035,
  knobSize: 0.07,
  leverTiltDeg: 24,          // full stick deflection
  triggerDepth: 0.05,        // trigger thickness in u
  triggerPressDepth: 0.025,  // how far a trigger sinks when pressed (u)
  triggerHoldShare: 0.4,     // a held (not firing) trigger sinks this share of the press depth
  triggerFireSeconds: 0.09,  // a shot keeps the trigger fully down this long
  leverFollowPerSec: 18,     // lever smoothing towards the input
  hemiSky: 0xffffff,
  hemiGround: 0x303336,
  hemiIntensity: 1.8,
  sunColor: 0xffffff,
  sunIntensity: 1.2,
  sunDir: { x: 0.3, y: 0.8, z: 1 },
  fireEmissive: 0.35,        // emissive intensity of a firing trigger / pressed button
  centerDepthShare: 0.8,     // centre strip thickness vs. the side consoles
  gripScale: { x: 0.8, y: 1.6, z: 0.8 },   // weapon stick grip = knobSize x this (the move lever has a cube knob)
  buttonFaceShare: 0.85,     // drawn trigger / button radius vs. its touch zone radius
  pressedScale: 0.92,        // radius of a fully pressed button
  buttonSegments: 24,
  leverSegments: 10,
  cameraZ: 500,              // orthographic camera distance (px units)
  cameraFar: 1000,
};

/**
 * Touch / screen control layout (landscape), shared by the touch source (hit zones) and the console (levers sit under
 * the zones). Positions = shares of u from the screen's bottom-left (move side) / bottom-right (weapon side);
 * settings.controls.leftHanded mirrors x.
 */
export const CONTROL_LAYOUT = {
  moveLever: { x: 0.24, y: 0.21 },          // left lever pivot / joystick hint (from bottom-left)
  weaponLever: { x: 0.33, y: 0.05 },        // right stick pivot (from bottom-right), between the trigger buttons
  fireLeft: { x: 0.46, y: 0.24, r: 0.115 }, // left-arm trigger button (from bottom-right)
  fireRight: { x: 0.20, y: 0.33, r: 0.125 },// right-arm trigger button
  centerTorso: { x: 0.07, y: 0.50, r: 0.055 },
  pause: { x: 0.07, yTop: 0.07, r: 0.05 },  // from top-right
  joystickRadius: 0.12,
  joystickKnobShare: 0.8,                   // drawn knob diameter vs. joystick radius
  buttonHitScale: 1.15,                     // touch buttons accept a slightly larger circle than drawn
  sprintOverreach: 1.25,                    // forward drag beyond radius x this = sprint
  topDeadBand: 0.14,                        // strip at the top (HUD, pause) where a touch starts no joystick / aim
};

/**
 * Default keys of the block C4 actions, used by the arena only while KEYBINDINGS (config/keys.js) has no entry for
 * them (the coordinator moves them there, then these are ignored). Not WASD / R / C / Q E F; Tab cannot be bound
 * (FORBIDDEN_KEYS), so the cursor is freed with X (below the move keys, "eXit cursor").
 */
export const ARENA_KEY_DEFAULTS = Object.freeze({
  energyBalanced: Object.freeze(['Digit1']),
  energyAttack: Object.freeze(['Digit2']),
  energyDefense: Object.freeze(['Digit3']),
  energySpeed: Object.freeze(['Digit4']),
  freeCursor: Object.freeze(['KeyX']),
});

/** Input tuning (src/input) */
export const ARENA_INPUT = {
  mouseRadPerPx: 0.0022,       // x settings.controls.mouseSensX / Y
  touchAimRadPerPx: 0.0045,    // x settings.controls.touchSens
  gamepadAimRadPerSec: 2.2,    // full right-stick deflection
  gamepadDeadZone: 0.15,
  gamepadTriggerThreshold: 0.35,
  // standard gamepad mapping (https://w3c.github.io/gamepad/#remapping)
  gamepad: {
    moveAxisX: 0, moveAxisY: 1, aimAxisX: 2, aimAxisY: 3,
    fireLeft: 6, fireRight: 7, sprint: 10, centerTorso: 3, pause: 9,
    // block C4: RB = lock target; D-pad = energy presets (up balanced, left attack, down defense, right speed)
    lockTarget: 5,
    energyPresets: { 12: 'balanced', 14: 'attack', 13: 'defense', 15: 'speed' },
  },
  maxAimLeadDeg: 35,           // the aim target never runs further than this ahead of the torso (no wind-up)
  pauseDebounceMs: 350,        // an Esc key event right after the pointer-lock loss (same key press) does not unpause
};

/** HUD (DOM over the world, top / centre only - nothing important under the thumbs) */
export const ARENA_HUD = {
  hitMarkerSeconds: 0.15,
  killMarkerFactor: 2,        // the kill marker stays this many times longer than a hit marker
  narrowWidthPx: 900,         // below this width the arm status moves under the crosshair (no overlap)
  damageFlashSeconds: 0.3,
  aimMarkerMinPx: 3,          // the aim-target marker shows only when it is this far from the crosshair
  twistIndicatorPx: 140,      // width of the torso-vs-legs bar
  percent: 100,               // shares shown as percent
  secondsPerMinute: 60,       // round time mm:ss
  // own parts schematic: HP share thresholds of the colour steps (ok / damaged / critical; 0 = destroyed)
  partDamagedBelow: 0.66,
  partCriticalBelow: 0.33,
  schematicPxPerM: 6,         // own mech schematic scale (front view of the part boxes)
  zoneLabelSeconds: 0.7,      // hit zone label under the crosshair
  partDestroyedSeconds: 1.6,  // "destroyed: left arm" message
  hitDirSeconds: 1.1,         // damage direction arc around the crosshair fades over this time
  hitDirSlots: 4,             // at most this many arcs at once (oldest reused)
  markerMaxDistance: 400,     // enemy markers only up to this distance
  markerMinPx: 22,            // marker box size limits (scaled by distance)
  markerMaxPx: 120,
  markerHeightShare: 1.15,    // marker box height vs. the projected mech height
  // block C4: cockpit instruments (DOM console, bottom centre between the thumb zones)
  // weapon name in the HUD by the weapon's simulation type (i18n arena.weapon.<key>): workshop weapons (C6, w_<Set>)
  // keep only the type of the balance weapon they were derived from; unknown types use weaponLabelFallback
  weaponLabelByType: Object.freeze({ rapid: 'autocannon', projectile: 'cannon', missile: 'missiles', melee: 'fist', laser: 'laser' }),
  weaponLabelFallback: 'cannon',
  beamRepeatSeconds: 0.4,     // laser beam hits (every tick): hit marker / damage flash / arc / zone label at most this often
  lockTapMarginPx: 18,        // a tap this close around an enemy marker locks it (touch)
  lockRingSteps: 20,          // lock progress ring quantised to this many steps (fewer style writes)
  heatRedZoneShare: 0.8,      // heat gauge: red zone from this share of max heat
  trianglePx: 104,            // energy triangle drawing size (CSS px)
  triangleViewBox: 100,       // SVG units of the triangle drawing (side = viewBox - 2 x pad)
  trianglePad: 9,             // room around the triangle for the knob
  triangleKnobR: 6,           // target knob radius (SVG units); the actual split is a dot of half this
  triangleSnap: 0.06,         // a drag this close (barycentric) to the even split snaps to it
  triangleStep: 0.5,          // knob / dot positions quantised to this (SVG units)
  radarPx: 96,                // radar diameter (CSS px)
  radarRangeM: 220,           // radar range (metres to the edge); heading-up (torso direction = up)
  radarMissileDots: 12,       // at most this many missiles drawn on the radar
  radarStepPx: 1,             // dot positions quantised to this
  instrumentsNarrowScale: 0.8,   // the whole console is scaled by this below narrowWidthPx
};
