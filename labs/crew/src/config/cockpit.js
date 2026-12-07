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
  // [C30 / C32] helmet of the V2 robot from inside (frame layer, m) and its mask console (console layer, u). The game
  // takes the faction's paths from data/cockpit.json; these stay as the fallback and for the dev pages. A missing /
  // broken helmet / mask file falls back to frame / console above (and those to the grey placeholders).
  helmet: 'models/cockpit/earth/helmet.glb',
  maskConsole: 'models/cockpit/earth/mask_console.glb',
  weapons: { rapid: null, projectile: null, missile: null, melee: null, laser: null, shield: null, none: null },
};

/**
 * [C32] Faction cockpits: data/cockpit.json (path from the project root, MODEL_ROOT_URL) maps a faction id of the data
 * (X / Y / Z / W) to its models and glass style; a faction without an entry (or a missing file) gets the default
 * entry. The code never knows faction names. `glass` below is the style when the file cannot be read at all.
 */
export const COCKPIT_DATA = {
  url: 'data/cockpit.json',
  glass: { glow: '#46c0ff', ring: 'circle' },
  ringShapes: ['circle', 'square', 'hexagon'],   // shapes the control targets know (data/cockpit.json glass.ring)
  layout: 'earth',               // [C37] layout of an entry without one (and without the file): COCKPIT_LAYOUTS key
};

/**
 * [C32] Helmet layer (helmet.glb, CockpitFrame): metres, a child of the world camera. The file is built "in the plane
 * of projection" for the eye at the camera origin and the reference plane refDepth ahead (docs/notes/c30-helmet-models.md,
 * Zapojení 3): parts keep their file depth (three z = file z - refDepth), only x is stretched to the aspect ratio
 * (hw = refHalfHeight x aspect): domes from x = 0 by hw / refHalfWidth, mask edges from their inner end edgeInnerX,
 * tab and nose fixed, cabin lights at lightX x hw. Another vertical fov scales x / y by tan(fov / 2) / tan(refFov / 2).
 * Parts shown per HUD level (the shutter is always there for the C9 start sequence).
 */
export const COCKPIT_HELMET = {
  refDepth: 1.2,
  refHalfHeight: 0.84,
  refHalfWidth: 1.82,
  refFovDeg: 70,
  edgeInnerX: 0.232,
  lightX: 0.55,
  domes: ['dome_L', 'dome_R'],
  edges: ['mask_edge_L', 'mask_edge_R'],
  fixed: ['dome_tab', 'mask_nose'],
  lights: ['cabin_light_L', 'cabin_light_R'],
  plates: ['shutter_top', 'shutter_bottom'],
  levels: {
    full: ['dome_L', 'dome_R', 'dome_tab', 'cabin_light_L', 'cabin_light_R'],
    light: ['dome_L', 'dome_R', 'dome_tab', 'cabin_light_L', 'cabin_light_R', 'mask_edge_L', 'mask_edge_R', 'mask_nose'],
    clear: [],
  },
  // the helmet is the robot's head and the eye sits in it: no walk-bob lag (frame.glb keeps ARENA_VIEW.bobFrameFactor)
  bobFactor: 0,
};

/**
 * [C32] Mask console (mask_console.glb, CockpitConsole, level full): units u = shorter screen side x touchScale,
 * W = width / u, heights from the screen's bottom edge (docs/notes/c30-helmet-models.md, Zapojení 4). Side parts are
 * anchored to the screen corners, the fill strip stretches twice between them and the centre part (left out when
 * W < 2 x (sideInset + centerHalf)), the MFDs are placed by their screen rects, the ears by their disc centre (scaled
 * down on narrow screens), the joysticks under the move joystick zone and its mirror (both tilt like the old levers).
 * maxTop = the highest mask / MFD point (u): with the largest touchScale it must stay under COCKPIT_CONSOLE.sideHeight
 * (40 % of the view, Defense monsters, dev/hud-levels.html checks it).
 */
export const COCKPIT_MASK = {
  sideInset: 0.45,
  centerHalf: 0.2,
  fillOverlap: 0.01,             // each fill strip reaches this far under its neighbours
  screenWeapons: { fromEdge: 0.06, bottom: 0.052 },   // left MFD screen: from the left edge / bottom (u)
  screenTri: { fromEdge: 0.06, bottom: 0.052 },       // right MFD screen: from the right edge
  screenHeat: { bottom: 0.014 },                      // centre MFD screen, centred
  earInset: 0.01,                // ear disc centre this far in from the screen edge (u)
  earHeight: 0.48,
  earScaleNarrow: 0.8,           // ears at W <= earNarrowW (4:3 at touchScale 1), full size from earWideW (16:9) ...
  earNarrowW: 4 / 3,
  earWideW: 16 / 9,              // ... linear in between (no jump while the window resizes)
  maxTop: 0.23,                  // mask_side top edge at the screen corner (u)
  missileLights: 6,              // missile_light_0 .. 5 on the left MFD: one per ready missile
  lampOff: 0.12,                 // lever ring / display / fire lamps and missile lights when off (share of their glow)
  fireLampSeconds: 0.12,         // a shot lights the lever's red fire lamp this long
  tiltLitShare: 0.15,            // a joystick deflected beyond this share lights its ring / display (C30 Zapojení 7)
  // triggers / centre button of the file: drawn only with settings.controls.touchFireButtons (then they sit under the
  // big fire buttons); drawing B has none and the centre button's zone would lie on the right ear
  triggersWithFireButtons: true,
  showCenterButton: false,
};

/**
 * [C32] Instrument screens of the mask console (level full): atlas rects next to the panel's (cockpit/screens.js), one
 * per screen mesh of mask_console.glb; sizes (u) = the meshes (C30). Round screens (the ears) draw their content into
 * the inscribed circle. Colours / fonts / layout shares not given here come from COCKPIT_SCREENS.
 */
export const COCKPIT_MASK_SCREENS = {
  order: ['weapons', 'heat', 'tri', 'radar', 'mid'],
  mesh: { weapons: 'screen_weapons', heat: 'screen_heat', tri: 'screen_tri', radar: 'screen_radar', mid: 'screen_mid' },
  size: { weapons: [0.17, 0.086], heat: [0.18, 0.064], tri: [0.17, 0.086], radar: [0.256, 0.256], mid: [0.256, 0.256] },
  round: ['radar', 'mid'],
  atlasPxPerU: { full: 1000, reduced: 720, minimal: 512 },
  quadLift: 0.001,               // screen quad this far in front of its screen mesh (u)
  // layout shares (of the screen height unless noted)
  pad: 0.1,
  labelSize: 0.2,
  valueSize: 0.24,
  dotShare: 0.09,                // missile dot radius
  dotStep: 3.2,                  // missile dots at most this many radii apart
  missileDots: 6,                // at most this many dots (more missiles: lit = the ready share)
  armNameY: 0.56,                // weapons screen: arm name / ammo row centre, readiness bar top (shares of the height)
  armBarY: 0.8,
  armBarShare: 0.8,              // readiness bar width vs. the arm's column
  barHeight: 0.16,
  triSize: 0.86,                 // triangle square on the tri screen: left-aligned, this share of the height
  triNameShare: 0.6,             // tri screen rows: name / value widths (shares of the column right of the triangle)
  triValueShare: 0.4,
  heatSplit: 0.55,               // heat screen: heat part width with a lock weapon (the lock row takes the rest)
  heatBarScale: 1.6,             // heat / lock bar height vs. barHeight
  heatMarkOverPx: 2,             // recovery mark reaches this far over / under the bar (atlas px)
  heatMarkWidth: 2,              // recovery mark width in line widths
  // ears (round, their centre sits on the screen edge): content on the visible inner half (drawing B), shares of the
  // content disc radius, x measured inwards from the disc centre. Right ear: shield label / bar + schematic box;
  // left ear: the radar disc.
  mid: { innerX: 0.48, labelY: 0.6, labelW: 0.6, barY: 0.45, barW: 0.6, barH: 0.5, schemY: 0.15, schemSize: 0.75 },
  radarEar: { innerX: 0.45, r: 0.5 },
  roundDisc: 0.9,                // round screens: content disc vs. the screen
};

/**
 * [C32] HUD on the glass (levels light / clear, src/view/cockpit/GlassHud.js): the binding layout of drawings A / T
 * (docs/cockpit-concepts/earth/index.html, functions glassHud / ctlRing). Units of the drawing: the view height = 1000,
 * x either a share of the width (`*W`) or units from the centre (`*C`). One canvas over the view, redrawn only when a
 * shown value changed, at most redrawHz per second (graphics tier); every line has a dark rim (readable against the sky).
 */
export const COCKPIT_GLASS = {
  unitsPerHeight: 1000,
  redrawHz: { full: 30, reduced: 15, minimal: 8 },
  pixelRatioMax: { full: 2, reduced: 1.5, minimal: 1 },
  opacity: 0.9,
  line: 2,                       // stroke width (units)
  rim: 3,                        // dark rim added around every stroke / glyph (units)
  rimColor: 'rgba(0, 0, 0, 0.45)',
  hot: '#ffb347',
  red: '#ff5a3c',
  off: '#20303b',
  fontWeight: '600',
  fontFamily: '"Barlow Semi Condensed", system-ui, sans-serif',
  font: '600 {px}px "Barlow Semi Condensed", system-ui, sans-serif',   // = fontWeight + size + fontFamily (canvas)
  fontSize: 22,
  smallFont: 18,
  // heading tape: legs direction (triangle) under a compass tape that turns with the torso
  // avoidGap: Defense mode - the tape starts this far below the Defense panel when the panel reaches lower than y
  // avoidRemeasure: [C37] the Defense panel is measured again this many updates after a reset (its layout is final then)
  tape: { y: 165, halfC: 240, ticks: 13, tickDeg: 10, major: 3, tickShort: 8, tickLong: 16, markerY: 190, markerW: 9, markerH: 12, avoidGap: 20,
    avoidRemeasure: 3 },
  // heat (left, hot colour) and shield (right, glow colour): curved rail + 8 segments from the bottom up
  heat: { xW: 0.1, bulgeW: 0.025, segOffW: 0.01, top: 330, bottom: 640, segX: 4, segW: 26, segH: 20, segStep: 34, segBottom: 600, segs: 8, labelY: 675 },
  energyTri: { xW: 0.2, y: 585, size: 90, labelY: 650, knob: 0.1, dot: 0.07, hitPad: 0.3 },
  sonar: { xW: 0.8, y: 575, r: 70, inner: 0.55, ring1: 1.18, ring2: 1.36, dot: 0.08, missileDot: 0.05, dash: [4, 6], dimAlpha: 0.45 },
  schematic: { xW: 0.8, dxC: -125, y: 585, size: 80 },
  weapons: { y: 795, dxW: 0.14, barW: 90, barH: 5, barGap: 12 },
  lock: { size: 46, corner: 14, labelGap: 10, width: 3, armingAlpha: 0.6 },   // armingAlpha: while the lock builds up
  steps: 40,                     // bars / tape quantised to this many steps (fewer repaints)
  degPerTurn: 360,
  boss: 1.6,                     // a boss monster's sonar dot vs. a monster's
  // [C38] HUD size (settings.controls.hudScale): each side (rail + its cluster: triangle / core, speedometer; sonar /
  // radar, schematic, cloak) scales around (its rail's x, anchorY), so it grows inwards and keeps its own proportions;
  // the tape around its top line, each arm readout around its own centre, the lock box around the target
  scale: { anchorY: 585 },
};

/**
 * [C32] Control targets on the glass (levels light / clear, touch only; TouchControlsView): a translucent shape of the
 * faction's style (data/cockpit.json glass.ring) exactly on the touch zones: left = the move joystick zone
 * (moveLever, joystickRadius), right = its mirror on the aim half; inner shape = the joystick knob. Dots on the rim:
 * left = legs health, right = ready missiles (no missile weapon: one dot per weapon arm, lit when ready).
 * Angles of the dot arc in turns of PI from the right, clockwise (the drawing's 1.15 .. 1.85 = over the top).
 */
export const COCKPIT_RINGS = {
  fillAlpha: 0.08,
  innerFillAlpha: 0.14,
  strokeAlpha: 0.7,
  innerStrokeAlpha: 0.6,
  dotAlpha: 0.9,
  // sizes are shares of the zone radius (the drawing: r 150, line 3, inner line 2, dot 9, label 20 px) with a floor in px
  widthShare: 0.02,
  innerWidthShare: 0.0133,
  lineMinPx: 1.5,
  dots: 6,
  dotArc: [1.15, 1.85],
  // dot circle vs. the zone radius per shape (the drawing's 172 / 150 for the circle; square reaches further; [C37] the
  // hexagon of the Venus drawing T: 178 / 150)
  dotRadiusShare: { circle: 1.147, square: 1.5, hexagon: 1.187 },
  // [C37] hexagon of drawing T (ctlHex): pointy top (a corner straight up), corner radius 155 / 150 of the zone radius
  hexRadiusShare: 155 / 150,
  dotSizeShare: 0.06,
  labelBelowShare: 1.27,         // label baseline-centre below the zone centre (190 / 150)
  labelShare: 0.133,
  labelMinPx: 11,
  labelPad: 4,                   // px around the label inside the ring's canvas
  font: '600 {px}px "Barlow Semi Condensed", system-ui, sans-serif',
  rim: 3,                        // px dark rim around the label
  rimColor: 'rgba(0, 0, 0, 0.35)',
  off: '#20303b',
  redrawHz: { full: 15, reduced: 10, minimal: 5 },   // dots repaint at most this often (graphics tier)
  pixelRatioMax: { full: 2, reduced: 1.5, minimal: 1 },
};

// ======================================================================================== [C37] Venus cockpit, layouts

/**
 * [C37] Venus helmet (models/cockpit/venus/helmet.glb, CockpitFrame): the Earth formulas (COCKPIT_HELMET) with the
 * differences of docs/notes/c35-venus-helmet-models.md (Zapojení 2): mask edges stretch from x = 0 (edgeInnerX 0), the
 * keel replaces the nose, ear crescents (origin = disc centre) sit earOutside beyond the view's side edges, the capsule
 * walls (level full) keep their file distance from the side edges (x = file x -+ (refHalfWidth - hw), no stretch).
 * Level full moves the dome group down by fullDrop.y (m; drawing B has the dome 0.03 m lower). Ear segments
 * <ear>_seg_0 .. earSegments - 1 (0 = bottom) light one by one: earGauges per ear (left, right) = 'shield' or null
 * (dark: the simulation has no cloak, docs/notes/c37-venus-cockpit.md).
 */
export const COCKPIT_HELMET_VENUS = {
  ...COCKPIT_HELMET,
  edgeInnerX: 0,
  fixed: ['dome_tab', 'mask_keel'],
  ears: ['ear_crescent_L', 'ear_crescent_R'],
  earOutside: 0.198,
  earSegments: 5,
  earGauges: ['shield', null],
  lampOff: 0.12,                 // an unlit ear segment keeps this share of its glow
  walls: ['wall_L', 'wall_R'],
  fullDrop: { y: -0.03, parts: ['dome_L', 'dome_R', 'dome_tab', 'cabin_light_L', 'cabin_light_R'] },
  levels: {
    full: ['dome_L', 'dome_R', 'dome_tab', 'wall_L', 'wall_R', 'cabin_light_L', 'cabin_light_R'],
    light: ['dome_L', 'dome_R', 'dome_tab', 'mask_edge_L', 'mask_edge_R', 'mask_keel', 'ear_crescent_L', 'ear_crescent_R',
      'cabin_light_L', 'cabin_light_R'],
    clear: [],
  },
};

/**
 * [C37] Venus capsule console (models/cockpit/venus/capsule_console.glb, CockpitConsole, level full): units u like
 * COCKPIT_MASK (C35 Zapojení 3). Sides in the bottom corners, two fill strips (only when W >= 2 x (sideInset +
 * centerHalf), 19.5:9), the centre part with the energy core at its file height, four translucent holo boards, two
 * control spheres (base at +-(W/2 - lever.insetW x W) from the centre, lever.height above the bottom; the pivot stands
 * on the file's *_pivot node). Holo boards L / R: scaled by holoScaleNarrow on narrow screens (4:3, linear up to 16:9)
 * and laid out in a smaller unit when their top would pass COCKPIT_CONSOLE.sideHeight (40 % of the view) at a large
 * touchScale. maxTop = the body's highest point (u). Energy core: rings 0 / 1 / 2 = shield / weapons / move (C35:
 * 0 right top, 1 bottom, 2 left top), each glows by its share (full from coreFullShare); the orb pulses. Dragging over
 * the core (coreHit, u) sets the split like the Earth triangle: the corners are the ring centres (coreArcDeg).
 */
export const COCKPIT_CAPSULE = {
  sideInset: 0.70,
  centerHalf: 0.2,
  fillOverlap: 0.01,
  maxTop: 0.21,
  holoSide: { fromEdge: 0.06, bottom: 0.26, top: 0.39 },   // screen_holo_L / R: from the side edge / bottom / top (u)
  holoLow: { centerW: 0.2, bottom: 0.023 },               // screen_holo_radar / camo: centre -+ centerW x W, bottom (u)
  holoScaleNarrow: 0.8,
  holoNarrowW: 4 / 3,
  holoLeverGap: 0.012,           // [C37 QA] min. gap (u) between a sphere's top and a side board above it
  holoWideW: 16 / 9,
  lever: { insetW: 0.12, height: 0.128 },
  leverLamps: { tilt: ['core'], fire: [] },   // *_ring always tilts; lamps under the pivot by node suffix
  coreHit: 0.085,
  coreTri: 0.42,                 // triangle corners at this share of the hit square's side from its centre
  coreArcDeg: [25, -95, 145],    // ring centres (deg, counterclockwise from the right): shield, weapons, move
  coreFullShare: 0.6,
  coreRingMin: 0.15,             // a ring at share 0 keeps this share of its glow
  corePulseHz: 0.8,
  corePulseMin: 0.55,            // orb glow pulses between this share and full
  lampOff: 0.12,
  tiltLitShare: 0.15,
  triggersWithFireButtons: true,
  showCenterButton: false,
};

/**
 * [C37] Holo boards of the capsule (atlas profile 'capsule', cockpit/screens.js): sizes (u) = the screen meshes of
 * capsule_console.glb. Drawn translucent (the board shows the world behind it) with rounded corners (corner, u = the
 * model's outline). Content after drawing B: holoL = both arms (name, ammo / readiness pills), holoR = speedometer +
 * heat / shield pills (the simulation has no jump charges), holoRadar = radar, holoCamo = cloak outline, inactive.
 * Layout shares of the board height unless noted.
 */
/**
 * [C37] Venus cloak outline (drawing camo() of docs/cockpit-concepts/venus): offsets from the anchor in drawing units,
 * y down; it spans headY - headR .. footY, `mid` = the span's centre (for centring)
 */
export const COCKPIT_CAMO_FIGURE = { headY: -30, headR: 11, shoulderX: 26, shoulderY: -14, hipX: 18, hipY: 22, legX: 12,
  footY: 48, mid: 3.5 };

export const COCKPIT_CAPSULE_SCREENS = {
  order: ['holoL', 'holoR', 'holoRadar', 'holoCamo'],
  mesh: { holoL: 'screen_holo_L', holoR: 'screen_holo_R', holoRadar: 'screen_holo_radar', holoCamo: 'screen_holo_camo' },
  size: { holoL: [0.27, 0.13], holoR: [0.27, 0.13], holoRadar: [0.18, 0.08], holoCamo: [0.18, 0.08] },
  atlasPxPerU: { full: 1000, reduced: 720, minimal: 512 },
  quadLift: 0.001,
  corner: 0.016,
  fill: 'rgba(183, 92, 255, 0.10)',
  glow: '#b75cff',
  light: '#e4c2ff',
  pink: '#ff7ad9',
  off: 'rgba(58, 44, 74, 0.85)',
  hot: '#ffb347',
  red: '#ff4f6a',
  shine: { x: 0.12, y: 0.05, w: 0.45, alpha: 0.7, width: 0.024 },   // highlight stroke at the top (x, w = shares of the width)
  border: { width: 0.016, alpha: 0.6 },   // board outline (width share of the board height)
  pad: 0.1,
  labelSize: 0.15,
  valueSize: 0.3,
  pills: 6,                      // ammo / readiness pills per arm (more magazine places: lit = the loaded share)
  pillW: 0.1, pillH: 0.08, pillGap: 0.045,   // pill size / gap (shares of the board height)
  armRows: [0.3, 0.72],          // holoL: arm row centres (label), pills under the label
  pillBelow: 0.13,
  // holoR speedometer (x share of width; value / unit sizes and the unit offset are shares of its radius)
  speed: { x: 0.26, y: 0.52, r: 0.32, width: 0.055, from: 135, sweep: 270, value: 0.55, unitDy: 0.62, unit: 0.26 },
  bars: { x: 0.56, heatY: 0.3, shieldY: 0.68, segs: 6 },  // holoR heat / shield pill rows (label above the pills)
  radar: { r: 0.42, ringColor: 'rgba(183, 92, 255, 0.75)', me: '#e4c2ff' },
  // cloak figure (drawing camo(): 89 units high) x scale x board height, drawn dim (inactive: no cloak in the simulation)
  camo: { scale: 0.009, dash: [5, 5], width: 2.5, alpha: 0.35 },   // figure: COCKPIT_CAMO_FIGURE
  kmhPerMs: 3.6,                 // m/s -> km/h
  fontFamily: '"Barlow Semi Condensed", system-ui, sans-serif',
};

/**
 * [C37] HUD on the glass, Venus variant (drawings A / T of docs/cockpit-concepts/venus/index.html, glassHud): drawing
 * units as COCKPIT_GLASS (view height 1000, `*W` = share of the width). Curved heading tape (arc of radius R through y
 * tape.y) with a diamond legs marker, heat pills (left), shield arcs (right), energy core with three arcs (drag like the
 * Earth triangle), speedometer, radar, cloak outline (inactive: no cloak in the simulation), arm readouts with pills
 * under the crosshair, a diamond over the locked target. Jump charges and the stun bolt are not drawn (no such state).
 */
export const COCKPIT_GLASS_VENUS = {
  ...COCKPIT_GLASS,
  hot: '#ffb347',
  red: '#ff4f6a',
  off: '#2c2138',
  light: '#e4c2ff',
  pink: '#ff7ad9',
  opacity: 0.92,
  tape: { y: 172, R: 1400, arcDeg: 10, ticks: 11, tickDeg: 10, major: 3, tickShort: 8, tickLong: 16, markerDy: 21,
    markerS: 9, avoidGap: 20, avoidRemeasure: 3 },
  heat: { xW: 0.1, bulge: 16, pillW: 28, pillH: 16, bottom: 600, step: 36, segs: 8, labelY: 675 },
  shield: { xW: 0.9, y: 485, r: 260, width: 10, arcs: [[10, 27], [-8, 8], [-27, -10]], labelY: 675 },   // bottom up
  shieldSegs: 3,
  core: { xW: 0.2, dxC: -78, y: 585, r: 48, orb: 0.55, width: 0.16, arcHalf: 54, arcDeg: [26, -94, 146], labelY: 665,
    labelSize: 17, hitPad: 0.3, tri: 1, knob: 0.12, fullShare: 0.6,   // tri: drag corners (x r) at the arc centres
    // orb: radial gradient, focus offset / radius in shares of the orb radius, stops (light / glow = the palette's)
    orbFocus: [-0.16, -0.24], orbRadius: 1.2, orbStops: [0, 0.3, 0.72, 1], orbInner: '#ffffff', orbOuter: '#3b1660' },
  // value / unit sizes and the unit offset are shares of r; valueDy = drawing units under the centre (baseline)
  speed: { xW: 0.2, dxC: 62, y: 578, r: 52, width: 7, from: 135, sweep: 270, value: 0.55, valueDy: 9, unitDy: 0.62,
    unit: 0.26 },
  kmhPerMs: 3.6,
  camo: { xW: 0.8, dxC: -90, y: 572, dash: [5, 5], width: 2.5, labelY: 648 },
  sonar: { xW: 0.8, dxC: 62, y: 572, r: 60, inner: 0.55, wedge: [-60, -105], wedgeAlpha: 0.22, dimAlpha: 0.45,
    dot: 0.08, missileDot: 0.05, dash: [], ring1: 1, ring2: 1 },
  weapons: { y: 785, dxW: 0.14, pills: 6, pillW: 14, pillH: 10, pillGap: 6, pillDy: 13 },
  lock: { size: 44, labelGap: 12, width: 3, armingAlpha: 0.6, corner: 0 },
};

/**
 * [C37] Cockpit layouts (data/cockpit.json `layout` of an entry): helmet formulas (CockpitFrame), console kind
 * (CockpitConsole: 'mask' = COCKPIT_MASK / mask_console.glb, 'capsule' = COCKPIT_CAPSULE / capsule_console.glb) and the
 * glass HUD variant (Hud: 'earth' = GlassHud, 'venus' = GlassHudVenus). An unknown layout = COCKPIT_DATA.layout.
 * A missing / incomplete model of another layout falls back to the Earth models (COCKPIT_MODELS.helmet / maskConsole
 * with this table's earth entry), then to frame.glb / console.glb.
 */
export const COCKPIT_LAYOUTS = {
  earth: { helmet: COCKPIT_HELMET, console: 'mask', glass: 'earth', shutter: { kind: 'slide' } },
  venus: { helmet: COCKPIT_HELMET_VENUS, console: 'capsule', glass: 'venus', shutter: { kind: 'slide' } },
};

/**
 * [C39] Viewport shutter of the cockpit (start / power-down). A layout's `shutter` = { kind, openSeconds?, skipSeconds?,
 * closeSeconds? }: `kind` = the animation in CockpitFrame (SHUTTER_ANIMS; 'slide' = two plates from the top and the
 * bottom, the Earth / Venus helmets and frame.glb), the times override BOOT_TIMING.shutterSeconds / skipShutterSeconds /
 * shutterCloseSeconds (missing = BOOT_TIMING). A new faction adds its layout entry + its animation in CockpitFrame;
 * Arena.js / BootView.js read it through ArenaView.shutterSpec. veilColor = what the world pass draws instead of the map
 * while the shutter is fully closed (no map before / behind a closed shutter, ArenaView.draw); same as BOOT_VIEW.darkColor.
 */
export const COCKPIT_SHUTTER = {
  defaultKind: 'slide',
  veilColor: 0x050607,
};
