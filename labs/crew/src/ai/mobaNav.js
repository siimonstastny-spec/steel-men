// STEEL MEN: Crew - walking ways of the Steelfront bots (block C130): a coarse grid over the map's box obstacles and lazy
// distance fields towards fixed goal points (jungle camps, boss dens and their rally points, assembly zones, own
// structures). The jungle of steelfront1 is walled (entries 20-22 m wide, the dens open only to the common path), so the
// feelers alone (navigation.js steer) would walk into a wall; a bot far from its goal follows the field instead.
//
//   mobaNav(sim)                          -> the shared grid of this world (built once per world, WeakMap cache)
//   navCarrot(sim, nav, x, z, gx, gz, out) -> true + out { x, z } = a point STEELFRONT_NAV.carrotCells cells down the
//                                            goal's field (or the goal itself when it is that close / in a free line);
//                                            false = no way known (the caller walks straight as before)
//
// The grid blocks a cell whose centre lies inside an obstacle box grown by the mech radius x STEELFRONT_NAV.clearanceShare
// (every box higher than ARENA_AI.feelerHeight - the same rule as the feelers; [C141] a structure's box only while it stands). A
// field depends only on its goal cell, never on when it was built, so the lazy build keeps the
// simulation deterministic. A field = Int16Array of BFS steps (8 neighbours, no corner cutting; -1 = unreachable).
// [round 2, review C130] every fixed goal's field is built at the match start (navPrepare from MobaBrain prepareBots:
// camps, dens, rally points, assembly zones, structures), then the grid is frozen (navFreeze): during play no field is
// built (another goal = walk straight) - no spike in a tick, the same fields in every round / replay. No allocation per tick.
// [C141] Rubble is passable (C140: a destroyed structure's box gets pass = true, maxY 0; user 2026-12-17 'vraky ... budou
// průchozí ... ani pro AI'). The grid keeps the static boxes (nav.base) apart from the structures' boxes (nav.sfBoxes):
// navSync (every entry point) compares each structure box's pass with the state the grid was drawn with; a change (a
// structure fell, or stands again at a round start) redraws nav.blocked and bumps nav.version. Every field remembers the
// version it was built for and is rebuilt in place (no allocation, the same Int16Array) the next time it is read - a
// field depends only on its goal and the standing structures, never on when it was rebuilt: deterministic. Mech wrecks
// were never on the grid (bodies, not boxes).

import { STEELFRONT_NAV } from '../config.js';

const NB_C = [1, -1, 0, 0, 1, 1, -1, -1];   // 8 grid neighbours: 4 straight, then 4 diagonal
const NB_R = [0, 0, 1, -1, 1, -1, 1, -1];
const STRAIGHT = 4;
const UNREACHED = -1;

const cache = new WeakMap();   // world -> nav (one grid per prepared world; tests build many worlds)

/** The bots' grid of sim's world (built at the first call: allocation here only) */
export function mobaNav(sim) {
  const world = sim.world;
  let nav = cache.get(world);
  if (nav) return nav;
  const C = STEELFRONT_NAV;
  const half = world.arena.half;
  const cell = C.cell;
  const cols = Math.max(1, Math.ceil((2 * half) / cell));
  const n = cols * cols;
  const origin = -half;
  const clear = sim.rules.mech.radius * C.clearanceShare;
  const base = new Uint8Array(n);   // [C141] the arena's edge + every box that is not a structure (never changes)
  const low = sim.rules.ai.feelerHeight;
  const lim = half - sim.rules.mech.radius;
  // the arena's edge
  for (let r = 0; r < cols; r++) {
    const z = origin + (r + 0.5) * cell;
    for (let c = 0; c < cols; c++) {
      const x = origin + (c + 0.5) * cell;
      if (x < -lim || x > lim || z < -lim || z > lim) base[r * cols + c] = 1;
    }
  }
  // every box that blocks walking, grown by the clearance (cell ranges: no full scan per cell); [C141] a Steelfront
  // structure's box (box.sf = its index, steelfrontWorld.js) goes to sfBoxes and is drawn by drawBlocked while it stands
  const obs = world.arena.obstacles;
  const sfBoxes = [];
  for (let k = 0; k < obs.length; k++) {
    const b = obs[k];
    if (Number.isInteger(b.sf)) { sfBoxes.push(b); continue; }
    if (b.pass || !(b.maxY > low)) continue;
    markBox(base, b, clear, origin, cell, cols);
  }
  nav = { cell, cols, origin, clear, base, blocked: new Uint8Array(n), sfBoxes, sfPass: new Uint8Array(sfBoxes.length), low,
    version: 0, queue: new Int32Array(n), fields: new Map(), fieldVer: new Map(), laneFields: new Map(), laneMeta: new Map(),
    frozen: false, tick: 0, budgetTick: -1, rebuilds: 0 };
  drawBlocked(nav);
  cache.set(world, nav);
  return nav;
}

function clampCell(v, cols) { return v < 0 ? 0 : v >= cols ? cols - 1 : v; }

/** Marks the cells whose centre lies inside box b grown by `clear` */
function markBox(blocked, b, clear, origin, cell, cols) {
  const c0 = clampCell(Math.floor((b.minX - clear - origin) / cell), cols);
  const c1 = clampCell(Math.floor((b.maxX + clear - origin) / cell), cols);
  const r0 = clampCell(Math.floor((b.minZ - clear - origin) / cell), cols);
  const r1 = clampCell(Math.floor((b.maxZ + clear - origin) / cell), cols);
  for (let r = r0; r <= r1; r++) {
    const z = origin + (r + 0.5) * cell;
    if (z <= b.minZ - clear || z >= b.maxZ + clear) continue;
    for (let c = c0; c <= c1; c++) {
      const x = origin + (c + 0.5) * cell;
      if (x <= b.minX - clear || x >= b.maxX + clear) continue;
      blocked[r * cols + c] = 1;
    }
  }
}

/** [C141] nav.blocked = base + every standing structure box (pass false, high enough); remembers the pass states */
function drawBlocked(nav) {
  nav.blocked.set(nav.base);
  const S = nav.sfBoxes;
  for (let k = 0; k < S.length; k++) {
    const b = S[k];
    nav.sfPass[k] = b.pass ? 1 : 0;
    if (b.pass || !(b.maxY > nav.low)) continue;
    markBox(nav.blocked, b, nav.clear, nav.origin, nav.cell, nav.cols);
  }
}

/**
 * [C141] A structure fell (rubble, passable) or stands again (round start) since the grid was drawn: redraw it and bump
 * nav.version (fields rebuild themselves when next read). Cheap when nothing changed (one compare per structure).
 */
export function navSync(nav) {
  const S = nav.sfBoxes;
  for (let k = 0; k < S.length; k++) {
    if ((S[k].pass ? 1 : 0) !== nav.sfPass[k]) {
      drawBlocked(nav);
      nav.version++;
      return true;
    }
  }
  return false;
}

/** Cell index of (x, z) */
export function cellOf(nav, x, z) {
  const c = clampCell(Math.floor((x - nav.origin) / nav.cell), nav.cols);
  const r = clampCell(Math.floor((z - nav.origin) / nav.cell), nav.cols);
  return r * nav.cols + c;
}

/**
 * The free cell at (x, z), else the free one nearest to (x, z) (centre distance; ties: row order) within
 * STEELFRONT_NAV.seedRings rings; -1 = none. [round 3] Nearest, not the first in row order (that could lie behind a wall).
 */
const freeIn = (nav, field, i) => nav.blocked[i] === 0 && (field === null || field[i] >= 0);
function nearFree(nav, x, z, field = null) {
  const i0 = cellOf(nav, x, z);
  if (freeIn(nav, field, i0)) return i0;
  const cols = nav.cols;
  const c0 = i0 % cols, r0 = (i0 - c0) / cols;
  const rings = STEELFRONT_NAV.seedRings;
  let best = -1, bestD = Infinity;
  for (let r = r0 - rings; r <= r0 + rings; r++) {
    for (let c = c0 - rings; c <= c0 + rings; c++) {
      if (r < 0 || c < 0 || r >= cols || c >= cols) continue;
      const i = r * cols + c;
      if (!freeIn(nav, field, i)) continue;
      const dx = nav.origin + (c + 0.5) * nav.cell - x, dz = nav.origin + (r + 0.5) * nav.cell - z;
      const d = dx * dx + dz * dz;
      if (d < bestD) { bestD = d; best = i; }
    }
  }
  return best;
}

/** [round 3] Next cell down field f from cell i (8 neighbours, no corner cutting); -1 = none (goal or dead end) */
function stepDown(nav, f, i) {
  const cols = nav.cols;
  const c = i % cols, r = (i - c) / cols;
  let best = -1, bestD = f[i];
  for (let k = 0; k < NB_C.length; k++) {
    const nc = c + NB_C[k], nr = r + NB_R[k];
    if (nc < 0 || nr < 0 || nc >= cols || nr >= cols) continue;
    const j = nr * cols + nc;
    const dj = f[j];
    if (dj < 0 || dj >= bestD) continue;
    if (k >= STRAIGHT && (f[r * cols + nc] < 0 || f[nr * cols + c] < 0)) continue;
    bestD = dj; best = j;
  }
  return best;
}

/**
 * [C141 round 2] The simulation tick the bots work in now (MobaPlan.tick): the rebuild budget counts per tick. Review
 * round 2: after a structure fell, pickCamp (navSteps for every camp) rebuilt every camp field in ONE tick (a spike).
 */
export function navTick(nav, tick) { nav.tick = tick; }

/** [C141 round 2] May a stale field be rebuilt in this tick (STEELFRONT_NAV.rebuildsPerTick); counts it */
function mayRebuild(nav) {
  if (nav.budgetTick !== nav.tick) { nav.budgetTick = nav.tick; nav.rebuilds = 0; }
  if (nav.rebuilds >= STEELFRONT_NAV.rebuildsPerTick) return false;
  nav.rebuilds++;
  return true;
}

/**
 * Distance field towards goal cell g (built on its first use, then cached for the match). [C141] nav.fieldVer holds the
 * grid version it was drawn for: an older one (a structure fell since) is rebuilt in place now - [round 2] within the
 * tick's budget; over it null (the caller walks straight / measures straight this tick, the next tick rebuilds it).
 * nav.fields stays goal cell -> Int16Array (tests read it).
 */
function fieldFor(nav, g) {
  navSync(nav);
  const f0 = nav.fields.get(g);
  if (f0) {
    if (nav.fieldVer.get(g) !== nav.version) {
      if (!mayRebuild(nav)) return null;
      seedGoal(nav, f0, g);
      nav.fieldVer.set(g, nav.version);
    }
    return f0;
  }
  // [round 2] after navFreeze (the match start) no field is built any more: the same fields in every round and replay
  if (nav.frozen || nav.fields.size >= STEELFRONT_NAV.maxFields) return null;   // walk straight
  const f = new Int16Array(nav.cols * nav.cols);
  seedGoal(nav, f, g);
  nav.fields.set(g, f);
  nav.fieldVer.set(g, nav.version);
  return f;
}

/** [C141] (Re)fills field f towards goal cell g (BFS from g; a goal cell blocked now: from it anyway, as when built) */
function seedGoal(nav, f, g) {
  f.fill(UNREACHED);
  f[g] = 0;
  nav.queue[0] = g;
  bfs(nav, f, 1);
}

/** BFS over the free cells from the `tail` seeds already in nav.queue (their f = 0) - fills f */
function bfs(nav, f, tail) {
  const cols = nav.cols;
  const queue = nav.queue, blocked = nav.blocked;
  let head = 0;
  while (head < tail) {
    const i = queue[head++];
    const c = i % cols, r = (i - c) / cols;
    const d = f[i] + 1;
    for (let k = 0; k < NB_C.length; k++) {
      const nc = c + NB_C[k], nr = r + NB_R[k];
      if (nc < 0 || nr < 0 || nc >= cols || nr >= cols) continue;
      const j = nr * cols + nc;
      if (f[j] !== UNREACHED || blocked[j] === 1) continue;
      if (k >= STRAIGHT && (blocked[r * cols + nc] === 1 || blocked[nr * cols + c] === 1)) continue;   // no corner cutting
      f[j] = d;
      queue[tail++] = j;
    }
  }
}

/**
 * [C130 round 5] Field towards a whole lane (every free cell along its polyline is a goal, f = 0), keyed by the lane
 * index (nav.laneFields). QA round 4: mech 5 stood 305 s at (-165, -273) inside jungle_top_b, 6 m behind the wall along
 * the top lane - its lane point had no field and the straight walk went into the wall. Built at match start (prepareNav).
 */
export function navPrepareLane(nav, lane, points) {
  navSync(nav);
  if (nav.frozen || nav.laneFields.has(lane)) return;
  const f = new Int16Array(nav.cols * nav.cols);
  if (!seedLane(nav, f, points)) return;
  nav.laneFields.set(lane, f);   // [C141 round 2] lane -> Int16Array as in C130 (tests read it); version / points apart
  nav.laneMeta.set(lane, { points, version: nav.version });
}

/** [C141] (Re)fills lane field f from every free cell along the polyline; false = no free cell on it */
function seedLane(nav, f, points) {
  f.fill(UNREACHED);
  let tail = 0;
  for (let k = 0; k + 1 < points.length; k++) {
    const a = points[k], b = points[k + 1];
    const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / (nav.cell * STEELFRONT_NAV.lineStep)));
    for (let s = 0; s <= n; s++) {
      const i = cellOf(nav, a.x + (b.x - a.x) * (s / n), a.z + (b.z - a.z) * (s / n));
      if (i < 0 || nav.blocked[i] === 1 || f[i] === 0) continue;
      f[i] = 0;
      nav.queue[tail++] = i;
    }
  }
  if (tail === 0) return false;
  bfs(nav, f, tail);
  return true;
}

/** [C141] Lane field of `lane` for the current grid (rebuilt in place after a structure fell); null = none */
function laneField(nav, lane) {
  navSync(nav);
  const f = nav.laneFields.get(lane);
  if (!f) return null;
  const e = nav.laneMeta.get(lane);
  if (e.version !== nav.version) {
    if (!mayRebuild(nav)) return null;   // [round 2] budget per tick
    seedLane(nav, f, e.points);
    e.version = nav.version;
  }
  return f;
}

/**
 * [C130 round 5] Walking point from (x, z) back onto lane `lane` (navPrepareLane) -> out, like navCarrot; false = no
 * field / off the grid / already on the lane (f = 0: walk on to the lane goal straight)
 */
export function navLaneCarrot(nav, lane, x, z, out) {
  const f = laneField(nav, lane);
  if (!f) return false;
  let i = nearFree(nav, x, z, f);
  if (i < 0 || f[i] <= 0) return false;
  const own = cellOf(nav, x, z);
  let pick = i;
  if (i === own) { const j = stepDown(nav, f, i); if (j < 0) return false; pick = j; i = j; }
  for (let s = 1; s < STEELFRONT_NAV.carrotCells && f[i] > 0; s++) {
    const j = stepDown(nav, f, i);
    if (j < 0) break;
    i = j;
    if (!lineFreeFrom(nav, x, z, cellX(nav, j), cellZ(nav, j), own)) break;
    pick = j;
  }
  out.x = cellX(nav, pick);
  out.z = cellZ(nav, pick);
  out.steps = f[pick];
  return true;
}

/**
 * Walking point from (x, z) towards (gx, gz) down the goal's field: [round 3] the FARTHEST of the next
 * STEELFRONT_NAV.carrotCells path cells that the bot reaches in a free straight line (lineFree from its position; the
 * cell it stands in does not count - a bot pressed to a wall stands in the clearance band), else the first path cell
 * (QA C130 round 2: the 6th cell lay behind a wall corner, the bot walked straight into the wall and stood). The goal
 * itself when it is on the path and in a free line. Writes out.x / out.z; false = the goal or the start is off the grid's
 * free cells (walk straight). out.steps = grid steps left (a rough way length: x cell m).
 */
export function navCarrot(sim, nav, x, z, gx, gz, out) {
  navSync(nav);   // [C141] before the goal cell: rubble is free
  const g = nearFree(nav, gx, gz);
  if (g < 0) return false;
  const f = fieldFor(nav, g);
  if (!f) return false;
  let i = nearFree(nav, x, z, f);
  if (i < 0) return false;
  out.steps = f[i];
  const own = cellOf(nav, x, z);
  // first candidate: the start cell when the bot is not in it (pushed off a blocked cell), else the first step
  let pick = i;
  if (i === own) {
    const j = f[i] > 0 ? stepDown(nav, f, i) : -1;
    if (j < 0) { out.x = gx; out.z = gz; return true; }   // at the goal cell
    pick = j; i = j;
  }
  let goal = f[pick] === 0 && lineFreeFrom(nav, x, z, gx, gz, own);
  for (let s = 1; s < STEELFRONT_NAV.carrotCells && f[i] > 0; s++) {
    const j = stepDown(nav, f, i);
    if (j < 0) break;
    i = j;
    if (!lineFreeFrom(nav, x, z, cellX(nav, j), cellZ(nav, j), own)) break;   // behind a corner: keep the last seen cell
    pick = j;
    if (f[j] === 0) goal = lineFreeFrom(nav, x, z, gx, gz, own);
  }
  if (goal) { out.x = gx; out.z = gz; return true; }
  out.x = cellX(nav, pick);
  out.z = cellZ(nav, pick);
  return true;
}

const cellX = (nav, i) => nav.origin + ((i % nav.cols) + 0.5) * nav.cell;
const cellZ = (nav, i) => nav.origin + (Math.floor(i / nav.cols) + 0.5) * nav.cell;

/** lineFree, but samples in cell `skip` (the bot's own cell) do not block */
function lineFreeFrom(nav, x0, z0, x1, z1, skip) {
  const dx = x1 - x0, dz = z1 - z0;
  const len = Math.sqrt(dx * dx + dz * dz);
  const n = Math.max(1, Math.ceil(len / (nav.cell * STEELFRONT_NAV.lineStep)));
  for (let s = 0; s <= n; s++) {
    const k = cellOf(nav, x0 + dx * (s / n), z0 + dz * (s / n));
    if (k !== skip && nav.blocked[k] === 1) return false;
  }
  return true;
}

/** [round 2] Builds the field towards (gx, gz) now (match start; nothing once frozen) */
export function navPrepare(nav, gx, gz) {
  navSync(nav);
  const g = nearFree(nav, gx, gz);
  if (g >= 0) fieldFor(nav, g);
}

/** [round 2] No more fields from now on (every goal of the match was prepared): the grid is the same in every round */
export function navFreeze(nav) { nav.frozen = true; }

/** Grid steps from (x, z) to (gx, gz) along the goal's field (-1 = unknown / unreachable) - choosing among goals */
export function navSteps(sim, nav, x, z, gx, gz) {
  navSync(nav);
  const g = nearFree(nav, gx, gz);
  if (g < 0) return -1;
  const f = fieldFor(nav, g);
  if (!f) return -1;
  const i = nearFree(nav, x, z, f);
  return i < 0 ? -1 : f[i];
}

/** Is the ground segment (x0, z0) -> (x1, z1) over free cells only (samples every lineStep x cell)? */
export function lineFree(nav, x0, z0, x1, z1) {
  navSync(nav);   // [C141] rubble of a fallen structure is free
  const dx = x1 - x0, dz = z1 - z0;
  const len = Math.sqrt(dx * dx + dz * dz);
  const step = nav.cell * STEELFRONT_NAV.lineStep;
  const n = Math.max(1, Math.ceil(len / step));
  for (let s = 0; s <= n; s++) {
    const t = s / n;
    if (nav.blocked[cellOf(nav, x0 + dx * t, z0 + dz * t)] === 1) return false;
  }
  return true;
}
