// STEEL MEN: Crew - ground vehicles of the RTS in campaign missions (block C95, campaign K6). Pure simulation: deterministic
// (no rng of its own - the shots' spread rolls sim.rng in fixed order), no allocation per tick, no three.js / DOM. Imports
// nothing outside src/sim. Only campaign missions with vehicle groups have vehicles (sim.vehicles = null everywhere else:
// every other mode, its hash and its events stay exactly as before).
//
//   createVehicles(sim, balance)   ArenaSim constructor: sim.vehicles = { list, types, rules } from match.campaign.vehicles
//   resetVehicles(sim)             round start (before resetCampaign, which hides the groups spawned by a trigger)
//   stepVehicles(sim, dt)          every tick after the mech bodies: AI (escort / attack / patrol / guard), drive, turret, fire
//   damageVehicle(sim, v, ...)     a hit (ArenaSim.resolveHit, SURFACE_VEHICLE), vehicleSplash (projectile splash)
//   spawnVehicle(sim, v)           campaign spawn action (campaign.js): from offstage onto its point
//   hashVehicles(sim, add)         state hash part
//
// A vehicle (sim.vehicles.list[i]) - the fields MechBrain / sides.js / campaign.js read share the mechs' names:
//   { index, group, def (the prepared type: def.aimY, radius ...), team, neutral, invulnerable (protected), offstage, alive,
//     hp, x, z, y (ground under it), prevX, prevZ, yaw (0 = facing -Z), prevYaw, turretYaw (world), prevTurretYaw, speed,
//     alt 0, cloaked false, behavior (BEHAVIOR), route (plan route points or null), routeIndex, hold (HOLD: why it stands),
//     targetKind (TARGET_KIND) + target (mech / vehicle index), ... }
// Hit zones (raycast.js testVehicles): 0 = hull box (turns with yaw), 1 = turret box (turns with turretYaw around its pivot).
// Frames: local x = right, z = BACK (forward is -z, as the mech parts); the RTS model faces +Z, the view turns it by PI.
//
// [C124] Steelfront tank waves (match.steelfront; data balance.steelfront.waves = data/steelfront.json waves):
//   createWaveVehicles(sim, balance)  ArenaSim constructor: sim.vehicles = a POOL (2 x maxAlivePerTeam, split per team and
//                                     role; every slot keeps its type, faction model and team for the whole match) + waves
//   stepWaves (inside stepVehicles)   every `interval` s (first after firstDelay) a wave on every lane of both teams at once;
//                                     its units leave the lane start one by one when it is free (columnSpacing)
//   BEHAVIOR.LANE                     drive the lane's points to the enemy end; target = the NEAREST enemy (mech, tank,
//                                     structure - a protected main building skipped) in sight with a free line; stop and
//                                     fire in range; on along the lane when it is gone; stand at the lane's end
//   waveFront / laneProgress / nextWaveSeconds / mirrorVehicles   bots, HUD, network mirror
// A wave unit's shot at a structure: ArenaSim.onProjectileHit -> steelfront.js unitHitStructure (x unitDamageShare); the
// shot is marked by its weapon (p.fx.sfUnit). A destroyed wave unit pays money (steelfront.js awardKill KILL.UNIT).
// The campaign path is untouched: everything new is behind sim.vehicles.waves / BEHAVIOR.LANE / sim.steelfront.

import { EV, SURFACE } from './events.js';
import { VEHICLE_LOCK } from './monsterRef.js';   // the vehicles' target reference (leaf module)
import { WEAPON_KIND, TEAM } from './world.js';
import { damageKindOf } from './abilities.js';
import { castSegment } from './raycast.js';
import { segmentAabb, pushCircleOutOfCircle } from './collision.js';
import { gatherSegment, pushOutOfObstacles } from './obstacleGrid.js';   // [C138 QA] broadphase of the static obstacles
import { DEG_TO_RAD, angleDiff, approach, approachAngle, clamp, clampAngleAround, lerp, lerpAngle, wrapAngle, yawOf } from './math.js';
import { mayTarget } from './sides.js';
import { hiddenFrom } from './activeAbilities.js';
import { groundAt } from './barriers.js';
import { playerX, playerZ, playerDown } from './onFoot.js';   // [C94] where the player is (on foot or mech 0)
import { collideBody } from './mech.js';   // [C140] a mech pushed by a wave unit is put back out of the world
// [C97] aircraft = vehicles with `air` in the same list (flight, bombs, fall: aircraft.js)
import { aircraftRules, prepareAircraftType, initAircraft, placeAircraft, stepAircraft, stepFalling, shotDown, hashAircraft }
  from './aircraft.js';
// [C124] Steelfront: structures as targets, money for a destroyed wave unit, the range caps of the mode
import { SF_KIND, SF_TEAMS, armCap } from './steelfrontWorld.js';
import { awardKill, KILL, coreExposed } from './steelfront.js';
import { noteVehicleHit } from './steelfrontAssist.js';   // [C148 r2] Steelfront assists (leaf module)

/** Short names of events.js SURFACE.VEHICLE and EV.VEHICLE_* (the fields are documented there) */
export const SURFACE_VEHICLE = SURFACE.VEHICLE;
export const VEHICLE_EV = Object.freeze({ FIRE: EV.VEHICLE_FIRE, HIT: EV.VEHICLE_HIT, DESTROYED: EV.VEHICLE_DESTROYED, SPAWN: EV.VEHICLE_SPAWN });
/** Behaviour of a vehicle (script group `behavior`; [C124] LANE = a Steelfront wave unit, never from a script) */
export const BEHAVIOR = Object.freeze({ ESCORT: 0, ATTACK: 1, PATROL: 2, GUARD: 3, LANE: 4 });
export const BEHAVIOR_IDS = Object.freeze({ escort: BEHAVIOR.ESCORT, attack: BEHAVIOR.ATTACK, patrol: BEHAVIOR.PATROL, guard: BEHAVIOR.GUARD });
/** Why a vehicle stands (v.hold; tests, HUD) */
export const HOLD = Object.freeze({ NONE: 0, THREAT: 1, LEASH: 2, GAP: 3, ARRIVED: 4, FIRING: 5, HOME: 6, NO_ROUTE: 7 });
/** v.targetKind ([C124] STRUCTURE = a Steelfront structure, target = its index in sim.steelfront.list) */
export const TARGET_KIND = Object.freeze({ NONE: 0, MECH: 1, VEHICLE: 2, STRUCTURE: 3 });
/**
 * Target reference of a vehicle (MechBrain target, the player's lockTarget, a missile's homing target): VEHICLE_REF +
 * vehicle index (mech targets stay their index) = monsterRef.js VEHICLE_LOCK
 */
export const VEHICLE_REF = VEHICLE_LOCK;

const EPS = 1e-6;
const HULL = 0, TURRET = 1;   // hit zones
const BIG = 1e9;

// ---------------------------------------------------------------------------------------------------------------- data

/** The cleaned vehicle rules of balance.vehicles.rules (defaults when a number is missing / bad) */
export function vehicleRules(r) {
  const num = (v, d, lo = 0, hi = Infinity) => (Number.isFinite(v) && v >= lo && v <= hi ? v : d);
  return {
    turretTurnRate: num(r?.turretTurnRateDeg, 90, 1, 3600) * DEG_TO_RAD,
    hitscanSpeed: num(r?.hitscanSpeed, 420, 1),
    missileTurnRate: num(r?.missileTurnRateDeg, 85, 0, 3600) * DEG_TO_RAD,
    burstInterval: num(r?.burstInterval, 0.2, 0, 10),
    splashFactor: num(r?.splashFactor, 0.5, 0, 10),
    splashEdgeFactor: num(r?.splashEdgeFactor, 0.4, 0, 1),
    aimHeightShare: num(r?.aimHeightShare, 0.6, 0, 1),
    thinkSeconds: num(r?.thinkSeconds, 0.3, 0.02, 10),
    escortThreatRange: num(r?.escortThreatRange, 70),
    escortLeash: num(r?.escortLeash, 75),
    escortGap: num(r?.escortGap, 16),
    arriveDistance: num(r?.arriveDistance, 4, 0.1),
    attackRangeShare: num(r?.attackRangeShare, 0.7, 0.05, 1),
    guardReturn: num(r?.guardReturn, 8, 0.1),
    leadShare: num(r?.leadShare, 0.6, 0, 2),
    feelerSeconds: num(r?.feelerSeconds, 1.5),
    feelerMin: num(r?.feelerMin, 8),
    feelerSteps: Math.floor(num(r?.feelerSteps, 6, 0, 32)),
    feelerStep: num(r?.feelerStepDeg, 20, 1, 90) * DEG_TO_RAD,
    turnInPlace: num(r?.turnInPlaceDeg, 60, 1, 180) * DEG_TO_RAD,
    stuckSeconds: num(r?.stuckSeconds, 2.5, 0.1),
    stuckDistance: num(r?.stuckDistance, 1.5),
    mechTargetDistanceShare: num(r?.mechTargetDistanceShare, 1.3, 0.1, 100),
    armorScale: num(r?.armorScale, 100, 1),
    wreckSeconds: num(r?.wreckSeconds, 25),
    minRangeBackoff: num(r?.minRangeBackoff, 1.3, 1, 5),   // [C95 QA] a target inside minRange: back off to this x minRange
  };
}

/** One weapon of a vehicle type (balance.vehicles.types.<id>.weapons[i]) -> the object ArenaSim.fireProjectile reads */
export function prepareWeapon(w, R) {
  const missile = w.type === 'missile';
  const hitscan = !(w.speed > 0);
  const speed = hitscan ? R.hitscanSpeed : w.speed;
  const range = Number.isFinite(w.range) && w.range > 0 ? w.range : 0;
  return {
    id: w.id, rtsId: w.id,                 // the view's RTS effect (WeaponFxMap.rtsIdOf)
    type: missile ? 'missile' : 'projectile',
    kind: missile ? WEAPON_KIND.missile : WEAPON_KIND.projectile,
    damage: Number.isFinite(w.damage) ? w.damage : 0,
    damageKind: damageKindOf(w.damageKind),
    interval: Number.isFinite(w.interval) && w.interval > 0 ? w.interval : 1,
    burst: Number.isInteger(w.burst) && w.burst > 1 ? w.burst : 1,
    projectileSpeed: speed,
    life: range > 0 ? range / speed : 1,
    spread: (Number.isFinite(w.spreadDeg) ? w.spreadDeg : 0) * DEG_TO_RAD,
    range,
    minRange: Number.isFinite(w.minRange) && w.minRange > 0 ? w.minRange : 0,
    splash: Number.isFinite(w.splash) && w.splash > 0 ? w.splash : 0,
    homing: missile && w.homing === true,
    air: w.air === true,                   // [C97] may shoot at aircraft
    turnRate: missile && w.homing === true ? R.missileTurnRate : 0,
    halfArc: (Number.isFinite(w.fireArcDeg) && w.fireArcDeg > 0 ? w.fireArcDeg : 360) * 0.5 * DEG_TO_RAD,
  };
}

/**
 * Body of a family for a race (model race of the script faction): bodies.<family> (its base race, e.g. earth) with
 * races.<race>'s hull / turret / muzzle over it, key by key; a race without an entry (e.g. mercury, none) = the base. null = no such family. Setup only.
 */
export function vehicleBody(bodies, family, race) {
  const base = bodies?.[family];
  if (!base) return null;
  const r = typeof race === 'string' ? base.races?.[race] : null;
  if (!r) return base;
  return {
    model: base.model,
    race,                                // [C102] the race's own GLB (base.race = the base body's GLB)
    hull: r.hull ?? base.hull,
    turret: r.turret !== undefined ? r.turret : base.turret,
    muzzle: r.muzzle !== undefined ? r.muzzle : base.muzzle,
  };
}

/** Collision circle radius (m) of a vehicle type t (balance.vehicles.types.<id>) with its body of `race`; 0 = no known body */
export function vehicleRadius(t, bodies, race = null) {
  const h = vehicleBody(bodies, t?.body, race)?.hull;
  if (!h) return 0;
  return Math.max(h.hw, (h.z1 - h.z0) / 2) * (Number.isFinite(t.scale) && t.scale > 0 ? t.scale : 1);
}

/**
 * A vehicle type of balance.vehicles.types (+ its body of `race`, vehicleBody) in metres, radians and local boxes;
 * throws on a broken type
 */
export function prepareVehicleType(id, t0, bodies, R, race = null) {
  // [C133] types.<id>.races.<race> = the RTS byRace changes of that model race (weapons, chassis), laid over key by key
  const over = typeof race === 'string' && t0?.races && typeof t0.races[race] === 'object' ? t0.races[race] : null;
  const t = over ? { ...t0, ...over } : t0;
  const body = vehicleBody(bodies, t?.body, race);
  if (!t || !body?.hull) throw new Error(`balance: vehicle "${id}" without a known body "${t?.body}"`);
  const s = Number.isFinite(t.scale) && t.scale > 0 ? t.scale : 1;
  const h = body.hull;
  // hull box in the local frame (x right, z back): model +Z = forward = local -z
  const hull = [-h.hw * s, 0, -h.z1 * s, h.hw * s, h.h * s, -h.z0 * s];
  let turret = null;
  let reach = Math.max(h.hw, Math.abs(h.z0), Math.abs(h.z1)) * s;
  if (body.turret) {
    const u = body.turret;
    const m = body.muzzle ?? { y: (u.y0 + u.y1) / 2, fwd: u.z1 };
    turret = {
      pivot: -u.pivotZ * s,                                       // local z of the turning axis
      box: [-u.hw * s, Math.max(0, u.y0 * s), -u.z1 * s, u.hw * s, u.y1 * s, -u.z0 * s],   // in the turret frame
      muzzleY: m.y * s,
      muzzleFwd: m.fwd * s,
    };
    reach = Math.max(reach, Math.abs(u.pivotZ * s) + Math.max(Math.abs(u.z0), Math.abs(u.z1)) * s + u.hw * s);
  }
  const armor = t.armor ?? {};
  const aScale = R.armorScale;
  const taken = (a) => aScale / (aScale + (Number.isFinite(a) && a > 0 ? a : 0));
  const top = Math.max(hull[4], turret ? turret.box[4] : 0);
  return {
    id,
    rts: t.rts ?? id,
    body: t.body,
    // [C102] the GLB the view draws: manifest id (data/rts/glbModels.json units) and race (read by the view only)
    model: typeof body.model === 'string' ? body.model : null,
    modelRace: typeof body.race === 'string' ? body.race : null,
    scale: s,
    hp: Number.isFinite(t.hp) && t.hp > 0 ? t.hp : 1,
    taken: [taken(armor.physical), taken(armor.energy)],         // x damage per DAMAGE_KIND (physical, energy)
    speed: Number.isFinite(t.speed) && t.speed > 0 ? t.speed : 0,
    accel: Number.isFinite(t.accel) && t.accel > 0 ? t.accel : 1,
    turnRate: (Number.isFinite(t.turnRateDeg) ? t.turnRateDeg : 60) * DEG_TO_RAD,
    turretTurnRate: Number.isFinite(t.turretTurnRateDeg) ? t.turretTurnRateDeg * DEG_TO_RAD : R.turretTurnRate,
    // [C133] RTS turret.yawLimit: the turret stays within this of the hull's front (0 = turns all round)
    turretYawLimit: Number.isFinite(t.turretYawLimitDeg) && t.turretYawLimitDeg > 0 ? t.turretYawLimitDeg * DEG_TO_RAD : 0,
    chassis: typeof t.chassis === 'string' ? t.chassis : null,   // [C133] RTS mobility.chassis (tracks / wheels; view only)
    sight: Number.isFinite(t.sight) && t.sight > 0 ? t.sight : 100,
    hover: t.hover === true,
    radius: vehicleRadius(t, bodies, race),                     // collision circle (m)
    bound: reach,                                               // every hit box lies within this of the centre (raycast)
    height: top,
    aimY: hull[4] * R.aimHeightShare,                           // what shooters aim at (MechBrain reads def.aimY)
    hull,
    turret,
    // a vehicle without a turret fires straight ahead from the hull's front top
    muzzleY: turret ? turret.muzzleY : hull[4],
    muzzleFwd: turret ? turret.muzzleFwd : -hull[2],
    weapons: (Array.isArray(t.weapons) ? t.weapons : []).map((w) => prepareWeapon(w, R)),
    air: false,
    antiAir: Array.isArray(t.weapons) && t.weapons.some((w) => w.air === true),   // [C97] may shoot at aircraft (data `air`)
  };
}

// ---------------------------------------------------------------------------------------------------------------- setup

/** A new vehicle of plan unit u (plan.vehicles[i]) */
function createVehicle(index, u, def, plan) {
  const n = def.weapons.length;
  const route = u.route >= 0 ? plan.routes[u.route].points : null;
  const v = {
    index, def,
    group: u.group,
    team: u.team,
    neutral: u.neutral === true,
    invulnerable: u.protected === true,
    damageOut: plan.groups[u.group]?.damageOut ?? 1,   // [C99] x its shots' damage (fireWeapon)
    ai: u.ai !== false,
    behavior: u.behavior,
    route,
    routeId: u.route,
    speedCap: u.speed > 0 ? Math.min(u.speed, def.speed) : def.speed,
    maxHp: def.hp * (u.hpScale > 0 ? u.hpScale : 1),
    spawn: { x: u.x, z: u.z, yaw: u.yawDeg * DEG_TO_RAD },
    faction: u.faction,       // view only (model race)
    offstage: false,
    alive: true,
    hp: 0,
    x: u.x, z: u.z, y: 0, prevX: u.x, prevZ: u.z,
    yaw: 0, prevYaw: 0, turretYaw: 0, prevTurretYaw: 0,
    speed: 0,
    alt: 0, cloaked: false, revealed: false,   // as a mech for MechBrain / hiddenFrom (vehicles never jump nor cloak)
    routeIndex: 0, routeDir: 1,
    hold: HOLD.NONE,
    targetKind: TARGET_KIND.NONE, target: -1,
    thinkTimer: 0,
    cooldown: new Float64Array(n),
    burstLeft: new Int8Array(n),
    burstTimer: new Float64Array(n),
    prefer: 1,                 // feelers: which side is tried first (+1 left)
    stuckTimer: 0, stuckX: u.x, stuckZ: u.z,
    hitTick: -1, deathTick: -1, lastHitBy: -1,
    odometer: 0,               // m driven (view: track / wheel motion)
    spawnTick: -1,             // [C95 QA] tick it came into play (round start / spawn action); -1 = waiting offstage
    air: false,                // [C97] an aircraft (aircraft.js initAircraft adds its fields)
    prevY: 0,                  // [C97] y of the last tick (view: an aircraft's height changes)
  };
  if (u.air === true) initAircraft(v, u, plan);
  return v;
}

/** sim.vehicles from match.campaign.vehicles (null = none: the mission has no vehicle unit) */
export function createVehicles(sim, balance) {
  const plan = sim.match.campaign;
  const units = plan?.vehicles ?? [];
  if (units.length === 0) { sim.vehicles = null; return; }
  const data = balance.vehicles ?? {};
  const R = vehicleRules(data.rules);
  const types = {};
  const list = [];
  // [C97] aircraft (plan units with air): balance.aircraft types and rules; a mission without aircraft gets none
  const airData = balance.aircraft ?? {};
  const anyAir = units.some((u) => u.air === true);
  const A = anyAir ? aircraftRules(airData.rules) : null;
  const airWeapon = (w) => prepareWeapon(w, R);
  let airCount = 0;
  for (let i = 0; i < units.length; i++) {   // bounded by the plan (modes.campaign.maxVehicles / maxAircraft)
    const u = units[i];
    const key = `${u.air === true ? 'air:' : ''}${u.type}:${u.faction}`;   // one prepared type per (type, model race): the bodies differ per race
    if (!types[key]) {
      if (u.air === true) {
        if (!Object.hasOwn(airData.types ?? {}, u.type)) throw new Error(`balance: unknown aircraft "${u.type}"`);
        types[key] = prepareAircraftType(u.type, airData.types[u.type], airData.bodies, A, u.faction, airWeapon);
      } else {
        if (!Object.hasOwn(data.types ?? {}, u.type)) throw new Error(`balance: unknown vehicle "${u.type}"`);
        types[key] = prepareVehicleType(u.type, data.types[u.type], data.bodies, R, u.faction);
      }
    }
    if (u.air === true) airCount++;
    list.push(createVehicle(list.length, u, types[key], plan));
  }
  const n = list.length;
  for (let i = 0; i < n; i++) list[i].thinkPhase = R.thinkSeconds * (i / n);   // spread the target choices over the ticks
  sim.vehicles = { list, types, rules: R, sightShare: plan.sightShare ?? 1, mechRadius: sim.rules.mech.radius,
    air: A, airCount };   // [C97] aircraft rules (null = none) and how many units are aircraft
}

/** A vehicle back on its spawn point, whole (reset, spawn) */
function placeVehicle(sim, v) {
  const s = v.spawn;
  v.alive = true;
  v.hp = v.maxHp;
  v.x = v.prevX = s.x;
  v.z = v.prevZ = s.z;
  v.y = groundAt(sim.world.arena, s.x, s.z);
  v.yaw = v.prevYaw = s.yaw;
  v.turretYaw = v.prevTurretYaw = s.yaw;
  v.speed = 0;
  v.routeIndex = 0; v.routeDir = 1;
  v.hold = HOLD.NONE;
  v.targetKind = TARGET_KIND.NONE; v.target = -1;
  v.thinkTimer = v.thinkPhase;
  v.cooldown.fill(0); v.burstLeft.fill(0); v.burstTimer.fill(0);
  // the first shot after a reaction time of one think step (no shot on the spawn tick)
  for (let k = 0; k < v.cooldown.length; k++) v.cooldown[k] = sim.vehicles.rules.thinkSeconds;
  v.prefer = (v.index & 1) === 0 ? 1 : -1;
  v.stuckTimer = 0; v.stuckX = s.x; v.stuckZ = s.z;
  v.hitTick = -1; v.deathTick = -1; v.lastHitBy = -1;
  v.odometer = 0;
  v.spawnTick = sim.tick;
  v.prevY = v.y;
  if (v.air) placeAircraft(sim, v);   // [C97] at cruise height, flying towards its first goal
}

/** Round start (ArenaSim.reset): every vehicle whole on its point (resetCampaign then hides the trigger groups) */
export function resetVehicles(sim) {
  if (sim.vehicles.waves) { resetWaves(sim); return; }   // [C124] Steelfront: every pool slot off the map, timer from the start
  const list = sim.vehicles.list;
  for (let i = 0; i < list.length; i++) {
    const v = list[i];
    v.offstage = false;
    placeVehicle(sim, v);
  }
}

/** Hides a vehicle until its group spawns (resetCampaign) */
export function hideVehicle(v) {
  v.offstage = true;
  v.spawnTick = -1;
  v.alive = false;
  v.deathTick = -1;
  v.speed = 0;
  if (v.air) { v.falling = false; v.left = false; }   // [C97]
}

/** The campaign spawn action: onto its point, whole (VEHICLE_EV.SPAWN) */
export function spawnVehicle(sim, v) {
  v.offstage = false;
  placeVehicle(sim, v);
  sim.events.push(VEHICLE_EV.SPAWN, v.index, 0, 0, v.x, v.y, v.z);
}

// ---------------------------------------------------------------------------------------------------------------- [C124] Steelfront waves

const WAVE_TEAMS = SF_TEAMS;      // teams of the mode (0 / 1)
const MAX_ALIVE_PER_TEAM = 120;   // cap of waves.maxAlivePerTeam: the pool (2 x it) fits the u8 index of the wire (NET_QUANT.sfMaxVehicles 255)
const MAX_QUEUED_WAVES = 16;      // [C140] cap of waves.maxQueuedWaves (whole columns a lane may owe)
const MECH_SHOVE_DEFAULT = 1;     // [C140] waves.mechShove missing: the tank yields the whole overlap to a mech
const NO_PLAN = Object.freeze({ groups: Object.freeze([]), routes: Object.freeze([]) });   // createVehicle's plan for pool slots
const LANE_START_STEP = 1;        // m between the points tried for a column's start (laneStart, setup)
const LANE_START_MARGIN = 1;      // m of room a column's start keeps from every obstacle / structure beyond the unit's radius
const LANE_YIELD_GAP = 1.5;       // [C124 round 5] m beyond both radii: an own unit ahead this close has the right of way
// [C124 round 6] lane following (laneCarrot): the goal = the lane axis this far ahead of the unit's nearest axis point,
// shortened by LANE_RETURN_SLOPE m per m off the axis (down to LANE_LOOKAHEAD_MIN), so a unit pushed aside heads back to
// the axis at once (13 m off = nearly straight at it) instead of driving parallel into a structure beside the lane
const LANE_LOOKAHEAD = 20;
const LANE_LOOKAHEAD_MIN = 2;
const LANE_RETURN_SLOPE = 1.5;
const LANE_SIDE_OFFSET = 2;       // [C124 round 6] m off the axis beyond which the feelers try the axis side first

const numOr = (v, d, lo = 0, hi = Infinity) => (Number.isFinite(v) && v >= lo && v <= hi ? v : d);

/**
 * A wave unit's type: the RTS type `rts` (balance.vehicles.types) gives only its body, scale, hover and its first weapon's
 * id (the view's effect; [C133] of the model race's own RTS weapons when it has them, e.g. the Mars tankHeavy's heavyRocket);
 * every number comes from the role's stat set (user: the same stats for every faction, shared, not per unit). Setup only.
 */
function waveType(rts, set, race) {
  const w = set.weapon && typeof set.weapon === 'object' ? set.weapon : {};
  const own = rts.races?.[race]?.weapons;
  const ws = Array.isArray(own) ? own : rts.weapons;
  return {
    rts: rts.rts, body: rts.body, scale: rts.scale, hover: rts.hover === true,
    hp: set.hp, armor: set.armor ?? {}, speed: set.speed, accel: set.accel, turnRateDeg: set.turnRateDeg,
    turretTurnRateDeg: set.turretTurnRateDeg, sight: set.sight,
    weapons: [{ ...w, id: ws?.[0]?.id ?? w.id }],
  };
}

/** The mode's range caps on a wave type's prepared weapons (steelfrontWorld.js armCap by weapon type); marks them sfUnit */
function capWaveWeapons(def, ranges) {
  for (const w of def.weapons) {
    const cap = armCap(ranges, w.type, w.range);
    if (w.range > cap) { w.range = cap; w.life = cap / w.projectileSpeed; }
    w.sfUnit = true;   // ArenaSim.onProjectileHit: this shot hurts structures x unitDamageShare (p.fx = this weapon)
  }
}

/** Cumulative length (m) along points from the first one (setup) */
function cumulative(pts) {
  const out = new Float64Array(pts.length);
  for (let i = 1; i < pts.length; i++) out[i] = out[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
  return out;
}

/**
 * [C140] Shrinks a prepared wave type's body by k (waves.unitScale): hit boxes, turret pivot, muzzle, aim point, height,
 * bound. def.scale (the GLB's scale) stays: the view multiplies the model by waves.unitScale itself (contract with C142).
 */
function scaleWaveBody(def, k) {
  if (k === 1) return;
  for (let i = 0; i < def.hull.length; i++) def.hull[i] *= k;
  if (def.turret) {
    def.turret.pivot *= k;
    for (let i = 0; i < def.turret.box.length; i++) def.turret.box[i] *= k;
    def.turret.muzzleY *= k;
    def.turret.muzzleFwd *= k;
  }
  def.muzzleY *= k;
  def.muzzleFwd *= k;
  def.bound *= k;
  def.height *= k;
  def.aimY *= k;
}

/**
 * [C124] Steelfront: sim.vehicles = the wave pool from balance.steelfront.waves (null = no waves section / no composition).
 * [C140] Slots per team and role = columns x the role's count in the column, columns = floor(maxAlivePerTeam / column
 * size) (whole columns only: a wave always starts complete or waits as a whole); a slot keeps its type (the team's
 * faction: waves.byFaction, model race = the faction) for the whole match. Throws on unusable data.
 */
export function createWaveVehicles(sim, balance) {
  const data = balance.steelfront?.waves;
  const SW = sim.world.steelfront;
  if (!data || typeof data !== 'object' || !SW) { sim.vehicles = null; return; }
  const vdata = balance.vehicles ?? {};
  const R = vehicleRules(vdata.rules);
  // the column: role index per position, head first
  const roles = [];
  const order = [];
  for (const c of Array.isArray(data.composition) ? data.composition : []) {
    const role = typeof c?.role === 'string' ? c.role : null;
    const n = Math.floor(numOr(c?.count, 0, 0, 64));
    if (!role || n === 0) continue;
    if (!data[role] || typeof data[role] !== 'object') throw new Error(`steelfront: waves.${role} (stat set) missing`);
    let r = roles.indexOf(role);
    if (r < 0) { r = roles.length; roles.push(role); }
    for (let k = 0; k < n; k++) order.push(r);
  }
  if (order.length === 0) { sim.vehicles = null; return; }
  const byFaction = data.byFaction && typeof data.byFaction === 'object' ? data.byFaction : {};
  const factionIds = Object.keys(byFaction);
  if (factionIds.length === 0) throw new Error('steelfront: waves.byFaction is empty');
  // [C124 round 2] no silent defaults: the timing lives in data/steelfront.json only
  for (const key of ['interval', 'firstDelay', 'columnSpacing']) {
    if (!Number.isFinite(data[key]) || data[key] < 0) throw new Error(`steelfront: waves.${key} missing or negative`);
  }
  if (!(data.interval > 0)) throw new Error('steelfront: waves.interval must be > 0');
  // [C140] the pool holds whole columns only (before: ceil(maxAlive x the role's share) per role - with every heavy slot
  // taken by the long-lived heavies a column left without its heavy while its lights still fitted)
  const columns = Math.floor(numOr(data.maxAlivePerTeam, MAX_ALIVE_PER_TEAM, 1, MAX_ALIVE_PER_TEAM) / order.length);
  if (columns < SW.lanes.length) throw new Error(`steelfront: waves.maxAlivePerTeam < one column (${order.length}) per lane`);
  const maxAlive = columns * order.length;
  // [C140] user 2026-12-17 'vozidla ... klidně 0,7x menší': the wave units' size (collision, hit boxes) x unitScale
  const unitScale = data.unitScale === undefined ? 1 : data.unitScale;
  if (!Number.isFinite(unitScale) || unitScale <= 0) throw new Error('steelfront: waves.unitScale must be > 0');
  const mechShove = clamp(numOr(data.mechShove, MECH_SHOVE_DEFAULT, 0, 1), 0, 1);
  // the column drives at its slowest unit's speed (it stays together)
  let columnSpeed = Infinity;
  for (const role of roles) columnSpeed = Math.min(columnSpeed, numOr(data[role].speed, Infinity, EPS));
  const roleCount = roles.map((_, r) => order.filter((o) => o === r).length);
  const types = {};
  const list = [];
  const slotStart = new Int32Array(WAVE_TEAMS * roles.length);
  const slotCount = new Int32Array(WAVE_TEAMS * roles.length);
  for (let t = 0; t < WAVE_TEAMS; t++) {
    const f = SW.factions[t];
    const faction = typeof f === 'string' && Object.hasOwn(byFaction, f) ? f : factionIds[0];
    for (let r = 0; r < roles.length; r++) {
      const role = roles[r];
      const typeId = byFaction[faction]?.[role];
      if (!Object.hasOwn(vdata.types ?? {}, typeId)) throw new Error(`steelfront: waves.byFaction.${faction}.${role} = unknown vehicle "${typeId}"`);
      const key = `wave:${role}:${typeId}:${faction}`;   // one prepared type per (role, type, model race)
      if (!types[key]) {
        const def = prepareVehicleType(typeId, waveType(vdata.types[typeId], data[role], faction), vdata.bodies, R, faction);
        capWaveWeapons(def, SW.ranges);
        // [C124 round 2] the collision circle from the role's set too: the bodies differ (Earth's light car 4.7 m, the
        // others 6-7 m) and a bigger circle did not fit gaps the other team drove through (QA: team 1 stuck)
        const rad = data[role].radius;
        if (!Number.isFinite(rad) || rad <= 0) throw new Error(`steelfront: waves.${role}.radius missing`);
        def.radius = rad * unitScale;   // [C140]
        scaleWaveBody(def, unitScale);  // [C140]
        def.role = r;
        types[key] = def;
      }
      const k = t * roles.length + r;
      slotStart[k] = list.length;
      slotCount[k] = columns * roleCount[r];   // [C140] whole columns
      const u = { group: -1, team: t, neutral: false, protected: false, ai: true, behavior: BEHAVIOR.LANE, route: -1,
        speed: columnSpeed, hpScale: 1, x: 0, z: 0, yawDeg: 0, faction, air: false };
      for (let s = 0; s < slotCount[k]; s++) {
        const v = createVehicle(list.length, u, types[key], NO_PLAN);
        v.role = r;
        v.lane = -1;
        v.chased = false;   // [C124 round 2] had a target since it last drove the lane (resumeLane)
        list.push(v);
      }
    }
  }
  const n = list.length;
  for (let i = 0; i < n; i++) list[i].thinkPhase = R.thinkSeconds * (i / n);   // spread the target choices over the ticks
  const lanes = SW.lanes.map((l) => {
    const back = l.points.slice().reverse();   // team 1 drives the lane from its last point
    return { route: [l.points, back], cum: [cumulative(l.points), cumulative(back)] };
  });
  const keys = WAVE_TEAMS * lanes.length;
  // [C124 round 2] each column starts at the first clear point of its lane (room for the biggest role)
  let rMax = 0;
  for (const key in types) rMax = Math.max(rMax, types[key].radius);
  const start = new Float64Array(keys * 2);
  const startIndex = new Int32Array(keys);
  const at = [0, 0, 1];
  for (let t = 0; t < WAVE_TEAMS; t++) {
    for (let l = 0; l < lanes.length; l++) {
      laneStart(sim, lanes[l].route[t], lanes[l].cum[t], rMax, at);
      const k = t * lanes.length + l;
      start[2 * k] = at[0]; start[2 * k + 1] = at[1]; startIndex[k] = at[2];
    }
  }
  const waves = {
    interval: data.interval,
    firstDelay: data.firstDelay,
    spacing: data.columnSpacing,
    start, startIndex,                // per (team, lane): the column's start x, z and the route point ahead of it
    // [C140] whole columns (waves) a lane may owe at most; beyond it the NEW column is dropped whole (never a part)
    maxQueuedWaves: Math.floor(numOr(data.maxQueuedWaves, 2, 1, MAX_QUEUED_WAVES)),
    maxAlive,                         // [C140] living units of a team at most = columns x column size (the pool)
    unitScale,                        // [C140] size of the wave units (the view scales the model by it: contract C142)
    mechShove,                        // [C140] share of a mech / tank overlap the tank yields (pushMechsOut)
    roles,
    roleCount: Int32Array.from(roleCount),   // [C140] units of each role in one column
    order: Int8Array.from(order),
    lanes,
    slotStart, slotCount,
    timer: 0,                         // s until the next wave
    count: 0,                         // waves started this round
    owed: new Int32Array(keys),       // [C140] per (team, lane): whole columns owed, not begun yet (no slot reserved)
    pending: new Int32Array(keys),    // per (team, lane): units of the begun column still to leave the lane start
    next: new Int32Array(keys),       // ... column position of the next one (order index; 0 when a column begins)
    reserved: new Int32Array(WAVE_TEAMS * roles.length),   // [C140] per (team, role): free slots promised to begun columns
    mapA: new Int16Array(n), mapB: new Int16Array(n),   // network mirror scratch (mirrorVehicles; not state)
  };
  sim.vehicles = { list, types, rules: R, sightShare: 1, mechRadius: sim.rules.mech.radius, air: null, airCount: 0, waves };
}

/** Round start: every pool slot off the map, nothing owed, the first wave after firstDelay */
function resetWaves(sim) {
  const V = sim.vehicles;
  const W = V.waves;
  for (let i = 0; i < V.list.length; i++) {
    const v = V.list[i];
    hideVehicle(v);
    v.hp = 0;
    v.x = v.prevX = 0; v.z = v.prevZ = 0; v.y = v.prevY = 0;
    v.yaw = v.prevYaw = 0; v.turretYaw = v.prevTurretYaw = 0;
    v.lane = -1; v.route = null; v.routeIndex = 0; v.chased = false;
    v.hold = HOLD.NONE;
    v.targetKind = TARGET_KIND.NONE; v.target = -1;
    v.thinkTimer = v.thinkPhase;
    v.cooldown.fill(0); v.burstLeft.fill(0); v.burstTimer.fill(0);
    v.stuckTimer = 0; v.hitTick = -1; v.lastHitBy = -1;
  }
  W.timer = W.firstDelay;
  W.count = 0;
  W.owed.fill(0);
  W.pending.fill(0);
  W.next.fill(0);
  W.reserved.fill(0);
}

/** The free pool slot of (team t, role): never used first, else the one destroyed longest ago; null = the team is full */
function freeSlot(sim, W, t, role) {
  const list = sim.vehicles.list;
  const k = t * W.roles.length + role;
  const a = W.slotStart[k], e = a + W.slotCount[k];
  let best = null;
  for (let i = a; i < e; i++) {
    const v = list[i];
    if (!v.alive && (best === null || v.deathTick < best.deathTick)) best = v;
  }
  return best;
}

/** [C140] Can team t begin a whole column: for every role its free slots less those promised to begun columns >= the role's count */
function columnFits(sim, W, t) {
  const list = sim.vehicles.list;
  const nr = W.roles.length;
  for (let r = 0; r < nr; r++) {
    const k = t * nr + r;
    let free = 0;
    for (let i = W.slotStart[k], e = W.slotStart[k] + W.slotCount[k]; i < e; i++) if (!list[i].alive) free++;
    if (free - W.reserved[k] < W.roleCount[r]) return false;
  }
  return true;
}

/** Is a lane start (x, z) free for a unit of radius r: no living ground vehicle within max(spacing, r + its radius) */
function startFree(sim, x, z, r, spacing) {
  const list = sim.vehicles.list;
  for (let i = 0; i < list.length; i++) {
    const o = list[i];
    if (!o.alive || o.air) continue;
    const need = Math.max(spacing, r + o.def.radius);
    if ((o.x - x) * (o.x - x) + (o.z - z) * (o.z - z) < need * need) return false;
  }
  return true;
}

/**
 * Unit v of team t leaves lane l's start (W.start: the first clear point along the lane from the team's end, laneStart),
 * facing the next route point (VEHICLE_EV.SPAWN)
 */
function spawnWaveUnit(sim, v, l, t) {
  const W = sim.vehicles.waves;
  const k = t * W.lanes.length + l;
  const pts = W.lanes[l].route[t];
  const i = W.startIndex[k];
  const x = W.start[2 * k], z = W.start[2 * k + 1];
  v.spawn.x = x; v.spawn.z = z; v.spawn.yaw = yawOf(pts[i].x - x, pts[i].z - z);
  v.route = pts;
  v.lane = l;
  v.chased = false;
  v.offstage = false;
  placeVehicle(sim, v);
  v.routeIndex = i;   // the route point ahead of the start
  sim.events.push(VEHICLE_EV.SPAWN, v.index, 0, 0, v.x, v.y, v.z);
}

/** Distance (m) from point (x, z) to box o's footprint (0 inside) */
function boxGap(o, x, z) {
  const dx = Math.max(o.minX - x, 0, x - o.maxX);
  const dz = Math.max(o.minZ - z, 0, z - o.maxZ);
  return Math.sqrt(dx * dx + dz * dz);
}

/**
 * [C124 round 2] Where a lane's column starts (setup): the first point along pts (from the team's end, every
 * LANE_START_STEP m) whose circle of radius r (+ LANE_START_MARGIN) touches no obstacle / structure and lies in the
 * arena; out = [x, z, index of the route point ahead]. None within the lane's first half: its first point.
 */
function laneStart(sim, pts, cum, r, out) {
  const obs = sim.world.arena.obstacles;
  const lim = sim.world.arena.half - r;
  const need = r + LANE_START_MARGIN;
  const stop = cum[cum.length - 1] / 2;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    const len = cum[i] - cum[i - 1];
    for (let s = 0; s < len && cum[i - 1] + s <= stop; s += LANE_START_STEP) {
      const x = a.x + ((b.x - a.x) * s) / len, z = a.z + ((b.z - a.z) * s) / len;
      if (Math.abs(x) > lim || Math.abs(z) > lim) continue;
      let ok = true;
      for (let k = 0; k < obs.length && ok; k++) if (boxGap(obs[k], x, z) < need) ok = false;
      if (ok) { out[0] = x; out[1] = z; out[2] = i; return; }
    }
  }
  out[0] = pts[0].x; out[1] = pts[0].z; out[2] = 1;
}

/**
 * One tick of the waves (stepVehicles, before the units move): the timer owes a whole column on every lane of both teams
 * at once (EV.SF_WAVE). [C140] User 2026-12-17 'vlny ... vždy musí chodit stejně': a lane begins an owed column only
 * when its team has free pool slots for the WHOLE column (they are reserved, W.reserved), so a column is never cut -
 * its units then leave the lane start one by one, head first, when the start is free. A pool still full keeps the
 * column owed (it starts complete as soon as it fits); with maxQueuedWaves already owed the new wave of that lane is dropped whole.
 * Nothing after the match was decided.
 */
function stepWaves(sim, dt) {
  if (sim.winnerTeam >= 0) return;
  const W = sim.vehicles.waves;
  const size = W.order.length;
  const nr = W.roles.length;
  W.timer -= dt;
  if (W.timer <= EPS) {
    W.timer += W.interval;
    W.count++;
    for (let k = 0; k < W.owed.length; k++) if (W.owed[k] < W.maxQueuedWaves) W.owed[k]++;   // full queue: the new wave dropped whole
    sim.events.push(EV.SF_WAVE, W.count, 0, W.interval, 0, 0, 0);
  }
  const nl = W.lanes.length;
  for (let t = 0; t < WAVE_TEAMS; t++) {
    for (let l = 0; l < nl; l++) {
      const k = t * nl + l;
      if (W.pending[k] <= 0) {
        if (W.owed[k] <= 0 || !columnFits(sim, W, t)) continue;
        W.owed[k]--;
        W.pending[k] = size;
        W.next[k] = 0;
        for (let r = 0; r < nr; r++) W.reserved[t * nr + r] += W.roleCount[r];
      }
      const role = W.order[W.next[k]];
      const slot = freeSlot(sim, W, t, role);
      if (!slot) continue;   // only a dev hook (placeWaveUnit) can take a reserved slot: wait for one
      if (!startFree(sim, W.start[2 * k], W.start[2 * k + 1], slot.def.radius, W.spacing)) continue;   // queued behind
      W.next[k]++;
      W.pending[k]--;
      if (W.reserved[t * nr + role] > 0) W.reserved[t * nr + role]--;
      spawnWaveUnit(sim, slot, l, t);
    }
  }
}

/**
 * [C124] Test / dev hook (dev/steelfront-test.js): the free pool slot of (team, role index) enters lane `lane` at its start,
 * then (x, z given) is put there. Returns the unit, null = the team has no free slot of that role. Not used by the game.
 */
export function placeWaveUnit(sim, team, role, lane, x = null, z = null) {
  const W = sim.vehicles?.waves;
  if (!W) return null;
  const v = freeSlot(sim, W, team, role);
  if (!v) return null;
  spawnWaveUnit(sim, v, lane, team);
  if (x !== null && z !== null) {
    v.x = v.prevX = x; v.z = v.prevZ = z;
    v.y = v.prevY = groundAt(sim.world.arena, x, z);
  }
  return v;
}

/** [C124] s until the next wave (HUD), -1 = no waves */
export const nextWaveSeconds = (sim) => (sim.vehicles?.waves ? Math.max(0, sim.vehicles.waves.timer) : -1);

/** [C124] Waves started this round (0 = the first is still to come), -1 = no waves */
export const wavesStarted = (sim) => (sim.vehicles?.waves ? sim.vehicles.waves.count : -1);

/**
 * [C124] How far (m along the lane from team `team`'s end) its foremost living wave unit on lane `lane` is; -1 = none
 * (bots keep with their wave: MechBrain.laneGoal)
 */
export function waveFront(sim, team, lane) {
  const W = sim.vehicles?.waves;
  const L = W ? W.lanes[lane] : null;
  if (!L) return -1;
  const pts = L.route[team], cum = L.cum[team];
  const list = sim.vehicles.list;
  let front = -1;
  for (let i = 0; i < list.length; i++) {
    const v = list[i];
    if (!v.alive || v.team !== team || v.lane !== lane) continue;
    const k = clamp(v.routeIndex, 0, pts.length - 1);
    const p = Math.max(0, cum[k] - Math.hypot(pts[k].x - v.x, pts[k].z - v.z));
    if (p > front) front = p;
  }
  return front;
}

/** [C124] Where (x, z) projects onto lane `lane` seen from team `team`'s end: m along it (nearest leg); -1 = no waves */
export function laneProgress(sim, team, lane, x, z) {
  const W = sim.vehicles?.waves;
  const L = W ? W.lanes[lane] : null;
  if (!L) return -1;
  return laneNearest(L.route[team], L.cum[team], x, z);
}

// [C124 round 6] laneNearest's result besides the returned progress: the nearest axis point and its squared distance
const _near = { x: 0, z: 0, d2: 0 };

/** Nearest point of polyline pts (cum = cumulative lengths) to (x, z): returns m along it; _near = the point, d2 */
function laneNearest(pts, cum, x, z) {
  let best = BIG, at = 0;
  for (let i = 1; i < pts.length; i++) {
    const ax = pts[i - 1].x, az = pts[i - 1].z;
    const sx = pts[i].x - ax, sz = pts[i].z - az;
    const len2 = sx * sx + sz * sz;
    const s = len2 > EPS ? clamp(((x - ax) * sx + (z - az) * sz) / len2, 0, 1) : 0;
    const dx = ax + sx * s - x, dz = az + sz * s - z;
    const d = dx * dx + dz * dz;
    if (d < best) { best = d; at = cum[i - 1] + s * Math.sqrt(len2); _near.x = ax + sx * s; _near.z = az + sz * s; }
  }
  _near.d2 = best;
  return at;
}

/**
 * [C124 round 6] Goal of a wave unit driving its lane (into g): the lane axis LANE_LOOKAHEAD ahead of the unit's nearest
 * axis point, less LANE_RETURN_SLOPE per m off the axis. g.ax / g.az = that nearest axis point, g.off = m off the axis
 * (drive: the feelers try the axis side first). QA: a heavy tank 13 m off the mid lane, driving parallel to the axis at
 * the far route point, slid along its own tower b_mid_t2 into the pocket between the tower and the lane wall (7.6 m gap
 * for a 9.6 m hull) and stood there 140 s. Towers stand beside the axis, so the axis side of every structure is free.
 */
function laneCarrot(sim, v, g) {
  const L = sim.vehicles.waves.lanes[v.lane];
  const pts = L.route[v.team], cum = L.cum[v.team];
  const at = laneNearest(pts, cum, v.x, v.z);
  const off = Math.sqrt(_near.d2);
  const s = at + clamp(LANE_LOOKAHEAD - off * LANE_RETURN_SLOPE, LANE_LOOKAHEAD_MIN, LANE_LOOKAHEAD);
  let i = 1;
  while (i < pts.length - 1 && cum[i] < s) i++;
  const a = pts[i - 1], b = pts[i];
  const len = cum[i] - cum[i - 1];
  const k = len > EPS ? clamp((s - cum[i - 1]) / len, 0, 1) : 1;
  g.x = a.x + (b.x - a.x) * k;
  g.z = a.z + (b.z - a.z) * k;
  g.ax = _near.x; g.az = _near.z; g.off = off;
}

/**
 * [C124 round 2] A wave unit lost its target after a chase: its route point = the first one farther along the lane than
 * where it stands now (+ arriveDistance), so it never drives back to a point it passed or skipped while chasing
 */
function resumeLane(sim, v, R) {
  if (v.lane < 0 || !v.route) return;
  const cum = sim.vehicles.waves.lanes[v.lane].cum[v.team];
  const at = laneProgress(sim, v.team, v.lane, v.x, v.z) + R.arriveDistance;
  let i = 1;
  while (i < cum.length - 1 && cum[i] <= at) i++;
  if (i > v.routeIndex) v.routeIndex = i;
}

/**
 * [C124 round 5] Right of way on a lane: wave unit v (driving its lane, no target) waits (HOLD.GAP) while an own living
 * unit of the same lane touches its front - centre distance < both radii + LANE_YIELD_GAP, in front of v's hull - and
 * is farther along the lane (equal: the lower index). The foremost unit never yields, so a column cannot lock itself;
 * nothing pushes into a tank ahead any more.
 */
function laneYield(sim, v) {
  const list = sim.vehicles.list;
  const fx = -Math.sin(v.yaw), fz = -Math.cos(v.yaw);
  let mine = -1;
  for (let i = 0; i < list.length; i++) {
    const o = list[i];
    if (o === v || !o.alive || o.team !== v.team || o.lane !== v.lane) continue;
    const dx = o.x - v.x, dz = o.z - v.z;
    if (dx * fx + dz * fz <= 0) continue;   // behind or beside
    const reach = v.def.radius + o.def.radius + LANE_YIELD_GAP;
    if (dx * dx + dz * dz >= reach * reach) continue;
    if (mine < 0) mine = laneProgress(sim, v.team, v.lane, v.x, v.z);
    const theirs = laneProgress(sim, o.team, o.lane, o.x, o.z);
    if (theirs > mine + EPS || (Math.abs(theirs - mine) <= EPS && o.index < v.index)) return true;
  }
  return false;
}

/**
 * [C124] Network mirror (NetMirror): the pool from two decoded vehicle sections (protocol.js readSteelfront `veh`) around
 * the render clock, b = the later one, alpha = the share between them (a = null: b alone). Pose interpolated like the
 * mechs (a unit alive in both), HP / alive / wreck from b; a unit missing from b = off the map, or a wreck where it was
 * last seen. prev* = one tick back along the motion (the view's wheels / tracks move). No allocation.
 */
export function mirrorVehicles(sim, a, b, alpha) {
  const V = sim.vehicles;
  const W = V ? V.waves : null;
  if (!W || !b || !b.present) return;
  const ma = W.mapA, mb = W.mapB;
  ma.fill(-1); mb.fill(-1);
  for (let k = 0; k < b.n; k++) if (b.index[k] < mb.length) mb[b.index[k]] = k;
  const useA = a && a.present && a !== b && b.tick > a.tick;
  if (useA) for (let k = 0; k < a.n; k++) if (a.index[k] < ma.length) ma[a.index[k]] = k;
  W.timer = b.timer;
  W.count = b.count;
  const span = useA ? b.tick - a.tick : 1;
  const arena = sim.world.arena;
  const list = V.list;
  for (let i = 0; i < list.length; i++) {
    const v = list[i];
    const kb = mb[i];
    if (kb < 0) {
      if (v.alive) { v.alive = false; v.deathTick = b.tick; }   // its last record was missed: a wreck where it was
      if (v.deathTick < 0) v.offstage = true;
      v.speed = 0;
      v.prevX = v.x; v.prevZ = v.z; v.prevYaw = v.yaw; v.prevTurretYaw = v.turretYaw; v.prevY = v.y;
      continue;
    }
    const alive = b.alive[kb] === 1;
    if (alive && !v.alive) { v.alive = true; v.deathTick = -1; v.spawnTick = b.tick; v.hitTick = -1; }   // (re)spawned
    else if (!alive && (v.alive || v.deathTick < 0)) { v.alive = false; v.deathTick = b.tick; }
    v.offstage = false;
    let x = b.x[kb], z = b.z[kb], yaw = b.yaw[kb], ty = b.turretYaw[kb];
    let vx = 0, vz = 0;
    const ka = useA ? ma[i] : -1;
    if (ka >= 0 && alive && a.alive[ka] === 1) {
      vx = (x - a.x[ka]) / span; vz = (z - a.z[ka]) / span;   // m per tick
      x = lerp(a.x[ka], x, alpha); z = lerp(a.z[ka], z, alpha);
      yaw = lerpAngle(a.yaw[ka], yaw, alpha); ty = lerpAngle(a.turretYaw[ka], ty, alpha);
    }
    if (alive && b.hp[kb] < v.hp) v.hitTick = b.tick;
    v.hp = b.hp[kb];
    v.x = x; v.z = z; v.yaw = yaw; v.turretYaw = ty;
    v.y = groundAt(arena, x, z);
    v.prevX = x - vx; v.prevZ = z - vz; v.prevYaw = yaw; v.prevTurretYaw = ty; v.prevY = v.y;
    v.speed = Math.hypot(vx, vz) * sim.hz;
  }
}

// ---------------------------------------------------------------------------------------------------------------- targets

/** Can vehicle v shoot at / be stopped by body o (a mech or a vehicle): alive, in play, another side, not protected */
function hostileBody(v, o) {
  if (o.air === true && !v.def.antiAir) return false;   // [C97] an aircraft only for a weapon that may shoot at aircraft
  return o.alive && !o.offstage && o.team !== v.team && mayTarget(v, o) && !hiddenFrom(o, v.team);
}

/**
 * [C124] May wave unit v shoot Steelfront structure s: standing, the other team, a main building only once a generator of
 * its team fell (a protected one is skipped)
 */
function hostileStructure(sim, v, s) {
  return s.alive && s.team !== v.team && (s.kind !== SF_KIND.CORE || coreExposed(sim, s.team));
}

/** Aim height of a body (mech: its def.aimY over the ground + its height; vehicle: its aimY over its ground) */
function aimHeight(sim, o, kind) {
  if (kind === TARGET_KIND.STRUCTURE) return groundAt(sim.world.arena, o.x, o.z) + o.def.aimY;   // [C124] hitHeight
  return kind === TARGET_KIND.MECH ? o.def.aimY + groundAt(sim.world.arena, o.x, o.z) + o.alt : o.y + o.def.aimY;
}

const bodyOf = (sim, kind, i) => (kind === TARGET_KIND.MECH ? sim.mechs[i] : kind === TARGET_KIND.VEHICLE ? sim.vehicles.list[i]
  : kind === TARGET_KIND.STRUCTURE ? sim.steelfront.list[i] : null);

/** Is target body t (of kind) still one vehicle v may shoot */
const targetValid = (sim, v, t, kind) => (kind === TARGET_KIND.STRUCTURE ? hostileStructure(sim, v, t) : hostileBody(v, t));

/** Line of sight from vehicle v's turret to (x, y, z) through the static world */
function sees(sim, v, x, y, z) {
  const ey = v.y + v.def.muzzleY;
  return !castSegment(sim, v.x, ey, v.z, x, y, z, TEAM.NONE, sim.scratchHit);
}

/**
 * [C124] Line of sight from vehicle v's turret to structure s (its box is an obstacle): free, or the first thing the ray
 * meets is that structure's own box (box.sf = its index)
 */
function seesStructure(sim, v, s, y) {
  const h = sim.scratchHit;
  if (!castSegment(sim, v.x, v.y + v.def.muzzleY, v.z, s.x, y, s.z, TEAM.NONE, h)) return true;
  return h.surface === SURFACE.OBSTACLE && sim.world.arena.obstacles[h.index]?.sf === s.index;
}

/** Target choice (every thinkSeconds): the nearest hostile body in sight range and line of sight; none = NONE */
function chooseTarget(sim, v) {
  const range = v.def.sight * sim.vehicles.sightShare;
  let best = BIG;
  let kind = TARGET_KIND.NONE, idx = -1;
  const mechs = sim.mechs;
  for (let i = 0; i < mechs.length; i++) {
    const m = mechs[i];
    if (!hostileBody(v, m)) continue;
    const dx = m.x - v.x, dz = m.z - v.z;
    const d = dx * dx + dz * dz;
    if (d > range * range || d >= best) continue;
    if (!sees(sim, v, m.x, aimHeight(sim, m, TARGET_KIND.MECH), m.z)) continue;
    best = d; kind = TARGET_KIND.MECH; idx = i;
  }
  const list = sim.vehicles.list;
  for (let i = 0; i < list.length; i++) {
    const o = list[i];
    if (o === v || !hostileBody(v, o)) continue;
    const dx = o.x - v.x, dz = o.z - v.z;
    const d = dx * dx + dz * dz;
    if (d > range * range || d >= best) continue;
    if (!sees(sim, v, o.x, aimHeight(sim, o, TARGET_KIND.VEHICLE), o.z)) continue;
    best = d; kind = TARGET_KIND.VEHICLE; idx = i;
  }
  // [C124] a wave unit: enemy structures too, by the distance to their footprint (radius off the centre)
  const S = v.behavior === BEHAVIOR.LANE ? sim.steelfront : null;
  if (S) {
    for (let i = 0; i < S.list.length; i++) {
      const s = S.list[i];
      if (!hostileStructure(sim, v, s)) continue;
      const c = Math.max(0, Math.hypot(s.x - v.x, s.z - v.z) - s.radius);
      const d = c * c;
      if (d > range * range || d >= best) continue;
      if (!seesStructure(sim, v, s, aimHeight(sim, s, TARGET_KIND.STRUCTURE))) continue;
      best = d; kind = TARGET_KIND.STRUCTURE; idx = i;
    }
  }
  v.targetKind = kind;
  v.target = idx;
}

/** Is there a hostile body within r of v (escort: stop while threatened; line of sight not needed) */
function threatWithin(sim, v, r) {
  const r2 = r * r;
  const mechs = sim.mechs;
  for (let i = 0; i < mechs.length; i++) {
    const m = mechs[i];
    if (hostileBody(v, m) && (m.x - v.x) * (m.x - v.x) + (m.z - v.z) * (m.z - v.z) <= r2) return true;
  }
  const list = sim.vehicles.list;
  for (let i = 0; i < list.length; i++) {
    const o = list[i];
    if (o !== v && hostileBody(v, o) && (o.x - v.x) * (o.x - v.x) + (o.z - v.z) * (o.z - v.z) <= r2) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------------------------------------------- driving

/** First t in [0, 1] where segment (x, z) + t (sx, sz) comes within r of point (cx, cz); -1 = never (0 = already within) */
function segmentCircle(x, z, sx, sz, cx, cz, r) {
  const fx = x - cx, fz = z - cz;
  const c = fx * fx + fz * fz - r * r;
  if (c <= 0) return 0;
  const a = sx * sx + sz * sz;
  if (a < EPS) return -1;
  const b = fx * sx + fz * sz;
  const disc = b * b - a * c;
  if (disc < 0) return -1;
  const t = (-b - Math.sqrt(disc)) / a;
  return t >= 0 && t <= 1 ? t : -1;
}

/**
 * [C124 round 2] Segment against obstacle box o grown by r with ROUND corners (the true room of a circle of radius r); the
 * square grown box (one segmentAabb) closes a diagonal gap between two boxes that a unit fits through. -1 = free.
 */
function segmentRoundBox(x, z, sx, sz, o, r) {
  if (segmentAabb(x, 1, z, sx, 0, sz, o.minX - r, 0, o.minZ - r, o.maxX + r, 2, o.maxZ + r) < 0) return -1;   // quick reject
  let t = BIG;
  let h = segmentAabb(x, 1, z, sx, 0, sz, o.minX - r, 0, o.minZ, o.maxX + r, 2, o.maxZ);
  if (h >= 0 && h < t) t = h;
  h = segmentAabb(x, 1, z, sx, 0, sz, o.minX, 0, o.minZ - r, o.maxX, 2, o.maxZ + r);
  if (h >= 0 && h < t) t = h;
  h = segmentCircle(x, z, sx, sz, o.minX, o.minZ, r); if (h >= 0 && h < t) t = h;
  h = segmentCircle(x, z, sx, sz, o.maxX, o.minZ, r); if (h >= 0 && h < t) t = h;
  h = segmentCircle(x, z, sx, sz, o.minX, o.maxZ, r); if (h >= 0 && h < t) t = h;
  h = segmentCircle(x, z, sx, sz, o.maxX, o.maxZ, r); if (h >= 0 && h < t) t = h;
  return t < BIG ? t : -1;
}

/**
 * Free length (m) from (x, z) along unit (dx, dz) up to len for a circle of radius r (obstacles + arena edge).
 * round = [C124 round 2] the exact room (round corners, segmentRoundBox) - Steelfront wave units only; the campaign keeps
 * the square test (its fingerprints must not change).
 */
function freeAhead(sim, x, z, dx, dz, len, r, round = false) {
  const obs = sim.world.arena.obstacles;
  const sx = dx * len, sz = dz * len;
  let t = 1;
  // [C138 QA] only the static boxes near the way (grid) + the appended ones; min t = the full loop's
  const grid = sim.world.arena.obstacleGrid;
  const n = grid ? gatherSegment(grid, x, z, x + sx, z + sz, r) : 0;
  const from = grid ? grid.staticCount : 0;
  const total = n + obs.length - from;
  for (let j = 0; j < total; j++) {
    const o = obs[j < n ? grid.found[j] : from + j - n];
    if (o.pass) continue;   // [C140] rubble of a destroyed Steelfront structure: no obstacle
    const h = round ? segmentRoundBox(x, z, sx, sz, o, r)
      : segmentAabb(x, 1, z, sx, 0, sz, o.minX - r, 0, o.minZ - r, o.maxX + r, 2, o.maxZ + r);
    if (h >= 0 && h < t) t = h;
  }
  const lim = sim.world.arena.half - r;
  if (sx > EPS) t = Math.min(t, Math.max(0, (lim - x) / sx));
  else if (sx < -EPS) t = Math.min(t, Math.max(0, (-lim - x) / sx));
  if (sz > EPS) t = Math.min(t, Math.max(0, (lim - z) / sz));
  else if (sz < -EPS) t = Math.min(t, Math.max(0, (-lim - z) / sz));
  return t * len;
}

/** Heading closest to `yaw` free for `look` m (feelers, the v.prefer side first); else the one with the most room */
function steerHeading(sim, v, yaw, look) {
  const R = sim.vehicles.rules;
  const r = v.def.radius * 0.9;
  const round = v.behavior === BEHAVIOR.LANE;   // [C124 round 2] wave units: the exact room between boxes
  let best = yaw, bestFree = -1;
  for (let k = 0; k <= R.feelerSteps; k++) {
    for (let side = 0; side < (k === 0 ? 1 : 2); side++) {
      const a = wrapAngle(yaw + (side === 0 ? v.prefer : -v.prefer) * k * R.feelerStep);
      const free = freeAhead(sim, v.x, v.z, -Math.sin(a), -Math.cos(a), look, r, round);
      if (free >= look - EPS) return a;
      if (free > bestFree) { bestFree = free; best = a; }
    }
  }
  return best;
}

// goal of this tick (no allocation): x, z, on = drive, stop = hold reason when not driving
// [C124 round 6] ax, az, off = laneCarrot's nearest lane axis point and m off it (off 0 = not a lane goal)
const _goal = { x: 0, z: 0, on: false, stop: HOLD.NONE, ax: 0, az: 0, off: 0 };

/** Route point index -> goal; true when there is a point to drive to */
function routeGoal(v, out) {
  const pts = v.route;
  if (!pts || pts.length === 0) { out.stop = HOLD.NO_ROUTE; return false; }
  const p = pts[clamp(v.routeIndex, 0, pts.length - 1)];
  out.x = p.x; out.z = p.z;
  return true;
}

/** Advance along the route when the point is reached; returns false at the end (escort / attack: arrived) */
function advanceRoute(v, R, loop) {
  const pts = v.route;
  const p = pts[v.routeIndex];
  if ((p.x - v.x) * (p.x - v.x) + (p.z - v.z) * (p.z - v.z) > R.arriveDistance * R.arriveDistance) return true;
  if (v.routeIndex < pts.length - 1) { v.routeIndex++; return true; }
  if (loop && pts.length > 1) { v.routeIndex = 0; return true; }
  return false;
}

/** Escort: another unit of the same group on the same route is ahead and closer than escortGap */
function gapAhead(sim, v, R) {
  const list = sim.vehicles.list;
  const pts = v.route;
  const p = pts[v.routeIndex];
  const mine = (p.x - v.x) * (p.x - v.x) + (p.z - v.z) * (p.z - v.z);
  for (let i = 0; i < list.length; i++) {
    const o = list[i];
    if (o === v || !o.alive || o.group !== v.group || o.routeId !== v.routeId) continue;
    const q = pts[o.routeIndex];
    const theirs = (q.x - o.x) * (q.x - o.x) + (q.z - o.z) * (q.z - o.z);
    const ahead = o.routeIndex > v.routeIndex || (o.routeIndex === v.routeIndex && (theirs < mine || (theirs === mine && i < v.index)));
    if (!ahead) continue;
    if ((o.x - v.x) * (o.x - v.x) + (o.z - v.z) * (o.z - v.z) < R.escortGap * R.escortGap) return true;
  }
  return false;
}

/** The player is farther than the leash behind the vehicle (escort waits for it) */
function playerBehind(sim, v, R) {
  if (playerDown(sim) || (!sim.onFoot?.active && sim.player.offstage)) return false;
  const dx = playerX(sim) - v.x, dz = playerZ(sim) - v.z;   // [C94] the pedestrian while on foot
  if (dx * dx + dz * dz <= R.escortLeash * R.escortLeash) return false;
  // behind = against the way to the next route point
  const pts = v.route;
  const q = pts[v.routeIndex];
  return (q.x - v.x) * dx + (q.z - v.z) * dz < 0;
}

/**
 * [C95 QA] Target t closer than the main weapon's minRange (missile car 30 m, artillery 90 m): the goal = a point away
 * from it at minRange x rules.minRangeBackoff (true), so the vehicle does not stand "firing" with a weapon that cannot fire
 */
function tooClose(v, t, tDist, g, R, extra = 0) {
  // extra = [C124 round 2] the target's footprint radius (a structure): tDist stays the centre distance, the gap to the
  // footprint is tDist - extra and the back-off point lies minR x backoff past the footprint (campaign: extra 0, unchanged)
  const minR = v.def.weapons.length > 0 ? v.def.weapons[0].minRange : 0;
  if (!(minR > 0) || tDist - extra >= minR) return false;
  const k = tDist > EPS ? (minR * R.minRangeBackoff + extra) / tDist : 0;
  g.x = t.x + (v.x - t.x) * k;
  g.z = t.z + (v.z - t.z) * k;
  if (k === 0) { g.x = v.x - Math.sin(v.yaw) * minR; g.z = v.z - Math.cos(v.yaw) * minR; }   // on top of it: straight ahead
  g.on = true;
  return true;
}

/** First weapon's range (0 = unarmed) */
const mainRange = (v) => (v.def.weapons.length > 0 ? v.def.weapons[0].range : 0);

/** Where vehicle v wants to go this tick (into _goal) by its behaviour */
function decideGoal(sim, v, R) {
  const g = _goal;
  g.on = false; g.stop = HOLD.NONE; g.off = 0;
  const t = bodyOf(sim, v.targetKind, v.target);
  const tDist = t ? Math.hypot(t.x - v.x, t.z - v.z) : BIG;
  switch (v.behavior) {
    case BEHAVIOR.ESCORT: {
      if (!routeGoal(v, g)) return;
      if (!advanceRoute(v, R, false)) { g.stop = HOLD.ARRIVED; return; }
      routeGoal(v, g);
      if (threatWithin(sim, v, R.escortThreatRange)) { g.stop = HOLD.THREAT; return; }
      // [C99] the leash only on the player's side: an enemy convoy (R3) drives on without waiting for the player
      if (v.team === sim.player.team && playerBehind(sim, v, R)) { g.stop = HOLD.LEASH; return; }
      if (gapAhead(sim, v, R)) { g.stop = HOLD.GAP; return; }
      g.on = true;
      return;
    }
    case BEHAVIOR.ATTACK: {
      const reach = mainRange(v) * R.attackRangeShare;
      if (t) {
        if (tooClose(v, t, tDist, g, R)) return;   // [C95 QA] inside the weapon's minRange: back off (it cannot fire)
        if (tDist <= reach) { g.stop = HOLD.FIRING; return; }
        g.x = t.x; g.z = t.z; g.on = true;
        return;
      }
      if (!routeGoal(v, g)) return;
      if (!advanceRoute(v, R, false)) { g.stop = HOLD.ARRIVED; return; }
      routeGoal(v, g);
      g.on = true;
      return;
    }
    case BEHAVIOR.LANE: {   // [C124] Steelfront wave unit
      if (t) {
        // a structure: the distance to its footprint (a 14 m main building is reached at its wall, not its centre)
        const foot = v.targetKind === TARGET_KIND.STRUCTURE ? t.radius : 0;
        const d = Math.max(0, tDist - foot);
        v.chased = true;
        if (tooClose(v, t, tDist, g, R, foot)) return;
        if (d <= mainRange(v) * R.attackRangeShare) { g.stop = HOLD.FIRING; return; }
        g.x = t.x; g.z = t.z; g.on = true;
        return;
      }
      // [C124 round 2] never back along the lane after a chase; [C124 round 5] every tick: a point missed by more than
      // arriveDistance (pushed aside by the column in a curve) is skipped instead of turned back to (QA: two own tanks
      // drove into each other at 8 m/s in steelfront1's top curve, 35 s)
      v.chased = false;
      resumeLane(sim, v, R);
      if (laneYield(sim, v)) { g.stop = HOLD.GAP; return; }   // [C124 round 5] the own tank ahead goes first
      if (!routeGoal(v, g)) return;
      if (!advanceRoute(v, R, false)) { g.stop = HOLD.ARRIVED; return; }   // the lane's end: it stands
      laneCarrot(sim, v, g);   // [C124 round 6] the axis ahead, not the far route point (route points: progress / end only)
      g.on = true;
      return;
    }
    case BEHAVIOR.PATROL: {
      if (t && tooClose(v, t, tDist, g, R)) return;
      if (t && tDist <= mainRange(v) * R.attackRangeShare) { g.stop = HOLD.FIRING; return; }
      if (!routeGoal(v, g)) return;
      advanceRoute(v, R, true);
      routeGoal(v, g);
      g.on = true;
      return;
    }
    case BEHAVIOR.GUARD:
    default: {
      const s = v.spawn;
      if ((s.x - v.x) * (s.x - v.x) + (s.z - v.z) * (s.z - v.z) <= R.guardReturn * R.guardReturn) { g.stop = HOLD.HOME; return; }
      g.x = s.x; g.z = s.z; g.on = true;
    }
  }
}

/** Hull: turn towards the goal (on the spot past turnInPlace), speed up / brake, move, collide */
function drive(sim, v, R, dt) {
  const def = v.def;
  let want = 0;
  if (_goal.on) {
    const dx = _goal.x - v.x, dz = _goal.z - v.z;
    const look = Math.max(R.feelerMin, Math.abs(v.speed) * R.feelerSeconds);
    const yaw = yawOf(dx, dz);
    if (_goal.off > LANE_SIDE_OFFSET) {
      // [C124 round 6] a wave unit off its lane axis goes round an obstacle on the axis side (never behind a structure
      // beside the lane): +prefer turns the heading towards the axis point (d forward / d yaw = (-cos, sin)). Overrides
      // the stuck flip below while off the axis; near the axis the flip works as before.
      v.prefer = -Math.cos(yaw) * (_goal.ax - v.x) + Math.sin(yaw) * (_goal.az - v.z) >= 0 ? 1 : -1;
    }
    const heading = steerHeading(sim, v, yaw, look);
    const diff = angleDiff(v.yaw, heading);
    v.yaw = approachAngle(v.yaw, heading, def.turnRate * dt);
    const ad = Math.abs(diff);
    want = ad > R.turnInPlace ? 0 : v.speedCap * Math.cos(ad);
    const dist = Math.sqrt(dx * dx + dz * dz);
    if (want * want > 2 * def.accel * dist) want = Math.sqrt(2 * def.accel * dist);   // brake into the point
    v.hold = HOLD.NONE;
    // stuck: driving but hardly moving -> try the other side first
    v.stuckTimer += dt;
    if (v.stuckTimer >= R.stuckSeconds) {
      if (Math.hypot(v.x - v.stuckX, v.z - v.stuckZ) < R.stuckDistance) v.prefer = -v.prefer;
      v.stuckTimer = 0; v.stuckX = v.x; v.stuckZ = v.z;
    }
  } else {
    v.hold = _goal.stop;
    v.stuckTimer = 0; v.stuckX = v.x; v.stuckZ = v.z;
  }
  v.speed = approach(v.speed, want, def.accel * dt);
  if (v.speed > EPS) {
    const step = v.speed * dt;
    v.x += -Math.sin(v.yaw) * step;
    v.z += -Math.cos(v.yaw) * step;
    v.odometer += step;
  }
  collideVehicle(sim, v);
  v.y = groundAt(sim.world.arena, v.x, v.z);
}

/** Pushes vehicle v out of the mechs (it yields to them), the other vehicles, the obstacles and the arena edge */
function collideVehicle(sim, v) {
  const r = v.def.radius;
  const mr = sim.vehicles.mechRadius;
  const mechs = sim.mechs;
  for (let i = 0; i < mechs.length; i++) {
    const m = mechs[i];
    if (!m.alive || m.offstage || m.arriving > 0 || m.alt > v.def.height) continue;
    pushCircleOutOfCircle(v, r, m.x, m.z, mr);
  }
  const list = sim.vehicles.list;
  for (let i = 0; i < list.length; i++) {
    const o = list[i];
    if (o !== v && o.alive && !o.air) pushCircleOutOfCircle(v, r, o.x, o.z, o.def.radius);   // [C97] not an aircraft
  }
  pushOutOfObstacles(sim.world.arena, v, r, sim.rules.sim.gridCollideMargin);   // [C138 QA] grid; = the loop over obstacles
  const lim = sim.world.arena.half - r;
  v.x = clamp(v.x, -lim, lim);
  v.z = clamp(v.z, -lim, lim);
}

/**
 * Mechs cannot walk into a standing vehicle: pushed out of every living one (before the vehicles move).
 * [C140] User 2026-12-17 'mech se zasekává o jednotky': a Steelfront wave unit (BEHAVIOR.LANE) is a soft body - it
 * yields waves.mechShove of the overlap itself (pushed out of the obstacles and kept in the arena right after), the
 * mech takes only the rest; a mech pushed by a tank is put back out of the world at once (collideBody: a tank never
 * shoves a mech into a wall). Campaign vehicles: the hard push as before.
 */
function pushMechsOut(sim) {
  const V = sim.vehicles;
  const list = V.list;
  const mechs = sim.mechs;
  const mr = V.mechRadius;
  const shove = V.waves ? V.waves.mechShove : 0;
  const arena = sim.world.arena;
  const margin = sim.rules.sim.gridCollideMargin;
  for (let i = 0; i < mechs.length; i++) {
    const m = mechs[i];
    if (!m.alive || m.offstage || m.arriving > 0) continue;
    let pushed = false;
    for (let k = 0; k < list.length; k++) {
      const v = list[k];
      if (!v.alive || v.air || m.alt > v.def.height) continue;   // [C97] not an aircraft
      if (shove > 0 && v.behavior === BEHAVIOR.LANE) {
        const r = v.def.radius;
        const dx = v.x - m.x, dz = v.z - m.z;
        const min = mr + r;
        const d2 = dx * dx + dz * dz;
        if (d2 >= min * min) continue;
        const d = Math.sqrt(d2);
        const nx = d > EPS ? dx / d : 0, nz = d > EPS ? dz / d : -1;   // exactly on top: deterministic direction
        const move = (min - d) * shove;
        v.x += nx * move; v.z += nz * move;
        pushOutOfObstacles(arena, v, r, margin);
        const lim = arena.half - r;
        v.x = clamp(v.x, -lim, lim);
        v.z = clamp(v.z, -lim, lim);
      }
      if (pushCircleOutOfCircle(m, mr, v.x, v.z, v.def.radius)) pushed = true;
    }
    if (pushed && shove > 0) collideBody(sim, m);   // [C140] the tank's rest of the push never leaves the mech in a wall
  }
}

// ---------------------------------------------------------------------------------------------------------------- weapons

// aim point of this tick (no allocation)
const _aim = { x: 0, y: 0, z: 0, ok: false, dist: 0 };

/** Muzzle of vehicle v (turret frame) into out { x, y, z } */
function muzzleOf(v, out) {
  const def = v.def;
  const c = Math.cos(v.yaw), s = Math.sin(v.yaw);
  const pz = def.turret ? def.turret.pivot : 0;
  // pivot in the world (local (0, pz) turned by yaw: x = lz * sin, z = lz * cos)
  const px = v.x + pz * s, pzw = v.z + pz * c;
  out.x = px - Math.sin(v.turretYaw) * def.muzzleFwd;
  out.z = pzw - Math.cos(v.turretYaw) * def.muzzleFwd;
  out.y = v.y + def.muzzleY;
  return out;
}
const _muzzle = { x: 0, y: 0, z: 0 };

/** Aim point at the target (its motion led by leadShare of the first weapon's flight time) into _aim */
function aimAt(sim, v, R, dt) {
  _aim.ok = false;
  const t = bodyOf(sim, v.targetKind, v.target);
  if (!t || !targetValid(sim, v, t, v.targetKind)) { v.targetKind = TARGET_KIND.NONE; v.target = -1; return; }
  let x = t.x, z = t.z;
  const y = aimHeight(sim, t, v.targetKind);
  // [C124] a structure: the range counts to its footprint (it never moves: no lead below - prevX = x)
  const centre = Math.hypot(x - v.x, z - v.z);
  const dist = v.targetKind === TARGET_KIND.STRUCTURE ? Math.max(0, centre - t.radius) : centre;
  const w = v.def.weapons[0];
  if (w && R.leadShare > 0 && dt > 0) {
    const flight = dist / w.projectileSpeed;
    x += ((t.x - t.prevX) / dt) * flight * R.leadShare;
    z += ((t.z - t.prevZ) / dt) * flight * R.leadShare;
  }
  _aim.x = x; _aim.y = y; _aim.z = z; _aim.dist = dist; _aim.ok = true;
}

/** One shot of weapon k at the aim point; FIRE event */
function fireWeapon(sim, v, k) {
  const w = v.def.weapons[k];
  muzzleOf(v, _muzzle);
  const dx = _aim.x - _muzzle.x, dy = _aim.y - _muzzle.y, dz = _aim.z - _muzzle.z;
  const p = sim.fireProjectile(_muzzle.x, _muzzle.y, _muzzle.z, dx, dy, dz, w, v.team, -1);
  if (p) {
    p.splash = w.splash;
    if (v.damageOut !== 1) p.damage *= v.damageOut;   // [C99] campaign group damageOut
    // a homing missile follows its mech / vehicle (projectiles.js); [C124] never a structure (it does not move)
    if (w.homing && (v.targetKind === TARGET_KIND.MECH || v.targetKind === TARGET_KIND.VEHICLE)) {
      p.target = v.targetKind === TARGET_KIND.VEHICLE ? VEHICLE_REF + v.target : v.target;
      p.turnRate = w.turnRate;
      p.maxSpeed = w.projectileSpeed;
    }
  }
  sim.events.push(VEHICLE_EV.FIRE, v.index, k, w.kind === WEAPON_KIND.missile ? 1 : 0, _muzzle.x, _muzzle.y, _muzzle.z);
}

/** Turret towards the aim, every weapon: cooldown, burst, arc, range, line of sight */
function stepWeapons(sim, v, R, dt) {
  const def = v.def;
  if (_aim.ok && def.turret) {
    const pz = def.turret.pivot;   // the turret turns about its pivot (the muzzle is not needed here; firing computes it)
    const px = v.x + pz * Math.sin(v.yaw), pzw = v.z + pz * Math.cos(v.yaw);
    const aimYaw = yawOf(_aim.x - px, _aim.z - pzw);
    v.turretYaw = approachAngle(v.turretYaw, aimYaw, def.turretTurnRate * dt);
    if (def.turretYawLimit > 0) {
      // [C133] limited turret (RTS turret.yawLimit): a vehicle that stands (any hold: firing, guarding at home, arrived ...)
      // turns its hull towards the target; a driving one (HOLD.NONE) keeps its route heading
      if (v.hold !== HOLD.NONE && Math.abs(angleDiff(v.yaw, aimYaw)) > def.turretYawLimit) {
        v.yaw = approachAngle(v.yaw, aimYaw, def.turnRate * dt);
      }
      v.turretYaw = clampAngleAround(v.turretYaw, v.yaw, def.turretYawLimit);
    }
  } else if (def.turret) {
    v.turretYaw = approachAngle(v.turretYaw, v.yaw, def.turretTurnRate * dt);   // nothing to shoot: back to the front
  } else {
    v.turretYaw = v.yaw;
  }
  const ws = def.weapons;
  if (ws.length === 0) return;
  let clear = -1;   // line of sight of this tick, -1 = not checked yet
  for (let k = 0; k < ws.length; k++) {
    const w = ws[k];
    if (v.cooldown[k] > 0) v.cooldown[k] -= dt;
    if (v.burstLeft[k] > 0) {
      v.burstTimer[k] -= dt;
      if (v.burstTimer[k] > 0) continue;
      if (!_aim.ok) { v.burstLeft[k] = 0; continue; }
      fireWeapon(sim, v, k);
      v.burstLeft[k]--;
      v.burstTimer[k] = R.burstInterval;
      continue;
    }
    if (!_aim.ok || v.cooldown[k] > 0) continue;
    if (_aim.dist > w.range || _aim.dist < w.minRange) continue;
    muzzleOf(v, _muzzle);
    const want = yawOf(_aim.x - _muzzle.x, _aim.z - _muzzle.z);
    if (Math.abs(angleDiff(v.turretYaw, want)) > w.halfArc && def.turret) continue;
    if (!def.turret && Math.abs(angleDiff(v.yaw, want)) > w.halfArc) continue;
    if (clear < 0) {
      // [C124] a structure's own box is the target, not a wall in the way
      clear = (v.targetKind === TARGET_KIND.STRUCTURE ? seesStructure(sim, v, sim.steelfront.list[v.target], _aim.y)
        : sees(sim, v, _aim.x, _aim.y, _aim.z)) ? 1 : 0;
    }
    if (clear === 0) continue;
    fireWeapon(sim, v, k);
    v.cooldown[k] = w.interval;
    v.burstLeft[k] = w.burst - 1;
    v.burstTimer[k] = R.burstInterval;
  }
}

// ---------------------------------------------------------------------------------------------------------------- tick

/** One tick of every vehicle (ArenaSim.step, after the mech bodies, before the mech weapons) */
export function stepVehicles(sim, dt) {
  const V = sim.vehicles;
  const R = V.rules;
  const list = V.list;
  if (V.waves) stepWaves(sim, dt);   // [C124] Steelfront: new waves, units leaving the lane starts
  pushMechsOut(sim);
  for (let i = 0; i < list.length; i++) {
    const v = list[i];
    v.prevX = v.x; v.prevZ = v.z; v.prevYaw = v.yaw; v.prevTurretYaw = v.turretYaw; v.prevY = v.y;
    if (v.air) {   // [C97] aircraft fly (aircraft.js); a shot-down one falls until it crashes
      if (v.alive) { if (v.ai) stepAircraft(sim, v, dt); }
      else if (v.falling) stepFalling(sim, v, dt);
      continue;
    }
    if (!v.alive) continue;
    if (!v.ai) { v.hold = HOLD.NONE; continue; }   // a script object (ai: false): stands, never fires
    v.thinkTimer -= dt;
    if (v.thinkTimer <= 0) {
      v.thinkTimer += R.thinkSeconds;
      chooseTarget(sim, v);
    }
    decideGoal(sim, v, R);
    drive(sim, v, R, dt);
    aimAt(sim, v, R, dt);
    stepWeapons(sim, v, R, dt);
  }
}

// ---------------------------------------------------------------------------------------------------------------- damage

/**
 * Damage to vehicle v (zone 0 hull / 1 turret), kind = DAMAGE_KIND; shooter = mech index (-1 = a vehicle / turret /
 * splash without one). Armour per kind (def.taken). A decided round, a protected unit and a neutral side's shot at the
 * player's side do nothing. Returns true when it destroyed the vehicle.
 */
export function damageVehicle(sim, v, zone, amount, shooter, kind, x, y, z) {
  if (!v.alive || !(amount > 0) || sim.winnerTeam >= 0 || v.invulnerable) return false;
  if (shooter >= 0 && sim.mechs[shooter]?.neutral === true && v.team === 0) return false;   // sides.js sideIgnoresHit
  const dmg = amount * (v.def.taken[kind] ?? 1);
  v.hp -= dmg;
  v.hitTick = sim.tick;
  v.lastHitBy = shooter;
  if (sim.steelfront && shooter >= 0) noteVehicleHit(sim, v.index, shooter);   // [C148 r2] assists (also in the killing tick)
  const e = sim.events.push(VEHICLE_EV.HIT, v.index, zone, dmg, x, y, z);
  if (e) e.d = shooter;
  if (v.hp > 0) return false;
  v.hp = 0;
  v.alive = false;
  v.deathTick = sim.tick;
  v.burstLeft.fill(0);
  if (v.air) { v.speed = Math.max(v.speed, 0); shotDown(v); }   // [C97] it falls and crashes (aircraft.js stepFalling)
  else v.speed = 0;
  const d = sim.events.push(VEHICLE_EV.DESTROYED, v.index, 0, 0, v.x, v.y + v.def.aimY, v.z);
  if (d) d.d = shooter;
  // [C124] a Steelfront wave unit: the killer mech unitKill, its mates nearby unitNearby (killed by a tower / tank: the
  // other team's mechs nearby unitNearby) - steelfront.js awardKill
  // (ref -1: MONEY.d travels as i8, a pool index would not fit)
  // [C148 r2] assistSlot = the pool index (ref stays -1: MONEY.d is i8)
  if (sim.steelfront) awardKill(sim, KILL.UNIT, v.team, shooter, v.x, v.z, -1, -1, -1, v.index);
  return true;
}

/**
 * Splash of an exploding projectile on the vehicles around the hit (the mechs: auxWeapons.js auxSplash): every living
 * vehicle of another team within p.splash (from its hull circle) takes damage x splashFactor x lerp(1, edge, d / r).
 */
export function vehicleSplash(sim, p, hit) {
  const V = sim.vehicles;
  const r = p.splash;
  if (!V || !(r > 0)) return;
  const R = V.rules;
  const base = p.damage * R.splashFactor;
  const direct = hit.surface === SURFACE_VEHICLE ? hit.index : -1;
  const list = V.list;
  for (let i = 0; i < list.length; i++) {
    const v = list[i];
    if (i === direct || !v.alive || v.team === p.team) continue;
    let d = Math.max(0, Math.hypot(v.x - hit.x, v.z - hit.z) - v.def.radius);
    // [C97] an aircraft: the height gap to its body counts too (a ground blast does not reach it in the air)
    if (v.air) d = Math.hypot(d, Math.max(0, Math.abs(hit.y - (v.y + v.def.aimY)) - v.def.height * 0.5));
    if (d > r) continue;
    damageVehicle(sim, v, HULL, base * lerp(1, R.splashEdgeFactor, d / r), p.owner, p.dmgKind, v.x, v.y + v.def.aimY, v.z);
  }
}

// ---------------------------------------------------------------------------------------------------------------- queries

/** MechBrain target body of a reference (>= VEHICLE_REF: a vehicle, else a mech index); null = none */
export function targetBody(sim, ref) {
  if (ref < 0) return null;
  if (ref >= VEHICLE_REF) return sim.vehicles ? sim.vehicles.list[ref - VEHICLE_REF] ?? null : null;
  return sim.mechs[ref] ?? null;
}

/** Living vehicles of a team (HUD, tests) */
export function vehiclesAlive(sim, team) {
  if (!sim.vehicles) return 0;
  let n = 0;
  for (const v of sim.vehicles.list) if (v.alive && v.team === team) n++;
  return n;
}

/** Adds the vehicles' state to a state hash (ArenaSim.stateHash's add) */
export function hashVehicles(sim, add) {
  const list = sim.vehicles.list;
  for (let i = 0; i < list.length; i++) {
    const v = list[i];
    add(v.x); add(v.z); add(v.yaw); add(v.turretYaw); add(v.speed); add(v.hp);
    add(v.alive ? 1 : 0); add(v.offstage ? 1 : 0); add(v.routeIndex); add(v.hold); add(v.spawnTick);
    add(v.targetKind); add(v.target); add(v.thinkTimer); add(v.prefer); add(v.stuckTimer);
    for (let k = 0; k < v.cooldown.length; k++) { add(v.cooldown[k]); add(v.burstLeft[k]); add(v.burstTimer[k]); }
    if (v.air) hashAircraft(v, add);   // [C97]
    if (sim.vehicles.waves) { add(v.lane); add(v.deathTick); }   // [C124] Steelfront pool (campaign: the hash as before)
  }
  const W = sim.vehicles.waves;
  if (W) {   // [C124] wave timer and the units the lanes still owe
    add(W.timer); add(W.count);
    for (let k = 0; k < W.pending.length; k++) { add(W.pending[k]); add(W.next[k]); add(W.owed[k]); }   // [C140] owed
    for (let k = 0; k < W.reserved.length; k++) add(W.reserved[k]);                                     // [C140]
  }
}

export { HULL as VEHICLE_ZONE_HULL, TURRET as VEHICLE_ZONE_TURRET };
