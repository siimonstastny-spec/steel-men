// STEEL MEN: Crew - block C10: cockpit from parts (screens on the centre panel, canopy + viewport shutter of the frame)
// and the mech's own arms (viewmodel). Sizes of screen-fixed parts are shares of u = min(width, height) x touchScale
// (like COCKPIT_CONSOLE); the arms and the frame are in metres of camera space (-Z = forward, +Y = up).
// The older COCKPIT_FRAME / COCKPIT_CONSOLE (src/config/arena.js) keep their meaning; this file only adds.
// Graphics: every redraw / animation / LOD choice below is keyed by the effect density tier (see COCKPIT_QUALITY).

/**
 * Effect density tier from Graphics.effectScale() (1 / 0.5 / 0.2 by default): >= full -> 'full', >= reduced ->
 * 'reduced', else 'minimal'. Every per-tier table in this file has these three keys.
 */
export const COCKPIT_QUALITY = {
  fullFrom: 0.99,
  reducedFrom: 0.45,
};

/**
 * Instrument screens on the centre panel: one shared atlas canvas (CanvasTexture), one draw call for all screens.
 * Order = left to right. Widths / height in u (screen-fixed layer, CSS px = share x u x scale).
 */
export const COCKPIT_SCREENS = {
  order: ['heat', 'tri', 'mid', 'radar'],
  width: { heat: 0.10, tri: 0.30, mid: 0.26, radar: 0.28 },
  height: 0.30,
  gap: 0.012,                // between screens (u)
  bezel: 0.018,              // panel border around the screens (u)
  bottomMargin: 0.012,       // screens bottom above the screen edge (u)
  sideMargin: 0.02,          // free room to the side consoles / screen edge (u)
  maxScale: 1,
  // centre mode needs at least this scale to fit between the side consoles; below it (16:9 phones with a large
  // touchScale, 4:3 tablets) the screens split into two groups above the side consoles (never under the thumbs,
  // never over the crosshair)
  minCenterScale: 0.45,
  splitGroups: [['heat', 'tri'], ['mid', 'radar']],
  splitAbove: 0.47,          // split groups: bottom edge this far above the screen bottom (u) = above the thumb zones
  splitMaxScale: 0.7,
  bezelDepth: 0.03,          // panel thickness (u)
  // atlas resolution: canvas px per u of screen size, per tier (the drawing buffer scales with it, not with the screen)
  atlasPxPerU: { full: 640, reduced: 448, minimal: 384 },
  atlasGutter: 4,            // canvas px between atlas rects (no texture bleeding)
  redrawHz: { full: 30, reduced: 15, minimal: 8 },   // a changed screen is redrawn at most this often
  msPerSecond: 1000,
  // look
  background: '#0f1a14',
  frame: 'rgba(160, 220, 180, 0.35)',
  text: '#cfe8d6',
  dim: 'rgba(207, 232, 214, 0.45)',
  warn: '#f08a6f',
  heatFill: '#d8b878',
  heatHot: '#e07a5f',
  heatRed: 'rgba(224, 112, 79, 0.30)',
  heatMark: 'rgba(160, 220, 255, 0.9)',
  shieldFill: '#a0dcff',
  shieldCap: '#f2f4f6',
  triFace: 'rgba(255, 255, 255, 0.08)',
  triEdge: 'rgba(230, 233, 236, 0.6)',
  triAxis: 'rgba(230, 233, 236, 0.18)',
  triKnob: '#f6d68c',
  triDot: '#a0dcff',
  partColors: ['#7fbf86', '#d8c25a', '#e07a5f', '#3a3f44'],   // ok / damaged / critical / destroyed
  radarRing: 'rgba(160, 220, 180, 0.35)',
  radarMe: '#e6e9ec',
  radarEnemy: '#ff8a70',
  radarFriend: '#7ad0ff',
  radarLock: 'rgba(255, 80, 60, 0.95)',
  radarMissile: '#ffd27a',
  radarOwnMissile: '#e8f4ff',
  lockSearch: '#f6c35a',
  lockOn: '#ff7a60',
  font: 'system-ui, sans-serif',
  // layout inside a screen, shares of the screen height (text, bars) / width
  pad: 0.06,
  labelSize: 0.085,
  valueSize: 0.095,
  heatColumnShare: 0.4,      // heat column width vs. the heat screen width
  heatColumnTop: 0.16,
  heatColumnBottom: 0.2,
  triTop: 0.03,              // triangle square: from this share of the height ...
  triSize: 0.72,             // ... this share of the height (the percentages go below it)
  barHeight: 0.07,
  schematicTop: 0.3,         // mid screen: shield bar on top, the schematic below
  schematicPad: 0.08,
  radarDiscShare: 0.76,      // radar disc diameter vs. the screen height
  dotPx: 0.035,              // radar dot radius (share of the screen height)
  missileDotPx: 0.022,
  lockRowTop: 0.82,
  meTriangle: 0.05,
  lineWidth: 0.012,
  // power (C9 start sequence): the screens' brightness multiplier while the reactor comes up
  powerOff: 0.08,
};

/** Upper frame additions: canopy (roof above the top bar, with two cabin lights) and the viewport shutter (block C9) */
export const COCKPIT_TOP = {
  roofColor: 0x34383c,
  roofDepthShift: 0.02,      // roof sits this much behind the frame (m), so the top bar's edge reads in front
  roofOverscan: 1.2,         // roof height x this (no gap at the view's top edge with bob / roll)
  lightColor: 0xffe2a8,
  lightSize: { x: 0.12, y: 0.025, z: 0.02 },
  lightX: 0.55,              // share of the half-width
  lightEmissive: 0.9,        // full cabin light
  shutterColor: 0x2b2e31,
  shutterDepthShift: 0.04,   // plates sit this much in front of the frame (m)
  shutterOverlap: 0.02,      // closed plates overlap at the centre (m)
  shutterOverscan: 1.15,     // plate width x this
};

/**
 * Own arms (viewmodel): children of the world view, drawn in their own pass over a cleared depth buffer (never cut by
 * walls). Node names are fixed (GLB models replace the placeholders by these names, docs/notes/c10-blender-spec.md):
 *   arm_L | arm_R -> shoulder -> elbow -> wrist -> weapon -> muzzle
 * [C17 A2] The robot is assembled from the eye (docs/cockpit-arms-guide.md ch. 2): camera = the pilot's eye in the
 * head, arm root = the real shoulder joint of the torso. The arms file carries both (nodes `eye`, `arm_L` / `arm_R`);
 * placeholders and a file without `eye` use `shoulder` below. Two guards correct the physics only where it fails on
 * the current aspect ratio (computed on resize / fov / loadout / model load, never per frame; caps below):
 *   a) the pauldron sphere stays fully outside the view (head straight, rest and aiming pose): shoulder out / back;
 *   b) the raised attack shows above the console: the elbow raises the forearm, the shoulder moves forward / inward,
 *      never so far that a) breaks (a wins; the dev page reports it).
 */
export const COCKPIT_ARMS = {
  // eye -> right shoulder joint (m, three.js camera space: x right, y up, -z forward; the left one is mirrored).
  // Earth V2 Basic (C17 A1): 20 cm to the side, 20 cm below the eye, 9.4 cm behind it.
  shoulder: [0.1988, -0.2001, 0.0935],
  // own camera of the arms pass (same pose / fov as the world camera): the closest visible arm point is ~0.14 m
  // in front of the eye (C17 A1), the world camera's near plane (0.3) would cut the forearm
  camera: { near: 0.05, far: 20 },
  // aiming pose (raise 1): shoulder pitch up, elbow bend (positive = forearm up; C17 A1 checked 0.16 / 0.12 in
  // Blender), the yaw turns the arm from its real shoulder onto the convergence point (tracerConvergeM ahead of the eye),
  // the wrist takes this share of the forearm's pitch out (the fist / gun points ahead, not up)
  aim: { pitch: 0.16, bend: 0.12, wristLevel: 1 },
  // placeholder arm (no model): pauldron sphere (shoulder space, m, x of the right arm) for guard a; a model arm uses its `pauldron_bound`
  // (Empty, scale = radius) or the bounds of the meshes under `shoulder`
  placeholderBound: { at: [0, 0, 0], radius: 0.1 },
  guard: {
    steps: 24,               // the minimal correction is searched in this many steps of each cap
    // a) pauldron outside: shoulder moved out / back by at most (m)
    outMax: 0.1,
    backMax: 0.1,
    // b) attack visible: the anchor (a model fist's grip, else the muzzle) of the raised pose must be inside the view,
    // `edge` from its sides / top and `aboveConsole` above the console's top edge (NDC). consoleTop = top of the side
    // consoles at touchScale 1 in landscape (-1 + 2 x COCKPIT_CONSOLE.sideHeight); the caller may pass the real one
    // (ArmsView.setConsoleTop). Correction at once: elbow up by at most bendMax (rad; aim.bend + bendMax = 0.96 rad
    // ~ 55 deg, the C12 model allows ~60) and the shoulder forward / inward by at most forwardMax / inwardMax (m).
    // Not enough (very large touchScale): b stops at the caps, the fist stays at the console edge (accepted).
    consoleTop: -0.2,
    aboveConsole: 0.05,
    edge: 0.05,
    bendMax: 0.84,
    forwardMax: 0.08,
    inwardMax: 0.03,
    // dev report: joints (elbow, wrist, anchor) of the rest pose count as spheres of this radius (m) for "rest hidden"
    restRadius: 0.07,
  },
  weaponScale: { missile: 1.25, melee: 1.3 },   // placeholder weapons on a placeholder arm
  upperLength: 0.30,         // shoulder -> elbow (m)
  foreLength: 0.28,          // elbow -> wrist
  upperSize: 0.13,           // cross-section
  foreSize: 0.11,
  // [C13] lowered pose (sim arm.raise = 0, like the RTS: arms hang along the body until the mech fires or strikes).
  // The aiming pose (aim) is raise = 1; in between both blend (smoothstep).
  // Lowered: shoulder pitch (rad, negative = down), inward turn (negative = outwards), roll (rad, side-mirrored,
  // the elbow out), elbow bend. C12 model (Earth V2): along the body = shoulder ~ -85 deg, elbow ~ +15 deg; with the
  // real shoulder below / behind the eye (C17 A1) nothing of the hanging arm is in view (no drop needed any more).
  lowered: { pitch: -1.48, inward: -0.05, roll: 0.1, bend: 0.26 },
  raiseFollowPerSec: 10,     // the drawn raise follows the simulation's (linear, per second; faster than any raise)
  // [C12] model arm (COCKPIT_MODELS.arms): its fist is closed round a grip. Three.js axes (x right, y up, -z forward),
  // in the 'wrist' node; Blender (x, y fwd, z up) -> three (x, z, -y). grip = the handle centre in the fist, x for the
  // left arm (mirrored for the right): Blender (0.039, 0.062, -0.040). A placeholder weapon is held there by its
  // handle point weaponGrip (weapon space, scaled with weaponScale; just below the body, a pistol grip); melee / none
  // = the fist itself (muzzle at fistMuzzle), shield stays on its mount. weaponScale = gun size in the fist (instead
  // of COCKPIT_ARMS.weaponScale; the missile pod no longer a big block). [C17] The fist (its grip) is guard b's anchor.
  model: {
    grip: [0.039, -0.04, -0.062],
    fistMuzzle: [0, 0, -0.06],
    weaponGrip: {
      rapid: [0, -0.11, -0.08],
      projectile: [0, -0.13, -0.14],
      missile: [0, -0.14, -0.2],
      laser: [0, -0.1, -0.2],
    },
    // [C17] placeholder guns in the fist kept small (real RTS weapons come later): <= ~0.11 m above the grip and
    // <= ~0.3 m ahead of it, so a gun spans < 1/3 of the view height and its barrel ends ~0.14..0.22 NDC beside the
    // crosshair (a barrel pointing at the convergence point from the real shoulder runs towards the centre)
    weaponScale: { rapid: 0.55, projectile: 0.42, missile: 0.4, laser: 0.55 },
  },
  segments: { full: 12, reduced: 8, minimal: 6 },   // cylinder segments of barrels / lenses (arm LOD)
  colors: { body: 0x5a5f64, dark: 0x2a2d30, glow: 0xff4a3a, flash: 0xffd27a },
  // own light rig of the arms pass (world-fixed direction: the arms are shaded like the world as the torso turns)
  light: { sky: 0xffffff, ground: 0x404448, hemi: 1.5, sun: 0xffffff, sunIntensity: 1.3, sunDir: { x: 0.4, y: 1, z: 0.3 } },
  tracerConvergeM: 30,       // own tracers / missiles start at the arm's barrel and meet the true path after this (m)
  // recoil (per FIRE): z kick (m, back), wrist pitch up (rad), decay per second
  recoil: {
    rapid: { kick: 0.025, pitch: 0.02 },
    projectile: { kick: 0.11, pitch: 0.12 },
    missile: { kick: 0.05, pitch: 0.05 },
    laser: { kick: 0, pitch: 0 },
    melee: { kick: 0, pitch: 0 },
  },
  recoilMax: 0.16,
  recoilReturnPerSec: 9,
  barrelSpinPerSec: 28,      // autocannon barrels spin up while firing (rad/s at full)
  barrelSpinDecayPerSec: 3,
  barrelSpinHoldSeconds: 0.25,
  // fist: wind-up (pull back, cock the elbow), strike (punch forward), return. [C13] With a sim wind-up
  // (weapon.windupSeconds) the pull-back follows the simulation's swing timer and FIRE starts at the strike.
  punch: { windup: 0.07, strike: 0.08, hold: 0.06, back: 0.22, pullZ: 0.1, reachZ: 0.42, pullBend: 0.35, reachBend: -0.1 },
  // laser: emitter glow idle / on, follow rate, flicker amount while on
  laserGlow: { idle: 0.15, on: 2.2, followPerSec: 14, flicker: 0.25 },
  // muzzle flash (rapid / cannon / missiles): visible this long, size (m)
  flash: { seconds: 0.05, size: { rapid: 0.12, projectile: 0.28, missile: 0.16 } },
  // walk sway (from the view's bob phase and amplitude) and torso-turn lag
  sway: { x: 0.018, y: 0.012, lagPerRadPerSec: 0.04, lagMax: 0.06, followPerSec: 8 },
  swayTier: { full: 1, reduced: 0.6, minimal: 0 },   // walk / turn sway amount per graphics tier
  // own mech hit: the arms jolt
  hitShake: { seconds: 0.18, meters: 0.02 },
  // shot-off arm: sparks at the elbow (view effect count, scaled by the effect density)
  lostSparks: 28,
};

/**
 * Weapon placeholder shapes (local weapon space: -Z = forward, origin = the wrist mount). Each part is merged into one
 * mesh per material slot (body / dark / glow); `spin: true` parts go into the spinning barrel node. `muzzle` = the
 * barrel end (where shots, tracers and the flash start). Keys = sim weapon types + 'shield' (shield arm) + 'none'.
 * box: [w, h, d], cyl: [radius, length] along Z; at: [x, y, z]; rot: [x, y, z] (rad).
 */
export const COCKPIT_WEAPONS = {
  rapid: {
    muzzle: [0, 0.02, -0.62],
    parts: [
      { box: [0.16, 0.14, 0.28], at: [0, 0, -0.12], mat: 'body' },
      { box: [0.07, 0.05, 0.18], at: [0, -0.09, -0.06], mat: 'dark' },
      { cyl: [0.022, 0.36], at: [0.032, 0.02, -0.42], mat: 'dark', spin: true },
      { cyl: [0.022, 0.36], at: [-0.032, 0.02, -0.42], mat: 'dark', spin: true },
      { cyl: [0.022, 0.36], at: [0, 0.052, -0.42], mat: 'dark', spin: true },
      { cyl: [0.022, 0.36], at: [0, -0.012, -0.42], mat: 'dark', spin: true },
      { cyl: [0.06, 0.03], at: [0, 0.02, -0.58], mat: 'body', spin: true },
    ],
    spinAxis: [0, 0.02],     // barrel cluster axis (x, y)
  },
  projectile: {
    muzzle: [0, 0.03, -0.86],
    parts: [
      { box: [0.2, 0.18, 0.34], at: [0, 0, -0.14], mat: 'body' },
      { box: [0.12, 0.06, 0.22], at: [0, 0.11, -0.12], mat: 'body' },
      { cyl: [0.045, 0.5], at: [0, 0.03, -0.56], mat: 'dark' },
      { box: [0.12, 0.1, 0.07], at: [0, 0.03, -0.82], mat: 'body' },
    ],
  },
  missile: {
    muzzle: [0, 0.02, -0.4],
    parts: [
      { box: [0.26, 0.24, 0.38], at: [0, 0.02, -0.2], mat: 'body' },
      { cyl: [0.038, 0.04], at: [-0.06, 0.08, -0.39], mat: 'dark' },
      { cyl: [0.038, 0.04], at: [0.06, 0.08, -0.39], mat: 'dark' },
      { cyl: [0.038, 0.04], at: [-0.06, -0.04, -0.39], mat: 'dark' },
      { cyl: [0.038, 0.04], at: [0.06, -0.04, -0.39], mat: 'dark' },
    ],
  },
  melee: {
    muzzle: [0, 0, -0.34],
    parts: [
      { box: [0.2, 0.18, 0.18], at: [0, 0, -0.1], mat: 'body' },
      { box: [0.045, 0.06, 0.12], at: [-0.075, 0.03, -0.25], mat: 'dark' },
      { box: [0.045, 0.06, 0.12], at: [-0.025, 0.035, -0.26], mat: 'dark' },
      { box: [0.045, 0.06, 0.12], at: [0.025, 0.035, -0.26], mat: 'dark' },
      { box: [0.045, 0.06, 0.12], at: [0.075, 0.03, -0.25], mat: 'dark' },
      { box: [0.05, 0.05, 0.1], at: [0.115, -0.04, -0.17], rot: [0, -0.5, 0], mat: 'dark' },
      { box: [0.22, 0.03, 0.05], at: [0, 0.075, -0.3], mat: 'body' },
    ],
  },
  laser: {
    muzzle: [0, 0.02, -0.74],
    parts: [
      { box: [0.13, 0.12, 0.5], at: [0, 0, -0.24], mat: 'body' },
      { cyl: [0.07, 0.04], at: [0, 0.02, -0.34], mat: 'dark' },
      { cyl: [0.07, 0.04], at: [0, 0.02, -0.46], mat: 'dark' },
      { cyl: [0.04, 0.2], at: [0, 0.02, -0.6], mat: 'body' },
      { cyl: [0.03, 0.03], at: [0, 0.02, -0.715], mat: 'glow' },
    ],
  },
  shield: {
    muzzle: [0, 0, -0.3],
    parts: [
      { box: [0.08, 0.1, 0.16], at: [0, 0, -0.08], mat: 'body' },
      { box: [0.36, 0.42, 0.04], at: [0.02, 0.06, -0.2], rot: [0, 0.25, 0], mat: 'body' },
      { box: [0.3, 0.05, 0.05], at: [0.02, 0.22, -0.22], rot: [0, 0.25, 0], mat: 'dark' },
    ],
  },
  none: {
    muzzle: [0, 0, -0.1],
    parts: [{ box: [0.1, 0.1, 0.08], at: [0, 0, -0.04], mat: 'dark' }],
  },
};

/**
 * Optional GLB models replacing the placeholders (null = placeholders). Paths relative to the project root
 * (MODEL_ROOT_URL), in Crew's own folder models/cockpit/<faction>/ (never under the synced models/rts/), e.g.
 * 'models/cockpit/earth/arms.glb'. A missing file / load error keeps the placeholders (console warning).
 * See docs/notes/c10-blender-spec.md.
 *   arms: one file with the nodes arm_L / arm_R (shoulder, elbow, wrist; empty 'weapon' node in each wrist)
 *   weapons: one file per weapon key (root node 'weapon', empty child 'muzzle'); 'shield' / 'none' included
 *   console / frame: the cockpit parts (docs/notes/c12-cockpit-models.md), placed by the cockpit layout
 */
export const COCKPIT_MODELS = {
  arms: 'models/cockpit/earth/arms.glb',   // [C12] Earth V2 arm of the RTS, fist closed round a grip
  console: 'models/cockpit/earth/console.glb',   // [C12] lower console (1 unit = u), loaded by CockpitConsole
  frame: 'models/cockpit/earth/frame.glb',       // [C12] window frame, roof, cabin lights, shutter (m), CockpitFrame
  weapons: { rapid: null, projectile: null, missile: null, melee: null, laser: null, shield: null, none: null },
};
