// Models from the RTS (block C2M): mech parts and map objects drawn instead of grey boxes (src/view/assets/**).
// The catalog (which GLB files, node names, sides) is data/models.json; the numbers here are code constants.
// Re-exported by src/config.js: import from there.

/** Project root as a URL (this file sits in src/config/): all model paths are relative to it, so the lab works too */
export const MODEL_ROOT_URL = new URL('../../', import.meta.url).href;

/** Catalog of the model files (path from the project root) */
export const MODEL_CATALOG_PATH = 'data/models.json';

/** Socket node names inside the RTS GLB parts (same as SOCKETS in the RTS config.js) */
export const MODEL_SOCKETS = {
  torso: 'socket_TorsoMount',   // in the legs
  armLeft: 'socket_ArmLeft',    // in the torso, at model -x (= the pilot's RIGHT side of a mech that faces +Z)
  armRight: 'socket_ArmRight',  // in the torso, at model +x (= the pilot's LEFT side)
};

/** RTS models face +Z, the arena faces -Z: every model is wrapped in a group turned by this yaw */
export const MODEL_FACING_YAW = Math.PI;

/**
 * Team paint of the hand-modelled RTS parts (same rule as GlbSkinVisual.js of the RTS): materials with
 * extras.runtimeColor = `tag` take the team colour (linear, luminance kept within minLum..maxLum so black / white teams
 * stay readable); a team-painted emissive (neon) takes the team hue at its own brightness.
 */
export const MODEL_TEAM_PAINT = {
  tag: 'team-palette',
  minLum: 0.02,
  maxLum: 0.6,
  lumaR: 0.2126,     // Rec. 709 luminance weights of linear RGB
  lumaG: 0.7152,
  lumaB: 0.0722,
};

/** Quality: what the graphics settings (effectScale: 1 / 0.5 / 0.2) switch off */
export const MODEL_QUALITY = {
  simpleBelowEffectScale: 1,     // below this: MeshPhysicalMaterial (clearcoat) becomes MeshStandardMaterial
  noGlowBelowEffectScale: 0.5,   // below this: emissive "glow" parts of map objects are not drawn
};

/** Mech instance (MechModel): look of damaged / flashing parts */
export const MECH_MODEL = {
  defaultTeamColor: 0x9aa6b2,
  damagedColor: 0x2c2e30,        // a part darkens towards this as `damage` grows ...
  damagedTint: 0.75,             // ... by at most this share (damage = 1)
  flashColor: 0xf4f4f4,          // hit flash: emissive colour ...
  flashEmissive: 0.9,            // ... and intensity at flash = 1
};

/** Map objects as cover (MapObjectModels): how a model is picked and fitted to an obstacle box */
export const MAP_MODEL = {
  quarterTurns: [0, 1],          // tried orientations (x quarter turns); the long axis of the model follows the long side
  scaleDriftWeight: 0.15,        // cost of a fit = log-stretch spread + this x |log of the mean scale| (prefers natural size)
  poolSlack: 0.25,               // models within this (log units) of the best cost may be picked ...
  poolMax: 4,                    // ... at most this many (the pick inside the pool is a deterministic hash)
  minDimension: 0.05,            // model extent below this (metres / units) counts as flat and is not divided by
  fitShare: 1,                   // the model fills this share of the obstacle box (1 = exactly the box the simulation uses)
};

/**
 * [C28] Culture atlases of the RTS map objects (MapAtlasMaterials, after MapObjectMaterials of the RTS): materials with
 * glTF extras detailAtlas / detailTexture sample the detail half of `<culture>_detail.png` (red channel x detailGain) and
 * the lit windows of `<culture>_emit.png`; regionSplit / regionOffset = V coding of the facade half when the extras leave
 * it out. Files under MODEL_ROOT_URL + textureDir (copied by tools/sync-from-rts.ps1).
 */
export const MAP_ATLAS = {
  textureDir: 'models/rts/map/textures/',
  emitStrength: 1.5,             // x MAP_PLANETS look.windowEmit
  detailGain: 1,
  regionSplit: 50,
  regionOffset: 100,
  noDarkSplit: 1e9,              // dark split of atlases without darkOffset: never dark
};

/** Dev page (dev/models.html) */
export const MODEL_DEV = {
  background: 0x8a9096,
  groundColor: 0x6b7075,
  hemiSky: 0xd8dde2,
  hemiGround: 0x3c4044,
  hemiIntensity: 1.6,
  sunColor: 0xffffff,
  sunIntensity: 1.4,
  sunDir: { x: 0.45, y: 1.0, z: 0.3 },
  fovDeg: 50,
  near: 0.1,
  far: 2000,
  maxPixelRatio: 2,
  teamColors: [0x3a5ccc, 0xc8302c],        // as TEAMS[0..1] of the RTS (blue, red)
  mechSpacing: 14,                          // metres between mechs in a row
  mechRowSpacing: 18,                       // metres between the rows (teams)
  mapGridColumns: 6,
  mapGridSpacing: 16,                       // metres between the cells of the map object grid
  mapGridCellSize: 12,                      // models are shown scaled to fit this cell (largest extent), 0 = native
  arenaFitBoxColor: 0xffd24a,               // wire box = the collision box the simulation uses
  arenaPath: 'data/arenas/duel.json',       // obstacles fitted in the "arena" view
  walkSpeed: 2.2,                           // leg swing cycles per second in the demo
  swingRad: 0.45,
  twistRad: 0.9,
  armRaiseRad: 0.5,
  orbitMinDistance: 5,
  orbitMaxDistance: 600,
  viewDistance: { mechs: 46, map: 80, arena: 190 },
  viewHeight: { mechs: 18, map: 40, arena: 130 },
  viewTargetY: { mechs: 5, map: 0, arena: 0 },
};
