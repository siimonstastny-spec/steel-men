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

import { EV, SURFACE } from './events.js';
import { VEHICLE_LOCK } from './monsterRef.js';   // the vehicles' target reference (leaf module)
import { WEAPON_KIND, TEAM } from './world.js';
import { damageKindOf } from './abilities.js';
import { castSegment } from './raycast.js';
import { segmentAabb, pushCircleOutOfRect, pushCircleOutOfCircle } from './collision.js';
import { DEG_TO_RAD, angleDiff, approach, approachAngle, clamp, lerp, wrapAngle, yawOf } from './math.js';
import { mayTarget } from './sides.js';
import { hiddenFrom } from './activeAbilities.js';
import { groundAt } from './barriers.js';
import { playerX, playerZ, playerDown } from './onFoot.js';   // [C94] where the player is (on foot or mech 0)
// [C97] aircraft = vehicles with `air` in the same list (flight, bombs, fall: aircraft.js)
import { aircraftRules, prepareAircraftType, initAircraft, placeAircraft, stepAircraft, stepFalling, shotDown, hashAircraft }
  from './aircraft.js';

/** Short names of events.js SURFACE.VEHICLE and EV.VEHICLE_* (the fields are documented there) */
export const SURFACE_VEHICLE = SURFACE.VEHICLE;
export const VEHICLE_EV = Object.freeze({ FIRE: EV.VEHICLE_FIRE, HIT: EV.VEHICLE_HIT, DESTROYED: EV.VEHICLE_DESTROYED, SPAWN: EV.VEHICLE_SPAWN });
/** Behaviour of a vehicle (script group `behavior`) */
export const BEHAVIOR = Object.freeze({ ESCORT: 0, ATTACK: 1, PATROL: 2, GUARD: 3 });
export const BEHAVIOR_IDS = Object.freeze({ escort: BEHAVIOR.ESCORT, attack: BEHAVIOR.ATTACK, patrol: BEHAVIOR.PATROL, guard: BEHAVIOR.GUARD });
/** Why a vehicle stands (v.hold; tests, HUD) */
export const HOLD = Object.freeze({ NONE: 0, THREAT: 1, LEASH: 2, GAP: 3, ARRIVED: 4, FIRING: 5, HOME: 6, NO_ROUTE: 7 });
/** v.targetKind */
export const TARGET_KIND = Object.freeze({ NONE: 0, MECH: 1, VEHICLE: 2 });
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
export function prepareVehicleType(id, t, bodies, R, race = null) {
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

// ---------------------------------------------------------------------------------------------------------------- targets

/** Can vehicle v shoot at / be stopped by body o (a mech or a vehicle): alive, in play, another side, not protected */
function hostileBody(v, o) {
  if (o.air === true && !v.def.antiAir) return false;   // [C97] an aircraft only for a weapon that may shoot at aircraft
  return o.alive && !o.offstage && o.team !== v.team && mayTarget(v, o) && !hiddenFrom(o, v.team);
}

/** Aim height of a body (mech: its def.aimY over the ground + its height; vehicle: its aimY over its ground) */
function aimHeight(sim, o, kind) {
  return kind === TARGET_KIND.MECH ? o.def.aimY + groundAt(sim.world.arena, o.x, o.z) + o.alt : o.y + o.def.aimY;
}

const bodyOf = (sim, kind, i) => (kind === TARGET_KIND.MECH ? sim.mechs[i] : kind === TARGET_KIND.VEHICLE ? sim.vehicles.list[i] : null);

/** Line of sight from vehicle v's turret to (x, y, z) through the static world */
function sees(sim, v, x, y, z) {
  const ey = v.y + v.def.muzzleY;
  return !castSegment(sim, v.x, ey, v.z, x, y, z, TEAM.NONE, sim.scratchHit);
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

/** Free length (m) from (x, z) along unit (dx, dz) up to len for a circle of radius r (obstacles + arena edge) */
function freeAhead(sim, x, z, dx, dz, len, r) {
  const obs = sim.world.arena.obstacles;
  const sx = dx * len, sz = dz * len;
  let t = 1;
  for (let i = 0; i < obs.length; i++) {
    const o = obs[i];
    const h = segmentAabb(x, 1, z, sx, 0, sz, o.minX - r, 0, o.minZ - r, o.maxX + r, 2, o.maxZ + r);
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
  let best = yaw, bestFree = -1;
  for (let k = 0; k <= R.feelerSteps; k++) {
    for (let side = 0; side < (k === 0 ? 1 : 2); side++) {
      const a = wrapAngle(yaw + (side === 0 ? v.prefer : -v.prefer) * k * R.feelerStep);
      const free = freeAhead(sim, v.x, v.z, -Math.sin(a), -Math.cos(a), look, r);
      if (free >= look - EPS) return a;
      if (free > bestFree) { bestFree = free; best = a; }
    }
  }
  return best;
}

// goal of this tick (no allocation): x, z, on = drive, stop = hold reason when not driving
const _goal = { x: 0, z: 0, on: false, stop: HOLD.NONE };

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
function tooClose(v, t, tDist, g, R) {
  const minR = v.def.weapons.length > 0 ? v.def.weapons[0].minRange : 0;
  if (!(minR > 0) || tDist >= minR) return false;
  const k = tDist > EPS ? (minR * R.minRangeBackoff) / tDist : 0;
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
  g.on = false; g.stop = HOLD.NONE;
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
    const heading = steerHeading(sim, v, yawOf(dx, dz), look);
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
  const obs = sim.world.arena.obstacles;
  for (let i = 0; i < obs.length; i++) {
    const o = obs[i];
    pushCircleOutOfRect(v, r, o.minX, o.minZ, o.maxX, o.maxZ);
  }
  const lim = sim.world.arena.half - r;
  v.x = clamp(v.x, -lim, lim);
  v.z = clamp(v.z, -lim, lim);
}

/** Mechs cannot walk into a standing vehicle: pushed out of every living one (before the vehicles move) */
function pushMechsOut(sim) {
  const list = sim.vehicles.list;
  const mechs = sim.mechs;
  const mr = sim.vehicles.mechRadius;
  for (let i = 0; i < mechs.length; i++) {
    const m = mechs[i];
    if (!m.alive || m.offstage || m.arriving > 0) continue;
    for (let k = 0; k < list.length; k++) {
      const v = list[k];
      if (v.alive && !v.air && m.alt <= v.def.height) pushCircleOutOfCircle(m, mr, v.x, v.z, v.def.radius);   // [C97] not an aircraft
    }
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
  if (!t || !hostileBody(v, t)) { v.targetKind = TARGET_KIND.NONE; v.target = -1; return; }
  let x = t.x, z = t.z;
  const y = aimHeight(sim, t, v.targetKind);
  const dist = Math.hypot(x - v.x, z - v.z);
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
    if (w.homing && v.targetKind !== TARGET_KIND.NONE) {   // a homing missile follows its mech / vehicle (projectiles.js)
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
    v.turretYaw = approachAngle(v.turretYaw, yawOf(_aim.x - px, _aim.z - pzw), def.turretTurnRate * dt);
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
    if (clear < 0) clear = sees(sim, v, _aim.x, _aim.y, _aim.z) ? 1 : 0;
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
  }
}

export { HULL as VEHICLE_ZONE_HULL, TURRET as VEHICLE_ZONE_TURRET };
