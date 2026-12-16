// STEEL MEN: Crew - aircraft of the RTS in campaign missions (block C97, campaign K7). An aircraft is a campaign vehicle
// with `air` (src/sim/vehicles.js: the same sim.vehicles.list, so the lock, raycast hit boxes, AI target choice, campaign
// groups / objectives, HUD brackets and radar contacts of C95 work for it unchanged); this module flies it: raids (approach
// route -> attack run on the raid zone -> egress -> next pass ... -> leave), orbits over a zone, patrols a route, guns /
// missiles fixed forward, ballistic bombs, the fall of a shot-down aircraft and its crash blast, proximity bursts of splash
// shots near an aircraft (flak). Pure simulation: deterministic (rng only through sim.spreadRoll in fixed order), no
// allocation per tick, no three.js / DOM. Imports nothing from vehicles.js (vehicles.js imports this module: no cycle;
// it hands its weapon preparer in).
//
//   aircraftRules(r)                                 balance.aircraft.rules cleaned (sim.vehicles.air)
//   prepareAircraftType(id, t, bodies, A, race, prepareWeapon)   a balance.aircraft.types entry -> def (def.air = true)
//   initAircraft(v, u, plan)                         the air fields of a new vehicle of plan unit u
//   placeAircraft(sim, v)                            on its spawn point, at cruise height, flying (vehicles.js placeVehicle)
//   stepAircraft(sim, v, dt) / stepFalling(sim, v, dt)   a living aircraft / a shot-down one falling (vehicles.js)
//   shotDown(v)                                      vehicles.js damageVehicle: it starts to fall
//   proximityBurst(sim, p, x, y, z, hit)             projectiles.js: a splash shot passing an enemy aircraft bursts
//   hashAircraft(v, add)                             the air fields in the state hash
//
// Air fields of a vehicle: air, y (flight height of the body origin, absolute), prevY, vy, pitch / bank (view: -1..1 of
// the turn rate), phase (AIR_PHASE), passes / passesLeft, zone (plan zone index, -1), runX / runZ (this unit's raid point),
// cruiseAlt / attackAlt (m over the ground), floor (m: the highest obstacle top on the way ahead + clearance), legX / legZ
// (where the egress started), falling (shot down, not on the ground yet), crashTimer, left (flew off: offstage, not
// destroyed - the raid is over for it), groupSlot / groupCount (its place in the group's line abreast).

import { EV, SURFACE } from './events.js';
import { VEHICLE_LOCK } from './monsterRef.js';
import { WEAPON_KIND, TEAM } from './world.js';
import { castSegment, createHit } from './raycast.js';
import { DEG_TO_RAD, angleDiff, approach, approachAngle, clamp, yawOf } from './math.js';
import { mayTarget } from './sides.js';
import { hiddenFrom } from './activeAbilities.js';
import { groundAt } from './barriers.js';
import { gatherStatic } from './obstacleGrid.js';   // [C138 QA] broadphase of the static obstacles

/** Behaviour of an aircraft (script group `behavior`; distinct from vehicles.js BEHAVIOR 0..3) */
export const AIR_BEHAVIOR = Object.freeze({ RAID: 10, ORBIT: 11, PATROL: 12 });
export const AIR_BEHAVIOR_IDS = Object.freeze({ raid: AIR_BEHAVIOR.RAID, orbit: AIR_BEHAVIOR.ORBIT, patrol: AIR_BEHAVIOR.PATROL });
/** Raid phase (v.phase) */
export const AIR_PHASE = Object.freeze({ APPROACH: 0, RUN: 1, EGRESS: 2, LEAVE: 3 });

const EPS = 1e-6;
const BIG = 1e9;
const TK_NONE = 0, TK_MECH = 1, TK_VEHICLE = 2;   // = vehicles.js TARGET_KIND (v.targetKind)
const TEAM_ENEMY = TEAM.HOSTILE;
// [C97 review 5.2] the flight tuning (orbit lead, obstacle clearance / look-ahead, run pass, egress look) is balance:
// balance.aircraft.rules orbitLeadRad, clearance, lookSeconds, runPassTurns, egressLook (aircraftRules)

// ---------------------------------------------------------------------------------------------------------------- data

/** The cleaned aircraft rules of balance.aircraft.rules (defaults when a number is missing / bad) */
export function aircraftRules(r) {
  const num = (v, d, lo = 0, hi = Infinity) => (Number.isFinite(v) && v >= lo && v <= hi ? v : d);
  return {
    armorScale: num(r?.armorScale, 100, 1),
    forwardArc: num(r?.forwardArcDeg, 40, 1, 360) * DEG_TO_RAD,
    thinkSeconds: num(r?.thinkSeconds, 0.3, 0.02, 10),
    minSpeedShare: num(r?.minSpeedShare, 0.55, 0.05, 1),
    climbRate: num(r?.climbRate, 9, 0.1),
    arriveDistance: num(r?.arriveDistance, 25, 1),
    runSpacing: num(r?.runSpacing, 14, 0),
    raidTargetRadius: num(r?.raidTargetRadius, 70, 0),
    egressDistance: num(r?.egressDistance, 130, 1),
    edgeMargin: num(r?.edgeMargin, 70, 0),
    leaveMargin: num(r?.leaveMargin, 30, 1),
    orbitRadius: num(r?.orbitRadius, 80, 5),
    defaultPasses: Math.floor(num(r?.defaultPasses, 2, 1, 99)),
    leadShare: num(r?.leadShare, 0.6, 0, 2),
    bombGravity: num(r?.bombGravity, 20, 0.1),
    bombBurstInterval: num(r?.bombBurstInterval, 0.25, 0.01, 10),
    bombLifeMargin: num(r?.bombLifeMargin, 1.5, 0),
    crashGravity: num(r?.crashGravity, 16, 0.1),
    crashSeconds: num(r?.crashSeconds, 8, 0.1),
    crashDamage: num(r?.crashDamage, 60, 0),
    crashSplash: num(r?.crashSplash, 10, 0),
    proximityRadius: num(r?.proximityRadius, 4, 0),
    proximityBodyShare: num(r?.proximityBodyShare, 0.5, 0, 2),
    integrityFactor: num(r?.integrityFactor, 1, 0),
    aimHeightShare: num(r?.aimHeightShare, 0.5, 0, 1),
    orbitLead: num(r?.orbitLeadRad, 0.5, 0, 3),       // rad ahead on the orbit circle the aircraft steers to
    clearance: num(r?.clearance, 8, 0),               // m over an obstacle top on the way ahead
    lookSeconds: num(r?.lookSeconds, 2.5, 0),         // obstacle look-ahead (x speed)
    runPassTurns: num(r?.runPassTurns, 2.5, 0),       // a run point behind within this many turn radii = passed
    egressLook: num(r?.egressLook, 100, 1),           // m: egress = fly at a point this far straight ahead
  };
}

/** Body of a family for a race: bodies.<family> with races.<race>'s hull / engines over it; null = no such family */
export function aircraftBody(bodies, family, race) {
  const base = bodies?.[family];
  if (!base) return null;
  const r = typeof race === 'string' ? base.races?.[race] : null;
  if (!r) return base;
  // [C102] model / race: the GLB the view draws (the race's own when it has a body entry)
  return { model: base.model, race, hull: r.hull ?? base.hull, engines: r.engines ?? base.engines };
}

/** Radius (m) of an aircraft type t with its body of `race` (half span / half length); 0 = no known body */
export function aircraftRadius(t, bodies, race = null) {
  const h = aircraftBody(bodies, t?.body, race)?.hull;
  if (!h) return 0;
  return Math.max(h.hw, (h.z1 - h.z0) / 2) * (Number.isFinite(t.scale) && t.scale > 0 ? t.scale : 1);
}

/**
 * An aircraft type of balance.aircraft.types (+ its body of `race`) in metres, radians and a local box (x right, y up
 * around the flight height, z back); prepareWeapon = vehicles.js's (the same weapon object ArenaSim.fireProjectile reads),
 * every weapon fixed forward (A.forwardArc). Throws on a broken type.
 */
export function prepareAircraftType(id, t, bodies, A, race, prepareWeapon) {
  const body = aircraftBody(bodies, t?.body, race);
  if (!t || !body?.hull) throw new Error(`balance: aircraft "${id}" without a known body "${t?.body}"`);
  const s = Number.isFinite(t.scale) && t.scale > 0 ? t.scale : 1;
  const h = body.hull;
  const hull = [-h.hw * s, h.y0 * s, -h.z1 * s, h.hw * s, h.y1 * s, -h.z0 * s];   // model +Z = forward = local -z
  const reachH = Math.max(h.hw, Math.abs(h.z0), Math.abs(h.z1)) * s;
  const reachV = Math.max(Math.abs(h.y0), Math.abs(h.y1)) * s;
  const taken = (a) => A.armorScale / (A.armorScale + (Number.isFinite(a) && a > 0 ? a : 0));
  const armor = t.armor ?? {};
  const weapons = (Array.isArray(t.weapons) ? t.weapons : []).map((w) => {
    const p = prepareWeapon(w);
    p.bomb = w.type === 'bomb';
    p.air = w.air === true;               // may shoot at aircraft
    p.halfArc = A.forwardArc * 0.5;       // fixed forward (no turret)
    return p;
  });
  const aimY = (h.y0 + (h.y1 - h.y0) * A.aimHeightShare) * s;
  return {
    id,
    rts: t.rts ?? id,
    body: t.body,
    model: typeof body.model === 'string' ? body.model : null,   // [C102] GLB manifest id + race (view only)
    modelRace: typeof body.race === 'string' ? body.race : null,
    scale: s,
    air: true,
    hp: Number.isFinite(t.hp) && t.hp > 0 ? t.hp : 1,
    taken: [taken(armor.physical), taken(armor.energy)],
    speed: Number.isFinite(t.speed) && t.speed > 0 ? t.speed : 20,
    accel: Number.isFinite(t.accel) && t.accel > 0 ? t.accel : 10,
    turnRate: (Number.isFinite(t.turnRateDeg) && t.turnRateDeg > 0 ? t.turnRateDeg : 45) * DEG_TO_RAD,
    turretTurnRate: 0,
    sight: Number.isFinite(t.sight) && t.sight > 0 ? t.sight : 150,
    alt: Number.isFinite(t.alt) && t.alt > 0 ? t.alt : 35,
    attackAlt: Number.isFinite(t.attackAlt) && t.attackAlt > 0 ? t.attackAlt : 25,
    cloak: t.cloak === true,              // recorded only (K9)
    hover: false,
    radius: aircraftRadius(t, bodies, race),
    bound: Math.hypot(reachH, reachV),    // every hit box point lies within this of the origin (raycast)
    height: (h.y1 - h.y0) * s,
    markerSize: h.hw * 2 * s * 0.6,       // HUD bracket (ArenaView: instead of the height)
    aimY,
    hull,
    turret: null,
    muzzleY: aimY,
    muzzleFwd: h.z1 * s,                  // the nose
    bellyY: h.y0 * s,
    engines: (Array.isArray(body.engines) ? body.engines : []).map((e) => Object.freeze([e[0], e[1], e[2]])),   // model units (view)
    weapons,
    antiAir: weapons.some((w) => w.air && !w.bomb),
    guns: weapons.some((w) => !w.bomb),
  };
}

// ---------------------------------------------------------------------------------------------------------------- setup

/** The air fields of a new vehicle v of plan unit u (vehicles.js createVehicle) */
export function initAircraft(v, u, plan) {
  v.air = true;
  v.prevY = 0; v.vy = 0; v.pitch = 0; v.bank = 0;
  v.phase = AIR_PHASE.APPROACH;
  v.passes = u.passes > 0 ? u.passes : 0;   // 0 = rules.defaultPasses (placeAircraft)
  v.passesLeft = 0;
  v.zone = Number.isInteger(u.zone) ? u.zone : -1;
  v.cruiseAlt = u.alt > 0 ? u.alt : v.def.alt;
  v.attackAlt = Math.min(v.def.attackAlt, v.cruiseAlt);
  v.floor = 0;
  v.legX = 0; v.legZ = 0;
  v.falling = false; v.crashTimer = 0; v.left = false;
  v.groupSlot = u.slot ?? 0;
  v.groupCount = u.slots ?? 1;
  // this unit's raid point: the zone centre, line abreast across the line from its spawn to the zone (runSpacing apart)
  v.runX = 0; v.runZ = 0;
  const z = v.zone >= 0 ? plan.zones[v.zone] : null;
  if (z) {
    let dx = z.x - u.x, dz = z.z - u.z;
    const d = Math.hypot(dx, dz);
    if (d > EPS) { dx /= d; dz /= d; } else { dx = 0; dz = -1; }
    v.runOffset = v.groupSlot - (v.groupCount - 1) / 2;   // x rules.runSpacing (placeAircraft)
    v.runDirX = -dz; v.runDirZ = dx;
    v.runX = z.x; v.runZ = z.z;
  } else { v.runOffset = 0; v.runDirX = 0; v.runDirZ = 0; }
}

/** First goal of a fresh aircraft (route point, else its zone, else straight ahead) into _g */
function firstGoal(sim, v) {
  if (v.route && v.route.length > 0 && v.behavior !== AIR_BEHAVIOR.ORBIT) { _g.x = v.route[0].x; _g.z = v.route[0].z; return; }
  const z = v.zone >= 0 ? sim.campaign.plan.zones[v.zone] : null;
  if (z) { _g.x = z.x; _g.z = z.z; return; }
  _g.x = v.x - Math.sin(v.yaw) * 100; _g.z = v.z - Math.cos(v.yaw) * 100;
}

/** On its spawn point at cruise height, flying at its speed towards its first goal (vehicles.js placeVehicle, after it) */
export function placeAircraft(sim, v) {
  const A = sim.vehicles.air;
  const plan = sim.campaign?.plan;
  const z = v.zone >= 0 && plan ? plan.zones[v.zone] : null;
  if (z) {
    v.runX = z.x + v.runDirX * v.runOffset * A.runSpacing;
    v.runZ = z.z + v.runDirZ * v.runOffset * A.runSpacing;
  }
  v.y = v.prevY = groundAt(sim.world.arena, v.x, v.z) + v.cruiseAlt;
  v.vy = 0; v.pitch = 0; v.bank = 0;
  v.speed = v.def.speed;
  v.phase = v.route && v.route.length > 0 ? AIR_PHASE.APPROACH : AIR_PHASE.RUN;
  v.passesLeft = v.passes > 0 ? v.passes : A.defaultPasses;
  v.floor = 0;
  v.legX = v.x; v.legZ = v.z;
  v.falling = false; v.crashTimer = 0; v.left = false;
  firstGoal(sim, v);
  v.yaw = v.prevYaw = v.turretYaw = v.prevTurretYaw = yawOf(_g.x - v.x, _g.z - v.z);
}

// ---------------------------------------------------------------------------------------------------------------- targets

/** Can aircraft v shoot at body o (a mech or a vehicle; an aircraft only with an anti-air weapon) */
function hostileFor(v, o) {
  if (!o.alive || o.offstage || o.team === v.team || !mayTarget(v, o) || hiddenFrom(o, v.team)) return false;
  return o.air === true ? v.def.antiAir : true;
}

/** Line of sight from aircraft v to (x, y, z) through the static world */
function airSees(sim, v, x, y, z) {
  return !castSegment(sim, v.x, v.y + v.def.aimY, v.z, x, y, z, TEAM.NONE, sim.scratchHit);
}

const mechAimY = (sim, m) => m.def.aimY + groundAt(sim.world.arena, m.x, m.z) + m.alt;

/**
 * Target choice (every thinkSeconds): the nearest hostile body in sight range and line of sight - on a raid only near its
 * raid point (raidTargetRadius), on an orbit near the zone (1.5 x orbitRadius). A bomber (no guns) never picks one.
 */
function chooseAirTarget(sim, v, A) {
  v.targetKind = TK_NONE; v.target = -1;
  if (!v.def.guns) return;
  const range = v.def.sight * sim.vehicles.sightShare;
  let cx = v.x, cz = v.z, cr = BIG;   // the area the target must be in
  if (v.behavior === AIR_BEHAVIOR.RAID && v.phase !== AIR_PHASE.LEAVE && v.zone >= 0) { cx = v.runX; cz = v.runZ; cr = A.raidTargetRadius; }
  else if (v.behavior === AIR_BEHAVIOR.ORBIT && v.zone >= 0) {
    const z = sim.campaign.plan.zones[v.zone];
    cx = z.x; cz = z.z; cr = A.orbitRadius * 1.5;
  }
  let best = BIG;
  const mechs = sim.mechs;
  for (let i = 0; i < mechs.length; i++) {
    const m = mechs[i];
    if (!hostileFor(v, m)) continue;
    if ((m.x - cx) * (m.x - cx) + (m.z - cz) * (m.z - cz) > cr * cr) continue;
    const d = (m.x - v.x) * (m.x - v.x) + (m.z - v.z) * (m.z - v.z);
    if (d > range * range || d >= best) continue;
    if (!airSees(sim, v, m.x, mechAimY(sim, m), m.z)) continue;
    best = d; v.targetKind = TK_MECH; v.target = i;
  }
  const list = sim.vehicles.list;
  for (let i = 0; i < list.length; i++) {
    const o = list[i];
    if (o === v || !hostileFor(v, o)) continue;
    if ((o.x - cx) * (o.x - cx) + (o.z - cz) * (o.z - cz) > cr * cr && o.air !== true) continue;   // aircraft: anywhere
    const d = (o.x - v.x) * (o.x - v.x) + (o.z - v.z) * (o.z - v.z);
    if (d > range * range || d >= best) continue;
    if (!airSees(sim, v, o.x, o.y + o.def.aimY, o.z)) continue;
    best = d; v.targetKind = TK_VEHICLE; v.target = i;
  }
}

const targetOf = (sim, v) => (v.targetKind === TK_MECH ? sim.mechs[v.target] : v.targetKind === TK_VEHICLE ? sim.vehicles.list[v.target] : null);

// ---------------------------------------------------------------------------------------------------------------- flight

// goal of this tick (no allocation)
const _g = { x: 0, z: 0, alt: 0 };

/** Where aircraft v flies this tick (into _g) by its behaviour and phase; may change the phase / leave the match */
function airGoal(sim, v, A) {
  const g = _g;
  g.alt = v.cruiseAlt;
  switch (v.behavior) {
    case AIR_BEHAVIOR.RAID: {
      if (v.phase === AIR_PHASE.APPROACH) {
        const pts = v.route;
        if (pts && v.routeIndex < pts.length) {
          const p = pts[v.routeIndex];
          if ((p.x - v.x) * (p.x - v.x) + (p.z - v.z) * (p.z - v.z) <= A.arriveDistance * A.arriveDistance) v.routeIndex++;
        }
        if (!pts || v.routeIndex >= pts.length) v.phase = v.zone >= 0 ? AIR_PHASE.RUN : AIR_PHASE.LEAVE;
        else { g.x = pts[v.routeIndex].x; g.z = pts[v.routeIndex].z; return; }
      }
      if (v.phase === AIR_PHASE.RUN) {
        const t = targetOf(sim, v);
        // a fighter runs at its target (strafing), a bomber / a fighter without one at its raid point
        let px = v.runX, pz = v.runZ;
        if (t && !v.def.weapons[0]?.bomb) { px = t.x; pz = t.z; }
        g.x = px; g.z = pz; g.alt = v.attackAlt;
        const dx = px - v.x, dz = pz - v.z;
        const along = -Math.sin(v.yaw) * dx - Math.cos(v.yaw) * dz;
        const turnR = v.speed / v.def.turnRate;
        if (along <= 0 && dx * dx + dz * dz <= Math.max(A.arriveDistance, A.runPassTurns * turnR) ** 2) {
          v.phase = AIR_PHASE.EGRESS;   // passed over it: fly on, turn for the next pass
          v.legX = v.x; v.legZ = v.z;
        } else return;
      }
      if (v.phase === AIR_PHASE.EGRESS) {
        const half = sim.world.arena.half;
        const gone = Math.hypot(v.x - v.legX, v.z - v.legZ);
        const edge = Math.abs(v.x) > half + A.edgeMargin * 0.5 || Math.abs(v.z) > half + A.edgeMargin * 0.5;
        if (gone >= A.egressDistance || edge) {
          v.passesLeft--;
          v.phase = v.passesLeft > 0 ? AIR_PHASE.RUN : AIR_PHASE.LEAVE;
          if (v.phase === AIR_PHASE.RUN) { g.x = v.runX; g.z = v.runZ; g.alt = v.attackAlt; return; }
        } else {
          g.x = v.x - Math.sin(v.yaw) * A.egressLook; g.z = v.z - Math.cos(v.yaw) * A.egressLook;
          return;
        }
      }
      // LEAVE: back out at its spawn point (outside the walls), then gone
      const s = v.spawn;
      g.x = s.x; g.z = s.z;
      if ((s.x - v.x) * (s.x - v.x) + (s.z - v.z) * (s.z - v.z) <= A.leaveMargin * A.leaveMargin) leaveMatch(sim, v);
      return;
    }
    case AIR_BEHAVIOR.ORBIT: {
      const z = v.zone >= 0 ? sim.campaign.plan.zones[v.zone] : null;
      const cx = z ? z.x : v.spawn.x, cz = z ? z.z : v.spawn.z;
      const th = Math.atan2(v.x - cx, v.z - cz) + (v.index & 1 ? -A.orbitLead : A.orbitLead);
      g.x = cx + Math.sin(th) * A.orbitRadius;
      g.z = cz + Math.cos(th) * A.orbitRadius;
      if (targetOf(sim, v)) g.alt = v.attackAlt;
      return;
    }
    case AIR_BEHAVIOR.PATROL:
    default: {
      const pts = v.route;
      if (!pts || pts.length === 0) { g.x = v.spawn.x; g.z = v.spawn.z; return; }
      const p = pts[v.routeIndex % pts.length];
      if ((p.x - v.x) * (p.x - v.x) + (p.z - v.z) * (p.z - v.z) <= A.arriveDistance * A.arriveDistance) v.routeIndex = (v.routeIndex + 1) % pts.length;
      const q = pts[v.routeIndex % pts.length];
      g.x = q.x; g.z = q.z;
    }
  }
}

/** A leaving aircraft reached its exit: out of the match (offstage, not destroyed; v.left) */
function leaveMatch(sim, v) {
  v.alive = false;
  v.offstage = true;
  v.left = true;
  v.speed = 0;
  v.vy = 0;
  v.targetKind = TK_NONE; v.target = -1;
  v.burstLeft.fill(0);
}

/** Highest obstacle top (m) under the way ahead of aircraft v (look-ahead x its radius), + rules.clearance; 0 = none */
function obstacleFloor(sim, v) {
  const A = sim.vehicles.air;
  const obs = sim.world.arena.obstacles;
  const look = Math.max(v.speed, 1) * A.lookSeconds;
  const ex = v.x - Math.sin(v.yaw) * look, ez = v.z - Math.cos(v.yaw) * look;
  const minX = Math.min(v.x, ex) - v.def.radius, maxX = Math.max(v.x, ex) + v.def.radius;
  const minZ = Math.min(v.z, ez) - v.def.radius, maxZ = Math.max(v.z, ez) + v.def.radius;
  let top = 0;
  // [C138 QA] only the static boxes under the way (grid) + the appended ones; the highest top = the full loop's
  const grid = sim.world.arena.obstacleGrid;
  const n = grid ? gatherStatic(grid, minX, minZ, maxX, maxZ) : 0;
  const from = grid ? grid.staticCount : 0;
  const total = n + obs.length - from;
  for (let j = 0; j < total; j++) {
    const o = obs[j < n ? grid.found[j] : from + j - n];
    if (o.maxX < minX || o.minX > maxX || o.maxZ < minZ || o.minZ > maxZ) continue;   // a box test is enough here
    const h = o.maxY;
    if (h > top) top = h;
  }
  return top > 0 ? top + A.clearance - v.def.bellyY : 0;
}

/** Turn towards _g (banked), keep the speed, climb / sink to the goal height (never under v.floor), move */
function fly(sim, v, A, dt) {
  const def = v.def;
  const want = yawOf(_g.x - v.x, _g.z - v.z);
  const before = v.yaw;
  v.yaw = approachAngle(v.yaw, want, def.turnRate * dt);
  v.bank = dt > 0 ? clamp(angleDiff(before, v.yaw) / (def.turnRate * dt), -1, 1) : 0;
  v.turretYaw = v.yaw;
  const min = def.speed * A.minSpeedShare;
  v.speed = clamp(approach(v.speed, def.speed, def.accel * dt), min, def.speed);
  const step = v.speed * dt;
  v.x += -Math.sin(v.yaw) * step;
  v.z += -Math.cos(v.yaw) * step;
  v.odometer += step;
  const lim = sim.world.arena.half + A.edgeMargin;
  v.x = clamp(v.x, -lim, lim);
  v.z = clamp(v.z, -lim, lim);
  const gy = groundAt(sim.world.arena, v.x, v.z);
  const wantY = Math.max(gy + _g.alt, v.floor);
  const y0 = v.y;
  v.y = approach(v.y, wantY, A.climbRate * dt);
  v.vy = dt > 0 ? (v.y - y0) / dt : 0;
  v.pitch = clamp(v.vy / A.climbRate, -1, 1);
}

// ---------------------------------------------------------------------------------------------------------------- weapons

const _aim = { x: 0, y: 0, z: 0, ok: false, dist: 0, ground: false };
const _muz = { x: 0, y: 0, z: 0 };

/** Aim of this tick: the target (led), else - a fighter on its raid run - the raid point on the ground (strafing) */
function airAim(sim, v, A, dt) {
  _aim.ok = false; _aim.ground = false;
  const t = targetOf(sim, v);
  if (t && hostileFor(v, t)) {
    let x = t.x, z = t.z;
    const y = v.targetKind === TK_MECH ? mechAimY(sim, t) : t.y + t.def.aimY;
    const w = v.def.weapons[0];
    const dist = Math.hypot(x - v.x, y - v.y, z - v.z);
    if (w && A.leadShare > 0 && dt > 0 && !w.bomb) {
      const flight = dist / w.projectileSpeed;
      x += ((t.x - t.prevX) / dt) * flight * A.leadShare;
      z += ((t.z - t.prevZ) / dt) * flight * A.leadShare;
    }
    _aim.x = x; _aim.y = y; _aim.z = z; _aim.dist = dist; _aim.ok = true;
    return;
  }
  if (t) { v.targetKind = TK_NONE; v.target = -1; }
  if (v.behavior === AIR_BEHAVIOR.RAID && v.phase === AIR_PHASE.RUN && v.zone >= 0) {
    _aim.x = v.runX; _aim.z = v.runZ; _aim.y = groundAt(sim.world.arena, v.runX, v.runZ);
    _aim.dist = Math.hypot(_aim.x - v.x, _aim.y - v.y, _aim.z - v.z);
    _aim.ok = true; _aim.ground = true;
  }
}

/** Nose muzzle of aircraft v into _muz */
function noseOf(v) {
  _muz.x = v.x - Math.sin(v.yaw) * v.def.muzzleFwd;
  _muz.z = v.z - Math.cos(v.yaw) * v.def.muzzleFwd;
  _muz.y = v.y + v.def.muzzleY;
}

/** One gun / missile shot of weapon k at the aim (VEHICLE_FIRE) */
function fireGun(sim, v, k) {
  const w = v.def.weapons[k];
  noseOf(v);
  const p = sim.fireProjectile(_muz.x, _muz.y, _muz.z, _aim.x - _muz.x, _aim.y - _muz.y, _aim.z - _muz.z, w, v.team, -1);
  if (p) {
    p.splash = w.splash;
    p.air = true;   // [C97] raid objectives count what aircraft drop / fire into their zone (campaign.js raidHit)
    if (w.homing && v.targetKind !== TK_NONE) {
      p.target = v.targetKind === TK_VEHICLE ? VEHICLE_LOCK + v.target : v.target;
      p.turnRate = w.turnRate;
      p.maxSpeed = w.projectileSpeed;
    }
  }
  sim.events.push(EV.VEHICLE_FIRE, v.index, k, w.kind === WEAPON_KIND.missile ? 1 : 0, _muz.x, _muz.y, _muz.z);
}

/** Seconds a bomb released now falls to the ground under (x, z) */
function fallTime(sim, v, A, x, z) {
  const h = Math.max(0.5, v.y + v.def.bellyY - groundAt(sim.world.arena, x, z));
  return Math.sqrt((2 * h) / A.bombGravity);
}

/** One bomb of weapon k from the belly with the aircraft's velocity, ballistic (BOMB event) */
function dropBomb(sim, v, A, k) {
  const w = v.def.weapons[k];
  const fx = -Math.sin(v.yaw), fz = -Math.cos(v.yaw);
  let vx = fx * v.speed, vz = fz * v.speed;
  if (w.spread > 0) {   // sideways scatter of the release
    const side = sim.spreadRoll() * Math.tan(w.spread) * v.speed;
    vx += -fz * side; vz += fx * side;
  }
  const x = v.x, y = v.y + v.def.bellyY, z = v.z;
  const life = fallTime(sim, v, A, x + vx, z + vz) + A.bombLifeMargin;
  const p = sim.projectiles.spawn(x, y, z, vx, v.vy, vz, life, v.team, -1, w.damage, WEAPON_KIND.projectile);
  if (p) {
    p.dmgKind = w.damageKind;
    p.splash = w.splash;
    p.gravity = A.bombGravity;
    p.air = true;
    p.fx = w; p.fxId = p.id;   // [C88] visual only
  }
  sim.events.push(EV.AIRCRAFT_BOMB, v.index, k, 0, x, y, z);
}

/** Every weapon: cooldowns, bursts / salvos, forward arc, range, line of sight; bombs on the raid run */
function airWeapons(sim, v, A, dt) {
  const ws = v.def.weapons;
  let clear = -1;   // line of sight of this tick, -1 = not checked yet
  for (let k = 0; k < ws.length; k++) {
    const w = ws[k];
    if (v.cooldown[k] > 0) v.cooldown[k] -= dt;
    if (v.burstLeft[k] > 0) {   // a burst / a bomb salvo goes on
      v.burstTimer[k] -= dt;
      if (v.burstTimer[k] > 0) continue;
      if (w.bomb) { dropBomb(sim, v, A, k); v.burstTimer[k] = A.bombBurstInterval; }
      else if (_aim.ok) { fireGun(sim, v, k); v.burstTimer[k] = sim.vehicles.rules.burstInterval; }
      else { v.burstLeft[k] = 0; continue; }
      v.burstLeft[k]--;
      continue;
    }
    if (v.cooldown[k] > 0) continue;
    if (w.bomb) {
      // on the raid run: release so the salvo centres on the raid point
      if (v.behavior !== AIR_BEHAVIOR.RAID || v.phase !== AIR_PHASE.RUN || v.zone < 0) continue;
      const fx = -Math.sin(v.yaw), fz = -Math.cos(v.yaw);
      const dx = v.runX - v.x, dz = v.runZ - v.z;
      const along = fx * dx + fz * dz;
      const side = Math.abs(fx * dz - fz * dx);
      const drop = v.speed * fallTime(sim, v, A, v.runX, v.runZ) + (w.burst - 1) * 0.5 * v.speed * A.bombBurstInterval;
      if (along <= 0 || along > drop || side > Math.max(w.splash, A.runSpacing)) continue;
      dropBomb(sim, v, A, k);
      v.cooldown[k] = w.interval;
      v.burstLeft[k] = w.burst - 1;
      v.burstTimer[k] = A.bombBurstInterval;
      continue;
    }
    if (!_aim.ok || _aim.dist > w.range || _aim.dist < w.minRange) continue;
    if (!_aim.ground && v.targetKind === TK_VEHICLE && sim.vehicles.list[v.target].air === true && !w.air) continue;
    noseOf(v);
    if (Math.abs(angleDiff(v.yaw, yawOf(_aim.x - _muz.x, _aim.z - _muz.z))) > w.halfArc) continue;
    if (clear < 0) clear = airSees(sim, v, _aim.x, _aim.y + (_aim.ground ? 0.5 : 0), _aim.z) ? 1 : 0;
    if (clear === 0) continue;
    fireGun(sim, v, k);
    v.cooldown[k] = w.interval;
    v.burstLeft[k] = w.burst - 1;
    v.burstTimer[k] = sim.vehicles.rules.burstInterval;
  }
}

// ---------------------------------------------------------------------------------------------------------------- tick

/** One tick of a living aircraft (vehicles.js stepVehicles; v.prev* already saved) */
export function stepAircraft(sim, v, dt) {
  const A = sim.vehicles.air;
  v.thinkTimer -= dt;
  if (v.thinkTimer <= 0) {
    v.thinkTimer += A.thinkSeconds;
    chooseAirTarget(sim, v, A);
    v.floor = obstacleFloor(sim, v);
  }
  airGoal(sim, v, A);
  if (!v.alive) return;   // left the match this tick
  fly(sim, v, A, dt);
  airAim(sim, v, A, dt);
  airWeapons(sim, v, A, dt);
}

/** vehicles.js damageVehicle: a destroyed aircraft starts to fall (keeps its speed, sinks with crashGravity) */
export function shotDown(v) {
  v.falling = true;
  v.crashTimer = 0;
  v.speed = Math.max(v.speed, 0);
  v.vy = Math.min(v.vy, 0);
  v.targetKind = TK_NONE; v.target = -1;
}

// the crash blast as a projectile hit (ArenaSim.onProjectileHit: MISSILE_HIT, splash on mechs / vehicles, raid zone)
const _crashShot = { x: 0, y: 0, z: 0, px: 0, py: 0, pz: 0, vx: 0, vy: 0, vz: 0, life: 0, team: 0, owner: -1, damage: 0,
  kind: WEAPON_KIND.missile, id: 0, sx: 0, sz: 0, target: -1, turnRate: 0, accel: 0, maxSpeed: 0, drain: 0, dmgKind: 0,
  reflected: false, splash: 0, gravity: 0, air: true, fx: null, fxId: 0 };
const _crashHit = createHit();

/** Is (x, y, z) inside an obstacle box (a roof the wreck lands on); its top into _top, else -1 */
function roofUnder(sim, x, y, z) {
  const obs = sim.world.arena.obstacles;
  // [C138 QA] only the static boxes at the point (grid, ids ascending) + the appended ones: the same first match
  const grid = sim.world.arena.obstacleGrid;
  const n = grid ? gatherStatic(grid, x, z, x, z) : 0;
  const from = grid ? grid.staticCount : 0;
  const total = n + obs.length - from;
  for (let j = 0; j < total; j++) {
    const o = obs[j < n ? grid.found[j] : from + j - n];
    if (x < o.minX || x > o.maxX || z < o.minZ || z > o.maxZ) continue;
    const top = o.maxY;
    if (y <= top) return top;
  }
  return -1;
}

/** One tick of a falling (shot-down) aircraft: on, down; on the ground / a roof / after crashSeconds = crash (CRASH) */
export function stepFalling(sim, v, dt) {
  const A = sim.vehicles.air;
  v.crashTimer += dt;
  v.vy -= A.crashGravity * dt;
  v.speed = approach(v.speed, v.def.speed * A.minSpeedShare, v.def.accel * dt);
  v.x += -Math.sin(v.yaw) * v.speed * dt;
  v.z += -Math.cos(v.yaw) * v.speed * dt;
  const lim = sim.world.arena.half + A.edgeMargin;
  v.x = clamp(v.x, -lim, lim);
  v.z = clamp(v.z, -lim, lim);
  v.y += v.vy * dt;
  v.pitch = clamp(v.vy / A.climbRate, -1, 1);
  const gy = groundAt(sim.world.arena, v.x, v.z);
  const roof = roofUnder(sim, v.x, v.y + v.def.bellyY, v.z);
  const floor = Math.max(gy, roof);
  if (v.y + v.def.bellyY > floor && v.crashTimer < A.crashSeconds) return;
  v.y = floor - v.def.bellyY;
  v.falling = false;
  v.speed = 0; v.vy = 0;
  sim.events.push(EV.AIRCRAFT_CRASH, v.index, 0, 0, v.x, floor, v.z);
  if (A.crashDamage > 0 && A.crashSplash > 0) {
    const p = _crashShot;
    p.x = p.px = p.sx = v.x; p.y = p.py = floor; p.z = p.pz = p.sz = v.z;
    p.team = v.team; p.damage = A.crashDamage; p.splash = A.crashSplash;
    const h = _crashHit;
    h.t = 0; h.surface = SURFACE.GROUND; h.index = -1; h.zone = -1; h.x = v.x; h.y = floor; h.z = v.z;
    sim.onProjectileHit(p, h);
  }
}

// ---------------------------------------------------------------------------------------------------------------- flak

/**
 * Proximity fuse (projectiles.js, a shot that hit nothing this tick): a straight shot with splash (flak, rockets; not a
 * ballistic shell) passing within proximityRadius (+ the body's radius x proximityBodyShare) of an enemy aircraft's centre
 * bursts there - hit = that aircraft (zone 0) at the closest point of the segment. True when it burst.
 */
export function proximityBurst(sim, p, x1, y1, z1, hit) {
  const V = sim.vehicles;
  if (!V || !(V.airCount > 0) || !(p.splash > 0) || p.gravity > 0 || p.team === TEAM.MONSTERS) return false;
  const A = V.air;
  const x0 = p.x, y0 = p.y, z0 = p.z;
  const dx = x1 - x0, dy = y1 - y0, dz = z1 - z0;
  const len2 = dx * dx + dy * dy + dz * dz;
  const list = V.list;
  let best = BIG, bi = -1, bt = 0;
  for (let i = 0; i < list.length; i++) {
    const v = list[i];
    if (v.air !== true || !v.alive || v.offstage || v.team === p.team || v.invulnerable || v.neutral) continue;
    const cy = v.y + v.def.aimY;
    let t = len2 > EPS ? ((v.x - x0) * dx + (cy - y0) * dy + (v.z - z0) * dz) / len2 : 0;
    t = clamp(t, 0, 1);
    const qx = x0 + dx * t - v.x, qy = y0 + dy * t - cy, qz = z0 + dz * t - v.z;
    const d2 = qx * qx + qy * qy + qz * qz;
    const r = A.proximityRadius + v.def.radius * A.proximityBodyShare;
    if (d2 <= r * r && d2 < best) { best = d2; bi = i; bt = t; }
  }
  if (bi < 0) return false;
  hit.t = bt;
  hit.surface = SURFACE.VEHICLE;
  hit.index = bi;
  hit.zone = 0;
  hit.x = x0 + dx * bt; hit.y = y0 + dy * bt; hit.z = z0 + dz * bt;
  return true;
}

// ---------------------------------------------------------------------------------------------------------------- queries

/** Enemy aircraft of the player in the air now (HUD raid line) */
export function raidersAlive(sim) {
  const V = sim.vehicles;
  if (!V || !(V.airCount > 0)) return 0;
  let n = 0;
  for (let i = 0; i < V.list.length; i++) {
    const v = V.list[i];
    if (v.air === true && v.alive && !v.offstage && v.team === TEAM_ENEMY) n++;
  }
  return n;
}

/** Adds an aircraft's air fields to a state hash (vehicles.js hashVehicles) */
export function hashAircraft(v, add) {
  add(v.y); add(v.vy); add(v.phase); add(v.passesLeft); add(v.floor); add(v.falling ? 1 : 0); add(v.left ? 1 : 0);
  add(v.crashTimer); add(v.runX); add(v.runZ); add(v.legX); add(v.legZ);
}

