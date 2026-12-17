// STEEL MEN: Crew - ground navigation helpers of the AI: free distance along a heading (feelers against the arena's
// box obstacles and walls), steering around obstacles, line of sight and cover points. Pure functions over the
// simulation state; no allocation (results go into caller-owned objects), no randomness, no clock.

import { segmentAabb } from '../sim/collision.js';
import { castSegment } from '../sim/raycast.js';
import { TEAM } from '../sim/world.js';
import { wrapAngle } from '../sim/math.js';
import { groundAt, islandRayLimit } from '../sim/barriers.js';   // [C134] islandRayLimit: the island's deep edge
import { onBunkerFloor } from './bunkerNav.js';
import { gatherStatic, gatherSegment } from '../sim/obstacleGrid.js';   // [C138 QA] broadphase of the static obstacles

const EPS = 1e-6;   // numeric tolerance (not tuning); feeler height / box top come from rules.ai (ARENA_AI)

/**
 * Free distance (m) from (x, z) along the unit ground direction (dx, dz), up to len, for a body of radius r
 * (obstacles expanded by r x radiusShare, so a body touching an obstacle can still move away from it).
 * [C69] team >= 0: the light barriers of the other teams (arena.barriers, block C68) block like walls; own ones do not.
 */
export function freeDistance(sim, x, z, dx, dz, len, r, radiusShare, team = -1) {
  const er = r * radiusShare;
  const fy = sim.rules.ai.feelerHeight, top = sim.rules.ai.feelerTop;
  let t = 1;
  const obs = sim.world.arena.obstacles;
  const sx = dx * len, sz = dz * len;
  // [C138 QA] the static boxes near the segment through the grid (+ the ones appended after them); min t = the full loop's
  const g = sim.world.arena.obstacleGrid;
  const n = g ? gatherSegment(g, x, z, x + sx, z + sz, er) : 0;
  const from = g ? g.staticCount : 0;
  const total = n + obs.length - from;
  for (let j = 0; j < total; j++) {
    const o = obs[j < n ? g.found[j] : from + j - n];
    if (o.pass) continue;   // [C141] rubble of a destroyed Steelfront structure: passable (C140, steelfront.js)
    const h = segmentAabb(x, fy, z, sx, 0, sz, o.minX - er, 0, o.minZ - er, o.maxX + er, top, o.maxZ + er);
    if (h >= 0 && h < t) t = h;
  }
  const bars = team >= 0 ? sim.world.arena.barriers : null;
  if (bars) {
    for (let i = 0; i < bars.length; i++) {
      const o = bars[i];
      if (o.team === team) continue;
      const h = segmentAabb(x, fy, z, sx, 0, sz, o.minX - er, 0, o.minZ - er, o.maxX + er, top, o.maxZ + er);
      if (h >= 0 && h < t) t = h;
    }
  }
  // arena boundary (the body is clamped to half - r)
  const lim = sim.world.arena.half - r;
  if (sx > EPS) t = Math.min(t, Math.max(0, (lim - x) / sx));
  else if (sx < -EPS) t = Math.min(t, Math.max(0, (-lim - x) / sx));
  if (sz > EPS) t = Math.min(t, Math.max(0, (lim - z) / sz));
  else if (sz < -EPS) t = Math.min(t, Math.max(0, (-lim - z) / sz));
  // [C110] a round island (arena.water, C106): the deep water boundary (the body is clamped to deepRadius - r) is a wall
  // too - no-op on every map without water. [C134] the irregular edge: barriers.js islandRayLimit (the same edge function
  // as the simulation's clampToIsland; the circle without deepShape exactly as before)
  const w = sim.world.arena.water;
  if (w && len > EPS) {
    const lim = islandRayLimit(w, x, z, dx, dz, r, len * t) / len;
    if (lim < t) t = lim;
  }
  return t * len;
}

/**
 * Heading (world yaw) closest to `yaw` that is free for `look` metres: tries yaw, then yaw ± k x step (k = 1..steps),
 * the `prefer` side (+1 = left, -1 = right) first. When nothing is free, returns the heading with the most room.
 * [C69] team >= 0: other teams' light barriers count as walls (freeDistance).
 */
export function steer(sim, x, z, yaw, look, r, step, steps, prefer, radiusShare, team = -1) {
  let best = yaw;
  let bestFree = -1;
  for (let k = 0; k <= steps; k++) {
    for (let side = 0; side < (k === 0 ? 1 : 2); side++) {
      const a = wrapAngle(yaw + (side === 0 ? prefer : -prefer) * k * step);
      const free = freeDistance(sim, x, z, -Math.sin(a), -Math.cos(a), look, r, radiusShare, team);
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

/** Ground segment (x, z) + (dx, dz) t against obstacle o grown by g: entry t in (0, 1], -1 = clear (or starting inside) */
function segmentHitsBox(x, z, dx, dz, o, g) {
  const t = segmentAabb(x, 0, z, dx, 0, dz, o.minX - g, -1, o.minZ - g, o.maxX + g, 1, o.maxZ + g);
  return t > 0 ? t : -1;
}

/**
 * Detour for a body of radius r walking straight from (x, z) to (gx, gz): when an obstacle (grown by r x radiusShare)
 * is in the way, out = the corner of that obstacle grown by r + margin that is visible from (x, z) and makes the way
 * shortest (box obstacles: walk to the corner, then on). Returns true when out is such a corner; else out = the goal.
 * Pure, allocation-free (the block C24 bots: the building and the walls are too wide for the feelers alone).
 */
export function detourPoint(sim, x, z, gx, gz, r, margin, radiusShare, out) {
  out.x = gx; out.z = gz;
  const obs = sim.world.arena.obstacles;
  const inner = r * radiusShare;
  const dx = gx - x, dz = gz - z;
  let hitBox = null, hitT = 2;
  // [C138 QA] grid gather round the segment; ids ascending = the old order (equal t: the lower index wins as before)
  const grid = sim.world.arena.obstacleGrid;
  const n = grid ? gatherSegment(grid, x, z, gx, gz, inner) : 0;
  const from = grid ? grid.staticCount : 0;
  const total = n + obs.length - from;
  for (let j = 0; j < total; j++) {
    const o = obs[j < n ? grid.found[j] : from + j - n];
    if (o.pass) continue;   // [C141] passable rubble
    const t = segmentHitsBox(x, z, dx, dz, o, inner);
    if (t >= 0 && t < hitT) { hitT = t; hitBox = o; }
  }
  if (!hitBox) return false;
  const g = r + margin;
  let best = Infinity;
  for (let k = 0; k < 4; k++) {
    const cx = (k & 1) === 0 ? hitBox.minX - g : hitBox.maxX + g;
    const cz = (k & 2) === 0 ? hitBox.minZ - g : hitBox.maxZ + g;
    if (segmentHitsBox(x, z, cx - x, cz - z, hitBox, inner) >= 0) continue;   // hidden behind the box itself
    const len = Math.hypot(cx - x, cz - z) + Math.hypot(gx - cx, gz - cz);
    if (len < best) { best = len; out.x = cx; out.z = cz; }
  }
  return best < Infinity;
}

/** Circle (x, z, r) clear of every obstacle */
function clearOfObstacles(sim, x, z, r) {
  const obs = sim.world.arena.obstacles;
  const g = sim.world.arena.obstacleGrid;   // [C138 QA] only the boxes near the circle (findCover calls this per box)
  const n = g ? gatherStatic(g, x - r, z - r, x + r, z + r) : 0;
  const from = g ? g.staticCount : 0;
  const total = n + obs.length - from;
  for (let j = 0; j < total; j++) {
    const o = obs[j < n ? g.found[j] : from + j - n];
    if (o.pass) continue;   // [C141] passable rubble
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
 * [C69] Heights over the bunker ground (groundAt, C68): the threat's eye and the hidden core stand on the floor / ramp
 * under them; a point on a sunken bunker floor is never cover (no retreat into a bunker - nothing heals there, and
 * another team's one cannot be entered).
 */
export function findCover(sim, x, z, tx, tz, retreat, opts, hit, out) {
  const arena = sim.world.arena;
  const obs = arena.obstacles;
  const lim = arena.half - opts.radius;
  const eyeY = opts.eyeHeight + groundAt(arena, tx, tz);
  let bestScore = Infinity;
  let found = false;
  for (let i = 0; i < obs.length; i++) {
    const o = obs[i];
    if (o.pass || o.maxY < opts.minHeight) continue;   // [C141] rubble covers nobody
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
    if (onBunkerFloor(arena, px, pz)) continue;   // [C69]
    if (lineOfSight(sim, tx, eyeY, tz, px, opts.aimY + groundAt(arena, px, pz), pz, hit)) continue;   // the threat would still see it
    const dm = Math.hypot(px - x, pz - z);
    const score = retreat ? dm - Math.hypot(px - tx, pz - tz) * opts.retreatWeight : dm;
    if (score < bestScore) { bestScore = score; out.x = px; out.z = pz; found = true; }
  }
  return found;
}
