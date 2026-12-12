// STEEL MEN: Crew - constants of the campaign vehicles' view (block C95, campaign K6): models, team paint, wrecks, the
// HUD markers (src/view/VehiclesView.js, ArenaView.updateVehicleMarkers, HudCombat). Gameplay numbers (HP, speed, weapons,
// AI) are balance: data/balance.json vehicles (src/sim/vehicles.js).
// To be re-exported through src/config.js by the coordinator (docs/notes/c95-vehicles.md); until then imported directly.

/**
 * [C102] The approved RTS unit GLBs (vehicles and aircraft; tools/sync-manifest.json comment_c102, RTS contract
 * blender/units/CONTRACT.md, RTS [glb-deploy] src/units/glb/*): models/rts/units/<Id><Race>.glb, picked by the type's
 * body (data/balance.json vehicles / aircraft .bodies: model = manifest id, race / races) - src/view/unitGlb.js loads,
 * prepares (merged meshes per moving node, LOD, team paint) and animates them; VehiclesView / AircraftView place them.
 * Size: 1:1 in RTS units (RTS scaleMode native) x the type's balance scale (rtsScale) = m. Paths from the project root.
 */
export const UNIT_GLB = Object.freeze({
  dir: 'models/rts/units/',
  manifest: 'data/rts/glbModels.json',   // RTS data/glbModels.json (file, footprint fp, centre, height per id x race)
  // LOD by the camera distance (m) per graphics effect density (Graphics.effectDensity): LOD0 nearer than near, LOD1 nearer
  // than far, LOD2 beyond; back to a nearer level only under the threshold x lodHysteresis (no flicker)
  lod: Object.freeze({
    full: Object.freeze({ near: 90, far: 220 }),
    reduced: Object.freeze({ near: 60, far: 150 }),
    minimal: Object.freeze({ near: 35, far: 90 }),
  }),
  lodHysteresis: 0.95,
  // clip mixer rate per LOD level (Hz; 0 = every frame) and effect density: far units animate less often (phone 30 FPS)
  animHz: Object.freeze({
    full: Object.freeze([0, 0, 15]),
    reduced: Object.freeze([0, 20, 10]),
    minimal: Object.freeze([0, 15, 6]),
  }),
  fade: 0.25,                 // s cross-fade between the base loops (idle / move / hover / fly)
  moveEpsilon: 0.25,          // m/s: slower = standing (idle / hover loop instead of move; artillery may deploy)
  // weapon index of the simulation (EV.VEHICLE_FIRE b) -> sockets tried in order; the socket picks the fire clip
  weaponSockets: Object.freeze([
    Object.freeze(['muzzle', 'launch_1', 'launch_2_1', 'muzzle_2']),
    Object.freeze(['muzzle_2', 'launch_2_1', 'launch_1', 'muzzle']),
  ]),
  wheelRadiusMin: 0.2,        // GLB units: floor of a wheel radius measured from its mesh
  trackUvSign: -1,            // direction of the track UV scroll for forward motion
  defaultDetailTile: 16,      // GLB units per detail tile when the paint material has no detailTile extra
  sequenceSlots: 8,           // queued one-shot clips per unit (bomb bay, reload, drill)
  // artillery / targeting vehicle: after standing deployDelay s the 'deploy' clip is scrubbed in over deploySeconds (then the
  // 'scan' loop if it has one); moving scrubs it back (the simulation has no deploy state - visual only)
  deployDelay: 1.5,
  deploySeconds: 2,
  cloakOpacity: 0.25,         // opacity of a fully cloaked unit (setCloaked: prepared, not called - C101: no cloak in Crew)
  // wreck: the 'destroy' clip (aircraft: 'burn' while falling, 'crash' at the impact) holds its last frame (= the wreck)
  // balance vehicles.rules.wreckSeconds, then sinks wreckSinkDepth m in wreckSinkSeconds and is hidden (RTS wreckHold /
  // wreckSink); the paint darkens to wreckTint (x the vertex colours)
  wreckSinkSeconds: 1.5,
  wreckSinkDepth: 7,
  wreckTint: 0x4a4440,
});

/** Look of the vehicles (VehiclesView) */
export const VEHICLE_VIEW = Object.freeze({
  modelYaw: Math.PI,           // the RTS models face +Z, the simulation's yaw 0 faces -Z  // fallback boxes while a model loads / when it failed (hull, turret)
  fallbackColor: 0x6d7378,
  fallbackTurretColor: 0x585e63,
  fallbackRoughness: 0.8,
  fallbackMetalness: 0.2,
  // team paint: the mechs' team colours (MECH_VIEW.modelTeamColors) by team; a team without one (neutral bands)
  neutralColor: 0xb8b2a0,
  // hover vehicles bob (x the graphics effect density; 0 = still); [C102] the GLB already floats (hull node offset) and
  // its 'hover' clip bobs it: the code bob only moves the fallback boxes / a model without that clip
  hoverHeight: 0,              // m over the ground (C95: 0.6 for the old models)
  hoverBob: 0.12,              // m up / down
  hoverBobHz: 0.7,
  hoverPhaseStep: 0.37,        // bob phase offset per vehicle index (cycles), so a column does not bob in step
  // a wreck: dark material, sunk a little and tilted, hidden after balance vehicles.rules.wreckSeconds
  wreckColor: 0x26221f,
  wreckRoughness: 1,
  wreckMetalness: 0,
  wreckSink: 0.35,             // m
  wreckTiltDeg: 4,
  // destruction: sparks (x ARENA_FX.sparksPerWreck) and smoke puffs at the centre
  wreckSparkShare: 1.5,
  wreckSmoke: 6,
  wreckSmokeSize: 2.2,
  hitSparkShare: 1,            // x ARENA_FX.sparksPerHit on a hit
  fireSparkShare: 1,           // x ARENA_FX.sparksPerEnemyShot at a muzzle
  // shadows: only when the graphics settings cast map shadows (Graphics.mapShadowsOn)
  castShadow: true,
});

/**
 * HUD markers of the vehicles (ArenaView.updateVehicleMarkers -> markers.vehicles, HudCombat): a bracket in the side's
 * colour over every vehicle in sight; escort = a unit of a group an escort / defend objective protects.
 */
export const VEHICLE_HUD = Object.freeze({
  colors: Object.freeze({
    enemy: 'rgba(255, 96, 72, 0.9)',
    ally: 'rgba(110, 200, 255, 0.9)',
    escort: 'rgba(120, 255, 150, 0.95)',
    neutral: 'rgba(220, 210, 170, 0.85)',
  }),
  sideClass: 'smc-veh-',       // + side: an extra class per side (styles may use it)
  heightShare: 1.4,            // bracket size = vehicle height x this (as ARENA_HUD.markerHeightShare for mechs)
  maxDistance: 400,            // m: farther vehicles get no bracket
  losSeconds: 0.25,            // line of sight re-checked this often
  // radar / sonar contacts (InstrumentPainter, GlassHud*): the profile's own contact shape x this size (a mech dot = 1),
  // InstrumentPainter draws a vehicle as a square (mechs are dots); colours = the profile's friend / enemy colours
  radarSize: 1.3,
});
