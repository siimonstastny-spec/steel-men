// STEEL MEN: Crew - [C138 B1] broadphase of the static obstacles: a uniform grid of square cells over the map, built
// once in buildWorld. Pure simulation: no allocation per query (typed arrays and a query stamp), no three.js / DOM.
//
// Items (ids): 0..staticCount-1 = world.arena.obstacles[id] (the static map obstacles; the obstacles appended after them -
// bunker structure, Steelfront structures, the Defense building, built structures - are NOT in the grid and are tested
// one by one by the callers), staticCount.. = world.arena.overheads[id - staticCount] (overhead shapes: shots only).
// [C140] An appended box with `pass` true (rubble of a destroyed Steelfront structure, steelfront.js) blocks no body:
// pushOutOfObstacles skips it; every other caller that walks the appended boxes must skip it too (see the C140 note).
// Every item is listed in each cell its ground rectangle overlaps. The grid covers the union of the items and the arena
// square, so no item lies outside it.
//
// Determinism: a cast keeps the nearest hit by (t, id) - the same winner the old loop over the array in index order had
// (strict < kept the first of equal t) - so the result does not depend on the cell walk. collideBody's gather returns
// the candidate ids sorted ascending: pushes run in index order like the old loop over the same boxes.

import { segmentAabb, segmentCylinder, pushCircleOutOfRect } from './collision.js';

/**
 * Builds the grid over obstacles[0..staticCount) and overheads (null when there are fewer than minItems items: the
 * callers then loop over the arrays as before). half = half the arena square; pad = m of margin round the items.
 */
export function buildObstacleGrid(obstacles, staticCount, overheads, half, cell, minItems, pad) {
  const n = staticCount + overheads.length;
  if (n < minItems || !(cell > 0)) return null;
  const item = (id) => (id < staticCount ? obstacles[id] : overheads[id - staticCount]);
  let minX = -half, minZ = -half, maxX = half, maxZ = half;
  for (let id = 0; id < n; id++) {
    const o = item(id);
    if (o.minX < minX) minX = o.minX;
    if (o.minZ < minZ) minZ = o.minZ;
    if (o.maxX > maxX) maxX = o.maxX;
    if (o.maxZ > maxZ) maxZ = o.maxZ;
  }
  minX -= pad; minZ -= pad; maxX += pad; maxZ += pad;
  const cols = Math.max(1, Math.ceil((maxX - minX) / cell));
  const rows = Math.max(1, Math.ceil((maxZ - minZ) / cell));
  const cellOf = (v, o, count) => {
    const c = Math.floor((v - o) / cell);
    return c < 0 ? 0 : c >= count ? count - 1 : c;
  };
  // counting pass, then the lists (cell-major, ids ascending inside a cell)
  const start = new Int32Array(cols * rows + 1);
  for (let id = 0; id < n; id++) {
    const o = item(id);
    const i0 = cellOf(o.minX, minX, cols), i1 = cellOf(o.maxX, minX, cols);
    const k0 = cellOf(o.minZ, minZ, rows), k1 = cellOf(o.maxZ, minZ, rows);
    for (let k = k0; k <= k1; k++) for (let i = i0; i <= i1; i++) start[k * cols + i + 1]++;
  }
  for (let c = 0; c < cols * rows; c++) start[c + 1] += start[c];
  const items = new Int32Array(start[cols * rows]);
  const fill = start.slice(0, cols * rows);
  for (let id = 0; id < n; id++) {
    const o = item(id);
    const i0 = cellOf(o.minX, minX, cols), i1 = cellOf(o.maxX, minX, cols);
    const k0 = cellOf(o.minZ, minZ, rows), k1 = cellOf(o.maxZ, minZ, rows);
    for (let k = k0; k <= k1; k++) for (let i = i0; i <= i1; i++) items[fill[k * cols + i]++] = id;
  }
  return {
    minX, minZ, maxX, maxZ, cell, cols, rows, start, items, staticCount, count: n,
    stamp: new Uint32Array(n),   // id -> last query that saw it
    query: 0,
    found: new Int32Array(n),    // gather output (collideBody)
    outer: new Int32Array(n),    // [C138 QA] second gather buffer for a caller that gathers again inside its loop
  };
}

/** Next query stamp (wraps: the stamps are cleared once every 2^32 - 1 queries) */
function nextQuery(g) {
  g.query = (g.query + 1) >>> 0;
  if (g.query === 0) { g.stamp.fill(0); g.query = 1; }
  return g.query;
}

/** Entry t of the segment into obstacle / overhead o (box or cylinder), -1 = miss */
export function castObstacle(o, x0, y0, z0, dx, dy, dz) {
  return o.r !== undefined
    ? segmentCylinder(x0, y0, z0, dx, dy, dz, o.cx, o.cz, o.r, o.minY, o.maxY)
    : segmentAabb(x0, y0, z0, dx, dy, dz, o.minX, o.minY, o.minZ, o.maxX, o.maxY, o.maxZ);
}

const T_SLACK = 1e-9;   // numeric tolerance of the cell walk's stop (segment t units; not tuning)

/** Result of castGrid: the winning id (-1 = none) and its t */
export const gridHit = { id: -1, t: 1 };

/**
 * Segment (x0, y0, z0) + (dx, dy, dz) * t, t in [0, 1], through the grid's items: the nearest item entered before
 * `tLimit` (ties: the lower id). Writes gridHit { id, t }; returns gridHit.id. Walks the cells along the segment's
 * ground projection (DDA) and stops once the next cell starts beyond the best t (an item entered earlier overlaps a
 * cell already walked: its entry point lies in it).
 */
export function castGrid(g, obstacles, overheads, x0, y0, z0, dx, dy, dz, tLimit) {
  gridHit.id = -1;
  gridHit.t = tLimit;
  // clip the ground projection to the grid rectangle
  let t0 = 0, t1 = 1;
  if (dx === 0) { if (x0 < g.minX || x0 > g.maxX) return -1; } else {
    let a = (g.minX - x0) / dx, b = (g.maxX - x0) / dx;
    if (a > b) { const s = a; a = b; b = s; }
    if (a > t0) t0 = a;
    if (b < t1) t1 = b;
  }
  if (dz === 0) { if (z0 < g.minZ || z0 > g.maxZ) return -1; } else {
    let a = (g.minZ - z0) / dz, b = (g.maxZ - z0) / dz;
    if (a > b) { const s = a; a = b; b = s; }
    if (a > t0) t0 = a;
    if (b < t1) t1 = b;
  }
  if (t0 > t1 || t0 >= gridHit.t) return -1;
  const q = nextQuery(g);
  const cell = g.cell, cols = g.cols, rows = g.rows, sc = g.staticCount;
  let ix = Math.floor((x0 + dx * t0 - g.minX) / cell);
  let iz = Math.floor((z0 + dz * t0 - g.minZ) / cell);
  if (ix < 0) ix = 0; else if (ix >= cols) ix = cols - 1;
  if (iz < 0) iz = 0; else if (iz >= rows) iz = rows - 1;
  const stepX = dx > 0 ? 1 : dx < 0 ? -1 : 0;
  const stepZ = dz > 0 ? 1 : dz < 0 ? -1 : 0;
  let tMaxX = stepX > 0 ? (g.minX + (ix + 1) * cell - x0) / dx : stepX < 0 ? (g.minX + ix * cell - x0) / dx : Infinity;
  let tMaxZ = stepZ > 0 ? (g.minZ + (iz + 1) * cell - z0) / dz : stepZ < 0 ? (g.minZ + iz * cell - z0) / dz : Infinity;
  const tDeltaX = stepX !== 0 ? cell / Math.abs(dx) : Infinity;
  const tDeltaZ = stepZ !== 0 ? cell / Math.abs(dz) : Infinity;
  const start = g.start, items = g.items, stamp = g.stamp;
  for (;;) {
    const c = iz * cols + ix;
    for (let k = start[c], e = start[c + 1]; k < e; k++) {
      const id = items[k];
      if (stamp[id] === q) continue;
      stamp[id] = q;
      const o = id < sc ? obstacles[id] : overheads[id - sc];
      const t = castObstacle(o, x0, y0, z0, dx, dy, dz);
      if (t >= 0 && (t < gridHit.t || (t === gridHit.t && gridHit.id >= 0 && id < gridHit.id))) { gridHit.t = t; gridHit.id = id; }
    }
    const next = tMaxX < tMaxZ ? tMaxX : tMaxZ;
    // [C138 QA 2] tMax* are running sums (a few ulps off the exact boundary): stop a little late, never early - an
    // extra cell only tests more items, the (t, id) winner stays the linear loop's
    if (next > t1 + T_SLACK || next > gridHit.t + T_SLACK) break;
    if (tMaxX < tMaxZ) {
      ix += stepX; tMaxX += tDeltaX;
      if (ix < 0 || ix >= cols) break;
    } else {
      iz += stepZ; tMaxZ += tDeltaZ;
      if (iz < 0 || iz >= rows) break;
    }
  }
  return gridHit.id;
}

/**
 * Ids of the static walk obstacles (id < staticCount) whose cells meet the ground rectangle [x0, x1] x [z0, z1], sorted
 * ascending, into `found` (default g.found; g.outer for an outer loop that calls another gather inside); returns their
 * count. Every obstacle overlapping the rectangle is in the result (more may be: whole cells). No allocation.
 */
export function gatherStatic(g, x0, z0, x1, z1, found = g.found) {
  const q = nextQuery(g);
  const cell = g.cell, cols = g.cols, rows = g.rows, sc = g.staticCount;
  if (x0 > x1) { const s = x0; x0 = x1; x1 = s; }
  if (z0 > z1) { const s = z0; z0 = z1; z1 = s; }
  let i0 = Math.floor((x0 - g.minX) / cell), i1 = Math.floor((x1 - g.minX) / cell);
  let k0 = Math.floor((z0 - g.minZ) / cell), k1 = Math.floor((z1 - g.minZ) / cell);
  if (i0 < 0) i0 = 0; if (k0 < 0) k0 = 0;
  if (i1 >= cols) i1 = cols - 1; if (k1 >= rows) k1 = rows - 1;
  if (i1 < i0 || k1 < k0) return 0;
  const start = g.start, items = g.items, stamp = g.stamp;
  let n = 0;
  for (let k = k0; k <= k1; k++) for (let i = i0; i <= i1; i++) {
    const c = k * cols + i;
    for (let p = start[c], e = start[c + 1]; p < e; p++) {
      const id = items[p];
      if (id >= sc || stamp[id] === q) continue;
      stamp[id] = q;
      // insertion into the sorted run (a handful of ids per query)
      let j = n++;
      while (j > 0 && found[j - 1] > id) { found[j] = found[j - 1]; j--; }
      found[j] = id;
    }
  }
  return n;
}

/**
 * [C138 QA 2] gatherStatic round the ground segment (x0, z0) -> (x1, z1) grown by `grow` on every side (the rectangle
 * from the min / max of the ends: a segment towards -x / -z must grow too, not shrink). Returns the count in `found`.
 */
export function gatherSegment(g, x0, z0, x1, z1, grow, found = g.found) {
  const ax = x0 < x1 ? x0 : x1, bx = x0 < x1 ? x1 : x0;
  const az = z0 < z1 ? z0 : z1, bz = z0 < z1 ? z1 : z0;
  return gatherStatic(g, ax - grow, az - grow, bx + grow, bz + grow, found);
}

/**
 * [C138 QA] Pushes circle p (x, z; radius r) out of the ground rectangles of world.arena.obstacles in index order -
 * exactly the old loop `for (o of obstacles) pushCircleOutOfRect(p, r, o...)` (cylinders as their square, like it).
 * With a grid only the static boxes within r + margin of the start are pushed; a circle carried farther than margin is
 * put back and runs the whole static list. The obstacles appended after the static ones follow one by one.
 */
export function pushOutOfObstacles(arena, p, r, margin) {
  if (!(margin > 0)) margin = 0;   // no margin given: every push past the start falls back to the whole list
  const obs = arena.obstacles;
  const g = arena.obstacleGrid;
  let from = 0;
  if (g) {
    const x0 = p.x, z0 = p.z, reach = r + margin;
    const n = gatherStatic(g, x0 - reach, z0 - reach, x0 + reach, z0 + reach);
    const found = g.found;
    let k = 0;
    for (; k < n; k++) {
      const o = obs[found[k]];
      pushCircleOutOfRect(p, r, o.minX, o.minZ, o.maxX, o.maxZ);
      if (Math.abs(p.x - x0) > margin || Math.abs(p.z - z0) > margin) break;
    }
    if (k < n) {
      p.x = x0; p.z = z0;
      for (let i = 0; i < g.staticCount; i++) {
        const o = obs[i];
        pushCircleOutOfRect(p, r, o.minX, o.minZ, o.maxX, o.maxZ);
      }
    }
    from = g.staticCount;
  }
  for (let i = from; i < obs.length; i++) {
    const o = obs[i];
    if (o.pass) continue;   // [C140] a passable appended box (rubble of a destroyed Steelfront structure)
    pushCircleOutOfRect(p, r, o.minX, o.minZ, o.maxX, o.maxZ);
  }
}
