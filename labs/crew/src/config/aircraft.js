// STEEL MEN: Crew - constants of the campaign aircraft's view (block C97, campaign K7): models, engine glow, smoke of a
// falling wreck, banking, the HUD markers / raid line (src/view/AircraftView.js, ArenaView, HudCombat, HudMission).
// Gameplay numbers (HP, speed, altitude, weapons, bombs, raids) are balance: data/balance.json aircraft (src/sim/aircraft.js).
// To be re-exported through src/config.js by the coordinator (docs/notes/c97-aircraft.md); until then imported directly.

// [C102] The aircraft models are the approved RTS unit GLBs: UNIT_GLB (src/config/vehicles.js), src/view/unitGlb.js.

/** Look of the aircraft (AircraftView) */
export const AIRCRAFT_VIEW = Object.freeze({
  modelYaw: Math.PI,            // the RTS models face +Z, the simulation's yaw 0 faces -Z
  fallbackColor: 0x6d7378,      // box while the model loads / when it failed
  neutralColor: 0xb8b2a0,       // team paint of a team without a colour (neutral bands)
  wreckColor: 0x26221f,
  maxBankDeg: 50,               // roll at the full turn rate (simulation v.bank: -1..1)
  maxPitchDeg: 25,              // nose up / down from the climb rate
  wreckSpinDeg: 220,            // deg/s roll of a falling wreck
  // engine glow: one additive sprite per engine socket (balance aircraft.bodies.<family>.engines), size m; off when the
  // graphics' effect density is below engineMinScale (Graphics.effectScale)
  engineColor: 0xffb060,
  engineSize: 2.6,
  engineFlicker: 0.25,          // share of the size the glow flickers by (x effect density)
  engineFlickerRate: 31,        // rad/s of the flicker sine (~5 Hz)
  engineFlickerPhaseStep: 1.7,  // rad: flicker phase offset per aircraft (not all in step)
  engineMinScale: 0.25,
  // glow sprite texture (canvas, once per view): size px, radial gradient stop (share of the radius) and its alpha
  glowTexturePx: 64,
  glowCoreStop: 0.35,
  glowCoreAlpha: 0.55,
  // fallback box (while the model loads / when it failed)
  fallbackRoughness: 0.7,
  fallbackMetalness: 0.3,
  // smoke trail of a falling wreck: puffs every smokeSeconds / effect density (EffectsView.smoke), and of a damaged one
  // (below damagedShare of its HP) every damagedSmokeSeconds
  smokeSeconds: 0.12,
  smokeSize: 1.6,
  damagedShare: 0.4,
  damagedSmokeSeconds: 0.35,
  // explosions (EffectsView): shot down in the air, crash on the ground, a bomb's blast
  airBurstSparks: 2,            // x ARENA_FX.sparksPerWreck
  airBurstSmoke: 5,
  crashSparks: 2.5,
  crashSmoke: 9,
  crashSmokeSize: 3,
  bombSparks: 1.2,
  bombSmoke: 5,
  bombSmokeSize: 2.6,
  hitSparkShare: 1,             // x ARENA_FX.sparksPerHit
  fireSparkShare: 0.6,          // x ARENA_FX.sparksPerEnemyShot at the muzzle
  // flyby hook: onFlyby(index, x, y, z) once per pass within this distance of the camera (src/game/Arena.js plays
  // flybySound at the listener; PLACEHOLDER: the RTS jump-jet sfx played lower - the RTS has no jet sound)
  flybyDistance: 60,
  flybySound: 'air.flyby',      // data/sounds.json sounds id
  flybyRearm: 120,              // m: farther than this again = the next pass may call it again
  castShadow: true,             // only when the graphics settings cast map shadows (Graphics.mapShadowsOn)
});

/** HUD of the aircraft: the bracket (round, the vehicles' side colours) and the raid line of the mission HUD */
export const AIRCRAFT_HUD = Object.freeze({
  markerRadius: '50%',          // a round bracket = an aircraft (vehicles: square)
  maxDistance: 600,             // m: farther aircraft get no bracket (vehicles: VEHICLE_HUD.maxDistance)
  raidClass: 'smc-mission-raid',
});

/**
 * [C97 follow-up] Radar / sonar contacts of the cockpit (InstrumentPainter drawRadarDisc, GlassHud* sonars): an aircraft is
 * a triangle pointing up (mechs dots / the profile's shape, ground vehicles squares / the profile's shape); a neutral
 * side's mech or vehicle (sides.js mech.neutral, campaign civilians / gangs) gets the neutral colour in every profile
 * (before: own-side colour for vehicles, enemy colour for mechs). HudCombat brackets of neutral mechs take
 * VEHICLE_HUD.colors.neutral (as neutral vehicles).
 */
export const CONTACT_HUD = Object.freeze({
  // neutral contacts: light grey - not yellow, the Mars glass shows enemies in hazard yellow (COCKPIT_GLASS_MARS.target)
  neutral: '#c4c8cc',
  airSize: 1.5,                // aircraft triangle: half height x this x the mech dot
});
