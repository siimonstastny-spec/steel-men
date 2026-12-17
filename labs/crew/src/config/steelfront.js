// STEEL MEN: Crew - Steelfront (block C123): constants of the mode that are not balance (balance: data/steelfront.json).
// NOTE: src/config.js does not re-export this file yet (coordinator: add `export * from './config/steelfront.js';`).
// Importers use ../config/steelfront.js directly until then (src/ai, src/view, src/net, src/game, src/ui).

/** Bots (src/ai/MechBrain.js, Steelfront part): lanes, structures as targets */
export const STEELFRONT_AI = {
  laneArriveDistance: 14,         // m: a lane waypoint this close counts as reached (the next one is the goal)
  // a structure counts this x its distance against mechs (1 = the nearest of both; < 1 = structures preferred: the bots
  // push on the buildings instead of only brawling with each other - round 2)
  structureDistanceShare: 0.7,
  pressRadius: 60,                // m: more living enemies than own mechs within this = back to the own towers of the lane
  // lane of the k-th mech of a team (k = order of the team's mechs in the match): index into the arena's lanes (cycled);
  // [1, 0, 2] = the first mech of a team (the player of team A) mid, then top, bot, mid ... (1-2 bots per lane)
  laneOrder: [1, 0, 2],
  // [C124] tank waves: a wave tank counts this x its distance against mechs (1 = the nearest of both wins; the campaign
  // uses balance vehicles.rules.mechTargetDistanceShare instead)
  vehicleDistanceShare: 1,
  // [C124] m a bot may walk ahead of the foremost tank of its own wave on its lane (then it waits for the wave)
  waveLead: 15,
  // [C126] simple purchases (full bot shopping = C130): after every lift ride a bot walks into a free assembly zone of its
  // team and buys (steelfrontShop.js botShopPick) until nothing better is affordable, at most shopMaxSeconds (then it
  // leaves for its lane); shopMaxTries purchase commands without a result (refused) end the visit too
  shopMaxSeconds: 45,
  shopMaxTries: 6,
  // [C130] full bots (src/ai/MobaBrain.js; the rules are data: data/steelfront.json `bots`): fallbacks and plumbing only
  planStagger: 8,                 // the bots' plan timers start planSeconds x (mech index % this) / this apart
  navMinDistance: 30,             // m: a goal nearer than this is walked to straight (no grid way)
  recallMaxSeconds: 150,          // s a bot may walk back to the assembly (recall) before it gives up (blocked way)
  monsterRefShift: 26,            // MechBrain target reference of a jungle monster = (1 << this) + pool slot (above SF_REF)
  // [C130 round 2] from MobaBrain.js (review: no tuning numbers in the code)
  arrivedShare: 0.5,              // a bot within this share of a radius (boss gather / defence) counts as there (no forced walk)
  idleHoldShare: 0.5,             // BOSS fight without a monster in sight: back within this share of boss.holdRadius of the den
  planFallbackSeconds: 0.5,       // bots.planSeconds missing in the data
};

/**
 * [C130] Walking grid of the Steelfront bots (src/ai/mobaNav.js): cells over the map's box obstacles and distance fields
 * towards fixed goal points (the walled jungle, the dens behind the common path, assembly zones, structures). [round 2]
 * All fields are built with the grid (prepareBots, at the match start); during play no field is built (a goal without
 * one is walked to straight) - no spike in a tick, and a replay of a round matches the live game.
 */
export const STEELFRONT_NAV = {
  cell: 5,                 // m per grid cell (steelfront1: 720 m -> 144 x 144; jungle entries 20-22 m stay 2+ cells free)
  clearanceShare: 1.1,     // boxes grown by this x the mech radius (rules.mech.radius 3.2 -> 3.5 m)
  seedRings: 3,            // a goal / start in a blocked cell: the nearest free cell within this many rings
  carrotCells: 6,          // the walking point lies this many cells down the field (30 m: smooth, the feelers do the rest)
  lineStep: 0.5,           // x cell: sample step of the free-line test (a goal in a free line is walked to straight)
  maxFields: 128,          // fields per world at most (steelfront1 ~60: 14 places, 2 rally points, 8 zones, 26 structures,
                           // [round 4] the lane ends + lane points with a blocked leg; 41 kB each on a 144 x 144 grid)
  // [round 4] stall fallback (MobaPlan.routeTo): no progress towards a grid-way goal for stallSeconds (closer by less than
  // stallMetres) = the old straight walk (MechBrain feelers) for offSeconds, then the grid way again
  stallSeconds: 6,
  stallMetres: 3,
  offSeconds: 8,
  // [C141 round 2] stale fields (a structure fell: the grid changed) rebuilt per simulation tick at most (BFS 144 x 144
  // each); over it a field reads as missing that tick (walk straight / straight distance) - no spike on a phone
  rebuildsPerTick: 2,
};

/** Match setup (src/net/matchSetup.js steelfrontKit, src/game/Arena.js): the start kit mechs of the teams */
export const STEELFRONT_SETUP = {
  kitMechPrefix: 'crew_sf_kit_',   // balance mech id of team t's start kit = prefix + t (never a workshop / network id)
  dataUrl: '../../data/steelfront.json',   // relative to src/game/ and src/ui/ (both two folders deep)
  // [C128 round 3] single player is always 4 v 4 (user: 'bude to 4v4'; the Solo screen hides the team size for Steelfront):
  // the player + 3 bots against 4 bots, in the vote and in the match (arenaOptions.teamSize)
  soloTeamSize: 4,
};

/**
 * [C128] Faction vote before a match (src/net/steelfrontVote.js, src/net/Lobby.js, src/ui/SteelfrontVoteDialog.js). The rules
 * themselves are data (data/steelfront.json `vote`: seconds, resultSeconds, factions, bots); these are the fallbacks and caps
 * a missing / broken value falls back to, plus the timing of the lobby and the dialog.
 */
export const STEELFRONT_VOTE = {
  defaultSeconds: 20,        // vote time when the data has none
  minSeconds: 5,             // caps of the data's vote.seconds
  maxSeconds: 120,
  defaultResultSeconds: 2.5, // result screen (factions of both teams) before the start
  maxResultSeconds: 10,
  maxFactions: 8,            // candidates at most (the lobby state lists them)
  seedSalt: 0x5f3759df,      // the vote's Rng = seedFrom(match seed) ^ this (a stream of its own, never the simulation's)
  tickMs: 250,               // host: how often the lobby checks the vote's deadline / the result's end
  uiTickMs: 250,             // dialog: countdown refresh
  maxRound: 255,             // vote rounds 1..maxRound (a client's vote names its round; an old one is ignored)
  // menu keys of the dialog (not remappable, like every menu dialog: CAMPAIGN_CHOICE.keys) and the gamepad (standard mapping)
  keys: Object.freeze({
    prev: Object.freeze(['ArrowLeft', 'ArrowUp', 'KeyA', 'KeyW']),
    next: Object.freeze(['ArrowRight', 'ArrowDown', 'KeyD', 'KeyS']),
    confirm: Object.freeze(['Enter', 'NumpadEnter', 'Space']),
  }),
  // [C128 round 3] cancel = B (back / cancel the vote like Esc; held at the start counts only after release)
  // startFallbackSeconds: after the result screen (vote.resultSeconds) the match starts by itself only after this much more -
  // the Start button (a click = the user gesture main.js wants for audio / fullscreen / gyro) is the normal way
  startFallbackSeconds: 8,
  pad: Object.freeze({ confirm: 0, cancel: 1, prev: Object.freeze([12, 14]), next: Object.freeze([13, 15]), axis: 0, axisY: 1, axisDead: 0.55,
    repeatSeconds: 0.32 }),
  zIndex: 40,                // over the menu (like the campaign choice)
};

/** HUD (src/view/HudSteelfront.js) */
export const STEELFRONT_HUD = {
  rewardSeconds: 2.2,       // s a "+N" money popup stays
  rewardMax: 4,             // popups shown at once (older ones drop)
  rewardRisePx: 0,          // px a popup rises over its life ([C143 r3] 0: it fades beside the money figure, nothing rises over the bars)
  protectedSeconds: 1.2,    // s the "protected" mark of a main building stays after a hit that did nothing
  barWidthPx: 120,          // HP bar of a main building
  barHeightPx: 6,
  noticeSeconds: 3,         // s a notice (a main building can be damaged now) stays
  zIndex: 6,                // above the cockpit HUD rows, below the pause card
  teamColors: ['#4fa3ff', '#ff6a4f'],   // team A / B (bars, lane pips)
  pipOff: 'rgba(255,255,255,0.15)',     // lane pip of a destroyed structure
  // [C147] the money figure on a dark plate: readable over the Mercury cockpit's yellow frame and every team colour
  cash: { color: '#ffd75e', background: 'rgba(8,10,14,0.78)' },
  // [C147] own arm shield bars under the money (stored HP / the mount's pool; colour = SHIELD_FX layer of the arm shield)
  armShield: { barWidthPx: 70, barHeightPx: 5, color: '#a8d8ff', labelColor: '#cfe6ff', steps: 200 },
  waveFlashSeconds: 1.5,                // [C124] s the wave line is highlighted after a wave started (EV.SF_WAVE)
  noticeMax: 3,                         // [C127] notice lines shown at once (the oldest is reused)
  bossSeeHeight: 4,                     // [C127] m over the den floor the own team must see to know the respawn time
  bossSeparator: '   ',                 // [C127] between the bosses of the boss row
  // [C143] the money gain over the crosshair (one recycled node): payments within mergeSeconds add up into one figure
  gain: {
    seconds: 1.6,           // s the figure stays after the last payment (fades over its second half)
    mergeSeconds: 0.9,      // s after a payment in which the next one is added to the same figure
    offsetPx: 84,           // px above the crosshair centre (the figure's bottom edge; scaled with the HUD)
    fontPx: 26,             // normal figure
    lastHitFontPx: 38,      // a last hit (MONEY_REASON.LAST_HIT) in it: bigger and in lastHitColor
    pulse: 0.35,            // scale added at the moment of a payment, falling to 0 over pulseSeconds
    pulseSeconds: 0.25,
    color: '#ffd75e',
    lastHitColor: '#fff3b0',
    // [C148] an assist (MONEY_REASON.ASSIST, user: 'u zaměřovače to píše jen když dám poslední hit'): 'ASISTENCE +N ₵',
    // between the plain figure and the last hit in size, its own colour
    assistFontPx: 31,
    assistColor: '#9fe8c8',
    zIndex: 8,              // over the HUD rows and the minimap
    gapPx: 6,               // [C143 r3] clear space under the top row when the figure goes over the crosshair
    belowPx: 46,            // [C143 r3] px under the crosshair centre when it does not fit above
  },

};

/**
 * Look of the temporary structures (src/view/SteelfrontView.js). [C131] They show until the RTS model of their team's
 * faction has loaded (or for good when it fails); the protective shell, sparks, fall time and spent shots stay for the models.
 */
export const STEELFRONT_VIEW = {
  teamColors: [0x3d7fd6, 0xd6543d],   // team A / B paint
  rubbleColor: 0x4a4540,
  protectedColor: 0x9fe8ff,           // shell around a main building whose generators all stand
  protectedOpacity: 0.18,
  protectedScale: 1.25,               // shell size x the building's box
  hitFlashSeconds: 0.12,              // s a hit structure flashes
  hitFlashColor: 0xffffff,
  towerBarrel: { length: 4, radius: 0.35, height: 1.2 },   // m: barrel on the tower top (turns to its target)
  towerHeadScale: 0.7,                // turret head = this x the tower's footprint
  generatorCoreColor: 0x7cf0ff,       // glowing core of a generator
  coreSegments: 12,                   // cylinder segments (low / medium / high: x graphics LOD below)
  segmentsLow: 6,
  lowEffectScale: 0.5,                // effect density below this = segmentsLow
  shellSegmentsShare: 2,              // the protective shell (sphere) has this x the cylinder segments round
  material: { paintRoughness: 0.7, paintMetalness: 0.2, rubbleRoughness: 1, darkRoughness: 0.6, darkMetalness: 0.5 },
  towerHeadHeightShare: 2,            // turret head block height = towerBarrel.height x this
  generatorCore: { widthShare: 0.5, heightShare: 0.5 },   // glowing core on a generator: x its footprint / x its height
  sparks: { hit: 4, destroy: 24, fire: 2 },               // sparks (x effect density, EffectsView.burst) per event
  fallSeconds: 0.6,                   // s a destroyed structure sinks to its rubble height
  // projectile beyond its range (EV.SHOT_SPENT): a falling spark under gravity, a puff on the ground
  // speedShare = share of the projectile's last velocity it keeps while falling; puffSparks = sparks where it lands
  spent: { max: 48, gravity: 20, maxSeconds: 3, size: 0.35, color: 0xffb070, speedShare: 0.08, puffSparks: 4 },
};

/**
 * [C131] RTS building models of the structures and assembly zones (src/view/SteelfrontView.js). Which GLB per faction
 * and role, and how it is fitted to the collision box, is data: data/steelfront.json `models` (user's choice). Here only
 * how a building GLB is read (RTS contract ../steel-mans/blender/buildings/CONTRACT.md: nodes `stage_*`, `turret`,
 * `*_LOD1/2`, `scaffold`, sockets `spawn`, `fx_*`; materials bld_paint (vertex mask _TEAM) / bld_glow / bld_emblem) and
 * the damage look of the instances.
 */
export const STEELFRONT_MODEL_VIEW = {
  // nodes never drawn: the scaffold (construction only), muzzle flashes, the explosion flash glow_core / glow_blast
  // (hidden at rest in the RTS), sockets / empties (no meshes anyway)
  modelSkip: /^(scaffold|glow_flash|glow_core|glow_blast|icon_view|fx_|status_lamp)/,
  lodPattern: /_LOD(\d)$/,
  lodByDensity: { full: 0, reduced: 1, low: 2 },   // effect density (src/core/Graphics.js) -> LOD (nearest coarser that exists)
  turretNode: 'turret',          // tower head (turns to the simulation's aimYaw)
  standNode: 'spawn',            // assembly bay: the socket where a robot stands = the floor (sunk to the ground)
  glowMaterial: /^bld_glow/,     // glow parts: hidden on a destroyed structure
  teamMaskTag: 'team-mask',      // material extras runtimeColor of the team-painted material (vertex mask _TEAM)
  modelForwardYaw: 0,            // model yaw of the building front / the head's barrel (0 = -Z = the simulation's yaw 0)
  // instance colour: darker with lost HP, a hit flash, destroyed = rubble tint (the model sinks to its rubble height)
  scorchColor: 0x2a2624, scorchShare: 0.45,
  flashColor: 0xffd8b0, flashShare: 0.55,
  rubbleShare: 0.7,              // destroyed: x STEELFRONT_VIEW.rubbleColor
  assemblyFace: { x: 0, z: 0 },  // assembly models turn their front to this map point (the map centre)
  // models from this data file when the view gets none (data/steelfront.json `models`, path from the project root):
  // the local content decides, the same in solo and on a network client (the GLB files are local too)
  dataPath: 'data/steelfront.json',
  // [C131 round C] generic rubble heap under a destroyed model (every faction: some models leave only thin spikes):
  // pieces [x, z, w, d, h, yawDeg] in a unit footprint (x / z -0.5..0.5, h 0..1), scaled per structure to its collision
  // rubble box w x rubbleHeight x d; one batch for all structures
  rubble: {
    color: 0x4a4540, roughness: 1,
    pieces: [
      [0, 0, 0.95, 0.95, 0.3, 0],
      [-0.2, -0.15, 0.5, 0.42, 0.9, 12],
      [0.22, 0.12, 0.46, 0.46, 0.72, -20],
      [-0.12, 0.27, 0.55, 0.32, 0.58, 35],
      [0.26, -0.27, 0.38, 0.34, 0.62, 8],
      [-0.3, 0.12, 0.32, 0.38, 0.48, -30],
      [0.04, 0.02, 0.36, 0.36, 1, 45],
      [0, -0.34, 0.66, 0.24, 0.4, -5],
    ],
  },
};

/**
 * [C131] Model checks of dev/steelfront-map-test.html (every faction x role of data/steelfront.json models, fitted by
 * SteelfrontView.fitModelScale): tol = m a fitted size may miss its box; coreFootprintMax = the main building's fitted
 * footprint at most this x its box (fit height: the rim is drawing only); generatorHeightMax = the generator's fitted
 * height at most this x its box height (fit footprint: the column is drawing only); floorMax = m the assembly floor
 * socket may lie under the model's ground before the lift (a socket far down = a wrong node).
 */
export const STEELFRONT_MODEL_TEST = {
  tol: 0.05,
  coreFootprintMax: 2.6,
  generatorHeightMax: 3,
  floorMax: 12,
};

/**
 * [C124] Wave tanks in the scene (src/view/VehiclesView.js, Steelfront only - the campaign draws every vehicle): up to
 * ~80 tanks at once on a phone. Measure with dev/arena.html?mode=steelfront&waves=only (draw calls, VehiclesView.drawStats)
 * and tune here.
 * [C142] User 2026-12-17 "vozidla se vykreslují až zblízka": the GLB LOD works (UNIT_GLB.lod: LOD0 / LOD1 / LOD2 by
 * distance), the old cull (260 m x graphics, 117 m at the lowest) made far tanks vanish. Now every tank is drawn as far as
 * the mechs / structures show (drawDistance, capped by the scene fog's far: beyond it the fog hides everything anyway):
 * nearer than proxyDistance[effect density] its GLB (LOD by UNIT_GLB.lod), farther a cheap stand-in - the lowest GLB LOD
 * of its type merged into ONE geometry, one InstancedMesh per type for all far tanks (team colour per instance, no
 * texture, no shadow, no clips; a wreck dark and sinking) - a few draw calls for the whole far map.
 */
export const STEELFRONT_VEHICLES_VIEW = {
  drawDistance: 900,      // m: tanks farther than this (or than the scene fog's far, the nearer) are not drawn
  // m: farther = the instanced stand-in. [C142 round 2] coordinator: QA measured full 492-638 draw calls with 240 m (a wave
  // on a whole lane; 1205 with the rear mirror) - target <= ~350 without the mirror: full 240 -> 120 (the visible GLB area
  // ~1/4), reduced 160 -> 110. Keep it >= UNIT_GLB.lod far / lodDistanceShare of the density (no long LOD2 band: a LOD2
  // tank is still 4-12 draw calls).
  proxyDistance: { full: 120, reduced: 110, minimal: 100 },
  // [C142 round 2] the GLB LOD of a wave tank picks its level at distance x this (the model is waves.unitScale 0.7 small:
  // it reads at 1.5 x the distance like a full-size one) - LOD0 only within UNIT_GLB.lod near / 1.5 (full 60 m)
  lodDistanceShare: 1.5,
  proxyShade: 0.85,       // stand-in colour = team colour x this (no texture detail: a little darker reads as the GLB)
  proxyWreckColor: 0x3a3530,   // stand-in of a wreck
  // [C124 round 3] QA: a tank = 36-43 meshes, 28 cast a shadow (~70 draw calls each), wrecks the same - a wave fight
  // ~250-345 calls. Wave tanks cast shadows only within shadowDistance x effect scale of the camera (graphics with map
  // shadows on); a wreck casts none, drops to its lowest LOD and is gone after wreckSeconds + its sink (campaign:
  // vehicles.rules.wreckSeconds, unchanged).
  shadowDistance: 60,     // m at full effect density
  wreckSeconds: 2,        // s a wave tank's wreck stands before it sinks (the GLB sink: UNIT_GLB.wreckSinkSeconds)
  wreckLod: 2,            // LOD level of a wave tank's wreck (2 = the lowest; a model without it uses its nearest)
  // [C142] model size: the wave tanks' GLB x waves.unitScale (data/steelfront.json, C140 - the collision too), read only
  // from sim.vehicles.waves.unitScale (missing = 1: model and collision never differ)
};

/**
 * [C142] Fog of war in the 3D scene (src/view/steelfrontVision.js SteelfrontFog): an enemy mech / wave tank is drawn only
 * while the own team sees it - the SAME SteelfrontVision (and rule, STEELFRONT_MINIMAP.sight) as the minimap, one
 * computation for both. The simulation hides nothing (drawing only). Enemy structures stay drawn (they never move).
 * No flicker at the edge: a target that was seen stays drawn holdSeconds after the vision lost it; its HP bar fades in /
 * out over fadeInSeconds / fadeOutSeconds (the model itself appears / disappears at once: a GLB fade would need
 * transparent material copies per unit). A dead target keeps its state (a wreck seen falling stays; one never seen stays
 * hidden); a respawn starts hidden.
 */
export const STEELFRONT_FOG = {
  holdSeconds: 0.6,
  fadeInSeconds: 0.25,
  fadeOutSeconds: 0.4,
};

/**
 * [C151] Steelfront mist (src/view/SteelfrontMist.js + steelfrontFogMap.js; looks / densities: data/steelfront.json `fog`).
 * The own team's sight (circles of STEELFRONT_MINIMAP.sight) is painted into a small RGBA map of the arena square every
 * updateSeconds (R = 0 inside the sight .. 255 at sight + fog.fadeMeters and beyond; G = the own lanes' edges + own
 * structures, painted once; B = static value noise); every scene material with fog samples it (the scene fog's chunks,
 * only under the Steelfront scene fog). steps = samples of the map along the view (mist between the camera and the point);
 * wallSteps = the same for the mist wall on the horizon. maxSteps = the GLSL loop bound (>= every steps / wallSteps).
 * By the effect density (src/core/Graphics.js effectDensity; minimal = the simple variant, never off: the mist is game
 * information). The map size is chosen when a match starts (a graphics change shows from the next match).
 */
export const STEELFRONT_MIST = {
  byDensity: {
    full: { size: 128, updateSeconds: 0.1, steps: 6, wallSteps: 8 },
    reduced: { size: 96, updateSeconds: 0.15, steps: 3, wallSteps: 6 },
    minimal: { size: 64, updateSeconds: 0.25, steps: 0, wallSteps: 4 },
  },
  maxSteps: 8,
  laneOutlineMeters: 6,        // m: width of a lane edge line in G (soft, peak on the edge laneWidth / 2 from the axis)
  structureOutlineMargin: 3,   // m round an own structure's footprint (radius = its half diagonal + this) in G
  noiseCells: 9,               // value noise cells across the map (B)
  noiseSeed: 151,              // hash seed of the noise (view only, no Math.random: the same patches every match)
  arenaDir: 'data/arenas/',    // + <world.arena.id>.json from MODEL_ROOT_URL: steelfront.laneWidth (the lane edges in G)
  // the mist wall: an open cylinder round the camera (one draw call, transparent, drawn first of the transparent ones)
  wall: { radius: 320, height: 170, below: 50, segments: 32, fadeFrom: 0.45, renderOrder: -10 },
};

/**
 * [C151] Minimap additions (src/view/SteelfrontMinimap.js): the own position stands out (a dark outline round the
 * arrow, a pulsing ring, a view cone along the torso) and a mech's death leaves a flare for fog.deathFlareSeconds (data):
 * a ring growing to ringShare of the side and a fading core, team colour; an own team's always, an enemy's only when the
 * team saw it then (steelfrontFogMap.js DeathFlares).
 */
export const STEELFRONT_MINIMAP_ME = {
  outline: 'rgba(0,0,0,0.85)',
  outlineShare: 0.006,         // outline width (share of the side, at least 1 canvas px)
  ring: { share: 0.034, pulseShare: 0.35, seconds: 1.1, color: 'rgba(255,224,122,0.9)', lineShare: 0.005 },
  cone: { lengthShare: 0.16, halfAngle: 0.55, color: 'rgba(255,224,122,0.22)' },   // halfAngle in rad
  flare: { ringShare: 0.07, coreShare: 0.016, lineShare: 0.006, core: '#ffffff', rings: 2 },
};

/**
 * [C142] HP bars over units (src/view/SteelfrontHealthBars.js; user 2026-12-17 "ukazovat životy jednotek, aby bylo
 * snazší dávat poslední hit a vidět kolik má věž"): wave tanks (both teams), mechs (not the own one), structures and jungle
 * monsters - only the visible ones (fog of war) and within distance[effect density] of the camera, at most max[density]
 * bars. ONE draw call (instanced quad, billboard in the shader); team colours = STEELFRONT_VIEW.teamColors, the
 * monsters neutral. Size in m, grows with the distance beyond refDistance up to maxScale (stays readable far off); the bar
 * fades out over the last fadeShare of its distance. distance 0 = no bars at that density.
 */
export const STEELFRONT_HEALTH_BARS = {
  distance: { full: 170, reduced: 130, minimal: 90 },
  max: { full: 128, reduced: 80, minimal: 48 },
  fadeShare: 0.2,
  refDistance: 25,
  maxScale: 3,
  // size (m) and lift over the top (m) per kind; a structure's width = its footprint x widthShare within min / max
  unit: { width: 3.2, height: 0.36, lift: 1.2 },
  mech: { width: 4.4, height: 0.48, lift: 1.4, topShare: 1.3 },   // top = def.aimY x topShare (def.height when it has one)
  structure: { widthShare: 0.6, minWidth: 5, maxWidth: 12, height: 0.7, lift: 2 },
  monster: { width: 3.6, height: 0.4, lift: 1.2, widthPerRadius: 0.8, maxWidth: 9 },
  border: 0.06,             // m frame round a bar
  backColor: 0x1a1a1a,      // lost HP
  frameColor: 0x000000,
  monsterColor: 0xd8c060,   // jungle monsters (neutral)
  opacity: 0.9,
  renderOrder: 5,           // after the scene's transparent effects of the same depth
};

/**
 * [C126] Assembly on the wire (src/net/protocol.js Steelfront section, protocol v33): the zone owners travel in every
 * snapshot; the loadouts + inventory of every mech only for windowSeconds after a change (purchase / mounted part) and
 * once per periodSeconds (a late joiner / lost packets catch up). maxZones = zones a snapshot carries at most.
 * [round 3] Mounting mechs (slot, item, time left) travel in every snapshot; fitTimeScale = u8 steps per s (10 = 0.1 s,
 * up to 25.5 s - assembly.swapSeconds is 2).
 */
export const STEELFRONT_NET = {
  windowSeconds: 1,
  periodSeconds: 2,
  maxZones: 16,
  fitTimeScale: 10,
  maxJunglePlaces: 32,       // [C125] jungle camps + boss dens a snapshot carries at most (steelfront1: 12 + 2)
};

/** [C126] Assembly zones in the scene (src/view/SteelfrontView.js): a flat ring on the ground per zone */
export const STEELFRONT_SHOP_VIEW = {
  ringWidth: 0.5,            // m: ring width inside the zone radius
  ringSegments: 48,          // ring segments (a quarter below STEELFRONT_VIEW.lowEffectScale, at least its segmentsLow)
  lift: 0.06,                // m over the ground (no z-fighting)
  opacity: 0.55,             // a zone of the own team (free)
  enemyOpacity: 0.18,        // a zone of the other team (useless to the viewer)
  ownedOpacity: 0.9,         // the viewer's own zone (it stands in it)
  takenColor: 0x9a9a9a,      // a zone another mech of the own team holds
  pulseSeconds: 1.2,         // s of one pulse of the viewer's own zone
  pulseShare: 0.25,          // opacity swing of the pulse (x ownedOpacity)
};

/**
 * [C125] Jungle camps and bosses (src/sim/steelfrontJungle.js, the camp mode of src/sim/monsters.js). Balance is data
 * (data/steelfront.json `jungle`); here the mechanics of the way home and where the monster data comes from.
 * - The monster types are not copied into data/steelfront.json: the match balance carries the two data files as
 *   balance.steelfrontMonsters = { defense: data/defense.json, hunter: data/hunter.json } (joined by src/game/Arena.js /
 *   src/ui/NetScreen.js next to balance.steelfront; without it the match has no jungle). defenseUrl / hunterUrl = their
 *   paths relative to src/game/ and src/ui/ (both two folders deep, as STEELFRONT_SETUP.dataUrl).
 * - A camp monster chasing a mech leaves crumbs (its position every crumbStep m, at most crumbs of them: a ring, the
 *   oldest drops) so it can walk back the way it came through the jungle's wall gaps; home = within homeArrive m of its
 *   own spot (then full HP). Walking back without getting returnProgress m closer for returnStuckSeconds: it skips that
 *   crumb (no crumb left: it is put back on its spot - a guard, never in a normal chase).
 */
export const STEELFRONT_JUNGLE = {
  defenseUrl: '../../data/defense.json',
  hunterUrl: '../../data/hunter.json',
  crumbStep: 8,
  crumbs: 12,
  homeArrive: 2,
  returnProgress: 1,
  returnStuckSeconds: 3,
};

/**
 * [C127] Minimap (src/view/SteelfrontMinimap.js) and what the own team sees on it (src/view/steelfrontVision.js - view
 * side, never the simulation). The own mechs, tanks and structures always show; an enemy mech / tank / structure only
 * while an own living mech, tank or structure has it within `sight` m AND a free line (castSegment against the static
 * world: walls, obstacles, structures, bunkers - no look through the jungle walls). Inside closeSight m no ray is cast.
 * An enemy structure seen once stays drawn with its last known state (dim); a destroyed one is drawn destroyed (its fall
 * is public: EV.SF_DESTROYED, the HUD pips). The rays are spread over frames: per frame at most `rays` of the effect
 * density (src/core/Graphics.js effectDensity), each target at most maxRaysPerTarget observers (nearest first is not
 * sorted: the observers in range in list order). The markers are redrawn every `redrawSeconds`; the outline (lanes,
 * jungle walls, the common path, bunkers, assemblies, camps, dens) is drawn once into a canvas per size.
 */
export const STEELFRONT_MINIMAP = {
  sight: { mech: 120, unit: 80, structure: 120 },   // m (mech ~ the longest capped weapon, structure = the tower range)
  closeSight: 12,          // m: always seen without a ray
  eyeHeight: 1,            // m above a structure's roof (its corner toward the target, as the tower muzzle) = its eye
  eyeEdge: 0.5,            // m past a structure's box corner
  maxRaysPerTarget: 6,
  byDensity: {
    full: { rays: 48, redrawSeconds: 0.1 },
    reduced: { rays: 24, redrawSeconds: 0.15 },
    minimal: { rays: 12, redrawSeconds: 0.25 },
  },
  // size (CSS px, square): compact = touch screens (small in the corner), a tap / click toggles the big size
  sizePx: { compact: 116, desktop: 172 },
  bigPx: { compact: 270, desktop: 360 },
  bigViewShare: 0.8,       // the big map is at most this x the shorter view side
  rearReadFrames: 15,      // [C143] the rear view frame (its place) is read / looked up every N frames, and after a resize
  rearGapPx: 8,            // [C143] clear space between the map and the rear view frame (C65)
  crossKeepPx: 40,         // [C143 r2] the map never comes closer than this to the vertical centre line (crosshair)
  marginPx: 10,            // from the top / side (top right; left-handed HUD (smc-mirror): top left)
  maxPixelRatio: 2,        // canvas pixels per CSS px at most
  zIndex: 7,               // over the Steelfront HUD rows, under the assembly panel and the pause card
  // look (the minimap is DOM canvas 2D, no WebGL draw call)
  colors: {
    back: 'rgba(10,14,18,0.78)', open: '#2b3036', lane: '#55606b', path: '#4a5560', jungle: '#1f3a26',
    wall: '#7c8a70', entry: '#2b3036', bunker: 'rgba(255,255,255,0.18)', camp: '#c8a25a', den: '#b06ad0',
    frame: 'rgba(255,255,255,0.35)', dead: 'rgba(255,255,255,0.35)', me: '#ffe07a',
    team: ['#4fa3ff', '#ff6a4f'],          // = STEELFRONT_HUD.teamColors (team A / B)
    teamDim: ['rgba(79,163,255,0.45)', 'rgba(255,106,79,0.45)'],   // a structure known but not seen now
  },
  // marker sizes (fraction of the map side; at least minPx CSS px)
  marker: { mech: 0.018, unit: 0.009, structure: 0.016, core: 0.024, assembly: 0.012, camp: 0.009, den: 0.02, me: 0.03,
    minPx: 2, lineShare: 0.004,
    arrowBack: 0.6,        // [C127 QA] own arrow: its back corners this share of the half size behind and beside the centre
    denLineScale: 2 },     // [C127 QA] a boss den's ring: line width x this
  bunkerSize: 50,          // m: square drawn for a bunker (its floor is ~54 m)
  fallbackViewPx: { w: 1024, h: 768 },   // [C127 QA] window size when innerWidth / innerHeight are missing (headless test)
};

/** [C126] Assembly HUD prompt and panel (src/view/HudSteelfront.js, src/ui/AssemblyPanel.js) */
export const STEELFRONT_SHOP_UI = {
  zIndex: 30,                // panel above the HUD (and its HUD rows), below the pause card
  promptBottomPx: 140,       // "Assembly - press X" over the bottom HUD row
  deniedSeconds: 2.5,        // s a refusal stays in the panel
  // purchase command held until the simulation answers (EV.SF_SHOP / SF_SHOP_DENIED of the own mech), at least
  // NET_SESSION.cmdRedundancy ticks, at most holdMaxSeconds (the same pattern as src/game/UpgradeControl.js)
  holdMaxSeconds: 1,
};
