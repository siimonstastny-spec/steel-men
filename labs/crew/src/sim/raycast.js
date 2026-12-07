// STEEL MEN: Crew - segment casts against the simulation world (projectile hits, aim convergence, line of sight).
// No allocation: the result goes into a caller-owned hit object (see createHit).

// The caster's team decides what the segment can hit besides the static world: targets and mechs of OTHER teams
// (no friendly fire). TEAM.NONE (-1) = ground, walls and obstacles only (line of sight).

import { segmentAabb } from './collision.js';
import { SURFACE } from './events.js';
import { partPresent } from './damage.js';

export const createHit = () => ({ t: 1, surface: SURFACE.NONE, index: -1, zone: -1, x: 0, y: 0, z: 0 });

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
    const parts = def.parts;
    for (let pi = 0; pi < parts.length; pi++) {
      if (!partPresent(m, pi)) continue;            // an arm shot off is gone
      const part = parts[pi];
      const c = part.torsoFrame ? m.torsoCos : m.legCos;
      const s = part.torsoFrame ? m.torsoSin : m.legSin;
      const lx = rx * c - rz * s;
      const lz = rx * s + rz * c;
      const ldx = dx * c - dz * s;
      const ldz = dx * s + dz * c;
      const b = part.box;
      const t = segmentAabb(lx, y0, lz, ldx, dy, ldz, b[0], b[1], b[2], b[3], b[4], b[5]);
      if (t >= 0 && t < hit.t) { hit.t = t; hit.surface = SURFACE.MECH; hit.index = i; hit.zone = pi; }
    }
  }
}

/**
 * Block C24: living monsters of the Defense mode (not the caster's team) as upright boxes (radius x height, axis
 * aligned - cheap and close enough for small bodies); hit.index = pool slot, hit.zone = 0
 */
function testMonsters(sim, x0, y0, z0, dx, dy, dz, team, hit) {
  const pool = sim.monsters;
  if (!pool || pool.team === team) return;
  const list = pool.list;
  for (let i = 0; i < list.length; i++) {
    const m = list[i];
    if (!m.alive) continue;
    const r = m.radius;
    if (segDist2(m.x, m.z, x0, z0, dx, dz) > r * r * 2) continue;   // outside the box's ground circle (corner = r * sqrt 2)
    const t = segmentAabb(x0, y0, z0, dx, dy, dz, m.x - r, 0, m.z - r, m.x + r, m.height, m.z + r);
    if (t >= 0 && t < hit.t) { hit.t = t; hit.surface = SURFACE.MONSTER; hit.index = i; hit.zone = 0; }
  }
}

/**
 * Casts the segment (x0,y0,z0) -> (x1,y1,z1) for a caster of `team` (TEAM.NONE = static world only). Fills `hit` with
 * the nearest hit: t in [0, 1] along the segment, surface (SURFACE.*; NONE = nothing hit, t = 1), index (box / target /
 * mech index / monster slot), zone (target zone / mech part index), x / y / z (point). Returns true when something was hit.
 */
export function castSegment(sim, x0, y0, z0, x1, y1, z1, team, hit) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const dz = z1 - z0;
  hit.t = 1; hit.surface = SURFACE.NONE; hit.index = -1; hit.zone = -1;
  // ground plane y = 0
  if (y1 < 0 && y0 >= 0 && dy < 0) {
    const t = y0 / -dy;
    if (t < hit.t) { hit.t = t; hit.surface = SURFACE.GROUND; }
  }
  const arena = sim.world.arena;
  testBoxes(arena.walls, SURFACE.WALL, x0, y0, z0, dx, dy, dz, hit);
  testBoxes(arena.obstacles, SURFACE.OBSTACLE, x0, y0, z0, dx, dy, dz, hit);
  if (team >= 0) {
    testTargets(sim, x0, y0, z0, dx, dy, dz, team, hit);
    testMechs(sim, x0, y0, z0, dx, dy, dz, team, hit);
    testMonsters(sim, x0, y0, z0, dx, dy, dz, team, hit);
  }
  hit.x = x0 + dx * hit.t;
  hit.y = y0 + dy * hit.t;
  hit.z = z0 + dz * hit.t;
  return hit.surface !== SURFACE.NONE;
}
