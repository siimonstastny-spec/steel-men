// STEEL MEN: Crew - segment casts against the simulation world (projectile hits, aim convergence, line of sight).
// No allocation: the result goes into a caller-owned hit object (see createHit).

// The caster's team decides what the segment can hit besides the static world: targets and mechs of OTHER teams
// (no friendly fire). TEAM.NONE (-1) = ground, walls and obstacles only (line of sight).

import { segmentAabb } from './collision.js';
import { SURFACE } from './events.js';
import { partPresent } from './damage.js';
import { castBarriers, castGround, groundAt } from './barriers.js';   // [C68]
import { castGrid, castObstacle, gridHit } from './obstacleGrid.js';   // [C138]

export const createHit = () => ({ t: 1, surface: SURFACE.NONE, index: -1, zone: -1, x: 0, y: 0, z: 0 });

/** [C138] hit.index of an overhead model shape (SURFACE.OBSTACLE) = this + its index in world.arena.overheads */
export const OVERHEAD_HIT_BASE = 30000;

/**
 * [C138] The arena's obstacles (boxes and cylinders, from their minY: a shot passes under a bridge) and overhead shapes:
 * the static ones through the broadphase grid (when the arena has one), the obstacles appended after them (bunker,
 * structures, the Defense building) one by one, then the overheads when there is no grid. hit.index = obstacle index,
 * overhead = OVERHEAD_HIT_BASE + index. Same winner as one loop in index order (ties: lower index).
 */
function testObstacles(arena, x0, y0, z0, dx, dy, dz, hit) {
  const obs = arena.obstacles;
  const over = arena.overheads;
  const g = arena.obstacleGrid;
  // the same order with and without the grid (equal t: the first tested wins): static obstacles, overheads, then the
  // obstacles appended after the static ones
  const sc = arena.staticCount ?? obs.length;
  if (g) {
    const id = castGrid(g, obs, over, x0, y0, z0, dx, dy, dz, hit.t);
    if (id >= 0) {
      hit.t = gridHit.t; hit.surface = SURFACE.OBSTACLE; hit.zone = -1;
      hit.index = id < g.staticCount ? id : OVERHEAD_HIT_BASE + id - g.staticCount;
    }
  } else {
    for (let i = 0; i < sc; i++) {
      const t = castObstacle(obs[i], x0, y0, z0, dx, dy, dz);
      if (t >= 0 && t < hit.t) { hit.t = t; hit.surface = SURFACE.OBSTACLE; hit.index = i; hit.zone = -1; }
    }
    if (over) {
      for (let i = 0; i < over.length; i++) {
        const t = castObstacle(over[i], x0, y0, z0, dx, dy, dz);
        if (t >= 0 && t < hit.t) { hit.t = t; hit.surface = SURFACE.OBSTACLE; hit.index = OVERHEAD_HIT_BASE + i; hit.zone = -1; }
      }
    }
  }
  for (let i = sc; i < obs.length; i++) {
    if (obs[i].pass) continue;   // [C140] rubble of a destroyed Steelfront structure: no hit (covers nobody)
    const t = castObstacle(obs[i], x0, y0, z0, dx, dy, dz);
    if (t >= 0 && t < hit.t) { hit.t = t; hit.surface = SURFACE.OBSTACLE; hit.index = i; hit.zone = -1; }
  }
}

function testBoxes(boxes, surface, x0, y0, z0, dx, dy, dz, hit) {
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    const t = segmentAabb(x0, y0, z0, dx, dy, dz, b.minX, b.minY, b.minZ, b.maxX, b.maxY, b.maxZ);
    if (t >= 0 && t < hit.t) { hit.t = t; hit.surface = surface; hit.index = i; hit.zone = -1; }
  }
}

/** Squared 2D distance from (px, pz) to the ground projection of the segment */
function segDist2(px, pz, x0, z0, dx, dz) {
  const len2 = dx * dx + dz * dz;
  let t = len2 > 0 ? ((px - x0) * dx + (pz - z0) * dz) / len2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const ex = x0 + dx * t - px;
  const ez = z0 + dz * t - pz;
  return ex * ex + ez * ez;
}

function testTargets(sim, x0, y0, z0, dx, dy, dz, team, hit) {
  const targets = sim.targets;
  for (let i = 0; i < targets.length; i++) {
    const tg = targets[i];
    if (!tg.alive || tg.team === team) continue;
    const bound = tg.kind.bound;
    if (segDist2(tg.x, tg.z, x0, z0, dx, dz) > bound * bound) continue;
    const zones = tg.kind.shape.zones;
    for (let zi = 0; zi < zones.length; zi++) {
      if (tg.zoneHp[zi] <= 0) continue;            // a destroyed zone is gone (arm shot off)
      const zone = zones[zi];
      const c = zone.turns ? tg.aimCos : tg.cos;
      const s = zone.turns ? tg.aimSin : tg.sin;
      // segment into the target's local frame (inverse of the yaw rotation)
      const rx = x0 - tg.x;
      const rz = z0 - tg.z;
      const lx = rx * c - rz * s;
      const lz = rx * s + rz * c;
      const ldx = dx * c - dz * s;
      const ldz = dx * s + dz * c;
      const b = zone.box;
      const t = segmentAabb(lx, y0, lz, ldx, dy, ldz, b[0], b[1], b[2], b[3], b[4], b[5]);
      if (t >= 0 && t < hit.t) { hit.t = t; hit.surface = SURFACE.TARGET; hit.index = i; hit.zone = zi; }
    }
  }
}

/** Mechs of other teams, part by part (legs turn with legYaw, torso and arms with the torso; pitch is ignored) */
function testMechs(sim, x0, y0, z0, dx, dy, dz, team, hit) {
  const mechs = sim.mechs;
  for (let i = 0; i < mechs.length; i++) {
    const m = mechs[i];
    if (!m.alive || m.team === team) continue;
    const def = m.def;
    if (segDist2(m.x, m.z, x0, z0, dx, dz) > def.bound * def.bound) continue;
    const rx = x0 - m.x;
    const rz = z0 - m.z;
    // [C68] hit zones stand on the bunker floor / ramp; [C86] + the height over it (a jump, a roof; 0 on the ground)
    const ly0 = y0 - groundAt(sim.world.arena, m.x, m.z) - m.alt;
    const parts = def.parts;
    for (let pi = 0; pi < parts.length; pi++) {
      if (!partPresent(m, pi)) continue;            // an arm shot off is gone (C60: a broken one stays, Defense)
      const part = parts[pi];
      const c = part.torsoFrame ? m.torsoCos : m.legCos;
      const s = part.torsoFrame ? m.torsoSin : m.legSin;
      const lx = rx * c - rz * s;
      const lz = rx * s + rz * c;
      const ldx = dx * c - dz * s;
      const ldz = dx * s + dz * c;
      const b = part.box;
      const t = segmentAabb(lx, ly0, lz, ldx, dy, ldz, b[0], b[1], b[2], b[3], b[4], b[5]);
      if (t >= 0 && t < hit.t) { hit.t = t; hit.surface = SURFACE.MECH; hit.index = i; hit.zone = pi; }
    }
  }
}

/**
 * [C95] Campaign vehicles of other teams (sim.vehicles, vehicles.js): hull box (zone 0, turns with yaw) and turret box
 * (zone 1, turns with turretYaw around its pivot, local z = def.turret.pivot), both over the vehicle's ground (v.y).
 */
function testVehicles(sim, x0, y0, z0, dx, dy, dz, team, hit) {
  const list = sim.vehicles.list;
  for (let i = 0; i < list.length; i++) {
    const v = list[i];
    if (!v.alive || v.team === team) continue;
    const def = v.def;
    if (segDist2(v.x, v.z, x0, z0, dx, dz) > def.bound * def.bound) continue;
    const ly0 = y0 - v.y;
    let c = Math.cos(v.yaw);
    let s = Math.sin(v.yaw);
    let rx = x0 - v.x;
    let rz = z0 - v.z;
    let b = def.hull;
    let t = segmentAabb(rx * c - rz * s, ly0, rx * s + rz * c, dx * c - dz * s, dy, dx * s + dz * c, b[0], b[1], b[2], b[3], b[4], b[5]);
    if (t >= 0 && t < hit.t) { hit.t = t; hit.surface = SURFACE.VEHICLE; hit.index = i; hit.zone = 0; }
    const tu = def.turret;
    if (!tu) continue;
    // turret frame: origin at the pivot (hull local (0, pivot) in the world), turned by turretYaw
    rx -= tu.pivot * s;
    rz -= tu.pivot * c;
    c = Math.cos(v.turretYaw);
    s = Math.sin(v.turretYaw);
    b = tu.box;
    t = segmentAabb(rx * c - rz * s, ly0, rx * s + rz * c, dx * c - dz * s, dy, dx * s + dz * c, b[0], b[1], b[2], b[3], b[4], b[5]);
    if (t >= 0 && t < hit.t) { hit.t = t; hit.surface = SURFACE.VEHICLE; hit.index = i; hit.zone = 1; }
  }
}

/**
 * Block C61: centre (out.x / y / z, metres) and radius (out.r) of weak spot k of monster m: the spot of its type
 * (world.defense.types[m.type].weakSpots, shares of the radius / height) in the REST pose, x the tier's size, turned by
 * m.yaw (as the view's root: yaw 0 faces -Z, +X = its right). Shared by testMonsters and the debug view (MonstersView).
 */
export function weakSpotCenter(m, type, tier, k, out) {
  const s = type.weakSpots[k];
  const size = tier ? tier.size : 1;
  const lx = s.x * m.radius * size;
  const lz = s.z * m.radius * size;
  const c = Math.cos(m.yaw);
  const sn = Math.sin(m.yaw);
  out.x = m.x + lx * c + lz * sn;
  out.z = m.z - lx * sn + lz * c;
  out.y = s.y * m.height * size + (m.y ?? 0);   // [C107] + the monster's height over the ground (leap / rise; else 0)
  out.r = s.r * m.height * size;
  return out;
}

/** Entry t in [0, tMax] of the segment (its line beyond t = 1 when tMax > 1) into the ball (0 = starts inside), -1 = misses */
function segmentSphere(x0, y0, z0, dx, dy, dz, cx, cy, cz, r, tMax) {
  const fx = x0 - cx, fy = y0 - cy, fz = z0 - cz;
  const c = fx * fx + fy * fy + fz * fz - r * r;
  if (c <= 0) return 0;
  const b = fx * dx + fy * dy + fz * dz;
  const a = dx * dx + dy * dy + dz * dz;
  if (b >= 0 || a <= 0) return -1;              // pointing away
  const disc = b * b - a * c;
  if (disc < 0) return -1;
  const t = (-b - Math.sqrt(disc)) / a;
  return t <= tMax ? t : -1;
}

const _spot = { x: 0, y: 0, z: 0, r: 0 };

/**
 * Block C24: living monsters of the Defense mode (not the caster's team) as upright boxes (radius x height, axis
 * aligned - cheap and close enough for small bodies); hit.index = pool slot, hit.zone = 0 (body).
 * Block C61: plus the balls of the type's weak spots (weakSpotCenter); a weak spot hit -> hit.zone = 1 + spot index.
 * The box is only a coarse hull (most heads sit inside it), so "nearest t wins" would hide them: a ball the segment hits
 * wins over its own monster's box when it is reached first OR before the segment passes the monster's vertical axis
 * (the near half: a head seen from the front, the spitter's sac from behind / above; a spot on the far side stays
 * hidden behind the body). Against other monsters / walls the monster's order is its box entry (the weak spot lies
 * inside / behind its own box).
 * C61 review: ahead = the segment is one tick of a flying projectile that goes on (castSegment `ahead`). Such a short
 * segment can enter the box and end before it reaches a head inside it - the box would win and the head shot be lost.
 * With ahead, a winning ball is looked for along the segment's line beyond its end too, but only for a monster whose box
 * the segment entered (tb in [0, 1]): the hit is reported at the ball (hit.t > 1, at most the box-to-head gap, a few
 * metres inside the monster's own body - no wall / ground can lie there). Beams, melee and sight casts (ahead false)
 * keep their end: a strike that reaches the body but not the head hits the body.
 */
function testMonsters(sim, x0, y0, z0, dx, dy, dz, team, hit, ahead) {
  const pool = sim.monsters;
  if (!pool || pool.team === team) return;
  const def = sim.world.defense;
  const list = pool.list;
  const len2 = dx * dx + dz * dz;
  let best = hit.t;   // order of the nearest hit so far (a monster: its box entry when a ball wins inside the box)
  for (let i = 0; i < list.length; i++) {
    const m = list[i];
    if (!m.alive) continue;
    const r = m.radius;
    const type = def.types[m.type];
    const tier = def.tiers[m.tier];
    const spots = type.weakSpots;
    // [C115] weakBound is of the type's data size: x the monster's scale (Monster Hunter by the wave; 1 = exact in Defense)
    const wb = spots.length > 0 ? type.weakBound * (tier ? tier.size : 1) * (m.scale ?? 1) : 0;
    const reach2 = wb * wb > r * r * 2 ? wb * wb : r * r * 2;   // the box's ground circle (corner = r * sqrt 2) or the spots'
    if (segDist2(m.x, m.z, x0, z0, dx, dz) > reach2) continue;
    const my = m.y ?? 0;   // [C107] a leaping (> 0) / rising (< 0) Monster Hunter monster: the box moves with it
    const tb = segmentAabb(x0, y0, z0, dx, dy, dz, m.x - r, my, m.z - r, m.x + r, my + m.height, m.z + r);
    const tMax = ahead && tb >= 0 ? Infinity : 1;   // look past the end only once the segment is inside this box
    let tw = -1;
    let zone = 0;
    for (let k = 0; k < spots.length; k++) {
      weakSpotCenter(m, type, tier, k, _spot);
      const ts = segmentSphere(x0, y0, z0, dx, dy, dz, _spot.x, _spot.y, _spot.z, _spot.r, tMax);
      if (ts >= 0 && (tw < 0 || ts < tw)) { tw = ts; zone = 1 + k; }
    }
    let t = tb;
    let order = tb;
    if (tw >= 0) {
      // t where the segment's ground projection passes closest to the monster's axis (a vertical segment: always near)
      const ta = len2 > 0 ? ((m.x - x0) * dx + (m.z - z0) * dz) / len2 : Infinity;
      if (tw <= 1 && (tb < 0 || tw <= tb || tw <= ta)) { t = tw; order = tb >= 0 && tb < tw ? tb : tw; }
      else if (tw > 1 && tw <= ta) { t = tw; order = tb; }   // ahead: the head lies beyond this tick's end (tb in [0, 1])
      else zone = 0;
    }
    if (order >= 0 && order < best) { best = order; hit.t = t; hit.surface = SURFACE.MONSTER; hit.index = i; hit.zone = zone; }
  }
}

/**
 * Casts the segment (x0,y0,z0) -> (x1,y1,z1) for a caster of `team` (TEAM.NONE = static world only). Fills `hit` with
 * the nearest hit: t in [0, 1] along the segment, surface (SURFACE.*; NONE = nothing hit, t = 1), index (box / target /
 * mech index / monster slot), zone (target zone / mech part index / monster: 0 body, 1 + k weak spot k), x / y / z (point). Returns true when something was hit.
 * ahead (C61) = one tick of a flying projectile: a monster weak spot behind this tick's end inside the box it entered is
 * hit now (hit.t may then exceed 1, see testMonsters). Only projectiles.js passes true.
 */
export function castSegment(sim, x0, y0, z0, x1, y1, z1, team, hit, ahead = false) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const dz = z1 - z0;
  hit.t = 1; hit.surface = SURFACE.NONE; hit.index = -1; hit.zone = -1;
  const arena = sim.world.arena;
  // [C68] an arena with sunken bunker floors / ramps: their (sloped) ground inside, the plane y = 0 elsewhere
  if (arena.grounds && arena.grounds.length > 0) castGround(arena, x0, y0, z0, dx, dy, dz, hit, SURFACE.GROUND);
  // ground plane y = 0
  else if (y1 < 0 && y0 >= 0 && dy < 0) {
    const t = y0 / -dy;
    if (t < hit.t) { hit.t = t; hit.surface = SURFACE.GROUND; }
  }
  testBoxes(arena.walls, SURFACE.WALL, x0, y0, z0, dx, dy, dz, hit);
  testObstacles(arena, x0, y0, z0, dx, dy, dz, hit);   // [C138] grid, cylinders, overheads
  // [C68] light barriers of the team bunkers + hangar roofs: stop every caster of every team (shots, beams, melee,
  // aim, lock and sight), reported as SURFACE.WALL (barriers.js BARRIER_HIT_BASE / ROOF_HIT_BASE in hit.index)
  if (arena.barriers) castBarriers(arena, x0, y0, z0, dx, dy, dz, hit, SURFACE.WALL);
  if (team >= 0) {
    testTargets(sim, x0, y0, z0, dx, dy, dz, team, hit);
    testMechs(sim, x0, y0, z0, dx, dy, dz, team, hit);
    testMonsters(sim, x0, y0, z0, dx, dy, dz, team, hit, ahead);
    if (sim.vehicles) testVehicles(sim, x0, y0, z0, dx, dy, dz, team, hit);   // [C95] campaign vehicles
  }
  hit.x = x0 + dx * hit.t;
  hit.y = y0 + dy * hit.t;
  hit.z = z0 + dz * hit.t;
  return hit.surface !== SURFACE.NONE;
}

// [C113 round 2] A mech's laser beam tick against Monster Hunter swarm flyers. Through the simulation object
// (sim.monsters.fx.hitFlyer = monsterRanged.js shootFlyers) - no import of monsterRanged.js here (raycast.js sits at
// the root of the import chain raycast -> damage -> lock -> monsters). Only while the signatures are on and flyers fly:
// Defense and the off path never get past the first line.
const _beamShot = { x: 0, y: 0, z: 0, team: 0, owner: -1, damage: 0 };   // the beam as a projectile for shootFlyers

/**
 * Does the beam from (x0, y0, z0) to its end (x1, y1, z1) (the first thing castSegment found, or its full range) pass a
 * flyer? The nearest takes `damage` (this tick's beam damage; FLYER_DOWN at 0 HP, v = owner). True = a flyer took the tick
 * (the caller ends the beam there and applies no hit behind it).
 */
export function laserFlyers(sim, x0, y0, z0, x1, y1, z1, team, owner, damage) {
  const fx = sim.monsters ? sim.monsters.fx : null;
  if (!fx || fx.flyerCount <= 0 || !fx.hitFlyer || !sim.world.defense || !sim.world.defense.sigOn) return false;
  const b = _beamShot;
  b.x = x0; b.y = y0; b.z = z0; b.team = team; b.owner = owner; b.damage = damage;
  return fx.hitFlyer(sim, b, x1, y1, z1);
}
