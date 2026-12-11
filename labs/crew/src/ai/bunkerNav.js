// STEEL MEN: Crew - team deathmatch bunkers for the AI (block C69): the ways out of a team's bunker after the lift ride,
// the zones of the other teams' doorways (no camping there) and the bunker interiors (behind a light barrier: an enemy
// there cannot be reached or shot, the AI ignores it; nobody retreats into a bunker - there is no healing).
//
// Everything is derived from the arena data, nothing is fixed in code:
//   doorway = a light barrier of the bunker (world.arena.barriers, block C68) - its centre, its thin axis = the way
//             through, outwards = away from the bunker centre;
//   outside point = the first point past the doorway on the terrain again (ramp climbed: groundAt, C68) clear of the
//             obstacles, plus exitClearOut;
//   interior = the bunker's sunken floor (arena.grounds piece that is not a ramp and holds the bunker centre);
//   bunker without barriers (tdm_test) = one open exit from its centre towards the arena centre, past its outermost bay.
// prepareBunkerNav(sim, k) runs once per brain (constructor), never per tick; the queries below allocate nothing.
// Pure: no randomness (callers pass their own Rng), no clock, no three.js / DOM.

import { groundAt } from '../sim/barriers.js';

const EPS = 1e-6;   // numeric tolerance (not tuning)

/** Circle (x, z, r) clear of every obstacle box (ground plan) */
function clearAt(obstacles, x, z, r) {
  for (let i = 0; i < obstacles.length; i++) {
    const o = obstacles[i];
    const cx = x < o.minX ? o.minX : x > o.maxX ? o.maxX : x;
    const cz = z < o.minZ ? o.minZ : z > o.maxZ ? o.maxZ : z;
    const dx = x - cx, dz = z - cz;
    if (dx * dx + dz * dz < r * r) return false;
  }
  return true;
}

/** Inside the arena boundary for a body of radius r */
const insideArena = (arena, x, z, r) => Math.abs(x) <= arena.half - r && Math.abs(z) <= arena.half - r;

/**
 * Outside point of a doorway: from (cx, cz) along (dx, dz), the first distance >= minOut (steps of k.exitStep) where the
 * ground is the terrain again and a mech fits, + exitClearOut (stepped back while that point is blocked).
 */
function outsideDistance(arena, cx, cz, dx, dz, minOut, r, k) {
  const obs = arena.obstacles;
  let d = minOut;
  for (; d <= k.exitMaxOut; d += k.exitStep) {
    const x = cx + dx * d, z = cz + dz * d;
    if (groundAt(arena, x, z) > -k.groundEps && clearAt(obs, x, z, r) && insideArena(arena, x, z, r)) break;
  }
  if (d > k.exitMaxOut) return Math.min(minOut, k.exitMaxOut);
  for (let extra = k.exitClearOut; extra > 0; extra -= 1) {
    const x = cx + dx * (d + extra), z = cz + dz * (d + extra);
    if (clearAt(obs, x, z, r) && insideArena(arena, x, z, r)) return d + extra;
  }
  return d;
}

function makeExit(arena, team, bunkerIndex, cx, cz, dx, dz, half, inside, minOut, open, r, k) {
  const out = outsideDistance(arena, cx, cz, dx, dz, minOut, r, k);
  return {
    team,
    bunker: bunkerIndex,
    open,                          // true = no barrier (walk straight to the outside point)
    cx, cz,                        // doorway centre (barrier centre / open bunker centre)
    dx, dz,                        // unit, outwards
    half,                          // doorway half width (m)
    ix: cx - dx * inside, iz: cz - dz * inside,   // inside waypoint (in front of the doorway, in the hall)
    out,                           // m from the doorway centre to the outside point
    ox: cx + dx * out, oz: cz + dz * out,         // outside point (terrain, clear)
    zoneR: 0,                      // radius of the no-camping zone round (cx, cz)
  };
}

/**
 * Bunker navigation of the arena (null when the match has no bunkers): { bunkers: [{ team, x, z, exits: [exit],
 * interior: { minX, maxX, minZ, maxZ } | null }], exits: [every exit] }. k = rules.ai.tdm.
 */
export function prepareBunkerNav(sim, k) {
  const arena = sim.world.arena;
  const list = arena.bunkers;
  if (!sim.match.tdm || !Array.isArray(list) || list.length === 0) return null;
  const r = sim.rules.mech.radius;
  const barriers = arena.barriers ?? [];
  const grounds = arena.grounds ?? [];
  const bunkers = [];
  const all = [];
  for (let bi = 0; bi < list.length; bi++) {
    const b = list[bi];
    const exits = [];
    for (let i = 0; i < barriers.length; i++) {
      const q = barriers[i];
      if (q.team !== b.team) continue;
      const cx = (q.minX + q.maxX) / 2, cz = (q.minZ + q.maxZ) / 2;
      const wx = q.maxX - q.minX, wz = q.maxZ - q.minZ;
      let dx = 0, dz = 0, half;
      if (wx <= wz) { dx = cx - b.x >= 0 ? 1 : -1; half = wz / 2; } else { dz = cz - b.z >= 0 ? 1 : -1; half = wx / 2; }
      const e = makeExit(arena, b.team, bi, cx, cz, dx, dz, half, k.exitIn, k.exitMinOut, false, r, k);
      e.zoneR = k.campRadius;
      exits.push(e);
    }
    if (exits.length === 0) {
      // open bunker (lift bays only): out from the centre towards the arena centre, past the outermost platform
      let ext = 0;
      for (let j = 0; j < b.bays.length; j++) ext = Math.max(ext, Math.hypot(b.bays[j].x - b.x, b.bays[j].z - b.z));
      ext += b.radius;
      const l = Math.hypot(b.x, b.z);
      const dx = l > EPS ? -b.x / l : 0, dz = l > EPS ? -b.z / l : -1;
      const e = makeExit(arena, b.team, bi, b.x, b.z, dx, dz, ext, 0, ext + k.exitOpenMargin, true, r, k);
      e.zoneR = ext + k.openCampMargin;
      exits.push(e);
    }
    let interior = null;
    for (let g = 0; g < grounds.length; g++) {
      const p = grounds[g];
      if (p.ramp || b.x < p.minX || b.x > p.maxX || b.z < p.minZ || b.z > p.maxZ) continue;
      interior = { minX: p.minX, maxX: p.maxX, minZ: p.minZ, maxZ: p.maxZ };
      break;
    }
    // the floor reaches under the doorway threshold: the interior ends at the barriers' inner faces
    if (interior) {
      for (const e of exits) {
        if (e.open) continue;
        if (e.dx > 0) interior.maxX = Math.min(interior.maxX, e.cx);
        else if (e.dx < 0) interior.minX = Math.max(interior.minX, e.cx);
        else if (e.dz > 0) interior.maxZ = Math.min(interior.maxZ, e.cz);
        else interior.minZ = Math.max(interior.minZ, e.cz);
      }
    }
    bunkers.push({ team: b.team, x: b.x, z: b.z, exits, interior });
    for (const e of exits) all.push(e);
  }
  return { bunkers, exits: all };
}

/** Bunker (index into nav.bunkers) whose interior holds (x, z), -1 = none. Only its own team can stand there. */
export function interiorAt(nav, x, z) {
  if (!nav) return -1;
  const bs = nav.bunkers;
  for (let i = 0; i < bs.length; i++) {
    const n = bs[i].interior;
    if (n && x >= n.minX && x <= n.maxX && z >= n.minZ && z <= n.maxZ) return i;
  }
  return -1;
}

/** Any sunken bunker floor (arena.grounds piece that is not a ramp) under (x, z): no cover, no retreat there */
export function onBunkerFloor(arena, x, z) {
  const gs = arena.grounds;
  if (!gs) return false;
  for (let i = 0; i < gs.length; i++) {
    const g = gs[i];
    if (!g.ramp && x >= g.minX && x <= g.maxX && z >= g.minZ && z <= g.maxZ) return true;
  }
  return false;
}

/** Exit (index into nav.exits) of another team than `team` whose zone (radius + grow) holds (x, z), -1 = none */
export function foreignZoneAt(nav, team, x, z, grow = 0) {
  if (!nav) return -1;
  const es = nav.exits;
  for (let i = 0; i < es.length; i++) {
    const e = es[i];
    if (e.team === team) continue;
    const rr = e.zoneR + grow;
    const dx = x - e.cx, dz = z - e.cz;
    if (dx * dx + dz * dz < rr * rr) return i;
  }
  return -1;
}

/** In the zone of exit e (radius + grow)? */
export function inZone(e, x, z, grow = 0) {
  const rr = e.zoneR + grow;
  const dx = x - e.cx, dz = z - e.cz;
  return dx * dx + dz * dz < rr * rr;
}

/** Position along the exit's axis (m from the doorway centre, + = outwards) and across it */
export const exitAlong = (e, x, z) => (x - e.cx) * e.dx + (z - e.cz) * e.dz;
export const exitAcross = (e, x, z) => (z - e.cz) * e.dx - (x - e.cx) * e.dz;

/**
 * Exit of bunker b (nav.bunkers entry: the brain's own `home`) for a mech at (x, z): score = way length (inside waypoint, outside point) + penalty per enemy
 * near the outside point (a guarded doorway); the best, or with exitRandomShare a random one (rng). skip = an exit not
 * to take (stuck there), -1 none. Returns an index into nav.bunkers[b].exits, -1 when the team has no bunker.
 */
export function pickExit(b, sim, x, z, rng, k, skip = -1) {
  if (!b || b.exits.length === 0) return -1;
  const team = b.team;
  const n = b.exits.length;
  if (n > 1 && rng.chance(k.exitRandomShare)) {
    let pick = rng.int(skip >= 0 ? n - 1 : n);
    if (skip >= 0 && pick >= skip) pick++;
    return pick;
  }
  const er2 = k.exitEnemyRadius * k.exitEnemyRadius;
  let best = -1, bestScore = Infinity;
  for (let i = 0; i < n; i++) {
    if (i === skip && n > 1) continue;
    const e = b.exits[i];
    let score = e.open
      ? Math.hypot(e.ox - x, e.oz - z)
      : Math.hypot(e.ix - x, e.iz - z) + Math.hypot(e.ox - e.ix, e.oz - e.iz);
    for (let j = 0; j < sim.mechs.length; j++) {
      const o = sim.mechs[j];
      if (!o.alive || o.team === team) continue;
      const dx = o.x - e.ox, dz = o.z - e.oz;
      if (dx * dx + dz * dz < er2) score += k.exitEnemyPenalty;
    }
    if (score < bestScore) { bestScore = score; best = i; }
  }
  return best;
}

/**
 * [C69, coordinator 2026-12-11] Patrol point of a bot of `team` without a target (rng = the bot's Rng): with
 * patrolEnemyShare a point between the arena centre and the outside point of another team's random exit (patrolMidRange
 * of the way), else a random point within patrolCenterShare x half round the arena centre. Only points clear of the
 * obstacles, inside the arena, in no bunker interior and in no other team's doorway zone (+ campAvoidMargin); after
 * patrolTries draws the outside point of an own exit (false). Writes out { x, z }. No allocation.
 */
export function patrolPoint(nav, sim, team, rng, k, out) {
  const arena = sim.world.arena;
  const r = sim.rules.mech.radius;
  for (let i = 0; i < k.patrolTries; i++) {
    let x, z;
    const pick = nav.exits.length > 0 && rng.chance(k.patrolEnemyShare) ? nav.exits[rng.int(nav.exits.length)] : null;
    if (pick && pick.team !== team) {
      const s = rng.range(k.patrolMidRange[0], k.patrolMidRange[1]);
      x = pick.ox * s; z = pick.oz * s;   // centre (0, 0) -> outside point
    } else {
      const a = rng.angle();
      const d = Math.sqrt(rng.next()) * arena.half * k.patrolCenterShare;
      x = -Math.sin(a) * d; z = -Math.cos(a) * d;
    }
    if (!insideArena(arena, x, z, r) || !clearAt(arena.obstacles, x, z, r)) continue;
    if (interiorAt(nav, x, z) >= 0 || foreignZoneAt(nav, team, x, z, k.campAvoidMargin) >= 0) continue;
    out.x = x; out.z = z;
    return true;
  }
  // [QA verify-c69] nothing found: the outside point of an own exit (terrain, clear of obstacles - prepareBunkerNav),
  // never the arena centre (Okrsek 7: a building); no own exit = out unchanged (the last point)
  for (let i = 0; i < nav.exits.length; i++) {
    const e = nav.exits[i];
    if (e.team !== team) continue;
    out.x = e.ox; out.z = e.oz;
    break;
  }
  return false;
}

/** Bunker entry of `team` in nav (null = none) */
export const bunkerOf = (nav, team) => (nav ? nav.bunkers.find((q) => q.team === team) ?? null : null);
