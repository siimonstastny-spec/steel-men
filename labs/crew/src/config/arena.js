// Arena (block C1): simulation rules that are geometry rather than balance, view, cockpit, HUD and input constants.
// Balance (speeds, turn rates, weapons, heat, HP, arena layout) lives in data/balance.json.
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

/** The player mech's body (shared by sim and view): collision circle, hit box, eye and muzzles in the torso frame */
export const MECH_SHAPE = {
  radius: 3.2,               // collision circle on the ground
  height: 10,                // hit box height (turret shots)
  eyeHeight: 8,              // cockpit eye above the ground
  eyeForward: 0.8,           // eye ahead of the torso pivot (torso frame, -Z forward)
  // muzzles relative to the eye in the torso frame (x right, y up, z back = +Z)
  muzzles: [
    { x: -3.0, y: -2.2, z: -1.5 },   // left arm
    { x: 3.0, y: -2.2, z: -1.5 },    // right arm
  ],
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
  // camera shake when the player is hit
  shakeMeters: 0.25,
  shakeSeconds: 0.25,
  // recoil kick of the view per shot (pitch, decays)
  recoilDeg: { projectile: 0.6, rapid: 0.12 },
  recoilReturnPerSec: 8,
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
  sparksPerEnemyShot: 4,     // small burst at the turret muzzle (the player's own muzzles are hidden by the console)
  sparksMin: 16,             // spark pool never smaller than this, whatever the effect density
  sparkSpread: 2,            // horizontal spark velocity = (random - 0.5) x this x sparkSpeed
  sparkUpMinShare: 0.5,      // vertical velocity = sparkUp x (this + random)
  sparkLifeMinShare: 0.5,    // life = sparkSeconds x (this + random x (1 - this))
  sparkFadeShare: 0.5,       // sparks shrink during the last share of sparkSeconds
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

/** Input tuning (src/input) */
export const ARENA_INPUT = {
  mouseRadPerPx: 0.0022,       // x settings.controls.mouseSensX / Y
  touchAimRadPerPx: 0.0045,    // x settings.controls.mouseSensX / Y (no separate touch sensitivity yet)
  gamepadAimRadPerSec: 2.2,    // full right-stick deflection
  gamepadDeadZone: 0.15,
  gamepadTriggerThreshold: 0.35,
  // standard gamepad mapping (https://w3c.github.io/gamepad/#remapping)
  gamepad: {
    moveAxisX: 0, moveAxisY: 1, aimAxisX: 2, aimAxisY: 3,
    fireLeft: 6, fireRight: 7, sprint: 10, centerTorso: 3, pause: 9,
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
};
