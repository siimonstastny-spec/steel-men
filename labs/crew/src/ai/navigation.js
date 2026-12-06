// STEEL MEN: Crew - ground navigation helpers of the AI: free distance along a heading (feelers against the arena's
// box obstacles and walls), steering around obstacles, line of sight and cover points. Pure functions over the
// simulation state; no allocation (results go into caller-owned objects), no randomness, no clock.

import { segmentAabb } from '../sim/collision.js';
import { castSegment } from '../sim/raycast.js';
import { TEAM } from '../sim/world.js';
import { wrapAngle } from '../sim/math.js';

const FEELER_Y = 1;          // feelers run at this height through the obstacle boxes (any obstacle blocks walking)
const FEELER_TOP = 1e4;      // obstacle boxes are treated as infinitely high for walking
const EPS = 1e-6;

/**
 * Free distance (m) from (x, z) along the unit ground direction (dx, dz), up to len, for a body of radius r
 * (obstacles expanded by r x radiusShare, so a body touching an obstacle can still move away from it).
 */
export function freeDistance(sim, x, z, dx, dz, len, r, radiusShare) {
  const er = r * radiusShare;
  let t = 1;
  const obs = sim.world.arena.obstacles;
  const sx = dx * len, sz = dz * len;
  for (let i = 0; i < obs.length; i++) {
    const o = obs[i];
    const h = segmentAabb(x, FEELER_Y, z, sx, 0, sz, o.minX - er, 0, o.minZ - er, o.maxX + er, FEELER_TOP, o.maxZ + er);
    if (h >= 0 && h < t) t = h;
  }
  // arena boundary (the body is clamped to half - r)
  const lim = sim.world.arena.half - r;
  if (sx > EPS) t = Math.min(t, Math.max(0, (lim - x) / sx));
  else if (sx < -EPS) t = Math.min(t, Math.max(0, (-lim - x) / sx));
  if (sz > EPS) t = Math.min(t, Math.max(0, (lim - z) / sz));
  else if (sz < -EPS) t = Math.min(t, Math.max(0, (-lim - z) / sz));
  return t * len;
}

/**
 * Heading (world yaw) closest to `yaw` that is free for `look` metres: tries yaw, then yaw ± k x step (k = 1..steps),
 * the `prefer` side (+1 = left, -1 = right) first. When nothing is free, returns the heading with the most room.
 */
export function steer(sim, x, z, yaw, look, r, step, steps, prefer, radiusShare) {
  let best = yaw;
  let bestFree = -1;
  for (let k = 0; k <= steps; k++) {
    for (let side = 0; side < (k === 0 ? 1 : 2); side++) {
      const a = wrapAngle(yaw + (side === 0 ? prefer : -prefer) * k * step);
      const free = freeDistance(sim, x, z, -Math.sin(a), -Math.cos(a), look, r, radiusShare);
      if (free >= look - EPS) return a;
      if (free > bestFree) { bestFree = free; best = a; }
    }
  }
  return best;
}

/** Line of sight between two points through the static world (ground, walls, obstacles) */
export function lineOfSight(sim, x0, y0, z0, x1, y1, z1, hit) {
  return !castSegment(sim, x0, y0, z0, x1, y1, z1, TEAM.NONE, hit);
}

/** Circle (x, z, r) clear of every obstacle */
function clearOfObstacles(sim, x, z, r) {
  const obs = sim.world.arena.obstacles;
  for (let i = 0; i < obs.length; i++) {
    const o = obs[i];
    const cx = x < o.minX ? o.minX : x > o.maxX ? o.maxX : x;
    const cz = z < o.minZ ? o.minZ : z > o.maxZ ? o.maxZ : z;
    const dx = x - cx, dz = z - cz;
    if (dx * dx + dz * dz < r * r) return false;
  }
  return true;
}

/**
 * Cover point for a mech at (x, z) against a threat at (tx, tz): a point behind a high-enough obstacle (seen from the
 * threat) that hides the mech's core from the threat's eye. retreat = prefer points far from the threat over near ones.
 * Writes out { x, z } and returns true when one was found.
 * opts: { radius, eyeHeight, aimY, minHeight, margin, retreatWeight }
 */
export function findCover(sim, x, z, tx, tz, retreat, opts, hit, out) {
  const obs = sim.world.arena.obstacles;
  const lim = sim.world.arena.half - opts.radius;
  let bestScore = Infinity;
  let found = false;
  for (let i = 0; i < obs.length; i++) {
    const o = obs[i];
    if (o.maxY < opts.minHeight) continue;
    const cx = (o.minX + o.maxX) / 2, cz = (o.minZ + o.maxZ) / 2;
    const hx = (o.maxX - o.minX) / 2, hz = (o.maxZ - o.minZ) / 2;
    let ux = cx - tx, uz = cz - tz;
    const ul = Math.sqrt(ux * ux + uz * uz);
    if (ul < EPS) continue;
    ux /= ul; uz /= ul;
    // distance from the box centre to its edge along u, then past it by the body radius + margin
    const ex = Math.abs(ux) > EPS ? hx / Math.abs(ux) : Infinity;
    const ez = Math.abs(uz) > EPS ? hz / Math.abs(uz) : Infinity;
    const d = Math.min(ex, ez) + opts.radius + opts.margin;
    const px = cx + ux * d, pz = cz + uz * d;
    if (px < -lim || px > lim || pz < -lim || pz > lim) continue;
    if (!clearOfObstacles(sim, px, pz, opts.radius)) continue;
    if (lineOfSight(sim, tx, opts.eyeHeight, tz, px, opts.aimY, pz, hit)) continue;   // the threat would still see it
    const dm = Math.hypot(px - x, pz - z);
    const score = retreat ? dm - Math.hypot(px - tx, pz - tz) * opts.retreatWeight : dm;
    if (score < bestScore) { bestScore = score; out.x = px; out.z = pz; found = true; }
  }
  return found;
}
