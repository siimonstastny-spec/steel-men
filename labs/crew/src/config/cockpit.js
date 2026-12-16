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
  // [C81] corner icons (src/view/cockpit/energyIcons.js: shield / arm / leg at corners a / b / c), shares of the screen
  // height: icon size, gap from the corner, stroke (share of the icon size), direction from the corner per corner
  // (degrees counterclockwise from the right): shield above the apex, weapons left of b, move right of c
  triIcon: { size: 0.1, gap: 0.025, line: 0.1, deg: [90, 180, 0] },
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
  // [C60] Defense: a broken arm (0 HP, kept on) hangs slack below the lowered pose and never rises to fire; a few sparks
  // at its elbow now and then (view effect count, scaled by the effect density). droopPitch / droopBend (rad) are added
  // to the shoulder pitch (negative = further down) and the elbow; the slack follows at followPerSec. Normal again after
  // EV.ARM_RESTORED (the sim arm lives).
  broken: { droopPitch: -0.12, droopBend: 0.35, followPerSec: 3, sparkEvery: 1.1, sparks: 4,
    // [C58] animated arms (AnimArms): the clip keeps a broken arm hanging (its sim arm is dead -> attack layer off); on top
    // the arm group swings back (pitch, rad, negative = backwards) and out (roll, rad, mirrored per side) - slack
    anim: { pitch: -0.1, roll: 0.08 } },
  // [C58] Own arms animated by the RTS clips (src/view/cockpit/AnimArms.js, block C58): the own mech type's MechModel
  // (legs and torso hidden, only the two arms drawn) driven by the same MechAnimatorV2 ([C121] src/anim/v2) as every
  // other mech; the eye sits in the head cabin (data/models.json mechTypes.<type>.eye). ArmsView above stays as the grey fallback until the mech
  // models and the animation library have loaded (or when they fail). Sizes in m unless said otherwise.
  anim: {
    cabinMotion: 0.25,         // default share of the animated torso motion the cabin / camera follows (0 = fixed cabin)
                               // (settings.controls.cabinMotion overrides it, 0..1)
    fallbackType: 'earth',     // mech type of the own arms when neither the view options nor the cockpit faction name one
    // own camera of the arms pass (mech-sized arms: the closest arm point is ~1 m in front of the eye)
    camera: { near: 0.2, far: 80 },
    // eye fallback for a type without `eye` in data/models.json (model units of the torso file): the head node's box
    // (*_Head) - centre height, this share of the depth towards its front; no head node: the torso box top-front, this
    // share of its height below the top, `frontMargin` units in front of it
    eyeFallback: { headDepthShare: 0.25, torsoTopShare: 0.15, frontMargin: 0.2 },
    // node name suffixes inside an arm part: the fist (the weapon is held there) and the forearm (elbow: sparks, lostAt;
    // the pauldron sphere of guard a = the upper arm's own meshes, down to the forearm node)
    fistSuffix: '_Fist',
    foreSuffix: '_Fore',
    // [C62 B] placeholder weapons (COCKPIT_WEAPONS, in "placeholder metres") only in a Basic hand (a V2 arm with its own
    // weapon / shield draws none: MechType.armHasModelWeapon): one placeholder metre = placeholderMeters real metres (the
    // C58 size on the V1 arms: 0.316 m per V1 unit / 0.0407), x model.weaponScale[type] (shield: shieldScale). Grip = the
    // centre of the fist's own meshes (measured, any model); fistMountDeg = rotation of the weapon in the fist (deg, Euler
    // order YXZ): the gun's -z along the hanging arm, its top to the front. Muzzle of a bare fist / own V2 weapon: the most
    // forward face of its mesh box at the attack's hit (AnimArms #placeMuzzle, no data).
    placeholderMeters: 7.76,
    shieldScale: 0.5,
    fistMountDeg: [-90, 180, 0],
    // extra kick per shot (placeholder metres along the gun, back) only where a weapon's clip recoils too weakly; decays at
    // recoilReturnPerSec. 0 = the clip alone (default)
    extraRecoil: { rapid: 0, projectile: 0, missile: 0, laser: 0, melee: 0 },
    hitShakeMeters: 0.08,      // own mech hit: the arms jolt this much (decays over hitShake.seconds)
    // guards (docs/cockpit-arms-guide.md ch. 2) on the clips, computed on resize / fov / loadout / creation only, the same
    // rule for every mech type (AnimArms #guardArm; QA C58 + coordinator 2026-12-10):
    // a) pauldron (each own mesh of the upper arm as a box) outside the view at rest: the arm group moves out / back by at
    //    most outMax / backMax (searched in `steps` steps);
    //    a) also holds while the OTHER arm's attack clip leans the torso (that arm at rest; QA C58 r2: Mercury's right
    //    pauldron came in at the left fist's blow);
    // b) the attack, checked on `samples` poses per attack clip variant (its `hit` + evenly over the clip; every variant,
    //    so the result never depends on the moment of the call), from the rest eye with the torso straight: the arm group
    //    gets an extra pitch + outward yaw about the shoulder + a shift (applied by the attack weight at run time), the
    //    smallest of the grid b (+ pitch = raised forward / up, yaw + = outward, lateral + = outward, vertical + = up,
    //    forward + = ahead; deg and arm-length shares) for which, in this order of importance:
    //    1. at every `hit` the muzzle (bare fist: the fist) is seen in the lower part of the view on the arm's own half:
    //       inside by guard.edge, at least ownHalfMargin (NDC x) to its side of the centre (left arm left), above the
    //       console (guard.aboveConsole) and at most anchorTop high (NDC y; at least anchorBand above the console);
    //       [C121 r4] a crossAtHit weapon (melee) only above the console and inside the view (edge, anchorMaxX), either
    //       half, any height: its `hit` is in the hit window where rule 2 lets it cross (RTS hook / uppercut);
    //    2. no forearm / fist / weapon box covers the keep-out square around the crosshair (half size keepOut of the half
    //       height, NDC y; square on the screen) in any sample - except inside the hit window (hitWindow s around `hit`,
    //       weapon types crossAtHit: the blow may cross the crosshair, coordinator 2026-12-10) - nor reaches the eye
    //       (near plane, always);
    //    3. the pauldron stays outside in every sample.
    //    No grid candidate meets all: the next scale of the whole arm (scales, about the shoulder) is tried; still none:
    //    the best in that order is kept (arm.guard.conflict = true, the report says what fails). Positive pitch at most
    //    15 deg (a gun sticking up looks wrong, coordinator). General: also for the V2 arms (C62 part B).
    // [C62 B] all shifts (outMax, backMax, lateral, vertical, forward) are SHARES OF THE ARM LENGTH (shoulder -> fist centre
    // at rest, measured per arm, at least minArmLen m), so one grid fits every model size (V1 metres / ~3 m arm before).
    // [C62 B QA] rule 1 also: the muzzle at most anchorMaxX (NDC x) from the centre - the weapon is SEEN inside the view
    // above the console in every aspect, not just its flash at the edge (coordinator, same weight as "the blow is seen");
    // the pauldron = its hull support points (extreme vertices) inside the view widened by pauldronMargin (NDC), not its
    // box. Grid b = 8 x 5 x 6 x 8 x 6 = 11520 candidates ([C121 r3], was 4800; the search stops at the first without a
    // violation, a candidate that misses the `hit` anchor costs one point test per variant; the time of the last
    // layout() in view.arms.layoutMs).
    guard: {
      steps: 16, outMax: 0.25, backMax: 0.25, minArmLen: 0.5,
      samples: 10,
      keepOut: 0.35,
      hitWindow: 0.15,
      crossAtHit: ['melee'],
      ownHalfMargin: 0.05,
      anchorMaxX: 0.7,
      pauldronMargin: 0.02,
      // [C62 B QA 2] pauldron = the upper arm's own meshes whose box centre is above the elbow by at least this share of
      // the shoulder -> elbow length (an elbow joint / blade on the upper arm node is checked as the rest of the arm);
      // no box of the rest of the arm may fill more than coverMaxShare of the view in any sample (also in the hit
      // window); own V2 weapon muzzle = mean of the vertices within muzzleTipShare (of the node's box size) behind the
      // furthest forward vertex at `hit`; a flash at most flashMaxShare of the view width at the muzzle's distance
      pauldronAboveElbow: 0.35,
      coverMaxShare: 0.3,
      muzzleTipShare: 0.04,
      flashMaxShare: 0.12,
      anchorTop: 0,
      anchorBand: 0.25,
      scales: [1, 0.9, 0.8, 0.7],
      b: {
        pitchDeg: [-90, -75, -60, -45, -30, -15, 0, 15],
        yawDeg: [-15, 0, 15, 30, 45],
        lateral: [-0.2, -0.1, 0, 0.15, 0.3, 0.45],
        // [C121 r3] up to +0.67 / +0.45: the RTS aim_<mount> holds keep the gun at the waist / chest (RTS "FPS: lower
        // third"), ~1.3 view half-heights below the horizon from the head eye; rule 1 wants the muzzle in NDC y
        // consoleTop + aboveConsole .. + anchorBand. +15 deg pitch and +0.17 alone cannot lift it there (QA C121:
        // conflict on both arms, no arm in view); the shift moves only the drawn arm (shoulder / pauldron stay out of view)
        vertical: [-0.5, -0.33, -0.17, 0, 0.17, 0.33, 0.5, 0.67],
        forward: [-0.3, -0.15, 0, 0.15, 0.3, 0.45],
      },
    },
    // dev/anim-lab.html "eye check": rays from the eye (rest pose, head straight) over a cols x rows grid of a view with
    // this vertical fov / aspect against the torso meshes (head and glass materials skipped); a hit = the own torso in view
    eyeCheck: { cols: 9, rows: 5, fovDeg: 70, aspect: 16 / 9, skipMaterial: /visor|glass/i },
  },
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
 * (earth / mars / venus / mercury) to its models and glass style; a faction without an entry (or a missing file) gets the default
 * entry. The code never knows faction names. `glass` below is the style when the file cannot be read at all.
 */
export const COCKPIT_DATA = {
  url: 'data/cockpit.json',
  glass: { glow: '#46c0ff', ring: 'circle' },
  ringShapes: ['circle', 'square', 'hexagon', 'diamond'],   // shapes the control targets know (data/cockpit.json glass.ring; [C41] diamond)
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
  // [C46] measured in mask_console.glb (dev/hud-levels.html checks both): ear_L / R disc radius around its centre (u, at
  // ear scale 1; the stats panel keeps clear of the left ear) and the joystick's reach above its foot (lever_legs /
  // lever_torso subtree top - node origin, u; computeControlLayout keeps the foot low enough that the top stays within
  // COCKPIT_CONSOLE.sideHeight)
  earRadius: 0.184,
  leverReach: 0.112,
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
  triGapShare: 0.06,             // [C46] room between the name and the percent (share of that column; "Zbraně 33 %")
  // [C81] corner icons as COCKPIT_SCREENS.triIcon; the rows sit right of the triangle, so weapons / move go under b / c
  triIcon: { size: 0.12, gap: 0.02, line: 0.1, deg: [90, -90, -90] },
  heatSplit: 0.55,             // heat screen: heat part width with a lock weapon (the lock row takes the rest)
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
  energyTri: { xW: 0.2, y: 585, size: 90, labelY: 650, knob: 0.1, dot: 0.07, hitPad: 0.3,
    // [C81] corner icons: size (units, grows with the text factor like the labels), gap from the corner (clears the
    // knob), direction from the corner (degrees counterclockwise from the right; a = shield, b = weapons, c = move)
    icon: { size: 22, gap: 10, deg: [90, 180, 0] } },
  // [C81] corner icon strokes of every glass variant (energyIcons.js): line / dark rim per side as shares of the icon size
  energyIcon: { line: 0.1, rim: 0.08 },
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
  // [C46] side clusters kept clear of the DOM panels (stats, Defense panel, crosshair group), the tape, the arm readouts
  // and the touch controls (pause, centre button, control targets): src/view/cockpit/hudFit.js moves a side inwards
  // (shiftStep up to maxShift units) and up / down, and only then makes it smaller (scaleStep, never below minScale).
  // gap / edge in drawing units; labelHalf = half width of the longest side label (~6 glyphs of fontSize, "TEPLOTA",
  // "PŘEHŘÁTÍ": dev/hud-levels.html measures them); descent = glyph share under the baseline. Variants inherit it.
  // [C46 QA] minTextPx = real CSS px floor of the main glass font (fontSize; the other sizes keep their proportion), so
  // the glass stays readable on a phone (22 units at 360 px height = 7.9 px). maxShift 360 / minScale 0.4: a phone at HUD
  // 140 % with touch 1.4 needs the side past the stats panel (~290 units), 4:3 + Defense needs the side small.
  // The left side's energy element (triangle / core / prism, with the speedometer) moves right when the heat label would
  // reach it (narrow views, grown text; hudFit.energyShift: label halves + gap, no own constant).
  fit: { gap: 8, edge: 6, minScale: 0.4, scaleStep: 0.05, shiftStep: 10, maxShift: 360, labelHalf: 66, descent: 0.3,
    // [C70] arm label = part name: half width = (glyphs + armExtraChars for " 99") x armGlyphEm x fontSize / 2 (hudFit.glassArmLabelHalf)
    armGlyphEm: 0.7, armExtraChars: 4,
    minTextPx: 9 },
};

/**
 * [C32] Control targets on the glass (levels light / clear, touch only; TouchControlsView): a translucent shape of the
 * faction's style (data/cockpit.json glass.ring) exactly on the touch zones: left = the move joystick zone
 * (moveLever, joystickRadius), right = its mirror on the aim half; inner shape = the joystick knob. Dots on the rim:
 * left = legs health, right = ready missiles (no missile weapon: one dot per weapon arm, lit when ready).
 * Angles of the dot arc in turns of PI from the right, clockwise (the drawing's 1.15 .. 1.85 = over the top).
 */
/**
 * [C81 B] Corner icons on the 3D energy element of the capsule / shield / heavy consoles (CockpitConsole.addEnergyIcons):
 * one texture of three cells (shield, weapons, move; src/view/cockpit/energyIcons.js) per console, white strokes with
 * a dark rim, tinted by the console's energyIcon.color. texPx = one cell's side (canvas px), fill = icon share of the
 * cell, line / rim = stroke / rim per side (shares of the icon), opacity at full screen power (fades with it, powerOff).
 */
export const COCKPIT_ENERGY_ICONS = { texPx: 128, fill: 0.84, line: 0.1, rim: 0.07, rimColor: 'rgba(0, 0, 0, 0.6)',
  opacity: 0.95,
  // [C81 B QA] an icon's lower edge stays this share of the view height above the bottom edge (NDC -0.95; the 3D
  // elements sit at the edge: icons below them moved up, CockpitConsole.liftEnergyIcons)
  bottomShare: 0.03 };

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
  dotRadiusShare: { circle: 1.147, square: 1.5, hexagon: 1.187, diamond: 1.26 },
  // [C37] hexagon of drawing T (ctlHex): pointy top (a corner straight up), corner radius 155 / 150 of the zone radius
  hexRadiusShare: 155 / 150,
  // [C41] Mercury rhombus of drawing T (ctlDia, zone r 150): corner radius 165 / 150 (up / down), half width 0.92 of it;
  // the dots (rotated squares, half side dotHalf) sit along the two upper edges, dotLift above them, spread over
  // +-dotSpan (t = (i + 0.5) / n); shares of the zone radius
  diamond: { radiusShare: 165 / 150, halfWidth: 0.92, dotSpan: 152 / 150, dotLift: 24 / 150, dotHalf: 7 / 150 },
  // [C44] Mars square of drawing T (ctlSq, zone r 150): half side 140 / 150; square dots (half side dotHalf) in a row
  // dotLift above the top edge, spread over +-dotSpan (t = (i + 0.5) / n); shares of the zone radius
  square: { halfShare: 140 / 150, dotSpan: 130 / 150, dotLift: 17 / 150, dotHalf: 7 / 150 },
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
  // [C41 QA] a board goes above its sphere only while it keeps holoMinShare of its size, else beside the sphere (inside
  // up to holoInnerMaxW x the view width from the side edge; src/view/cockpit/sideScreens.js)
  // [C46 QA] 0.6 -> 0.8: above the sphere only while the board keeps 80 %, else the bigger of beside / above (never
  // smaller than before); beside it there is room for at least holoMinFramePx x hudViewScale of frame width (not into
  // the centre part; 4:3 + touch 1.4 left ~89 x 42 px). [C46 QA 2] it is also the boards' size floor: with no room beside
  // the sphere either (4:3, touch 1.4: sphere and centre part in u) the board goes above the sphere at holoMinFramePx x
  // hudViewScale wide, its top past COCKPIT_CONSOLE.sideHeight (sideScreens.js mode 'aboveMin')
  holoMinShare: 0.8,
  holoMinFramePx: 100,
  holoInnerMaxW: 0.25,
  holoWideW: 16 / 9,
  lever: { insetW: 0.12, height: 0.128 },
  leverLamps: { tilt: ['core'], fire: [] },   // *_ring always tilts; lamps under the pivot by node suffix
  coreHit: 0.085,
  coreTri: 0.42,                 // triangle corners at this share of the hit square's side from its centre
  coreArcDeg: [25, -95, 145],    // ring centres (deg, counterclockwise from the right): shield, weapons, move
  // [C81 B] corner icons on the 3D core (COCKPIT_ENERGY_ICONS): size / gap past the rings / lift in front of them (u),
  // direction from the core centre per corner (shield, weapons, move), tint (the Venus glass light). [C81 B QA] weapons
  // not down at its ring (-95): the core sits at the screen's bottom edge (verify-c81-c82 V1) - beside it on the right
  energyIcon: { size: 0.03, gap: 0.006, lift: 0.002, deg: [25, -5, 145], color: '#e4c2ff' },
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
    // [C81] corner icons outside the arcs: gap from the arcs' outer edge, direction from the core centre (weapons not
    // straight down at its arc centre -94: "ENERGIE" is there; -140 is still inside its arc's span -148 .. -40)
    icon: { size: 22, gap: 4, deg: [26, -140, 146] },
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

// ======================================================================================== [C41] Mercury cockpit

/**
 * [C41] Mercury helmet (models/cockpit/mercury/helmet.glb, CockpitFrame; docs/notes/c40-mercury-cockpit-models.md,
 * Zapojení 2): the brow plates (light: brow_L / R, full: brow_L_full / R_full) and the mask edges stretch from x = 0 like
 * the Venus domes (edgeInnerX 0); the light slot and the sensor box (mask_flat) are fixed; the walls keep their file
 * distance from the side edges (no stretch). Level full moves the slot and the cabin lights down by fullDrop.y (m).
 * Slats wall_<side>_slat_0 .. count - 1 (0 = bottom) light one by one from the bottom: gauges per wall (left, right) =
 * 'heat' / 'shield' (screens.readout).
 */
export const COCKPIT_HELMET_MERCURY = {
  ...COCKPIT_HELMET,
  edgeInnerX: 0,
  domes: ['brow_L', 'brow_R', 'brow_L_full', 'brow_R_full'],
  fixed: ['brow_slot', 'mask_flat'],
  walls: ['wall_L', 'wall_R'],
  slats: { parts: ['wall_L', 'wall_R'], seg: 'slat', count: 9, gauges: ['heat', 'shield'] },
  lampOff: 0.12,                 // an unlit slat keeps this share of its glow
  fullDrop: { y: -0.084, parts: ['brow_slot', 'cabin_light_L', 'cabin_light_R'] },
  levels: {
    full: ['brow_L_full', 'brow_R_full', 'brow_slot', 'wall_L', 'wall_R', 'cabin_light_L', 'cabin_light_R'],
    light: ['brow_L', 'brow_R', 'brow_slot', 'mask_edge_L', 'mask_edge_R', 'mask_flat', 'cabin_light_L', 'cabin_light_R'],
    clear: [],
  },
};

/**
 * [C41] Mercury shutter (SHUTTER_ANIMS.vsplit in CockpitFrame; C40 "Clona Merkuru"): the two plates of helmet.glb
 * (shutter_top with its child shutter_seam, shutter_bottom) meet along a V seam. Closed = their file position + raise
 * (m, up); opening moves shutter_top up and shutter_bottom down by (1 - shutter) x travel each (pure translation, x / y
 * scaled with another fov like the helmet). The seam glows full while shutter >= seamFullFrom and fades out to
 * seamOffBelow (x the cabin power). seam / plateReach / depth describe the model for dev/hud-levels.html: seam corners
 * (|x|, y) of the closed V relative to the view centre (m), the top plate reaches up to y +plateReach, the bottom one
 * down to -plateReach (closed), each +-halfWidth wide, plates depth m ahead of the eye.
 */
export const COCKPIT_SHUTTER_VSPLIT = {
  raise: 2.2,
  travel: 1.10,
  seamFullFrom: 0.9,
  seamOffBelow: 0.5,
  seam: [[0, -0.18], [0.40, -0.18], [1.30, 0.18], [2.10, 0.18]],
  plateReach: 0.90,
  halfWidth: 2.1,
  depth: 1.16,
};

/**
 * [C41] Mercury shield console (models/cockpit/mercury/shield_console.glb, CockpitConsole kind 'shield', level full;
 * C40 Zapojení 3): units u like COCKPIT_MASK, heights from the screen's bottom edge. The sides (file width sideLen,
 * origin sideOrigin from the corner) are scaled in x by W / sideRefW from their corner (their dots with them); the centre
 * part (with the energy prism) at its file height; fill strips only where sides and centre leave a gap. Screens L / R:
 * outer frame edge fromEdge from the side edge, frame bottom at `bottom` (u); scaled by screenScaleNarrow on narrow
 * screens (4:3, linear up to 16:9; decided C40 Q3) and laid out in a smaller unit when their top would pass
 * COCKPIT_CONSOLE.sideHeight; above a prism lever that reaches under them (screenLeverGap). Radar / mech screens at
 * -+ centerW x W, file height. Prism levers: foot at -+(W/2 - insetW x W), lever.height above the bottom, the pivot on
 * the file's *_pivot node (0.028 u above the foot), tilt like the Earth joysticks; *_strip lights on tilt / shot,
 * *_base_glow follows the power. Energy prism: beams 0 / 1 / 2 = shield / weapons / move (0 up, 1 right down, 2 left
 * down), each glows by its share (full from coreFullShare); sensor_dot pulses. Dragging over the prism (coreHit, u)
 * sets the split; the drag corners point along the beams (coreArcDeg, coreTri as COCKPIT_CAPSULE). Mask dots
 * mask_side_<s>_dot_0 .. sideDots - 1 (0 = at the edge): left = the left arm's charge, right = the right arm's.
 */
export const COCKPIT_SHIELD = {
  sideRefW: 16 / 9,
  sideOrigin: 0.375,
  sideLen: 0.75,
  centerHalf: 0.196,
  fillOverlap: 0.01,
  maxTop: 0.21,
  screenSide: { fromEdge: 0.06, bottom: 0.32 },
  screenLow: { centerW: 0.2 },
  screenScaleNarrow: 0.8,
  screenNarrowW: 4 / 3,
  screenWideW: 16 / 9,
  screenLeverGap: 0.012,
  // [C41 QA] a side screen goes above its lever only while it keeps screenMinShare of its size, else beside the lever
  // (inside up to screenInnerMaxW x the view width from the side edge; src/view/cockpit/sideScreens.js)
  // [C46 QA] 0.6 -> 0.8 and screenMinFramePx as COCKPIT_CAPSULE.holoMinShare / holoMinFramePx (4:3 + touch 1.4 left
  // the screens ~52 x 24 px)
  screenMinShare: 0.8,
  screenMinFramePx: 100,
  screenInnerMaxW: 0.25,
  // [C44 QA] on narrow views (aspect <= innerAspect[0]) the inner edge may reach screenInnerMaxNarrowW (lerped to
  // screenInnerMaxW at innerAspect[1]): at 4:3 and touch 1.3-1.4 the screen beside the lever kept only 35-39 % of its size
  screenInnerMaxNarrowW: 0.265,
  screenInnerAspect: [4 / 3, 16 / 9],
  lever: { insetW: 0.12, height: 0.108 },
  leverLamps: { tilt: ['strip'], fire: [] },
  sideDots: 5,
  coreHit: 0.085,
  coreTri: 0.42,
  coreArcDeg: [90, -30, 210],    // drag corners (deg, counterclockwise from the right): shield, weapons, move
  // [C81 B] corner icons past the beams (as COCKPIT_CAPSULE.energyIcon; tint = the Mercury glass light)
  // [C81 B QA] weapons / move to the sides (-5 / 185), not down along the beams: the prism sits at the bottom edge
  energyIcon: { size: 0.03, gap: 0.006, lift: 0.002, deg: [90, -5, 185], color: '#ffe39a' },
  coreFullShare: 0.6,
  coreBeamMin: 0.15,             // a beam at share 0 keeps this share of its glow
  sensorPulseHz: 0.8,
  sensorPulseMin: 0.55,
  lampOff: 0.12,
  tiltLitShare: 0.15,
  triggersWithFireButtons: true,
  showCenterButton: false,
};

/**
 * [C41] Screens of the shield console (atlas profile 'shield', cockpit/screens.js): sizes (u) = the screen meshes of
 * shield_console.glb. Drawn opaque; the model's frames cover the cut corners, so content keeps out of `safe` (shares of
 * the width / height, large / small screens). Content after drawing B: shL = both arms (label + charge beam with a
 * bright head), shR = speed chevron ladder (km/h) + legs / torso twist, shRadar = rhombus radar, shMech = the own mech
 * parts (front view) by state. Layout shares of the screen height unless noted.
 */
export const COCKPIT_SHIELD_SCREENS = {
  order: ['shL', 'shR', 'shRadar', 'shMech'],
  mesh: { shL: 'screen_L', shR: 'screen_R', shRadar: 'screen_radar', shMech: 'screen_mech' },
  size: { shL: [0.254, 0.114], shR: [0.254, 0.114], shRadar: [0.164, 0.084], shMech: [0.164, 0.084] },
  atlasPxPerU: { full: 1000, reduced: 720, minimal: 512 },
  quadLift: 0.001,
  safe: { large: [0.039, 0.088], small: [0.061, 0.119] },
  background: '#0c0a06',
  glow: '#ffb21e',
  light: '#ffe39a',
  off: '#3b3328',
  hot: '#ff6a2a',
  red: '#ff4545',
  padSafe: 1.6,                  // content keeps this many corner cuts (`safe`) from the screen edges; the inner outline too
  inner: { alpha: 0.45, width: 0.014 },   // chamfered inner outline (width = share of the height)
  fontFamily: '"Barlow Semi Condensed", system-ui, sans-serif',
  labelSize: 0.17,
  valueSize: 0.2,
  arms: { rows: [0.3, 0.66], beamDy: 0.11, beamH: 0.07, headW: 0.06, headH: 0.13 },   // shL: label rows, beam under each
  speed: { y: 0.42, h: 0.16, n: 10, width: 0.035, valueY: 0.2 },                   // shR: chevron ladder, value above
  twist: { y: 0.82, h: 0.1, marker: 0.07, labelY: 0.64, steps: 40 },                 // shR: legs / torso tape
  radar: { r: 0.4, inner: 0.5, innerAlpha: 0.45, crossAlpha: 0.3, wedgeAlpha: 0.22, ring: 'rgba(255, 178, 30, 0.75)', me: '#ffe39a' },
  mech: { fillAlpha: 0.35, lineWidth: 0.02, pad: 0.06 },
  kmhPerMs: 3.6,
};

/**
 * [C41] HUD on the glass, Mercury variant (drawings A / T of docs/cockpit-concepts/mercury/index.html, glassHud):
 * drawing units as COCKPIT_GLASS. Straight heading tape with chamfered ends, a pointer + heading above the centre and a
 * diamond legs marker under it; slanted slats (heat left, shield right, from the bottom up); the energy prism (beams =
 * the actual split, hollow diamond = the target; drag like the Earth triangle); chevron speed ladder; own mech parts by
 * state ("armour"); rhombus radar with its view wedge; under the crosshair both arms' charge beams (+ magazine dots);
 * the target <( ◇ )> over the locked target. tape.avoidGap includes the heading text above the tape line.
 */
export const COCKPIT_GLASS_MERCURY = {
  ...COCKPIT_GLASS,
  hot: '#ff6a2a',
  red: '#ff4545',
  off: '#3b3328',
  light: '#ffe39a',
  opacity: 0.92,
  tape: { y: 150, halfC: 306, ticks: 19, tickDeg: 10, major: 3, tickShort: 9, tickLong: 18, chamfer: 12,
    pointerW: 10, pointerH: 12, pointerDy: 18, headingDy: 26, headingSize: 18, markerDy: 30, markerS: 7,
    avoidGap: 66, avoidRemeasure: 3 },
  heat: { xW: 0.07, w: 64, h: 12, slant: 8, top: 300, step: 27, segs: 9, labelDx: 28, labelY: 560 },
  shieldSegs: 9,
  prism: { xW: 0.2, dxC: -80, y: 592, s: 46, fillAlpha: 0.12, line: 3, beam: 3, centre: 9, knob: 8, fullShare: 0.6,
    labelY: 665, labelSize: 17, hitPad: 0.35,
    // [C81] corner icons as COCKPIT_GLASS.energyTri.icon; weapons (b, right down) steeply down: the speed ladder is right
    icon: { size: 20, gap: 9, deg: [90, -60, -150] } },
  speed: { xW: 0.2, dxC: -10, y: 610, w: 150, n: 10, h: 10, width: 4, textDy: 20, textSize: 22 },
  kmhPerMs: 3.6,
  armor: { xW: 0.8, dxC: -90, y: 572, size: 100, fillAlpha: 0.35, labelDy: 72, labelSize: 17 },
  sonar: { xW: 0.8, dxC: 64, y: 572, r: 58, inner: 0.5, innerAlpha: 0.45, crossAlpha: 0.3, wedgeAlpha: 0.22, dimAlpha: 0.45,
    dot: 0.1, missileDot: 0.06, dash: [], ring1: 1, ring2: 1 },
  weapons: { y: 785, dxW: 0.14, barW: 160, barH: 8, barDy: 13, headW: 14, headH: 16, headInset: 4, dots: 6, dotW: 12, dotH: 8.4,
    dotSpan: 120, dotDy: 45 },
  lock: { size: 40, labelGap: 14, width: 4, innerWidth: 3, innerAlpha: 0.7, armingAlpha: 0.6, corner: 0, chevronH: 0.8,
    chevronOut: 1.45, innerGap: 16, innerH: 0.45, innerOut: 12, diamond: 15 },
};

// ======================================================================================== [C44] Mars cockpit

/**
 * [C44] Mars helmet (models/cockpit/mars/helmet.glb, CockpitFrame; docs/notes/c43-mars-cockpit-models.md, Zapojení 2):
 * the domes (light: dome_L / R, full: dome_L_full / R_full) and the mask edges stretch from x = 0 (edgeInnerX 0); the
 * tongues (dome_tab / dome_tab_full) and the hazard stripe (mask_sunk) are fixed; the cheek plates and slivers keep their
 * file distance from the side edges (walls, no stretch). Ear dials (`dials`, origin = disc centre = needle pivot):
 * level light like the walls; level full scaled by fullScale and at x = -+(hw - fullInset), three y fullY (m). Their
 * needles <ear>_<needle> turn by rotation.z = -v x sweepDeg (v 0..1, file = zero): left = speed (share of the sprint
 * speed), right = heat (screens.readout); the shown value follows the real one by followPerFrame per frame (smooth).
 * Level full moves the cabin lights down by fullDrop.y. Shutter: one plate (kind 'drop', COCKPIT_SHUTTER_DROP) with two
 * turning latches (shutterLocks, children of the plate, pivot = origin) and two steam spots (shutterSteam, Empties).
 */
export const COCKPIT_HELMET_MARS = {
  ...COCKPIT_HELMET,
  edgeInnerX: 0,
  domes: ['dome_L', 'dome_R', 'dome_L_full', 'dome_R_full'],
  fixed: ['dome_tab', 'dome_tab_full', 'mask_sunk'],
  walls: ['cheek_L', 'cheek_R', 'cheek_sliver_L', 'cheek_sliver_R'],
  dials: { parts: ['ear_L', 'ear_R'], needle: 'needle', gauges: ['speed', 'heat'], sweepDeg: 270, fullScale: 100 / 110,
    fullInset: 0.0597, fullY: 0.1176, followPerFrame: 0.2 },
  plates: ['shutter_plate'],
  shutterLocks: ['shutter_lock_L', 'shutter_lock_R'],
  shutterSteam: ['shutter_steam_L', 'shutter_steam_R'],
  fullDrop: { y: -0.0444, parts: ['cabin_light_L', 'cabin_light_R'] },
  levels: {
    full: ['dome_L_full', 'dome_R_full', 'dome_tab_full', 'cheek_L', 'cheek_R', 'ear_L', 'ear_R', 'cabin_light_L', 'cabin_light_R'],
    light: ['dome_L', 'dome_R', 'dome_tab', 'cheek_sliver_L', 'cheek_sliver_R', 'ear_L', 'ear_R', 'mask_edge_L', 'mask_edge_R',
      'mask_sunk', 'cabin_light_L', 'cabin_light_R'],
    clear: [],
  },
};

/**
 * [C44] Mars shutter (SHUTTER_ANIMS.drop in CockpitFrame; C43 "Clona Marsu"): one heavy plate. Closed = its file
 * position + raise (m, up). The opening runs on the opening time t (0..1, the boot sequence's eased shutter turned back
 * into time): until jerkEnd the plate jerks up by `jerk` (ease-out), until lockEnd the latches turn out by lockDeg
 * (left +, right -; ease-in-out) while the plate settles back and a puff of steam leaves each steam spot, then it drops by
 * `slide` (ease-in) behind the chin. Closing runs backwards without the jerk and without steam. x / y follow another fov
 * like the helmet (x also widens on views wider than the reference). Steam (graphics tier: puffs per side, none on
 * minimal): soft round sprites (one shared geometry / material / texture, InstancedMesh) drifting out / up from the steam
 * spots between steam.from and steam.to of t, growing and fading; size / spread in m. plateHalf / depth describe the
 * model for dev/hud-levels.html (plate +-x, +-y around its origin; depth range ahead of the eye).
 */
export const COCKPIT_SHUTTER_DROP = {
  raise: 2.2,
  jerk: 0.03,
  slide: 1.9,
  lockDeg: 100,
  jerkEnd: 0.08 / 1.2,
  lockEnd: 0.35 / 1.2,
  plateHalf: [2.1, 0.95],
  depth: [1.23, 1.29],
  steam: {
    // [C44 QA] stronger: more, bigger, denser puffs that stay longer (QA: "weak and small")
    puffs: { full: 10, reduced: 5, minimal: 0 },
    from: 0.08 / 1.2,
    to: 0.95,
    size: 0.1,                   // puff diameter at its start (m) ...
    grow: 0.34,                  // ... + this at its end
    spread: 0.22,                // drift out of the plate's side (m at the end)
    rise: 0.18,                  // drift up (m at the end)
    fanDeg: 75,                  // puffs fan out over this angle (outwards / up)
    inner: 0.45,                 // every other puff drifts this share less (a dense core at the pin)
    fadeIn: 0.1,                 // share of the puff's life to full opacity
    fadeOut: 0.4,                // share of the puff's life it fades out at the end
    opacity: 0.8,
    color: 0xd8d6d0,
    texturePx: 64,               // soft round sprite (canvas radial gradient)
    lift: 0.004,                 // puffs this far in front of the steam spots (m)
  },
};

/**
 * [C44] Mars heavy console (models/cockpit/mars/heavy_console.glb, CockpitConsole kind 'heavy', level full; C43
 * Zapojení 3): units u like COCKPIT_MASK. Sides scaled in x by W / sideRefW from their corner (file width sideLen,
 * origin sideOrigin from the corner); the centre part (energy triangle, roller counter) at its file height; fill strips
 * only where sides and centre leave a gap. Screens (opaque CRTs, atlas profile 'heavy'): L / R plate centre
 * screenSide.centerIn from the side edge at full size, on narrow screens (4:3, linear up to 16:9) screenScaleNarrow and
 * centerInNarrow (decided C44 Q4); frame bottom from the file; a smaller unit when their top would pass
 * COCKPIT_CONSOLE.sideHeight, beside / above a lever reaching under them (sideScreens.js). Hammer / heat screens at
 * -+ screenLow.centerW x W, file height. Heavy levers: foot at -+(W/2 - insetW x W), lever.height above the bottom, the
 * pivot on the file's *_pivot node, tilt like the Earth joysticks; only *_button lights (on a shot). Hoses follow the
 * lever foot of their side (file offset). Energy triangle: segments 0 / 1 / 2 = shield / weapons / move (0 up, 1 right
 * down, 2 left down), each glows by its share (full from coreFullShare); dragging over it (coreHit, u) sets the split.
 */
export const COCKPIT_HEAVY = {
  sideRefW: 16 / 9,
  sideOrigin: 0.35,
  sideLen: 0.70,
  centerHalf: 0.267,
  fillOverlap: 0.01,
  maxTop: 0.22,
  screenSide: { centerIn: 0.222, centerInNarrow: 0.19 },
  screenLow: { centerW: 0.22 },
  screenScaleNarrow: 0.8,
  screenNarrowW: 4 / 3,
  screenWideW: 16 / 9,
  screenLeverGap: 0.012,
  screenMinShare: 0.6,
  screenInnerMaxW: 0.25,
  screenInnerMaxNarrowW: 0.265,  // [C44 QA] as COCKPIT_SHIELD
  screenInnerAspect: [4 / 3, 16 / 9],
  lever: { insetW: 0.12, height: 0.091 },
  leverLamps: { tilt: [], fire: ['button'] },
  hoses: ['hose_L', 'hose_R'],
  coreHit: 0.07,
  coreTri: 0.42,
  coreArcDeg: [90, -30, 210],    // drag corners (deg, counterclockwise from the right): shield, weapons, move
  // [C81 B] corner icons past the segments (as COCKPIT_CAPSULE.energyIcon; tint = the Mars glass light)
  // [C81 B QA] weapons / move to the sides (-5 / 185), not down: the triangle sits at the bottom edge
  energyIcon: { size: 0.026, gap: 0.005, lift: 0.002, deg: [90, -5, 185], color: '#ffb4a2' },
  coreFullShare: 0.6,
  coreSegMin: 0.15,              // a segment at share 0 keeps this share of its glow
  triggersWithFireButtons: true,
  showCenterButton: false,
};

/**
 * [C44] Screens of the heavy console (atlas profile 'heavy', cockpit/screens.js): sizes (u) = the screen meshes of
 * heavy_console.glb. Drawn opaque as CRTs (dark background, red-orange content, faint scan lines on the better tiers);
 * the model's frames cover the rounded corners, so content keeps out of `safe` (shares of the width / height, large /
 * small screens). hvRadar = square radar with a grid, hvMech = own mech parts by state + armour %, hvHammer = the
 * readiness blocks of the arm without the counter (label = its weapon), hvHeat = heat blocks, hvDigit0..2 = the roller
 * counter (ammo of the first arm with a magazine: hundreds, tens, units; dashes without one). Layout shares of the height.
 */
export const COCKPIT_HEAVY_SCREENS = {
  order: ['hvRadar', 'hvMech', 'hvHammer', 'hvHeat', 'hvDigit0', 'hvDigit1', 'hvDigit2'],
  mesh: { hvRadar: 'screen_L', hvMech: 'screen_R', hvHammer: 'screen_hammer', hvHeat: 'screen_heat',
    hvDigit0: 'counter_digit_0', hvDigit1: 'counter_digit_1', hvDigit2: 'counter_digit_2' },
  size: { hvRadar: [0.207, 0.094], hvMech: [0.207, 0.094], hvHammer: [0.154, 0.068], hvHeat: [0.154, 0.068],
    hvDigit0: [0.022, 0.032], hvDigit1: [0.022, 0.032], hvDigit2: [0.022, 0.032] },
  screens: ['hvRadar', 'hvMech', 'hvHammer', 'hvHeat'],   // the CRTs (frames in the model)
  digits: ['hvDigit0', 'hvDigit1', 'hvDigit2'],           // the roller counter (children of mask_center)
  atlasPxPerU: { full: 1000, reduced: 720, minimal: 512 },
  quadLift: 0.001,
  safe: { large: [0.04, 0.085], small: [0.05, 0.12] },
  padSafe: 1.4,                  // content keeps this many corner margins (`safe`) from the edges
  corner: 0.12,                  // inner outline corner radius (share of the height)
  inner: { alpha: 0.35, width: 0.016 },
  scanlines: { full: 0.05, reduced: 0.08, minimal: 0 },   // scan line step (share of the height; 0 = none) per tier
  scanAlpha: 0.16,
  background: '#0d0807',
  glow: '#ff5a3c',
  light: '#ffb4a2',
  off: '#3a2c26',
  hot: '#ffae2a',
  warn: '#ffd23a',
  fontFamily: '"Barlow Semi Condensed", system-ui, sans-serif',
  labelSize: 0.2,
  valueSize: 0.24,
  radar: { r: 0.36, gridAlpha: 0.3, ring: 'rgba(255, 90, 60, 0.75)', me: '#ffb4a2', enemy: '#ffd23a' },
  mech: { fillAlpha: 0.35, lineWidth: 0.02, pad: 0.1, area: 0.55, textX: 0.78 },   // mech in the left `area` of the width
  blocks: { n: 5, gap: 0.08, h: 0.3, y: 0.66, labelY: 0.3 },   // hammer: n blocks (gap = share of a block's width)
  heat: { n: 8 },
  digit: { size: 0.8, dash: '-' },
  kmhPerMs: 3.6,
};

/**
 * [C44] HUD on the glass, Mars variant (drawings A / T of docs/cockpit-concepts/mars/index.html, glassHud): drawing
 * units as COCKPIT_GLASS. Straight heading tape with square ticks and a square legs marker above it; block columns (heat
 * left, armour = the parts' remaining hit points right, from the bottom up); the riveted energy triangle (drag like the
 * Earth triangle: dot = actual split, hollow ring = target) and the analog speed dial; own mech parts by state and the
 * square radar with its grid; under the crosshair per arm a roller counter (arms with a magazine; the spin-up ring stays
 * inactive: the simulation has no spin-up) or readiness blocks; a yellow artillery sight (ring, cross ticks, dashed
 * arc, distance) over the locked target. tape.avoidGap includes the marker above the tape line.
 */
export const COCKPIT_GLASS_MARS = {
  ...COCKPIT_GLASS,
  hot: '#ffae2a',
  red: '#ffd23a',                // warnings (overheat, lost) in hazard yellow: the glow is already red
  off: '#3a2c26',
  light: '#ffb4a2',
  target: '#ffd23a',
  opacity: 0.92,
  tape: { y: 210, halfC: 288, ticks: 17, tickDeg: 7.5, major: 4, tickW: 4, tickH: 9, majorW: 8, majorH: 16, markerW: 18,
    markerH: 14, markerDy: 22, avoidGap: 42, avoidRemeasure: 3 },
  heat: { xW: 0.07, w: 40, h: 20, step: 26, top: 330, segs: 9, labelDx: 20, labelY: 590 },
  shieldSegs: 9,
  tri: { xW: 0.2, dxC: -84, y: 592, s: 44, fillAlpha: 0.12, line: 4, rivet: 10, knob: 9, dot: 6, labelY: 665, labelSize: 17,
    hitPad: 0.35,
    // [C81] corner icons as COCKPIT_GLASS.energyTri.icon; b = weapons right down, c = move left down (radial)
    icon: { size: 22, gap: 11, deg: [90, -30, -150] } },
  speed: { xW: 0.2, dxC: 46, y: 590, r: 50, ticks: 9, from: 135, sweep: 270, tickIn: 0.78, tickOut: 0.92, redFrom: 7,
    needle: 0.75, hub: 5, tickWidth: 3, needleWidth: 4, ringWidth: 5, valueDy: 0.55, valueSize: 13 },
  kmhPerMs: 3.6,
  armor: { xW: 0.8, dxC: -90, y: 572, size: 90, fillAlpha: 0.35, labelDy: 72, labelSize: 17 },
  sonar: { xW: 0.8, dxC: 66, y: 572, r: 52, gridAlpha: 0.3, dot: 0.115, missileDot: 0.07, dimAlpha: 0.45, dash: [],
    ring1: 1, ring2: 1 },
  weapons: { y: 788, dxW: 0.14, digitDx: -48, digitW: 22, digitH: 32, digitStep: 24, digitSize: 24, digitDy: 25,
    labelDy: -8, labelSize: 17, ringDx: 70, ringDy: 16, ringR: 18, ringWidth: 5, blocks: 5, blockS: 20, blockStep: 26,
    blockDx: -62, blockDy: 12, blockLabelDy: -3, digitFill: '#0d0807', digitStroke: '#6d7072', digitStrokeWidth: 2 },
  lock: { size: 44, tick: 14, width: 3.5, tickWidth: 4, arcInset: 9, arcDeg: 60, arcWidth: 2, dash: [5, 5], labelGap: 20,
    armingAlpha: 0.6, corner: 0, rangeStepM: 5 },
};

/**
 * [C37] Cockpit layouts (data/cockpit.json `layout` of an entry): helmet formulas (CockpitFrame), console kind
 * (CockpitConsole: 'mask' = COCKPIT_MASK / mask_console.glb, 'capsule' = COCKPIT_CAPSULE / capsule_console.glb,
 * [C41] 'shield' = COCKPIT_SHIELD / shield_console.glb, [C44] 'heavy' = COCKPIT_HEAVY / heavy_console.glb) and the glass
 * HUD variant (Hud: 'earth' = GlassHud, 'venus' = GlassHudVenus, [C41] 'mercury' = GlassHudMercury, [C44] 'mars' =
 * GlassHudMars). An unknown layout = COCKPIT_DATA.layout.
 * A missing / incomplete model of another layout falls back to the Earth models (COCKPIT_MODELS.helmet / maskConsole
 * with this table's earth entry), then to frame.glb / console.glb.
 */
export const COCKPIT_LAYOUTS = {
  earth: { helmet: COCKPIT_HELMET, console: 'mask', glass: 'earth', shutter: { kind: 'slide' } },
  venus: { helmet: COCKPIT_HELMET_VENUS, console: 'capsule', glass: 'venus', shutter: { kind: 'slide' } },
  mercury: { helmet: COCKPIT_HELMET_MERCURY, console: 'shield', glass: 'mercury', shutter: { kind: 'vsplit' } },   // [C41]
  mars: { helmet: COCKPIT_HELMET_MARS, console: 'heavy', glass: 'mars', shutter: { kind: 'drop', openSeconds: 1.2 } },   // [C44]
};

/**
 * [C39] Viewport shutter of the cockpit (start / power-down). A layout's `shutter` = { kind, openSeconds?, skipSeconds?,
 * closeSeconds? }: `kind` = the animation in CockpitFrame (SHUTTER_ANIMS; 'slide' = two plates from the top and the
 * bottom, the Earth / Venus helmets and frame.glb; [C41] 'vsplit' = the Mercury plates parting up / down along their V
 * seam, COCKPIT_SHUTTER_VSPLIT; [C44] 'drop' = the Mars plate jerking, unlatching with steam and dropping behind the chin,
 * COCKPIT_SHUTTER_DROP), the times override BOOT_TIMING.shutterSeconds / skipShutterSeconds /
 * shutterCloseSeconds (missing = BOOT_TIMING). A new faction adds its layout entry + its animation in CockpitFrame;
 * Arena.js / BootView.js read it through ArenaView.shutterSpec. veilColor = what the world pass draws instead of the map
 * while the shutter is fully closed (no map before / behind a closed shutter, ArenaView.draw); same as BOOT_VIEW.darkColor.
 */
export const COCKPIT_SHUTTER = {
  defaultKind: 'slide',
  veilColor: 0x050607,
};
