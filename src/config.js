// Steel Men – konfigurace modelů a socketů – SIT
import { partKey } from './data/PartKeys.js'; // [OL1-W2] part keys (PartKeys imports nothing: no cycle)

export const MODELS_BASE = './models/';

// How model files are served: 'glb' = plain .glb files (local server); 'base64' = each model as
// <name>.glb.txt with base64 content (claude.ai artifact build – artifacts do not serve .glb).
// tools/build-artifact.ps1 switches this to 'base64' in its dist/ copy; keep 'glb' here.
export const MODEL_ENCODING = 'glb';
// [PAGES3] Robot arms: only the left file of a pair is loaded, the right one is its mirror image (src/core/mirrorScene.js).
// pattern = a right arm file, source = its left file. tools/optimize-web-models.ps1 leaves the right files out of the web build.
export const MODEL_MIRROR = { pattern: /^(.*mechV2\/\w+\/Arm\w+)R(_LOD\d)?\.glb$/, source: '$1L$2.glb' };

// Version label on the main menu ("test version v22"): the artifact version it is published as.
// Raise it before every artifact publish (docs/HANDOFF.md, "Artefakt").
export const GAME_VERSION = 'v59';
// Game name (brand, shown in the main menu title; not translated)
export const GAME_NAME = 'STEEL MEN';
export const BASE64_MODEL_SUFFIX = '.txt';

// --- [F2] weapon accuracy (src/game/Combat.js; balance numbers are in data/stats.json rules.combat.accuracy) ---
export const ACCURACY = {
  enabled: true,            // false = old rule (accuracy − evasion, no range / movement / melee factor, miss lands beside the target)
  testShots: 1000,          // default sample size of Combat.accuracyReport (console test)
  testRangeSteps: [0, 0.25, 0.5, 0.75, 1], // shares of the weapon range probed by the report
};
// --- [F2] end ---

// Default faction (stats.json races key; model files end with the id in PascalCase, TankCannonEarth.glb)
export const RACE = 'earth';

// Sestava robota pro danou rasu (sada Basic); [OL1-W2] part keys (src/data/PartKeys.js), both arms the same universal key
const BASIC_SET = 'Basic';
export function basicLoadout(race = RACE) {
  const arm = partKey(BASIC_SET, 'arm', race);
  return {
    legs:     partKey(BASIC_SET, 'legs', race),
    torso:    partKey(BASIC_SET, 'torso', race),
    leftArm:  arm,
    rightArm: arm,
  };
}

// Part stats (HP, armor, speed, weapons...) live in data/stats.json – see data/README.md

// Camera panning with WASD / arrows
export const CAMERA = {
  panSpeed: 80,               // units/s at the reference distance
  panReferenceDistance: 80,   // farther away = proportionally faster
  // Right mouse button: a short click without moving = order, holding and dragging = pan the map
  rightDragThreshold: 6,      // px – moving farther than this while holding the right button starts a pan (no order)
  rightClickMaxTime: Infinity, // s – a longer still press issues no order either (Infinity = only the distance decides)
  rightDragSpeed: 1,          // 1 = the ground under the cursor follows the mouse ("grab the map"); scales with zoom
  rightDragGrab: true,        // true = map follows the mouse, false = camera moves in the drag direction
  // Edge scrolling (src/ui/EdgeScroll.js, on/off in Settings → Game: settings.ui.edgeScroll)
  edgeScrollWidth: 8,         // px – cursor this close to a window edge pans the camera (only over the map, window focused)
  edgeScrollSpeed: 80,        // units/s at panReferenceDistance (farther away = proportionally faster, like WASD)
};

// Camera limits (src/core/CameraBounds.js): the look-at point may not leave the map
export const CAMERA_BOUNDS = {
  overshoot: 10,              // units – minimum overshoot past the map edge (used while no HUD is on screen)
  insetPerDistance: 0,        // units kept inside the edge per unit of camera distance (0 = off: the HUD overshoot replaces it)
  // HUD-aware overshoot: the look-at point may leave the map by the height of the tallest bottom HUD block (selector below,
  // measured on screen in px, so --hud-scale, resolution and zoom are respected) converted to ground units at the look-at point,
  // so a base on the map edge can be scrolled above the HUD.
  hudBlockSelector: '#hud-root .fp.bl, #hud-root .fp.br, #hud-root .fp.bm', // bottom frame blocks (command grid / minimap / selection)
  hudOvershootFactor: 1,      // share of that HUD height that may be overshot (1 = full height)
  minElevationSin: 0.3,       // lower bound of sin(camera elevation) when converting screen px to ground units (flat view guard)
  maxOvershoot: 400,          // units – hard cap of the total overshoot (map size independent safety)
};

// Camera at the start of a match (src/input/CameraKeys.js focusOnScreenCentre): the point is placed in the middle of the
// visible area above the HUD instead of the middle of the window
export const CAMERA_START = {
  freeAreaCentre: true,       // true = shift the look-at point so the focus lies in the centre of the area above the HUD
};

// Unit collisions and blocked move orders
export const MOVEMENT = {
  collisionStiffness: 0.5,   // share of an overlap removed per frame (1 = instantly, lower = softer push)
  // [PERF1] collision spatial hash: cell = largest unit radius × this (≥ 2 = every touching pair in neighbouring cells,
  // the rest is margin for pushes within the same tick), but at least collisionMinCell units
  collisionCellFactor: 3,
  collisionMinCell: 4,
  crewMass: 10,              // crews are pushed around by mechs (mechs use their stats mass)
  defaultMechMass: 100,      // collision mass of a mech whose stats are not loaded yet
  standingMassFactor: 25,    // a unit standing still counts this many times heavier in collisions,
                             // so walking units give way to it (targets are not shoved around by attackers)
  progressStep: 1,           // units – getting this much closer counts as progress
  progressFacing: 60,        // degrees – while turning more than this, the unit is not considered stuck
  nearTargetDistance: 40,    // within this distance of the target the unit gives up sooner
  nearGiveUpTime: 1,         // s without progress near the target (spot taken by another unit)
  giveUpTime: 4,             // s without progress further away
  // Mech collision radius = max(body, (half the arm-socket distance + arm thickness) × armRadiusFactor).
  // The radius is also the target size for weapon ranges, so keep it below the shortest melee range.
  armRadiusFactor: 0.9,      // < 1 lets arms of neighbouring mechs overlap slightly (they swing anyway)
  maxArmThickness: 5,        // units – caps the measured arm width (weapons sticking out sideways)
  maxMechRadius: 9.5,        // units – hard cap; must stay below the shortest melee weapon range (10 in
                             // stats.json), otherwise a mech touching its target could not reach it
  contactSlack: 0.5,         // units – attackers stop pushing once this close to touching the target
  bodyRadiusFactor: 0.48,    // body radius = larger side of the legs+torso bounding box × this
  ringRadiusFactor: 1.25,    // selection ring radius = collision radius × this…
  ringMinMargin: 1,          // …but at least this many units outside the collision radius
  overlapEpsilon: 1e-3,      // units – closer than this counts as "exactly on top of each other"
};

// Pathfinding (src/game/Pathfinding.js) around static obstacles (crewless mechs, later buildings)
export const PATHFINDING = {
  cellSize: 7,               // units – grid cell over the 600×600 map
  clearance: 1,              // units added to unit radius + obstacle radius when planning
  repathInterval: 1,         // s – re-plan towards a moving target at most this often
  repathMoveThreshold: 4,    // units – …and only when the target moved at least this much
  waypointReach: 3,          // units – a waypoint counts as reached within this distance
  goalTolerance: 1e-3,       // units – planned goal this close to the ordered one = goal reachable as asked
  sidePreference: 0.25,      // blocked goal: weight of "distance from the unit" when picking the free spot
                             // (0 = purely nearest to the goal, higher = prefer the side the unit comes from)
  // [pathfinding-v2] exact passability (docs/notes/pathfinding-v2.md): a cell is free when any point of its anchor
  // lattice (anchorSubdiv × anchorSubdiv points, spacing cellSize / anchorSubdiv) lies outside every inflated shape;
  // edges touching obstacle cells are checked by an exact segment test (with one axis-aligned elbow), corner cutting
  // allowed when the test passes. false = the old centre sampling + no corner cutting (probe comparison only).
  exactEdges: true,
  anchorSubdiv: 5,           // odd: the cell centre is a lattice point
  reachMargin: 0.5,          // units – opts.reach stand spots must lie this much inside the reach (no edge flicker)
  // [PERF1] an obstacle change (NavGrid.version) re-plans at most this many walking units per tick (the rest keep their
  // old path meanwhile); a unit waiting this many ticks re-plans regardless. New orders / a moved goal are not limited.
  replansPerTick: 12,
  replanMaxDelayTicks: 15,
};

/**
 * Maps (src/game/Map.js, data/maps/*.json). A map file gives its size, start positions, the super node
 * and obstacles; the defaults below fill in what the file leaves out. Terrain = flat plateaus around the
 * starts and the super node, gentle hills elsewhere (two sine layers, amplitude × frequency in units).
 */
export const MAP = {
  path: './data/maps/',
  defaultMap: 'basic',
  defaultSize: 600,          // units – terrain before a map is loaded (menu background)
  segmentsPerUnit: 0.2,      // terrain mesh resolution (vertices per unit along an edge)
  terrain: {
    hillAmplitude: [4, 10],  // units – height of the two hill layers ([C8] layer 0 was 6: its short bumps were the steepest)
    hillFrequency: [[0.03, 0.025], [0.011, 0.017]], // per unit, [x, z] of each layer
    flatRadius: 70,          // units – fully flat around starts / super node
    flatFalloff: 140,        // units – hills fade in over this distance beyond flatRadius ([C8] was 90)
    color: 0x5f6148,         // [A8-style] dead ground
    colorHigh: 0x6e6c52,    // tint of the hill tops
    colorVariation: 0.5,     // 0 = single colour, 1 = full tint at the highest point
    symmetryGain: 1.5,       // symmetric maps average 4 rotated hill layers (lower peaks) – this restores the height
  },
  startMarker: { radius: 14, width: 1.2, opacity: 0.35, height: 0.25, color: 0xdfe6ee, segments: 48 },
  // jitter = share of radius the vertices move; sink = share of the height buried in the ground
  rock: { color: 0x726b60, roughness: 1, detail: 1, jitter: 0.25, sink: 0.15 },
  ridge: { color: 0x655f55, roughness: 1 },
  superNode: {
    // [ore-mine-visual] the super node is the same open-pit mine as ORE_DEPOSIT.mine (pit radius = coreRadius), bigger,
    // with blue glowing ore; these keys override ORE_DEPOSIT.mine (object values are merged one level deep)
    mine: {
      segments: 44, heightScale: 1.6,
      oreColor: 0x39d4ff, oreEmissive: 0x1a8fd0, oreEmissiveIntensity: 1.4,
      chunkCountScale: 2.5, chunkSizeScale: 1.5,
      rubble: { count: 14 },
      scars: { rf: [1.6, 2.9], scale: 1.5, heaps: 8, digs: 6 },
    },
    // worked gravel ground around the pit out to `radius` (replaces the old platform), draped on the terrain
    // inner edge = largest possible lip radius × innerFactor (capped at radius × maxInnerShare); gravel fades to the field
    // colour from fadeStart × width; lift between the mine collar (ORE_DEPOSIT.mine.collar.lift) and the scars
    apron: { rings: 6, segments: 48, innerFactor: 1.05, maxInnerShare: 0.9, fadeStart: 0.5, lift: 0.07, coreMix: 0.55, jitter: 0.12, brightness: 0.9, roughness: 1 },
    glowColor: 0x39d4ff, glowOpacity: 0.25, glowWidth: 2, glowSegments: 64,
  },
  // Sun shadows follow the camera target (the shadow box is small, the map is large)
  sunOffset: [60, 100, 40],
};

/**
 * Fog of war (src/game/FogOfWar.js) for the local player (PLAYER_TEAM). Modes (world.settings.fogOfWar):
 * 'unexplored' = black until explored, explored terrain shrouded; 'explored' = whole terrain visible but
 * enemies only within sight; 'off' = everything visible. Sight = unit stats.sightRange.
 */
export const FOG = {
  defaultMode: 'unexplored',
  modes: ['unexplored', 'explored', 'off'],
  cellSize: 10,              // units – visibility grid cell
  updateInterval: 0.2,       // s between visibility updates (not every frame)
  unexploredBrightness: 0,   // terrain multiplier: never seen
  exploredBrightness: 0.45,  // …seen before but not in sight now
  visibleBrightness: 1,
  crewlessMechsSee: false,  // a mech without crew still reveals its surroundings
  minSight: 20,              // units – every own unit sees at least this far (units with sightRange 0)
  // Soft edge (presentation only, src/render/FogSoften.js): grid -> blur -> smoothstep -> hi-res brightness texture
  textureScale: 3,           // texels per cell per axis of the fog texture
  edgeBlurPasses: 3,         // [1 2 1] blur passes at cell resolution (~2–3 cells wide edge)
  visibleEdge: [0.1, 0.6],   // smoothstep on the blurred 'visible' field; lo < 0.5 pushes the fade outward, so the sight edge stays bright
  exploredEdge: [0.3, 0.75], // same for 'explored' (shroud -> black); never lights the black interior (field 0 -> 0)
  minimapUpscale: 3,         // minimap fog layer pixels per cell (smoothed with a canvas blur)
  minimapBlurCells: 0.9,     // minimap blur radius in cells
};

/**
 * Minimap (src/ui/Minimap.js) – element #minimap in the bottom-right corner, created by the minimap.
 * Click / drag = move the camera there. A damaged own unit blinks for damageFlashTime.
 */
export const MINIMAP = {
  size: 245,                 // px (square) = inner slot of the HUD v2 minimap block at scale 1 (hud2 manifest minimapInnerBase 247×245); hud.css scales it with --hud-scale
  margin: 12,                // px from the window edges (hud.css places #minimap in its frame slot, this is only the pre-CSS default)
  updateInterval: 0.1,       // s between redraws
  background: 'transparent', // the frame block behind it is the plate
  border: 'none',            // HUD v2: the frame draws the border
  borderRadius: 0,           // px
  padding: 0,                // px around the map image (HUD v2: the map fills the slot exactly)
  terrainLow: '#4f5640',
  terrainHigh: '#7d7a5a',
  obstacleColor: '#2f2b26',
  superNodeColor: '#39d4ff',
  superNodeSize: 5,          // px radius of the super node mark
  startColor: 'rgba(223, 230, 238, 0.5)',
  startSize: 4,              // px radius of start markers
  unexploredColor: 'rgba(0, 0, 0, 1)',
  shroudColor: 'rgba(0, 0, 0, 0.5)',
  mechDot: 3.5,              // px half size of a mech square
  crewDot: 2,                // px half size of a crew square
  vehicleDot: 2.5,           // px half size of a vehicle square
  structureDot: 5,           // px half size of a building square
  viewColor: '#dfe6ee',
  viewWidth: 1.2,
  viewMaxDistance: 400,      // units – camera view outline is cut this far from the camera (horizon)
  damageFlashTime: 2,        // s a damaged unit blinks
  damageBlinkRate: 6,        // blinks per second
  damageColor: '#ffd166',
  damageRing: 6,             // px radius of the blink ring
  zIndex: 4,
  // [R2] sharp rendering: backing store = size × clamp(CSS size / size × devicePixelRatio, minPixelRatio, maxPixelRatio)
  minPixelRatio: 2,          // supersampling floor (also on 1× screens: the map is drawn at 2× and downsampled)
  maxPixelRatio: 3,          // cap of the backing store (memory / terrain pre-render cost)
  resizeDebounce: 0.25,      // s after the last window resize before the canvases are rebuilt
  structureScale: 0.6,       // building squares = R2.minimap.structureHalf × this (smaller squares; units stay circles)
};

/**
 * [B3] Radar look of the minimap (PPI scope): range rings, sweep line, markers of non-own units refreshed by the sweep
 * and fading until the next pass (phosphor afterglow). Terrain and fog stay live; own units stay live.
 */
export const RADAR = {
  redrawInterval: 1 / 30,    // s between redraws (smooth sweep)
  sweepPeriod: 6,            // s per full turn
  ringsInside: 4,            // rings from the centre to the frame edge; further rings run into the corners (clipped)
  // Colour = races[race].uiColor.primary of the local player (stats.json, like the HUD); this is only the fallback
  fallbackColor: '#7dffb0',
  ringAlpha: 0.28,
  ringWidth: 1,
  crossAlpha: 0.12,
  centerAlpha: 0.9,
  centerRadius: 2.2,         // px
  frameGlowAlpha: 0.14,      // inner glow of the frame (minimap.css via --radar-color)
  sweepLineAlpha: 0.9,
  sweepLineWidth: 1.4,
  trailDegrees: 55,          // length of the fading wedge behind the line
  trailAlpha: 0.32,          // opacity of the wedge right behind the line
  trailSteps: 40,
  afterglowTime: 5.5,        // s for a blip to fade from full to afterglowMin (about one sweepPeriod)
  afterglowMin: 0.25,        // opacity just before the next pass
  hitPulseTime: 0.35,        // s of the brightening when the sweep hits a blip
  hitPulseScale: 0.6,        // extra marker size at the hit
};

// ===== Phase 0 sections: each parallel agent adds its constants ONLY inside its own section (Edit tool) =====
// --- [W9] map edge fade (src/game/MapEdgeFade.js) ---
/** The terrain fades per pixel (shader, smoothstep) into a colour along the map border; visual only */
export const MAP_EDGE_FADE = {
  width: 100,               // units from the border over which the fade runs (tune 90–120)
  color: 0x000000,          // fully this colour at the border (applied after the fog); keep equal to outsideColor
  outsideColor: 0x000000,   // scene.background = what is seen beyond the map border (SceneSetup.applyPlanetLook)
};

// --- [DET] simulation / determinism ---
/**
 * Fixed-step simulation (main.js loop, World.update). The simulation always advances in ticks of 1 / tickRate s,
 * whatever the frame rate, and draws its random numbers from one seeded generator (world.rng, src/core/Rng.js),
 * so two clients running the same commands stay identical (lockstep multiplayer, replays, desync hashes).
 */
export const SIM = {
  tickRate: 30,             // simulation ticks per second (SIM_DT = 1 / tickRate); 60 = smoother animation, 2× CPU
  maxStepsPerFrame: 5,      // catch-up ticks per rendered frame at most; a slower machine slows the game down
  maxFrameTime: 0.25,       // s – longer frame gaps (tab in background) are cut to this before catching up
  defaultSeed: 0x5eed5eed,  // world.rng seed before a match picks one (tests, console experiments)
  spawnDelayTicks: 6,     // produced units appear this many ticks after the request (async model load window)
  lockstepLoadRetries: 3,   // [A1-3] lockstep match: a failed spawn / part load is retried this often, then the match is held
  lockstepLoadRetryMs: 2000, // [A1-3] real-time pause before each retry (only delays the waiting tick, never changes the result)
  interpolate: true,        // render moving objects between the last two ticks (smooth motion above tickRate fps)
  interpolationSnapDistance: 20, // units – a jump longer than this in one tick (teleport, crew exits) is not blended
  hashPositionScale: 100,   // world.stateHash rounds positions to 1/100 unit…
  hashAngleScale: 1000,     // …angles to 1/1000 rad…
  hashValueScale: 10,       // …and HP / resources to 1/10
};
// --- [DET] end ---
// --- [CMD] unit commands ---
/** Spacing of a group sent to one point (unitCommands.js 'move'; mechs use MECH.groupSpacing) */
export const CMD_GROUPING = {
  crewSpacing: 14,      // units between crews
  vehicleSpacing: 18,   // units between vehicles
};

/**
 * Formations (unitCommands.js 'setFormation' + shaped 'move' / attackMove / patrol / guard-point; Movement.js speed cap).
 * The mode is stored on the unit (unit.formation); a command uses the mode of the majority of its units (a tie goes
 * to the mode earlier in `modes`). 'free' = the old square grid with no speed limit; the others also make the group
 * walk at the speed of its slowest member.
 */
export const FORMATION = {
  modes: ['free', 'box', 'column', 'wedge'],   // button cycles through these; i18n formation.<mode>
  defaultMode: 'free',
  minHeadingDistance: 10,   // units – closer than this from the group centre to the goal the heading is defaultHeading
  defaultHeading: { x: 0, z: -1 },   // "away from the camera"
  kindGap: 14,              // units between the blocks of mechs / vehicles / crews (one behind the other)
  wedgeLateral: 0.75,       // wedge: sideways step per rank × spacing
  wedgeBack: 0.75,          // wedge: backward step per rank × spacing
  // [A7b] P2 marching formation (src/game/Formation.js): one leader path, members hold offsets, column in narrows
  minGroupSize: 2,          // own units a selection needs for the formation button / key / facing (1 unit = no formation at all)
  marchOrders: ['move', 'attackMove'], // point orders that march as a group (patrol / guard-point keep the P1 shape only)
  dragFacing: true,         // right-drag on the ground with a shaped group selected sets the front direction (instead of panning)
  dragFacingMinDistance: 6, // units on the ground the drag must cover before it counts as a direction
  regroupDistance: 60,      // units – a member farther than this from its spot plans its own path there
  regroupExitShare: 0.5,    // …and walks in formation again once closer than regroupDistance × this (with a clear line)
  slotTolerance: 6,         // units – a member this close to its spot counts as in place (gathering)
  catchupGain: 0.8,         // 1/s – extra speed per unit of distance behind the spot (members catch up, wait when ahead)
  lagTolerance: 15,         // units – members lagging less than this do not slow the leader
  lagStop: 60,              // units – at this lag the leader walks at minLeaderFactor × group speed
  minLeaderFactor: 0.2,     // the leader never stops completely for a lagging member (a stuck one must not hold the group)
  turnRate: 0.8,            // rad/s – how fast the formation turns to a new path direction
  finalAlignDistance: 40,   // units of leader path left from which the formation turns to its final front
  finishDistance: 20,       // units – the leader ending its order this close to its spot ends the march (members walk to their spots)
  minRemaining: 40,         // units – path length a marching member reports at least (no early arrival; > every arrive distance)
  gatherTimeout: 5,         // s – at the start the leader waits at most this long for the members to take their spots
  reformDelay: 1,           // s without a fighting member before the group forms again after a fight
  reformTimeout: 5,         // s – after a fight the leader waits at most this long for the members
  checkTicks: 6,            // simulation ticks between obstacle checks of a group (corridor width, spots, regroup)
  lookahead: 60,            // units ahead of the leader up to which the corridor width is checked too (fold before the gap)
  lookaheadSamples: 3,      // points checked on the way to lookahead (evenly spaced)
  narrowLagSlowdown: false, // in a column the leader does not slow down for lagging members (they queue behind it anyway)
  trailStep: 4,             // units between recorded leader positions (the column follows them)
  trailPoints: 160,         // recorded leader positions kept (trailStep × this = longest column)
  unfoldMargin: 10,         // units the leader walks in the open beyond the column length before the shape unfolds again
  columnSpacingFactor: 1,   // column gap = the member's formation spacing × this
  leaderRadiusShare: 0.75,  // leader candidates: path radius at least this share of the widest member's (then the front rank leads)
  // [UPR2] soft spots – a spot is a wish, not an order (Formation.js, docs/notes/upr2-formation-soft.md)
  snapSearchMargin: 40,     // units – blocked end spots look for a free reachable spot up to the farthest spot + this from the point
  snapGapShare: 0.6,        // a moved end spot keeps spacing × this from the other spots when it can (else simply the nearest)
  foldOnBlockedSlot: false, // live spot in / behind an obstacle: false = pulled towards the leader, true = whole group folds (A7b)
  snapMargin: 2,            // units – a pulled live spot stays this far before the obstacle on the line from the leader
  stuckProgress: 1,         // units – a lagging member getting this much closer to its spot makes progress…
  stuckMove: 8,             // units – …and so does one moving this far (sliding along a wall, catching up)
  looseAfter: 2,            // s without progress -> the member walks loose (own path, does not slow the leader, nobody waits)
  looseRetry: 4,            // s – a loose member tries its spot again this often (when the line to it is clear)
  looseCohesion: 20,        // units – a loose member stuck within its offset from the leader + this stands instead of pushing
};

/** Building placement and deleting (Construction.js, Walls.js, buildCommands.js, CommandInput.js) */
export const CMD_BUILD = {
  yawResolution: 1000,            // building rotation is sent / simulated in steps of 1 / this rad (deterministic, smooth)
  keyRotateStep: Math.PI / 24,    // rad per key press (holding the key repeats) – KEYBINDINGS.rotateBuilding, Shift = reverse
  dragRotatePerPixel: Math.PI / 120, // rad per px of sideways drag while placing (after PLACEMENT.dragRotateThreshold)
  maxDeleteBatch: 64,             // buildings one deleteStructure command may remove
};

/** Walls reach the map edge: posts may stand flush with it, the last segment is cut to what fits */
export const CMD_WALL = {
  edgeMargin: 0,                  // units – walls stay this far inside the map edge (buildings: PLACEMENT.mapMargin)
  edgeEpsilon: 0.001,             // units – safety gap so a post at the edge is not rejected by rounding
  minTrimmedLength: 6,            // units – a cut segment shorter than this is left out
  trimTolerance: 0.01,            // units – a segment is "cut" when it is shorter than WALL.postSpacing by more than this
};
// --- [CMD] end ---
// --- [PROD] production commands ---
// --- [PROD] end ---
// --- [ARMS] universal arms (src/game/PartStock.js): one stock item per arm type, mounted on either side ---
export const ARMS = {
  slot: 'arm',                // part slot of the factory / stock (one item "arm of type X")
  canonicalSlot: 'leftArm',   // slot used for an arm's stats / icon when no mech slot is given (stats do not depend on the side)
  slots: ['leftArm', 'rightArm'], // [OL1-W2] mech slots of an arm; the part key has no side (src/data/PartKeys.js)
  // [OL1-W3] THE table of arm sides (user's decision 2026-12-15: sides always as the ROBOT sees them). A mech faces +Z, so
  // the robot's left hand is at +X. slot → robot side (UI, i18n 'part.<slot>') → MechRig side suffix (_L / _R, clips) →
  // data/mechSim.json arm side (L / R) → V2 catalog side of the model file (data/mechV2.json plusX / minusX) → sign of x.
  sides: {
    leftArm: { robot: 'left', rig: 'L', data: 'L', model: 'plusX', sign: 1 },
    rightArm: { robot: 'right', rig: 'R', data: 'R', model: 'minusX', sign: -1 },
  },
};
// --- [ARMS] end ---
// --- [BUILD] construction commands ---
// --- [BUILD] end ---
// --- [NET] multiplayer (docs/MULTIPLAYER.md) ---
/**
 * Lockstep multiplayer (src/net/). Only player commands travel; every client runs the same simulation.
 * One turn = turnTicks simulation ticks; commands given during turn T run at the start of turn T + inputDelayTurns.
 * The room capability drops messages, does not keep order and allows ~40 messages/s (emit + presence) of ≤ 4 KiB.
 */
// [W6] Loading screen (src/ui/LoadingScreen.js, css --loading-fade must equal fadeMs)
export const LOADING = {
  backgroundImage: '',   // path of the loading picture, e.g. 'data/image/loading.jpg' ('' = none, plain dark background)
  fadeMs: 250,           // fade-out time
  paintTimeoutMs: 100,   // show(): paint is awaited at most this long (hidden tabs run no animation frames)
  // [LOADING-CSS] stylesheet images (frames, HUD art) are fetched under the loading screen (src/ui/CssImagePreload.js)
  cssImages: {
    menuSheets: ['menu.css', 'frame2.css', 'cursors.css', 'saveload.css', 'confirmDialog.css'], // before the main menu shows; the match waits for all sheets
    timeoutMs: 20000,    // longest wait; on a slower connection the rest keeps loading in the background
  },
  // [LOADING] campaign look (src/ui/LoadingContent.js, data/loading/README.md)
  campaign: {
    configUrl: 'data/loading/loading.json',      // race → spinner kind
    manifestUrl: 'data/loading/manifest.json',   // GENERATED by tools/gen-loading-manifest.ps1 (serve.ps1 / builds run it)
    charactersDir: 'data/loading/characters/',   // <id>/texts.json + pictures
    charactersUrl: 'data/campaign/characters.json', // nameKey / roleKey of the character ids
    lastLineKey: 'steelMen.loading.lastLine',    // localStorage: the line shown last is not repeated next time
  },
  // [LOADING-MP] multiplayer / co-op: every human presses Continue, the match starts when all did (docs/notes/loading-mp-continue.md)
  multiplayer: {
    autoContinueMs: 60000,     // a loaded player who does not press Continue is continued automatically after this long (nobody waits for ever)
    countdownMs: 10000,        // the Continue button shows the seconds left of autoContinueMs during its last this many ms
    countdownStepMs: 250,      // how often the countdown text is refreshed
    continueTimeoutMs: 75000,  // Lockstep.waitForAllContinue: longest wait for the others' Continue before the match goes on (> autoContinueMs)
    introTimeoutFactor: 1.5,   // [M05] the barrier also waits mission intro seconds × this (a slow / hidden tab plays it longer)
  },
};

export const NET = {
  minPumpMs: 16,             // [MP-POLISH] lower bound of the Lockstep pump() timer interval (ms)
  turnTicks: 3,              // ticks per turn (3 ticks at SIM.tickRate 30 = 100 ms); one turn message per turn
  inputDelayTurns: 2,        // a command runs this many turns after the turn it was given in (hides latency)
  hashEveryTurns: 10,        // world.stateHash() is compared every this many turns (desync detection)
  hashCarry: 3,              // each turn message repeats our last N hashes (a lost hash message is not fatal)
  hashKeepTurns: 120,        // turns of hashes kept for comparison and desyncReport()
  historyTurns: 600,         // executed turns kept for desyncReport() (60 s at the defaults)
  maxMessageBytes: 4096,     // room limit for one message (UTF-8 bytes of its JSON)
  messageHeadroomBytes: 640, // room left in a message for the header (acks, ping, hashes) when packing turns ([A4-SIM] 8 players: header up to ~470 B)
  maxCommandBytes: 2048,     // (~300 unit ids in one command; must fit one message part: maxMessageBytes - headroom) a bigger local command is split by its `units` list (maxCommandChunks), else refused (never sent, never executed)
  maxCommandChunks: 16,      // [A1-3] a too-big command is sent as at most this many chunks ({…, units: part, chunk: [i, n]}); CommandBus joins them back
  maxChunksPerSend: 4,       // a backlog of unacknowledged turns goes out in at most this many messages at once
  resendMs: 200,             // nothing sent for this long (stalled / waiting): resend the unacknowledged turns + acks
  maxTurnsAhead: 64,         // a received turn this far beyond the executed one is ignored (garbage / old match)
  pingSmoothing: 0.2,        // exponential smoothing of the measured round trip (0..1, higher = faster reaction)
  readyResendMs: 250,        // [W6] loading barrier: how often an unfinished client repeats its `ready` message (ms)
  readyTimeoutMs: 120000,    // [W6] loading barrier: longest wait for the other humans before the match goes on (ms)
  hiddenPumpMs: 100,        // hidden tab (no animation frames): main.js runs due ticks on this timer (browsers may slow it to 1 s)
  hiddenMaxFrameTime: 1.5,   // s – real-time gap one hidden-tab pump may catch up…
  hiddenMaxSteps: 45,        // …in at most this many ticks
  waitOverlayMs: 400,       // status.stalledMs above this = main.js shows "waiting for players"
  // Testing robustness (BroadcastTransport only; URL ?netDrop=0.2&netLatency=150&netJitter=50 overrides)
  debugDropRate: 0,          // 0..1 – share of topic messages silently lost
  debugLatencyMs: 0,         // added one-way delay of every topic message
  debugJitterMs: 0,          // + random 0..jitter ms per message (reorders messages)
  // Lobby / game code
  codeLength: 5,             // characters of a game code (= room name)
  codeAlphabet: 'ABCDEFGHJKMNPQRSTUVWXYZ23456789', // no 0/O, 1/I/L – easy to read aloud
  roomPrefix: 'sm-',         // room name = prefix + lower-case code (room grammar ^[a-z0-9][a-z0-9_.-]{0,47}$)
  roomUseTimeoutMs: 5000,    // claude.use('room') not answering by then = no room (outside an artifact: fallback to BroadcastChannel / P2P; inside one: multiplayer unavailable, no fallback)
  probe: {                   // netProbe.js: network self-test of the lobby (relays use NET.p2p.relayCheckTimeoutMs)
    iceMs: 4000,             // collecting ICE candidates (host / srflx) this long at most
    dbMs: 4000,              // claude.use('db') + one read at most
  },
  diagIdChars: 4,           // lobby network diagnostics line: this many leading characters of our peer id are shown
  selfIdTimeoutMs: 4000,     // waiting for our own peer label in the room's peer list
  joinTimeoutMs: 6000,       // lobby.join: no host found in the room by then = error
  createProbeMs: 800,        // lobby.create: listen this long whether the random code is already in use
  lobbyResendMs: 2000,       // the host re-sends the lobby state this often (lost messages, late joiners)
  startDelayMs: 1500,        // startAtMs = host clock + this (clients use it for a short countdown)
  startRepeat: 3,            // the 'start' message is sent this many times…
  startRepeatMs: 300,        // …this far apart (lost messages)
  // BroadcastTransport (two tabs of one browser, local testing)
  broadcastPrefix: 'steel-men-net-',
  broadcastHeartbeatMs: 1000, // presence re-sent this often
  broadcastPeerTimeoutMs: 4000, // a tab silent for this long has left
  // Embedding in a foreign page (src/input/EmbedGuard.js, itch.io iframe): keys that would scroll the host page
  embedScrollKeys: ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'PageUp', 'PageDown', 'Home', 'End'],
  // P2PTransport (static web: WebRTC, signalling over public Nostr relays; vendor/trystero, docs/notes/p2p-transport.md)
  p2p: {
    appId: 'steel-men-rts-v2',  // Trystero namespace; change it when the wire format breaks (old clients never meet). v2 [A4-SIM]: 8 lobby seats
    strategy: 'nostr',           // signalling strategy vendored in vendor/trystero/ (only 'nostr' is shipped)
    // wss:// signalling relays. Trystero's own default list is a random set of obscure relays (many dead), so we pin
    // well-known public ones; empty = Trystero's default list. Verify with relayCheck.js (docs/notes/g-web-iframe.md).
    relayUrls: [
      'wss://relay.damus.io',
      'wss://nos.lol',
      'wss://relay.primal.net',
      'wss://offchain.pub',
      'wss://nostr.mom',
      'wss://relay.snort.social',
    ],
    relayRedundancy: 5,          // relays used at once from the default list
    warnOnRelayFailure: false,   // Trystero console warnings about single relays (noisy; one dead relay is normal)
    relayTimeoutMs: 10000,       // join(): no relay socket open by then = P2PError net.p2p.error.relays
    outboxMax: 16,               // sends made before the first peer connected are held (max count, flushed to the first peer)
    outboxTtlMs: 15000,          // ...and dropped when older than this
    relayPollMs: 100,            // how often join() checks the relay sockets
    handshakeTimeoutMs: 10000,   // Trystero peer handshake after the data channel opened
    lobbyJoinTimeoutMs: 25000,   // transport.joinTimeoutMs hint: finding the host over relays + WebRTC takes 2–15 s
    // [LOBBY_LIST] P2PSignalWatch: a peer that talks to us but sends no offer / answer this long = other password
    passwordSuspectMs: 6000,
    signalWatchMaxFrameChars: 65536, // relay frames longer than this are not inspected
    signalWatchMaxPeers: 32,         // peers tracked by one watch
    stunUrls: [                  // public STUN (address discovery only, no traffic goes through them)
      'stun:stun.l.google.com:19302',
      'stun:stun1.l.google.com:19302',
      'stun:stun.cloudflare.com:3478',
    ],
    // [TURN] relays used only when a direct connection fails (both players behind symmetric NAT / firewall).
    // Metered Open Relay free plan (hard monthly quota, no card): these credentials are public by design, abuse can
    // only use up the quota. Setup and replacement: docs/notes/turn-server.md. Entries {urls, username, credential}.
    turnServers: [
      {
        urls: [
          'turn:global.relay.metered.ca:80',
          'turn:global.relay.metered.ca:80?transport=tcp',
          'turn:global.relay.metered.ca:443',
          'turns:global.relay.metered.ca:443?transport=tcp', // TLS on 443 passes most corporate firewalls
        ],
        username: '9239a679890eb4a015e26c3d',
        credential: 've1Mjrr159BEACKg',
      },
    ],
    topics: ['lobby', 'turn', 'hash', 'start', 'ready', 'chat', 'save', 'cont'], // [A2-net] save transfer + continue sync; receivers registered as soon as a room is joined
    relayCheckTimeoutMs: 5000,   // relayCheck.js: a relay not answering a subscription (EOSE) by then counts as dead
    relayCheckKind: 20078,       // relayCheck.js: ephemeral event kind in the test subscription (any valid kind works)
  },
  // [LOBBY_LIST] list of open games over the same Nostr relays (src/net/LobbyDirectory.js, docs/notes/lobby-list.md)
  directory: {
    topicSuffix: 'lobby-dir-v2', // [A4-SIM] v2: up to 8 seats. Nostr `x` tag = p2p.appId + ':' + this (ephemeral kind derived from it by Trystero)
    relayCount: 6,               // first N relays of p2p.relayUrls (host and viewer use the same list)
    announceMs: 8000,            // host of a public game re-announces this often
    entryTtlMs: 25000,           // viewer drops an entry not refreshed for this long
    sweepMs: 2000,               // viewer checks expiry (and refreshes its status line) this often
    replyJitterMs: 800,          // host answers a viewer's query after a random 0..this ms (many hosts do not answer at once)
    replyMinIntervalMs: 2000,    // ...and sends at most once per this interval (queries flood = no flood of answers)
    offlineAfterMs: 8000,        // viewer: no relay open by then = "cannot reach the game list"
    reconnectMinMs: 2000,        // relay socket reconnect backoff: first wait…
    reconnectMaxMs: 30000,       // …doubling up to this
    reconnectJitter: 0.5,        // + random 0..this share of the wait
    maxEntries: 100,             // viewer keeps at most this many games (one per sender key; full = oldest refresh dropped)
    tombstoneMs: 30000,          // viewer: after 'closed', a delayed older 'game' of that sender + code is ignored this long
    maxContentChars: 1024,       // event content longer than this is ignored
    maxFrameChars: 4096,         // relay frame longer than this is ignored before parsing
    maxClockSkewS: 120,          // event created_at further than this from our clock is ignored (replays)
    seenMax: 512,                // event ids remembered for dedup across relays
    mapIdMaxLength: 64,
    buildMaxLength: 16,          // GAME_VERSION string; another value = greyed out entry
    subIdLength: 16,             // characters of our Nostr subscription id
    keyChars: 16,                // entry.key = this many leading characters of the sender's pubkey (UI list key)
  },
};
// --- [NET] end ---
// --- [CHAT] [N11] text chat in multiplayer (src/net/Chat.js, src/ui/ChatBox.js, docs/notes/n11-chat.md) ---
export const CHAT = {
  topic: 'chat',            // transport topic, outside the lockstep (never touches the simulation)
  teamPrefix: '/t ',        // typed prefix = team message (Shift+Enter does the same); '/a ' = everyone
  allPrefix: '/a ',
  maxLength: 200,           // characters of one message (longer is cut)
  minIntervalMs: 700,       // sender: at least this between two messages (faster is refused)
  burstCount: 5,            // receiver: more than this many messages from one peer ...
  burstWindowMs: 5000,      // ... within this window are dropped
  maxNameLength: 24,        // sender name shown (lobby nickname, cut)
  visibleLines: 8,          // lines shown over the map
  lineTtlMs: 12000,         // a line fades after this
  fadeMs: 1500,             // fade-out duration at the end of the ttl
  historyMax: 50,           // lines kept (reopening the field shows the recent ones again)
  scopeTeamColor: '#7fd0ff',// colour of team-only lines
};
// --- [CHAT] end ---
// --- [NET_LEAVE] a player leaving a running multiplayer match (src/net/Lockstep.js, docs/notes/mp-leave.md) ---
export const NET_LEAVE = {
  commandType: 'playerLeft', // CommandBus command injected by the lockstep in the drop turn (game/commands/matchCommands.js)
  graceMs: 1500,             // the coordinator waits this long after a player vanished before dropping it (acks settle)
  minPlayersToContinue: 2,   // [MP-LEAVE2] sides needed to go on without the leaver: still playing connected humans + AI teams (while the host stays); observers not counted
  maxNameLength: 32,         // lobby nickname carried in Lockstep players (same limit as the lobby)
  maxRelayTurns: 64,         // at most this many of a leaver's turns relayed to the others in one message
  noticeMs: 5000,            // main.js shows "Player X disconnected" this long (status.lastLeft)
  desyncConfirmMs: 5000,     // a hash mismatch is reported after this long, unless the odd player left meanwhile
                             // (≥ BroadcastTransport peer timeout NET.broadcastPeerTimeoutMs)
};
// --- [NET_LEAVE] end ---
// --- [NET_LEAVE_WIN] a player leaves a running MP match (src/net/Lockstep.js, docs/notes/b6-mp-qa.md) ---
export const NET_LEAVE_WIN = {
  minPlayingHumans: 1, // still playing connected humans (observers not counted) needed to drop a vanished player
                       // (a host takes its AI teams along); a single side left then wins at once instead of waiting.
                       // Fewer (e.g. an observer host + its AI) = the match waits (paused)
};
// --- [NET_LEAVE_WIN] end ---
// --- [LOBBY] lobby screen ---
export const LOBBY = {
  codeMaxLength: 16,     // max characters of the join-code input
  copyFeedbackMs: 1500,  // how long the copy button shows "Copied"
  // [LOBBY_LIST] game name, visibility, password (docs/notes/lobby-list.md)
  nameMaxLength: 40,           // characters of a game name (lobby state, directory entry)
  passwordMaxLength: 64,       // characters of a game password (Trystero `password`; never stored, never published)
  visibilities: ['public', 'code'], // 'public' = in the game list (P2P only), 'code' = join by code only
  defaultVisibility: 'public',
  passwordGraceMs: 3000,       // join: after a "wrong password" signal, wait this long for the host state before failing
  kickedMax: 32,               // host: at most this many kicked player ids kept in the lobby state (oldest dropped)
};
// --- [LOBBY] end ---
// --- [AIMENU] computer player choice in New game and the lobby ---
export const AIMENU = {
  difficulties: ['easy', 'normal', 'hard'], // i18n keys: ai.difficulty.<id> (+ .hint)
  defaultDifficulty: 'normal',
};
// --- [AIMENU] end ---
// --- [AID1] AI doctrines (docs/roadmap/ai-doctrines.md; data/ai/doctrines.json, src/ai/Doctrine.js) ---
// Seat / settings field: `doctrine` (lobby seat, New game row) and settings.aiDoctrine[team] = the CHOICE (id | random, also in
// saves); main.js resolves it (resolveDoctrine: match seed + team) into game.aiDoctrineOf[team] for createAi and the stats bar.
// i18n: ai.doctrine.<id>.<raceKey> = story name, ai.doctrine.<id>.hint = style bubble, ai.doctrine.random(.hint).
export const AID1 = {
  doctrines: ['balanced', 'defender', 'vehicles'], // UI order; each id has an entry in data/ai/doctrines.json
  random: 'random',        // choice that is resolved from the match seed at the start (secret in the lobby)
  defaultChoice: 'random', // a new AI seat
  fallback: 'balanced',    // unknown / missing (old saves, older clients, campaign, debug harnesses) = today's AI
  // steelMen.tour.markdown(): wins per doctrine by match length – bucket upper bounds in sim s (≤ 15 min, 15–30, 30+)
  lengthBuckets: [900, 1800],
  // AID1 task 2 – doctrine behaviour (docs/notes/aid1-behaviour.md; balance values live in data/ai/doctrines.json).
  // Manager intervals (s, × difficulty.thinkScale): Garrison (base patrol + harvester guard), Prowl (deposit patrols),
  // Metrics (character metrics in ai.metrics – read-only, runs for every non-campaign AI incl. Balanced)
  intervals: { garrison: 2, prowl: 2, metrics: 5 },
  edgeDistance: 110,       // u – a known enemy building this far from its base centre (known HQ, else nearest map start) is an edge building
  metricsMinArmy: 4,       // army units before the vehicle share is sampled (an empty army says nothing)
  garrisonHomeRadius: 1.5, // × AI.baseRadius – a garrison unit on patrol this close to the HQ counts as "patrolling at home"
  guardTowerRadius: 45,    // u – an own tower this close to a remote mined deposit guards it (no further guard tower there)
  guardTowerOffset: 18,    // u – a guard tower is wanted this far from the deposit towards the HQ
  prowlArrival: 40,        // u – a deposit patrol reached its deposit
  prowlEnemyRadius: 90,    // u – enemies / known armed buildings this close to a deposit (seen or remembered)
  fleeHomeDistance: 35,    // u – a fleeing truck (harvesterGuard.flee) drives to this far from the HQ, on its own side
  truckHitHp: 0.5,         // HP a truck must lose between two Garrison scans to count as attacked (regeneration / rounding)
  rebuildScanSeconds: 5,   // s – defence plan rebuild (defense.json plan.rebuild): how often the built pieces are checked
  rebuildSegmentRadius: 2, // u – an own wall segment this close to a remembered segment's centre still stands
  rebuildMaxFails: 3,      // rebuild rounds in a row that build nothing, then no more tries until what is missing changes
  rebuildSearchFactor: 3,  // × AI.placement.defenseSearchRadius – a rebuilt tower takes the nearest free spot this far around the old one
  // fallbacks of doctrine keys the data normally sets (doctrines.json)
  defaults: { legSeconds: 60, points: 4, mechShareSlack: 1 },
};
// --- [AID1] end ---
// --- [AI] classic computer player (src/ai/, data/ai/*.json, docs/AI.md) ---
/**
 * Technical constants of the AI. Everything that differs between difficulties or factions is data
 * (data/ai/difficulty.json, buildOrders.json, armies.json, defense.json). Times are simulation seconds,
 * distances world units.
 */
export const AI = {
  dataPath: './data/ai/',
  // [K3a] campaign modes (src/ai/campaign/*, docs/notes/k3a-ai.md); balance lives in data/ai/campaign.json
  campaign: {
    revisitSeconds: 120,          // a reached attack point (m:/start) is not chosen again for this long
    engageRadius: 80,             // world units – a wave this close to its target unit gets a direct attack order
    slotMatch: 10,                // world units – a standing building this close to a fortress slot fills it
    rebuildRetry: 20,             // s – a refused fortress rebuild is tried again after this
  },
  perceptionInterval: 0.5,        // s – how often the team's knowledge (own units, seen enemies, memory) is refreshed
  intervals: { strategy: 1, economy: 2, construction: 1, production: 1, military: 1, scout: 3, research: 3, maintenance: 2 }, // × difficulty.thinkScale
  maxUpdateStep: 1,               // s – a longer gap between update() calls is cut to this (tab in background)
  apmBurst: 6,                    // commands the rate limiter may send at once after a quiet period
  memorySeconds: 150,             // a mobile enemy unseen for this long is forgotten (structures stay until seen gone)
  baseRadius: 150,                // enemies this close to an own structure are a threat to the base
  threatForgetSeconds: 8,         // no enemy near the base for this long = threat over
  rallyDistance: 75,              // army gathers this far in front of the HQ (towards the map centre)
  gatherRadius: 45,               // units within this distance of the rally point count as gathered
  gatherTimeout: 45,              // s – a wave starts anyway after waiting this long for stragglers
  waveReorderInterval: 8,         // s – an attacking wave gets its attack-move again this often (new target / idle units)
  arrivalRadius: 50,              // wave reached its target point (nothing known there any more → next target)
  boardReserveSeconds: 25,        // a mech promised to a crew is not given to another crew for this long
  buildResultTimeout: 12,         // s – a placement command without a result by then is forgotten
  failedSpotSeconds: 60,          // a spot the simulation refused is avoided for this long
  orphanSeconds: 15,              // an unfinished own building nobody worked on for this long gets a builder
  // Building spots: rings around the HQ; `gap` = free space kept around every building (paths); the cone in front of
  // the HQ (cos > frontConeDot, farther than frontClearFrom) stays free for the army and the defences
  // E1: base buildings keep a crew passage (Construction #passageGap: nav cell + 2 × (crew radius + clearance));
  // passRadius = crew radius used before any own crew exists; [pathfinding-v2] radius at least the widest builder
  // vehicle's (stats.json, construct ability – HoverTruck), width = Pathfinding.passageWidth
  // [A1-5] denseSpacing = units between spots along a ring once a building found no spot (more than `angles` per ring)
  placement: { minRadius: 30, step: 8, maxRadius: 220, angles: 24, gap: 7, frontConeDot: 0.5, frontClearFrom: 40, defenseSearchRadius: 40, passRadius: 5, denseSpacing: 10 },
  // No spot found for a building: the next search reaches radiusGrowth farther (up to maxRadiusLimit, the front cone
  // is allowed from the 2nd failure), retries wait retryBase × 2^(failures-1) s (≤ retryMax); after giveUpAfter
  // failures the building id is not wanted any more for giveUpSeconds (reactive builds only; the log notes it once)
  noSpot: { radiusGrowth: 60, maxRadiusLimit: 400, retryBase: 10, retryMax: 120, giveUpAfter: 4, giveUpSeconds: 300 },
  // Research (src/ai/managers/Research.js, data/ai/research.json)
  research: { salvageRadius: 260, salvageEnemyRadius: 90, salvageOrderSeconds: 40 },
  // Repairs (src/ai/managers/Maintenance.js): a mech has this long to get into its bay; arm wrecks this close are
  // collected by armless mechs; trucks repair units / buildings within fieldRadius of the base or rally point
  maintenance: { bayTimeout: 60, collectRadius: 70, fieldRadius: 200, truckReserveSeconds: 6, builderFreeSeconds: 8 },
  // Squads (Military): harass squad settles on a target this long; artillery stops this share of its range behind
  // the wave and shoots what is within range × artilleryReach
  harassRetarget: 15,
  harassArrival: 40,
  artilleryStandoff: 0.8,
  artilleryReach: 1.05,
  // Enemy composition (Perception): a seen unit's weapon classes / armour are kept this long for the counters
  compositionSeconds: 300,
  wallShiftStep: 12,              // a defence wall line that does not fit is moved outwards by this much…
  wallTries: 4,                   // …this many times before the item is skipped
  turretWaitSeconds: 150,         // turrets wait this long for their wall posts to be finished
  partStatsCacheSeconds: 30,      // part stats are re-read this often (research changes them)
  // [A1-5] robots while energy is tight: a part with an energy cost that could not be ordered (resources / budget)
  // makes new plans ore-only for energyTightSeconds; a plan needing energy, waiting longer than planStaleSeconds
  // with energy tight, is dropped (Earth / Venus: every ranged arm costs energy – the first plan blocked all parts)
  mechEnergy: { energyTightSeconds: 30, planStaleSeconds: 45 },
  starvedSeconds: 20,             // a resource we lacked within this time counts as "short"
  scoutWaypointRadius: 40,        // a scout waypoint is done when explored or this close
  superNodeSafeRadius: 120,       // harvesting at the super node needs no known enemy army within this radius
  strengthHpCap: 4000,            // hp used in the strength formula is capped (buildings would dominate it)
  // v3 (docs/notes/ai-v3.md). Bays: the bay rally point is sent again when bb.rally moved rallyMove or more (a sent one
  // counts for resendSeconds); a crew sent into a bay counts as on its way for joinSeconds before its order shows
  bays: { rallyMove: 20, resendSeconds: 6, joinSeconds: 6 },
  // Help an attacked ally (difficulty.squads.helpAllies): its base within radius of ours, home strength at least
  // minShare × the attackers; keepHome = share of the home units (nearest our HQ) that stays; the help point moves
  // only by repoint or more (each move = new orders)
  allyHelp: { radius: 650, minShare: 0.3, keepHome: 0.3, repoint: 40 },
  // Allied AIs gang up: an enemy team an ally attacks (allyBoard entry not older than seconds) counts as nearer by factor
  // [A4-SIM] several allies (4v4, 2×4): factor once per allied AI attacking that team, at most maxStack times
  allyFocus: { seconds: 60, factor: 0.6, maxStack: 2 },
  // Super node squad (difficulty.squads.superNode): stands offset × node radius from the node centre towards our base;
  // leaves when the known enemy army near the node is stronger than maxDangerRatio × the squad
  superNodeHold: { offset: 1.0, maxDangerRatio: 1.5 },
  // v4 (docs/notes/ai-v4.md): a placement the game refused is logged once per building + reason within this time
  econ: { refusalNoteSeconds: 30 },
  // D2: a team without a main building (start set 1, or a lost HQ): the HQ's missing energy has to come from power plants
  // whose income is cut to noHqIncomeFactor – wanted so the gap closes within energySeconds, at most maxPlants in all
  hqRecovery: { energySeconds: 120, maxPlants: 6 },
  // v5: recon before an attack – the scout is done this close to the enemy building / start it looks at;
  // research "waits" log lines: the same kind of reason at most once per noteSeconds
  recon: { arriveRadius: 70 },
  researchNoteSeconds: 60,
  fastForward: { chunkTicks: 150, reportEverySeconds: 60 }, // AI vs AI console mode (src/ai/aiVsAi.js)
  // R3 (docs/notes/r3-air-ai.md): enemy aircraft are forgotten (no anti-air wishes) after forgetSeconds unseen;
  // aircraft of a going wave escort the ground units: they attack-move escortLead units ahead of the ground centre
  // towards the target and go for the target itself once the ground units are within escortRelease of it
  // E1 (docs/notes/e1-ai-air.md): an aircraft blocked by a full population cancels one queued crew / combat vehicle
  // at most every releaseCooldown s (after difficulty.air.releaseAfter s of waiting)
  air: { forgetSeconds: 240, escortLead: 30, escortRelease: 150, releaseCooldown: 6 },
  // E1: a finished unit's population counts until it enters the world, at most this long (s) – the game frees it at
  // completion, the unit appears SIM.spawnDelayTicks later or once its model loaded (a check in between let the AI
  // go over its cap; fastForward runs whole chunks before a model load resolves)
  spawnPopulationSeconds: 20,
  // v20: a crew walking to a robot that gets no closer by `progress` units within `seconds` is stopped; that crew +
  // robot pair is avoided for avoidSeconds (log line on the 1st and every noteEvery-th case)
  // E1: a robot mechFails different crews could not reach is avoided by all crews for avoidSeconds; the last keepSpots
  // cases are kept for the console (military.stuckSpots, neighbours within spotRadius)
  boardStuck: { seconds: 20, progress: 4, avoidSeconds: 120, noteEvery: 10, mechFails: 2, keepSpots: 10, spotRadius: 25, crewSpotRadius: 45 },
};
// --- [AI] end ---
// --- [A2-ai] AI taking over a game in progress (src/ai/Resume.js, docs/notes/a2-ai.md) ---
export const AI_RESUME = {
  // Defence plan items that already stand are skipped: a tower within placement.defenseSearchRadius of its planned
  // point, a straight wall with a post within half its length + slack of its centre, an edge wall with a post within
  // wallShiftStep × ceil(wallTries / 2) + slack of the point edgeProbePosts posts out along it
  defense: { slack: 20, edgeProbePosts: 2 },
  // Army units farther than baseRadius × awayRadiusFactor from the base on an attack order = the previous owner's wave
  // (adopted when at least difficulty.attackPlan.wave.first); units on releaseOrders (orders the AI never gives) go home
  military: { awayRadiusFactor: 2, releaseOrders: ['patrol', 'guard'] },
};
// --- [A2-ai] end ---
// --- [LOADOUT] starting robot loadouts (src/game/StartLoadouts.js) ---
// Per slot a list of part sets in order of preference: the first one the faction may produce (canProduce) and has a
// model of wins, so one template gives every faction its own robot. Chassis is never picked. [A15] Only T1 parts of the
// race are picked (StartLoadouts), so T2 / T3 sets listed here are skipped at the start.
// [OL1-W3] Slots are the robot's own sides (ARMS.sides); the lists were swapped leftArm ↔ rightArm so every weapon / shield
// stays on the same physical hand as before (the old slot names followed the model files: leftArm was the robot's right).
export const LOADOUT = {
  fallbackSet: 'Basic',             // used when no listed set fits the faction
  player: ['universal', 'duelist', 'brawler'], // robots at the player's start (the second mixes melee + ranged)
  enemy: ['duelist', 'gunner'],     // enemy test squad (same faction as the enemy player)
  templates: {
    // Plain all-round robot: basic body, shield arm + the faction's T1 weapon
    universal: {
      legs: ['Basic'], torso: ['Basic'],
      leftArm: ['GunMini', 'RepeaterLaser', 'CannonPlasma', 'SwordKatana'],
      rightArm: ['Shield', 'ShieldEnergy', 'ShieldLaser'],
    },
    // Melee: heavy legs + armour, hammer / blade / grip
    brawler: {
      legs: ['Armor', 'Speed', 'MissileSwarm'],
      torso: ['Armor', 'RepairAuto'],
      leftArm: ['SwordKatana', 'Hammer', 'HandElectric', 'RipperLaser'],
      rightArm: ['Hammer', 'SwordKatana', 'HandElectric', 'RipperLaser'],
    },
    // Ranged: weapon legs, guns / plasma / lasers (a faction without a T1 gun keeps the Basic arm)
    gunner: {
      legs: ['MissileSwarm', 'Speed', 'Armor'],
      torso: ['RepairAuto', 'Armor'],
      leftArm: ['CannonPlasma', 'RepeaterLaser', 'GunMini'],
      rightArm: ['GunMini', 'RepeaterLaser', 'CannonPlasma'],
    },
    // Mixed: one melee arm and one ranged / shield arm (to try the stance switch)
    duelist: {
      legs: ['Speed', 'MissileSwarm', 'Armor'],
      torso: ['RepairAuto', 'Armor'],
      leftArm: ['GunMini', 'RepeaterLaser', 'CannonPlasma', 'Shield'],
      rightArm: ['SwordKatana', 'Hammer', 'HandElectric', 'RipperLaser'],
    },
  },
};
// --- [LOADOUT] end ---
// --- [MISC] test reminders (minimap orders, carried parts) ---
export const MISC = {
  cargoScale: 1, // a part carried by a builder keeps its size from the robot (1 = unchanged; was VEHICLE.cargoScale 0.45)
};
// --- [MISC] end ---
// --- [R2] visual reminders 16, 17, 20–22, 24, 25, 27 (docs/notes/r2-visual.md) – visual only, never touches the simulation ---
export const R2 = {
  // 24: empty space outside the map (scene background + the fog that fades the terrain into it)
  void: { color: 0x0b0e12, fogNear: 500, fogFar: 1600 },
  // 17: minimap markers – buildings small squares, units circles; sizes (px at refHeight) scale with the window height
  minimap: {
    refHeight: 1080, minScale: 0.7, maxScale: 2.2,
    structureHalf: 3,        // half side of a building square
    mechRadius: 3, vehicleRadius: 2.6, crewRadius: 1.8,
  },
  // 20: idle look-around of turrets on wall posts / point defence (the aiming yaw of the simulation is untouched)
  idleLook: {
    amplitudeDeg: 55,        // sweep to each side of the resting direction
    periodSeconds: 14,       // one full left-right-left sweep
    speedDeg: 25,            // max visual turn speed while idle
  },
  // 21: a part node is mapped to a skeleton node only when their rest positions are this close (units of the model);
  // farther nodes (flak turret on the torso) get no animation instead of borrowing a random limb's clip
  animBindMaxDistance: 6,
  // 25: straight narrow beam rising from the main building (hq) in the player's colour
  hqBeam: {
    radius: 0.9, height: 420, segments: 10, opacity: 0.55, pulse: 0.2, pulseSpeed: 2.2,
    startFactor: 0.5,        // beam starts at this fraction of the building's body height
    coreRadiusFactor: 0.35,  // brighter thin core inside
  },
};
// --- [R2] end ---
// --- [R3] build grid order, salvage drop-off ---
// Row of the building grid per building role (BuildMenu.buildRole derives the role from stats.json: an explicit
// `role` field wins, else the data decides – produces / income / storage / hq / requiresTier / wallSegment / mountOn /
// weapons). Roles missing here go to the last row.
export const BUILD_GRID = {
  // Each row starts on a new grid line (padded with empty slots to HUD.optionGrid.columns)
  roleRow: {
    hq: 1, crew: 1, vehicle: 1, aircraft: 1,
    power: 2, storage: 2,
    part: 3, mech: 3,
    research: 4, advancedResearch: 4,
    pointDefense: 5,
    wall: 6, turret: 6,
  },
  // Order of roles inside a row (unlisted roles keep the data order after these)
  roleOrder: ['hq', 'crew', 'vehicle', 'aircraft', 'power', 'storage', 'part', 'mech', 'research', 'advancedResearch', 'pointDefense', 'wall', 'turret'],
  lastRow: 7,
};
// Buildings (besides rules.salvageResearch.stockOnlyTo) where a builder unloads a carried part into the shared part stock
export const SALVAGE_DROP = {
  stockBuildings: ['bayRobot'],
};
// --- [R3] end ---
// --- [R1] combat reminders (docs/notes/r1-combat.md): fire from the fog, melee at buildings, target priority, spawn spots ---
// Reaction of an idle armed unit hit by an enemy it cannot see, with no enemy in sight (UnitCombat.fogReaction)
export const FOG_REACTION = {
  advanceMax: 60,            // units – aggressive: attack-move this far towards where the shot came from (at most up to the shooter)
  dodgeMin: 10,              // units – defensive: step back from the shooter at least this far…
  dodgeMax: 40,              // units – …and at most this far
  dodgeMargin: 8,            // units beyond the shooter's longest weapon range the step tries to reach
  dodgeWait: 3,              // s – defensive: wait this long out of reach before walking back home
  mapMargin: 5,              // units – advance / dodge points stay this far inside the map edge
  lostChaseTime: 25,         // s – aggressive: the walk to a target's last known position is dropped after this long
};
// Automatic target choice (Combat.pickTarget): cost = edge distance + class penalty − threat bonus, lowest wins.
// Only automatic choices use it (idle, attack-move / patrol / guard, targets of opportunity) – never a player's attack order.
export const TARGET_PRIORITY = {
  armedPenalty: 0,           // units – units that can fight back (weapons with damage: mechs, armed vehicles, turrets)
  unarmedPenalty: 80,        // units – mechs without weapons or crew, trucks, unarmed crews…
  structurePenalty: 160,     // units – buildings and walls without weapons (larger than any sight range: last choice)
  dpsWeight: 1.5,            // units of distance one point of DPS is worth (a dangerous unit a bit further away wins)
  dpsBonusMax: 40,           // units – cap of the threat bonus
  retargetClassGap: 1,       // an automatic attack switches when a target this many classes better appears (armed < unarmed < structure)
};
// [PERF1] How often a unit looks for an automatic target (Combat.scanDue: every N ticks, spread by eid). Every unit used to
// scan every unit every tick (and once more per ready weapon). A unit hit this tick reacts at once regardless.
export const TARGET_SCAN = {
  everyTicks: 6,             // idle / attack-move / patrol / guard look-around and the switch to a better target (0.2 s)
  opportunityEveryTicks: 3,  // a ready weapon without a target looks for one of opportunity (0.1 s)
};
// Melee against buildings (Combat.edgeDistance measures to the footprint box, not a circle)
export const MELEE_STRUCTURE = {
  reachBonus: 2,             // units – extra melee reach against a building (pathfinding clearance + grid slop)
};
// Spawn / deploy spot around a producing building (Structure.findSpawnPoint)
export const SPAWN_SPOT = {
  defaultRadius: 9.5,        // units – radius assumed for the produced unit (= MOVEMENT.maxMechRadius: fits every unit)
  sampleStep: 8,             // units between candidate spots along a ring around the building
  ringStep: 10,              // units between rings
  rings: 4,                  // rings tried around the building before giving up
  edgeGap: 1,                // units beyond radius + PATHFINDING.clearance between the building and the first ring
  reserveTicks: 15,          // ticks a taken spot stays reserved (unit appears SIM.spawnDelayTicks later)
  mapMargin: 5,              // units – spots stay this far inside the map edge
};
// --- [R1] end ---
// --- [R4] rally points and spawn stance of unit-producing buildings (docs/notes/r4-gather.md) ---
export const RALLY = {
  maxPoints: 8,              // points of one rally chain (Shift + right click adds one)
  applyTimeoutTicks: 1200,   // ticks Production waits for a produced unit to appear before it forgets it (model never loaded)
  spawnModes: ['aggressive', 'defensive', 'passive'], // order of the stance button; a crew refuses 'aggressive' (Crew.setBehaviour)
  stanceIcons: { aggressive: 'flame', defensive: 'bulwark', passive: 'peace' }, // icon names (src/ui/icons.js)
  // Line + marker of the selected own building (src/ui/RallyMarkers.js)
  marker: {
    color: 0x7fffa0,
    opacity: 0.8,
    height: 0.6,             // units above the terrain
    ringRadius: 2.4,         // units
    ringWidth: 0.5,          // units
    ringSegments: 20,
    poleHeight: 7,           // units – vertical pole on the last point
    maxPoints: 128,          // rings drawn per frame
    maxSegments: 1024,       // line segments drawn per frame (legs are subdivided to follow the terrain)
    legStep: 4,              // units – length of one line piece along a leg
  },
};
// --- [R4] end ---
// --- [R6] terrain under buildings (reminder 18), auto assist of idle HoverTrucks (reminder 19) – docs/notes/r6-terrain.md ---
// A building stands on flattened ground: the terrain under its footprint is levelled to the middle of its height range.
// Placement is refused where the footprint spans more than maxHeightDelta (steep slope) – simulation, preview and AI alike.
export const TERRAIN_FLATTEN = {
  maxHeightDelta: 4,         // units – highest minus lowest terrain point under the footprint above which nothing may be built
  maxSlope: 0.15,            // height per unit of the longest footprint side – a big building may span more than maxHeightDelta (39 → 5.85)
  sampleStep: 2.5,           // units between height samples over the footprint (the footprint edges / corners are always sampled)
  margin: 2.5,               // units – the levelled area reaches this far beyond the footprint box (the terrain mesh is a 5-unit grid)
  heightResolution: 100,     // the level is rounded to 1 / this (identical number on every client)
};
// Idle HoverTrucks help on their own when the team's setAutoAssist is on (simulated from the setAutoAssist command)
export const AUTO_ASSIST = {
  radius: 90,                // units – the truck only looks for work this far from where it stands
  scanInterval: 1,           // s between two looks of an idle truck (fixed sim step, deterministic)
  repairMechs: false,        // mechs power down while repaired (bad in a fight) – only vehicles and buildings are repaired
  defaultOn: true,           // profile default of ui.autoAssist (SETTINGS_DEFAULTS is not mine: see the note)
};
// --- [R6] end ---
// --- [MINOR_FIXES] small defects from docs/notes/verify-night.md (docs/notes/minor-fixes.md) ---
export const MINOR_FIXES = {
  salvageReachSlack: 6,      // units – extra pickupRange for a truck that stands at the end of its path (wreck beside a wall:
                             // the path ends at the nearest free grid cell, which can be farther than pickupRange)
  salvageGiveUpTime: 3,      // s – a truck at the end of its path and still out of reach drops the salvage order
};
// --- [MINOR_FIXES] end ---
// --- [R5] pause (reminder 14, docs/notes/r5-pause.md): solo = game menu open, multiplayer = lockstep pause ---
export const PAUSE = {
  commandType: 'pause',      // control entry inside a lockstep turn (never reaches the CommandBus)
  maxNameLength: 24,         // nickname carried with a pause request (chars)
  soloPausesWithMenu: true,  // single player: the in-game menu (and the settings opened from it) pauses the game
  pendingMs: 3000,           // [MP-POLISH] how long the requester's "pausing" window waits for the real pause
  bannerPollMs: 250,         // [MP-POLISH] banner refresh when no animation frame comes (hidden tab)
};
// --- [R5] end ---
// --- [N2] crews waiting in an assembly bay (src/game/BayCrew.js, docs/notes/n2-baycrew.md) ---
export const BAY_CREW = {
  capacity: 5,               // crews one assembly bay holds in its queue (FIFO: a new mech takes the first one)
  entryRange: 12,            // units – gap between the crew's edge and the bay footprint at which the crew goes in
  boardInstantly: true,      // a mech made in the bay with a queued crew skips rules.crew.boardTime (active at once)
  releaseIcon: 'eject',       // grid button "let the crews out" (RobotProduction)
};
// --- [N2] end ---
// --- [P2711-W1] per-player simulation options (src/game/commands/optionCommands.js, docs/notes/p2711-w1.md) ---
// { type: 'setPlayerOption', team, key, value } – each player sends their own profile wish at match start and on change;
// a team that never sent it (AI) has every option at `defaults`. Values are booleans only.
export const PLAYER_OPTIONS = {
  commandType: 'setPlayerOption',
  keys: ['noAttackEmptyMechs'],       // noAttackEmptyMechs: the team's units never pick an enemy crewless mech on their own
  defaults: { noAttackEmptyMechs: false },
  settingsPath: { noAttackEmptyMechs: 'ui.noAttackEmptyMechs' }, // profile setting that feeds each option (main.js)
};
// --- [P2711-W1] end ---
// --- [TEAM] fog / local team ---
// Seats of a new game: who controls each team. 'human' = this computer, 'ai' = computer opponent (not implemented
// yet: behaves like a passive enemy), 'remote' = another player over the network (lockstep room).
export const SEATS = {
  controllers: ['human', 'ai', 'remote'],
  defaults: ['human', 'ai'], // index = team; teams beyond the list default to defaultOther
  defaultOther: 'ai',
};
// --- [TEAM] end ---

// Teams: index = unit.team; color = colour painted onto the team's models (see TEAM_COLOR) and team rings
// PLAYER_TEAM = default local seat only. UI code uses localTeam() from src/core/LocalPlayer.js instead.
export const PLAYER_TEAM = 0;
// [N5] one entry per seat, MAX_PLAYERS entries; seats past the player count are not in the match
// [A4-SIM] 8 seats; default colour of seat n = MENU.teamPalette[n] (blue, red, green, yellow, orange, purple, teal, pink)
export const TEAMS = [
  { nameKey: 'common.player', color: '#3a5ccc' },  // nameKey = i18n key of the team name (t(nameKey))
  { nameKey: 'common.enemy', color: '#c8302c' },
  { color: '#3f9b4a' },                            // no nameKey: SelectionPanel falls back to its generic name
  { color: '#e0b31e' },
  { color: '#e0861e' },
  { color: '#8a4fd0' },
  { color: '#1fa5a5' },
  { color: '#d0509a' },
];

/**
 * The "team blue" painted into every model texture (measured from the textures: hue ~222°,
 * saturation ~0.58, value ~0.55). Pixels within hueRange (+ soft edge) and above minSaturation
 * get the team colour. Widen hueRange if some blue stays, narrow it if other colours change.
 */
export const TEAM_COLOR = {
  referenceHue: 222,         // degrees
  hueRange: 24,              // full effect within ±hueRange of referenceHue
  hueSoftness: 12,           // fade out over the next degrees (keeps cyan glass / lights untouched)
  minSaturation: 0.12,       // greys and whites are not team colour
  saturationSoftness: 0.1,
  referenceSaturation: 0.58, // average of the team blue – maps exactly onto the team colour
  referenceValue: 0.55,
};

/**
 * Key bindings – KeyboardEvent.code values, i.e. PHYSICAL key positions. They work the same on Czech
 * (QWERTZ) and English layouts: the key left of "1" etc. Remap here; each action takes a list of keys.
 * Control groups: groupModifier + controlGroups[i] = save group i+1, controlGroups[i] alone = select it,
 * pressing it twice quickly also centres the camera on the group.
 */
export const KEYBINDINGS = {
  cameraForward: ['KeyW', 'ArrowUp'],
  cameraBack: ['KeyS', 'ArrowDown'],
  cameraLeft: ['KeyA', 'ArrowLeft'],
  cameraRight: ['KeyD', 'ArrowRight'],
  eject: ['KeyE'],
  dropLeft: [],               // drop the left arm of the single selected own mech (no default key – set in Settings → Controls)
  dropRight: [],              // same for the right arm
  debugXp: ['KeyX'],
  // Targeted orders: press the key (or the button), then left-click the target; right click / cancel aborts
  attackMove: ['KeyQ'],       // click ground = attack-move there, click enemy = attack it
  guard: ['KeyG'],            // click own unit = guard it, click ground = hold that spot
  patrol: ['KeyP'],           // click ground = patrol between the mech and that point
  cancel: ['Escape'],
  move: ['KeyM'],             // targeted: click ground = move there (same as a right click)
  stop: ['KeyH'],             // drop the current order of the selected units (halt)
  skipDialog: ['Space'],      // [K2] campaign: vote to skip the current dialog (scnSkip)
  formation: ['KeyV'],        // cycle the formation of the selected units ([C1-F] default V, remappable in Settings → Controls)
  deleteUnit: ['Delete'],     // destroy the selected own units (mech explodes, crew evacuates)
  wallGate: [],               // [H1] rebuild the selected full wall segments into gates (no default key – set in Settings → Controls)
  stanceRanged: ['KeyR'],
  stanceMelee: ['KeyF'],
  behaviourAggressive: ['KeyJ'], // behaviour of idle units (BEHAVIOUR): mechs only
  behaviourDefensive: ['KeyK'],  // mechs and crews
  behaviourPassive: ['KeyL'],    // mechs and crews
  repair: ['KeyO'],              // start field repair / stop it while repairing
  rotateBuilding: ['KeyT'],      // while placing a building: turn it by PLACEMENT.rotateStep (Shift = the other way)
  launchSuperweapon: [],         // [A9-F4a] own superweapon: start targeting (empty = panel button only)
  idleCrew: [],                  // select the next idle crew + centre the camera (no default key – set in Settings → Controls)
  idleBuilder: [],               // same for idle builder vehicles
  idleDrill: [],                 // same for idle drill trucks (harvest ability, no order)
  fullscreen: [],                // toggle browser fullscreen (no default key – set in Settings → Controls)
  diplomacy: ['KeyU'],           // [B4] open / close the diplomacy menu (src/ui/DiplomacyView.js)
  stockWindow: ['KeyI'],         // [F1] open / close the part stock window (src/ui/StockWindow.js)
  perfPanel: ['F2'],             // [A4-UI] show / hide the performance overlay (src/ui/PerfPanel.js)
  chat: ['Enter', 'NumpadEnter'], // [N11] open the chat line (multiplayer only; Shift+Enter in the field = team chat)
  jumpToAlert: ['Home'],          // [Z1] camera to the place of the last announcement (Announcer.lastAlertPosition); Space is skipDialog
  loadingContinue: ['Enter', 'NumpadEnter', 'Space'], // [LOADING] campaign loading screen: start the mission (only while it waits; not remappable)
  groupModifier: 'ctrl',      // 'ctrl' | 'shift' | 'alt'
  controlGroups: [
    ['Digit1', 'Numpad1'], ['Digit2', 'Numpad2'], ['Digit3', 'Numpad3'],
    ['Digit4', 'Numpad4'], ['Digit5', 'Numpad5'], ['Digit6', 'Numpad6'],
    ['Digit7', 'Numpad7'], ['Digit8', 'Numpad8'], ['Digit9', 'Numpad9'],
  ],
  doubleTapTime: 0.35,        // s – second press within this time centres the camera
};

// Pohyb, sběr a zničení robota
export const MECH = {
  walkAnimRefSpeed: 18, // move speed at which the walk animation plays at walkAnimScale
  minWalkAnimRate: 0.4, // walk clip never plays slower than this (keeps the legs moving while turning on the spot)
  aimHeightFactor: 0.6, // shots aim at this fraction of the body (legs + torso) height
  hitReactCooldown: 4,  // s between hit-reaction animations (rapid fire would freeze the mech)
  hitReactMinDamage: 0.12, // a hit must take at least this share of the part's max HP to stagger the mech
  hitReactChance: 0.5,  // …and then staggers it with this chance
  autoChaseLeash: 1.5,  // auto-acquired targets are dropped beyond sightRange × this
  groupSpacing: 28,     // distance between mechs when a group is ordered to one point
  modelYawOffset: 0,    // natočení modelu vůči směru pohybu (+Z)
  pickupRange: 12,      // vzdálenost, ze které robot namontuje vrak ruky
  pickupHpRatio: 0.5,   // podíl max HP, který se ruce po namontování obnoví
  hulkSinkDelay: 6,     // s, než trosky zničeného robota zapadnou do země
  sinkSpeed: 4,         // jednotek / s
  sinkDepth: 40,        // units below the terrain at which a sinking hulk / debris is removed
  walkAnimScale: 1.2,   // rychlost přehrávání animace chůze
};

// --- [AB1-W4] hover legs animation (was src/anim/MechAnimator.js, deleted in OL1-W5; clips in animbase/HoverClips.glb, docs/notes/ab1-w4-hover-anim.md) ---
// Clip choice comes only from the drawn position / yaw of the mech: speed along / across its facing and yaw rate.
export const HOVER_ANIM = {
  clips: {
    idle: 'hover_idle', move: 'hover_move', back: 'hover_back',
    strafe: 'hover_strafe', strafeLeft: 'hover_strafe_left', spin: 'hover_spin', spinLeft: 'hover_spin_left',
    turn: 'hover_turn', turnLeft: 'hover_turn_left', hit: 'hover_hit', death: 'hover_death',
  },
  velocitySmooth: 0.12,  // s – low-pass time constant of the measured speed / yaw rate (sim ticks are stepped)
  maxDrawnSpeed: 80,     // units/s – a drawn move faster than this is a position jump (jet, rift hop, bay exit), not motion: ignored
  moveOn: 2.5,          // units/s – speed above which the mech counts as moving
  moveOff: 1.2,          // units/s – …and below which it stops (hysteresis)
  strafeRatio: 1,        // sideways speed / forward speed above which the move is a strafe (1 = beyond 45°)
  spinOn: 0.7,           // rad/s – yaw rate that starts the turn on the spot
  spinOff: 0.35,         // rad/s
  turnOn: 0.4,           // rad/s – yaw rate that turns forward flight into hover_turn
  turnOff: 0.2,          // rad/s
  minHold: 0.3,          // s – a chosen leg clip is kept at least this long (no flicker on the thresholds)
  fade: 0.25,            // s – cross-fade between the leg clips (0.2–0.3 per hover-clips.md)
  hitFade: 0.1,          // s – into / out of hover_hit
  deathFade: 0.2,        // s – into hover_death
  fps: 30,               // frame rate of the clips (blender/notes/hover-clips.md)
  deathLandFrame: 68,    // hover_death: the mech has fallen and lies – burning and the explosion start here
};
// --- [AB1-W4] end ---
// --- [ANIM_V2] [AN1-F7] new mech animator on MechRig (src/anim/v2/*, data/anim.json, docs/notes/an1-f7.md). Visual only. ---
export const ANIM_V2 = {
  enabled: true,                          // false = old animator (part00–27 kit); true only after F7 is complete + checked [AN1-F8 2026-12-15: on, verify-an1-f8 OK 2×, det. SIM 35 unchanged]
  rigFile: 'animbase/MechRig.glb',        // relative to MODELS_BASE
  clipFile: 'animbase/MechClips.glb',
  dataUrl: './data/anim.json',
  rigRootName: 'MechRig',                 // GLTFLoader may split the root into MechRig + MechRig_1: nodes are found by name
  rigHipHeight: 18.22,                    // rig units – leg scale s = hip height of the leg set / this (rig.md "Retarget nohou")
  // [OL1-W3] game slot -> rig side suffix: ARMS.sides[slot].rig (rig +X = robot's left = slot leftArm, rig.md "Strany")
  fade: 0.2,                              // s – default cross-fade between clips of one layer
  actionFade: 0.12,                       // s – into / out of melee, torso attacks, hits, recoils
  aimFade: 0.25,                          // s – arm aim / shield hold layer in and out
  runBlend: 0.25,                         // walk ↔ run blend width as a share of runFrom (speed window around runFrom × s)
  moveOn: 0.5,                            // game units/s – drawn speed above which the gait plays (below = idle)
  torsoTwistMaxDeg: 45,                   // torso twist that takes the aim yaw beyond the shoulder limit (F4)
  // [AN1-ML] melee lean (visual only): during a melee clip the torso pitches towards the target's height (atan of the
  // height difference target aimHeight − own aimHeight over the edge distance × gain), clamped here and to the torso
  // joint limits (data/anim.json rig.limits.joints.torso.x); leaning down also lowers the pelvis (leg IK bends the knees)
  meleeLean: {
    maxDownDeg: 20,       // forward / down lean at most (low target at the feet: vehicle, infantry)
    maxBackDeg: 10,       // backward lean at most (close aircraft above)
    gain: 1,              // lean = angle to the target's centre × this
    blendTime: 0.25,      // s – time constant of the lean in and out
    crouchShare: 0.06,    // pelvis drop at full maxDownDeg as a share of the rest pelvis height (only with leg IK)
    minDistance: 1,       // game units – floor of the horizontal distance in the angle (target touching the body)
  },
  defaultGait: 'standard',                // legs without anim.gait
  clips: {
    powerDown: 'powerDown', powerUp: 'powerUp',
    deaths: ['death_collapse', 'death_kneel'],
    shieldPrefix: 'shield',               // default shield clip family; an arm part may set stats rig.shieldClips ('shieldMars')
    shieldOfFaction: { mars: 'shieldMars' }, // shield clip family by the faction of the shield arm's V2 model (Mars plate, F6)
    hit: { front: 'hit_front', back: 'hit_back', left: 'hit_left', right: 'hit_right' },
    // jet flight phase (setAirClip name containing the key, case-insensitive; [OL1-W3] ModularMech passes the phase
    // 'takeOff' | 'fly' | 'land' itself, stats.json flight abilities no longer name clips) → clip prefix + phase
    air: { prefix: 'jetpack_', phases: { takeoff: 'takeOff', fly: 'fly', land: 'land' } },
  },
  // [GRAPHICS] thinning: update interval (s) beyond the LOD0 range of the graphics quality (Graphics.getBuildingQuality
  // .full; nearDistance while it is 0 / missing); leg IK only within that range. Off screen = not posed at all (the
  // V2 batcher poses only robots in the view).
  // [AN1-F7 fix] every frame up to farDistance (per building quality level; the normal RTS camera is ~140–300 away),
  // beyond it farInterval. Leg IK only within the LOD0 range (getBuildingQuality().full, nearDistance while 0).
  thin: { nearDistance: 250, farInterval: 1 / 20, farDistance: { high: 900, medium: 650, low: 400 } },
  aimSmooth: 0.12,                        // s – time constant of the aim yaw / pitch following the target (no stepping)
  // [AN1-F7 aim] barrel axis feedback: the hold clip does not hold the barrel level (mounts.holdPitch = start value); every
  // pose the measured offset of the barrel axis (V2 muzzle socket +Y) from the commanded aim is followed by this share,
  // kept within ±maxDeg (an arm clamped by its aimLimits must not wind the bias up)
  aimFeedback: { gain: 0.3, maxDeg: 40 },
  // two-bone leg IK (src/anim/v2/LegRetarget.js) – same values as blender/anim/v2/clip_lib.py KNEE_MAX / HIP_PITCH
  legIk: { kneeMaxDeg: 145, hipPitchMinDeg: -115, hipPitchMaxDeg: 50, iterations: 24, rollEpsilon: 1e-5, epsilon: 1e-9 },
  maxFrameDt: 0.1,                        // s – longest real frame step (tab switch / stall)
  renderLead: 1 / 30,                     // s – the pose may run this far ahead of the simulated time (one 30 Hz tick)
  // melee family (stats rig.melee) → clip bases (anim-v2 §5.3, F5); variants take turns. [AN1-HT] The order must match
  // stats.json rules.anim.meleeHitTypes.<family> (hit type per variant; the simulation picks the variant)
  melee: {
    fist: ['fist_jab', 'fist_hook', 'fist_uppercut'],
    blade: ['blade_slashDiag', 'blade_sweep', 'blade_thrust'],
    blunt: ['blunt_overhead', 'blunt_side'],
    claw: ['claw_grab', 'claw_rake'],
    shield: ['shield_bash'],
    shieldMars: ['shieldMars_bash'],      // Mars giant plate (F6): used instead of 'shield' when the shield clips are shieldMars
  },
  recoilOfMount: { forearm: 'rapid', fist: 'beam', top: 'rocket', heavy: 'heavy' }, // default recoil class (stats rig.recoil wins)
  bodyClipOfMount: { launch: 'torso_launch', pulse: 'torso_pulse', artillery: 'torso_artillery', brace: 'legs_brace' }, // torso / legs weapons
};
// --- [ANIM_V2] end ---

// Units arriving at a move target (mechs and crews)
export const ARRIVE_DISTANCE = 0.5; // units – a move order is done this close to its target

// Crew squads (Crew.js) – non-balance settings; balance is in stats.json → crew
export const CREW = {
  ringMargin: 2,             // units – ring radius = farthest formation member + this
  aimHeightFactor: 0.5,      // shots aim at this fraction of a figure's height
  // Boarding a mech whose own spot is blocked (next to a building / wall / other empty mechs): pathfinding ends
  // the walk at the nearest free cell, which may be farther than rules.crew.boardRange from the mech's centre.
  // [H2] The crew boards when the edge of the mech's LEG circle (centre − footRadius) is within
  // boardRange + edgeBuffer – at any moment of the walk, not only at its end (a wide-bodied mech, e.g. Jetpack,
  // keeps the crew farther from the centre than boardRange, so the centre distance never got small enough).
  board: {
    pathEndReach: 3,         // units – (unused since [H2], kept for old saves of the setting)
    edgeBuffer: 10,          // units – extra reach over boardRange, measured from the leg circle's edge
  },
  // Running away (crew ejected from a destroyed mech, or a defensive crew under fire): away from the enemies
  // the squad can see (sightRange) until none of them is closer than safeDistance
  flee: {
    safeDistance: 100,       // units – beyond most weapon ranges
    step: 30,                // units – how far ahead the next flee point is set
    replanInterval: 0.5,     // s – the direction is recomputed this often (enemies move)
    maxTime: 20,             // s – gives up running after this long
    mapMargin: 10,           // units – flee points stay this far inside the map edge
  },
};

/**
 * Selection ring (own units, shown when selected) and team ring (other teams, always shown) on the
 * ground under mechs and crews. Widths are measured inwards from the outer radius.
 */
export const RINGS = {
  activeColor: 0x4cc38a,     // selected mech with crew / selected crew
  noCrewColor: 0x8a96a3,     // selected mech without crew (inactive)
  selectionWidth: 0.6,       // units
  selectionOpacity: 0.85,
  height: 0.3,               // units above the ground (avoids z-fighting with the terrain)
  mechSegments: 48,
  crewSegments: 40,
  mechTeamRing: { inset: 0.8, width: 0.6, opacity: 0.7 },   // inset = gap inside the selection ring's outer edge
  crewTeamRing: { inset: 0.7, width: 0.5, opacity: 0.7 },
};

// RTS orders of mechs (ModularMech): attack-move, guard, patrol
export const ORDERS = {
  engaging: ['attackMove', 'patrol', 'guard'],     // orders that stop to fight enemies they meet, then resume
  // Only a plain move / collect may give up when blocked (MOVEMENT.giveUpTime). Attack, attack-move,
  // patrol and guard never give up: an attack walks to a free spot around its target, attack-move and
  // patrol step aside and try again (near their goal a blocked spot counts as reached).
  giveUpWhenBlocked: ['move', 'collect'],
  detourWhenBlocked: ['attackMove', 'patrol'],
  brakeAtGoal: ['move', 'attackMove', 'patrol', 'guard'],        // slow down to stop exactly at the goal
  attackRepositionTime: 1.5, // s without getting closer to the target -> try another spot around it
  approachSlots: 8,          // directions around the target an attacker may approach from
  approachGap: 0.5,          // units between the edges of the attacker and the target at an approach spot
  detourDistance: 25,        // units – how far attack-move / patrol step aside when blocked
  detourReach: 3,            // units – the side step counts as done this close to its point…
  detourTimeout: 3,          // s – …or after this long
  guardRadius: 60,           // units – guard engages enemies this close to the guarded unit / point
  guardChaseRadius: 90,      // units – …and drops them (returns) once they get this far from it
  guardFollowTolerance: 20,  // units between the edges of the guard and the guarded unit before it follows
  guardHoldDistance: 3,      // units – a point guard stands still this close to its spot
  patrolArriveDistance: 3,   // units – a patrol point counts as reached within this distance
};

/**
 * Order queue (src/units/OrderQueue.js): an order given with Shift held waits until the current one is done,
 * an order without Shift replaces the queue. A guard order ends only when the guarded unit is gone, so orders
 * queued behind a point guard never start; after a patrol only move / patrol orders are taken (as patrol points).
 */
export const ORDER_QUEUE = {
  maxLength: 16,                              // queued orders per unit (current one not counted)
  patrolWaypointOrders: ['move', 'patrol'],   // Shift + these after a patrol add a patrol point
  // Queue shown on the ground for the selected own units: line through the order targets + a ring at each
  marker: {
    color: 0x7fd4ff,
    patrolColor: 0xffd27f,
    opacity: 0.75,
    height: 0.6,           // units above the terrain
    ringRadius: 2.2,       // units
    ringWidth: 0.5,        // units
    ringSegments: 20,
    maxPoints: 256,        // line vertices / rings drawn per frame (all selected units together)
  },
};

/**
 * Behaviour modes of idle units (unit.setBehaviour). Explicit orders (attack, attack-move, guard, patrol)
 * always win. Defaults are balance: stats.json → rules.combat.defaultBehaviour (mechs), rules.crew.defaultBehaviour.
 *  aggressive – attacks enemies in sight and fires at will (mechs only)
 *  defensive  – mech: fights back only when attacked, then returns to where it stood;
 *               crew: runs away from the attacker, then returns
 *  passive    – never fights / runs on its own (a mech does not even shoot back)
 */
export const BEHAVIOUR = {
  mechModes: ['aggressive', 'defensive', 'passive'],
  crewModes: ['defensive', 'passive'],
  defensiveChaseRadius: 70,  // units – a defending mech drops its attacker once it gets this far from home
  homeArriveDistance: 4,     // units – a unit returning home stops this close to its spot
};

/**
 * Targeted orders: only pendingCursor is used (cursor while picking the target). Labels and tooltips of
 * all order buttons are in the i18n tables (cmd.*), the buttons are in the HUD command grid (HUD.commandGrid).
 * Key hints come from KEYBINDINGS; the pending button is outlined by hud.css (--hud-pending).
 */
export const ORDER_BUTTONS = {
  pendingCursor: 'crosshair',
};

// Parts falling off a mech: torn-off arms (ArmWreck) and legs / torso thrown off a destroyed mech
// (SalvageWreck – the drop chance is balance: stats.json → rules.salvageDrop)
export const WRECK = {
  gravity: 30,               // units/s²
  flingSpeed: 8,             // sideways speed away from the mech
  flingUp: 10,               // upward speed
  minFlingDirection: 1e-4,   // squared length below which the fling direction is picked at random
  salvageTilt: { legs: 1.5, torso: 1.2 }, // rad – how far a thrown-off part falls over
  salvageTiltTime: 0.6,      // s to fall over
};

/**
 * [AN1-F1] Torn-off arm wreck (src/units/ArmWreck.js) – simulation. The wreck counts as landed (collectable, bounds
 * frozen) once it touches the ground AND this time has passed since it fell off; it no longer waits for the fall clip
 * (that one still plays, display only). Value = length of the old Amputated*ArmSkeleton clips (32 frames at 30 fps).
 */
export const ARM_WRECK = {
  landTime: 32 / 30,         // s ≈ 1.067 = 32 clip frames at the clip rate 30 fps – deliberately NOT SIM.tickRate (a
                             // different tick rate must not change how long a wreck takes to land)
};

/**
 * [OL1-W3] Simulation body of a mech part from data/mechSim.json (generated by tools/gen-mech-sim.ps1 from the V2 models,
 * docs/notes/ol1-w1.md, ol1-w3.md) – no GLB is loaded for the simulation. MechPart.object is an empty Object3D with these
 * named points (mount chain legs → waist → torso → shoulder → arm); shots leave from the data muzzles socket_muzzle_N in
 * turn (a ranged part without a muzzle socket in its model has one at the centre of its box: muzzleFallback in the data).
 * Replaces MUZZLE.socketPatterns (hash sockets of the old hidden body models).
 */
export const MECH_BODY = {
  nodes: {
    waist: 'socket_waist',                                     // legs: where the torso is mounted (data legs.waist)
    shoulder: { L: 'socket_shoulder_L', R: 'socket_shoulder_R' }, // torso: where the arms are mounted (data torso.shoulder_L|R)
    grip: 'socket_grip',                                       // arm: hand grip (data arm.<side>.grip)
  },
  frameSet: 'Chassis',       // part set without a model (stats buildable false) …
  frameBodySet: 'Basic',   // … simulated with the Basic body of its race and [OL1-W6] drawn with that set's V2 model
  fallbackSet: 'Basic',    // body when no race has the set (nor its standInSet / fusion merge group) – never expected
  // Display only (ArmWreck): the torn-off arm is laid down by a node under the part (the simulation keeps the upright
  // rest box: landing, bounds); it tips over sideways, away from the mech, during ARM_WRECK.landTime.
  wreckLook: { lieAngleDeg: 80 },
};

/** Wiring of Effects.damageSmoke to every hurt unit / building (src/game/DamageSmokeWiring.js). Visual only. */
export const DAMAGE_SMOKE = {
  scanEveryTicks: 6,    // how often the unit lists are scanned for newly hurt targets
  registerBelow: 0.62,  // start tracking below this hp fraction (a bit above data/explosions.json damage threshold)
  releaseAbove: 0.75,   // stop tracking (repaired) above this fraction (hysteresis)
  maxActive: 48,        // cap of smoking targets; the rest wait until a slot frees
};

/**
 * Combat visuals built from the four shapes of src/fx/BurstShapes.js (BURST_SHAPES below): fireBall radius up to 9,
 * shockDome / empBlast radius ~13, spiral ~28 tall. Effects.js animates them (scale, fade, spin, texture scroll).
 * Balance (durations of stun / burn) is in stats.json.
 *
 * One-shot effect = list of layers: { model, delay, duration, scaleFrom, scaleTo, opacityFrom, opacityTo,
 *   height (fraction of the unit's aim height, or units for impacts), spin (rad/s), color, flatten (y scale
 *   factor), scroll (texture offset per s) }. All scales are multiplied by the effect's size argument.
 */
export const VFX = {
  additive: true,           // additive blending – fire glows instead of looking like a solid ball
  renderOrder: 10,           // drawn after the units
  // Mech destroyed: fireball at the body, ground shock wave, rising spiral of fire
  mechExplosion: [
    { model: 'fireBall', duration: 1.0, scaleFrom: 0.3, scaleTo: 2.0, opacityFrom: 1, opacityTo: 0, height: 1.2, spin: 2, scroll: 0.6 },
    { model: 'fireBall', delay: 0.25, duration: 0.8, scaleFrom: 0.2, scaleTo: 1.4, opacityFrom: 0.9, opacityTo: 0, height: 2, spin: -3, scroll: 0.8 },
    { model: 'shockDome', duration: 0.7, scaleFrom: 0.2, scaleTo: 2.2, opacityFrom: 0.5, opacityTo: 0, height: 0, flatten: 0.25 },
    { model: 'spiral', delay: 0.1, duration: 1.4, scaleFrom: 0.4, scaleTo: 1.2, opacityFrom: 0.8, opacityTo: 0, height: 0, spin: 4, scroll: 1 },
  ],
  // Splash weapon impact (size = splashRadius / referenceRadius); physical damage
  splashImpact: [
    { model: 'fireBall', duration: 0.5, scaleFrom: 0.3, scaleTo: 1, opacityFrom: 1, opacityTo: 0, height: 2, spin: 3, scroll: 0.8 },
    { model: 'shockDome', duration: 0.4, scaleFrom: 0.3, scaleTo: 1, opacityFrom: 0.6, opacityTo: 0, height: 0, flatten: 0.2 },
  ],
  // Energy splash / stun weapons (EMP, pulse)
  energyImpact: [
    { model: 'empBlast', textured: false, duration: 0.6, scaleFrom: 0.2, scaleTo: 1, opacityFrom: 0.9, opacityTo: 0, height: 0, spin: 5, color: '#3aa8ff' },
    { model: 'shockDome', textured: false, duration: 0.5, scaleFrom: 0.2, scaleTo: 1, opacityFrom: 0.5, opacityTo: 0, height: 0, flatten: 0.3, color: '#1f6fd0' },
  ],
  // Wreck on the ground shot to 0 HP (World.destroyWreck); size multiplier by part kind
  wreckExplosion: [
    { model: 'fireBall', duration: 0.7, scaleFrom: 0.2, scaleTo: 1.1, opacityFrom: 1, opacityTo: 0, height: 3, spin: 3, scroll: 0.8 },
    { model: 'shockDome', duration: 0.5, scaleFrom: 0.2, scaleTo: 1, opacityFrom: 0.5, opacityTo: 0, height: 0, flatten: 0.25 },
  ],
  wreckExplosionSize: { arm: 0.6, legs: 0.9, torso: 0.9 },
  splashReferenceRadius: 13, // splash radius at which the impact layers have scale 1 (radius of the dome)
  minImpactSize: 0.3,        // tiny splashes (missiles) still show a visible puff
  // Status indicators that follow a unit while the status lasts
  // (height = fraction of the unit's aim height; the head of a mech is at ~1.7)
  stunIndicator: { model: 'empBlast', textured: false, scale: 0.3, flatten: 0.35, height: 1.8, spin: 6, color: '#3aa8ff', opacity: 0.7, pulseSpeed: 10, pulse: 0.15 },
  burnIndicator: { model: 'fireBall', scale: 0.28, height: 0.7, spin: 4, opacity: 0.9, flickerSpeed: 18, flicker: 0.25, spread: 0.35, scroll: 1.2 },
  crewIndicatorScale: 0.4,   // indicators on crew squads are this much smaller than on mechs
  // Mech being repaired in the field (ModularMech.startRepair)
  repairIndicator: { model: 'spiral', textured: false, scale: 0.35, height: 0.2, spin: 2.5, color: '#5fe08a', opacity: 0.45, pulseSpeed: 3, pulse: 0.1 },
  /**
   * Travelling projectiles (Effects.projectile). Size = weapon projectileSize (radius in units, picked to match
   * the barrel / warhead of the weapon model), defaultSize when the weapon has none. Shape = weapon
   * projectileShape, or by damage type (energy -> orb, physical -> shell). stretch = length / width along
   * the flight direction.
   */
  projectile: {
    defaultSize: 0.6,
    sizeScale: 1.6,          // global multiplier of every projectile radius (weapon projectileSize x this)
    maxLife: 30,             // s – safety limit for a projectile that never arrives
    segments: [10, 8],       // sphere width / height segments
    maxInstances: 256,       // batched draw capacity; more live projectiles still fly and hit, they just are not drawn
    coreWhite: 0.55,         // 0..1 – the bright core is the colour mixed this much towards white
    // stretch = length / width along the flight; glow = halo radius / core radius; glowOpacity = halo strength;
    // color = optional fixed colour of the shape (else the colour passed by the shooter: energy / physical)
    shapes: {
      orb:     { stretch: 1,   glow: 2.4, glowOpacity: 0.45 },
      shell:   { stretch: 2.2, glow: 1.8, glowOpacity: 0.35, color: '#ffc45a' },
      missile: { stretch: 3.6, glow: 1.9, glowOpacity: 0.4,  color: '#ff7f3a' },
      bolt:    { stretch: 6,   glow: 2.2, glowOpacity: 0.5 },
    },
    defaultShape: { energy: 'orb', physical: 'shell' },
  },
  tracerLife: 0.12,          // s – instant shot line fades out in this time
};

// --- [OL2] explosion shapes built in code (src/fx/BurstShapes.js). Visual only. Lengths in units at effect scale 1.
// soft = fade of the silhouette (0..1, a glowing ball), rim = fade of the faces seen head-on (0..1, a thin shell),
// wobble = how far the surface waves (units). Shades are brightness multipliers (additive blending: 0 = invisible).
export const BURST_SHAPES = {
  fireBall: {
    radius: 9, lump: 1.9, lumpCells: 7, lumpShade: 0.3, coreRadius: 4.8, outer: 1, core: 1, textureRepeat: 2,
    soft: 0.65, rim: 0, wobble: 0.8,
  },
  shockDome: {
    radius: 13, bottom: 1, top: 0.55, textureRepeat: 4, ringInner: 10.5, ringOuter: 14, ringHeight: 0.3, ringShade: 1,
    soft: 0, rim: 0.6, wobble: 0.25,
  },
  empBlast: {
    // [radius, height, shade] from the bottom edge to the top edge of the ring wall
    profile: [[12, -4.9, 0.2], [13, 0, 1], [12, 4.9, 0.75], [9.2, 9, 0.15]],
    streaks: 16, streak: 0.45, textureRepeat: 5, discInner: 8.5, discOuter: 13, discShade: 0.8, discHeight: 0.5,
    soft: 0, rim: 0.35, wobble: 0.5,
  },
  spiral: {
    radius: 6.7, edgeRadius: 6.1, bottom: -3.3, rise: 23.2, width: 4.6, turns: 3.6, startDeg: -18,
    edgeShade: 0.3, endShade: 0.15, fadeIn: 6, fadeOut: 4, textureRepeat: 3, soft: 0, rim: 0, wobble: 0.35,
  },
  // fire textures: size px, noise lattice cells, share of the fine octave, colour ramp cold -> hot
  texture: {
    size: 64, cells: 8, fine: 0.35, seed: 1973, ramp: [0xa01800, 0xff4a00, 0xff9a10, 0xffe020, 0xfff6b0],
    ballHeat: 0.62, ballContrast: 2.2, bandRange: 0.4, bandContrast: 0.9,
  },
  // mesh detail per GRAPHICS effectDensity: segments around / from pole to pole, steps per profile segment, spiral segments
  // per turn, extras (fire core, ground ring, discharge disc), wobble multiplier
  byDensity: {
    full: { around: 48, rings: 18, profileSteps: 3, perTurn: 24, extras: true, wobble: 1 },
    reduced: { around: 28, rings: 12, profileSteps: 2, perTurn: 16, extras: true, wobble: 0.6 },
    minimal: { around: 14, rings: 7, profileSteps: 1, perTurn: 8, extras: false, wobble: 0 },
  },
};

// --- [FX1-W1] weapon effects from models/fx/ (src/fx/*, src/game/Effects.js, data/fxModels.json, docs/notes/fx1-w1.md) ---
// Visual only: the simulation (projectile flight, arrival order, hit points) never reads any of it. Projectiles of the GLB
// tier are drawn per Proj_* model as instanced meshes; tier by effectDensity (Graphics.weaponFxTier); minimal = VFX spheres.
export const WEAPON_FX = {
  dataUrl: './data/fxModels.json',
  fallbackTracerColor: 0xffffff, // simple tracer colour when the shot has none (colour -1)
  sizeScale: 1.0,             // projectile / muzzle scale = weapon projectileSize (or the fxModels fallbackSize) × this
  defaultSize: 0.6,            // size of a weapon without projectileSize and without fallbackSize (= VFX.projectile.defaultSize)
  maxInstancesPerMesh: 256,    // InstancedMesh capacity of each Proj_* model (the density limit below is ≤ this)
  maxItems: 256,               // pooled visual-only items (beams, flying bullets, waves, flames)
  // halo (extras glow > 0): the same geometry, additive, cross-section × (1 + glow × haloWidth), length × (1 + glow × haloLength)
  haloWidth: 0.35,
  haloLength: 0.06,
  haloStrength: 0.22,          // halo colour = projectile colour × glow × this (additive)
  // instant weapons (projectileSpeed 0)
  beamSeconds: 0.12,           // laser / arc beam lifetime (= VFX.tracerLife); fades over the last part
  beamFadeFraction: 0.5,
  beamWidthScale: 1.0,         // beam x / z = extras beam_width (arc: arc_width) × fxModels beamWidth × this
  bulletSpeed: 420,            // (units/s) visual flight of a hitscan bullet / rail dart along the shot line
  bulletMaxSeconds: 0.35,      // a long shot line is flown in at most this time (speed rises)
  bulletMinSeconds: 0.03,
  waveFadeSeconds: 0.35,       // EMP wave: after expand_seconds it fades over this
  flameSeconds: 0.16,          // one flameCone tick of the Proj_Flame cone (burst interval 0.08 → overlapping ticks)
  flameConeDeg: 40,            // cone angle of Proj_Flame (extras cone_angle overrides); scaled to the weapon cone
  flameHoldGap: 0.25,          // (s) no flameCone near a held muzzle / impact this long → endHold
  flameMatchRadius: 3,         // flameCone within this distance of a held flame continues it
  ballisticArc: 0.18,          // extras ballistic: visual arc height = flight length × this (drawn only, rec.pos unchanged)
  ballisticMaxHeight: 60,
  wobbleEnvelope: true,        // wobble fades in / out along the flight (starts and ends on the real path)
  impactClassFrom: { M: 4, L: 10 },   // splashRadius → impact size class S (< M) / M / L (≥ L) (ANIM-P0)
  impactClassOrder: { S: ['S', 'M', 'L'], M: ['M', 'S', 'L'], L: ['L', 'M', 'S'] }, // fallback when a class GLB is missing
  defaultImpactRadius: 2,      // impact scale when neither splash nor the GLB radius_ref is known
  airburstHeight: 3,           // impact higher than this above the ground (Effects.setTerrain) = airburst (= groundBurstHeight)
  suppressRadius: 8,           // Combat.explode burst within this XZ distance of a GLB impact of the same shot is skipped
  matchEpsilon: 0.01,          // pierce / deflect: a shot starting this close to the previous hit / bounce point
  rangeSlack: 1.35,            // ambiguous instant shot: the candidate whose range × this covers the shot length (WeaponFxMap)
  // copy of Combat.js COLOR_PHYSICAL / COLOR_ENERGY (shot colour by dominant damage type) – part of the instant shot signature
  combatColors: { physical: 0xffd27a, energy: 0x66e0ff },
  // family of a weapon missing in fxModels.json / of an unknown projectile signature (WeaponFxMap.familyByRule)
  familyRule: { heavyMissileSize: 1.6, tracerMaxSize: 0.6, tracerMinSpeed: 120 },
  rngSeed: 0x5eed0f1,          // own visual generator (phases, flicker), never world.rng
  makerFlameWhiten: 0.45,      // fusion flamethrower: particle colour at the nozzle = maker colour mixed this much with white
  // trails (extras trail): puffs per second per projectile × effectScale, into the explosion particle field (glow / smoke)
  trails: {
    smoke:      { pool: 'smoke', rate: 26, life: [0.5, 0.9], size: [0.5, 1.6], color: [0.42, 0.40, 0.38], rise: 1.5, spread: 0.6 },
    smoke_thin: { pool: 'smoke', rate: 16, life: [0.4, 0.7], size: [0.3, 0.9], color: [0.55, 0.53, 0.5], rise: 1, spread: 0.3 },
    glow:       { pool: 'glow', rate: 30, life: [0.15, 0.3], size: [0.5, 0.15], color: null, rise: 0, spread: 0.2 },
    tracer:     { pool: 'glow', rate: 24, life: [0.08, 0.16], size: [0.35, 0.1], color: null, rise: 0, spread: 0.05 },
    streak:     { pool: 'glow', rate: 18, life: [0.06, 0.12], size: [0.25, 0.08], color: null, rise: 0, spread: 0.02 },
  },
  trailMax: 4,                 // at most this many puffs per projectile and frame (a long frame does not burst)
  // per effectDensity: glb = draw the models (false = VFX spheres and lines), instance limit per Proj_* model, visual items,
  // trails, muzzle flashes and impacts (ClipFxPool, its own limits in WEAPON_FX_CLIPS)
  byDensity: {
    full:    { glb: true,  maxPerMesh: 256, maxItems: 256, trails: true,  muzzles: true, impacts: true },
    reduced: { glb: true,  maxPerMesh: 128, maxItems: 128, trails: true,  muzzles: true, impacts: true },
    minimal: { glb: false, maxPerMesh: 0,   maxItems: 0,   trails: false, muzzles: false, impacts: false },
  },
};
// --- [FX1-W1] end ---

// i18n keys of the mech part names – show them with t(PART_LABELS[slot]) (texts in src/i18n/cs.js, en.js)
export const PART_LABELS = {
  legs: 'part.legs',
  torso: 'part.torso',
  leftArm: 'part.leftArm',
  rightArm: 'part.rightArm',
};

/**
 * [LABS1] Labs screen of the start menu (src/ui/LabsScreen.js): experimental projects shipped next to the game in labs/<id>/
 * (lab.json). The browser cannot list folders, so tools/gen-labs-manifest.ps1 writes manifest (paths are relative to index.html).
 */
export const LABS = {
  manifestUrl: 'labs/manifest.json', // { labs: [ { id, title, description, version, entry } ] }
  baseDir: 'labs/',                  // a lab opens at baseDir + id + '/' + entry
  textLanguages: ['en', 'cs'],       // fallback order of the lab title / description when the current language has none (then the id)
};

/**
 * Start menu (src/ui/MainMenu.js). Default team colours come from TEAMS; the menu's own look
 * (backgrounds, accents) is in src/ui/menu.css as CSS variables on #menu.
 */
export const MENU = {
  storageKey: 'steelMen.newGame',  // localStorage key of the last new-game choice
  // Default game rules of a new game (the last choice is remembered). Friendly fire options apply
  // only when enabled: artilleryOnly = only artillery/area hits hurt own units, reduced = lower damage.
  friendlyFire: { enabled: false, artilleryOnly: false, reduced: false },
  teamPalette: [                    // preset team colours (any other can be picked with the custom swatch); nameKey = i18n key
    { color: '#3a5ccc', nameKey: 'color.blue' },
    { color: '#c8302c', nameKey: 'color.red' },
    { color: '#3f9b4a', nameKey: 'color.green' },
    { color: '#e0b31e', nameKey: 'color.yellow' },
    { color: '#e0861e', nameKey: 'color.orange' },
    { color: '#8a4fd0', nameKey: 'color.purple' },
    { color: '#1fa5a5', nameKey: 'color.teal' },
    { color: '#d0509a', nameKey: 'color.pink' },
    { color: '#e8a21a', nameKey: 'color.amber' }, // default colour of the faction mercury (TEAMS[3], races.mercury.uiColor.primary)
  ],
  fogModes: ['unexplored', 'explored', 'off'],  // world.settings.fogOfWar values (logic: map / fog of war)
  defaultFogMode: FOG.defaultMode,
  // Economy choices of a new game (values: ECONOMY.energyCaps, ECONOMY.defaultEnergyCap, ORE_MULTIPLIER)
};

/**
 * Match end (src/game/Victory.js conditions, src/game/Match.js, src/game/MatchStats.js, src/ui/MatchUi.js).
 * `conditions` = ids offered in the new-game menu (each needs an entry in Victory.js CONDITIONS and the i18n keys
 * victory.<id> / victory.<id>.hint); add e.g. 'kingOfTheHill' there later. The choice is kept in the profile.
 */
export const VICTORY = {
  conditions: ['destruction', 'mainBuilding'],
  defaultCondition: 'destruction',
  checkInterval: 0.25,            // s of game time between win-condition checks and stat samples
  mainBuildingFlag: 'hq',         // stats.json structures[id] flag that marks a main building (condition 'mainBuilding')
  countUnfinishedBuildings: false, // does a construction site keep a team alive (condition 'destruction')?
  crewlessMechsCount: true,       // does a mech without a crew count as a combat unit?
  combatVehicleMinWeapons: 1,     // a vehicle with at least this many weapons (stats.weapons) is a combat unit
  builderKeepsAlive: true,        // a living unit with the 'construct' ability keeps a team alive (start set 1 has no buildings)
};

/** Match statistics: resource flows (Economy.onFlow kind) that count as "gathered" */
export const MATCH_STATS = {
  gatherKinds: ['mined', 'income'], // mined = trucks at deposits, income = passive building income
  spendKinds: ['spend'],            // pay(); refunds are subtracted from spent
  refundKinds: ['refund'],
  unitKinds: ['mech', 'crew', 'vehicle', 'structure'], // categories of produced / lost units, in table order
  maxSecondsShown: 359999,          // cap of the duration display (99:59:59)
};

/** Game menu (Esc when there is nothing to cancel, or the HUD button) and the end-of-match screen (src/ui/MatchUi.js) */
export const MATCH_UI = {
  menuButtonIcon: 'menu', // icon name (src/ui/icons.js)
  // Extra key that always opens the game menu, even while an order is pending (Esc cancels the order first)
  menuKeys: ['F10'],
};

/** Local player profile (src/core/Profile.js): one localStorage key holding nickname, language, settings, last new game */
export const PROFILE = {
  storageKey: 'steelMen.profile',
  legacyProfileKey: 'steelMans.profile',                  // profile key of the game before the rename (taken over once, kept)
  legacyKeys: ['steelMans.newGame', 'steelMen.newGame'], // older keys migrated into the profile (last new-game choice)
  version: 1,
  nicknameMaxLength: 24,
  defaultNickname: '',               // empty = UI shows the translated "Player"
};

/** Languages: key = i18n table (src/i18n/<key>.js); the first one is the fallback when the browser language is unknown */
export const I18N = {
  languages: ['cs', 'en'],
  fallback: 'en',
  names: { cs: 'Čeština', en: 'English' },  // each language written in itself
};

/** [GFX3] Version of the saved graphics settings (settings.graphics.version, Profile.js normalizeGraphics): a profile without it
 *  (released GFX1, development GFX2) is migrated once; see GRAPHICS.legacyFpsCaps */
const GRAPHICS_VERSION = 2;

/** Advanced graphics options of the Full preset (the shipped default of settings.graphics.advanced; see GRAPHICS) */
const GRAPHICS_FULL = {
  pixelRatioCap: 2, pixelRatioScale: 1, shadows: true, shadowMapSize: 2048, shadowType: 'PCFSoftShadowMap',
  buildingDetail: 'high', buildingShadows: true, buildingAnimations: 'full',
  // [GFX1] render resolution cap (a monitor resolution, independent of the real monitor), FPS cap (0 = none = Unlimited, the
  // default of every preset: the PC does what it can), MSAA, effect density
  // [GFX2] dynamicResolution = the game lowers / restores the render scale by itself when it cannot keep the target FPS; [GFX3]
  // an option in Advanced, off in every preset (the graphics test "Detect automatically" picks the preset instead)
  maxRenderResolution: '3840x2160', fpsCap: 0, dynamicResolution: false, antialias: true, effectDensity: 'full',
  trackCleats: true,   // [MD1] track cleats of tanks run round the track (only this preset; off = they stay still on the track)
};

/** Defaults of the player settings saved in the profile (see Settings screen) */
export const SETTINGS_DEFAULTS = {
  language: null,                 // null = detect from the browser the first time
  nickname: '',                   // empty = UI shows the translated "Player"
  favoriteColor: '',              // [C1-3] favourite team colour '#rrggbb', '' = none (Settings → Game)
  keybindings: {},                // action -> list of KeyboardEvent.code, only the remapped ones
  mouse: { rotateSensitivity: 1, zoomSensitivity: 1, panSensitivity: 1, invertRotate: false, invertZoom: false, invertPan: false },
  audio: { master: 0.8, effects: 1, music: 0.6, ui: 0.8, alerts: 0.9, voice: 'female', unitVoices: true, dub: true }, // [D3] dub = campaign dubbing; [A6] ui = UI clicks; [Z1] alerts = announcements + voice, voice = 'female'|'male'|'off'
  // quality: 'full' | 'reduced' | 'custom' (always derived from `advanced`, see GRAPHICS); advanced: the individual options;
  // [GFX3] version: GRAPHICS_VERSION (a profile without it is migrated by Profile.js); the game picks the preset from the device on
  // the first run, nothing changes it by itself afterwards (only the player: the preset buttons or "Detect automatically")
  graphics: { quality: 'full', version: GRAPHICS_VERSION, advanced: { ...GRAPHICS_FULL } },
  ui: { alwaysShowHealthBars: false, alwaysShowBuildProgress: false, edgeScroll: true, autoAssist: true, noAttackEmptyMechs: false }, // noAttackEmptyMechs → setPlayerOption command (P2711-W1); autoAssist → setAutoAssist command at match start; copied to world.settings.ui by main.js; edgeScroll is read live
};

/** Mouse: base values multiplied by the sensitivity setting (OrbitControls rotateSpeed / zoomSpeed) */
export const MOUSE = {
  baseRotateSpeed: 1,
  baseZoomSpeed: 1,
  sensitivityRange: { min: 0.2, max: 3, step: 0.1 },
};

/** Graphics quality presets (src/core/Graphics.js) */
export const GRAPHICS = {
  qualities: ['full', 'medium', 'reduced'],
  presets: {
    full: { ...GRAPHICS_FULL },
    // medium = slightly lower resolution, smaller shadows, buildings animated only near the camera, fewer effects
    medium: {
      pixelRatioCap: 1.5, pixelRatioScale: 0.8, shadows: true, shadowMapSize: 1024, shadowType: 'PCFShadowMap',
      buildingDetail: 'medium', buildingShadows: true, buildingAnimations: 'near',
      maxRenderResolution: '2560x1440', fpsCap: 0, dynamicResolution: false, antialias: true, effectDensity: 'reduced',
      trackCleats: false,
    },
    // reduced = render at a lower resolution (downscale) and cheaper, smaller shadows, simple buildings without shadows,
    // no MSAA, minimal effects
    reduced: {
      pixelRatioCap: 1, pixelRatioScale: 0.6, shadows: true, shadowMapSize: 512, shadowType: 'BasicShadowMap',
      buildingDetail: 'low', buildingShadows: false, buildingAnimations: 'off',
      maxRenderResolution: '1920x1080', fpsCap: 0, dynamicResolution: false, antialias: false, effectDensity: 'minimal',
      trackCleats: false,
    },
  },
  minPixelRatio: 0.4,             // floor of the scale / cap result (pixelRatioScale × device ratio)
  // [GFX1] render resolution cap: the final pixel ratio is min(scale / cap result, sqrt(cap pixels / CSS area)), never
  // below absoluteMinPixelRatio. The cap is chosen as a usual monitor resolution (the buffer keeps the window's aspect,
  // only its pixel count is limited to width × height of the choice).
  renderResolutions: { '3840x2160': [3840, 2160], '2560x1440': [2560, 1440], '1920x1080': [1920, 1080], '1280x720': [1280, 720] },
  pixelsPerMpx: 1e6,              // only for the antialiasAuto.maxMpx comparison
  absoluteMinPixelRatio: 0.25,
  // [GFX1] MSAA is switched off by itself when the render buffer is already dense / large enough (checked when the
  // renderer is created: WebGL decides antialiasing only at context creation)
  antialiasAuto: { maxPixelRatio: 1.5, maxMpx: 6 },
  // [GFX1] WebGLRenderer powerPreference of every renderer (rendererOptions in Graphics.js)
  powerPreference: 'high-performance',
  // [GFX1] FPS cap (frame gate, Graphics.js): a frame may come this early and still be drawn (rAF timestamps jitter);
  // the long-run rate never exceeds the cap (the next frame time advances by a whole interval per drawn frame)
  frameGate: { toleranceMs: 2, msPerSecond: 1000 },
  // [GFX1] multiplier of effect counts (particles, stars, asteroids, debris, smoke…) per effectDensity choice
  effectDensityScale: { full: 1, reduced: 0.5, minimal: 0.2 },
  // [HM4] campaign hero figures (src/units/hero/HeroFigure.js), keyed by the effectDensity choice (full / reduced / minimal = the
  // three graphics presets): ponytail = procedural hair spring on / off; the animation mixer of a hero farther from the camera
  // than farDistance (world units) steps every farInterval-th tick, one outside the view every offscreenInterval-th (the time
  // accumulates, nothing is lost; 1 = every tick). Visual only.
  heroDetail: {
    full: { ponytail: true, farDistance: 260, farInterval: 1, offscreenInterval: 2 },
    reduced: { ponytail: true, farDistance: 200, farInterval: 2, offscreenInterval: 4 },
    minimal: { ponytail: false, farDistance: 140, farInterval: 3, offscreenInterval: 6 },
  },
  // [GFX1] building auto LOD under an FPS cap: the frame-time thresholds grow to at least cap interval × factor
  // (otherwise a 30 FPS cap reads as "slow" and walks the level down, and never up)
  fpsCapLod: { degradeFactor: 1.25, upgradeFactor: 1.05 },
  // [GFX3] graphics settings migration (Profile.js normalizeGraphics): a saved profile without settings.graphics.version
  // (released GFX1, development GFX2) has these fpsCap values converted to 0 (Unlimited; 60 was the GFX1 default of every preset,
  // 'auto' the GFX2 one), its dynamicResolution switched off and the GFX2 flag `auto` dropped
  settingsVersion: GRAPHICS_VERSION,
  legacyFpsCaps: [60, 'auto'],
  // [GFX2] device class from the WebGL renderer name (WEBGL_debug_renderer_info), regex sources joined by '|', case
  // insensitive; the first class in `order` that matches wins; no name / no match = 'unknown'
  deviceClasses: {
    order: ['software', 'discrete', 'integrated'],
    unknown: 'unknown',
    patterns: {
      software: ['swiftshader', 'llvmpipe', 'softpipe', 'software', 'microsoft basic render'],
      discrete: ['nvidia', 'geforce', 'rtx', 'gtx', 'quadro', 'radeon rx (?!vega\\s*(3|6|7|8|10|11)\\b)', 'radeon pro', 'arc\\s*[ab]\\d{3}'],
      integrated: ['intel', 'uhd', 'iris', 'hd graphics', 'vega\\s*(3|6|7|8|10|11)\\b', 'radeon\\(tm\\) graphics', 'radeon\\s+\\d{3}m',
        'apple', 'adreno', 'mali', 'powervr', 'videocore'],
    },
  },
  // [GFX2] preset picked from the device on the first run (an instant guess until the graphics test runs): by class; a mobile
  // device takes `mobile` whatever its GPU is
  autoPreset: { software: 'reduced', integrated: 'medium', discrete: 'full', unknown: 'full', mobile: 'reduced' },
  // [GFX2] dynamic resolution (regulator in GraphicsAuto.js, only when the player switches the option on in Advanced – off in every
  // preset; it changes the resolution only, never the preset): `steps` = render scale multipliers, first = 1 (full). The target
  // is the LONGER of the FPS cap interval and 1000 / targetFps ([GFX3] 60: a cap above that cannot be asked for; without a
  // cap 60 FPS). The frame time of the main loop (EMA, `smoothing`) above target × slowFactor for slowSeconds →
  // one step down. Up: the slower EMA (`fastSmoothing`, a hitch hardly moves it) below target × fastFactor for upSeconds →
  // one step up (a trial). A step down within trialFailSeconds after a step up means the trial failed: the next wait is
  // multiplied by upBackoff (at most upMaxSeconds); the wait returns to upSeconds only after upResetSeconds without a step.
  // Intervals above maxFrameMs are no measurement (hitch / hidden tab); above loadGapMs the grace period starts again; no step
  // during the first graceSeconds of measured time. "Lowering does not help" guard: stepCheckSeconds after a step down the
  // frame time must have improved by minGain (a share, 0.08 = 8 %), else the step is undone and further steps down wait
  // ineffectiveBackoffSeconds (× ineffectiveBackoffGrow each repeat, at most ineffectiveMaxSeconds) – the slowness is not the
  // resolution (CPU). The verdict waits until the EMA has verdictSamples samples since its last reset (a reset right before the
  // end would judge by one frame). A check that is interrupted (restart, regulation switched off, a changed setting) puts the
  // step back where the descent began, no hold. Resolution reacts before the building LOD (BUILDING_LOD.auto: 3 s, 30 ms).
  dynamicResolution: {
    targetFps: 60,
    steps: [1, 0.85, 0.7, 0.55],
    slowFactor: 1.2, fastFactor: 1.1, smoothing: 0.08, fastSmoothing: 0.02, slowSeconds: 2.5, upSeconds: 20,
    // upResetSeconds must stay above upMaxSeconds, otherwise the reset shortens the wait before the longest one is reached
    trialFailSeconds: 45, upResetSeconds: 900, upBackoff: 2, upMaxSeconds: 600,
    maxFrameMs: 250, loadGapMs: 2000, graceSeconds: 6,
    stepCheckSeconds: 5, minGain: 0.08, ineffectiveBackoffSeconds: 300, ineffectiveBackoffGrow: 2, ineffectiveMaxSeconds: 1800,
    verdictSamples: 60,
  },
  // [GFX3] graphics test ("Detect automatically": src/core/GraphicsBenchmark.js = run + evaluation, src/game/BenchmarkScene.js =
  // the scene, src/ui/BenchmarkUi.js = panel / dialogs). Every preset (GRAPHICS.qualities order, the best first) is one page load
  // with the same fixed battle; the first preset that passes is the result, none passing = the last one + a warning.
  // sessionKey = sessionStorage state (survives the reloads of the test only). One run = monitor calibration (calibrationFrames
  // intervals of the menu loop, the median = monitor period; the target is the longer of 1000 / targetFps and the period),
  // loading, warmupSeconds (not measured), measureSeconds. FPS limit 0 during the run. Passes when at least passShare of the
  // frame intervals are ≤ target × tolerance (and at least minFrames were drawn). Shown: average FPS and the FPS of the worst
  // lowShare of the frames. An interval above hiddenGapMs while measuring = a hidden tab: the test is aborted ('hidden'); while
  // warming up it only restarts the warm-up (a stall of the page load). maxFps = the most frames per second the frame time
  // array can hold (more are not recorded).
  benchmark: {
    sessionKey: 'steelMen.graphicsBenchmark',
    targetFps: 60, calibrationFrames: 60, warmupSeconds: 3, measureSeconds: 8,
    passShare: 0.95, tolerance: 1.15, lowShare: 0.01, minFrames: 10, hiddenGapMs: 1500, maxFps: 1000,
    panelUpdateMs: 250,        // the panel text is rewritten at most this often (no DOM work per frame)
    loadTimeoutSeconds: 60,    // the load phase (scene loading) longer than this aborts the test ('error')
    blurGraceMs: 500,          // lost window focus cancels the test only when it stays lost this long (a hidden tab at once)
    // The scene: a 2-player map, the first two factions of the data (raceIndexes into the race list), no fog of war. armySize
    // robots with a crew per side (loadouts cycle through LOADOUT.player), columns × (columnSpacing, rowSpacing) = the formation
    // (a robot is 20–30 units high: no overlap at the spawn); the armies start engageGap units between the front ranks (at most
    // the distance of the two starts) on the line between the two start positions and attack-move at each other, so the fight
    // begins during the warm-up / measurement (the crews board first, ~1.5 s; the attack orders are queued by go() for the tick
    // after that: orderMarginTicks; first shots ~3 s after go() with the 100 gap and weapon ranges of 55–90). cameraPath = a slow looping orbit like the player's view: each point looks at
    // [along, across] (units from the battle centre, along = from team 0 towards team 1) at lookHeight from azimuthDeg
    // (0 = from the team 0 side, 90 = from the side) at distance and elevationDeg; cycleSeconds for the whole loop. Higher and
    // farther than the start view of a match (distance 80, elevation 20.5°): both armies and the terrain around them in view,
    // like a player zoomed out over a big battle (OrbitControls allow up to 400).
    scene: {
      mapId: 'Map2_01', seed: 42, playerCount: 2, raceIndexes: [0, 1], fogOfWar: 'off',
      armySize: 14, columns: 5, columnSpacing: 30, rowSpacing: 36, engageGap: 100,
      orderMarginTicks: 2,   // the attack orders run this many ticks after the longest crew boarding ends (go() queues them)
      cameraPath: {
        cycleSeconds: 24, lookHeight: 12,
        points: [
          { look: [-10, 0], azimuthDeg: 0, distance: 190, elevationDeg: 42 },
          { look: [0, 0], azimuthDeg: 45, distance: 220, elevationDeg: 48 },
          { look: [10, 0], azimuthDeg: 100, distance: 190, elevationDeg: 42 },
          { look: [0, 0], azimuthDeg: 170, distance: 220, elevationDeg: 48 },
          { look: [-5, 0], azimuthDeg: 250, distance: 190, elevationDeg: 42 },
          { look: [0, 0], azimuthDeg: 310, distance: 220, elevationDeg: 48 },
        ],
      },
    },
  },
  customQuality: 'custom',  // quality id shown when the advanced options match no preset (not selectable)
  // Advanced options (Settings → Graphics → Advanced). Order = display order; `values` = allowed choices (select box),
  // type 'boolean' = checkbox. i18n: `settings.graphics.adv.<key>`, choice labels `settings.graphics.adv.<key>.<value>`.
  advanced: {
    pixelRatioScale: { values: [1, 0.8, 0.6, 0.5, 0.4], percent: true },   // render resolution scale (× device pixel ratio)
    pixelRatioCap: { values: [2, 1.5, 1] },                                // max device pixel ratio used
    shadows: { type: 'boolean' },
    shadowMapSize: { values: [2048, 1024, 512] },
    shadowType: { values: ['PCFSoftShadowMap', 'PCFShadowMap', 'BasicShadowMap'] },
    // procedural buildings (see BUILDING_LOD): detail level by camera distance; auto = follows the frame time
    buildingDetail: { values: ['high', 'medium', 'low', 'auto'] },
    buildingShadows: { type: 'boolean' },                                  // buildings cast shadows
    buildingAnimations: { values: ['full', 'near', 'off'] },               // animated parts + glow meshes: LOD0 range full / reduced / none
    // [GFX1] render resolution cap as a monitor resolution (keys of renderResolutions)
    maxRenderResolution: { values: ['3840x2160', '2560x1440', '1920x1080', '1280x720'] },
    fpsCap: { values: [0, 30, 60, 120] },                                  // 0 = Unlimited (the default)
    dynamicResolution: { type: 'boolean' },                                // [GFX2] pixelRatioScale becomes the upper bound; [GFX3] off by default
    antialias: { type: 'boolean', reload: true },                          // reload: takes effect when a renderer is created
    effectDensity: { values: ['full', 'reduced', 'minimal'] },
    trackCleats: { type: 'boolean' },                                      // [MD1] moving track cleats of near tanks (LOD0)
  },
};
// [GFX3] the main-menu offer of the graphics test was dealt with (Run or Later both set it; the Settings button stays); kept
// beside `graphics` on purpose so a Settings draft never overwrites it (SettingsDraft skips this key)
SETTINGS_DEFAULTS.graphicsTest = { offered: false };

/** Remappable actions shown in Settings → Controls (order = display order). Camera keys are fixed to camera actions. */
// Categories = vertical tabs of Settings → Controls (order = tab order; i18n key `settings.controls.<id>`).
// Only the 'camera' category is a camera action (may use WASD / arrows); everything else is "command" for validation.
export const KEY_CATEGORIES = [
  { id: 'camera', actions: ['cameraForward', 'cameraBack', 'cameraLeft', 'cameraRight'] },
  { id: 'commands', actions: ['eject', 'dropLeft', 'dropRight', 'attackMove', 'guard', 'patrol', 'cancel', 'move', 'stop', 'deleteUnit', 'stanceRanged', 'stanceMelee',
    'behaviourAggressive', 'behaviourDefensive', 'behaviourPassive', 'repair', 'formation', 'wallGate'] },
  { id: 'general', actions: ['rotateBuilding', 'idleCrew', 'idleBuilder', 'idleDrill', 'fullscreen', 'diplomacy', 'stockWindow', 'chat', 'perfPanel', 'skipDialog', 'jumpToAlert'] }, // [K2] skipDialog, [Z1] jumpToAlert
];
export const KEY_ACTIONS = {
  camera: KEY_CATEGORIES.find((c) => c.id === 'camera').actions,
  commands: KEY_CATEGORIES.filter((c) => c.id !== 'camera').flatMap((c) => c.actions),
};
// Keys reserved for the camera: never allowed on command actions (WASD + arrows)
export const CAMERA_RESERVED_KEYS = ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'];
// Keys that cannot be bound at all (browser / control group keys are also protected via collision check)
export const FORBIDDEN_KEYS = ['F5', 'F11', 'F12', 'Tab', 'MetaLeft', 'MetaRight', 'ContextMenu'];

/** Colour check for two players (Settings / New game): colours closer than this are refused. */
export const COLOR_SIMILARITY = {
  // Distance in CIE Lab (ΔE76): ~2 = barely noticeable, ~10 = clearly different at a glance, 35+ = unmistakable
  minDeltaE: 28,
};

/** Hover highlight of units, buildings and wrecks (src/core/Highlight.js, MechPart.js): emissive glow */
export const HIGHLIGHT = {
  color: 0xffaa00,
  intensity: 0.15, // 0 = none, 1 = full emissive colour
};

/**
 * [A6] Sound engine (src/audio/Sound.js + Synth.js, docs/notes/a6-audio-engine.md). Sounds are synthesized with WebAudio
 * from data/sounds.json (event table, synth patches, weapon -> event map); any event can be switched to a file there.
 * Audio only: nothing here may influence the simulation.
 */
export const AUDIO = {
  dataUrl: './data/sounds.json', // event table + patches + weapon map
  basePath: 'sounds/',           // file events / music: paths are relative to this
  maxDistance: 250,              // units – positional sounds farther from the listener are skipped (no nodes created)
  falloffExponent: 1.5,          // gain = (1 - d / maxDistance) ^ exponent
  panWidth: 0.6,                 // stereo pan at max distance straight to the side (0 = no panning)
  panMin: 0.03,                  // |pan| below this creates no StereoPanner node
  // weaponSoundEvent() fallback for weapons missing from data/sounds.json → weapons (events by weapon data)
  weaponFallback: {
    melee: 'meleeHit', area: 'shotPulse', artillery: 'shotArtillery', flame: 'shotFlame', energyProjectile: 'shotPlasma',
    energy: 'shotLaser', rocket: 'shotRocket', projectile: 'shotCannon', gatling: 'shotGatling', hitscan: 'shotRifle',
  },
  rocketShapes: ['missile', 'rocket'],  // projectileShape values that sound like a rocket
  flameEffects: ['burn'],               // weapon effect types that sound like fire
  flameIdPart: 'flame',                 // weapon ids containing this sound like fire
  gatlingMinBurst: 6,                   // hitscan weapons with burst >= this (or any spread) sound like a gatling
  // Mix / limits (audio time = AudioContext.currentTime, never simulation time)
  maxVoices: 24,                 // simultaneous event sounds; when full the quietest × lowest priority voice is stolen
  defaultMaxPerEvent: 4,         // per event, unless the event sets maxPerEvent
  defaultMinIntervalMs: 40,      // repeats of one event inside this window merge into the running voice
  mergeGainBoost: 1.12,          // merged repeat: gain × this on the running voice …
  mergeMaxBoost: 1.6,            // … up to this total
  minAudibleGain: 0.005,         // effective gain below this = skipped
  stealFadeSec: 0.025,           // fade-out of a stolen voice
  envFloor: 0.0001,              // exponential ramps cannot reach 0: they go to this
  stopTailSec: 0.03,             // sources stop this long after their envelope ends
  defaultPitchVar: 0.04,         // per-play random pitch variation (±fraction) when the patch does not set pitchVar
  defaultGainVar: 0.08,          // per-play random gain variation (±fraction)
  maxLayers: 3,                  // layers per patch (more are ignored)
  defaultCategory: 'effects',    // event without category
  // Noise buffers (generated once per AudioContext)
  noiseSeconds: 1,
  crunchHoldSamples: 6,          // 'crunch' noise = sample & hold every N samples (8-bit style)
  pulseHarmonics: 48,            // harmonics of the pulse25 / pulse12 PeriodicWaves
  // Master limiter (keeps a big battle from clipping)
  compressor: { threshold: -14, knee: 8, ratio: 6, attack: 0.003, release: 0.2 },
  musicTracks: { menu: '', game: '' }, // track -> file under basePath; empty = no music (planned: music/menu.ogg, music/game.ogg)
  // [Z1] files: decoding / per-file processing (start, end, fadeOut … come from the event data)
  categories: ['effects', 'ui', 'alerts'],      // buses an event may use (music has its own API)
  absoluteUrl: /^(?:[a-z]+:|\/|\.\.?\/)/i,       // file paths matching this are used as they are (not under basePath)
  decodeSampleRate: 48000,                       // OfflineAudioContext used to decode before the first user gesture
  defaultRate: 1,                                // file playbackRate when the event sets no rate
  maxVoiceNodes: 7,                              // inserted nodes per voice, worst case: fade, radio hp + lp + shaper, fog low-pass, panner, radio hiss gain
  // [Z1] radio / walkie-talkie voice: an event with "radio": true uses preset 'default', "radio": "name" a named one
  radioPresets: {
    default: {
      highpassHz: 300, lowpassHz: 3400, q: 0.7, // band-pass of a radio voice
      drive: 2.2,                    // soft clipping amount of the WaveShaper (0 = clean)
      noiseGain: 0.025,              // hiss under the voice (white noise through the same band-pass)
      clickEvent: 'radioClick',      // sound event before and after the voice (squelch); '' = none
      leadSec: 0.09,                 // the voice starts this long after the opening click
      tailSec: 0.03,                 // the closing click this long after the voice ends
    },
  },
  shaperSamples: 1024,                           // WaveShaper curve length (built once per preset)
  // [Z1] announcement voices: settings.audio.voice picks the speaker; file = voicePath with {voice} and {id} replaced
  voices: ['female', 'male'],                    // speakers with files (settings value 'off' = earcon only)
  voiceOff: 'off',
  voicePath: 'voice/{voice}/{id}.mp3',           // under basePath (MP3 48 kbps, WAV masters in sounds-src/voice)
  voiceEvent: { category: 'alerts', radio: true, gain: 1, priority: 10, maxPerEvent: 1, minIntervalMs: 0 }, // defaults; data voices{} overrides
  // [Z4] impact / melee sound by weapon data (Sound.impactSoundEvent / meleeSoundEvent, used by Combat.js / Effects.js)
  impactEvents: { metal: 'impactMetal', ground: 'impactGround', energy: 'impactEnergy' },
  meleeEvents: { slash: 'meleeSlash', crush: 'meleeCrush' },
  meleeSlash: {                                  // melee weapons that cut (the rest crush)
    ids: ['bladeFist', 'katana', 'laserSword', 'alienClaw', 'multiClaw', 'rotaryBlade', 'axe'],
    idParts: ['blade', 'sword', 'claw', 'katana', 'axe', 'saw', 'whip', 'spear'], // [NM3] whip, spear
  },
  // [Z4] crew responses (CrewVoice.js); lines, speakers, cooldowns and file pattern are in data/sounds.json → crew
  // [Z5] unit sounds (UnitSounds.js); caps, thresholds and event names are in data/sounds.json → unitSounds
  unitSoundSlots: 8,               // pooled engine loops / step timers (data maxEngines / steps.maxMechs are capped by this)
  unitSoundDefaultHz: 10,          // scans per second when the data sets no updateHz
  unitStepStartJitter: 0.25,       // s – random delay of a mech's first step
  crewPath: 'voice/crew/{speaker}/{line}_{n}.mp3', // under basePath
  crewEvent: { category: 'alerts', radio: true, gain: 0.9, priority: 9, maxPerEvent: 1, minIntervalMs: 0 }, // data crew.event overrides
  // [Z1] fog of war (setAudibilityTest): positional sounds at points the local player cannot see
  fog: { gain: 0.5, lowpassHz: 900 },            // ~-6 dB and muffled
  // [Z1] announcements (Announcer.js; classes, cooldowns, earcons and voices are in data/sounds.json → announcements)
  announcer: {
    maxQueue: 3,                   // waiting announcements (one plays at a time)
    voiceGapSec: 0.06,             // pause between the earcon and the voice
    gapSec: 0.25,                  // pause between two announcements
    duckGain: 0.35,                // effects bus × this while an announcement plays (~-9 dB); a class may set duckGain
    duckAttackSec: 0.08,           // ramp down
    duckReleaseSec: 0.45,          // ramp back up after the announcement
    minDurationSec: 0.3,           // an announcement that played nothing (audio locked) still blocks the queue this long
  },
  // [Z1] loops (Loops.js): engines, mining, construction … (hooks in phase Z5)
  maxLoops: 8,                     // audible loops at once (the nearest / loudest win)
  maxLoopHandles: 96,              // loops that may exist (audible or not)
  loopFadeInSec: 0.25,
  loopFadeOutSec: 0.35,
  loopUpdateSec: 0.2,              // real seconds between two re-rankings / gain updates (updateLoops)
  loopGainSmoothSec: 0.12,         // time constant of a loop's gain / pan changes
};

/**
 * [D3] Campaign dubbing (src/audio/CampaignVoice.js, docs/audio/DUB-PLAN.md) + the missing-sound corner notice (src/ui/DevNotice.js).
 * Files: AUDIO.basePath + root + <campaign>/<mission>/<line id> + ext (the extension changes with the final format: only here).
 */
export const DUB = {
  root: 'dub/',                               // under AUDIO.basePath
  ext: '.mp3',                                // file extension of a line (MP3 48 kbps, WAV masters in sounds-src/dub)
  indexFile: 'index.json',                    // per campaign: { MISSION: { lineId: seconds, briefing: { female, male } } }
  briefingName: 'briefing_{voice}',           // narrator file of a briefing ({voice} = settings.audio.voice)
  briefingKey: 'briefing',                    // key of the briefing durations in the index
  voicesFile: 'voices.json',                  // next to the campaign data (SCENARIO.campaignsUrl)
  filterClean: 'clean',                       // voices.json filter without a radio
  filterRadio: 'radio',                       // voices.json filter = the default radio preset
  event: { category: 'alerts', gain: 1, priority: 10, maxPerEvent: 1, minIntervalMs: 0, pitchVar: 0, gainVar: 0 }, // base of a line event
  duckGain: 0.35,                             // effects bus × this while a line plays
  queueGapSec: 0.35,                          // pause between two briefing lines
  notice: {                                   // DevNotice: deliberately NOT in the game style – plain system look
    maxLines: 5,                              // listed files, the rest is "+N more"
    hideSec: 8,                               // disappears this long after the last report
    zIndex: 100000,
    style: 'position:fixed;left:8px;bottom:8px;max-width:min(560px,92vw);padding:6px 8px;background:#555;color:#fff;'
      + 'font:12px/1.35 Consolas,"Courier New",monospace;border:1px solid #999;white-space:pre-wrap;word-break:break-all;'
      + 'pointer-events:none;',
    prefix: 'Missing sound: ',                // technical text, not translated on purpose
    more: '+{n} more',
  },
};

/**
 * [A6] Where game / UI events trigger Sound.play (src/audio/GameSounds.js, UiSounds.js, Effects.js, EconomyAlerts.js,
 * BuildMenu.js). Everything here is presentation only – never read by the simulation.
 */
export const SOUND_HOOKS = {
  // GameSounds: local-team announcements found by polling the world (read only)
  pollIntervalSec: 0.25,       // real seconds between two looks at the world (construction finished, HP lost)
  attackMinHpLoss: 1,         // HP a local unit / building must lose between two polls to count as attacked
  silentTickGap: 15,           // more sim ticks than this between two polls (hidden tab, fast-forward): changes are taken silently
  productionEvents: {          // Production item kind -> announcement of the local team (kinds not listed: silent)
    vehicle: 'vehicleReady', crew: 'crewReady', mech: 'mechReady', research: 'researchComplete', analysis: 'researchComplete', // [Z4] split unitReady
  },
  // [Z4] GameSounds announcements / sounds found by polling (presentation only)
  lostCrew: 'crewLost', lostBuilding: 'buildingLost', lostUnit: 'unitLost',
  superweaponReadyState: 'ready',          // structure.superweapon.state that announces superweaponReady
  // [SW1-W2] GameSounds: sounds of the superweapon events 'launch' / 'descent' / 'impact' (events of data/sounds.json).
  // impact: weapon id -> list of [event, delay s] played together at the impact point; 'default' for ids not listed.
  superweapon: {
    liveTickGap: 45,                       // more sim ticks than this since the last poll (replay, hidden tab, fast-forward): silent
    launch: 'superweaponLaunch',           // heard only when the launching building is seen by the local player (own / allied: always)
    descent: 'superweaponFall',            // the warhead drops towards the target (position = impact point, from the moment it appears)
    impact: {
      default: [['superweaponBlast', 0], ['superweaponBoom', 0], ['superweaponRumble', 0.5]],
      bombIon: [['superweaponBlast', 0], ['superweaponBoom', 0], ['superweaponZap', 0.15], ['superweaponRumble', 0.7]],
      bombNuclear: [['superweaponBlast', 0], ['superweaponBoom', 0], ['superweaponRumble', 0.45], ['superweaponRumble', 1.6]],
      bombPlasma: [['superweaponPlasma', 0], ['superweaponBlast', 1.15], ['superweaponBoom', 1.15], ['superweaponRumble', 1.7]],
      bombFusion: [['superweaponPulse', 0], ['superweaponBlast', 2.6], ['superweaponBoom', 2.6], ['superweaponRumble', 3.1]],
    },
  },
  objectiveEvents: { active: 'objectiveNew', done: 'objectiveDone', failed: 'objectiveFailed' }, // campaign objective state -> announcement
  openSound: 'uiOpen',                    // a window opens (Settings; stock / diplomacy: see docs/notes/z4-audio-hooks.md)
  allySignal: 'allySignal',               // Pings: announcement of a received ally ping (own ping: PING.sound)
  jumpSound: 'jumpJet',                   // a visible mech took off (inFlight false → true)
  cloakSound: 'cloakOn',                   // a visible / own unit cloaked or uncloaked
  // [Z4] BuildMenu: refusal sounds by reason, confirmed placement
  queueFullSound: 'queueFull',
  buildInvalidSound: 'buildInvalid',
  buildPlaceSound: 'buildPlace',
  // [Z4] CommandInput: selection / order sounds (crew responses: CrewVoice)
  selectSound: 'select',
  orderSound: 'orderAck',
  attackOrders: ['attack', 'attackMove'],  // submitted command types that make an order an "attack" response
  moveOrders: ['move', 'guard', 'patrol', 'board', 'helpBuild', 'harvest', 'salvage', 'deliver', 'repairUnit', 'collect', 'enterBay', 'joinBay'],
  // Effects.burst: sound of an explosion without an explicit `sound` option, by its size multiplier
  burstLargeSize: 1.5,         // size >= this = explosionLarge, smaller = explosionSmall
  // UiSounds: delegated document listeners
  clickSelector: 'button, .menu-btn, [role="button"]',
  ignoreSelector: ':disabled, .empty, [aria-disabled="true"]',
  hoverThrottleMs: 90,         // at most one hover sound per this many ms
  // [Z1] announcement cooldowns (attack 25 s, lowPower 20 s …) moved to data/sounds.json → announcements[id].cooldownMs
  // Refusal notices (BuildMenu.notify): sound of a refusal, and of a refusal for missing resources
  refusalSound: 'uiError',
  fundsSound: 'lowFunds',
};

// --- [C1-objMarker] campaign objective markers: world pin + minimap mark (src/ui/campaign/ObjectiveMarkers.js, Minimap.setMarkers) ---
export const OBJECTIVE_MARKER = {
  colors: { main: '#ffd23f', side: '#5ad1ff', bonus: '#b6f06a' }, // by objective kind
  fallbackColor: '#ffd23f',
  worldHeight: 9,            // hover height of the pin tip above the ground (world units)
  worldSize: 2.6,            // pin radius
  ringRadius: 5,             // ground ring radius
  ringWidth: 0.5,            // ground ring thickness
  bobAmplitude: 0.8,         // up / down motion of the pin
  bobSpeed: 2.2,             // rad/s
  spinSpeed: 1.2,            // rad/s
  opacity: 0.9,
  minimapRadius: 5,          // diamond half-size on the minimap (px at MINIMAP.size, scaled like the other marks)
  minimapRingRadius: 9,      // pulsing ring around it
  minimapPulseSpeed: 3,      // rad/s of the ring pulse
  minimapLineWidth: 2,
};
// --- [C1-objMarker] end ---

// --- [UPR2b] tutorial highlights (src/ui/tutorialHighlight.js, OptionGrid cells, src/ui/campaign/TutorialMarkers.js) ---
export const TUTORIAL_FX = {
  color: '#ffd23f',            // ring, minimap dot, arrow
  pulseMinEffectScale: 0.5,    // GRAPHICS effectDensityScale at or above this = pulsing; below (minimal density) = static frame, no animation
  staticClass: 'tut-static',   // class on <html> while pulsing is off (hud.css has no animation then)
  pulseClass: 'tut-pulse',     // highlighted menu cell
  dimClass: 'tut-dim',         // the other cells while a highlight is active
  tabClass: 'tut-tab',         // category tab that leads to a highlighted item
  // world rings
  unitRingRadius: 4.5,         // ring under a highlighted unit (world units)
  ringInnerRatio: 0.84,        // inner / outer radius of every ring (thickness = 1 - ratio)
  ringSegments: 40,
  ringLift: 0.35,              // height above the terrain at the ring centre
  ringOpacity: 0.9,
  ringDepthTest: false,        // the ring is also seen behind relief / buildings
  ringRenderOrder: 5,
  pulseSpeed: 4,               // rad/s
  pulseScale: 0.18,            // ring grows by this share at the top of the pulse
  pulseOpacityDrop: 0.45,      // opacity falls by this share at the top of the pulse
  pointDefaultRadius: 8,       // setPoint without r
  // minimap dot (DOM, inside #minimap: Minimap.setMarkers belongs to ObjectiveMarkers)
  minimapDotPx: 10,
  minimapZIndex: 2,
  // edge arrow (DOM) towards a target outside the view
  arrowSizePx: 34,             // base px, multiplied by --hud-scale
  arrowMarginPx: 56,           // distance of the arrow centre from the window edge (base px, × --hud-scale)
  arrowMarginBottomPx: 200,    // bottom edge: the HUD panels cover it (base px, × --hud-scale)
  arrowZIndex: 4,              // above #hud-root (3), under the campaign layer (5)
  arrowMovePx: 0.5,            // the arrow is moved only when it shifted more than this
  arrowOffscreenZ: 1,          // NDC z above this = behind the camera
  // menu cell highlight (hud.css): ring colour, dim of the other cells
  dimOpacity: 0.55,
  pulseSeconds: 1.1,           // CSS animation period of the cell / tab / arrow
  arrowBehindPenalty: 1000,    // a target behind the camera counts as this much further (screen-distance², "nearest out of view")
  // [UPR2e-P3] setPoints / setZones / setEntities (TutorialMarkers.js)
  pointMax: 8,                 // setPoints keeps at most this many points
  zoneMax: 4,                  // setZones keeps at most this many zones
  zoneSegmentsPerSide: 20,     // the zone outline follows the terrain: vertices per side of the rectangle
  zoneBandRatio: 0.02,         // outline thickness = longer side × this, clamped to zoneBandMin..zoneBandMax (world units)
  zoneBandMin: 1.2,
  zoneBandMax: 3,
  zoneBandMaxShare: 0.25,      // ...and at most this share of the shorter side (tiny zones)
  zoneLift: 0.3,               // outline height above the terrain
  zoneMinimapBorderPx: 2,      // zone rectangle on the minimap (base px, × --hud-scale)
  zoneMinimapFillPercent: 12,  // its fill: share of the tutorial colour
  entityMax: 24,               // setEntities highlights at most this many live units / buildings
  entityRefreshSeconds: 0.5,   // tag / entity references are resolved again this often (units appear / die)
  entityFallbackHalf: 3,       // half size of an entity without footprint and radius (world units)
  entityOutlineMinHalf: 6,     // footprint half side from this size: outline of the footprint; smaller: ring
  entityOutlineMax: 8,         // outlines at once (instanced bars, 4 per outline); more entities get a big ring
  entityOutlineWidth: 1.2,     // outline thickness (world units)
  entityOutlinePad: 1.5,       // outline distance from the footprint edge
  entityOutlinePulse: 1,       // the outline moves outwards by this much at the top of the pulse
  entityRingScale: 1.4,        // ring radius = entity half size × this (at least unitRingRadius)
  entityRingMax: 14,           // ...and at most this
};
// --- [UPR2b] end ---

// --- [C1-hudColor] HUD / radar colour from the player's chosen colour (src/ui/playerUiColor.js) ---
export const HUD_COLOR = {
  minLightness: 0.52,        // primary is lightened to at least this HSL lightness (dark / black player colours stay readable)
  maxLightness: 0.78,        // ...and darkened to at most this (white player colours)
  minSaturation: 0.30,       // grey / white colours get this much saturation so the frame artwork still shows a tint
  maxSaturation: 0.95,       // extreme saturation is calmed to this
  accentLightnessAdd: 0.16,  // accent = primary, lighter by this (HSL lightness, clamped to accentMaxLightness)
  accentMaxLightness: 0.85,
  accentHueShift: 0,         // degrees added to the primary hue for the accent (0 = same hue)
  neonLightness: 0.60,       // neon edges: same hue, this lightness (clamped by min/max above) and primary saturation
  panelSaturation: 0.38,     // steel panel tint: primary hue with this saturation (scaled by primary saturation)
  panelTopLightness: 0.17,
  panelBottomLightness: 0.10,
  panelAlpha: 0.93,
  frameBaseHue: 206,         // hue (deg) of the blue frame artwork (#3ea6ff); the frame filter rotates it onto the player hue
  frameSaturate: 1.4,        // saturate() part of the frame filter
  // [C2-2] neutral grey (docs/roadmap/c2-ui-frame.md ch. 6): colours with saturation below the threshold get no hue at all –
  // grayscale frame filter, light grey neon / accent, untinted panels. The numbers are estimates, tuned by eye later.
  neutralSaturation: 0.12,   // HSL saturation below this = grey / black / white player colour
  neutralBrightnessBase: 1.35,   // brightness() of the frame filter = base + light × player lightness (black ≈ base: lines stay light)
  neutralBrightnessLight: 0.45,
  neutralContrast: 1.1,      // contrast() part of the neutral frame filter
  neutralNeonLightness: 0.88,     // neon (HSL lightness, saturation 0): light grey for a mid grey player …
  neutralNeonLightnessDark: 0.95, // … and almost white for a black one (blended by darkness of the player colour)
  neutralAccentLightnessAdd: 0.10,
  neutralPanelAlpha: 0.93,
};
// --- [C1-hudColor] end ---

// --- [C2-2] HUD cell labels (src/ui/OptionGrid.js): soft hyphens for long words that have none in i18n ---
export const HUD_LABEL = {
  hyphenMinWord: 8,          // words (letters) at least this long may get soft hyphens
  hyphenMinPiece: 3,         // no piece shorter than this on either side of a hyphen
  fitMinScale: 0.78,         // [UX1] (11 px base → never below ~8.6 px; long names get i18n .short) a label that does not fit shrinks to at least this share of its font size (OptionGrid)
  fitStepPx: 0.5,            // [UX1] shrink step
  maxLabelShare: 0.62,       // [UX1] a 3-line label may take at most this share of the cell height
  maxLabelShareLast: 0.85,   // [UX1] same, last resort when 3 lines do not fit the normal share even at the smallest size
  lineRatio: 1.05,           // [UX1] line-height ratio of a label when the browser reports none
  fitSlackPx: 1,             // [UX1] extra px a label must fit with, on top of 1 px padding used while measuring (sub-pixel overflow)
  bigIconOneLineBelowScale: 0.75, // [ux1-big-icons] cells with a 3D icon whose scale (cell height / cellBasePx) is below this get a ONE-line label (full → .short → emergency size → ellipsis)
  fitVarIcon: '--hud-lbl-fs-icon',   // [ux1-big-icons] CSS variable (on the grid root): common label font size of cells with a 3D icon (hud.css)
  fitVarPlain: '--hud-lbl-fs',       // [ux1-big-icons] same for the other cells (SVG commands, letters)
  oneLineHeightRatio: 1.1,   // [ux1-big-icons] line-height of the one-line label (hud.css) for its min-height computed from the floor size
  cellBasePx: 60,          // [ux1-big-icons] base height of a grid cell (= 60 × --hud-u in hud.css)
  fitEmergencyScale: 0.68,   // [UX1] a label that fits neither full nor short may go down to this share of its font size (~7.5 px), then an ellipsis
  vowels: 'aeiouyáéíóúůýěöüäAEIOUYÁÉÍÓÚŮÝĚÖÜÄ',
  letters: 'a-zA-ZáéíóúůýěčďňřšťžÁÉÍÓÚŮÝĚČĎŇŘŠŤŽöüäÖÜÄ',
};
// --- [C2-2] end ---

/**
 * [UX1] "Industrial marking" of the HUD (docs/notes/ux1-industrial.md). Pure decoration, never gameplay data, not translated.
 * Each switch removes its element completely (the code / number / label is not rendered at all).
 * Typography (capitals, narrow face) and the yellow-black hazard stripes of dangerous actions live in CSS (--hud-hazard in hud.css).
 */
export const HUD_MARKINGS = {
  codes: true,               // plate code at the right end of a panel heading (e.g. "SEL · 01")
  slotNumbers: true,         // 01–16 in the top left corner of grid cells
  resourceLabels: true,      // small capital label above the numbers of the top bar (hidden by CSS in compact / tiny HUD)
  slotDigits: 2,             // slot numbers are zero padded to this width
  codeSeparator: ' · ',
  // heading code prefix per panel; the number after it is the count of cells (grid) or a fixed serial (CODE_SERIAL)
  prefix: { grid: 'BLD', queue: 'QUE', selection: 'SEL', robot: 'MCH', stock: 'STK', diplomacy: 'DIP', matchMenu: 'SYS', matchPause: 'SYS' },
  serial: { queue: 3, selection: 1, robot: 1, stock: 4, diplomacy: 5, matchMenu: 2, matchPause: 1 },
};

/**
 * In-game HUD (src/ui/Hud.js and its panels, styles in src/ui/hud.css). Faction tint comes from
 * stats.json → races[*].uiColor { primary, accent } and is set as CSS variables --hud-primary / --hud-accent.
 */
export const HUD = {
  refreshInterval: 0.15,     // s between redraws of the text panels (overlays above units redraw every frame)
  fallbackColor: { primary: '#4cc38a', accent: '#9cc7ff' }, // race without uiColor
  // Part / HP colours: 100 % = full, above warn = warn, above critical = critical, missing part = missing
  hpColors: { full: '#4cc38a', warn: '#f0a030', critical: '#d63c2f', missing: '#111418' },
  hpThresholds: { warn: 0.5, critical: 0.01 },
  // Option grid (left): building, production inside buildings, robot parts
  optionGrid: { columns: 4, rows: 4 },
  // Command grid (bottom left): FIXED layout per unit kind, row by row (4 columns); null = no button. Nothing is
  // rearranged at runtime. All kinds share one master slot map, so a command sits on the same slot for every kind:
  //   row 1 movement (move, attackMove, guard, patrol) · row 2 behaviours + stop (= "Cancel order") · row 3 mech-only (stance, repair)
  //   and builder-only (repairUnit) · row 4 formation + [UX1] deleteUnit on the last slot, bottom right (same slot in every kind).
  // Repair / repairUnit do NOT share a slot with ranged / melee: one mech can have both stance (mixed weapons) and repair.
  // A selection of several kinds shows the overlay of their layouts (slot by slot, no collisions by construction).
  // Kinds: mech · crew · vehicle (any vehicle) · repairVehicle (vehicle with the repair ability) · combatVehicle (armed
  // vehicle, takes combat orders) · structure (own building: only delete). A command whose kind is not selected is hidden.
  // eject / dropLeft / dropRight are not in the grid: robot panel EJECT buttons + KEYBINDINGS (eject = E, drop arms
  // have no default key, the player binds them in Settings → Controls).
  commandGrid: {
    columns: 4,
    hotkeyMaxLength: 3,      // key hints longer than this (e.g. "Delete") are only in the tooltip, not in the cell corner
    layouts: {
      mech: [
        'move', 'attackMove', 'guard', 'patrol',
        'behaviourAggressive', 'behaviourDefensive', 'behaviourPassive', 'stop',
        'stanceRanged', 'stanceMelee', 'repair', null,
        null, null, 'formation', 'deleteUnit',
      ],
      crew: [
        'move', null, null, null,
        null, 'behaviourDefensive', 'behaviourPassive', 'stop',
        null, null, null, null,
        null, null, 'formation', 'deleteUnit',
      ],
      vehicle: [
        'move', null, null, null,
        null, null, null, 'stop',
        null, null, null, null,
        null, null, 'formation', 'deleteUnit',
      ],
      repairVehicle: [
        null, null, null, null,
        null, null, null, null,
        null, null, null, 'repairUnit',
        null, null, null, null,
      ],
      combatVehicle: [
        'move', 'attackMove', 'guard', 'patrol',
        'behaviourAggressive', 'behaviourDefensive', 'behaviourPassive', 'stop',
        null, null, null, null,
        null, null, 'formation', 'deleteUnit',
      ],
      structure: [
        null, null, null, null,
        null, null, null, null,
        null, null, null, null,
        'wallGate', null, null, 'deleteUnit',
      ],
    },
    // [UX1] destructive commands: fixed slot bottom right (last layout slot) and the muted "danger" look (data-variant="danger")
    dangerCommands: ['deleteUnit'],
    // [H1] commands drawn only while enabled (a disabled one leaves its slot empty instead of a greyed button)
    hiddenWhenDisabled: ['wallGate'],
  },
  // Command icons: icon names of src/ui/icons.js
  commandIcons: {
    move: 'move', attackMove: 'attack-move', guard: 'shield', patrol: 'patrol', stop: 'stop', stanceRanged: 'crosshair', stanceMelee: 'fist',
    deleteUnit: 'delete',
    behaviourAggressive: 'flame', behaviourDefensive: 'bulwark', behaviourPassive: 'peace', repair: 'wrench', stopRepair: 'stop',
    repairUnit: 'repair-unit',
    formation: 'grid',
    wallGate: 'gate',
  },
  // Production queue (top left, under the resources): sequential per producer (hangar, training)
  production: {
    maxQueue: 5,             // items per producer
    timeScale: 1,            // build time multiplier (stats.json buildTime × this); < 1 speeds up testing
  },
  // Overlays above units: health bar and progress (boarding, production)
  overlays: {
    barWidth: { mech: 56, crew: 30, production: 60, vehicle: 40, structure: 80 }, // px
    barHeight: 5,             // px
    heightOffset: { mech: 4, crew: 2, vehicle: 2, structure: 3 },  // units above the unit's body top
    productionHeight: 12,     // units above the ground at the spawn point of the item being produced
    damagedShowTime: 3,       // s a bar stays visible after the unit took damage
    progressColor: '#6ea8fe',
    enemyBorder: '#c8302c',
    ownBorder: 'rgba(0, 0, 0, 0.8)',
    barSteps: 200,            // [PERF1] bar widths are written in steps of 1/200 (finer changes are invisible)
    pixelSteps: 2,            // [PERF1] bar positions are written in steps of 1/2 px
  },
  // Idle crew button (Age of Empires style): crew outside a mech with no order
  idleCrew: {
    minIdleTime: 1.5,        // s without an order before a crew counts as idle
  },
  // Selected unit panel (bottom centre): see HUD_PANELS below
  // Wreck tooltip (hover a part lying on the ground)
  wreckTooltip: { offsetX: 16, offsetY: 16 }, // px from the cursor
};

/**
 * HUD v2 layout (src/ui/Hud.js, src/ui/hud.css; artwork data/image/ui/hud2, geometry from its manifest.json). All sizes are
 * "base px" at 1920×1080; the CSS multiplies them by --hud-scale. CSS only knows the geometry that never changes in code.
 */
export const HUD_V2 = {
  baseWidth: 1920,           // reference resolution of the artwork
  baseHeight: 1080,
  scaleMin: 0.8,             // DEPRECATED, unused since A5 (Hud.js uses UI_SCALE.scaleMin); --hud-scale = clamp(min(W / baseWidth, H / baseHeight), scaleMin, scaleMax)
  scaleMax: 1.25,
  // Margin of the frame artwork per side up to its SOLID metal edge (base px, alpha > 200 measured in the hud2 frame pieces:
  // left tl 13 / sl 13 / bl 14 / deco 13, right tr 13 / sr 13 / br 13, top tl 11 / ta 12 / tc 11 / tb 12 / tr 11, bottom
  // bl 20 / bm 20 / br 20; the faint outer glow at alpha 40 reaches 8–10 px further and gets cropped). The HUD root is pushed
  // out by it so the solid edge lies on the screen edge; --hud-scale is computed from the extended area:
  // W / (baseWidth − left − right), H / (baseHeight − top − bottom).
  frameBleed: { left: 13, right: 13, top: 11, bottom: 20 }, // [css] --hud-ml / -mr / -mt / -mb
  frameBackdrop: 14,         // [css] black strip under the frame along the 4 screen edges: this much (base px) beyond the bleed (rounded corners, gaps)
  // [css] idle crew / builder / drill truck buttons (--hud-idle-left / -size / -gap): three squares side by side in the slot
  // x 42…178 above the command grid (3 × 40 + 2 × 8 = 136); their bottom edge stays at idleTopFromBottom − 60
  idleButton: { left: 42, size: 40, gap: 8 },
  scalePrecision: 1000,      // --hud-scale is rounded to 1 / scalePrecision (no noisy values on every resize pixel)
  // Production panel (production_top + mid strip + production_bottom, panel top-left at panelTop). The numbers marked [css]
  // are published by Hud.js as CSS variables (--hud-prod-*, --hud-idle-from-bottom) – hud.css has no copy of them.
  production: {
    panelTop: 62,            // [css] base y of the panel's top edge
    topHeight: 256,          // [css] production_top
    bottomHeight: 133,       // [css] production_bottom
    rowHeight: 40,           // [css] production_mid = one queue row
    columnTop: 43,           // [css] y (panel coordinates) where the title / grid column starts
    gridEnd: 316,            // y (panel coordinates) where the 4×4 grid ends
    flowGap: 2,              // gap between the grid and the content below it (extras, queue)
    plainBottom: 356,        // y (panel coordinates) up to which the plain inner area reaches with no mid strip
    flowStart: 318,          // y (panel coordinates) of the first row below the grid
  },
  idleTopFromBottom: 359,    // [css] base px from the bottom edge to the top of the idle buttons (the panel must end above them)
  panelBottomGap: 6,         // base px kept free between the production panel and the idle buttons
};

/**
 * HUD v2 selection panels (src/ui/SelectionPanel.js, RobotPanel.js, CenterPanel.js; styles src/ui/selection-panel.css).
 * Artwork and coordinates: data/image/ui/hud2/manifest.json (robotPanel, panels.centerPanel, hazardStripe).
 * Robot panel = robot-panel-left + repeated robot-panel-mid + robot-panel-right, as wide as the bottom-centre container
 * (--hud-bc-w). Rectangles are in image pixels (height 480, x in left-piece coordinates, label right edges as insets from
 * the right edge of the panel); they are written to the DOM as CSS variables and multiplied by --rp-u
 * (one image pixel in CSS px = displayHeight / image height × --hud-scale, reduced when the container is narrower than minWidth).
 */
export const HUD_PANELS = {
  imageDir: 'data/image/ui/hud2/',
  robot: {
    image: { h: 480, left: 940, mid: 214, right: 312, minWidth: 1352 }, // manifest robotPanel.pieces / minWidth
    pieces: { left: 'robot-panel-left.png', mid: 'robot-panel-mid.png', right: 'robot-panel-right.png' },
    displayHeight: 320,       // CSS px at --hud-scale 1
    // Rectangles { x, y, w, h } in image pixels
    titleSlot: { x: 109, y: 41, w: 178, h: 27 },
    // Left column, top to bottom (manifest robotPanel.leftColumn)
    column: [
      { slot: 'leftArm', iconBox: { x: 80, y: 101, w: 84, h: 79 }, nameSlot: { x: 182, y: 104, w: 137, h: 22 }, ejectSlot: { x: 176, y: 156, w: 136, h: 15 } },
      { slot: 'rightArm', iconBox: { x: 80, y: 202, w: 84, h: 79 }, nameSlot: { x: 182, y: 205, w: 137, h: 22 }, ejectSlot: { x: 176, y: 257, w: 136, h: 15 } },
      { slot: 'crew', iconBox: { x: 80, y: 303, w: 84, h: 79 }, nameSlot: { x: 182, y: 306, w: 137, h: 22 }, ejectSlot: { x: 176, y: 358, w: 136, h: 15 } },
    ],
    // Hologram masks, positioned in the image (manifest robotPanel.masks); head = crew present
    masks: {
      head: { file: 'robot-mask-head.png', x: 513, y: 29, w: 50, h: 69, present: 'crew' },
      torso: { file: 'robot-mask-torso.png', x: 491, y: 72, w: 97, h: 146, present: 'torso' },
      leftArm: { file: 'robot-mask-leftArm.png', x: 586, y: 72, w: 65, h: 192, present: 'leftArm' },
      rightArm: { file: 'robot-mask-rightArm.png', x: 429, y: 71, w: 64, h: 192, present: 'rightArm' },
      legs: { file: 'robot-mask-legs.png', x: 442, y: 216, w: 201, h: 221, present: 'legs' },
    },
    // Labels on the right in image order (manifest robotPanel.labels): left edge x, top y, height h, right = inset from the panel's right edge
    labels: [
      { slot: 'crew', header: { x: 800, y: 35, h: 18, right: 93.9 }, body: { x: 795, y: 56, h: 47, right: 44.6 } },
      { slot: 'torso', header: { x: 800, y: 119, h: 18, right: 93.9 }, body: { x: 795, y: 142, h: 46, right: 44.6 } },
      { slot: 'rightArm', header: { x: 800, y: 203, h: 18, right: 93.9 }, body: { x: 795, y: 226, h: 47, right: 44.6 } },
      { slot: 'leftArm', header: { x: 800, y: 290, h: 18, right: 93.9 }, body: { x: 795, y: 312, h: 47, right: 44.6 } },
      { slot: 'legs', header: { x: 800, y: 375, h: 18, right: 93.9 }, body: { x: 795, y: 398, h: 42, right: 44.6 } },
    ],
    minFontPx: 11,            // text never below this (CSS px)
    ejectGrow: 12,            // image px the EJECT button extends upwards beyond its manifest slot (bigger click target)    crewAvatarSize: 64,       // px attribute of the generated crew avatar svg (CSS stretches it to the icon box)
    glyphs: { melee: 'fist', ranged: 'pistol', empty: 'cross' }, // icon names of the arm boxes (src/ui/icons.js)
  },
  center: {
    height: 183,              // CSS px at --hud-scale 1 (center_panel_* images)
    left: 142, mid: 49, right: 269,
    margins: { left: 44, top: 41, right: 66, bottom: 14 },
    minInnerWidth: 150,       // px at scale 1 – narrowest inner area (a single small unit)
    headerHeight: 20,         // title line above the content (px at scale 1)
    memberWidth: 72,          // group member cell width / height (px at scale 1)
    memberHeight: 48,
    memberGap: 4,
    statRows: 5,              // single unit: stat lines per column (more stats → more columns)
  },
  // Crew avatar index: hash of the crew name modulo this (avatars are generated badges, see Avatar.js)
  crewAvatarVariants: 24,
};

/**
 * Economy and construction – non-balance settings (balance: stats.json → rules.economy / rules.construction,
 * structures, vehicles, races[*].construction / population). Code: src/game/Economy.js, Construction.js,
 * OreDeposit.js, src/units/Vehicle.js, Structure.js, src/ui/BuildMenu.js.
 */
export const ECONOMY = {
  // new-game choice of the energy storage cap (world.settings.economy.energyCap); 'infinite' = no cap
  energyCaps: [200, 400, 600, 800, 1000, 1500, 2000, 'infinite'],
  defaultEnergyCap: 400,
  // [W5b] new-game choice of the population limit on top of the population of buildings
  // (world.settings.economy.populationCap); 'infinite' = no extra limit (behaviour before W5b)
  populationCaps: [100, 200, 300, 400, 500, 'infinite'],
  defaultPopulationCap: 'infinite',
  infinite: 'infinite',                    // settings value of an unlimited cap (JSON-safe, unlike Infinity)
  // [W5b] with an unlimited energy cap the shares of the cap (start energy, low energy, AI stock shares) are taken
  // of this reference cap (+ the team's EnergyBank storage) instead
  infiniteCapReference: 400,
  // [W5b] infinite resources: every non-energy account (and energy with an unlimited cap) holds this fixed amount
  // (AI reads a real number); the UI shows it as ∞ (src/ui/formatAmount.js)
  infiniteAmount: 99999999999999,
  // [W5b] resources of a cost paid only when the item really starts (production / research: first in its queue;
  // construction: the first builder works on it) – queued items take none of it
  deferredResources: ['energy'],
  messageTime: 2.5,                        // s a "not enough resources" message stays on screen
};

// --- [D1] energy power rules (src/game/Economy.js; balance numbers: stats.json → rules.economy, structures energyUse) ---
export const ECONOMY_POWER = {
  lowEnergyShare: 0.1,      // stored energy below this share of the cap = "low energy"
  recoverShare: 0.12,       // low energy ends once the store is back at this share (hysteresis: towers do not flicker)
  lowWorkRate: 0.25,        // consumers of a low-energy team work (and draw) at this rate; towers switch off
};
// --- [D1] end ---

/**
 * [B1] Ore multiplier of a new game / lobby (settings key `oreMultiplier`): scales the starting amount of every ore
 * deposit; 'infinite' = deposits never run out (replaces the old `infiniteDeposits` checkbox). Code: src/game/OreMultiplier.js,
 * Economy.js, OreDeposit.js, the New game and lobby screens.
 */
export const ORE_MULTIPLIER = {
  options: [0.5, 1, 2, 4, 'infinite'],
  default: 1,
  infinite: 'infinite',
};

/**
 * [D4] Starting resources multiplier of a new game / lobby (settings key `startMultiplier`): scales every player's
 * starting resources; 'infinite' = resources never run out. Code: src/game/StartMultiplier.js, Economy.js, New game and lobby.
 */
export const START_MULTIPLIER = {
  options: [0.5, 1, 2, 4, 'infinite'],
  default: 1,
  infinite: 'infinite',
};

/**
 * Starting research of a new game / lobby (settings key `startResearch`): every team starts with all research up to
 * this tier completed (0 = none). Code: src/game/StartResearch.js.
 */
export const START_RESEARCH = {
  options: [0, 1, 2, 3],
  default: 0,
  none: 0,
};

/**
 * Robot production through buildings (src/ui/RobotProduction.js, src/game/PartStock.js): the part factory
 * (stats.produces 'part') makes single parts into the team's part stock, the assembly bay (produces 'mech')
 * builds a mech from stocked parts in rules.mechAssembly time. Costs and times are in stats.json.
 */
export const ROBOT_PRODUCTION = {
  cancelReturnsParts: true,   // a cancelled assembly (or a destroyed bay) puts its parts back into the stock
  setIconLetters: 3,          // letters of a part set shown as the icon of its grid button
  partIcon: 'gear',
  mechIcon: 'mech',
  requiredSlots: ['legs', 'torso'], // arms are optional: a mech assembled without one leaves the bay without it
  noArmIcon: 'empty',
  // Service of a mech driven into the bay (src/game/Repair.js, RobotProduction service page)
  serviceIcons: { repair: 'wrench', stop: 'stop', release: 'eject', removeArm: 'empty' },
  autoPickDefault: true,      // profile default of settings.ui.autoPickParts: the bay fills free slots with stocked parts by itself
};
SETTINGS_DEFAULTS.ui.autoPickParts = ROBOT_PRODUCTION.autoPickDefault; // Profile.js only keeps keys that exist in the defaults

/** Assembly hologram in the assembly bay (src/units/MechHologram.js): preview of the chosen parts, mech being assembled */
export const HOLOGRAM = {
  partColor: 0x5fd7ff,       // installed / chosen part
  partOpacity: 0.55,
  facing: 0.16,              // [CHASSIS] share of the opacity where the surface faces the camera (full at the outline): the skeleton shows through
  pulse: 0.25,               // ± share of the opacity
  pulseSpeed: 3,             // rad/s
  heightOffset: 0.5,         // units above the bay's model top (the pad)
  assembly: {
    buildShare: 0.8,         // [ASM-V2] share of the assembly time in which the parts turn real one by one; the rest = finished mech, no hologram
    // [CHASSIS] building quality level → the part being built grows upwards and replaces the skeleton; false = it switches at once
    grow: { high: true, medium: true, low: false },
  },
};

/** Where the starting units stand, relative to the start position: forward = towards the map centre, side = to the right */
export const START_LAYOUT = {
  centerCommand: { forward: -75, side: 0 }, // main building (stats.json hq: true)
  truckBuilder: { forward: -30, side: -60 },     // builder group (StartGroups: mirrored with the miner when the ore lies left)
  truckDrill: { forward: -30, side: 60 },      // miner group
  fallback: { forward: -30, side: 0, step: 20 }, // unit ids without their own spot: in a row, step apart
  // Start sets 3–4 (START_SETS, stats.json → rules.economy.startSets) and the test scene
  factoryRobot: { forward: -75, side: -70 },
  bayRobot: { forward: -75, side: 70 },
  factoryVehicle: { forward: -120, side: 0 },  // behind the main building
  startMech: { forward: -30, side: 0 },        // between the two trucks (set 4)
  startCrew: { forward: -12, side: 0 },        // in front of the mech; boards it at once
  oreSideMin: 5,                               // world units – nearest ore this far to a side flips the truck spots so the miners stand on the ore side (StartGroups.oreSide)
};

/**
 * Start groups (src/game/StartGroups.js): starting builders and miners stand apart from each other and from the army
 * (skirmish START_LAYOUT spots, campaign pockets on the start-base roads, MissionSetup). Roles come from the vehicle
 * abilities in stats.json.
 */
export const START_GROUPS = {
  builderAbility: 'construct', // a vehicle with this ability starts in the builder group
  minerAbility: 'harvest',     // … with this one in the miner group (checked after builder)
  groupGap: 12,                // world units – campaign: free space between the army's middle and a group pocket
};

/** Start sets (src/game/StartSets.js; data in stats.json → rules.economy.startSets / startSetOrder / defaultStartSet) */
export const START_SETS = {
  armPlaceholder: '$startArm', // a mech slot with this value takes stats.json races.<race>.startArm
  mechSlots: ['legs', 'torso', 'leftArm', 'rightArm'],
};

/**
 * Test scene (main.js, only with ?test=1 or steelMen.startTestScene()): extra finished buildings the player gets
 * so robot production can be tried at once (part factory + assembly bay). A normal start uses the start sets.
 */
export const TEST_SCENE = {
  structures: ['factoryRobot', 'bayRobot'],
};

/** Research (src/game/Research.js, src/ui/ResearchView.js); balance is in stats.json → research, rules.research */
export const RESEARCH = {
  deliveryCheckInterval: 0.5, // s between checks for captured parts brought to a research facility
  researchIcon: 'flask',
  analysisIcon: 'magnifier',
  doneIcon: 'check',
  lockedIcon: 'lock',
  analysisTab: 'salvage',     // id of the "salvage analysis" tab next to the tier tabs
  iconLetters: 3,             // letters of a research name shown as its grid icon
};

// [A9-research] Research tiers 2–3 ([SW0] super tier 4 removed), Data network and the match option "superweapons" (src/game/Research.js,
// src/data/Stats.js canProduce, docs/notes/a9-f1-research.md); balance is in stats.json → research, rules.research
export const RESEARCH_A9 = {
  networkCheckInterval: 0.5,   // s of sim time between checks of Data network nodes (node building built / destroyed)
  networkEffect: 'dataNetwork', // research effect type that makes a team a Data network member ({ nodeStructures })
  sharedEffectTypes: ['modify', 'rule'], // effects of common research an allied node gets (no unlocks, no tiers)
  // canProduce also checks stats requiresTier for these exclusive groups (structures keep the buildCommands /
  // BuildMenu check, which shows the tier reason instead of hiding the building)
  tierCheckedGroups: ['vehicles', 'partSets'],
  superweaponFlags: ['superweapon', 'superweaponProgram'], // stats fields of items hidden while superweapons are off
  programFlag: 'superweaponProgram', // research field: superweapon program (tier rule requiresCompletedFlag, not shared, not a start research)
  superweaponsSetting: 'superweapons', // world.settings key of the lobby option (missing = on)
};

// [A9-superweapons] Superweapons: charge, launch command, warning, impact (src/game/Superweapons.js,
// src/game/commands/superweaponCommands.js, docs/notes/a9-f3-superweapons.md, [SW1] docs/notes/sw1-w1.md); balance is in
// stats.json → structures[id].superweapon and rules.superweapons
export const SUPERWEAPON = {
  commandType: 'launchSuperweapon',
  options: [true, false],    // values of the lobby / new-game combobox (world.settings[RESEARCH_A9.superweaponsSetting])
  defaultEnabled: true,
  seedEidFactor: 31,         // FX seed = building eid × this + launch tick (docs/notes/b3-common.md)
  launchHeightFactor: 1,     // FX start point of the shot: building origin + bodyHeight × this
};

// [A9-buildings] Target designation, building self-repair, cloak / detection (src/game/Auras.js, src/game/Stealth.js,
// docs/notes/a9-f2-buildings.md); balance is in stats.json → rules.auras, rules.stealth, rules.repair.structureSelfRepair.
// [SW0] enhancer auras and the archeology station were removed.
export const AURAS = {
  recomputeTicks: 15,          // sim ticks between designation / self-repair recomputes (15 at 30 Hz = 0.5 s)
  ruleRefreshTicks: 60,        // sim ticks between re-reads of team research rules (self-repair, cloak while moving)
  maxTeams: 31,                // team bit masks (designation / detection) use 1 << allianceLeader(team)
};
export const STEALTH = {
  updateTicks: 3,              // sim ticks between cloak / detection updates (also on every shot: Stealth.noteFired)
  moveEpsilon: 0.5,            // units/s – a unit faster than this counts as moving (cloaks without whileMoving drop)
  abilityType: 'cloak',        // ability that cloaks ({ whileMoving, duration, cooldown, breaksOnAttack })
  detectionType: 'detection',  // ability that reveals cloaked enemies ({ radius })
  designationStat: 'designationRange', // unit stat that also detects (target designation, e.g. truckTargeting)
};

/** Vehicles (src/units/Vehicle.js) – visuals and collisions; stats are in stats.json → vehicles */
export const VEHICLE = {
  modelScale: 1.5,           // vehicle models are small next to the mechs
  radiusFactor: 0.42,        // collision radius = longer side of the model footprint × this
  collisionMass: 60,         // mass in unit collisions (mechs use their stats mass, crews MOVEMENT.crewMass)
  hoverHeight: 1.2,          // units – movementType 'hover' floats this high above the terrain
  ringMargin: 1,             // units – selection ring radius = collision radius + this
  ringSegments: 40,
  aimHeightFactor: 0.5,      // shots aim at this fraction of the model height
  explosionSize: 0.6,        // VFX.mechExplosion scale when a vehicle is destroyed
  cargoScale: 0.45,          // a carried salvage wreck (legs / torso) is shown on the truck at this size
  cargoHeightFactor: 0.8,    // …standing on the truck at this fraction of the vehicle height
  // Armed vehicles (src/units/CombatVehicle.js); balance (weapons, turret turn speed) is in stats.json
  combat: {
    autoChaseLeash: 1.5,          // auto-acquired targets are dropped beyond sightRange × this (as MECH.autoChaseLeash)
    turretRetargetInterval: 0.25, // s – an idle turret looks for a new target of opportunity this often
  },
};

/** Structures (src/units/Structure.js) – visuals and footprint; stats are in stats.json → structures */
export const STRUCTURE = {
  // Global building model scale (mech ≈ 31 u tall → Outpost ≈ 42 u visible, part factory ≈ 21 u);
  // a single building can be tuned with stats.json → structures[id].modelScale (multiplier, default 1)
  modelScale: 1.0,
  footprintPadding: 1,       // units added around the model's ground box for the pathfinding obstacle
  yawStep: Math.PI / 2,      // buildings are rotated in 90° steps (pathfinding boxes are axis-aligned)
  constructionMinHeight: 0.15, // model height share shown when construction starts (grows to 1)
  spawnGap: 10,              // units in front of the footprint where produced units appear
  ringWidth: 0.8,            // units – selection outline width
  aimHeightFactor: 0.4,
  explosionSize: 1.6,        // VFX.mechExplosion scale when a structure is destroyed
  // Buildings with stats `sunTracking` (solar panels): the idle clip is one full turn; every such building shows the
  // same world-space heading at the same moment (shared clock, building yaw compensated), slowed down by this factor
  sunTrackingSpeed: 1 / 3,
};

/** Placement preview of a building (HoverTruck build menu) */
export const PLACEMENT = {
  validColor: 0x6dff8a,      // hologram on a free spot – light green for every team (team colours may be red)
  invalidColor: 0xff2a1f,    // hologram on a blocked spot – red for every team
  opacity: 0.45,
  mapMargin: 15,             // units – buildings stay this far inside the map edge
  depositClearance: 14,      // units kept free around ore deposits (and the super node platform) for the DrillTrucks
  rotateStep: Math.PI / 2,   // rad per press of KEYBINDINGS.rotateBuilding (snapped to STRUCTURE.yawStep)
  // Drag to rotate: press the left button on the spot (pins the building), drag sideways, release = place it
  dragRotateThreshold: 12,   // px of horizontal drag before the building starts turning (a plain click just places it)
  dragRotatePixels: 60,      // px of further drag per rotateStep
  dragRotateDirection: -1,   // 1 / -1: which way a drag to the right turns the building (-1 = clockwise from above)
  // [hologram] preview look (src/game/PlacementHologram.js): validColor / invalidColor (never the team colour), see-through, bright fresnel edge, scan lines
  hologramOpacity: 0.28,     // 0..1 – transparency of the faces seen straight on
  hologramRim: 0.75,         // added opacity / brightness at the silhouette edges (fresnel)
  hologramRimPower: 2.2,     // fresnel sharpness (higher = thinner bright edge)
  hologramLineDensity: 0.16, // scan lines per world unit of height
  hologramLineSpeed: 0.12,   // line cycles per second (they drift upwards)
  hologramLineStrength: 0.35, // 0..1 – how much brighter a scan line is
  hologramGlow: 1.15,        // colour brightness multiplier (the hologram glows a little)
  hologramLineSharpness: 0.6, // 0..1 – scan line threshold (higher = thinner lines)
  hologramRimAlpha: 2.0,     // how much more the fresnel edge raises opacity than brightness
};

/**
 * Walls (src/game/Walls.js): posts (stats.json structures with placement 'wall') joined by wall segments
 * (their `wallSegment` id), turrets on posts (placement 'post') and armed buildings (src/units/DefenseStructure.js).
 * Costs, HP and weapons are in stats.json.
 */
export const WALL = {
  postSpacing: 48,           // units between neighbouring posts (the segment model is stretched to fit exactly)
  snapRadius: 18,            // units – a click this close to an own post starts / ends the wall on it
  maxSegments: 12,           // segments per placed wall line
  singlePostFactor: 0.5,     // a line shorter than postSpacing × this places one post only
  snappedMinFactor: 0.6,     // a line ending on an existing post: each segment between postSpacing × min…max
  snappedMaxFactor: 1.4,
  shapeStepFactor: 1,        // pathfinding circles along a diagonal segment every (half thickness × this) units
  axisTolerance: 1e-3,       // rad – a segment this close to an axis is one pathfinding box instead of circles
  turretSnapRadius: 22,      // units – turret placement picks the own post nearest to the cursor within this
  turretRetargetInterval: 0.25, // s – an armed building looks for a new target this often
  previewHoverOpacity: 0.3,  // preview of the post under the cursor before the wall start is set
};

// [N3] Wall placement by dragging (src/input/CommandInput.js, WallPlacement in src/game/Walls.js)
export const WALL_DRAG = {
  startPx: 6,                // px – the mouse must travel this far with the button held for a press to count as a drag (else it is a click)
  maxSegments: 12,           // segments of a dragged line at most (also capped by WALL.maxSegments); the cursor is clamped to this reach
};

// --- [H1] gates ---
// A finished full wall segment is rebuilt into a gate by the command grid button 'wallGate' (command upgradeGate,
// src/game/commands/buildCommands.js). The gate structure id is stats.json structures[segment].gateUpgrade.
export const GATE = {
  minLengthFactor: 0.6,      // a segment shorter than WALL.postSpacing × this is no "full" one (cut segments – trim – never are)
  maxBatch: 64,              // segments per upgradeGate command at most
  openCheckTicks: 3,         // [A1] the open state (visual only) of a gate is re-evaluated every N ticks (phase = eid)
};
// --- [H1] end ---

/** Ore deposits (src/game/OreDeposit.js); amount / rate are map data (data/maps/*.json) */
export const ORE_DEPOSIT = {
  infiniteAmountLabel: '∞',
  visualStep: 0.01,          // share of the deposit between two visual refreshes (no scene work every frame)
  // [ore-mine-visual] small open-pit mine (src/game/OreMineVisual.js, docs/notes/ore-mine-visual.md). Purely visual:
  // the pit is sunk below the ground: only the terrain MESH is lowered under it (never the height field the simulation
  // reads – World.heightAt / heightField.heights stay untouched), a ground-coloured collar hides the coarse terrain dip.
  // Lengths × deposit radius (= obstacle radius) unless "units", heights in units (× heightScale).
  mine: {
    minRadius: 4,            // deposits without a radius are drawn at least this big
    segments: 32,            // around the pit
    // pit profile outside → centre: [radius × deposit radius, height relative to the terrain]; ring 0 = lip (low dump)
    rings: [[1.0, 0.25], [0.96, 0.05], [0.87, -1.5], [0.8, -1.55], [0.77, -1.6], [0.69, -3.0], [0.62, -3.05], [0.59, -3.1], [0.51, -4.5], [0, -4.7]],
    bands: ['edge', 'wall', 'bench', 'edge', 'wall', 'bench', 'edge', 'wall', 'floor'], // surface between ring i and i + 1
    wallRows: 3,             // a wall band is split into this many rows (ore strata run across the wall)
    floorRows: 3,            // the floor band too (no long rays to the centre)
    radiusJitter: 0.03, heightJitter: 0.15,
    oval: 0.08,              // pit is up to this much elliptic (random axis)
    outline: [[3, 0.07], [5, 0.05], [8, 0.03]], // irregular outline: [harmonic, amplitude], random phases per position
    // rad – access ramp from the lip down to the floor; full depth within halfAngle × innerFactor, lumps / rubble avoid it
    ramp: { halfAngle: 0.4, innerFactor: 0.5, strength: 0.9, topHeight: 0 },
    // terrain mesh lowered within lip + radiusMargin (units) by the pit depth + extraDepth (units)
    sink: { radiusMargin: 1.5, extraDepth: 2.5 },
    // ground-coloured collar from the lip out past the lowered terrain (+ one terrain cell diagonal + margin, units);
    // mound = low spoil just outside the lip, disturbed = spoil tint near the lip fading out at disturbedTo (share of width)
    collar: { rings: 4, margin: 1.5, lift: 0.02, mound: 0.15, disturbed: 0.35, disturbedTo: 0.6 },
    colors: { spoilLift: 1.1, wallShade: 0.8, benchMix: 0.4, benchLift: 1.2, edgeLift: 1.45, floorDarken: 0.65, jitter: 0.1 },
    ao: 0.55,                // brightness at the pit floor (walls lighten up to the lip)
    // ore strata: horizontal bands (period 2π / strataFreq in height units, slightly wavy), interrupted around the pit
    vein: {
      strataFreq: 4.5, wave: 0.35, waveFreq: 2, threshold: 0.6, soft: 0.2,
      breakFreqA: 3, breakFreqB: 7, breakWeightA: 0.6, breakWeightB: 0.4, gapThreshold: 0.45, gapSoft: 0.25, noise: 0.3,
      edgeFactor: 0.3, benchFactor: 0.15, floorFactor: 0.35, floorPatch: 0.7, // floor: random ore patches above floorPatch
    },
    oreColor: 0xd99a3a, oreEmissive: 0x7a4310, oreEmissiveIntensity: 0.5,
    // ore lumps; listed order = order they stay (the last zone disappears first as the ore runs out)
    chunks: [
      { count: 9, rf: [0.04, 0.48], size: [0.35, 0.7] },  // floor – small, scattered
      { count: 5, rf: [0.53, 0.58], size: [0.4, 0.7] },   // in the lowest wall
      { count: 5, rf: [0.71, 0.75], size: [0.35, 0.6] },  // in the middle wall
    ],
    chunkCountScale: 1, chunkSizeScale: 1,
    chunkJitter: 0.35,       // per-axis size spread of a lump
    chunkSink: 0.35,         // share of a lump's size buried
    rubble: { count: 6, rf: [1.05, 1.35], size: [0.3, 0.6], flatten: 0.6 }, // spoil stones around the lip
    // mining scars on the ore field around the pit (same mesh, draped): small heaps, dug holes, tyre tracks from the ramp
    scars: {
      rf: [1.7, 3.2], scale: 1, lift: 0.12, sides: 7, jitter: 0.25,
      heaps: 4, heapRadius: [1.0, 2.0], heapHeight: [0.5, 1.1],              // units
      digs: 3, digRadius: [1.0, 2.0], digRim: 1.35, digRimHeight: 0.25, digDarken: 0.6,
      trackLength: 2.6, trackStep: 2, trackWidth: 0.5, trackGap: 1.6, trackCurve: 0.5, trackDarken: 0.75,
    },
    depletedDarken: 0.35,    // stone this much darker when the deposit is exhausted
    veinMinShown: 0.2,       // vein strength just before the deposit runs out
    stoneRoughness: 0.95, oreRoughness: 0.4, oreMetalness: 0.25,
    polygonOffset: -1,       // collar / scars win over the coplanar terrain
  },
};

// --- [N4] game clock and game speed (docs/notes/n4-clock.md) ---
// Kept at the end of the file on purpose: it extends SETTINGS_DEFAULTS, which is declared above.
/** Game speed: only the number of simulation ticks per real second changes, the fixed step 1 / SIM.tickRate never does */
export const GAME_SPEED = {
  options: [0.75, 1, 1.5, 2], // selectable multipliers (new game, lobby, in-game menu)
  default: 1,
  commandType: 'speed',       // control entry inside a lockstep turn (like PAUSE.commandType; never reaches the CommandBus)
  symbol: '×',                // label = value + symbol, e.g. "1.5×"
};
/** Game clock in the HUD: simulation ticks / SIM.tickRate (a pause stops it) */
export const GAME_CLOCK = {
  defaultVisible: true,       // profile default of settings.ui.showClock
  secondsPerMinute: 60,
  minutesPerHour: 60,
};
SETTINGS_DEFAULTS.ui.showClock = GAME_CLOCK.defaultVisible; // Profile.js only keeps keys that exist in the defaults
// --- [N4] end ---

// --- [N5] 2–8 players and alliances in the simulation (src/game/Alliances.js, docs/notes/n5a-sim.md, [A4-SIM]) ---
export const MAX_PLAYERS = 8;  // seats of a match = TEAMS entries (TEAMS above has exactly this many)
export const PLAYERS = {
  min: 2,                      // fewest players of a match (a settings value below is clamped to min..MAX_PLAYERS)
  default: 2,                  // settings.playerCount missing = this many players (the 1-on-1 of earlier versions)
};
// --- [N5] end ---

// --- [A4-SIM] up to 8 players: spectators, AI load spreading (docs/notes/a4-sim.md) ---
export const SPECTATORS = {
  max: 2,                      // lobby: peers without a seat on top of the MAX_PLAYERS seats (more = join refused when no seat is free, start blocked)
};
export const AI_SPREAD = {
  // With at least minAis computer players, each AI's perception refresh and manager timers are shifted by
  // rank / count × AI.perceptionInterval (rank = order of its team among the AI teams), so the AIs do not all think
  // in the same tick. Fewer AIs keep the unshifted timing of earlier versions (1v1 AI-vs-AI stays identical).
  minAis: 3,
};
// --- [A4-SIM] end ---

// --- [N5b] players and alliances in the menus and HUD (docs/notes/n5b-ui.md, contract docs/notes/n5-contract.md) ---
// The maximum number of players is TEAMS.length (N5a keeps TEAMS in step with MAX_PLAYERS); nothing here repeats it.
export const PLAYERS_UI = {
  minPlayers: 2,               // fewest players of a game (new game and lobby)
  defaultPlayerCount: 2,       // player count of a fresh new-game menu
  defaultOpenSeats: 2,         // lobby: seats that are open in a freshly created lobby (the host opens more)
  minAlliances: 2,             // a game needs at least this many different alliances (otherwise nobody can win)
  allianceLetters: 'ABCDEFGH', // label of alliance id n = letter n (past the end: the number n + 1)
  // Quick alliance choices by player count: a list of { id (i18n setup.alliance.<id>), alliances (id of each seat in
  // order) }; "everybody alone" is always offered. [A4-UI] a count may have several layouts (2 teams, 4x2 …)
  presets: {
    3: [{ id: 'twoVsOne', alliances: [0, 0, 1] }],
    4: [{ id: 'twoVsTwo', alliances: [0, 0, 1, 1] }],
    5: [{ id: 'threeVsTwo', alliances: [0, 0, 0, 1, 1] }],
    6: [
      { id: 'threeVsThree', alliances: [0, 0, 0, 1, 1, 1] },
      { id: 'threeTeamsOfTwo', alliances: [0, 0, 1, 1, 2, 2] },
    ],
    7: [{ id: 'fourVsThree', alliances: [0, 0, 0, 0, 1, 1, 1] }],
    8: [
      { id: 'fourVsFour', alliances: [0, 0, 0, 0, 1, 1, 1, 1] },
      { id: 'fourTeamsOfTwo', alliances: [0, 0, 1, 1, 2, 2, 3, 3] },
    ],
  },
  minimapAllyOutline: '#ffffff', // outline of an allied (not own) unit on the minimap; the fill stays the team colour
  minimapAllyOutlineWidth: 1,    // px
};
// --- [N5b] end ---

// --- [A4-UI] up to 8 players: performance warning, compact seat rows, perf overlay (docs/notes/a4-ui.md) ---
export const A4_UI = {
  perfWarnAiAbove: 5,          // menu / lobby show the performance warning when MORE AI than this play (= recommendedMaxAi, A4 measurement)
  recommendedMaxAi: 5,         // number named in the warning ("recommended max X AI"); A4 measurement verify-a4.md (tick > 11 ms past 130 units with 7 AI)
  compactSeatsAbove: 4,        // lobby / new game: seat rows get the compact look with more seats than this
  dipManyRowsAbove: 4,         // diplomacy view: compact rows (class dip-many) with more teams than this
  statsManyRowsAbove: 4,      // player stats bar: slimmer rows (class psb-many) with more teams than this
  statsBarMinimapGap: 8,       // HUD units kept free between the stats bar top and the screen top (player-stats.css repeats it)
  perf: {
    windowSeconds: 5,          // PerfPanel: averages / maxima cover the last this many seconds
    sampleHz: 60,              // buffer capacity = windowSeconds * sampleHz frames (ticks / AI calls fit easily)
    refreshMs: 250,            // how often the text is redrawn
    warnFrameMs: 22,           // frame time above this is shown as a warning colour
    warnTickMs: 10,            // simulation tick time above this is shown as a warning colour
    warnAiMs: 6,               // AI time per tick above this is shown as a warning colour
    countsEveryFrames: 60,     // main.js: unit / player counts refresh every this many frames while the panel is open
  },
};
// --- [A4-UI] end ---

// --- [N7] map pings and lost-part alerts (src/ui/Pings.js, src/game/commands/pingCommands.js, docs/notes/n7-ping.md) ---
export const PING = {
  commandType: 'ping',           // command on the CommandBus (no simulation effect, only a UI event on allied clients)
  modifier: 'alt',               // 'alt' | 'shift' | 'ctrl': modifier + left click on the scene / minimap = ping
  durationMs: 5000,              // how long a ping stays
  submitCooldownMs: 1500,        // local anti-spam: pings sent faster than this are not submitted
  receiveCooldownSec: 1,         // anti-spam on receipt: per sender team, in game time (a faster ping is ignored)
  maxActive: 8,                  // pings shown at once (the oldest goes first)
  sceneRingPx: 64,               // diameter of the ring in the scene
  sceneRingBorderPx: 3,
  minimapRingMaxPx: 16,          // radius of the pulse on the minimap at its widest
  minimapPulsesPerSec: 1.2,
  minimapLineWidth: 2,
  minimapCenterPx: 2,            // radius of the centre dot on the minimap
  fallbackColor: '#ffffff',
  fadeOutMs: 600,                // last part of the lifetime: the ping fades out
  maxCoord: 100000,              // points farther from the origin than this are dropped by validate
  // Alerts (HUD, top centre, under the clock)
  alertDurationMs: 8000,
  alertMax: 3,                   // alerts shown at once
  // Lost part (arm shot off): event of ModularMech.onPartDamaged, badge above the robot, marker of the part on the minimap
  partLostEvent: 'steelmen:partLost',
  badgeText: '⚠',
  badgeDurationMs: 10000,
  badgeHeightOffset: 1.4,        // world units above the top of the robot
  partMarkerHalf: 3,             // px, half the side of the diamond marking a lost part on the minimap
  partMarkerOutline: '#ffffff',
  partMarkerLineWidth: 1,
  partMarkerBlinkMs: 600,        // marker pulses (visible / dim) with this period
  partMarkerDimAlpha: 0.45,
  sound: 'ping',                 // Sound.js event of a received ping (silently ignored when the hook has no such event)
  alertSound: 'partLost',
};
// --- [N7] end ---

// --- [N6] computer players: call signs and generated avatars (src/ai/AiProfiles.js, src/ui/Avatar.js, docs/notes/n6-ainames.md) ---
export const AI_PLAYERS = {
  // Call signs in the style of the machines: short, language neutral, no real people or brands. The avatar of a name is
  // its index in this list (so the list order is part of saved/online state: only append new names at the end).
  names: [
    'Anvil', 'Bastion', 'Cinder', 'Dagger', 'Ember', 'Forge', 'Gantry', 'Hammer',
    'Ingot', 'Jackal', 'Kiln', 'Lancer', 'Mantis', 'Onyx', 'Piston', 'Quarry',
    'Rivet', 'Sable', 'Talon', 'Umbra', 'Vulcan', 'Warden', 'Xenon', 'Zenith',
  ],
  nameMaxLength: 32,           // longest accepted name from the network (same limit as a nickname)
  seedRange: 0x100000000,      // solo: a fresh menu seed is a random whole number below this
  seedStep: 0x9e3779b1,        // seed + team * step = start of the name search of that seat (spreads neighbouring seeds)
  hashBasis: 2166136261,       // FNV-1a start value (string -> seed, e.g. the lobby code)
  hashPrime: 16777619,         // FNV-1a multiplier
  avatar: {
    viewBox: 32,               // the avatar is drawn on a square of this size and scaled
    sizes: { menu: 24, lobby: 24, stats: 18 }, // px per place of use
    pips: 3,                   // 1..pips small bars under the monogram (index-dependent, makes avatars of equal letters differ)
    pipWidth: 5, pipHeight: 2, pipGap: 2, pipY: 22, // geometry of the bars (viewBox units)
    letterY: 17,               // baseline of the monogram (viewBox units)
    letterSize: 14,            // font size of the monogram (viewBox units)
    strokeWidth: 2,            // outline of the shape (viewBox units)
    darkText: '#10161c',       // monogram colour on a light team colour
    lightText: '#f2f6fa',      // monogram colour on a dark team colour
    lightLuminance: 0.5,       // relative luminance above this counts as a light colour
    fallbackColor: '#888888',  // team colour that is not a plain #rrggbb
  },
};
// --- [N6] end ---

// --- [N8] crew evacuation and the pre-build phase (src/game/PreBuild.js, docs/notes/n8-flee-prebuild.md) ---
/** Crew that jumped out of a destroyed mech (Crew.flee with evacuate): runs from known enemies, then to its own HQ */
export const CREW_EVAC = {
  awareRange: 160,           // units – enemies the team sees (fog) this close to the squad count as threats
  hqBias: 0.6,               // weight of the direction to the own HQ added to the escape direction (0 = ignore HQ)
  hqMinDot: 0,               // the HQ pulls only when it lies at most 90° off the escape direction (cos of the angle)
  hqStandOff: 14,            // units – the squad stops this far outside the HQ's radius
  alarmDistance: 70,         // units – a known enemy this close while walking to the HQ starts a new run
  alarmInterval: 0.5,        // s – how often the walk to the HQ looks for such an enemy
};
/** Optional pre-build phase: units stay in a square around their start, no attacks, buildings only inside the square */
export const PREBUILD = {
  options: [0, 1, 2, 3, 5],  // minutes offered in the new-game menu and the lobby (0 = off)
  default: 0,
  halfSize: 140,             // units – half the side of the square around a team's start (map basic: starts 600 apart)
  edgeMargin: 2,             // units – units are kept this far inside the edge (on top of their radius)
  warnSeconds: 10,           // HUD countdown turns to the warning style (blinking) for the last seconds
  endedBannerMs: 3000,       // real ms the "pre-build over" text stays in the top banner
};
// --- [N8] end ---

// --- [N5FIX] observer after elimination, surrender removes the team, allies repair buildings (docs/notes/n5-fix.md) ---
export const ALLY_REPAIR = {
  structures: true,   // a repair vehicle may repair an ally's FINISHED building (never finish an unfinished one)
  units: false,       // allies' mechs / vehicles stay with their owner (no external repair across seats)
  unfinished: true,   // [UPR2] a builder truck may also help build (finish) an ally's UNFINISHED building (the owner paid for it)
  cursor: 'cell',     // CSS cursor over a unit the selected repair vehicles can repair (own or ally), CommandInput
};
// --- [N5FIX] end ---

// --- [N2UI] user reminders: mining cursor, carried part rest height, minimap marker size (docs/notes/n2-reminders-ui.md) ---
export const N2_UI = {
  cargoRestFactor: 1,        // a part carried by a vehicle rests with its lowest point at this fraction of the vehicle height
  minimapMarkScale: 1.25,    // minimap unit / building markers: 1.25 = 25 % larger (Minimap.js)
};
// --- [N2UI] end ---

// --- [N5] one ore-deposit icon: HUD resource bar (Hud.js ICONS.ore) + mining cursor (CommandInput sets --cursor-mine) ---
// A glyph (emoji / character). An image path (.svg/.png/…) works for the cursor, but the HUD prints ICONS.ore as text,
// so keep a glyph unless Hud.js learns to draw images.
export const ORE_ICON = '⛏'; // text glyph only for the mining CURSOR (CommandInput); the HUD draws HUD_ICONS.ore from src/ui/icons.js
// Icon names (src/ui/icons.js) of the HUD resource bar, the idle-crew button and the top buttons
export const HUD_ICONS = { ore: 'ore-crystal', energy: 'bolt', population: 'people', idleCrew: 'worker', diplomacy: 'flag' };
export const ORE_ICON_CURSOR = { size: 32, fontSize: 24, baselineY: 25, hotspot: 16, fallback: 'copy', imagePattern: /\.(svg|png|webp|gif|cur)$/i };
// --- [N5] end ---

// --- [C6-cursor] board cursor (crew over an own crewless mech / mech or crew over an own bay), CommandInput sets --cursor-board ---
export const BOARD_CURSOR = { image: 'data/image/ui/cursors/board.svg', hotspot: 16, fallback: 'alias' };
// --- [C6-cursor] end ---

// --- [C6-ring] selection / team rings follow the terrain (src/units/TerrainRing.js) ---
export const RING_TERRAIN = {
  moveThreshold: 0.25,   // units – a unit that moved less than this (and did not turn) keeps its ring vertices
  turnThreshold: 0.2,    // radians – the sample points turn with the unit, so a bigger turn re-samples the terrain
};
// --- [C6-ring] end ---

// --- [N1B] mining reach at the end of the path, repair tolerance (docs/notes/n1b-wireup.md) ---
export const N1B = {
  harvestReachSlack: 8,      // units – extra harvester range for a truck standing at the end of its path (the deposit core is an
                             // inflated pathfinding obstacle: the path ends at the nearest free cell, farther than the range)
  harvestGiveUpTime: 3,      // s – a truck at the end of its path and still out of reach (even with slack) drops the order
  repairFullTolerance: 0.5,  // HP – a vehicle / building missing less than this counts as full (the UI shows rounded HP)
};
// --- [N1B] end ---

// --- [UISMALL] wall cost label at the cursor and the human player's avatar (docs/notes/ui-small.md) ---
export const UI_SMALL = {
  wallTip: {
    offsetX: 18,               // px right of the cursor
    offsetY: 22,               // px below the cursor
  },
  humanAvatar: {
    size: 64,                  // px: an uploaded picture is cropped to the centre square and scaled to size x size
    mime: 'image/jpeg',        // format of the stored data URL (must match dataUrlPattern)
    qualitySteps: [0.85, 0.7, 0.5, 0.3], // tried in order until the data URL fits maxDataLength
    netSize: 32,               // px: the thumbnail sent to the other players of a lobby (shown at most at AI_PLAYERS.avatar.sizes)
    netQualitySteps: [0.7, 0.5, 0.3, 0.15],
    netMaxLength: 1500,        // chars of that data URL: a room message / presence is limited to ~4 KiB (NET.maxMessageBytes)
    maxDataLength: 12000,     // chars of the stored / network data URL (a 64x64 JPEG is ~2-4 kB)
    background: '#ffffff',     // under transparent parts of an uploaded picture (JPEG has no alpha)
    maxFileBytes: 8000000,     // larger files are refused without being decoded
    dataUrlPattern: '^data:image/(?:jpeg|png|webp);base64,[A-Za-z0-9+/=]+$', // the only thing allowed into an <img src>
    previewColor: '#3ea6ff',   // team colour of the preview in Settings (the real team colour is used in games)
    // Neutral head silhouette (viewBox units of AI_PLAYERS.avatar.viewBox)
    head: { cx: 16, cy: 12.5, r: 5.5 },
    shoulders: { cx: 16, halfWidth: 8.5, bottom: 27, height: 7.5 },
    inkOpacity: 0.85,          // head and shoulders over the team colour
  },
};
SETTINGS_DEFAULTS.avatar = '';  // data URL of the uploaded picture, '' = silhouette (Profile.js validates it)
// --- [UISMALL] end ---

// --- [HOLOIDLE] idle builder button next to the idle crew button (Hud.js), enemy bay hologram (RobotProduction.js) ---
export const IDLE_BUILDER = {
  minIdleTime: 1.5,          // s without an order before a builder vehicle (construct ability) counts as idle
  icon: 'wrench',            // button face, icon name (the idle crew button uses 'worker')
};
// Idle drill truck (harvest ability, no order – a mining truck keeps its harvest order, so it is not counted)
export const IDLE_DRILL = {
  minIdleTime: 1.5,          // s without an order before a drill truck counts as idle
  icon: 'pickaxe',           // button face, icon name
};
// --- [HOLOIDLE] end ---

// --- [SELSET] double-click select, prefer combat units on drag, settings Save (docs/notes/select-settings.md) ---
export const SELECTION = {
  doubleClickTime: 0.35,       // s – second left click on the same own unit within this time selects all of its type on screen
  preferCombatDefault: true,   // profile default of settings.ui.preferCombatOnDrag
  screenMargin: 1,             // NDC half-extent a unit must project into to count as "on screen" (1 = the whole viewport)
};
SETTINGS_DEFAULTS.ui.preferCombatOnDrag = SELECTION.preferCombatDefault; // Profile.js only keeps keys that exist in the defaults
// --- [SELSET] end ---

// --- [MAPS] map list, ASCII maps, map preview and start picks (docs/notes/maps.md) ---
/**
 * Map registry (src/game/Map.js GameMap.load resolves ids). `file` = data/maps/<file>.json. Old ids keep working
 * through `aliases`. ASCII maps (a "rows" array in the file) are turned into map data by src/game/AsciiMap.js.
 */
/** Modes a map can be offered in (MAPS.list[].modes); MAP_MODE_ANY is only a validation argument = no mode filter */
export const MAP_MODES = { campaign: 'campaign', skirmish: 'skirmish', multiplayer: 'multiplayer' };
export const MAP_MODE_ANY = 'any';
export const MAPS = {
  // list item: { id, file (data/maps/<file>.json, a sub-folder is allowed: 'campaign/c_m01'), modes? (MAP_MODES values, default defaultModes) }
  list: [
    { id: 'gen_01AI', file: 'basic' },
    // Naming: Map<players>_<creation order among maps with that player count>; list sorted by players, then order
    { id: 'Map2_01', file: 'map2_01' },
    // Map2_02+ / Map4_03+ / Map6_03+: campaign locations made symmetric (tools/gen-maps.ps1 from docs/maps/blueprints)
    { id: 'Map2_02', file: 'map2_02' },   // Calorian basin (Mercury, M1)
    { id: 'Map2_03', file: 'map2_03' },   // Kova (asteroid, M8)
    { id: 'Map2_04', file: 'map2_04' },   // Ishtar (Venus, V1)
    { id: 'Map2_05', file: 'map2_05' },   // Docks (asteroid, V10)
    { id: 'Map2_06', file: 'map2_06' },   // Selene (Moon, Z2)
    { id: 'Map2_07', file: 'map2_07' },   // Battery (Moon, Z11)
    { id: 'Map2_08', file: 'map2_08' },   // Marineris (Mars, R1)
    { id: 'Map2_09', file: 'map2_09' },   // Ice mine (Mars, R4)
    { id: 'Map2_10', file: 'map2_10' },   // Shipyard (Mars, R7)
    { id: 'Map4_01', file: 'map4_01' },
    { id: 'Map4_02', file: 'map4_02' },   // same layout as Map4_01 on Mercury
    { id: 'Map4_03', file: 'map4_03' },   // Lakshmi islands (Venus, V3)
    { id: 'Map4_04', file: 'map4_04' },   // Archive bunker (interior, M7)
    { id: 'Map4_05', file: 'map4_05' },   // Terminal (Mercury, M3)
    { id: 'Map4_06', file: 'map4_06' },   // Swarm (asteroid, M11)
    { id: 'Map4_07', file: 'map4_07' },   // Aphrodite city (Venus, V9)
    { id: 'Map4_08', file: 'map4_08' },   // Dry river (Earth, Z7)
    { id: 'Map4_09', file: 'map4_09' },   // Canyons (Mars, R5)
    { id: 'Map4_10', file: 'map4_10' },   // Polar cap (Mars, R11)
    { id: 'Map4_11', file: 'map4_11' },   // Olympus (Mars, R13)
    { id: 'Map4_12', file: 'map4_12' },   // Volcanic cauldron (Venus, V11)
    { id: 'Map4_13', file: 'map4_13' },   // Crossroads (Mars, R9)
    { id: 'Map6_01', file: 'map6_01' },   // destroyed city (Venus)
    { id: 'Map6_02', file: 'map6_02' },   // ruined wasteland (Mars)
    { id: 'Map6_03', file: 'map6_03' },   // Red planet (Mars, R12)
    { id: 'Map8_01', file: 'map8_01' },   // city (Earth)
    { id: 'Map8_02', file: 'map8_02' },   // HELIOVRT node ring (asteroid, finale)
    // Campaign HELIOVRT (generated by tools/gen-maps.ps1 from docs/maps/blueprints; never offered in menus / lobby)
    { id: 'C_M01', file: 'campaign/c_m01', modes: [MAP_MODES.campaign] },
    { id: 'C_M02', file: 'campaign/c_m02', modes: [MAP_MODES.campaign] },
    { id: 'C_M03', file: 'campaign/c_m03', modes: [MAP_MODES.campaign] },
    { id: 'C_M04', file: 'campaign/c_m04', modes: [MAP_MODES.campaign] },
    { id: 'C_M05', file: 'campaign/c_m05', modes: [MAP_MODES.campaign] },
    { id: 'C_M06', file: 'campaign/c_m06', modes: [MAP_MODES.campaign] },
    { id: 'C_M07', file: 'campaign/c_m07', modes: [MAP_MODES.campaign] },
    { id: 'C_M08', file: 'campaign/c_m08', modes: [MAP_MODES.campaign] },
    { id: 'C_M09', file: 'campaign/c_m09', modes: [MAP_MODES.campaign] },
    { id: 'C_M10', file: 'campaign/c_m10', modes: [MAP_MODES.campaign] },
    { id: 'C_M11', file: 'campaign/c_m11', modes: [MAP_MODES.campaign] },
    { id: 'C_M12', file: 'campaign/c_m12', modes: [MAP_MODES.campaign] },
    { id: 'C_M13', file: 'campaign/c_m13', modes: [MAP_MODES.campaign] }, // finale sector CORE
    { id: 'C_V01', file: 'campaign/c_v01', modes: [MAP_MODES.campaign] },
    { id: 'C_V02', file: 'campaign/c_v02', modes: [MAP_MODES.campaign] },
    { id: 'C_V03', file: 'campaign/c_v03', modes: [MAP_MODES.campaign] },
    { id: 'C_V04', file: 'campaign/c_v04', modes: [MAP_MODES.campaign] },
    { id: 'C_V05', file: 'campaign/c_v05', modes: [MAP_MODES.campaign] },
    { id: 'C_V06', file: 'campaign/c_v06', modes: [MAP_MODES.campaign] },
    { id: 'C_V07', file: 'campaign/c_v07', modes: [MAP_MODES.campaign] },
    { id: 'C_V08', file: 'campaign/c_v08', modes: [MAP_MODES.campaign] },
    { id: 'C_V09', file: 'campaign/c_v09', modes: [MAP_MODES.campaign] },
    { id: 'C_V10', file: 'campaign/c_v10', modes: [MAP_MODES.campaign] },
    { id: 'C_V11', file: 'campaign/c_v11', modes: [MAP_MODES.campaign] },
    { id: 'C_V12', file: 'campaign/c_v12', modes: [MAP_MODES.campaign] }, // finale sector SHIELD
    { id: 'C_Z01', file: 'campaign/c_z01', modes: [MAP_MODES.campaign] },
    { id: 'C_Z02', file: 'campaign/c_z02', modes: [MAP_MODES.campaign] },
    { id: 'C_Z03', file: 'campaign/c_z03', modes: [MAP_MODES.campaign] },
    { id: 'C_Z04', file: 'campaign/c_z04', modes: [MAP_MODES.campaign] },
    { id: 'C_Z05', file: 'campaign/c_z05', modes: [MAP_MODES.campaign] },
    { id: 'C_Z06', file: 'campaign/c_z06', modes: [MAP_MODES.campaign] },
    { id: 'C_Z07', file: 'campaign/c_z07', modes: [MAP_MODES.campaign] },
    { id: 'C_Z08', file: 'campaign/c_z08', modes: [MAP_MODES.campaign] },
    { id: 'C_Z09', file: 'campaign/c_z09', modes: [MAP_MODES.campaign] },
    { id: 'C_Z10', file: 'campaign/c_z10', modes: [MAP_MODES.campaign] },
    { id: 'C_Z11', file: 'campaign/c_z11', modes: [MAP_MODES.campaign] },
    { id: 'C_Z12', file: 'campaign/c_z12', modes: [MAP_MODES.campaign] },
    { id: 'C_Z13', file: 'campaign/c_z13', modes: [MAP_MODES.campaign] }, // finale sector BREACH
    { id: 'C_R01', file: 'campaign/c_r01', modes: [MAP_MODES.campaign] },
    { id: 'C_R02', file: 'campaign/c_r02', modes: [MAP_MODES.campaign] },
    { id: 'C_R03', file: 'campaign/c_r03', modes: [MAP_MODES.campaign] },
    { id: 'C_R04', file: 'campaign/c_r04', modes: [MAP_MODES.campaign] },
    { id: 'C_R05', file: 'campaign/c_r05', modes: [MAP_MODES.campaign] },
    { id: 'C_R06', file: 'campaign/c_r06', modes: [MAP_MODES.campaign] },
    { id: 'C_R07', file: 'campaign/c_r07', modes: [MAP_MODES.campaign] },
    { id: 'C_R08', file: 'campaign/c_r08', modes: [MAP_MODES.campaign] },
    { id: 'C_R09', file: 'campaign/c_r09', modes: [MAP_MODES.campaign] },
    { id: 'C_R10', file: 'campaign/c_r10', modes: [MAP_MODES.campaign] },
    { id: 'C_R11', file: 'campaign/c_r11', modes: [MAP_MODES.campaign] },
    { id: 'C_R12', file: 'campaign/c_r12', modes: [MAP_MODES.campaign] },
    { id: 'C_R13', file: 'campaign/c_r13', modes: [MAP_MODES.campaign] },
    { id: 'C_R14', file: 'campaign/c_r14', modes: [MAP_MODES.campaign] }, // finale sector REAR
  ],
  // Old ids (saved profiles, lobby settings) keep working
  aliases: { basic: 'gen_01AI', Map02: 'Map2_01', Map03: 'Map4_01', Map04: 'Map6_01', Map05: 'Map8_01', Map06: 'Map6_02' },
  defaultMap: 'gen_01AI',
  defaultModes: [MAP_MODES.skirmish, MAP_MODES.multiplayer], // maps without "modes" (must contain the default map's modes)
  // Per-map ore richness (map file key "oreMultiplier"): scales the starting amount of every deposit of the map
  // (incl. the super node); multiplies with the lobby ORE_MULTIPLIER. 1 = unchanged, <1 poorer, >1 richer map
  oreMultiplier: { default: 1, min: 0.25, max: 4 },
  ascii: {
    cellSize: 7,               // units per character (current map 900 units ≈ 130 characters)
    chars: { wall: '#', grass: '?', concrete: '.', start: 'S', field: 'o', fieldCore: '+', rift: '-' },
    padChar: '#',              // short rows / non-square grids are padded with this
    wallHeight: 12.3,          // units – height of '#' blocks ([A8] 1.5 × mech height, PROC_MAP_FX; simulation: LOS / wall stops)
    wallHeightJitter: 0.12,    // ± share of wallHeight per block (fixed per map; stays above LOS.minHeight)
    riftDepth: 6,              // units the terrain sinks under '-' cells (visual; ground units cannot enter)
    // Ground tint per cell type, mixed into the terrain colour by tintStrength
    colors: { grass: 0x5a5c48, concrete: 0x757672, field: 0x5c5440, fieldCore: 0x66523a, rift: 0x1a1918, wall: 0x2f302f }, // [A8-style] dead, desaturated
    tintStrength: 0.75,
    terrain: { hillAmplitude: [2, 3], flatRadius: 80, flatFalloff: 100 }, // gentler hills than MAP.terrain ([C8] falloff was 60)
    // Starts are pushed away from walls until no '#' cell is within startClearance (room for the base behind the
    // start: START_LAYOUT centerCommand forward −75), at most startMaxShift
    startClearance: 100,       // units
    startMaxShift: 120,        // units
    // Ore fields ('o' + '+' connected areas): deposits = round(cells / cellsPerDeposit) in [1, maxPerField],
    // placed on '+' cells (else 'o') from the match seed, at least minSpacing cells apart
    cellsPerDeposit: 100,
    maxPerField: 4,
    minSpacing: 5,             // cells
    deposit: { radius: 7, amount: 6000, rateFactor: 1, maxHarvesters: 3 },
    // superNode "auto" (default): the field whose centre is nearest the map centre becomes the super node when it
    // is closer than superNodeMaxCenterShare × map size; "none" = no super node; { col, row } = that cell
    superNodeMaxCenterShare: 0.12,
    superNode: { radius: 40, coreRadius: 12, ore: { amount: 40000, rateFactor: 2, maxHarvesters: 8 } },
    riftMovementTypes: ['hover', 'air'], // stats mobility.movementType that may cross '-' cells
  },
  preview: {
    size: 260,                 // px (square) of the map preview in New game / lobby
    startRadius: 9,            // px – clickable start marker
    hitRadius: 14,             // px – click within this distance picks the start
    startFill: 'rgba(223, 230, 238, 0.25)',
    startStroke: '#dfe6ee',
    labelColor: '#0b0f14',
    labelFont: 'bold 11px sans-serif',
    selectedStroke: '#ffd166',
    fieldColor: 'rgba(214, 160, 70, 0.55)', // ore fields of non-ASCII maps (deposit circles)
    depositRadius: 3,          // px – deposit dot on non-ASCII maps
    planetLabelFont: 'bold 12px sans-serif', // planet name in the corner of the preview (maps with a planet)
    planetLabelColor: '#ffffff',
    planetLabelShadow: 'rgba(0, 0, 0, 0.8)',
    planetLabelPad: 8,         // px from the corner
  },
};

/**
 * Planet looks. A map file may name one in "planet" (key of MAP_PLANETS); maps without it look as before.
 * colors  – ground tint per cell type (replace MAPS.ascii.colors, also used by the minimap / preview); wall = tint under '#'
 * ridge   – colour of the wall blocks (replaces MAP.ridge.color)
 * sky     – scene background + fog colour and fog distance (units; none = no fog, far distance used for the background only)
 * sun     – directional light colour + intensity;  hemi – ambient (sky colour, ground colour, intensity)
 * i18n key of the planet name: `${MAP_PLANET_I18N_PREFIX}<planet>` (shown in map selection)
 */
export const MAP_PLANET_I18N_PREFIX = 'planet.';
export const MAP_PLANETS = {
  earth: {
    colors: { grass: 0x5f6150, concrete: 0x7a7b79, field: 0x5f5842, fieldCore: 0x6b563a, rift: 0x1a1918, wall: 0x2e3032 }, // [A8-style] dead, built-up
    ridge: 0x6b6d70,
    sky: { color: 0x9fb8c9, fogNear: 700, fogFar: 2200 },
    sun: { color: 0xfff4e0, intensity: 2.2 },
    hemi: { sky: 0xdde8ff, ground: 0x3a3326, intensity: 0.9 },
  },
  mars: {
    colors: { grass: 0x8c5a3e, concrete: 0x926c52, field: 0x6a4a3a, fieldCore: 0x784a30, rift: 0x241410, wall: 0x3a2a26 }, // [A8-style]
    ridge: 0x7d3b28,
    sky: { color: 0xc98b66, fogNear: 450, fogFar: 1500 },
    sun: { color: 0xffc99a, intensity: 2.0 },
    hemi: { sky: 0xf0b890, ground: 0x4a2a1e, intensity: 0.85 },
  },
  venus: {
    colors: { grass: 0x76744a, concrete: 0x8a8456, field: 0x6b6040, fieldCore: 0x7a6330, rift: 0x24220f, wall: 0x3a3820 }, // [A8-style]
    ridge: 0x7a7030,
    sky: { color: 0xb9ae52, fogNear: 180, fogFar: 950 },
    sun: { color: 0xf2e08a, intensity: 1.3 },
    hemi: { sky: 0xd8cf7a, ground: 0x4a4420, intensity: 0.8 },
  },
  mercury: {
    colors: { grass: 0x6a6968, concrete: 0x8a8885, field: 0x5e564f, fieldCore: 0x6c5e4c, rift: 0x121212, wall: 0x3a3938 }, // [A8-style]
    ridge: 0x5c5b59,
    sky: { color: 0x050506, fogNear: null, fogFar: null }, // black sky, no fog
    sun: { color: 0xffffff, intensity: 3.2 },
    hemi: { sky: 0xb8b8c0, ground: 0x2a2826, intensity: 0.35 },
  },
  // New planets (campaign maps): all values are estimates, to be tuned by eye
  moon: { // grey regolith, black sky without fog, cold hard light
    colors: { grass: 0x6e6e70, concrete: 0x8c8c8e, field: 0x5f5b58, fieldCore: 0x6c635a, rift: 0x0e0e10, wall: 0x38383b },
    ridge: 0x58585b,
    sky: { color: 0x020203, fogNear: null, fogFar: null },
    sun: { color: 0xe8f0ff, intensity: 3.0 },
    hemi: { sky: 0xa8b0c0, ground: 0x242426, intensity: 0.3 },
  },
  asteroid: { // black rock, black space; a rift is starry darkness
    colors: { grass: 0x3c3a3a, concrete: 0x55524f, field: 0x4a4038, fieldCore: 0x5a4a38, rift: 0x000000, wall: 0x1e1d1d },
    ridge: 0x2e2c2c,
    sky: { color: 0x000000, fogNear: null, fogFar: null },
    sun: { color: 0xfff0dc, intensity: 2.6 },
    hemi: { sky: 0x8890a0, ground: 0x181616, intensity: 0.28 },
  },
  // Underground / deck look (estimates, tune by eye): neutral concrete-grey floor, walls LIGHTER than the floor so
  // corridors read, low ambient, dim main light, short dark fog
  interior: { // bunker: dim warm light
    colors: { grass: 0x5c5d60, concrete: 0x68696d, field: 0x5f5e5a, fieldCore: 0x686560, rift: 0x08080a, wall: 0xa0a1a5 },
    ridge: 0xa8a9ad,
    sky: { color: 0x050505, fogNear: 120, fogFar: 520 },
    sun: { color: 0xfff1e2, intensity: 0.9 },       // neutral-warm, so the grey floor stays grey
    hemi: { sky: 0xc4c2c0, ground: 0x1e1e1f, intensity: 0.34 },
  },
  station: { // like interior, colder and metallic
    colors: { grass: 0x4c5056, concrete: 0x5a5f66, field: 0x535457, fieldCore: 0x5d5b58, rift: 0x06080a, wall: 0xa4acb8 },
    ridge: 0xaab2be,
    sky: { color: 0x040608, fogNear: 140, fogFar: 600 },
    sun: { color: 0xcfe0ff, intensity: 0.95 },
    hemi: { sky: 0x90a8c8, ground: 0x181b20, intensity: 0.32 },
  },
};
// --- [MAPS] end ---

// --- [A8-terrain] terrain type layer of a map (docs/blocks/A8.md; speed / path cost: [A14-terrain] below) ---
// Map file key "terrainTypes": { cellSize, cols, rows: string[] } – one RLE string per grid row (row 0 = −Z, column 0 = −X),
// "<count><code>" pairs (count omitted = 1), e.g. "40s12d3l"; the grid is the navigation grid (ASCII maps: the padded
// character grid). Maps without the key (or with a wrong size) are all `solid`. Index = position in `types`.
// Map file key "lavaCracks": [{ points: [[col, row], …], width }] – flat lava fissures (grid cells, floats; visual only).
export const MAP_TERRAIN = {
  types: ['solid', 'dust', 'rubble', 'mud', 'ice', 'lavaEdge'],
  codes: { solid: 's', dust: 'd', rubble: 'r', mud: 'm', ice: 'i', lavaEdge: 'l' },
  defaultType: 'solid',
  // tint of each type on the terrain / minimap (mixed into the planet ground colour; solid = no extra tint)
  colors: { solid: null, dust: 0xb08a5a, rubble: 0x5a5550, mud: 0x3d3326, ice: 0xb8d4e0, lavaEdge: 0x7a2a12 },
  tintStrength: 0.45,
};
// --- [A8-terrain] end ---

// --- [A14-terrain] terrain difficulty: speed factor per terrain type and chassis class, weighted A* (docs/notes/a14-terrain-sim.md) ---
// Numbers live in stats.json rules.terrain.speed[type][class] (missing = 1, 0 = impassable); the type list is MAP_TERRAIN.types.
export const TERRAIN_COST = {
  weightedPath: true,      // false = A* with uniform cost (as before A14; read when findPath runs); speed factors still apply
  classes: ['legs', 'wheels', 'tracks', 'hover', 'air'], // chassis classes (index = column of the factor table)
  weightedClasses: ['legs', 'wheels', 'tracks', 'hover'], // classes with a cost grid (air flies straight, never weighted)
  movementClasses: ['hover', 'air'], // mobility.movementType values that are a class of their own
  legsClass: 'legs',       // mechs and crews (stats with loadCapacity / squadSize)
  defaultChassis: 'tracks', // ground vehicle without mobility.chassis
  unweightedClass: 'air',  // factor always 1 whatever the data says
  escapeFactor: 0.25,      // speed factor on an impassable cell (0 in data) – the unit drives out instead of sticking there
  sampleStep: 0.5,         // cells – step of the terrain cost samples along a segment (line of sight shortcuts)
  shortcutTolerance: 0.02, // share – a straight shortcut may cost this much more than the planned path (sampling noise)
  shortcutSlack: 1,        // cells (× the cheapest cell cost) added to that limit when smoothing: the unit / goal is not
                           // at a cell centre, the A* costs are measured between centres
};
// --- [A14-terrain] end ---

// --- [A14-ui] terrain label at the cursor (src/ui/TerrainLabel.js, docs/notes/a14-terrain-ui.md) ---
export const TERRAIN_UI = {
  offsetX: 16,            // px from the cursor (right)
  offsetY: 36,            // px from the cursor (down; below the wreck tooltip offset)
  pickInterval: 0.1,      // s between ground raycasts (camera moves under a still cursor)
  maxClasses: 3,          // classes listed in one label
  hideTypes: ['solid'],   // types shown only when a unit is selected
  decimals: 2,            // max decimals of the multiplier
};
// --- [A14-ui] end ---

// --- [A8-style] near-future map look: stone walls, lava cracks, terrain type tint (src/game/Map.js, docs/notes/a8-map-visual.md) ---
export const MAP_STYLE = {
  wallChunk: 360,        // units – walls / rocks are merged into one mesh per square chunk of this size (draw calls + culling)
  wallSeed: 101,         // seed offset of the uneven wall tops (+ obstacle index)
  wallSink: 0.5,         // units the wall base is buried below the lowest terrain point of its footprint
  rockWidthFactor: 1.8,  // rock block width = radius × factor (blocks of stone instead of icosahedrons)
  lavaStep: 4,           // units – cracks are resampled to this step so the flat ribbon follows the terrain
  lavaLift: 0.45,        // units above the terrain (lava ribbon)
  rimLift: 0.6,          // units above the terrain (glow rim, above the lava)
  rimWidthFactor: 2.2,   // rim ribbon width = crack width × factor
  lavaRenderOrder: 1,
  rimRenderOrder: 2,
  minimapLava: { color: 'rgba(255, 110, 30, 0.9)', minWidth: 1 }, // px – crack lines on the minimap / preview
};
// --- [A8-style] end ---

// --- [K11-terrain] terrain look: smooth painted type transitions + procedural detail (src/render/terrain/, docs/notes/k11-terrain.md) ---
// Visual only (never read by the simulation). Layer colours come from the planet palette (MAP_PLANETS[p].colors /
// MAPS.ascii.colors; A8 types: MAP_TERRAIN.colors mixed into the base ground by typeTint); this section holds the shape.
export const TERRAIN_LOOK = {
  enabled: true,               // false = old vertex-colour look
  debugTiming: false,          // true = console timing of masks, detail textures, rock field / meshes (load time)
  lowQualityLevels: ['low'],   // effective building quality levels (Graphics.getBuildingQuality) that use the simple path
  // mask layout (shader slots: ascii 4, types 4, extra 3). Names = CELL keys (AsciiMap) / MAP_TERRAIN.types
  channels: {
    ascii: ['concrete', 'field', 'fieldCore', 'rift'],
    types: ['dust', 'rubble', 'mud', 'ice'],
    extra: ['lavaEdge'],
    wallCell: 'wall',          // cells that cast the contact shadow (wall AO)
  },
  baseLayer: 'grass',          // palette key of the base ground (everything not covered by another layer)
  mask: {
    texelsPerCell: 4,          // mask resolution per map cell (lowered automatically to fit maxSize)
    maxSize: 1024,             // px – largest mask texture side
    blendWidth: 3.5,           // units – blur radius of the type masks (rounded corners, transition width)
    blurPasses: 2,             // box blur passes (2 ≈ triangle, 3 ≈ Gaussian)
    wallAoWidth: 5,            // units – blur radius of the wall contact shadow
  },
  edge: {
    noise: 0.9,                // how far noise moves the transition edge (share of the soft ramp)
    softness: 0.14,            // half width of the sharpened ramp (0.5 = as blurred, small = crisp edge)
    scale: 46,                 // units – tile of the edge noise (larger = longer waves)
    heightBlend: 0.35,         // how much the detail height decides the transition (ground grows into joints / cracks)
    depth: 0.12,               // blend depth of the height blend (small = crisp, large = soft mix)
  },
  detail: {
    size: 512,                 // px – side of the two detail textures
    anisotropy: 4,
    seed: 1311,
    fineScale: 10,             // units – tile of detail1 (grain, pebbles, blotches, scratches)
    coarseCells: 4,            // map cells per tile of detail2 (slabs = one per cell, cracks, tufts)
    coarseScaleFallback: 7,    // units per "cell" when the map has no grid
    macroScale: 380,           // units – tile of the macro variation (against visible tiling)
    macroStrength: 0.22,       // ± brightness share of the macro variation
    macroBlotch: 0.45,         // share of the macro noise in the blotch mix (large stains)
    grain: { period: 8, octaves: 5 },
    blotch: { period: 3, octaves: 4, contrast: 0.2 },
    pebbles: { cells: 30, chance: 0.55, radius: [0.18, 0.46] }, // smaller, more varied (round 2: "pimples" on the Moon)
    scratches: { count: 70, length: [0.04, 0.16], width: 1.3, strength: [0.4, 1] }, // length = share of the tile
    slabs: { splitChance: 0.3, jointWidth: 2.2, chip: 0.6, chipPeriod: 12 }, // px
    cracks: { cells: 5, width: 2.2, warp: 0.06, warpPeriod: 6, presence: 0.48, presencePeriod: 3, fineStrength: 0.6 },
    tufts: { count: 1400, radius: [0.008, 0.026], power: 1.0 }, // radius = share of the tile
  },
  bump: { strength: 1.6, fadeNear: 220, fadeFar: 520 }, // units of view distance where the bump fades out
  wallAo: 0.45,                // darkening at walls
  scree: { strength: 0.85, from: 0.08, to: 0.45, bump: 0.12 }, // rock-coloured gravel at wall feet (wall proximity range)
  typeTint: 0.6,               // A8 type colour share over the base ground colour
  // Layer recipes (0..1 unless noted): blotch = colour → colorB by stains, grain = fine tone, pebbles, scratches,
  // slabs = slab joints, slabTone = per-slab tone, cracks, tufts = clumps in colorC; height = blend height,
  // bump = relief depth (units), rough = roughness, settle = overlay fills low spots, opacity = overlay strength,
  // glow / glowIntensity = emissive colour in cracks. colorB = color × shadeB (→ tintB by tintBMix), colorC likewise.
  layerDefaults: {
    color: null, shadeB: 0.78, tintB: null, tintBMix: 0, shadeC: 1.15, tintC: null, tintCMix: 0,
    blotch: 0.4, grain: 0.2, pebbles: 0, scratches: 0, slabs: 0, slabTone: 0, cracks: 0, tufts: 0,
    height: 0.45, bump: 0.05, rough: 0.95, settle: 0, opacity: 0.9, glow: null, glowIntensity: 0,
  },
  layers: {
    grass: { blotch: 0.55, grain: 0.22, pebbles: 0.12, cracks: 0.05, tufts: 0.8, shadeB: 0.85, tintB: 0x8a7c55, tintBMix: 0.3, tintC: 0x6c7848, tintCMix: 0.35, bump: 0.06, rough: 0.97 },
    concrete: { height: 0.55, blotch: 0.45, grain: 0.16, pebbles: 0.04, scratches: 0.5, slabs: 1, slabTone: 0.16, cracks: 0.75, bump: 0.05, rough: 0.88 },
    field: { height: 0.4, blotch: 0.5, grain: 0.3, pebbles: 0.7, scratches: 0.1, cracks: 0.15, shadeB: 0.8, bump: 0.08, rough: 1 },
    fieldCore: { height: 0.42, blotch: 0.6, grain: 0.32, pebbles: 0.9, cracks: 0.2, shadeB: 0.75, bump: 0.09, rough: 1 },
    rift: { height: 0.1, blotch: 0.4, grain: 0.35, pebbles: 0.3, cracks: 0.9, shadeB: 0.6, bump: 0.1, rough: 1 },
    dust: { height: 0.3, blotch: 0.4, grain: 0.12, pebbles: 0.05, scratches: 0.05, settle: 1, bump: 0.03, rough: 1 },
    rubble: { height: 0.6, blotch: 0.5, grain: 0.3, pebbles: 1, cracks: 0.3, bump: 0.12, rough: 1 },
    mud: { height: 0.25, blotch: 0.6, grain: 0.15, pebbles: 0.1, settle: 0.6, shadeB: 0.7, bump: 0.04, rough: 0.55 },
    ice: { height: 0.5, blotch: 0.35, grain: 0.1, cracks: 0.6, shadeB: 0.9, bump: 0.04, rough: 0.35 },
    lavaEdge: { height: 0.35, blotch: 0.5, grain: 0.3, cracks: 1, opacity: 0.95, bump: 0.08, rough: 0.9, glow: 0xff5a14, glowIntensity: 1.2 },
  },
  // Surface styles: per-layer overrides of `layers` (planets without a style use the plain recipes)
  styles: {
    // Earth / maps without a planet: greener living grass with clear tufts and dry patches (palette colour stays for the minimap)
    temperate: { grass: { color: 0x56683a, grain: 0.3, blotch: 0.65, tufts: 1, shadeB: 0.85, tintB: 0x857a4c, tintBMix: 0.4, tintC: 0x76973f, tintCMix: 0.6 } },
    regolith: { grass: { tufts: 0, pebbles: 0.55, grain: 0.5, blotch: 0.6, cracks: 0.08, shadeB: 0.7, bump: 0.1, tintB: null, tintC: null } },
    rock: { grass: { tufts: 0, pebbles: 0.75, grain: 0.45, cracks: 0.4, shadeB: 0.7, bump: 0.12, tintB: null, tintC: null } },
    desert: { grass: { tufts: 0, pebbles: 0.85, grain: 0.55, blotch: 0.85, cracks: 0.2, shadeB: 0.68, bump: 0.12, tintB: null, tintC: null } },
    sulfur: { grass: { tufts: 0, pebbles: 0.35, grain: 0.4, cracks: 0.55, blotch: 0.85, shadeB: 0.75, bump: 0.1, tintB: 0x9a8a3a, tintBMix: 0.45, tintC: null } },
    deck: {
      grass: { tufts: 0, pebbles: 0, grain: 0.1, slabs: 0.7, slabTone: 0.1, scratches: 0.4, cracks: 0.1, tintB: null, tintC: null },
      concrete: { slabs: 1, cracks: 0.3 },
    },
  },
  planetStyle: { earth: 'temperate', mercury: 'regolith', moon: 'regolith', asteroid: 'rock', mars: 'desert', venus: 'sulfur', interior: 'deck', station: 'deck' },
  defaultStyle: 'temperate',   // style of maps without a planet / planets not listed
};

// Natural rock for walls ('#' boxes), rock blocks and rubble (src/render/terrain/RockGeometry.js, RockMaterial.js).
// Geometry is visual only: nav / LOS / wall lines still use the obstacle boxes; the crest stays near the obstacle height.
export const ROCK_LOOK = {
  enabled: true,               // false = old masonry blocks (MapFx stone)
  latticePerCell: 2,           // wall vertices per map cell along x / z (world lattice, 2 = 3.5 units on 7-unit cells)
  localStep: 3,                // units – vertex spacing of rocks / rubble (and walls of maps without a grid)
  verticalStep: 3.5,           // units – vertical vertex spacing of the faces
  minRows: 3,                  // at least this many vertical segments per face
  faceInset: 1.2,              // units – wall faces are tested this far from their ends for "covered by a neighbour"
  faceHidden: 0.6,             // units – a face whose whole tested line is this deep inside the wall mass is left out
  deepFrom: 6,                 // units inside the wall: the crest starts following the coarse lattice (bilinear) …
  deepTo: 8,                   // … and follows it fully from here (must be ≥ edgeBand: no sideways relief there)
  deepMargin: 1,               // units of safety: a lattice cell is drawn coarse when its corners are ≥ deepTo + cell/2 + this deep
  fieldTexel: 1.75,            // units – raster of the wall distance / height field (raised automatically to fit fieldMax)
  fieldMax: 1024,              // px – largest field side
  heightBlur: 5,               // units – the per-wall heights are smoothed over this radius (no steps between pieces)
  edgeBand: 4,                 // units – how deep from the wall face the side relief reaches
  crestDrop: 0.22,             // share of the height the crest falls towards the face (rounded, broken top edge)
  crestWidth: 3.5,             // units from the face over which the crest rises to full height
  topNoise: 0.14,              // ± share of the height (uneven top)
  topScale: 9,                 // units – feature size of the top noise
  plateauNoise: 0.18,          // ± share of the height: low swell deep inside wide walls (no flat slab tops)
  plateauScale: 30,            // units – feature size of that swell
  sideAmp: 1.3,                // units – sideways relief of the faces (noise)
  sideScale: 5,                // units – feature size of the side noise
  taper: 0.9,                  // units the face leans in towards the top
  flare: 1.6,                  // units the foot spreads out (talus)
  overhang: 0.7,               // extra outward noise on the upper part (small overhangs)
  strataSpacing: 2.6,          // units – height of the rock layers (ledges in the silhouette)
  strataDepth: 0.45,           // units – ledge depth
  footHeight: 2.2,             // units above the terrain where the rock blends into the ground colour
  // shape details of the displacement (RockGeometry): rounded-box radius share of standalone rocks, min height (units),
  // plateau swell ramp (× crestWidth), overhang band (share of the height) and noise scale (× sideScale),
  // strata noise scale (× sideScale) / warp (layers), ledge profile (smoothstep edges within one layer)
  shape: {
    roundShare: 0.55, minHeight: 0.2, plateauRamp: 3, overhangFrom: 0.55, overhangTo: 0.9, overhangScale: 0.6,
    strataNoiseScale: 2, strataWarp: 0.8, ledge: [0.2, 0.55, 0.75],
  },
  noiseSeed: 7331,             // + map seed (MAP_STYLE.wallSeed + map id hash)
  rubble: { noise: 1.6, crestDrop: 0.45, taper: 0.4 }, // overrides for blockArea rubble heaps (local mode)
  boulder: { crestDrop: 0.35, sideAmp: 1.1 },          // overrides for round rocks (obstacles with radius)
  material: {
    fineScale: 6,              // units – triplanar tile of the fine detail (detail1)
    coarseScale: 22,           // units – triplanar tile of cracks / tone (detail2)
    macroScale: 160,           // units – large colour variation
    grain: 0.35, blotch: 0.55, cracks: 0.9, strataContrast: 0.28, strataLine: 0.5, strataWarp: 1.4,
    shadeB: 0.62,              // colorB (blotches) = rock colour × shadeB
    topDust: 0.55,             // up-facing surfaces take the ground colour (dust / moss on top)
    footBlend: 0.7,            // ground colour at the foot (footHeight)
    bump: 0.085,               // units – relief depth (cracks, strata)
    roughness: 0.95,
    colorBoost: 1.25,          // rock colour = planet ridge colour × boost (the detail darkens it again)
  },
};
// --- [K11-terrain] end ---

// --- [SHIFT_BATCH] Shift + click on a production button queues several pieces (BuildMenu / RobotProduction) ---
export const SHIFT_BATCH = {
  count: 5, // pieces queued by one Shift + left click (each one is a normal queueUnit / queuePart command)
};
// --- [SHIFT_BATCH] end ---

// --- [B4] diplomacy menu, resource tribute to allies, player stats above the minimap (docs/notes/b4-diplomacy.md) ---
export const DIPLOMACY = {
  commandType: 'sendTribute',        // src/game/commands/diplomacyCommands.js (loss in stats.json rules.diplomacy.tributeLoss)
  maxAmount: 1000000,                // sanity cap of one tribute command (whole units)
  flowKinds: { sent: 'tributeSent', received: 'tributeReceived' }, // Economy.add kinds → MatchStats tribute record
  ui: {
    steps: [10, 100, 500],           // +/- buttons of the amount picker (Shift + click = ×shiftStepFactor)
    shiftStepFactor: 10,
    defaultAmount: 100,
    refreshMs: 500,                  // live values while the menu is open (own resources, preview, states)
    fallbackColor: '#808080',        // swatch of a team without a valid #rrggbb colour
    percent: 100,                    // share → percent in the loss hint
  },
};
export const PLAYER_STATS_BAR = {
  refreshSeconds: 1,                 // values are re-read this often (real seconds, UI only)
  // "value" of a team = weighted MatchStats: resources gathered + enemy kills + finished research
  score: { gathered: 0.1, unitKill: 10, structureKill: 25, research: 50 },
  compactFrom: 10000,                // values from here on are shown as 12.3k
  compactDivisor: 1000,
  compactDecimals: 1,
  fallbackColor: '#808080',          // swatch of a team without a valid #rrggbb colour
};
// --- [W3] queue frame above the player statistics (src/ui/QueueFrame.js, queue.css) ---
export const QUEUE_FRAME = {
  right: 25,                         // [css] base px from the right edge (same as #player-stats-bar)
  width: 255,                        // [css] base px (same as #player-stats-bar)
  gapAboveStats: 6,                  // base px between the frame and the top of the statistics bar
  statsBottom: 305,                  // base px from the bottom edge to the bottom of the statistics bar (hud.css #player-stats-bar)
  maxHeight: 360,                    // [css] base px; more groups scroll inside the frame
  cell: 38,                          // [css] base px: one queue item icon
  maxBuildsShown: 12,                // constructions of the builders listed (the rest is counted)
  progressDecimals: 0,               // seconds left in a tooltip
  percent: 100,
};
// --- [W3] end ---
// --- [B4] end ---

// --- [D2] economy alerts (src/ui/EconomyAlerts.js) ---
export const ECONOMY_ALERTS = {
  refreshMs: 250,                    // DOM refresh interval of the alert banners
  flowDecimals: 1,                   // decimals of income/drain per second in the energy tooltip
};
// --- [D2] end ---

// --- [N6-jump] jet movement ([R2]: Jetpack torso 'flight', [A15] speed legs 'hopRun' – docs/notes/n6-jumpjet.md) ---
export const JUMP_JET = {
  flight: {                          // short flight over any obstacle (walls, cliffs, rifts, buildings)
    defaultSpeed: 30,                // units/s – horizontal flight speed when the ability has no `speed`
    defaultHeight: 30,               // units – cruise height above the takeoff → landing line when no `height`
    minDuration: 1.2,                // s – shortest flight (takeoff + landing still show)
    climbShare: 0.3,                 // share of the flight time spent climbing (and the same share descending)
    pathPenalty: 25,                 // units – extra path cost of one flight, so a short walk around is preferred
    rangeSlack: 12,                  // units – takeoff may be this much farther than planned (≥ 1.5 nav cells)
    takeoffFacing: 20,               // degrees – the mech first turns to the landing point within this angle
  },
  hop: {                             // running hop over a low obstacle (rift) without stopping
    defaultHeight: 5,                // units – apex of the hop arc when the ability has no `height` (visual only)
    pathPenalty: 3,                  // units – extra path cost of one hop (a walk around of equal length wins)
    leaveDistance: 20,               // units – off the hop line farther than this (pushed / re-routed) ends the hop
  },
};
// --- [N6-jump] end ---

// --- [A16] part mechanics: attack charge (legs 'charge'), photon deflector ('deflect'), flame cone (weapon `cone`) –
// docs/notes/a16-a2-mechanics.md. Balance numbers live in data/stats.json (abilities, rules.combat.deflect); here only
// fallbacks for missing ability fields and the look of the effects. ---
export const A16 = {
  charge: {
    defaultSpeedFactor: 2.5,         // × moveSpeed during a charge when the ability has no `speedFactor`
    defaultMaxDuration: 1.5,         // s – longest charge when the ability has no `maxDuration`
    accelerationFactor: 4,           // × mobility.acceleration while charging (bursts off at once)
    startFacing: 35,                 // degrees – starts only when the target is within this angle of the facing
  },
  cone: {
    defaultAngle: 40,                // degrees – full cone angle when the weapon's `cone` has no `angle`
  },
  fx: {                              // visual only (Effects.flameCone / deflect flash)
    flamePerShot: 9,                 // flame puffs per cone tick (one tick per burst shot)
    flameLife: [0.35, 0.6],          // s – life range of one puff (the puff travels range / life)
    flameSize: [0.6, 3.2],           // start → end size of a puff (units)
    flameRise: 2,                    // units/s – slight lift of the puffs
    flameDrag: 1.2,
    flameColorNear: [1, 0.85, 0.45], // rgb 0..1 at the nozzle (glow pool: additive, fades out)
    flameColorFar: [1, 0.32, 0.08],  // rgb at the end of the cone
    deflectFlashSize: 0.35,          // × VFX.energyImpact size of the flash where a shot bounces off
  },
};
// --- [A16] end ---

// --- [AB1-W1] part abilities shield / areaShield / guard / evasion / regen (src/game/Shields.js, docs/notes/ab1-w1-sim.md).
// Balance numbers live in data/stats.json (abilities, rules.combat.guardMinFactor); here only rule fallbacks and FX geometry. ---
export const ABILITIES = {
  damageTypeBits: { physical: 1, energy: 2 }, // bit mask of the damage types a shield absorbs (Shields.js, no strings in the tick)
  epsilon: 1e-6,                     // damage / hp below this counts as nothing (float leftovers)
  guardMinFactorDefault: 0.6,        // floor of the combined guard factor when rules.combat.guardMinFactor is missing
  regenDefaultDelay: 5,              // s – RepairAuto out-of-combat delay when the ability has no outOfCombatDelay
  regenMaxSteps: 4,                  // parts one regen tick may move on to when the most damaged one is full (= part slots)
  regenPartOrder: ['torso', 'legs', 'leftArm', 'rightArm'], // tie order of equally damaged parts (most damaged first)
  noTick: -1,                        // value of the *FxHitTick / *FxBreakTick / last-hit fields before the first event
  deflectFlashSize: 0.6,             // × VFX.energyImpact size of the flash where a shot bounces off (A16 had 0.35: hardly seen)
  // [AB1-W3] legs with mobility.strafe (JetPhoton): move in any direction while the front stays on the fight
  // (ModularMech.#move, docs/notes/ab1-w3-hover-sim.md). Balance (pivotTurnFactor, strafe / reverse speed) is in the legs' data.
  strafe: {
    pivotMaxSpeed: 0.5,              // units/s – at or below this speed the mech counts as standing: turns at turnSpeed × pivotTurnFactor
    faceHoldTime: 3,                 // s – after a shot the front stays on that target (unless the order names another one)
    defaultSideFactor: 1,            // mobility.strafeSpeedFactor when the data has none
    defaultReverseFactor: 1,         // mobility.reverseSpeedFactor when the data has none
  },
};
// --- [AB1-W1] end ---

// --- [N7] aircraft and anti-air (src/units/Aircraft.js, Movement.followPath, Combat.hitsLayer – docs/notes/n7-air.md) ---
export const AIR = {
  movementType: 'air',               // stats mobility.movementType of flying units (data value)
  // Aircraft fly clear over everything on the ground: tallest model (Outpost ≈ 42 u, Aircraft Hangar ≈ 35 u, mech ≈ 31 u)
  // plus a margin (measured from the GLB bounds, see docs/notes/e2-flight-ui.md)
  tallestGround: 42,                 // units – tallest ground model (building) the aircraft must clear
  clearance: 18,                     // units – margin above it (the aircraft's own half height included)
  flightHeight: 60,                  // units above the terrain under the aircraft = tallestGround + clearance
  climbRate: 24,                     // units/s – take-off climb after leaving the hangar (≈ 2.5 s to flightHeight)
  enforceGroundTargets: true,        // true = weapons without "ground" in targets (Flak torso) cannot shoot ground units (R3: user decision, Flak = anti-air only)
  minimapBlipScale: 1.3,             // aircraft triangle on the minimap × R2.minimap.vehicleRadius
  crash: {                           // destroyed aircraft fall to the ground before exploding (visual only, Aircraft.destroy)
    gravity: 40,                     // units/s² – fall acceleration
    driftSpeed: 8,                   // units/s – forward drift along the heading while falling
    pitchDeg: 60,                    // nose-down tilt reached at the end of the fall
    rollDeg: 270,                    // total roll over the fall (direction from the unit's eid parity)
    maxTime: 5,                      // s – safety limit of the fall
    explosionSize: 1.3,              // VEHICLE.explosionSize × this when it hits the ground
    minAltitude: 1,                  // units – aircraft destroyed lower than this explode at once
  },
};
// --- [N7] end ---

// --- [N7-los] line of sight over tall map obstacles + wall snapping to them (Combat.hasLineOfSight, Walls.planLine) ---
export const LOS = {
  enabled: true,
  minHeight: 10,          // units – map obstacles at least this tall block shots and stop wall lines (ASCII walls ≈ 10.8–13.8)
  clearance: 0.5,         // units – a shot passing this much above the top edge is not blocked
  wallGap: 0.5,           // units – gap left between a wall line's last post and the obstacle it stops at
};
// --- [N7-los] end ---

// --- [W7] mech collision bodies: shoulder circle + foot circle (Movement / Pathfinding – docs/notes/w7-crew-collision.md) ---
// A mech has two circles: `radius` (shoulders: body + arms, unchanged) touches other mechs and everything as tall as
// its shoulders or taller; `footRadius` (legs only) touches everything lower (crews, vehicles, low buildings / walls,
// rifts). Both are measured from the model in ModularMech.#createRings; data may override them per part
// (parts.<set>.legs.collision.footRadius, parts.<set>.torso.collision.shoulderHeight).
export const MECH_COLLISION = {
  footRadiusFactor: 0.48,            // foot radius = larger side of the legs' bounding box × this (= MOVEMENT.bodyRadiusFactor)
  minFootRadius: 3,                  // units – foot radius never smaller than this
  shoulderHeightFactor: 1,           // shoulder height = arm-socket height above the feet × this
  unknownObstacleHeight: Infinity,   // height of a pathfinding obstacle without a known height (rocks, ridges, ore cores): tall
};
// --- [W7] end ---

// --- [H2] mech collision: boarding (docs/notes/h2-mech-collision.md) ---
// The two circles (shoulders `radius`, legs `footRadius`) come from [W7]. A crew boards when it is within reach of
// the LEGS' circle edge (CREW.board), or when it is pressed against the mech as close as collision allows.
export const MECH_COLLISION_H2 = {
  boardContactSlack: 1.5,  // units – crew counts as "touching" the mech this close to the collision contact distance
};
// --- [H2] end ---

// --- [18] procedural buildings (src/procedural, docs/notes/proc-style-kit.md) ---
// A structure without an approved GLB uses its procedural model (src/procedural/registry.js); the footprint comes from stats
// simBody. `window.steelMen.procedural = false` leaves only approved GLBs (an id without one then fails to load: no fallback).
export const PROC_BUILDINGS = {
  enabled: true,
};

// Visual state of procedural buildings (ProcModel.setPowered / setDamage, docs/notes/b1-building-core.md). Visual only.
export const PROC_STATE = {
  damageStart: 0.7,          // hp ratio below which the paint starts to darken
  minPaint: 0.3,             // paint colour scale at 0 hp
  teamKeep: 0.6,             // share of the darkening that team-coloured surfaces escape (the colour stays readable)
  damageSteps: 16,           // quantisation of the damage look (instance attribute / material changes only per step)
  powerSteps: 8,             // quantisation of the power fade (emissive of the static body)
  offGlow: 0.08,             // emissive scale of the static body (windows, neon) when unpowered (glow layers go to 0)
  fadeSeconds: 0.6,          // power fade duration (full → off and back)
  gateUnpoweredSpeed: 0.15,  // wall gate leaf speed without power, × WALL_ANIM.gateSpeed (slow manual opening; visual only)
};

// --- [V2R-W1] V2 robots (src/units/v2/, docs/notes/v2r-w1.md) ---
// Display only: the simulation body is data (data/mechSim.json, [OL1-W3]); V2 parts are drawn over it and follow the MechRig.
// [OL1-W4] V2 is the only look: a part without a V2 model is not drawn (one console warning), window.steelMen.mechV2 = false
// draws no robot at all. Models: data/mechV2.json (tools/sync-mech-v2.ps1) → models/mechV2/<faction>/<file><lod>.glb.
export const MECH_V2 = {
  enabled: true,
  // [OL1-W6] Chassis is drawn with the model of MECH_BODY.frameBodySet (one constant for body and look, Stats.findPartSource)
  // [OL1-W5] (was GLB_SKINS) glTF material extras.runtimeColor / role that takes the owner's colour
  teamColorTag: 'team-palette',
  // team paint = the owner's colour (linear), luminance kept within min..max (black / white teams stay readable);
  // a team-painted emissive (neon) takes the team hue at its own brightness
  nativePaint: { minLum: 0.02, maxLum: 0.6 },
  catalogUrl: 'data/mechV2.json',
  teamMaskChannel: 'metallicRoughnessTexture.r', // team material extras.teamMaskChannel read as the paint mask (ORM red)
  lodSuffixes: ['', '_LOD1', '_LOD2'],     // file name suffix per level (the catalog's `lods` win when present)
  // glTF extras.node of a mesh → joint segment (the one place where V2 nodes are mapped; Mercury's 'PelviL' is a typo)
  segments: {
    Pelvis: 'pelvis', PelviL: 'pelvis', ThighL: 'thigh', ThighR: 'thigh', ShinL: 'shin', ShinR: 'shin', FootL: 'foot', FootR: 'foot',
    Torso: 'torso', Upper: 'upper', Fore: 'fore', Fist: 'fist',
  },
  // [AN1-F7] joint segment → node of models/animbase/MechRig.glb the V2 joint follows (the mech's MechAnimatorV2 rig
  // clone, found by name). plusX / minusX = side of the model (+x = robot's left = [OL1-W3] slot leftArm = rig side L,
  // ARMS.sides, blender/anim/v2/notes/rig.md).
  bones: {
    pelvis: 'pelvis',
    thigh: { plusX: 'thigh_L', minusX: 'thigh_R' },
    shin: { plusX: 'shin_L', minusX: 'shin_R' },
    foot: { plusX: 'foot_L', minusX: 'foot_R' },
    torso: 'torso',
    upper: { plusX: 'shoulder_L', minusX: 'shoulder_R' },
    fore: { plusX: 'forearm_L', minusX: 'forearm_R' },
    fist: { plusX: 'hand_L', minusX: 'hand_R' },
  },
  // [OL1-W1] Per faction joints (pivots, modelHeight, height) live in data/mechV2Rig.json (moved unchanged from here so
  // tools/gen-mech-sim.ps1 can read them too); MechV2Assets loads it together with the catalog (rigFaction()).
  rigUrl: 'data/mechV2Rig.json',
  // Scale of a faction's parts: height / modelHeight (the V2 robot as tall as today's; its feet stand wider – see the note)
  scaleBy: 'height',
  // [CHASSIS] skeleton standing under the hologram in the assembly bay (blender/chassis/chassis_build.py), never part of a mech
  chassisDir: 'chassis',
  // [CHASSIS] part cut at a world height while it grows in the assembly bay (MechV2Batcher variant 'reveal')
  reveal: {
    bias: 1000,              // world units added to the height, so its sign in the joint texture can carry the kept side
    edge: 0.7,               // world units: glowing band under the cut of a growing part
    edgeColor: 0x5fd7ff,
    edgeStrength: 1.5,
  },
  pivotTolerance: 0.05,    // file units: a pivot node farther than this from the data `at` is warned about (once per file)
  // LOD by camera distance (world units) per building quality level (Graphics getBuildingQuality().level), like UNIT_LOD;
  // maxFull = most robots at LOD0 (the nearest), keeps a big battle within ~2× today's triangles (LOD0 ≤ 25k per robot)
  lod: {
    quality: {
      high: { full: 110, mid: 260, maxFull: 8 },
      medium: { full: 90, mid: 210, maxFull: 6 },
      low: { full: 60, mid: 160, maxFull: 4 },
    },
    hysteresis: 0.12,          // a robot leaves its LOD only after passing the limit by this share
    fullRankSlack: 2,          // a robot already at LOD0 keeps it while its rank is below maxFull + this
    updateFrames: 6,           // LOD decision every N rendered frames (joint matrices are written every frame)
    shadows: [true, false, false], // levels that cast shadows (and only while building shadows are on)
    cheapFrom: { high: 2, medium: 2, low: 1 }, // from this level on: Lambert material instead of the PBR one
  },
  cullRadius: 40,          // world units: bounding sphere of a robot for the frustum test (incl. long weapons, death fall)
  shadowCullExtra: 40,     // [V2R-W2b] world units added to cullRadius for a robot whose level casts shadows (its shadow
                           // stays while the robot itself is just outside the view)
  // [V2R-W2b] shield cover between swings (display only, src/units/v2/MechV2Shield.js, docs/notes/shield-anim.md): a robot
  // with a shield arm raises it in a fight while no weapon is about to attack. The hidden simulation body never moves:
  // the clips are sampled into the V2 joints only.
  shield: {
    enabled: true,
    abilities: ['guard', 'shield', 'deflect'], // an arm part with one of these stats.json ability types holds a shield
    clips: { raise: 'ShieldRaise_', hold: 'ShieldHold_', lower: 'ShieldLower_' }, // RobotSkeleton.glb, + side suffix
    // [OL1-W3] clip side of the shield's slot = ARMS.sides[slot].rig (the old `sides` of the old skeleton is gone)
    fade: 0.15,              // s: blend of the cover over the running animation (in and out)
    abortFade: 0.08,         // s: blend out when an attack starts while the shield is still up
    lowerLead: 0.35,         // s: the shield goes down when a weapon is ready within this time (Lower clip 0.3 s)
    maxLod: { high: 2, medium: 1, low: 0 }, // building quality level → farthest LOD that still shows the cover
  },
  // [V2R-W2b] pistons pst_<id>_A/_B (both ends aim at each other), _S/_T (aims at T and stretches), _R/_T (aims at T)
  // computed from the joints every drawn frame (blender/v2/RIG-V2.md §3); static on farther levels / low quality
  pistons: {
    maxLod: { high: 0, medium: 0, low: -1 }, // building quality level → farthest LOD with moving pistons (−1 = never)
    minLength: 1e-4,         // world units: a shorter piston keeps its rest direction
  },
  // [V2R-W2b] cloak look (ModularMech → procModel.setCloaked 0..1), like the procedural robot (UNIT_KIT.cloak)
  cloak: { minOpacity: 0.16, tint: '#6a8cff', tintStrength: 0.35 },
  // [V2R-W2b] torn-off arm / thrown-off legs and torso drawn as V2 parts: nearest level allowed per building quality
  wreck: { minLod: { high: 0, medium: 1, low: 1 } },
  rowsWidth: 1024,         // texels per row of the joint matrix texture (one texel = 4 floats, a matrix = 4 texels)
  rowsInitialHeight: 4,
  groupCapacity: 8,        // first instance capacity of an instanced group (doubles when full)
  idleFrames: 240,         // an empty instanced group is released after this many rendered frames
  warnOnce: true,          // a part without a V2 model is reported once per (race, set, slot)
};

// --- [AN1-F7 muzzle] drawn shot origin of V2 mechs (Effects.shotSource, MechV2Visual.muzzleWorld, MechV2MuzzleFx) ---
// DRAWING ONLY: the simulation keeps the rest-pose muzzle (MechPart.muzzlePoint). Shots of a V2 mech are drawn from the
// launch socket of the animated V2 part; travelling projectiles carry the offset (animated − simulated muzzle) and lose it
// along their flight (gone at arrival), instant shots / beams / pellets / flames start at the animated muzzle.
export const SHOT_ORIGIN_V2 = {
  enabled: true,
  // V2 GLB sockets a weapon fires from (socket_Muzzle_1L, socket_Missile_2, socket_PlasmaLeg_1 …); taken in name order,
  // shot i of a burst uses socket i % count. Blade / Shield / Hammer / Jet / Attach / SFX … are not launch sockets.
  socketPattern: /^socket_(Muzzle|Missile|Rocket|Laser|LaserLeg|PlasmaLeg|PlasmaGun|Flak|Howitzer|Arc|Torch|EMP|Atom|Orb)_/i, // Atom = [MD1] fusion LegsCannonsPlasmaMars; Orb = [NM3] centre of the orb between the fingers (OrbPlasma)
  // (s, game time) the V2 render pose may lag behind the simulation (MechAnimatorV2 gameTime − consumed) and still count as
  // fresh; a mech off screen is not posed, its lag grows → the shot is drawn from the simulated muzzle
  maxPoseLag: 0.1,
  matchEpsilon: 0.01,      // an effect call starting this close to the named shot's simulated muzzle belongs to that shot
};

// --- [PART_MOTION] start ([NM3-W1] moving / glowing nodes of the NM1 parts and their fusions, docs/notes/nm3-w1.md) ---
// DRAWING ONLY (src/units/v2/MechV2Motion.js, src/fx/PartFx.js). A loose node (pst_ / anim_ / glow_ or extras move /
// glow_stage) is its own joint of the V2 part; the first entry of `nodes` matching its name says what drives it. Distances
// (`travel`) are file units along the node's own +Y (extras `travel` wins), angles degrees about it, times seconds.
// Hinge angles are given for the model side +x (plusX); the mirrored file turns the other way.
export const PART_MOTION = {
  enabled: true,
  maxLod: { high: 2, medium: 1, low: 1 }, // building quality level → farthest LOD whose nodes move (farther: rest pose)
  maxStep: 0.1,              // s: longest step of the turning nodes (a robot back in view does not catch up)
  burstInterval: 0.08,       // s between shots of a burst without weapon burstInterval (= Combat.js BURST_INTERVAL)
  // extras `parent` missing in the files / sockets riding on a moving node without extras `on`
  parents: { anim_Drill: 'anim_DrillFeed' },
  socketOn: { socket_Drill_1: 'anim_DrillFeed', socket_Whip_1: 'anim_Whip_11' },
  nodes: [
    { match: /^anim_Barrel_(\d+)/i, drive: 'recoil', travel: 0.5 },   // group 1 = barrel number: shot i kicks barrel i % count
    { match: /^anim_Barrel/i, drive: 'recoil', travel: 0.6 },         // single barrel: every shot
    { match: /^anim_DrillFeed/i, drive: 'drillFeed', travel: 1 },
    { match: /^anim_Drill/i, drive: 'drillSpin' },
    { match: /^anim_Ram/i, drive: 'ram', travel: 1.1 },
    { match: /^anim_Rivets/i, drive: 'rivets', travel: 0.92 },
    { match: /^anim_Harpoon/i, drive: 'harpoon' },
    { match: /^anim_Winch/i, drive: 'winch' },
    { match: /^anim_Stomp/i, drive: 'stomp', travel: 2.7 },
    { match: /^anim_Spike/i, drive: 'spike', travel: 5 },
    { match: /^anim_Whip_(\d+)/i, drive: 'whip' },
    { match: /^anim_OrbFinger/i, drive: 'finger' },
    { match: /^anim_Drone_(\d+)/i, drive: 'drone' },
    { match: /^anim_PhaseRing/i, drive: 'phaseRing', travel: 0.6 },
    { match: /^anim_Dish/i, drive: 'dish' },
    { match: /^glow_Coil_(\d+)/i, drive: 'coil' },
    { match: /^glow_CommandRing/i, drive: 'aura' },
  ],                                                                  // extras glow_stage → drive 'stage' (ramp weapon / reactor)
  recoil: { kick: 0.04, back: 0.3 },                                  // barrel thrown back / pushed forward again
  drill: { rise: 0.45, hold: 0.3, back: 0.35, turnsPerSecond: 5, spinDown: 0.5 }, // rise = share of the time before the hit
  ram: { pull: 0.22, pullShare: 0.7, slam: 0.03 },                    // pull at most pullShare of the time between two shots
  rivets: { delay: 0.05, time: 0.16 },                                // one rivet forward after a shot, then the row jumps back
  spike: { thrust: 0.09, hold: 0.12, back: 0.4 },
  finger: { closed: -7, charged: 9, open: 20, closeShare: 0.25, flick: 0.08, back: 0.6 }, // deg
  winch: { out: -5, held: 0.35, back: 3.5 },                          // turns per second
  dish: { turnsPerSecond: 0.07 },
  phaseRing: { turnsPerSecond: 0.25, blinkFactor: 8, bobShare: 0.35, bobHz: 0.4, blinkBobHz: 5 },
  // whip crack (blender/v2/parts/variants/venus/NM1_venus_pose.py): angles per link (deg) of wind-up, wave and crack; `at` =
  // share of the time to the hit; a link follows the one before it by linkDelay, the tip arrives exactly at the hit
  whip: {
    windup: { at: 0.5, deg: [-6, -22, -28, -30, -30, -26, -20, -10, 8, 26, 26] },
    wave: { at: 0.84, deg: [6, -4, -14, -26, -46, -54, -46, -26, 0, 20, 22] },
    crack: { at: 1, deg: [6, -10, -18, -20, -20, -18, -14, -6, 12, 30, 30] },
    linkDelay: 0.012,
    back: 0.7,               // s from the crack to the rest shape
    swayDeg: 1.6, swayHz: 0.45, swayPhase: 0.5, // idle sway per link (rad of phase between two links)
    glow: 1.8, glowTime: 0.25, // extra glow running to the tip at the crack
  },
  // stomp: a standing robot lifts one leg (left / right in turn), it lands at the hit, the ram fires in that moment
  // (approved course, nm1-parts.md "Dupnutí"); a walking robot fires both rams without the lift
  stomp: { thighDeg: 42, kneeDeg: 66, up: 0.55, hold: 0.75, out: 0.05, stay: 0.18, back: 1.1, maxSpeed: 0.5 },
  harpoon: { flight: 0.28, back: 0.7, embed: 0.45 },                  // embed = share of the target radius the tip stops before its centre
  drones: {
    rise: 3.5,               // file units out of the cell along its axis before the drone turns
    stagger: 0.02, flyOut: 0.42, linger: 0.5, backStagger: 0.03, flyBack: 0.85, // s
    ring: 4.5, ringHeight: 2.5, ringTurns: 0.5, // units / turns per second: circle around the target
    ahead: 22,               // units in front of the robot when no target is known
    follow: 7,               // 1/s: how fast a drone swings over to its own target after its shot
    arc: 6,                  // units: height of the flight path
  },
  phase: { appear: 0.35, fade: 0.9 },                                 // s to become solid after a blink; strongest fade of the cast
  glow: {
    idle: 0.12,              // emission × of an unlit stage
    coilShot: 2.6, coilFade: 0.5, // all coils at the shot, fading over (s)
    stage: 1.35, firstStage: 0.7, rampHold: 0.4, // lit stage; first lens while firing; s the lenses stay lit after a shot
    aura: { base: 1.15, amp: 0.65, hz: 0.6, off: 0.3 },
  },
  noRecoil: 'none',          // rig.recoil value: the arm plays no recoil clip (held beam)
  // Animation data of part sets missing in stats.json rules.anim.rig (MechAnimatorV2.rigDataOf fallback). Visual only: in
  // stats.json the `melee` family would also change the simulated hit type (Stats.variantHitTypesOf)
  rig: {
    CannonTwin: { arm: { mount: 'forearm', recoil: 'cannon' } },
    CannonMagnetic: { arm: { mount: 'forearm', recoil: 'beam' } },
    GunRivet: { arm: { mount: 'forearm', recoil: 'cannon' } },
    OrbPlasma: { arm: { mount: 'forearm', recoil: 'beam' } },
    BeamMelter: { arm: { mount: 'forearm', recoil: 'none' } },
    FistDrill: { arm: { melee: 'drill' } },
    SpearPhoton: { arm: { melee: 'spear' } },
    WhipPlasma: { arm: { melee: 'whip' } },
    DroneSwarm: { torso: { mount: 'launch' } },
  },
  melee: { drill: ['fist_jab'], spear: ['blade_thrust'], whip: ['blunt_overhead'] }, // existing clips (with ANIM_V2.melee)
};

// [NM3-W1] effects of the moving parts (src/fx/PartFx.js), batched; colours by the maker (data/fxModels.json makerColors)
export const PART_FX = {
  maxLinks: 320, maxBalls: 64, maxRings: 48, // instances of the shared meshes (links also = cable / light segments)
  maxItems: 128,             // live one-off effects (streaks, balls, rings)
  fallbackColor: 0xffd27a,   // maker without a colour / data not loaded yet
  // harpoon line per maker: chain = metal links, cable = drawn-out segments, light = glowing segments (maker colour × tint + base)
  tether: {
    default: { style: 'cable', base: 0x20242a, tint: 0.35, radius: 0.14 },
    mars: { style: 'chain', base: 0x6b5a4c, tint: 0.05, radius: 0.32 },
    earth: { style: 'cable', base: 0x2b3440, tint: 0.35, radius: 0.13 },
    venus: { style: 'light', base: 0x000000, tint: 1, radius: 0.16 },
    mercury: { style: 'cable', base: 0x2a2110, tint: 0.55, radius: 0.13 },
  },
  linkSpacing: 0.85, linkSize: [1, 1.6], linkTube: 0.3, // chain link: torus radius × [across, along], tube share
  cableSegments: 10,
  linksByDensity: { full: 1, reduced: 0.6, minimal: 0.35 }, // share of links / cable segments per effectDensity (fewer, longer)
  sagFlight: 0.05, sagHeld: 0.015, // sag in the middle = length × this
  orb: { from: 0.25, to: 1.28, halo: 1.45, haloStrength: 0.35, strength: 0.9, pulse: 0.06, pulseHz: 7, offsetFade: 14 }, // radius (file units); offsetFade = units of flight from the drawn muzzle onto the simulated line
  // gap = s the beam outlives the time between two shots; mantle / core = [radius × width, strength]
  beam: { width: 1, rampWidth: 1.1, muzzleBall: 0.5, gap: 0.12, impactScale: 1.4, mantle: [0.5, 0.6], core: [0.2, 0.9] },
  lance: { width: 0.9, seconds: 0.16, extra: 0.6 },   // spear stab: light from the tip over `extra` × the pierce length
  rail: { width: 1.2, seconds: 0.14, length: 26 },    // discharge between the rails of the magnetic cannon
  ring: { inner: 0.8, segments: 40, lift: 0.5, strength: 0.9 },
  stomp: { life: 0.55, dust: 26, sparks: 14 },
  blink: { life: 0.35, radiusFactor: 1.5, sparks: 16 },
  drill: { rate: 45 },       // sparks per second while the drill is in
  crack: { radius: 2.2, life: 0.18, sparks: 10 },
  shred: { every: 0.55, spread: 0.7 }, // s between two flakes of rust while the armour is shredded, share of the target radius
  // [NM3-W1b] spent cartridges of a vehicle whose model has the `node` socket: one per shot × effect density (sizes and
  // speeds in units, size × model scale); node farther than maxOffset from the vehicle = its matrix is stale, no cartridge
  shell: {
    node: 'shell_eject', max: 96, size: [0.13, 0.13, 0.36], color: 0xd9a441,
    side: [5, 9], up: [4, 7], jitter: 1.5, spin: [8, 22], gravity: 26, life: 1.2, fade: 0.25,
    bounce: 0.4, slide: 0.5, rest: 1.2, maxOffset: 30, // rest = slower fall than this ends the bouncing
  },
  groundWave: { seconds: 0.6, flash: 0.35, flashSeconds: 0.25 }, // pulse discharge; flash = ball of light, share of the radius
  shieldHit: { color: 0x4fa8ff, radiusFactor: 1.4, seconds: 0.35 }, // flash on a shield the discharge drained
  // particle specs (explosion field pools): color null = maker colour
  spark: { pool: 'glow', speed: [8, 22], life: [0.15, 0.4], size: [0.35, 0.05], gravity: 22, drag: 1, color: null, cone: 0.9 },
  metalSpark: { pool: 'glow', speed: [10, 26], life: [0.12, 0.35], size: [0.3, 0.05], gravity: 26, drag: 1, color: [1, 0.62, 0.2], cone: 1.1 },
  dust: { pool: 'smoke', speed: [14, 30], life: [0.5, 1], size: [0.9, 2.4], gravity: -1, drag: 3, color: [0.46, 0.42, 0.36], cone: 0 },
  rust: { pool: 'smoke', speed: [0.5, 2], life: [0.5, 0.9], size: [0.35, 0.15], gravity: 9, drag: 0.5, color: [0.5, 0.2, 0.07], cone: 1.5 },
};
// --- [PART_MOTION] end ---

// --- [proc-robot] robot display constants (src/units/ProcMechVisual.js) ---
// [OL1-W4/W5] The procedural robot branch is gone (V2 is the only look); only charredFactor is left (V2 paint of a hulk).
export const PROC_ROBOTS = {
  charredFactor: 0.25,       // colour multiplier of a destroyed robot's paint (like MechPart DARK_FACTOR)
};

// --- [OL1-W4] invisible pick boxes of the mech parts (src/units/PickProxy.js) ---
// The simulation body has no meshes: every part gets one invisible box mesh (shared unit-cube geometry, one shared invisible
// material) sized from its data box (data/mechSim.json restBox), child of the part's object. Picking only.
export const MECH_PICK = {
  boxScale: 1,               // data box × this (> 1 = easier to click)
};

// --- [OL1-W4] muzzle flashes of V2 mechs (src/units/v2/MechV2MuzzleFx.js; was PROC_ROBOTS.glbFx of GlbAttackFx.js) ---
// Visual only. Drawn at the minimal effect density only (weaponFxTier() 'simple'; the denser tier draws the flash models in
// Effects). Position = the drawn V2 launch socket (SHOT_ORIGIN_V2), else the simulated muzzle (MechPart.muzzlePoint).
export const MECH_MUZZLE_FX = {
  maxAttacks: 4,           // simultaneous attacks of one mech (2 arms + torso + legs)
  maxFlashes: 6,           // pooled flash meshes per mech (shared geometry / materials; none is created per shot)
  flashTime: 0.08,         // s a flash stays
  opacity: 0.9,            // flash material opacity
  coneSegments: 6,         // radial segments of the shared cone geometry
  // weapon → kind: melee gets nothing; first match wins: projectileShape, class, a projectileColor (laser) → 'beam', else 'gun'
  byShape: { missile: 'launcher', bolt: 'blaster', shell: 'gun', orb: 'blaster' },
  byClass: { area: 'pulse', artillery: 'launcher' },
  // color flash tint (stats projectileColor wins), radius / length = flash size in mech units,
  // lead = share of attackTime before the first shot, share = shots spread over it
  kinds: {
    gun: { color: '#ffe08a', radius: 0.9, length: 2.4, lead: 0.15, share: 0.75 },
    launcher: { color: '#ffb347', radius: 1.5, length: 3.2, lead: 0.2, share: 0.7 },
    blaster: { color: '#66e0ff', radius: 1.1, length: 2.2, lead: 0.2, share: 0.6 },
    beam: { color: '#ff7a3a', radius: 1.3, length: 4.5, lead: 0.55, share: 0.2 },
    pulse: { color: '#9ad0ff', radius: 3.2, length: 1.6, lead: 0.5, share: 0.1 },
  },
};

// --- [18P] procedural building performance (src/procedural/BuildingBatcher.js, docs/notes/proc-perf.md) ---
// Finished buildings of the same type / style are drawn as InstancedMesh per LOD (draw calls grow with the number of
// building types, not buildings). LOD0 = everything incl. animated parts and glow meshes (a few buildings near the
// camera), LOD1 = no small parts / animations / glow meshes, LOD2 = coarse silhouette. Visual only.
export const BUILDING_LOD = {
  enabled: true,             // false = every building keeps its own meshes (window.steelMen.batching = false does the same)
  levels: 3,                 // LOD0..LOD2 (geometry sets built by PartBuilder.buildLods)
  // Part kept in LOD n when its largest side ≥ share × largest side of the whole building (explicit `detail` wins)
  partMinShare: [0, 0.02, 0.08],
  roundedSegments: [null, 1, 0],   // rounded boxes per LOD: as built / chamfer / plain box
  hysteresis: 0.12,          // a building leaves its LOD only after the distance passed the limit by this share
  maxFull: 8,                // at most this many buildings at LOD0 at once (the nearest ones)
  fullRankSlack: 2,          // a building at LOD0 keeps it while its rank is below maxFull + slack
  updateFrames: 10,          // LOD decision every N rendered frames (immediately after a quality change)
  idleFrames: 240,           // an empty instance group is released after this many rendered frames
  initialCapacity: 16,       // instances per group at first (doubles when full)
  emblemMaxLod: 1,           // faction sign is drawn up to this LOD
  // By effective level (high | medium | low): distance (camera → building, model units) up to which LOD0 / LOD1 is
  // used (full 0 = never LOD0, no animated parts and no glow meshes), panel texture size (px)
  quality: {
    high: { full: 140, mid: 330, textureSize: 256 },
    medium: { full: 140, mid: 220, textureSize: 256 },
    low: { full: 140, mid: 150, textureSize: 128 },
  },
  animations: { full: 1, near: 0.5, off: 0 },   // buildingAnimations: share of the level's LOD0 range (off = no animated parts, no glow meshes)
  order: ['high', 'medium', 'low'],   // best → worst (the auto mode walks along it)
  // auto: frame time (ms) EMA; slower than degradeMs for degradeSeconds → one level down, faster than upgradeMs for
  // upgradeSeconds → one level up; maxFrameMs clamps a single frame (hidden tab, loading)
  auto: { degradeMs: 30, upgradeMs: 19, degradeSeconds: 3, upgradeSeconds: 12, maxFrameMs: 250, smoothing: 0.08 },
};
// --- [18P] end ---

// --- [18T] procedural buildings: faction emblem + team paint (src/procedural/ProcModules.js, docs/notes/proc-teamcolor-kit.md) ---
// Emblem: the sign is always drawn on a NEUTRAL plate (part of the decal texture, 1 draw call); team paint never touches it.
//   mode 'faction' = emblem in the faction logo colour (style.emblem.color, constant for every building of the race, the
//   team colour does not repaint it); 'team' = emblem in the team colour (old behaviour). Read when a material is created
//   (change it before the first building loads / reload the page). The plate colour is style.emblem.plate (dark | light).
export const PROC_EMBLEM = {
  mode: 'faction',          // 'faction' | 'team'
  glyphFill: 0.74,          // share of the decal quad the sign itself covers (the rest is plate)
  plate: {
    grow: 1,                // decal quad size × this (1 = the placement `size`; > 1 makes the plate bigger than the old decal)
    margin: 0.02,           // plate edge inset (share of the quad)
    radius: 0.16,           // corner radius (share of the quad)
    rim: 0.05,              // rim width (share of the quad)
    alpha: 0.97,
    dark: { base: '#15171b', rim: '#3d424b' },
    light: { base: '#d6d8da', rim: '#8b9098' },
  },
  boost: { neon: 1.25, paint: 1 },   // faction colour multiplier (neon is unlit and tone-mapping is off; 'team' mode uses PROC_MODULES.emblem.neonBoost)
};

// Team paint: coloured surfaces of a building. They are ordinary vertices of the building's static geometry with the
// team mask (aSurface.x = 1) of the shared paint shader → no extra draw call or material; the colour is uTeamColor /
// the instance attribute aInst, so batching, LOD and staticOnly work unchanged and setTeamColor repaints everything.
export const PROC_TEAM_PAINT = {
  target: { min: 0.15, max: 0.30 },   // share of the visible surface area of a building painted in the team colour
  paint: { metal: 0.15, rough: 0.38 },   // lacquer: lit, no emission
  paintWhite: '#f2f2f2',              // diffuse of team paint (× team colour)
  shadeWhite: '#b4b4b4',              // darker team paint (alternating stripes, panel cores)
  // style.teamPaint is merged over these; mode → [stripe share, panel share] of the painted area (kit.team.mix)
  defaults: { mode: 'mixed', share: 0.2, stripes: 2, stripeKind: 'band', panelKind: 'inset', banner: 'flag', trim: 1, roofMark: 1 },
  modeMix: { stripes: [0.7, 0.3], panels: [0.3, 0.7], mixed: [0.5, 0.5] },
  maxStripes: 6,
  // coarsest BUILDING_LOD level the element still appears in (2 = even the far silhouette: team colour must read from the RTS camera)
  lod: { stripe: 1, panel: 2, trim: 2, banner: 2, roofMark: 2 },
  emblemClear: 0.15,                  // gap kept between team paint and an emblem decal (teamStripe `avoid`)
  stripe: { depth: 0.05, gap: 0.3, fineShare: 0.3, slashWidth: 1.0, minSegment: 0.3 },   // gap = share of a band's height; slash = stripe width in heights
  panel: { depth: 0.07, frame: 0.12, rivetR: 0.07, rivetInset: 0.22, lowerShare: 0.14, coreShare: 0.55, segments: 20 },
  trim: { h: 0.22, t: 0.14, tubeSegments: 4, ringSegments: 40 },
  banner: {
    poleR: 0.07, poleSegments: 6, clothTopShare: 0.92,
    flagLen: 0.5, flagH: 0.28, clothT: 0.05, pennantLen: 0.55, pennantH: 0.22, orbR: 0.1, finW: 0.3, finT: 0.06,
  },
  roofMark: { h: 0.12, frame: 0.12, chevronArm: 0.34, chevronAngle: 0.62, stripeShare: 0.12, discCore: 0.45, rhombusCore: 0.55, segments: 28 },
  share: { downFacing: -0.5, teamMask: 0.5 },   // teamPaintShare(): skip triangles with normal.y below this; team = aSurface.x ≥ teamMask
};
// --- [18T] end ---

// --- [F1] part stock window and selling parts (src/ui/StockWindow.js, src/game/commands/stockCommands.js, docs/notes/f1-inventory.md) ---
export const PART_SALE = {
  commandType: 'sellPart',           // { type, team, path, count } – count 1..stock
  requiredProducers: ['part', 'mech'], // selling needs an own finished building producing any of these (part factory / assembly bay)
  refreshMs: 500,                    // live refresh of an open window (stock / resources change in the simulation)
  percent: 100,
  windowIcon: 'grid',                // button icon (name) in the factory / assembly bay panel
  maxCountClamp: 9999,               // upper bound accepted for `count` of a command (sanity)
};

// --- [ICON] building icons rendered at runtime (src/ui/IconRenderer.js, docs/notes/icon-renderer.md) ---
export const ICON_RENDERER = {
  size: 128,                        // px, default icon edge ([ux1-big-icons] 96 → 128: grid icons are ~62 % of a cell, sharp up to ~1.5 scale × DPR 2; rendered once per icon)
  cellShare: 0.62,                  // [ux1-big-icons] height of a 3D icon in a grid cell as a share of the cell height (OptionGrid → CSS --hud-icon-share)
  perFrame: 1,                      // icons rendered per animation frame (minimum, even when a frame is already slow)
  maxPerFrame: 6,                   // [B5] cap per frame while a backlog waits
  frameBudgetMs: 6,                 // [B5] extra icons are rendered in the same frame only while this time budget is not used up
  fov: 26,                          // deg
  cellShareOneLine: 0.55,           // [ux1-big-icons] icon share in the small HUD (HUD_LABEL.bigIconOneLineBelowScale): leaves a whole line (~8.6 px + line-height) for the label
  fitMargin: 1.05,                 // > 1: free space around the bounding sphere ([ux1-big-icons] 1.12 → 1.05, the object fills more of the icon)
  viewDir: [0.8, 0.7, 1],           // camera direction from the model centre (+Z = gate side, front-right, above)
  targetLift: 0.04,                 // share of radius the look-at point is lowered
  nearMin: 0.1,                     // camera near plane lower bound
  farInitial: 5000,                 // camera far plane before the first fit
  hemi: { sky: 0xdfe8ff, ground: 0x4a4a52, intensity: 1.6 },
  sun: { color: 0xfff1dc, intensity: 2.6, pos: [-1.2, 2, 1.4] },
  emblemColorFallback: '#ffffff',
  // [B2-1] units / robots / parts (IconScenes.js): fitted by the projected bounding box (fitMargin = share of free space)
  unit: { viewDir: [0.9, 0.55, 1], fitMargin: 1.06 },    // vehicles stand on the ground, jets / hovers float without extra border
  robot: { viewDir: [0.8, 0.45, 1], fitMargin: 1.06 },
  part: {
    fitMargin: 1.08,
    viewDir: { legs: [0.8, 0.45, 1], torso: [0.8, 0.5, 1], arm: [0.9, 0.25, 1] },   // by part kind
    mirrorLeftArm: true,            // switch: the arm camera side follows ARMS.sides[slot].sign (the left arm is seen from +X); false = viewDir.x as is
  },
  crew: {                           // crew squad icon (no model): team-coloured disc with a helmeted bust and the race emblem
    background: '#23272e', silhouette: '#aeb4bd', visor: '#10131a', ringWidth: 5, discRadius: 46,
    head: { x: 50, y: 37, r: 14 },
    visorBox: { x: 40, y: 34, w: 20, h: 7 },
    shoulders: { left: 22, right: 78, bottom: 90, top: 58, neckY: 60 },
    emblem: { x: 39, y: 66, size: 22 },
  },
  hiddenBoneScale: 1e-4,            // scale of bones hidden in a single-part icon (0 would be a degenerate matrix)
};

// --- [GENBLAST] death blast of a power generator (Combat.structureBlast; balance in stats.json structures.generatorPower.explosion) ---
export const GENERATOR_BLAST = {
  delay: 0.4,                 // s between the building being destroyed and the blast (chains ripple from generator to generator)
  visualSizePerRadius: 0.07,  // effect size = blast radius × this (VFX layers are made for size 1 ≈ fireball radius 15)
  heightUnit: 8,              // layer heights (VFX `height`) × this = units above the reactor centre
  layers: [
    { model: 'fireBall', duration: 1.4, scaleFrom: 0.3, scaleTo: 2.0, opacityFrom: 1, opacityTo: 0, height: 0.5, spin: 2, scroll: 0.6 },
    { model: 'fireBall', delay: 0.3, duration: 1.1, scaleFrom: 0.2, scaleTo: 1.5, opacityFrom: 0.9, opacityTo: 0, height: 1.5, spin: -3, scroll: 0.8 },
    { model: 'shockDome', duration: 1.0, scaleFrom: 0.2, scaleTo: 2.6, opacityFrom: 0.6, opacityTo: 0, height: 0, flatten: 0.3 },
    { model: 'spiral', delay: 0.1, duration: 1.8, scaleFrom: 0.4, scaleTo: 1.4, opacityFrom: 0.8, opacityTo: 0, height: 0, spin: 4, scroll: 1 },
  ],
};
// --- [GENBLAST] end ---
// --- [LOBBY_LIST] last multiplayer game setup (Profile.js getLobbyPrefs / saveLobbyPrefs); the password is never stored ---
// name: null = default t('lobby.defaultName', {name}) that follows the current nickname; visibility: one of LOBBY.visibilities
SETTINGS_DEFAULTS.lobby = { name: null, visibility: LOBBY.defaultVisibility };
// --- [LOBBY_LIST] end ---
// --- [I1] determinism ---
// Console harness steelMen.det (src/debug/DeterminismHarness.js, docs/notes/i1-determinism.md). Debug only, never
// read by the simulation.
export const DETERMINISM = {
  seed: 42,                    // match seed of the reference runs (same as ?seed=42)
  humanPoints: 24,             // human/human: checkpoints…
  humanInterval: 300,          // …every this many ticks (24 × 300 = 7200 ticks = 4 min)
  attackTick: 90,              // human/human: attackMove of every side's fighters to the other base executes in this tick
  aiSeconds: 1800,             // AI vs AI: default length (game seconds)
  aiPoints: 24,                // AI vs AI: checkpoints spread over the length
  chunkTicks: 300,             // own ticking: ticks between yields to the browser (model loads, rendering)
  spPollMs: 250,               // game-loop mode: how often the harness checks whether the run is over
  delayJitterSteps: 4,         // artificial load delay: delay × (1 + call index mod steps) / steps – uneven, not random
  dbName: 'steelMen.det',      // IndexedDB database of saved runs (per-tick data does not fit into localStorage)
  snapshotEvery: 150,          // ticks between entity snapshots (5 s): compare() diffs single units at the first one after a split
  perTickParts: true,          // subsystem hashes after EVERY tick (exact first differing subsystem; ≈ +10 % run time)
  stopAfterSnapshots: 2,       // live compare: snapshots taken after the first differing tick before the run stops
};
// Watchdog of World.trackLoad / spawnDeferred: a load that has not settled after this long is given up (console.error)
// so a hanging request cannot freeze the match forever. Real time only releases the stall; the simulation never reads it.
SIM.loadTimeoutMs = 20000;
// --- [I1] end ---

// --- [I2] ---
export const CREW_ANIM = {
  phaseStep: 0.618034,  // golden ratio: member index -> evenly spread, deterministic animation phase (Crew)
};
// --- [I2] end ---

// --- [HM4] campaign hero figures (src/units/hero/*, docs/notes/hm4-hero-ingame.md) ---
// A mission hero (crew of one, unit.scnHero) is drawn with its own skinned model Hero<Id>.glb (data/campaign/characters.json →
// character.model) and the clips of HeroAnims.glb. VISUAL ONLY: radius, bodyHeight, aimHeight and every simulation value stay as
// they were (they come from the ordinary crew model); nothing here is read by the simulation. Quality: GRAPHICS.heroDetail.
export const HERO_MODEL = {
  enabled: true,                   // false = heroes use the ordinary crew figure
  dir: 'heroes/',                  // under MODELS_BASE: models/heroes/<character.model>.glb (copy of blender/heroes/export/)
  animFile: 'HeroAnims.glb',       // the shared clips (copy of blender/heroes/export/HeroAnims.glb)
  sizeRatio: 1,                    // hero figure scale against its export size (the export is in game units: Mira = 7.0 like a crew figure)
  ringScale: 1,                    // multiplier of the selection / team ring radius (drawing only; crew.radius is simulation and unchanged)
  pickWidthRatio: 0.3,             // invisible pick box: width and depth = figure height × this (skinned meshes are not raycast)
  referenceBone: 'pelvis',         // its world scale in the export = units per metre (U × k) of the figure
  clips: {                         // logical name → clip name in HeroAnims.glb
    idle: 'idle', walk: 'walk', run: 'run', board: 'board', eject: 'eject', hit: 'hit', death: 'death',
    talk: 'talk', point: 'point', salute: 'salute',   // gestures: API only (cutscenes later); 'test_pose' is never played
  },
  loopGestures: ['talk'],          // gestures that loop until stopped (the others play once and hold their last frame until left)
  walkSpeedMps: 1.219,             // m/s the walk clip covers at timeScale 1 (hm3-hero-anims.md; × units per metre × size = units/s)
  runSpeedMps: 3.0,                // m/s the run clip covers at timeScale 1
  runThreshold: 0.6,               // share of the run reference speed above which the hero runs instead of walking
  thresholdHysteresis: 0.05,       // ± this share around runThreshold (no walk / run flicker while accelerating)
  minTimeScale: 0.25,              // a walking hero's clip never plays slower than this (keeps the legs moving)
  maxTimeScale: 2.5,               // … nor faster than this
  fade: 0.2,                       // s cross-fade between idle / walk / run (phase kept between walk and run)
  actionFade: 0.1,                 // s cross-fade into board / eject / death / a gesture
  gestureFade: 0.25,               // s cross-fade back from a gesture to idle
  hitMinProgress: 0.5,             // a new hit restarts the hit flinch only after this share of it played
  board: { hideAt: 1.0 },          // s: the hero stays in the scene for the board clip, hidden at this time (clip: jump at 0.5 s)
  eject: { cancelAfter: 0.63 },    // s into the eject clip (deepest crouch) after which moving cuts it short; else it plays to the end
  death: { hold: 4 },              // s a hero corpse (visual copy, the unit is gone from the world at once) stays after the death clip
  corpseMaxDt: 0.1,                // s: longest step of the corpse timer (a hidden tab must not jump the clip)
  // Procedural ponytail (bones hair_01 / hair_02, only on models whose skin weights use them): a damped spring on each bone tip
  // after the mixer step. stiffness / damping in 1/s² and 1/s, gravity = droop of the target as a share of the bone length,
  // maxAngleDeg = most a bone turns from its rest direction, groundClearance (m, canonical) = tip never lower than the ground
  // plus this, lastBoneLength (m, canonical) = length of the last bone (no child to measure), maxStep = longest spring step,
  // snapLengths = tip farther than this many bone lengths from its target jumps there (teleport, first frame), minWeight = skin
  // weight above which a bone counts as used, minLengthSq / minFlat = below these (squared length of head → tip, horizontal share of
  // the direction) a direction counts as degenerate and the rest direction / straight down is used.
  ponytail: {
    bones: ['hair_01', 'hair_02'], stiffness: 60, damping: 8, gravity: 0.3, maxAngleDeg: 70,
    groundClearance: 0.02, lastBoneLength: 0.27, maxStep: 1 / 60, snapLengths: 3, minWeight: 0.01,
    minLengthSq: 1e-12, minFlat: 1e-6,
  },
};
// --- [HM4] end ---

// --- [b5-crew] procedural crew member (src/procedural/crew/ProcCrew.js, docs/notes/b5-crew-venus.md) ---
// Visual only. One crew member as a ProcUnit (UnitKit: LOD0 skinned, far LOD instanced by the UnitBatcher). Model units =
// the GLB crew (≈ 7 high, feet on y = 0, forward +Z); Crew applies stats.crew.modelScale (0.5). The simulation never reads
// the model: Crew.bodyHeight / aimHeight come from stats.crew.simBody, so on / off changes no sim value.
export const PROC_CREW = {
  enabled: true,
  races: ['venus'],                  // races (style keys) that have a procedural crew; the others keep the GLB
  height: 7.0,                   // model units, reference height of the figure (informative; shape below adds up to it)
  defaultTeamColor: '#3a5ccc',
  segments: { sphere: [10, 7], limb: 8, joint: [8, 6] },   // wSeg × hSeg of spheres, sides of limb cylinders (base for variants without `seg`)
  pillowSubdiv: 2,               // [b4-crew-slim] subdivision per face of the cheap rounded box (segs: 0): 12 · n² = 48 triangles
  // [b6-crew] shape variants by style silhouette (kit.style.silhouette of data/buildingStyles.json; never by race). A variant
  // overrides parts of `shape` below: torso / head / visor / shoulder / pack / chest / belt (false = none) / foot, plus limbSeg /
  // jointSeg. `kind` picks the primitive: torso ellipsoid(default) | rounded | tapered | prism; head dome(default) | rounded |
  // tapered | facet; visor ellipsoid(default) | slab; shoulder pad sphere(default) | rounded | slab | facet; pack sphere(default) |
  // box | prism. Unknown silhouette = defaultVariant. Head top must stay ≈ height (7.0 ± 3 %), feet on y = 0 (legs untouched).
  defaultVariant: 'round',
  variants: {
    // [b4-crew-slim] `lean: true` = open limb ends hidden inside joints / pads, no hip ball; `seg` = sphere segments [w, h] per part,
    // belt / packCap = sides of those cylinders; handSeg = hand ball. segs: 0 of a rounded box = cheap 48-triangle pillow.
    round: {                     // = the base shape below (ellipsoid torso, dome helmet, ball pads, ball pack); ≈ 730 triangles
      lean: true,
      limbSeg: 6,
      jointSeg: [6, 4],
      jointScale: 0.92,          // knee / elbow ball radius × this: its low-poly vertices stay inside the hex limb (no spiky ring)
      handSeg: [8, 4],
      seg: { torso: [8, 6], head: [10, 6], pad: [6, 4], pack: [6, 3], visor: [6, 3], belt: 8, packCap: 6 },
    },
    rounded: {                   // ≈ 760 triangles
      lean: true,
      limbSeg: 6,
      jointSeg: [6, 4],
      jointScale: 0.92,
      handSeg: [6, 4],
      torso: { kind: 'rounded', w: 1.9, h: 2.05, d: 1.35, radius: 0.42, segs: 1 },
      chest: { z: 0.7, w: 1.0 },
      belt: false,
      head: { kind: 'rounded', w: 1.4, h: 1.3, d: 1.3, radius: 0.4, segs: 1 },
      visor: { kind: 'slab', w: 1.0, h: 0.34, d: 0.2, y: 0.05, z: 0.62, glowZ: 0.76 },
      shoulder: { kind: 'rounded', x: 1.22, w: 0.95, h: 0.62, d: 0.9, radius: 0.24, segs: 0, padY: 0.1 },
      pack: { kind: 'box', w: 1.05, h: 1.5, d: 0.75, radius: 0.25, segs: 0, y: 1.2, z: -0.95, capScale: 0.6, capH: 0.14, glowZ: -1.32 },
    },
    angular: {
      limbSeg: 6,
      jointSeg: [6, 4],
      torso: { kind: 'tapered', w: 1.55, topW: 2.15, h: 2.1, d: 1.3 },
      chest: { z: 0.68, w: 1.0 },
      belt: false,
      head: { kind: 'tapered', w: 1.4, topW: 1.0, h: 1.24, d: 1.3, crest: { w: 0.2, h: 0.26, d: 0.95, z: -0.05, sink: 0.08 } },
      visor: { kind: 'slab', w: 1.1, h: 0.28, d: 0.2, y: 0.08, z: 0.62, glowZ: 0.76 },
      shoulder: { kind: 'slab', x: 1.4, w: 1.0, h: 0.45, d: 1.0, tilt: 0.28, padY: 0.18 },
      pack: { kind: 'box', w: 1.2, h: 1.4, d: 0.85, radius: 0, y: 1.2, z: -1.0, capScale: 0.5, capH: 0.16, glowZ: -1.45 },
      foot: { w: 0.8, d: 1.3, z: 0.35 },
    },
    faceted: {
      limbSeg: 6,
      jointSeg: [6, 4],
      torso: { kind: 'prism', rTop: 0.98, rBottom: 0.76, h: 2.1, sides: 6 },
      chest: { z: 0.8, w: 0.8 },
      belt: false,
      head: { kind: 'facet', wSeg: 6, hSeg: 4 },
      visor: { kind: 'slab', w: 0.95, h: 0.3, d: 0.2, y: 0.05, z: 0.7, glowZ: 0.82 },
      shoulder: { kind: 'facet', x: 1.2, wSeg: 5, hSeg: 3 },
      pack: { kind: 'prism', rTop: 0.5, rBottom: 0.6, h: 1.5, sides: 6, y: 1.2, z: -0.95, capScale: 0.6, capH: 0.14, glowZ: -1.55 },
    },
  },
  shape: {
    hipY: 3.3,                   // hip joint height above the ground
    hipX: 0.5,                   // hip joint x
    pelvis: { w: 1.5, h: 0.5, d: 1.0, y: 0.1 },
    thigh: { len: 1.55, rTop: 0.42, rBottom: 0.34 },
    knee: { r: 0.36 },
    shin: { len: 1.45, rTop: 0.33, rBottom: 0.27 },
    foot: { w: 0.7, h: 0.3, d: 1.1, z: 0.25, drop: 0.15 },   // drop: foot centre below the ankle (ankle = shin end)
    torso: { y: 0.25, cy: 1.05, rx: 0.95, ry: 1.1, rz: 0.72 },   // torso bone above the hip; ellipsoid centre / radii
    chest: { w: 0.95, h: 0.7, d: 0.14, y: 1.25, z: 0.66 },       // team plate on the chest
    belt: { r: 0.85, h: 0.22, y: 0.05 },
    neck: { y: 2.15, r: 0.25, h: 0.35 },
    head: { y: 2.65, r: 0.72, sy: 1.0, sz: 1.05 },
    visor: { rx: 0.52, ry: 0.27, rz: 0.3, y: 0.05, z: 0.5, glowR: 0.1, glowZ: 0.78 },
    shoulder: { x: 1.1, y: 1.7, padR: 0.5, padSy: 0.75, padY: 0.08 },   // team pad sphere on the shoulder joint
    upperArm: { len: 1.3, rTop: 0.3, rBottom: 0.25 },
    elbow: { r: 0.27 },
    forearm: { len: 1.2, rTop: 0.25, rBottom: 0.22 },
    hand: { r: 0.3 },
    armRest: 0.08,               // rad, arms hang slightly outwards
    pack: { y: 1.25, z: -0.95, r: 0.55, sy: 1.15, capR: 0.36, capH: 0.12, glowR: 0.3, glowZ: -0.5 },
  },
  motion: {
    moveEpsilon: 0.3,            // units/s – below this the member idles
    runRefSpeed: 7,              // units/s – stride rate 1×
    minRate: 0.6,                // lowest stride rate while moving
    cyclesPerSecond: 1.5,        // full strides (left + right step) per second at rate 1
    blendRate: 8,                // 1/s – smoothing between idle and run
  },
  run: { thigh: 0.75, knee: 1.1, arm: 0.65, elbow: 0.9, lean: 0.14, twist: 0.12, bob: 0.45 },   // rad / model units
  idle: { breath: 0.025, breathRate: 0.35, look: 0.25, lookRate: 0.12, armSway: 0.03, swayRate: 0.3, packPulse: 0.15, packRate: 1.1 },
  preview: { gap: 9, squad: 5, spacing: 5, maxDelta: 0.1, switchEvery: 3, runSpeed: 10,   // console preview (UI only)
    compareRaces: ['earth', 'mars', 'venus', 'mercury'], compareSquad: 3 },   // spawnCrewCompare: races side by side, members each
};
// --- [b5-crew] end ---

// --- [J2] save ui ---
export const SAVE_UI = {
  nameMaxLength: 60,           // longest name of a saved game
  savedToastMs: 2500,          // how long the "saved" confirmation stays
  notifyStorageKey: 'steelMen.saveIncompatSeen', // localStorage: ids of incompatible saves the user already decided about
};
// --- [J2] end ---
// --- [A2-ui] continue lobby ---
export const LOBBY_CONTINUE = {
  pickMode: 'pick',                    // SaveLoadView.openList({ mode }) – the row button returns the save
  pickFilter: 'mp',                    // SaveLoadView.openList({ filter }) – multiplayer saves only
  phases: ['send', 'receive', 'replay', 'sync'], // phases of lobby.onContinueProgress (i18n lobby.continue.phase.<phase>)
  dragMime: 'text/x-steelmen-seat',    // dataTransfer type of a seat dragged by its grip
  percent: 100,                        // ratio -> percent
  dragTimeoutMs: 30000,                // a seat drag that never reports its end (aborted, focus lost) is dropped after this long
  dragGuardEvents: ['blur', 'pointerup', 'pointercancel', 'dragend'], // window events that end a seat drag (not 'drop': the seat row handles it first)
};
// --- [A2-ui] end ---
// --- [A2-net] multiplayer saves / continue lobby (src/net/SaveTransfer.js, src/net/MpContinue.js, docs/notes/a2-net.md) ---
export const NET_CONTINUE = {
  topic: 'save',             // transport topic of the save transfer host → clients (lobby, before the start)
  syncTopic: 'cont',         // transport topic of the end-of-replay hash exchange (after the start, before the lockstep)
  chunkChars: 3000,          // base64 characters of the save per chunk message (+ framing stays < NET.maxMessageBytes)
  maxSaveBytes: 32 * 1024 * 1024, // a transfer announcing more (gzip bytes) is refused by the clients
  pumpMs: 100,               // sender: one send round this often…
  chunksPerPump: 3,          // …with at most this many chunk messages (room capability ≈ 40 messages/s per client)
  ackMs: 250,                // receiver: acknowledgement at most this often (and repeated while incomplete)
  maxMissingReported: 48,    // receiver: missing chunk indices listed in one acknowledgement
  stallMs: 20000,            // no progress of the transfer for this long (either side) = net.continue.error.timeout
  syncResendMs: 400,         // end-of-replay hash re-sent this often until every player's arrived
  syncLingerMs: 15000,       // …and still answered this long after this client finished (late players)
  stallOfferMs: 45000,       // load / replay / sync / lockstep stuck this long = the host is offered to end the match
  endRepeat: 4,              // the host's "match ended" notice is sent this many times…
  endRepeatMs: 250,          // …this far apart
  aiFallbackDifficulty: 'normal', // AI that takes over a seat of a human who did not come back (original AI: its own difficulty)
  passGapAcks: 2,            // sender: a new pass over the still missing chunks waits this many ack intervals
  maxKeyLength: 64,          // receiver: longest i18n key accepted from the host's "transfer given up" message
  maxIdLength: 64,           // receiver: longest transfer id accepted (the id is "<code>-<base36>")
  base64Block: 0x8000,       // bytes per String.fromCharCode call while encoding the save
  hashRadix: 16,             // textHash is written in this base
  maxHashWords: 8,           // sync hash message: most 32-bit words of the world hash a peer may send
};
// --- [A2-net] end ---
// --- [J1] save games ---
// Saved game = replay: match settings + seed + every non-AI command from tick 0 (src/game/SaveGame.js,
// src/core/SaveStore.js, docs/notes/j1-save-core.md). Loading checks SIM_VERSION and the data fingerprint, never GAME_VERSION.
// Raise SIM_VERSION with every change that alters the simulation (combat, balance code, AI decisions, command
// executors, determinism fixes); text / UI / visual-only releases keep it, so saves stay loadable.
export const SIM_VERSION = 44; // 44 = [NM3] NM1 parts and vehicles buildable, their bodies and muzzles in data/mechSim.json (V2 boxes, orb socket), AI role @support; 43 = [NM2] mechanics of the NM1 parts and vehicles (armorPierce / armorShred in applyArmor, harpoon, self-centred stomp, pass-through orb, multiTarget, damage ramp, melee pierce, command aura / stability accuracy, reactor and aura attack speed, cooling, blink, walking vehicle, deploying shield + repair truck, shieldDrain; harpoon / deploy / debuff state in the hash; parts and vehicles hidden: buildable false); 42 = [MD1, same number for the whole block MD1] V2 sockets and pivots: measured joints of Mars and Mercury (waist, shoulders, grip, hipHeight in data/mechSim.json), real muzzles of 11 Earth / Venus / Mars part files; C_M12 vault block + wider terminal zones (SCENARIO.zoneWallMarginByType), VZ2 aircraft muzzles (simBody.sockets, launchSocketsAir) and defence guns of jetBomberHeavy; 41 =[SW1, same number for the whole block SW1] superweapons of the four factions: random impact inside the warning circle (world.rng), damage falloff, whole-body hits, radiation, bombFusion, state in the hash, buildable again; 40 = [OL4] research ids of the superweapon programs by naming convention (programBombIon, programBombNuclear, programBombPlasma; commands, campaign unlocks), AI config keys tech.towerLookout / tech.turretRail, dead concept-GLB fields removed from stats.json (model, animationSource, turret.models …; no simulation value read them); 39 = [OL3, same number for the whole block OL3] structure ids and robot part set ids by naming convention (centerCommand, panelSolar, quartersCrew = two crew buildings merged, Chassis, Hammer, ShieldLaser / CannonsPlasma / DeflectorPhoton = two sets merged … – stats.json keys, scenario / campaign data, commands, part keys; old ids only in tools/ol3-ids.ps1), research plasmaWeapons targets ShieldLaser legs only (partKind); 38 = [VZ1, same number for the whole block VZ1] vehicle ids by naming convention (tankCannon, tankHeavy, truckBuilder, jetFighter … – stats.json vehicles keys, scenario / campaign data, commands, procedural unit ids; old ids not kept, OL4); [VZ1-W3] vehicle simBody from the 29 new models (radius never larger than before, bodyHeight / aimHeight / muzzle, per launch socket muzzles simBody.sockets + sideways muzzle x, truckBuilder / truckDrill / tankLaser* / truckTargeting / jetLaser* own mercury entries), tankHeavy Earth volley of 2 × 35 (burst 2, weapon burstInterval 0.3 s, muzzle / muzzle_b), tankHeavy Mars rockets (vehicles.byRace.mars.weapons: heavyRocket, same damage / range / cycle), tankStealth turret.yawLimit 20° (hull turns the rest), tankMissileLight hover, truckDrill tracks (Venus wheels, vehicles.byRace.venus); 37 = [OL1-W3, same number for the whole block OL1] mech simulation bodies from data/mechSim.json (V2 boxes, mounts, muzzles; no hidden body GLB), part swap synchronous inside the command's tick (no deferLoad), arm slots = the robot's own sides (leftArm = +X; loadout data swapped so hands keep their weapons); [OL1] part key '<Set>/<kind>/<race>[@maker]' instead of the model path in commands / stock / queue (OL1-W2; catalog from stats.json, no parts.json); 36 = [BUGV2-2] captured parts keep their faction (stock key / MechPart path 'model.glb#race' via Stats.withOrigin where the model path alone gives the owner's race – Earth ↔ Mercury stand-in models; partRace reads the origin; field-mounted arms, bay unload and parts returned by a bay swap); 35 =[AN1-ML, unreleased, same number] hit type sweepNarrow (fist hook: weak arc, rules.combat.sweep narrowArc / narrowReach, fist variants single / sweepNarrow / single; rules.anim.rig Basic / Chassis melee fist moved from torso to arm, where the fist weapon is, so the sim uses the fist variants instead of the weapon hitType sweep); [AN1-HT, unreleased, same number; determinism reference must be re-checked] melee hit type per attack variant (rules.anim.meleeHitTypes.<family>, deterministic per-weapon variant counter, weapon hitType only as fallback); [AN1-F1] simulation without animation (melee hit type = weapons[].hitType instead of the played clip – Basic fist / shield bash / Katana sweep, Hammer slam, always; muzzles from the parts' rest pose × mech transform, no animated nodes; arm wreck: start transform, landing (ARM_WRECK.landTime) and bounds from the rest pose, no fall clip); 34 = [SW0b] fortressShields effect live (shield capacity ×1.3, no longer pending); 33 = [SW0] enhancers, archeology station and neutron bomb removed, turretRail buildable; 32 = [V2R-W3] (salvage analysis unlocks a fusion part: merge groups of stats fusion.merges, a faction owning any set of the group cannot analyse it, the fusion is built by the analysing faction – parts.<set>.<kind>.fusions.<maker> and the maker's race modifiers, fusion tier; fusion model paths RobotParts<Set>/fusion-<maker>-<source>/… in stock / loadouts / commands; stateHash mixes the maker of fusion parts only, matches without fusions hash as before); 31 = FN1(faction keys are planet ids: races in commands (placeStructure.race), lobby seats and start settings are 'earth' / 'mars' / 'venus' / 'mercury' instead of the old one-letter keys – a client of version 30 is refused by the lobby, SIM 30 saves report "simVersion"; world.stateHash itself is unchanged, the command hash and the harness units.crew hash (label crew:<race>) differ); 30 = AB1 (part abilities: personal / area shields absorb before the parts and recharge, guard factor after armour × race damageTaken, Lightbending evasion instead of cloak, RepairAuto regen out of combat, shield bash weapon, physical instant hits / pellets deflectable, AI ability scores for shields / guard / evasion / regen; AB1-W3: legs mobility.strafe – JetPhoton move sideways / backwards with the front on the fight, speed × strafe / reverse factor, pivotTurnFactor turn when standing, optional part variants byRace / fusions incl. own weapons); 29 = HHP1 (hero crew maxHp = max(HP × heroHpMul, profiles.json heroMinHp 570, user's choice: no single attack of a mech without salvaged foreign parts kills a campaign hero); no scenario = unchanged); 28 = PERF1 (per-tick obstacle list + re-plan budget PATHFINDING.replansPerTick, target scans every TARGET_SCAN ticks spread by eid, collisions via spatial hash + sqrt); 27 = FP1 (faction cost / buildTime per category, damageTaken after armour, Mars armor 1.05 → damageTaken.physical 0.9, Mercury armor 0.8, AI production lines × race buildTime); 26 = M05 shade (C_M05 canyon floors −8 / heightZones, front shade = night basins only so lava floods the canyons; the intro plays before tick 0 outside the sim, trigger `start` at 1 s again); 25 = UPR2e (M02 tutorial: wave timing with the tutorial on, new M02 timers / triggers); 24 = UPR2 + UPR2b (M01 tutorial start option, conditions `tutorial` / `gathered`, M01 wave timing with the tutorial on); UPR2 (soft formation slots: snap to free reachable cells, loose members don't brake the group; capture of crewless allied / neutral mechs on explicit order; arm drop on mech death by chance + wreck damping from 40 wrecks; allied unfinished structures can be helped); 23 = A10b (races.earth.modifiers.hp 1.06, races.mars.modifiers.hp 1.1 → 1.07, tankPlasmaLight hp 200 → 180); 22 = UPR1 (population reserved when a queued item starts, queue may exceed the cap; campaign outcome waits for the closing dialog, dialog line seconds ≥ voice clip); 21 = C8 (terrain heights: smoothed height field, height zones of campaign maps, smoothed rift dip, longer hill fade at starts, smooth edge of the levelled ground under buildings); 20 = C7 (walls stop direct fire in 2D – artillery / aircraft excepted, wall turrets over own walls; segment-from-inside-a-box rule + leg re-check against wall-corner slipping; destroyed gate lintel blocks mechs) + research.plasmaWeapons (+8 % energy damage of Mercury lasers, wired 30. 11. after A10); 19 = A10 (AI balance: base placement / expansion / surplus, research / tech / vehicles / parts, attackPlan in difficulty.json, Mercury part energy -15 %); 18 = campaign fixes (FLOOD pushes units out of a flooded zone, supply anchor only a Structure, convoy end slots inside the final zone; no scenario = unchanged); 17 = K10 QA (COUNT: a chain-primed / exploded charge can no longer be defused; clanJoins cancels the production queue of a taken-over structure; no scenario = unchanged); 16 = K8 (k8 scenario extension (shields) + scripts artillerySalvo / floodBridge in the scenario hash, flood obstacle source in the NavGrid; no scenario = unchanged); 15 = K10 (k10grow / k10vortex / k10count in the scenario hash, vortex sight / speed hooks in Auras / Movement; no scenario = unchanged); 14 = K9 (scenario condition `detected` / DETECT, k9 scenario state); 13 = K5 (scenario k5/k5cine state in the scenario hash, storm sight hook in Auras / UnitCombat / ModularMech; no scenario = unchanged); 12 = K3a + K3b (campaign AI modes, civilians / losses / provocation / relation flip, Combat scenario hooks, entity nav / chain / gates / convoy / defect); 11 = K1 (campaign scenario engine: scenario subsystem in the hash, neutral relation, tech context, team income / build multipliers); 10 = P2711 (capture of crewless enemy mechs, explicit board, setPlayerOption, crew healing, supply, structure sight 90 % of range + no reveal while building, rally targets); 9 = pathfinding v2 (exact cell anchors / edge tests, corner cutting, stand spot by path length, AI passages for builder vehicles); 8 = A16 (attack charge legs, photon deflector, hover photon jet legs, flamethrower cone, AI shield arms / ability scores); 7 = A15 (content purge per new_units, per-faction requiresTier, hopRun on speed legs, new start arms); 6 = A9 (research T2/T3, super tier, Data network, new buildings / parts, vehicle tiers); 5 = A14 (terrain speed factor per chassis, weighted A*); 4 = A8 (ASCII map wall height 12.3 ± 12 % → line of sight / wall stops); 3 = A7 (crew morale bail-out, melee sweep vs wrecks, formation P2 march); 2 = A1 (simBody of structures, AI production / placement, chunked commands) after v28
export const SAVE = {
  format: 'steelmen-save',      // marker of a save object / .smsave file
  formatVersion: 1,             // layout of the save object (not the simulation)
  hashEveryTicks: 300,          // checkpoint (stateHash + subsystem hash + command hash) every this many ticks (10 s)
  autosaveSeconds: 300,         // default autosave interval in game time
  autosaveCheckMs: 1000,        // how often (real time) the autosave timer looks at world.tick
  minAutosaveTicks: 1800,       // autosaveNow does nothing before this tick (1 min): a short new match keeps the old autosave
  replayChunkMs: 40,            // restore: simulate this long (real time) between yields to the browser (progress, loads)
  replayWaitMs: 4,              // restore: pause while a tick waits for a model / tracked load (readyForTick)
  progressStartShare: 0.03,     // restore progress reported once the match is set up (the rest = replayed ticks)
  fileExtension: '.smsave',
  fileMime: 'application/x-steelmen-save',
  fileNameMax: 60,              // exported file name: save name cut to this length
  revokeUrlMs: 10000,           // exportFile: the download URL is released this long after the click (late downloads)
  dbName: 'steelMen.saves',     // IndexedDB database (one object store)
  dbStore: 'saves',
  dbVersion: 1,
  autoSlot: 'auto',             // id of the single autosave (put(save, {slot: 'auto'}) overwrites it)
  restoreSlot: '__restore',     // hidden record: a save to restore after a page reload (scheduleRestore)
  restoreFlagKey: 'steelMen.restorePending', // sessionStorage flag of scheduleRestore
  // Data files whose content changes the simulation: their canonical JSON goes into the fingerprint, together with
  // the map file of the match. explosions.json (visual only) is left out.
  fingerprintFiles: [
    './data/stats.json', './data/mechSim.json', './data/buildingStyles.json', // [OL1-W2] part catalog from stats.json; [OL1-W3] mechSim = mech simulation bodies (Stats.loadStats)
    './data/ai/difficulty.json', './data/ai/buildOrders.json', './data/ai/armies.json', './data/ai/defense.json',
    './data/ai/research.json', './data/ai/doctrines.json', // [AID1] doctrine layers change the AI that replays a save
  ],
};
// --- [J1] end ---

// --- [B1-W3] work effects of procedural trucks (build sparks, repair glints, harvest dust; visual only) ---
export const PROC_WORK_FX = {
  enabled: true,
  seed: 0x5eed1234,           // own PRNG of the effects (never world.rng)
  additiveCap: 768,           // pool size: sparks, repair glints, flashes (one Points for all trucks)
  normalCap: 768,             // pool size: dust, debris
  maxFrameDt: 0.1,            // s – longest render step the particles integrate (tab switch, breakpoints)
  minLevel: 0.05,             // work level (0..1) below which nothing is emitted
  minPointPx: 1,              // px – smallest drawn point
  minViewDepth: 0.1,          // units – view depth floor in the point-size formula
  pointRadiusNorm: 4,         // shader: squared distance from the sprite centre is scaled by this (circle edge at r = 0.5)
  fadeInShare: 0.1,           // share of the life a particle takes to fade in
  minFrameGap: 0.0001,        // s – two onBeforeRender calls closer than this belong to the same frame
  pointScaleFallback: 600,   // px scale used when the camera is not a perspective one
  repairColor: '#46f0c8',     // repair glints (green-blue); build sparks use the unit style weaponGlow
  repairCoreMix: 0.45,        // repair glint colour mixed toward white
  sparkCoreMix: 0.55,         // spark colour mixed toward white (hot core)
  dustColor: '#9a8a72',       // base dust colour
  dustAccentMix: 0.12,        // share of the style palette accent in the dust colour (stays style driven)
  debrisDarken: 0.45,         // debris = dust colour × this
  // Per kind (work kind of ProcDriver): list of emitters. rate = particles/s at level 1,
  // life/size/speed = [min, max], up = initial upward share, spread = horizontal speed, gravity (units/s², + = down),
  // drag = 1/s velocity damping, alpha = peak opacity, grow = size multiplier at death, group = 'add' | 'norm'.
  kinds: {
    build: [
      { id: 'spark', color: 'weapon', group: 'add', rate: 64, life: [0.2, 0.55], size: [0.05, 0.11], speed: [1.6, 4.2], up: 0.7, spread: 1, gravity: 7.5, drag: 0.8, alpha: 1, grow: 0.4, jitter: 0.06 },
      { id: 'flash', color: 'weapon', group: 'add', rate: 10, life: [0.05, 0.14], size: [0.35, 0.6], speed: [0, 0.2], up: 0, spread: 0.2, gravity: 0, drag: 0, alpha: 0.7, grow: 1.6, jitter: 0.04 },
    ],
    repair: [
      { id: 'glint', color: 'repair', group: 'add', rate: 30, life: [0.5, 1.1], size: [0.07, 0.14], speed: [0.2, 0.9], up: 1.1, spread: 0.55, gravity: -0.9, drag: 1.2, alpha: 0.9, grow: 0.3, jitter: 0.18 },
      { id: 'flash', color: 'repair', group: 'add', rate: 5, life: [0.1, 0.25], size: [0.3, 0.5], speed: [0, 0.1], up: 0, spread: 0.1, gravity: 0, drag: 0, alpha: 0.55, grow: 1.5, jitter: 0.05 },
    ],
    harvest: [
      { id: 'dust', color: 'dust', group: 'norm', rate: 34, life: [0.7, 1.5], size: [0.28, 0.5], speed: [0.6, 2.0], up: 0.45, spread: 1, gravity: -0.15, drag: 1.6, alpha: 0.5, grow: 2.6, jitter: 0.25 },
      { id: 'debris', color: 'debris', group: 'norm', rate: 12, life: [0.35, 0.8], size: [0.05, 0.1], speed: [1.5, 3.6], up: 1.2, spread: 1, gravity: 9, drag: 0.3, alpha: 1, grow: 0.8, jitter: 0.1 },
    ],
  },
};
// --- [B1-W3] end ---

// --- [A7] blood stains (src/game/BloodStains.js): decals where crew squads die, display only ---
export const BLOOD_STAINS = {
  enabled: true,                 // no gore setting in the options yet; false = nothing is drawn
  event: 'steelmen:crewDied',    // window CustomEvent dispatched by Crew on death, detail { crew }
  max: 96,                       // instances in the one InstancedMesh (the oldest stain is replaced when full)
  lifetime: 70,                  // seconds a stain stays (visual time), the last fadeTime of it fades out
  fadeTime: 15,
  alpha: 0.8,                    // peak opacity
  size: [2.2, 4.2],              // stain diameter, world units (random per stain)
  scatter: 1.6,                  // random offset from the member's place, world units
  perMember: 1,                  // stains per squad member
  heightOffset: 0.06,            // above the terrain (z-fighting)
  slopeOffset: 1.2,              // extra lift per unit of slope × radius (stain on a slope)
  normalStep: 0.8,               // sampling distance for the terrain normal
  polygonOffset: -2,             // factor and units of the material's polygon offset
  renderOrder: 1,
  color: '#7d0f0f',
  sizeHalf: 0.5,                 // half of the stain size: radius used for the slope lift
  // canvas texture (own fixed PRNG: same look every run); radii / distances are shares of the texture size
  texture: {
    size: 128, blobs: 7, droplets: 14, seed: 90817,
    mainRadius: 0.3, mainAlpha: 1,
    blobSpread: 0.2, blobRadius: [0.08, 0.2], blobAlpha: 0.9,
    dropletDistance: [0.25, 0.47], dropletRadius: [0.02, 0.06], dropletAlpha: 0.95,
    gradientMid: 0.6, gradientMidAlpha: 0.8, // soft edge: colour stop and its alpha share
  },
};
// --- [A7] end ---

// --- [B5-muzzles] procedural muzzle fit (debug probe src/procedural/debug/MuzzleProbe.js) ---
export const PROC_MUZZLE = {
  probeRaces: ['earth', 'mars', 'venus', 'mercury'],  // styles the probe builds (mercury shows modelRace earth)
  tolerance: 0.1,                    // world units – max distance model socket ↔ stats simBody muzzle
  teamColor: 0x3a7bd5,               // paint of the probe models (never shown)
  digits: 3,                         // decimals in the printed table
  // Build-time fit of a procedural vehicle's main weapon to its stats simBody muzzle (src/procedural/units/MuzzleFit.js,
  // UnitModules turret() / weapon()). Budgets in MODEL units keep the model's look: what is left over stays a deviation
  // (docs/notes/b5-muzzles.md lists those exceptions with proposed data values)
  fit: {
    enabled: true,
    aircraft: false,       // jets / bombers: the default sim muzzle (radius ahead) is the wing span, not a gun – no fit
    stretch: [0.7, 1.6],   // barrel length factor range (cannon / gun / laser / plasma / lightning)
    lift: 0.3,             // max trunnion shift up / down
    slide: 0.4,            // max weapon shift along the barrel (rest after stretching; the only z fit of missile pods)
    pivotShift: 0.6,       // max turret shift along the hull (simBody.muzzle.pivotZ only)
  },
  // Wall turrets (WallTurretProc) fitted to stats simBody.muzzles (byRace): barrels move inside the head (up to its half
  // height − barrel radius), a rest of the height is taken by the pedestal (± share of its height), length × stretch,
  // barrel x towards the data (± xShift, GLB model units); fewer data muzzles than barrels → one barrel per data muzzle
  wall: { stretch: [0.7, 1.6], xShift: 0.3, pedestalShare: 0.4 },
};
// --- [B5-muzzles] end ---

// --- [B5-map-fx] procedural map materials (src/procedural/maps/MapMaterials.js, docs/notes/b5-map-fx.md) ---
// Visual only (own seeded noise, no world.rng). Dark stone walls + glowing lava in fissures for the A8 map restyle.
export const PROC_MAP_FX = {
  mechHeight: 8.2,               // world units – height of a procedural mech (stats simBody.bodyHeight 7.8–8.7), reference for walls
  wallHeightFactor: 1.5,         // default wall height = mechHeight × this
  stone: {
    textureSize: 256,            // px (square), tileable; colour + normal + roughness
    tileWorld: 6,                // world units one texture tile covers (blocks ≈ tileWorld / blockRows tall)
    blockRows: 4,                // block courses per tile
    blocksPerRow: [2, 3],        // block count range per course
    mortarWidth: 0.045,          // share of a course height
    bevel: 0.18,                 // share of a block's size over which the edge rounds off
    noiseAmount: 0.35,           // fine height / colour noise
    normalStrength: 3.2,
    colorDark: '#1f2024', colorLight: '#3b3c42', colorTint: '#2c2a2f', // block colours range (dark basalt)
    roughness: [0.78, 1.0],
    anisotropy: 4,
    seed: 7301,
    wallSegmentLength: 4,        // geometry subdivision along a wall (jagged top / crack lines)
    jag: 0.06,                   // top edge unevenness, share of the wall height
    metalness: 0.05,
    noisePeriods: [8, 16, 32, 64],  // lattice sizes of the tileable noise octaves
    blockWidthJitter: [0.6, 1.4],   // relative block width range inside a course
    colorMix: { shade: 0.8, fine: 0.2, tint: 0.4 },  // block colour: dark→light by shade+fine noise, tint share
    mortarDim: 0.45, mortarHeight: 0.1,              // colour multiplier where height < mortarHeight
    crackDepth: 0.18, crackWidth: 0.025, crackDim: 0.35, // dark crack lines (second noise near 0.5)
    roughFromHeight: 0.6,           // roughness: share from (1 − height), rest from fine noise
  },
  lava: {
    layerMix: [0.6, 0.4], warpMix: [0.65, 0.35],     // shader: weights of the two noise layers (a, b)
    layerScale: { a2: 2.1, b1: 1.7, b2: 3.9 }, driftScale: { a2: 1.7, b2: 0.6 }, // octave scales / relative drift speeds
    heatRange: [0.35, 1.0],         // smoothstep range where mid → hot colour
    seedScale: 0.731, seedMod: 1000, // noise offset = (seed % seedMod) × seedScale
    colorHot: '#ffd060', colorMid: '#ff6a10', colorCrust: '#1a0804',
    noiseScale: 0.11,            // noise cells per world unit
    flowSpeed: [0.18, 0.07],     // noise drift (units of noise space per second) x / z
    warp: 0.7,                   // domain warp of the flow
    crustLow: 0.5, crustHigh: 0.66, // smoothstep range of the dark crust over the noise value
    pulseAmount: 0.22, pulseSpeed: 1.3,
    intensity: 1.6,              // emissive multiplier (>1 = bright over tone mapping)
    edgeCrust: 0.3,              // ribbon geometry: crust grows towards the ribbon edges (0 = off)
    seed: 4417,
    timeWrap: 4096,              // seconds after which the time uniform wraps
  },
  rim: {
    color: '#ff5a10', intensity: 1.4, falloff: 2.0, pulseAmount: 0.25, pulseSpeed: 0.9, waveScale: 0.15, // waveScale: pulse phase per world unit
    polygonOffset: -2,           // factor and units
  },
  ribbon: { lift: 0.05, minSegments: 1 }, // createLavaRibbonGeometry: height above y 0, extra subdivision
};
// --- [B5-map-fx] end ---

// --- [A5] UI scaling below full HD (docs/roadmap/13-ui-scaling.md, docs/blocks/A5.md) ---
// Detail levels of the HUD by window height (CSS px, innerHeight): class on #hud-root, also used by menu / lobby / dialog CSS
// as the same breakpoints (@media cannot read var(), so CSS repeats these values with a "= UI_SCALE.…" comment).
export const UI_SCALE = {
  scaleMin: 0.7,               // replaces HUD_V2.scaleMin when the compact level is on (Hud.js #applyScale)
  breakpoints: {               // window height (CSS px): below `compact` → .hud-compact, below `tiny` → .hud-tiny
    compact: 800,
    tiny: 650,
    hysteresis: 20,            // a level is left only when the height is this much past the breakpoint (no flicker)
  },
  narrowWidth: 1100,           // window width (CSS px) below which the HUD is at least compact (4:3, narrow windows)
  fontMain: 12,                // px floor for main numbers (resources, HP)
  fontSmall: 11,               // px floor for small text (labels, hints)
  hitTarget: 32,               // px floor of a clickable target (padding grows, not the image)
  dialogFont: 14,              // px font of tooltips and dialogs (not scaled)
  userScales: ['auto', '0.75', '1', '1.25'], // settings.ui.hudScale (strings: Profile keeps only the default's type): 'auto' or a multiplier over the automatic scale
  userScaleDefault: 'auto',
  // One-time "turn on full screen" offer (c8): when not in fullscreen and the window is smaller than this
  fullscreenOffer: { width: 1280, height: 720 },
};
SETTINGS_DEFAULTS.ui.hudScale = UI_SCALE.userScaleDefault;  // Profile.js only keeps keys that exist in the defaults
SETTINGS_DEFAULTS.ui.fullscreenOffered = false;            // the c8 offer was shown once (never again)
// --- [A5] end ---

// --- [B3][SW1-W2] superweapon effects (src/procedural/fx/SuperweaponFx.js, SuperweaponResidue.js) ---
// Visual only. The look follows the WEAPON id (keys of `colors`: bombIon / bombNuclear / bombPlasma / bombFusion), never the
// faction. Sizes marked xR are multiples of the destruction radius `radius` (30 in the data); times in seconds.
export const PROC_SUPERWEAPON_FX = {
  maxEffects: 12,              // simultaneously running warhead / explosion effects (extra ones are dropped)
  shapeMax: 192,               // instances of one batched shape mesh (cylinder, sphere, dome, ring)
  pools: { glow: 1100, smoke: 2600, debris: 240 }, // particle capacity per batched InstancedMesh
  sphereDetail: [1, 1, 0],     // IcosahedronGeometry detail of the glow / smoke / debris particle spheres
  // Soft-edged materials (SuperweaponFx softMaterial): power = how fast brightness falls towards the silhouette, noise = 0..1 fire mottling
  soft: { glowPower: 1.2, smokePower: 0.9, smokeNoise: 0.6, beamPower: 1, beamNoise: 0.25, ballPower: 2.4, ballNoise: 0.5 },
  segments: 28,               // radial segments of cylinders / rings / domes
  sphereRows: 16,              // height segments of the shared shape sphere
  rim: { centerLevel: 0.1, power: 2.2 }, // fresnel of domes: centre brightness (0..1) and rim sharpness (volume instead of a flat disc)
  renderOrder: 12,             // after VFX.renderOrder (units, normal explosions)
  gravity: 26,                 // world units / s^2 for debris
  drag: 0.6,                   // particle velocity damping per second
  glowFadePower: 1.6,
  smokeFadeStart: 0.55,        // age ratio where smoke starts shrinking
  smokeOpacity: 0.85,          // peak alpha of a smoke puff (centre; fades to 0 at its edge)
  debrisOpacity: 1,
  lowDensityPuffBoost: 0.9,    // smoke puff size x (1 + this x (1 - effectScale)): fewer puffs at low density stay big enough to read
  // Colours per weapon id: core (white-hot), glow (main), accent (secondary), smoke, dust (ground). Kinds not listed here are ignored.
  colors: {
    bombIon: { core: 0xf2fbff, glow: 0x6ec8ff, accent: 0x2f7bff, smoke: 0x8296ab, dust: 0x8a9096 },
    bombNuclear: { core: 0xfff4d8, glow: 0xffa23a, accent: 0xff4a10, smoke: 0x3a342f, dust: 0x7a6648 },
    bombPlasma: { core: 0xf4eaff, glow: 0x9a6bff, accent: 0x3c6bff, smoke: 0x4a3a78, dust: 0x4a3d66 },
    bombFusion: { core: 0xfffbe8, glow: 0xffd23a, accent: 0xff9a10, smoke: 0x6a5a34, dust: 0x8a7440 },
  },
  // Ground puff of a launch (from the building) and the smoke it keeps blowing while the warhead climbs
  launch: {
    smoke: 60, sparks: 40, smokeSpeed: [3, 14], smokeUp: [2, 9], smokeLife: [2.5, 5], smokeSize: [3, 7], smokeSizeEnd: 12,
    sparkSpeed: [6, 26], sparkUp: [8, 30], sparkLife: [0.5, 1.3], sparkSize: 1.4, spread: 4, drag: 1.1,
    smokeTime: 1.6, smokeRate: 45,
  },
  // The warhead: body + nose + collar + three stacked flame cylinders + glowing streak. Axis is vertical.
  warhead: {
    length: 10, radius: 1.2, noseLength: 3.4, collarShare: 0.16, collarRadius: 1.3, bodyBrightness: 0.9,
    haloSize: 3.6, haloShare: 0.3,
    flameLength: 16, flameRadius: 1.7, flameOuterShare: 0.5, flameMidRadius: 0.62, flameMidLength: 0.78, flameCoreRadius: 0.3, flameCoreLength: 0.55,
    flameHz: 26, flameFlicker: 0.28,
    streakLength: 70, streakRadius: 0.5, streakShare: 0.35, streakRamp: 0.25, streakMin: 0.5, streakGap: 0.9, // streak reaches full length at this share of the flight; drawn above this length, starting this share of the flame length behind the tail
    ascentHeight: 700, ascentPower: 2,    // height above the building = ascentHeight x (t / ascentTime)^power (leaves the screen)
    descentHeight: 520, descentPower: 1.8, // starting height above the ground; falls as height x (1 - (t / fallTime)^power)
    trailRate: 60,                         // smoke + spark puffs per second behind the warhead (x effectScale)
    trailSmoke: { life: [1.6, 3.2], size: 1.8, sizeEnd: 4.5, speed: 1.5, drag: 1.2, spread: 1.2, back: 3 },
    trailSpark: { life: [0.35, 0.8], size: 1.6, sizeEnd: 0.2, speed: 4, chance: 0.6 },
    // [MD1] The model (SuperweaponWarhead.js, blender/fx/warhead/): dir under MODELS_BASE, Warhead.glb + Warhead_glow.png +
    // Warhead_<weapon id>.png; length = length of the GLB (drawn `length` long); haloShare replaces the one above (a solid body
    // must not be washed out). Until it is loaded the simple shapes above are drawn.
    model: { dir: 'fx/warhead/', length: 10, roughness: 0.55, metalness: 0.25, emissive: 1.6, anisotropy: 4, haloShare: 0.1 },
    // [MD1] The building's own `fire` clip throws a missile first: the effect's warhead takes over when the clip hides it.
    // time = s from the launch, height = middle of the clip's missile above the ground (GLB units, x the model's scale),
    // speed = its units / s at that moment, x / z = its place off the building's middle (GLB axes, default 0, turned with
    // the building); then handoverBlend s to the normal path. A weapon not listed, or a building
    // without a loaded GLB, starts at once (docs/notes/md1-sw-bombs.md section 3, docs/notes/md1-warhead.md).
    handover: {
      bombIon: { time: 1.2, height: 82.6, speed: 90 },
      bombPlasma: { time: 0.5, height: 48, speed: 60 },
      bombFusion: { time: 0.333, height: 67.8, speed: 110 },
      bombNuclear: { time: 1.033, height: 95.6, speed: 160, z: 2.5 }, // the silo stands 2.5 off the building's middle
    },
    handoverBlend: 1.8,   // shorter = the fusion warhead visibly slows down before the path catches up
  },
  // ---- bombIon: blue-white flash, tall column, electric arcs, ionised wave ----
  ion: {
    dur: 5.2,
    flash: { life: 0.55, size: 1.3, min: 0.35, lift: 0.3, haloSize: 1.8, haloShare: 0.5 },
    column: { life: 1.5, radius: 0.28, height: 15, brightness: 0.6, grow: 0.5, glowWidth: 2.2, glowShare: 0.45, fadePower: 2.5 },
    wave: { life: 1.5, size: 2.6, lift: 0.5, ring: 'core', ringShare: 0.9, dome: 'glow', domeShare: 0.35, domeWidth: 1, domeHeight: 0.55 },
    wave2: { life: 1.2, size: 1.8, lift: 0.7, ring: 'accent', ringShare: 0.9, dome: 'accent', domeShare: 0.2, domeWidth: 0.9, domeHeight: 0.3 },
    waveGap: 0.28,
    // Arcs: jagged chains of thin cylinders from the centre, re-rolled `hz` times per second (pure hash of the step, no state)
    arcs: { life: 2.2, hz: 22, count: 8, segments: 4, reach: 1.1, radius: 0.5, jitter: 0.6, rise: 0.45, brightness: 1.25, lift: 1 },
    sparks: { n: 110, speed: [0.3, 1.4], up: [0.1, 1], life: [0.6, 1.8], size: 0.07, sizeEnd: 0.01, spread: 0.1, grav: 0.4, drag: 0.5 },
    mist: { n: 150, speed: [0.2, 0.9], up: [0.02, 0.3], life: [3, 5.5], size: 0.14, sizeEnd: 0.3, spread: 0.8, drag: 1 },
    // aftermath over the whole radius: low drifting smoke and flickering sparks until `until` s
    linger: { until: 5, spread: 0.9, sparkRate: 70, up: [2, 9], life: [0.4, 1.1], size: 0.45, sizeEnd: 0.05, smokeRate: 24, smokeLife: [3, 5], smokeSize: 0.12, smokeSizeEnd: 0.26 },
    debris: { n: 24, speed: [0.3, 1.2], up: [0.5, 1.5], life: [1.4, 3], size: 0.02, sizeEnd: 0.02, spread: 0.2, grav: 1, drag: 0.15 },
  },
  // ---- bombNuclear: blinding flash, fireball, rising mushroom (stem + cap), dust skirt ----
  nuclear: {
    dur: 10,
    flash: { life: 1.1, size: 2.3, min: 0.4, lift: 0.3, haloSize: 1.7, haloShare: 0.55 },
    fireball: { life: 5.5, grow: 2.2, size: 1.15, min: 0.25, squash: 0.9, lift: 0.7, baseLift: 0.45, fadePower: 1.3, split: 0.35, haloSize: 1.35, haloShare: 0.3 },
    mush: {
      riseTime: 9, emitTime: 8, capHeight: 3.7, capRadius: 1.4, capMin: 0.3, capLift: 0.9, capSquash: 0.5,
      stemRadius: 0.14, stemFlare: 0.7, stemShare: 0.85, hotLife: 5.5, hotFadePower: 1.4, hotBrightness: 0.6, stemGlow: 0.06,
      stemRate: 60, capRate: 150, emberRate: 18,
      baseShare: 0.3, baseRadius: 0.55, baseSpeed: 9, baseSize: 0.16, baseSizeEnd: 0.4, // dust fed in at the foot (share of the stem puffs)
      stem: { life: [6, 11], size: [0.07, 0.1], sizeEnd: 0.17, speed: [0.3, 3], up: [3, 10], drag: 0.7 },
      cap: { life: [7, 13], size: [0.17, 0.23], sizeEnd: 0.36, speed: [1, 4], up: [0, 3], drag: 1.2 },
      ember: { life: [0.5, 1.1], size: 0.045, sizeEnd: 0.01, speed: 5 },
    },
    wave: { life: 1.3, size: 2.8, lift: 0.5, ring: 'dust', ringShare: 1.3, dome: 'core', domeShare: 0.18, domeWidth: 0.9, domeHeight: 0.35 },
    vapor: { life: 1.8, size: 2.2, height: 1.1, share: 0.55 },  // thin white ring high in the air (condensation)
    skirt: { n: 170, speed: [0.5, 1.5], up: [0, 0.1], life: [4, 8], size: 0.2, sizeEnd: 0.55, spread: 0.3, drag: 0.9 },
    debris: { n: 60, speed: [0.3, 1.3], up: [0.6, 2], life: [1.6, 3.4], size: 0.025, sizeEnd: 0.02, spread: 0.2, grav: 1, drag: 0.15 },
    embers: { n: 90, speed: [0.2, 1.1], up: [0.3, 1.6], life: [0.8, 2], size: 0.08, sizeEnd: 0.01, spread: 0.2, grav: 0.5, drag: 0.5 },
  },
  // ---- bombPlasma: violet sphere that collapses and bursts into tongues and a glowing ring ----
  plasma: {
    dur: 4.8,
    growLife: 0.2, implodeLife: 1.15, sphereSize: 1.05, lift: 0.45, shrink: 0.985, minSize: 0.6, brightMin: 0.4, shellShare: 0.7, coreSize: 0.55,
    crackle: { count: 9, hz: 24, length: 0.35, radius: 0.04, brightness: 0.8 },
    inward: { n: 130, life: [0.7, 1.05], size: 0.07, sizeEnd: 0.02 },
    flash: { life: 0.6, size: 1.5, min: 0.4, lift: 0.3, haloSize: 1.6, haloShare: 0.45 },
    tongues: { count: 12, life: 1.5, hz: 20, length: 1.7, radius: 0.075, brightness: 1.1,
      outerShare: 0.55, coreRadius: 0.4, coreLength: 0.9, rampSpeed: 1.4, fadePower: 1.5 }, // outer tongue brightness share; bright core radius / length share; growth speed; fade curve
    wave: { life: 1.4, size: 1.6, lift: 0.6, ring: 'core', ringShare: 1, dome: 'accent', domeShare: 0.3, domeWidth: 0.9, domeHeight: 0.8 },
    hotRing: { life: 1.9, size: 1.4, share: 1, glowShare: 0.5 },
    sparks: { n: 150, speed: [0.4, 1.4], up: [-0.1, 0.8], life: [0.6, 1.6], size: 0.07, sizeEnd: 0.01, spread: 0.1, drag: 0.6 },
    puff: { n: 120, speed: [0.15, 0.6], up: [0.02, 0.3], life: [3, 5], size: 0.12, sizeEnd: 0.3, spread: 0.7, drag: 1 },
    linger: { until: 5, spread: 0.9, sparkRate: 70, up: [2, 9], life: [0.4, 1.1], size: 0.45, sizeEnd: 0.05, smokeRate: 24, smokeLife: [3, 5], smokeSize: 0.12, smokeSizeEnd: 0.26 },
  },
  // ---- bombFusion: golden "small sun" that swells, flares, then bursts into a double wave and a small mushroom ----
  fusion: {
    swellTime: 2.6, sunSize: 0.85, sunMin: 0.08, lift: 0.6, pulseHz: 3, pulseAmp: 0.06, haloSize: 1.5, haloShare: 0.4, coronaSize: 1.9, coronaShare: 0.28,
    spikes: { count: 9, length: 0.5, radius: 0.1, spin: 0.9, hz: 1.7, brightness: 0.85,
      elevBias: 0.25, elevRange: 1.5, baseShare: 0.85, lenMin: 0.35, lenVar: 0.65, radiusMin: 0.7, radiusVar: 0.5 }, // prominences on the surface (elevation = (hash - bias) x range rad; base at this share of the sun radius; length / width = min + var x flare phase)
    flash: { life: 1, size: 2, min: 0.4, lift: 0.2, haloSize: 1.7, haloShare: 0.55 },
    remnant: { life: 2.4, size: 0.9, fadePower: 1.4, split: 0.4 },  // split = share of the life where white-gold turns into orange  // the sun cools after the burst
    wave1: { life: 1.4, size: 2.5, lift: 0.5, ring: 'core', ringShare: 1.2, dome: 'glow', domeShare: 0.3, domeWidth: 0.9, domeHeight: 0.4 },
    wave2: { life: 1.6, size: 1.8, lift: 0.5, ring: 'glow', ringShare: 1, dome: 'accent', domeShare: 0.2, domeWidth: 0.8, domeHeight: 0.35 },
    waveGap: 0.5,
    mush: {
      riseTime: 6, emitTime: 5, capHeight: 2.3, capRadius: 0.95, capMin: 0.3, capLift: 0.9, capSquash: 0.55,
      stemRadius: 0.1, stemFlare: 0.7, stemShare: 0.85, hotLife: 4, hotFadePower: 1.3, hotBrightness: 0.65, stemGlow: 0.06,
      stemRate: 40, capRate: 100, emberRate: 14,
      baseShare: 0.3, baseRadius: 0.45, baseSpeed: 7, baseSize: 0.13, baseSizeEnd: 0.32,
      stem: { life: [4, 8], size: [0.06, 0.09], sizeEnd: 0.14, speed: [0.3, 3], up: [3, 9], drag: 0.7 },
      cap: { life: [5, 9], size: [0.13, 0.18], sizeEnd: 0.3, speed: [1, 3.5], up: [0, 3], drag: 1.2 },
      ember: { life: [0.5, 1], size: 0.04, sizeEnd: 0.01, speed: 4 },
    },
    sparks: { n: 120, speed: [0.3, 1.3], up: [0.2, 1.2], life: [0.7, 1.8], size: 0.07, sizeEnd: 0.01, spread: 0.15, grav: 0.5, drag: 0.5 },
    skirt: { n: 90, speed: [0.4, 1.2], up: [0, 0.1], life: [3, 6], size: 0.16, sizeEnd: 0.42, spread: 0.25, drag: 0.9 },
  },
  // ---- Residue stain (SuperweaponResidue.js): driven only by world.superweapons.activeResidues() ----
  residue: {
    max: 12,                   // stains drawn at once (the oldest ones of the list win)
    colors: { bombNuclear: 0x5dff2a, bombFusion: 0xffd91a }, // molten uranium green / fusion yellow; kinds not listed leave no stain
    rings: 8, segments: 24,    // grid of one stain (follows the terrain at ring spacing)
    extent: 1.15,              // grid radius x radius (the irregular outline lies inside)
    lift: 0.45,                // world units above the terrain
    polygonOffset: -2,         // depth bias against terrain flicker
    renderOrder: 3,            // after the opaque scene, before the explosion effects (units are opaque and stay on top)
    growSeconds: 3.5,          // from startTick the stain spreads over this long
    fadeSeconds: 6,            // it fades out over the last seconds before endTick
    glowPulseHz: 1.3,
    outlineBase: 0.825,        // mean outline radius in grid units (grid extent x this = ~0.95 x radius; the wobble keeps it 0.85..1.05 x radius)
    growMin: 0.12,             // share of the outline radius at the first moment of growth (grows to 1)
    alpha: 0.9,                // peak opacity of a stain
    bubbleShare: 0.45,         // share of the grid cells that blow bubbles at full effect density
    bubbleMinScale: 0.4,       // effectScale below this: no bubbles (stain stays readable)
    // vapour: dim additive puffs (translucent), rate per second per stain of radius 30 (scales with area, effectScale and the stain's own strength)
    vapor: { rate: 5, minScale: 0.15, life: [2.5, 4], size: 1.2, sizeEnd: 3.2, rise: [2.5, 5.5], spread: 0.8, drag: 0.5, glow: 0.2, seed: 0x51ed270b },
    vaporRefRadius: 30,
  },
  // debug demo (demo() in SuperweaponFx.js): the four weapons side by side, launch, pause, fall, impact, stains
  demo: { spacing: 130, ascentTime: 2.4, pause: 1.5, fallTime: 3, radius: 30, residueDelay: 3, residueSeconds: 24, afterSeconds: 28 },
};
// --- [B3] end ---

// --- [K1] campaign scenario engine (src/game/scenario/**, docs/campaign/DESIGN.md, docs/notes/k1-interfaces.md) ---
// Simulation constants of the mission scenario. Values marked ★ in DESIGN are defaults; balance numbers live in
// data/campaign/profiles.json (DIFFICULTY.md), never here. Owners add their keys only through the coordinator.
export const SCENARIO = {
  evalEveryTicks: 6,           // zones + triggers evaluated when tick % this === 0 (5× per second at 30 Hz)
  forcesEveryTicks: 15,        // scripted forces (waves, patrols, hold) re-plan their orders this often
  maxScriptedUnits: 160,       // live scripted units per mission (coop.maxUnits overrides); waves are cut from the end
  missionsUrl: './data/campaign/missions/', // <id>.json (MissionLoader)
  campaignsUrl: './data/campaign/',         // <campaignId>.json, profiles / characters / loadouts / entities .json
  campaigns: ['mercury', 'venus', 'earth', 'mars'], // order in the campaign menu (data decide what is inside)
  debugCampaigns: ['test'],    // appended to the menu with ?testCampaign=1 (data/campaign/test.json, "debug": no tech filter)
  zoneWallMargin: 1,           // cells around a marker on wall substrate `B` that still count as inside its zone
  zoneWallMarginByType: { terminal: 2 }, // [MD1] other margin per marker type: robots standing at a terminal (centre ~16 u from the block centre) count
  startBaseHalf: 80,           // world units – half side of the square used by `place.base: "start"` auto-layout (36 fits < 5 buildings, K1c)
  spawnSpacing: 9,             // world units between spawned / pre-placed units of one group
  orderSpacing: 8,             // world units – spread of a group around its order point
  baseGap: 10,                 // world units – free lane between buildings of an auto-laid base
  baseScanStep: 2,             // world units – candidate grid step of BasePlacer.layoutBase
  baseDefaultHalf: 12,         // world units – half side of a building without a footprint
  baseClearHalf: 14,           // world units – smallest free square in the middle of a base laid around a start
  baseClearUnitMargin: 14,     // world units – a start base keeps this much free beyond the outermost spawn ring of its units (≈ biggest unit radius + clearance)
  baseRoadHalf: 16,            // world units – half width of the 4 free roads from the middle of a start base out of it (≥ biggest unit radius 13.8 + clearance)
  entityDefaultHalf: 10,       // world units – half side of an entity spawned at a point (no marker rect)
  entityDefaultHeight: 10,     // world units – block height without visual.height
  entityWallLift: 1,           // world units – an entity block on wall cells stands this much above the highest wall
  entityBlastFalloff: 0.5,     // share of the blast damage at the edge of an entity's explosion
  structureSpacingMul: 3,      // × spawnSpacing between several structures / entities of one placement spec at a point
  baseOverflowGrow: 2,         // BasePlacer: the search area grows this many rect sizes per side for buildings that do not fit
  entityColor: '#9aa0a6',      // entity block colour without visual.color
  entityVisualGrow: 0.3,       // world units an entity block on wall cells is wider (no z-fighting with the walls)
  entityAimFactor: 0.5,        // aim point of an entity at this share of its block height
  autopilot: { everyTicks: 30, reissueTicks: 150, holdRadius: 40, engageRadius: 120, strayFactor: 3, heroSafeDist: 150, heroThreatRadius: 120, heroZoneWaitSeconds: 8 }, // test driver (scripts/autopilot.js): think, re-order, hold radius, holdBase goes after enemies this close to the held point; strayFactor: holdBase / route calls back a unit further than strayFactor × radius from the point; heroSafeDist: hero keeps this far behind the group / runs this far from a threat; heroThreatRadius: a hostile mobile unit this close makes the hero walk away; heroZoneWaitSeconds: the group holds a hero zone this long → the hero goes in even with hostiles around
  dialogDefaultSeconds: 4,     // dialog line without `seconds`
  endDialogMaxSeconds: 90,     // [UPR1] a decided victory / scripted defeat waits for the queued dialog at most this long (sim time)
  hintDefaultSeconds: 6,       // hint without `seconds`
  heroHpMul: 1,                // fallback hero HP multiplier when the difficulty profile has none
  heroMinHp: 0,                // [HHP1] fallback minimum HP of a hero crew when profiles.json has no heroMinHp (0 = none; tools/hero-hp-calc.ps1)
  coop: {
    giveMax: 5000,             // scnGive: most ore + energy one team may send per tick ★
    reinforce: { cost: { ore: 600 }, cooldownSeconds: 180 }, // scnReinforce ★
  },
  // [K3a] civilians mode (Forces.js, docs/notes/k3a-forces.md)
  civPauseSeconds: 4,          // shortest pause of a civilian between walks
  civPauseRandomSeconds: 6,    // + world.rng up to this many seconds
  civAlertSeconds: 3,          // how long a hit counts as "fighting nearby"
  civAlertRadius: 60,          // world units around the victim / shooter of a hit
  civFleeDistance: 50,         // world units of one flight
  civFleeReplanSeconds: 2,     // a fleeing civilian re-aims this often
  civCombatEvents: 32,         // ring buffer size of recent hits
  civMapMargin: 10,            // world units – a flight ends this far from the map edge
  // [K3b] entity mechanics (docs/notes/k3b-*.md)
  chainDelay: 0.5,             // s – chain explosion delay of an entity without data chainDelay (k3b/chain.js)
  gateOpenScale: 0.12,         // height share of an open gate block (Entities.js)
  convoy: { speed: 0.6, stopAt: 90, spacing: 18, checkTicks: 10, resumeTicks: 60, arriveRadius: 14, catchupGap: 1.5, catchupMul: 1.5, lagFactor: 2.5, leaderSlowMul: 0.5, retryTicks: 90, maxTries: 3, zoneMargin: 10 }, // k3b/convoy.js escort column; zoneMargin: end slots keep this far inside a final marker zone (at most half the side)
};
// --- [K1] end ---
// --- [K7-net] co-op campaign network (src/net/CoopSession.js, Lobby mode 'coop', docs/notes/k7-net.md) ---
export const COOP = {
  seats: 2,                  // Lobby: side A (seat 0) + side B (seat 1)
  idMaxLength: 32,           // campaign / mission id length accepted in a mission choice
  progressMaxBytes: 2048,    // published host progress: bonus lists dropped above this, then the done maps
  progressMaxCampaigns: 16,
  fingerprintMaxLength: 64,  // presence / state data fingerprint length accepted
  resumeKey: 'steelMen.coopResume', // sessionStorage key of the Next / Retry reload resume
  resumeMaxAgeMs: 120000,    // an older resume is ignored
  resumeTimeoutMs: 90000,    // reconnect attempts after the reload give up after this
  resumeRetryMs: 1500,       // pause between two reconnect attempts
  goRepeatMs: 300,           // the host's Next / Retry notice re-sent this often…
  goTimeoutMs: 3000,         // …until the guest acknowledges or this passes (the host reloads anyway)
  reloadDelayMs: 250,        // the guest's acknowledgement gets out before its reload
  ackRepeat: 2,              // acknowledgements sent by the guest
  resumePasswordMax: 64,     // longest room password kept for the resume
};
// --- [K7-ui] co-op campaign UI (src/ui/campaign/CoopLobby.js, CoopPanel.js, docs/notes/k7-ui.md) ---
export const COOP_UI = {
  defaultVisibility: 'public', // [UPR2] new co-op room: 'public' = in the co-op room list (P2P only), 'code' = join by code only
  visibilityKey: 'steelMen.coopVisibility', // [UPR2] sessionStorage: the host's last choice (kept over the Next / Retry reload)
  resumeReserveMs: 95000,    // [UPR2] host after Next / Retry: not listed until the partner is back or this passes (seat kept for them)
  directory: {               // [UPR2] co-op room list (src/net/LobbyDirectory.js kind 'coop'); timings / limits = NET.directory
    topicSuffix: 'coop-dir-v1', // own Nostr `x` tag (p2p.appId + ':' + this): skirmish lists never see co-op rooms
    maxSim: 1000000,         // sanity cap of the SIM_VERSION number read from an entry
  },
  givePresets: [{ ore: 100 }, { ore: 500 }, { energy: 100 }, { energy: 500 }], // "send resources" buttons (simulation caps: SCENARIO.coop.giveMax)
  statusPollMs: 500,         // in-game panel: how often world.scenario.coopStatus() is read (wall clock, UI only)
  sentFlashMs: 700,          // "sent" flash on a button (CSS 0.7s)
  maxProgressIndex: 1000,    // sanity cap of the host progress received over the network (unlocked)
};
// --- [K7] end ---
// --- [K5] campaign II map mechanics, cutscene, ship launch (src/game/scenario/k5/, src/ui/campaign/k5/, docs/notes/k5-w1.md, k5-w2.md, k5-w3.md) ---
export const MECHANICS = {
  floodPushMargin: 6,         // FLOOD: a unit in a flooded zone is sent this far past the edge (+ its radius)
  shadeRef: 'm:u',            // default shade zone reference (SUN, FRONT)
  sunPeriod: 90,              // s, whole furnace cycle
  sunWarn: 10,                // s, warning before the burn
  sunBurn: 20,                // s, burn phase
  sunPulse: 1,                // s between damage pulses
  sunDamage: 40,              // energy damage per pulse
  frontBands: 8,              // number of strips across the map
  frontBandSeconds: 60,       // s until the next strip burns
  frontPulse: 1,              // s between damage pulses behind the line
  frontDamage: 60,            // energy damage per pulse behind the line
  stormPeriod: 120,           // s, whole storm cycle
  stormWarn: 10,              // s, warning before the storm
  stormDuration: 30,          // s, storm phase
  stormSightMul: 0.4,         // sight multiplier during the storm
  stormWarnIntensity: 0.35,   // UI storm intensity reached at the end of the warning
  stormRampSeconds: 3,        // UI ramp in / out of the storm intensity
  cineStepSeconds: 3,         // s, cutscene step without `seconds`
  cineQueueMax: 8,            // max waiting cutscenes (more are dropped with a warning)
  launchIntervalSeconds: 20,  // s between ship launches (shipLaunch without `interval`)
  launchTagRadius: 40,        // world units, search radius of the tagged entity at a ramp
  launchFxSeconds: 8,         // s, lift-off effect length reported to the UI
  // [K8] ARTY / SHIELD / FLOOD (docs/notes/k8-arty.md, k8-w1.md)
  artyRadius: 20, artyWarnSeconds: 4, artyIntervalSeconds: 12, artyDamage: 120, artyDamageType: 'physical',
  shieldCheckSeconds: 0.2, floodPeriodSeconds: 40, floodWarnSeconds: 5, floodFloodedSeconds: 15,
  ui: { // view only (src/ui/campaign/k5/shared.js: uiConst(key, fallback))
    // [K8] ARTY circles, shield bubble, flood overlay (src/ui/campaign/k8/*)
    artyMaxCircles: 32, artyLift: 0.6, artyRingWidth: 0.08, artySegments: 48, artyImpactSeconds: 0.9, artyImpactGrow: 0.4,
    artyWarnColor: 0xff3b1f, artyFillColor: 0xff6a2a, artyImpactColor: 0xffd27a, artyFillLevel: 0.35, artyPulseHz: [1.5, 6],
    artyStaleSeconds: 2,
    shieldMaxBubbles: 24, shieldColor: 0x4fc3ff, shieldFlashColor: 0xd8f4ff, shieldLevel: 0.28, shieldFlashSeconds: 0.35, shieldPulseHz: 0.8,
    shieldGrow: 1.35, shieldPad: 1.5, shieldMinHeight: 4, shieldUpSeconds: 0.5, shieldHeightScale: 1.2, shieldSegments: [24, 10],
    floodMaxZones: 16, floodLift: 0.5, floodWarnColor: 0xffa630, floodWaterColor: 0x2f8cff, floodWarnLevel: 0.3, floodWaterLevel: 0.55,
    floodWarnHz: [1, 4], floodRippleHz: 0.6, floodFadeSeconds: 0.8, floodEbbFloor: 0.35,
    groundGridCell: 8,        // ground overlay sampling cell (world units)
    groundLift: 0.35,         // overlay lift above the terrain
    shadeEdge: 3,             // soft edge of the shade zones
    frontEdge: 7,             // glowing edge width of the heat front
    sunAlpha: 0.34,           // furnace glow opacity
    lavaAlpha: 0.78,          // burnt-area opacity
    sunColor: 0xff7a1e,       // furnace glow colour
    lavaColor: 0x8c1a05,      // burnt-area colour
    lavaHotColor: 0xffb43c,   // burnt-area edge / hot colour
    sunWarnLevel: 0.3,        // glow level during the sun warning
    sunFadeRate: 1.4,         // glow fade speed (1/s)
    sunPulseSeconds: 1,       // glow pulse period in the burn phase
    sunWarnPulseSeconds: 2.4, // glow pulse period in the warning phase
    frontPulseSeconds: 1.8,   // front edge pulse period
    frontFollowRate: 1.6,     // how fast the drawn line follows the simulated one
    stormStreaks: 260,        // max dust streak instances
    stormBox: 170,            // size of the streak box around the camera target
    stormHeight: 55,          // height of the streak box
    stormWindX: 0.9,          // wind direction x
    stormWindZ: 0.35,         // wind direction z
    stormWindSpeed: 85,       // streak speed (world units / s)
    stormStreakLength: [5, 13], // streak length range
    stormStreakThickness: 0.16, // streak thickness
    stormColor: 0xd9b27c,     // dust colour
    stormStreakOpacity: 0.5,  // streak opacity
    stormOverlayOpacity: 0.5, // screen tint opacity at full intensity
    stormFadeRate: 2.5,       // visual fade speed (1/s)
    stormWarnLevel: 0.12,     // visual level during the storm warning
    shipMax: 6,               // ship launch effect pool size
    shipSmokeMax: 120,        // smoke puff pool size
    shipScale: 1,             // ship model scale
    shipLaunchSeconds: 6,     // default lift-off length when the event has none
    shipRiseHeight: 320,      // height reached by the end of the lift-off
    shipFlameLength: 15,      // exhaust flame length
    shipFlameWidth: 2.4,      // exhaust flame width
    shipSmokeRate: 28,        // smoke puffs per second per ship
    shipSmokeLife: [2.6, 4.6],  // smoke puff lifetime range (s)
    shipSmokeRadius: [1.6, 7],  // smoke puff radius range
    shipSmokeColor: 0x8d8780, // smoke colour
    shipFlameColor: 0xff8a2a, // flame colour
    shipFlameCoreColor: 0xfff1b0, // flame core colour
    warnShowSeconds: 5,       // s a warning banner stays
    cineMoveFraction: 0.7,    // share of a cutscene step spent moving the camera
    cineMoveMin: 0.6,         // s, min camera move time
    cineMoveMax: 4,           // s, max camera move time
    cineReturnSeconds: 1.2,   // s, camera return to the player view after a cutscene
    cineDefaultStepSeconds: 4, // s, default step length of the UI when the event has none
    cineBarsMs: 700,          // ms, letterbox bars animation
  },
};
// --- [K5] end ---

// --- [K10] Mars mechanics (src/game/scenario/k10/*, docs/notes/k10-w1.md, k10-w2.md). Seconds unless noted. ---
export const SCENARIO_K10 = {
  grow: {
    interval: 60,    // s between camp stages when the mission gives none (from the close of the previous stage)
    retry: 1,        // s between attempts while a due area is occupied
    forceAfter: 20,  // s an occupied area waits; then it closes and the units inside are ordered out
    height: 4,       // height of the low camp block drawn over a closed area (visual only)
    pushCells: 2,    // map cells beyond the area edge as the move-out target of a unit still inside
    minInterval: 1,  // s, lower limit of interval / firstDelay
  },
  clanJoins: {
    to: 'defender',  // receiver when the mission gives none: 'A' | 'B' | 'defender' | side id
    structures: true, // buildings of the clan join too
    ally: true,      // clan side ↔ @players allied after the join
  },
  vortex: {
    coresRef: 'm:v',   // default marker(s) of the vortex bodies (every instance = one vortex)
    maxCores: 8,       // max vortex bodies of one mission
    form: 4,           // s, forming phase after on (no effect, warning)
    radius: 35,        // world units, vortex radius
    speed: 6,          // world units / s
    rest: 4,           // s standing at every target
    roam: 140,         // world units, wander square half-size around the core marker
    damage: 30,        // energy damage per pulse inside
    pulse: 1,          // s between damage pulses
    sightMul: 0.35,    // sight × inside (Auras hook)
    speedMul: 0.5,     // ground speed × inside (Movement hook)
    minSpeedMul: 0.05, // lower bound of speedMul in the data
    minPulse: 0.1,     // s, lower bound of pulse
    fx: { // view only (src/ui/campaign/k10/VortexFx.js)
      particles: 140, height: 46, funnelBase: 0.22, spin: 2.2, rise: 0.12, size: [0.9, 2.6], color: 0xc98a55, opacity: 0.55,
      ringColor: 0xe0a060, ringOpacity: 0.32, ringInner: 0.93, ringSegments: 64, lift: 0.4, fadeRate: 2, sizeTopFade: 0.5,
      jitter: [0.8, 1.2], // per-puff speed factor range (spin and rise)
      spinFalloff: 1.5,   // spin × (spinFalloff − height share): puffs whirl faster near the ground
    },
  },
  count: {
    seconds: 120,       // s, fuse without `seconds`
    defuseSeconds: 6,   // s standing at a charge to defuse it
    defuseRange: 20,    // world units from the charge edge
    checkEveryTicks: 6, // defuse presence check period (ticks)
    group: 'charges',   // default group name (counters `<group>.defused` …)
    fx: { // view only (src/ui/campaign/k10/{ChargeFx,K10Hud}.js)
      maxCharges: 16, ringColor: 0xff3b30, defuseColor: 0x3ee08a, ringOpacity: 0.55, ringInner: 0.9, ringSegments: 48,
      pulseSeconds: 1.2, pulseScale: 0.06, lift: 0.5, labelLiftPx: -28, doneShowSeconds: 4, urgentSeconds: 20,
      warnShowSeconds: 5, labelMovePx: 0.5,
      hudTopU: 180,       // top of .k10-hud in HUD units: below .k5-mech (86 u) with a chip row + its warning banner
      barWidthPx: 46,     // defuse progress bar of a charge label (px)
      barHeightPx: 4,
    },
  },
};
// --- [K10] end ---

// --- [K11-mapObjects] map object models on `B` cells (src/render/mapObjects/*, data/mapObjects.json, docs/notes/k11-map-objects.md).
// Visual only: nav, LOS, heights and the state hash never read anything from here. Units = world units unless noted. ---
export const MAP_OBJECTS = {
  enabled: true,
  table: 'data/mapObjects.json',       // role / kind + culture → GLB + root (fetched once per page)
  modelDir: 'map_objects/',            // under MODELS_BASE (tools/sync-map-objects.ps1 copies blender/map_objects/final there)
  textureDir: 'map_objects/textures/', // <culture>_detail.png / <culture>_emit.png
  footprintUnits: 28,                  // world units per footprint unit of the glTF extras (1 blueprint character)
  fallbackCulture: 'neutral',          // culture of a map / structure without one, and step 2 of the model fallback chain
  // Maps without "culture" (and without zones.structures: builtKinds fallback) take the culture of their planet
  cultureByPlanet: { earth: 'earth', moon: 'earth', mars: 'mars', venus: 'venus', mercury: 'mercury', asteroid: 'mercury', station: 'mercury', interior: 'neutral' },
  sink: 0.4,                           // models stand this deep under the lowest terrain point of their footprint (no gap on slopes)
  chunksPerSide: 2,                    // instanced meshes per (geometry, material) split into chunksPerSide² map squares (culling vs mesh count)
  kitChunksPerSide: 1,                 // the same for kit modules (houses, walls, fences: many variants, most meshes): 1 = one per map
  scale: { min: 0.6, max: 2.4 },       // uniform scale bounds of fit 'scale' (dominants whose footprint differs from the rect)
  wallTileUnits: 28,                   // autotiling grid of walls / fences (one kit wall tile)
  roofChance: 0.45,                    // share of flat-roofed houses that get one roof prop (seeded per house)
  roofInset: 0.3,                      // roof prop offset range from the house centre (share of the half size)
  // Atlas shader (blender/map_objects/notes/TEX-pilot.md, TEX-1a.md): emission of lit windows, colour gain of the detail
  // (the atlas averages 0.75: 1 = models get ~25 % darker than their base colour, 1 / 0.75 = same brightness)
  // regionSplit / regionOffset: V coding of the facade half when the material extras leave it out (glTF detailAtlas)
  atlas: { emitStrength: 1.5, detailGain: 1, anisotropy: 4, regionSplit: 50, regionOffset: 100 },
  abandoned: { glowDim: 0.08 },        // abandoned state: windows off, glow colour × glowDim, no emission
  shieldOpacity: 0.35,                 // opacity of shield domes (glTF extras shield_node, e.g. Map_ShieldGenerator)
  gateFallbackSeconds: 1,              // procedural gate motion when a GLB has no `open` clip yet (until ANIM-6)
  gateSlide: 14,                       // units a sliding gate leaf moves (slide_up / slide_down / slide_x)
  stateCheckSeconds: 0.25,             // wall-override poll period when GameMap has no overrideVersion counter
  hideUnderEntity: false,              // true = a model under a live scenario entity block (setWallOverride visual) is hidden
  // [UPR2c] procedural turning of a node `anim_rotate_*` (extras "rotate_z", e.g. the observatory dome) while its GLB has no idle clip yet
  // (ANIM-6); a sweep between centre ± amplitude, off when buildingAnimations = off (BUILDING_LOD.animations)
  rotate: { centerDeg: 15, amplitudeDeg: 60, periodSeconds: 32 },
  underlayLift: 0.3,                   // [UPR2c] a flat plate under an object (landing pad) is raised this much over its highest ground point (stays visible)
  // [MD1] table entry open: 'units' (elevator doors): open while a mobile unit stands within reachUnits of the rect, closed
  // holdSeconds after the last one left; polled every stateCheckSeconds (also the mission key mapObjects.open)
  open: { reachUnits: 14, holdSeconds: 2.5 },
  // [MD1] countdown light of an armed charge (node glow_countdown*): blink period slowSeconds → fastSeconds over the last rampSeconds,
  // duty = lit share of a period; steady light when buildingAnimations = off
  blink: { slowSeconds: 1.6, fastSeconds: 0.4, rampSeconds: 60, duty: 0.5 },
};
// --- [K11-mapObjects] end ---

// --- [C1-attackFlash] Red screen-edge flash when an enemy hurts the local player's units / finished buildings ---
// (src/ui/AttackFlash.js; presentation only, triggered by GameSounds.onAttacked – same detection as "under attack")
export const ATTACK_FLASH = {
  enabled: true,
  durationSec: 0.7,            // one flash fades out over this long
  minGapSec: 3,                // real seconds between two flashes (a long battle does not strobe)
  color: '255, 32, 24',        // r, g, b of the frame
  strength: 0.65,              // peak opacity of the frame (0..1)
  widthVmin: 7,                // blurred frame width as % of the shorter screen side
  zIndex: 10,                  // above the HUD (#hud-root 3, tooltips 6, message 7), below menus (20) / match menu (30)
};
// --- [C1-attackFlash] end ---

// --- [A10-tour] AI-vs-AI tournament console tool (src/debug/Tournament.js, docs/notes/a10-tour.md) ---
// Debug only: never read by the simulation. One match per page load (startGame does not tear a match down), the plan
// survives the reload in localStorage, results in IndexedDB.
export const TOUR = {
  dbName: 'steelMenTour',      // IndexedDB database of the results
  store: 'results',            // object store (key = job key incl. label)
  planKey: 'steelMen.tour.plan', // localStorage: the running tournament (jobs, next job, attempts)
  defaultSeconds: 1800,        // game time limit of one match (s)
  defaultSeed: 42,             // seeds: [defaultSeed] when none are given
  defaultLabel: 'run',         // results are tagged (e.g. 'before' / 'after'); markdown() groups by label
  sampleSeconds: 1,            // game seconds between two samples (types built, tier, eliminations)
  chunkMs: 40,                 // wall ms of ticking before the page gets a task (model loads, the odd render)
  timeCheckTicks: 16,          // ticks between two wall-clock checks inside a chunk
  renderEveryMs: 1e9,          // render at most one frame per this many wall ms during a match (0 = render normally; 1e9 = never, night mode)
  restMs: 40,                  // wall ms of setTimeout rest after every chunk (≈ 50 % of one core; 0 = MessageChannel yield, full speed)
  stallMs: 60000,              // wall ms without a tick (model load hangs) → the match ends as 'stalled'
  maxAttempts: 2,              // a job whose page crashed / reloaded mid-match this often is saved as 'crashed' and skipped
  menuWaitMs: 200,             // after a reload: poll period until the main menu stands
  menuTimeoutMs: 60000,        // … and give up after this long
  reloadDelayMs: 300,          // wall ms between saving a result and the reload (console output stays readable)
  progressEverySeconds: 300,   // game seconds between two progress lines in the console (the tab title updates every chunk)
  score: {                     // timeout winner: military strength + value of finished buildings + gathered ore
    military: 1,               // × Σ strengthOf (√(HP × DPS)) of living units
    structures: 0.5,           // × Σ cost of finished buildings (ore + energy × energyWeight)
    ore: 0.25,                 // × ore gathered in the match
    energyWeight: 1,           // energy cost counted as this much ore
  },
  // AI log lines (ai.note) whose normalised text contains one of these are listed as problems (counts per team)
  problemPatterns: ['no room', 'no spot', 'refused', 'waits', 'cannot', 'dropped', 'stuck', 'held', 'unreachable'],
  topNotes: 5,                 // problem / overall log lines per team kept in a result
  topTypes: 8,                 // types per kind listed in the markdown "built" section
  numberMark: '#',             // digits in a log line are replaced by this (lines with other numbers count together)
};
// --- [A10-tour] end ---

// --- [A10-tech] AI research / tech buildings / production (src/ai/managers/Tech.js, Research.js, Production.js,
// docs/notes/a10-tech.md). Balance numbers live in data/ai/armies.json (vehicles / terrain / surplus / score) and
// data/ai/research.json (tech.a10); these are the switches and timings of the mechanisms.
export const AI_TECH = {
  // The next research tier's building (DataRelay) is wanted without the minProducers / minHarvesters / defend gates of
  // difficulty.tech.advancedFacility once research had nothing to queue for this long (s) – the plan ran dry at its tier
  tierStall: { enabled: true, seconds: 30, inCampaign: false },
  surplusOffShare: 0.6,        // surplus mode (armies.json surplus) ends when ore drops below surplus.ore × this
  terrainClasses: ['legs', 'wheels', 'tracks', 'hover'], // chassis classes Perception.terrainFactors() averages
  // [SW1] Escape from a strike circle / radiation zone: the units are grouped by the side of the circle they stand on and
  // each group gets one escape point (distances and margins: difficulty.tech.evacuate / radiation)
  escape: {
    sectors: 8,                // sides of a circle = most move commands per circle
    stepDeg: 22.5,             // the straight way out is turned by multiples of this until a point is passable
    steps: 4,                  // … at most this many steps to each side
    maxPaths: 3,               // paths planned per group; the shortest one wins
    goodDetour: 1.3,           // a path at most this × the straight distance is taken at once
    rallyTries: 4,             // a rally point is pushed out of overlapping circles at most this often
  },
};
// --- [A10-tech] end ---

// --- [A10-base] AI base building, placement and economy (src/ai/managers/Construction.js, Economy.js,
// docs/notes/a10-base.md). Balance per difficulty lives in data/ai/buildOrders.json → economy.<build order name>
// (difficulty.json `expansion` / `surplus` override it); these are the mechanisms' switches and limits.
export const AI_BASE = {
  // Passage between AI base buildings = Pathfinding.passageWidth(radius, reserve): reserve = this many anchor-lattice
  // steps (PATHFINDING.cellSize / anchorSubdiv) instead of a whole nav cell – HoverTruck 17.6 → 13.4 u
  // (docs/notes/pathfinding-v2.md: S5 streets of 13.4 u pass without a detour)
  passageAnchorSteps: 2,
  // The padded box (building + passage) is tested against static obstacles and the map edge only; units and deposits
  // are tested against the building's own box (as the placeStructure command does) – a crew or the army gathering at
  // the rally point no longer blocks every spot within the passage width around it
  // After a failed search around the HQ: rings (dense) around other own buildings, nearest the HQ first
  fallback: { minRadius: 16, maxRadius: 96, maxCentres: 12 },
  // A build order step with no room even after the widest search is not dropped any more: it stays wanted (priority
  // below) until owned, retried after the usual noSpot pauses (an assembly bay skipped once meant no robots ever)
  deferredPriority: 'high',
  // User 2026-11-24: AI deep extractors at most this far from the HQ, inside the protected base
  // (difficulty.deepExtractor.maxDistance overrides)
  deepExtractorMaxDistance: 300,
  // Population: a supply building is wanted while the headroom is below max(difficulty.supplyHeadroom, this × the
  // biggest supply of a combat vehicle of the race) – a supply-5 tank never fitted a headroom of 8 next to crews
  supplyVehicleFactor: 2,
  // [A10-base r2] campaign AI (ai.campaign) keeps its pre-A10 behaviour unless switched on here: placementInCampaign =
  // passage 13.4 u, the split padded test (#fits), the fallback search and the deep extractor range; deferredInCampaign
  // = deferred build order steps (else skipped for good as before); supplyInCampaign = the vehicle-based supply headroom
  placementInCampaign: false,
  deferredInCampaign: false,
  supplyInCampaign: false,
  // Expansion defaults (buildOrders.json economy.<name>.expansion overrides): deposits farther than safeRadius from
  // the HQ are mined only while no known armed enemy (unit or building) is within threatRadius of them, never farther
  // than maxDistance; a deposit where an own truck was destroyed is avoided for lossAvoidSeconds; extraHarvesters =
  // trucks wanted above difficulty.harvesters once the opening is done (only while free safe deposit slots exist)
  expansion: { safeRadius: 300, threatRadius: 140, maxDistance: Infinity, lossAvoidSeconds: 180, extraHarvesters: 0, inCampaign: false },
  // Surplus defaults (buildOrders.json economy.<name>.surplus): with more ore than `ore` after the opening, one more
  // building of the first `builds` entry below its max (none of it under construction) is wished at `priority`
  surplus: { ore: Infinity, priority: 'normal', towerDistance: 60, inCampaign: false },
};
// --- [A10-base] end ---

// --- [glb-deploy] approved unit / building GLBs instead of the procedural models (src/units/glb/*, docs/notes/glb-deploy.md).
// Visual only: model, mixer and scale never feed the simulation. `window.steelMen.glb = false` before a match = procedural.
export const GLB_MODELS = {
  enabled: true,
  unitsDir: 'blender/units/final/',          // project-root relative; the GLBs are loaded from here (never copied)
  buildingsDir: 'blender/buildings/final/',
  manifest: 'data/glbModels.json',           // generated by blender/tools/glb-manifest.ps1 (file, footprint per id × race)
  // 'native' = every GLB 1:1 in its own size (user 2026-11-29: units and buildings stay as modelled); 'footprint' = matched
  // to the procedural model's footprint (measureGlbScales still reports that match as a debug tool)
  scaleMode: 'native',
  scales: 'data/glbScale.json',              // frozen scales (buildings: grid footprint fit)  { units|structures|crew: { id: { race: s } } } – win over the measurement
  scaleWarn: [0.8, 1.25],                    // footprint mode: measured scale outside → console.debug line (question for the modellers)
  // LOD by camera distance (world units): LOD0 below near, LOD1 below far, LOD2 beyond; re-checked every lodInterval ticks
  lod: { near: 140, far: 320, interval: 6 },
  buildingLod: { near: 260, far: 560 },
  fade: 0.25,                                // s cross-fade between looping clips
  socketAlias: {                             // procedural socket names → GLB sockets (first found wins)
    work: ['beam_origin', 'drill_tip', 'cargo'],
    muzzle: ['muzzle', 'muzzle_2', 'launch_1', 'launch_2_1', 'bomb_1'],
  },
  pitchLimits: [-0.15, 0.6],                 // rad barrel elevation (setBarrelPitch clamps)
  artilleryPitchLimits: [0, 0.95],           // units with a 'deploy' clip (artillery)
  trackUvSign: -1,                           // direction of the track UV scroll (v) for forward motion
  wheelRadiusMin: 0.2,                       // wheel radius floor when measured from the wheel mesh
  alwaysWork: ['extractorOreDeep'],         // structure ids whose GLB plays its work loop whenever finished and powered (B6 handoff)
  // glow nodes that ARE the body (Mercury energy wall / gate field): own mesh, kept in the placement hologram (other glow is hidden there)
  structuralGlow: ['glow_barrier', 'glow_gate', 'glow_lens'],
  cloakOpacity: 0.25,                        // opacity of a fully cloaked GLB unit (own team sees it, FogOfWar hides it for others)
  highlightEmissive: 0.35,                   // emissive intensity of the hover highlight (HIGHLIGHT.color)
  unpoweredGlow: 0.08,                       // glow material intensity scale of an unpowered building
  wreckHold: 4,                              // s a destroyed vehicle / building keeps its last destroy frame (wreck / ruin)
  wreckSink: 1.5,                            // s it then sinks into the ground before it is released
  wreckSinkDepth: 6,                         // units it sinks
  moveEpsilon: 0.2,                          // units/s – below this a unit / crew figure counts as standing (base loop idle / hover)
  defaultDetailTile: 16,                     // world units per detail tile when the paint material has no detailTile extra (track UV)
  scrubEpsilon: 1e-4,                        // held clips (construct, charge) stop this share before their end (no wrap to frame 0)
  lodHysteresis: 0.95,                       // back to a nearer LOD only below near / far × this (no flicker at the threshold)
  sequenceSlots: 8,                          // queued one-shot clips per unit (fixed ring buffer: bomb bay, reload, drill)
};
// --- [glb-deploy] end ---
// --- [VZ1-W2] new vehicle / aircraft GLBs <Type><Role><Planet>.glb (docs/notes/vz1-w2-models.md). Visual only ---
export const VEHICLE_GLB = {
  // Debug switch for the performance comparison: ?vehModels=full loads the manifest's `full` file (<Name>_full.glb, the
  // uncut model) instead of `file` (cut). Never the default.
  fullParam: 'vehModels',
  fullValue: 'full',
  // Sockets whose shot is already in the fire clip of the socket before them (TankHeavyEarth: one 'fire' clip = muzzle,
  // then muzzle_b 0.3 s later; [MD1] JetFighterEarth: fire_air = both wing guns, muzzle_2 + muzzle_3): no clip of their own
  pairedSockets: ['muzzle_b', 'muzzle_3'],
  // One-shot clips of salvage cargo events (Vehicle #load / #unload): every listed clip the model has plays (together)
  cargoClips: { pickup: ['pickup'], unload: ['drop', 'unload'] },
  // Charge clip (TankLaserHeavyMercury) plays after a shot of a model without a 'reload' clip (recharging look)
  rechargeClip: 'charge',
  // [VZ1-W3] The turret yaw limit (TankStealthVenus) moved to the data: stats.json vehicles.<id>.turret.yawLimit, read by
  // the simulation (CombatVehicle) and the drawn turret (GlbUnitModel opts.yawLimit) alike.
  // [MD1] (docs/notes/md1-vz2-game.md)
  // Moving track cleats (TrackCleats.js, graphics option trackCleats): vehicles a new InstancedMesh has room for (it grows);
  // a node that moved more than maxStep world units between two drawn frames jumped and did not drive (track stays)
  cleats: { initialVehicles: 8, maxStep: 8 },
  // Sensor mast (TruckTargetingMercury): s of the cross-fade deploy ↔ scan; startTime = s into the scan clip at which its
  // spinner stands where the deploy clip leaves it (34.4° of 360° per 2 s)
  scan: { fade: 0.4, startTime: 0.19 },
  // Nodes of a clip that get a clip of their own: one fire clip flashes both defence guns of the bomber
  splitClips: { JetBomberHeavyMars: [{ clip: 'fire_air', to: 'fire_tail', nodes: ['tail_gun', 'glow_flash_tail'] }] },
  // Elevation (°) the barrel is modelled at (GlbUnitModel.aimBarrel subtracts it)
  barrelRestPitch: { JetBomberHeavyMars: 19.5 },
};
// --- [VZ1-W2] end ---
// --- [C7-shot] direct fire stopped by walls (src/game/ShotLine.js, Combat.clearShot / releaseAttack) ---
// Every weapon class but 'artillery' (indirect fire) needs a free 2D line when neither side is in the air: tall map
// obstacles (>= LOS.minHeight, their height ignored) and player walls / gates / posts stop it.
export const C7_SHOT = {
  wallsBlock: true,       // player-built walls (segments, gates, posts) stop direct shots
  gridCell: 32,           // units – cell of the spatial grids of map blockers / walls
  wallTargetSlack: 2,     // units – target = wall piece: wall boxes entered this close to its aim point do not block
};
// --- [C7-shot] end ---
// --- [C7-corner] units pushed off their path cannot cut through wall corners (Movement.groundPath, Pathfinding.segmentHits) ---
export const C7_CORNER = {
  legCheck: true,         // re-check the straight line to the next path point; blocked → re-plan from where the unit is
  checkTicks: 2,          // ticks between the checks of one unit (shifted per eid; every tick while it waits)
  replanTicks: 6,         // ticks – at most one such re-plan per order in this time (the unit holds in between)
};
// --- [C7-corner] end ---
// --- [C7-gate] a destroyed scenario gate keeps its lintel (k3b/nav.js applyEntityNav → GameMap.blockArea clearHeight) ---
export const C7_GATE = {
  lintelEntities: ['gate'], // entities.json ids whose ruin has a lintel (an entity's own `clearHeight` wins)
  clearHeight: 7,           // units – passage height; mechs taller than this cannot pass (mechs ≈ 7.8–8.7), crews / vehicles can
};
// --- [C7-gate] end ---
// --- [C8-terrain] smooth terrain heights + hand-placed height zones of a map (docs/notes/c8-teren.md) ---
// Heights = hills (MAP.terrain / MAPS.ascii.terrain) → height zones of the map file ("heightZones") → rift dip → slope
// limit → blur. Zone falloffs and the limit keep the slope under maxSlopeDeg; buildTerrainGeometry stores the measured
// maximum in heightField.maxSlopeDeg (console check). Changes heightAt = simulation (SIM_VERSION).
export const C8_TERRAIN = {
  maxSlopeDeg: 25,           // degrees – zone falloffs are widened until their smoothstep edge stays under this slope (docs / tools)
  maxSlopeTan: 0.4663,       // tan(maxSlopeDeg) as a constant: the simulation never calls Math.tan (lockstep between engines) – keep in step
  limitSlope: true,          // raise-only limit: a vertex is never more than tan(maxSlopeDeg) × grid step below a neighbour (rift edges)
  smoothPasses: 2,           // box-blur passes over the height field after generation (0 = off); 2 ≈ triangle kernel
  smoothRadius: 1,           // vertices (5-unit grid, MAP.segmentsPerUnit) on each side of one blur pass
  riftInHeights: true,       // the rift dip is part of the generated heights (smoothed edges) instead of a per-vertex step
  flattenBlend: 10,          // units – band outside TERRAIN_FLATTEN.margin where the levelled ground under a building blends (smoothstep) back to the terrain
  // zone defaults (map file "heightZones" entries may override); units unless stated
  zone: {
    falloff: 3,              // cells of the map grid: smooth edge outside the shape (widened to respect maxSlopeDeg)
    ringWidth: 2,            // cells: width of a 'ring' (val) when the entry has none
  },
  // kind (blueprint word / JSON "kind") → how the zone combines with the ground below it
  //   set = blends the ground to the absolute height (flat top, buildable)   add = adds the height on top of the hills
  kinds: { plateau: 'set', ramp: 'set', basin: 'set', crater: 'add', mound: 'add', val: 'add' },
};
// --- [C8-terrain] end ---
// --- [SOL1] solar system interlude after Continue on a campaign mission loading screen (src/ui/campaign/SolarInterlude.js,
// docs/notes/sol1-solar-interlude.md). Pure UI (own WebGLRenderer), never touches the simulation. Distances are scene
// units, angles radians (planet angle 0 = +X, π/2 = +Z), colours hex strings. The scale is deliberately not astronomical.
export const SOLAR_INTERLUDE = {
  dataUrl: 'data/campaign/solar.json',
  seenStorageKey: 'steelMen.solarSeen', // localStorage: JSON array of "<campaignId>:<missionId>" already shown
  urlParam: 'solar',                    // ?solar=1 = play always, ?solar=0 = never
  timing: {
    fadeInMs: 300,       // black fade-in of the overlay over the loading screen
    revealMs: 700,       // black → scene once everything is built
    establishS: 2.2,     // slow drift over the whole system
    flyS: 3.8,           // glide to the mission's planet
    holdS: 2.0,          // rest on the planet (label + caption)
    fadeOutMs: 600,      // end: fade to black
    outroMs: 350,        // black overlay → game
    captionAtS: 0.9,     // bottom caption fades in
    labelLeadS: 0.9,     // planet label appears this long before the fly ends
  },
  // [SOL1-N] narrator line of a mission (solar.json narrationKey): subtitle + voice, English voice only (Kokoro), rendered for
  // both announcer voices (settings audio.voice female|male; off = subtitle only). Must fit the scene in every language.
  narration: {
    file: 'dub/solar/{campaign}/{mission}_{voice}.mp3', // under AUDIO.basePath
    atS: 1.0,          // scene time the voice + subtitle start
    textHoldS: 0.5,    // subtitle stays this long after the voice ended
    silentTextS: 5.5,  // minimum subtitle length without a voice (voice off / audio locked / file missing) …
    silentCharsPerS: 14, // … longer texts stay text length / this (capped at the scene end)
    duckGain: 0.35,    // effects bus × this while the voice plays
    event: { category: 'alerts', gain: 1.48, priority: 10, maxPerEvent: 1, minIntervalMs: 0, pitchVar: 0, gainVar: 0, radio: false }, // gain = narrator gain of voices.json
  },
  // [GFX1] maxPixelRatio = extra cap on top of the graphics setting (Graphics.renderPixelRatio: resolution cap in Mpx, scale)
  render: { maxPixelRatio: 1.5, dtMaxS: 0.05, fov: 38, near: 0.1, far: 4000, exposure: 1.05 },
  // [GFX1] effect density (Graphics.effectCount) of the scene built at start: minimums keep the look recognisable at "minimal"
  gfx: {
    minStars: 400, minRocks: 200, minDust: 300, minArks: 4,
    sunDetailMinScale: 0.5,  // fine Sun granulation only when effectScale() ≥ this …
    sunDetailLowMul: 0.35,   // … otherwise uDetail is multiplied by this (stays under the shader's 0.4 branch threshold)
  },
  camera: {
    startDist: 235, startElev: 0.66, startAzOffset: 0.85,  // establishing shot around the Sun (azimuth relative to the focus)
    midDist: 140, midElev: 0.5, midAzOffset: 0.45,         // control point of the fly path
    focusSide: 0.68,       // end offset direction: tangent share (rest = outward from the Sun) – larger = more of the day side
    focusUp: 0.3,          // … and up share
    approachLen: 4.5,      // last bezier handle = end offset × this (straight final approach)
    holdDrift: 0.05,       // slow orbit around the focus during the hold (rad/s)
    targetFrom: 0.28,      // view blends Sun → framed focus over this …
    targetTo: 0.9,         // … part of the fly
    // [SOL1-2] end framing in NDC (−1..1), any aspect: the planet sits on the side away from the Sun; planet + reticle +
    // label must stay inside the safe zone, otherwise the planet moves towards the centre and then the camera backs off
    framePlanetX: 0.33,    // wanted |x| of the planet centre
    frameMaxX: 0.6,        // never further out than this
    framePlanetY: 0.06,    // wanted y of the planet centre
    frameMaxY: 0.55,
    safeX: 0.94,           // planet ring + label inside ±safeX …
    safeTop: 0.88,         // … and between safeBottom and safeTop (bottom keeps the caption free)
    safeBottom: -0.58,
    // [SOL1-3] planet size = its radius in NDC of the screen height (same for every aspect); the camera distance is
    // derived from it. Label goes to the side facing the screen centre, flips if it does not fit; only then the size
    // shrinks by sizeStep down to frameSizeMin, below that ×0.9 down to frameSizeFloor (last resort)
    frameSize: 0.2,
    frameSizeMin: 0.16,
    frameSizeFloor: 0.08,
    sizeStep: 0.01,
  },
  reticle: { ringScale: 1.3, ringPadPx: 10, labelGapPx: 14, labelFallbackPx: 260 }, // ring radius = planet px × scale + pad; label right of it
  sun: {
    radius: 6,           // radius at sun = 0
    growth: 2.1,         // radius × (1 + sun × growth); caption shows +round(sun × growth × 100) %
    coronaHalf: 3.3,     // corona billboard half-size in Sun radii
    brightness: 1.55,    // surface colour multiplier (HDR before tone mapping)
    coronaIntensity: 1.25,
    flareFrom: 0.22,     // flares / prominences start at this sun value …
    flareFull: 0.75,     // … and are at full strength here
    spotsFrom: 0.15, spotsFull: 0.9,
    spin: 0.025,         // surface rotation (rad/s)
    detailFromPx: 140,   // [SOL1-2] fine granulation fades in from this Sun radius on screen (px) …
    detailFullPx: 700,   // … to full here
    limbMin: 0.3,        // brightness at the very limb (limb darkening)
    lightIntensity: 3.4, // point light at the Sun (decay 0; three r160: radiance ≈ intensity × albedo / π)
    ambient: 0.35, ambientColor: '#4a5878',
    // colour keys by sun value (interpolated): a = bright granules, b = base, c = spots / dark lanes, corona, flare
    stops: [
      { at: 0.0, a: '#fff6dc', b: '#ffc451', c: '#b8500e', corona: '#ffd68a', flare: '#ffb050' },
      { at: 0.45, a: '#ffd48c', b: '#ff8c2c', c: '#8c2a08', corona: '#ffa24a', flare: '#ff7a2a' },
      { at: 1.0, a: '#ffa070', b: '#e8381a', c: '#560a04', corona: '#ff5530', flare: '#ff4a1e' },
    ],
  },
  // planets: orbit, radius, angle, axial spin, tilt, surface generator, atmosphere colour per state, texture sizes
  planets: {
    mercury: { orbit: 22, radius: 1.0, angle: 0.35, spin: 0.08, tilt: 0.02, surface: 'rocky', atmo: { normal: null, hot: null, scorched: '#ff5a1a' } }, // [SOL1-2] hot = heat glow only
    venus: { orbit: 32, radius: 1.7, angle: 2.5, spin: 0.03, tilt: 0.05, surface: 'clouds', atmo: { normal: '#ffe0a0', hot: '#ffb060', scorched: '#ff5a24' } },
    earth: { orbit: 43, radius: 1.8, angle: 1.08, spin: 0.12, tilt: 0.41, surface: 'earth', atmo: { normal: '#6aa8ff', hot: '#ffb070', scorched: '#ff6030' } },
    mars: { orbit: 56, radius: 1.3, angle: 1.85, spin: 0.11, tilt: 0.44, surface: 'mars', atmo: { normal: '#ffae80', hot: '#ff9050', scorched: '#ff6030' } },
    jupiter: { orbit: 112, radius: 5.6, angle: 2.75, spin: 0.2, tilt: 0.05, surface: 'gas', atmo: { normal: '#ffe2b8', hot: '#ffe2b8', scorched: '#ffe2b8' } },
  },
  moon: { parent: 'earth', orbit: 3.9, radius: 0.42, angle: 0.9, spin: 0.05 },
  // [PRO1-4] outer planets beyond Jupiter: static scenery (no label / camera target), gas surface from its own band palette,
  // rings optional (inner / outer radius in planet radii, ring colour + alpha bands from textures.paintRings)
  outer: {
    orbitOpacity: 0.07,   // faint orbit lines
    saturn: { orbit: 150, radius: 4.8, angle: 4.4, spin: 0.18, tilt: 0.47, pal: ['#8a6a3c', '#d8bc84', '#f0e2b8', '#b88a4a'], rings: { inner: 1.35, outer: 2.35, color: '#d9c7a0' } },
    uranus: { orbit: 188, radius: 3.1, angle: 0.3, spin: 0.1, tilt: 1.7, pal: ['#6fa8b0', '#9fd4d8', '#c8eef0', '#84bcc4'], rings: { inner: 1.6, outer: 1.95, color: '#b8d4d8', alpha: 0.35 } },
    neptune: { orbit: 222, radius: 3.0, angle: 3.5, spin: 0.11, tilt: 0.5, pal: ['#1c3f8c', '#3a6ad0', '#6a96e8', '#2a4ca8'], rings: null },
    ringTexture: 256,
  },
  textures: { focus: 512, other: 256, nebula: 512 }, // equirect width (height = half); generated in a canvas, never downloaded
  atmosphere: { shell: 1.13, intensity: 1.35, hotIntensity: 1.9, nightGlowHot: 0.25, nightGlowScorched: 0.75 },
  lava: { hot: 0.5, scorched: 1.25, hotWidth: 0.008, scorchedWidth: 0.03 }, // emissive strength + crack width (noise iso-line half width) per state
  heat: { color: '#ff3a12', hot: 0.4, scorched: 0.7 },  // [SOL1-2] additive glow on the Sun-facing side of hot / scorched planets
  cityLights: 0.6,                       // emissive strength of city lights (inhabited planets)
  belt: {
    inner: 68, outer: 81, thickness: 2.6, count: 1500, dust: 2600, rockMin: 0.12, rockMax: 0.62, spin: 0.006,
    color: '#8a7f72', dustColor: '#b8a890', dustOpacity: 0.32, dustSize: 0.55, // dust point size in scene units (attenuated)
    anchorAngle: 0.62, anchorRadius: 74, heroRadius: 1.4,   // hero asteroid = belt focus + HELIOVRT node position
    baseLights: '#ffb766',                                 // warm glow of a base on the hero asteroid (belt focus)
  },
  beam: { radius: 0.21, color: '#7fe8ff', core: '#e8fdff', pulses: 7, speed: 0.55, intensity: 1.6, nodeColor: '#8ff0ff', faintFlicker: 0.35 },
  arks: { max: 26, trail: 5, trailStep: 0.012, size: 7, color: '#bfe6ff', speedMin: 0.05, speedMax: 0.09,
    // [PRO1-3] path = prograde transfer arc around the Sun: angle grows linearly in the orbit direction (source angle → Mars
    // angle, mod 2π; at least sweepMinDeg more is added as a full turn), radius eases from the source orbit to Mars' orbit
    sweepMinDeg: 30, lane: 1.2, lift: 0.8 }, // lane: ± radial spread of the arks, lift: ± height spread (both scene units)
  orbits: { segments: 256, color: '#9fb6d8', opacity: 0.16, focusOpacity: 0.42 },
  stars: { count: 3400, radius: 1600, bandShare: 0.45, bandWidth: 0.16, sizeMin: 1.0, sizeMax: 3.2, twinkle: 0.25 },
  nebula: { opacity: 0.9, colors: ['#05060c', '#1a1438', '#0f2a3a', '#3a1630'] },
  // surface palettes per generator and planet state (state missing → normal)
  palettes: {
    rocky: { normal: ['#3c3834', '#7a736a', '#a59d92'], hot: ['#3a2a22', '#7a5a46', '#a8826a'], scorched: ['#120c0a', '#2e221c', '#4a3a30'], lava: '#ff6a1c' },
    moon: { normal: ['#3a3a3c', '#7c7c80', '#b0b0b4'] },
    clouds: { normal: ['#b89a5c', '#e2c88e', '#f6e8c4'], hot: ['#9a5e2a', '#d08a44', '#f0be7a'], scorched: ['#2a120a', '#5a2410', '#8a4018'], lava: '#ff5a18' },
    earth: { normal: { deep: '#0c2a5a', shallow: '#1d5e9a', land: ['#3a6a2c', '#7a8a4a', '#a8915e'], ice: '#eef4ff', sea: 0.5 },
      hot: { deep: '#1a3a5a', shallow: '#3a7090', land: ['#7a6a3a', '#a8804a', '#c89a62'], ice: null, sea: 0.4 },
      scorched: { deep: '#1a0e0a', shallow: '#2a1a12', land: ['#3a2418', '#5a3a26', '#7a5236'], ice: null, sea: 0.25 }, lava: '#ff5a18', clouds: '#ffffff', hotClouds: '#f4dcb0' },
    mars: { normal: ['#5a2414', '#a8502a', '#d08050'], hot: ['#5a2010', '#b04a22', '#d87a44'], scorched: ['#1a0a06', '#3a1a10', '#5a2a18'], ice: '#f4eee8', lava: '#ff5a18' },
    gas: { normal: ['#7a5236', '#c89a6a', '#efdcc0', '#b0603a'] },
    lights: '#ffcc88',
  },
};
// --- [SOL1] end ---
// --- [PRO1] prologue cutscene "One Sun" (src/ui/campaign/SolarPrologue.js, data/campaign/prologue.json, docs/blocks/PRO1.md).
// Same engine as SOL1 (SolarScene, overlay classes of solar.css). Pure UI, never touches the simulation.
export const SOLAR_PROLOGUE = {
  dataUrl: 'data/campaign/prologue.json',
  seenStorageKey: 'steelMen.prologueSeen', // localStorage '1' once the automatic first play happened
  urlParam: 'prologue',                    // ?prologue=1 = auto-play on every campaign menu open, ?prologue=0 = never auto-play
  skipAfterMs: 2000,                       // Esc / skipDialog key / button work only after this long since the reveal
  skipFadeMs: 500,                         // fade to black after a skip
  timing: {
    fadeInMs: 350,       // black overlay fade-in over the menu
    revealMs: 900,       // black → first shot once everything is built
    fadeOutMs: 900,      // end: fade to black
    outroMs: 350,        // black overlay → menu
    safetyExtraS: 6,     // wall-clock end = duration × safetyFactor + this (hidden tab: no animation frames)
  },
  dtMaxS: 0.05,            // frame step cap (slow frames slow the scene instead of jumping)
  safetyFactor: 1.5,       // wall-clock end = duration × this + safetyExtraS (scene time lags at low FPS)
  camera: { ease: 0.7 }, // default easing of a shot: 0 = linear, 1 = smoothstep
  // prologue-only ark look / launch (SOL1 arks unchanged): bigger + brighter points, launched from the source one after another
  arks: { sizeMul: 2.5, alphaMul: 1.6, launchSpreadS: 6, speedMul: 1.4 }, // launchSpreadS: arks leave over this many seconds from the first ark shot
  // planned ark routes (shot "routes"): dashed prograde transfer arcs Mercury / Venus / Earth → Mars, drawn in, one marker per source
  routes: {
    dashes: 44, dashFrac: 0.55, subSegs: 5, // dashes per route, share of a dash that is drawn, line pieces per dash (arc is curved)
    color: '#9fe6ff', opacity: 0.8, y: 0.05,
    markerSize: 3.4, markerColor: '#ffd9a0', markerOpacity: 0.95, markerLift: 1.8, markerRampP: 0.08, // marker above the planet (× its radius)
  },
  // SolarScene prologue mode: fallbacks for fields missing in prologue.json and visual constants
  scene: {
    defaultPose: { target: 'sun', dist: 150, elev: 0.4, az: 0.8 }, // pose before the first shot defines one
    beamStartFrac: 0.9,    // beam start in Sun radii (inside the Sun, hidden by it)
    beamEndGap: 1.3,       // beam ends this many Mercury radii before the planet centre
    beamRadiusMul: 0.5,    // × S.beam.radius
    beamIntensityMul: 0.35, // × S.beam.intensity
    beamHaloMul: 0.8,      // halo layer intensity share
    beamHaloRadiusMul: 3.2, // halo layer radius × beam radius
    beamDefaultDurS: 1.5, beamDefaultFadeS: 0.35, beamMinFadeS: 0.01,
    shellScale: 1.003,     // end-state surface shell over the body
    heatScale: 1.004,      // heat glow shell
    onEps: 0.002,          // heat level / beam envelope below this = hidden
  },
  label: { fadeInMs: 700, offsetPx: 14 }, // planet tags of the opening shot
  title: { fadeInMs: 1800 },              // "STEEL MEN" at the end
  // narrator: one MP3 per sentence (rendered for both announcer voices; audio.voice off / file missing = subtitle only)
  narration: {
    file: 'dub/prologue/n{n}_{voice}.mp3', // under AUDIO.basePath
    textHoldS: 0.6,    // subtitle stays this long after the voice ended
    silentTextS: 5.5,  // minimum subtitle length without a voice …
    silentCharsPerS: 14, // … longer texts stay text length / this (capped at the end of their shot)
    duckGain: 0.35,    // effects bus × this while the voice plays
    event: { category: 'alerts', gain: 1.48, priority: 10, maxPerEvent: 1, minIntervalMs: 0, pitchVar: 0, gainVar: 0, radio: false }, // gain = narrator gain of voices.json
  },
};
// --- [PRO1] end ---

// --- [UPR1-rank-insignia] Rank insignia (military style signs) in the HUD and the promotion animation above a unit ---
// src/ui/RankInsignia.js (SVG markup per rank index), src/ui/RankPromotion.js (animation), styles in src/ui/hud.css (.ri*, .rpro*).
// Presentation only: reads the rank of units, never writes anything. Rank ids / count come from stats.json experience.ranks.
export const RANK_INSIGNIA = {
  viewBox: 24,                 // the sign is drawn in a square viewBox of this size
  // chevron band (V pointing up): a polygon halfWidth wide each side, `rise` high at the middle, `thickness` thick;
  // the lowest one ends at `bottom`, the next ones are `pitch` higher
  chevron: { halfWidth: 9, rise: 5.5, thickness: 3, pitch: 4.4, bottom: 22 },
  // star above the chevrons (cx / cy = centre, outer / inner radius, points)
  star: { cx: 12, cy: 5.2, outer: 5, inner: 2.1, points: 5 },
  // Sign per rank INDEX (= position in experience.ranks): how many chevrons, whether there is a star. Index 0 (no bonus) draws an
  // empty plate (dashed outline of one chevron, `plate`). An index beyond the list reuses the last design (graceful fallback).
  designs: [
    { chevrons: 1, star: false, plate: true },
    { chevrons: 1, star: false },
    { chevrons: 2, star: false },
    { chevrons: 3, star: false },
    { chevrons: 2, star: true },
  ],
  decimals: 2,                 // coordinates in the markup are rounded to this many decimals
  // --- promotion animation (RankPromotion.js) ---
  promotion: {
    pollIntervalSec: 0.25,     // real seconds between two rank polls (like GameSounds)
    maxSimultaneous: 10,       // pool size at full effect density (scaled by effectCount, at least minSimultaneous)
    minSimultaneous: 3,
    sizePx: 38,                // sign size on screen at full density (px, before the HUD scale)
    clearancePx: 16,           // px between the top of the unit's health bar position and the sign (extra above the bar)
    heightOffset: 8,           // world units above the unit's body top (health bar sits at HUD.overlays.heightOffset)
    // timeline as fractions of the duration: appear (scale up with overshoot) → hold → fade out
    appearEnd: 0.22,
    holdEnd: 0.68,
    startScale: 0.35,
    peakScale: 1.3,            // overshoot at the end of the appear phase, settles to 1 over the next phase
    // per effectDensity (config GRAPHICS.effectDensityScale keys): duration (s), rise (px over the whole time), glow ring on/off
    byDensity: {
      full:    { durationSec: 1.9, risePx: 34, glow: true },
      reduced: { durationSec: 1.3, risePx: 16, glow: false },
      minimal: { durationSec: 0.9, risePx: 0, glow: false },
    },
    fallbackDensity: 'full',
    zIndex: 2,                 // like #unit-overlays
  },
};
// --- [UPR1-rank-insignia] end ---

// --- [UPR2b] tutorial mission option (docs/notes/upr2b-tutorial-sim.md): start choice settings.campaign.tutorial,
// world.scenario.tutorial, profile default, campaign menu recommendation ---
export const TUTORIAL = {
  // "beginning" of the game: until this mission of this campaign is won, only that campaign is highlighted in the menu and
  // picking another one asks first (CampaignMenu)
  recommendedCampaign: 'mercury',
  recommendedMission: 'M01',
  otherCampaignOpacity: 0.55,  // campaign cards other than the recommended one while the recommendation holds
  idPattern: /^[a-z0-9_-]{1,32}$/i, // mission field `tutorial` = data/campaign/tutorials/<id>.json
  dataUrl: 'data/campaign/tutorials/', // + <id>.json (tools/validate-missions.mjs checks the file exists)
  cmdLogSize: 256,             // [UPR2e] ring of own executed commands the step conditions count (TutorialCoach, `command` atLeast / sinceStep)
};
// --- [UPR2b] tutorial end ---

// --- [TM1] tester mode (docs/blocks/TM1.md, docs/roadmap/tester-format.md, docs/notes/tm1-tester.md) ---
// Settings → Game → Tester mode: every match records itself (summary A, UI trace B, replay C) into IndexedDB in pieces and can
// be rated / downloaded at its end. Reads the simulation, never writes it. Real time (performance.now, Date) only in src/tester/.
export const TESTER = {
  defaultOn: false,            // SETTINGS_DEFAULTS.ui.testerMode
  format: 'steelmen-testlog',  // marker of a .smtest file (tester-format.md)
  formatVersion: 1,
  game: 'rts',                 // `game` field of the file
  sampleTicks: 300,            // summary snapshot every this many ticks (10 s at 30 Hz)
  cameraEveryMs: 500,          // camera trace: 2 samples per second (real time, UI layer)
  flushSeconds: 60,            // a new piece goes to the store every this many seconds (real time)
  maxGames: 30,                // stored games; older ones are deleted
  maxBytes: 20 * 1024 * 1024,  // stored bytes (compressed games); older ones are deleted
  maxErrors: 50,               // JS errors kept per game
  errorMaxChars: 300,          // message / source cut to this length
  maxRejected: 500,            // rejected commands kept per game (counters go on counting)
  sourceWindowMs: 600,         // a command within this time after a key / pointer event counts as made by that device
  bufferBlock: 64,             // growth step (entries) of the typed-array buffers
  perf: { binMs: 1, bins: 100, maxFrameMs: 1000 }, // frame-time histogram (1 ms bins, last bin = slower); frames above maxFrameMs (hidden tab) are skipped
  ratingMax: 5,                // stars at the end of a game
  noteMaxChars: 1000,
  feedbackSaveDelayMs: 600,    // a rating / note is written to the store this long after the last change
  idChars: 6,                  // id characters in the file name
  fileExtension: '.smtest',
  bundleExtension: '.smtests',
  bundleMagic: 'SMTB1\n',      // 6 ASCII bytes; then repeated: u32 LE length + the bytes of one .smtest
  fileMime: 'application/x-steelmen-testlog',
  revokeUrlMs: 10000,          // download URL released this long after the click
  dbName: 'steelMen.testlog',
  dbVersion: 1,
  storeGames: 'games',         // { id, meta, open, size } (meta = file header without layers)
  storeChunks: 'chunks',       // key [id, seq]: pieces of an open game
  storeFiles: 'files',         // { id, data } gzip .smtest of a closed game
  usedKey: 'steelMen.testlog.used', // localStorage: the store exists (Settings reads it only then)
  openKey: 'steelMen.testlog.open', // localStorage: a game is open (the next page start closes it as 'abandoned'; nothing opens the database otherwise)
  abandonedAfterSeconds: 180,  // an open game whose last piece is older than this is closed as 'abandoned' at the next page start (another tab may still play a younger one)
  settingsKeys: ['avatars', 'avatarImgs', 'aiNames'], // start settings left out of match.settings (replay.settings keeps the rest)
  statsCacheMs: 1000,          // Settings: stored-games count / size is read from the store at most this often
  css: { star: '#f2c14e', starOff: '#6b7280' },
};
SETTINGS_DEFAULTS.ui.testerMode = TESTER.defaultOn;  // Profile.js only keeps keys that exist in the defaults
// --- [TM1] end ---

// --- [AB1-W2] shield bubble visual (src/game/ShieldFx.js). Visual only, the simulation never reads it. ---
export const SHIELD_FX = {
  bubbleCapacity: 96,          // InstancedMesh slots for bubbles (personal + area shields shown at once)
  flashCapacity: 192,          // InstancedMesh slots for hit flashes
  sphereWidthSegments: 20,     // shared sphere geometry
  sphereHeightSegments: 14,
  bubbleMinEffectScale: 0.5,   // GRAPHICS.effectDensityScale at or above this draws the bubble; below (minimal) only the hit flash
  renderOrder: 11,             // after the units (VFX.renderOrder 10 is the weapon effects)
  personalRadiusFactor: 1.25,  // bubble radius = mech.radius × this
  personalHeightFactor: 0.65,  // bubble half-height = bodyHeight × this (an ellipsoid hugging the body)
  personalCenterFactor: 0.5,   // bubble centre height = bodyHeight × this
  minHalfHeightFactor: 0.8,    // half-height never below radius × this
  fallbackBodyHeight: 10,      // mech without a measured bodyHeight yet
  hitSeconds: 0.9,             // bubble stays visible this long after an absorbed hit (fades out)
  hitBaseIntensity: 0.85,      // bubble brightness at the moment of the hit (before the strength scaling)
  areaIntensityFactor: 0.45,   // a big area sphere is drawn dimmer than a personal bubble
  minStrength: 0.3,            // brightness at nearly empty capacity; full capacity = 1 (strength = min + (1 − min) × hp / max)
  breakSeconds: 0.6,           // collapse when the capacity hits 0: bubble expands and fades
  breakGrow: 0.3,              // bubble radius grows by this fraction during the collapse
  breakIntensity: 1.1,         // brightness at the start of the collapse
  flashSeconds: 0.35,          // hit flash lifetime
  flashRadiusFrom: 0.4,        // flash radius (world units) at the start / end
  flashRadiusTo: 2.4,
  flashIntensity: 1.4,
  areaFlashRadiusFactor: 1.6,  // the flash of an area shield is this many times bigger
  rimPower: 2.5,               // fresnel exponent: higher = thinner glow on the edge
  rimGain: 1.6,                // brightness of the edge
  bodyGain: 0.25,              // brightness of the face-on part of the bubble (the film)
  teamColorMix: 0.65,          // shield colour = team colour mixed this much towards white-ish tint (0 = pure team colour)
  tintColor: '#bfe8ff',        // the tint the team colour is mixed with
  panelBarColor: '#5fc8ff',      // RobotPanel: personal shield bar
  panelAreaBarColor: '#8fa8ff',  // RobotPanel: area shield bar
  pruneEveryFrames: 120,       // forget tracked mechs that no longer show a shield every N frames
  snapDistanceFactor: 1,       // jump longer than SIM.interpolationSnapDistance × this is not blended (teleport)
};
// --- [AB1-W2] end ---

// --- [FX1-W2] weapon effect clips: muzzle flashes + impacts from GLB clips (src/fx/ClipFxPool.js, docs/notes/fx1-w2.md) ---
// Pool of cloned GLB instances (one AnimationMixer each, time driven by hand). Limits per effectDensity (GRAPHICS.presets);
// a density with all limits 0 draws nothing from the pool (the game then keeps the simple effects – weaponFxTier()).
export const WEAPON_FX_CLIPS = {
  clipFps: 30,                 // frames of the GLB extras (fire_frames, hold_frames…) per second = the Blender scene rate
  handleGenerationMask: 0x3ffff, // generation counter wraps at this mask (18 bits)
  handleSlots: 4096,           // handle = slot + handleSlots × generation (a stale handle never touches a recycled instance)
  maxHoldSeconds: 6,           // a held effect (laser / flame / arc) ends by itself after this long without endHold
  restartDistance: 0.8,        // extras rapid_fire = 'restart': a flash of the same kind closer than this is restarted, not doubled
  rollSteps: 8,                // roll_step: the roll angle is k × step with k cycling 0…rollSteps-1 (per effect name)
  uprightNames: ['Muzzle_EmpWave'],   // omni-directional flashes: ignore the shot direction (Y up)
  // materials: emissive ones (fire, energy, plasma, laser) are drawn additively, the others (smoke, dust, scorch) alpha blended
  emissiveCap: 1.2,            // emissiveIntensity above this is clamped (there is no bloom; more only turns everything white)
  additiveToneMapped: false,
  // tint extras: materials starting with these get the weapon colour; names of effects that are tinted although their GLB
  // has no `tint` extra (e.g. blue ion bolts on Impact_Laser_S, see ANIM-P3 question 1) go to forceTintNames
  tintMaterialPrefixes: ['fx_energy', 'fx_laser_'],
  forceTintNames: [],
  hotMaterialSuffix: '_hot',   // a hot material (core of a flash) is tinted towards white by hotTintWhiten
  hotTintWhiten: 0.5,
  // airburst impacts (flak, AA missiles vs aircraft): nodes hidden, no scorch
  airburstHideNodes: [/^fx_ground/, /^fx_scorch/, /^fx_glow/, /^fx_burn/, /^fx_dust/, /^debris/],
  // scorch (extras scorch_seconds): these nodes stay after the clip ends, everything else is hidden; they fade over the last part
  scorchNodes: [/^fx_scorch/, /^fx_burn/],
  scorchFadeFraction: 0.35,    // share of scorch time over which the mark shrinks away
  scorchStep: 1 / 30,          // (s) the fade is recomputed at most this often (the scorch nodes are written, no allocation)
  // limits per effectDensity key: instances per effect name / over all, scorch marks kept, scorch time multiplier
  byDensity: {
    full: { muzzlePerName: 6, muzzleTotal: 28, impactPerName: 8, impactTotal: 40, scorchMax: 24, scorchTime: 1 },
    reduced: { muzzlePerName: 4, muzzleTotal: 14, impactPerName: 5, impactTotal: 20, scorchMax: 10, scorchTime: 0.6 },
    minimal: { muzzlePerName: 0, muzzleTotal: 0, impactPerName: 0, impactTotal: 0, scorchMax: 0, scorchTime: 0 },
  },
};
// --- [FX1-W2] end ---

// --- [NM2] mechanics of the NM1 parts and vehicles (docs/roadmap/new-parts-stats.md, docs/notes/nm2-sim.md). Balance lives
// in data/stats.json (weapon / ability fields); here only fallbacks of missing fields, technical steps and the console helper. ---
export const NM2 = {
  harpoon: {
    tickInterval: 0.5,               // s – the held target takes damagePerSecond in steps of this length (fewer hits / rng draws)
    minGap: 2,                       // units – pulling stops when the gap between the two bodies is this small
    defaultSlowFactor: 1,            // × speed of the held target when the ability has no slowFactor
    defaultPullRefMass: 300,         // pullSpeed × min(1, pullRefMass / target mass)
  },
  blink: {
    pathPenalty: 6,                  // units – extra path cost of one blink (a jet flight costs JUMP_JET.flight.pathPenalty)
    defaultCastTime: 0.3,            // s – standing still before the jump when the ability has no castTime
  },
  orb: {
    hitRadiusFactor: 1,              // × projectileSize = radius of the pass-through orb's swept tube (2D)
    defaultLength: 80,               // units flown behind the aim point when the weapon's pierce has no length
  },
  deploy: {
    defaultTime: 2,                  // s – unfold / fold time when deploy has no `time`
    defaultIdleDelay: 1,             // s standing without an order before unfolding when deploy has no `idleDelay`
  },
  repairAura: {
    tickInterval: 0.5,               // s – the deployed repairer heals (and pays) in steps of this length
    timeEpsilon: 1e-6,               // s – float tolerance of the step timer (15 ticks of 1/30 s = one step exactly)
  },
  armorShred: {
    epsilon: 1e-6,                   // a shred below this counts as none
  },
  debug: {
    spawnSpacing: 30,                // units between units placed by steelMen.nm2 without an `at`
    spawnPerRow: 6,                  // spots per row before the next row starts (spots stay near the team's first unit)
    mapMargin: 20,                   // units – a spawn spot is kept this far inside the map edge
  },
};
// --- [NM2] end ---

// --- [NM3-W2] new vehicles: clips, repair beams, shield dome, panel texts (docs/notes/nm3-w2.md) ---
export const NM3_W2 = {
  // clip that follows `deploy` of a vehicle whose model has no `scan` (shield truck: `repair`, start s into the clip, cross-fade s)
  afterDeploy: { repair: { startTime: 0, fade: 0.4 } },
  auraHold: 0.8,             // s the repair loop / beams stay after the last healing step (steps are 0.5 s apart)
  // barrel elevation (rad, up positive) of models that tilt further than GLB_MODELS.pitchLimits (measured in the GLB clips)
  pitchLimits: { WalkerGunMars: [0, 0.995], TankPrismMercury: [-0.35, 0.9] },
  // model with `walk` and no `move`: playback speed = speed / stride (world units per cycle, measured in the GLB)
  walk: { defaultStride: 2.545, strides: { WalkerGunMars: 2.545 }, turnRadius: 3, minTurn: 0.3, maxTimeScale: 10 },
  // weapon with chargeTime: `charge` stretched over the charge; without a shot it fades out grace s after the time
  charge: { grace: 0.6, cancelFade: 0.3 },
  repairBeam: {
    color: '#6dffb0', coreColor: '#eafff4',
    radius: 0.45, coreFactor: 0.35, opacity: 0.5, coreOpacity: 0.9, pulse: 0.3, pulseSpeed: 11,
    maxBeams: 4, refreshInterval: 0.25, segments: 6, aimHeightFallback: 2,
  },
  // steady dome of a deployed area shield (ShieldFx): brightness while standing, flash at full deployment
  shield: { idleIntensity: 0.14, showSeconds: 1.2, showIntensity: 0.8 },
  ui: { decimals: 1 },       // AbilityText.js: decimals in the panels (comma in Czech)
};
// --- [NM3-W2] end ---
