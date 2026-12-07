// STEEL MEN: Crew - flow fields towards the mechs (block C24, QA fix): a monster chasing a mech it cannot walk to in a
// straight line (the building, a low wall or a block in between) follows the field of that mech instead of walking into
// the obstacle. Same grid as the building's flow field (world.defense.flow: rules.defense.flowCell, obstacles grown by
// flowClearance), but the building is an obstacle here.
//
// One field per mech, rebuilt lazily: only while a monster asked for it in the last refresh period (mechFlowWanted), only
// when the mech moved to another cell, at most every rules.defense.mechFlowRefreshSeconds per mech and at most ONE
// rebuild per tick (round robin over the mechs) - a Dijkstra over the grid (~4 000 cells) into preallocated typed arrays:
// no allocation per tick, deterministic (fixed order, no randomness).
//
// Blocked cells point out to the nearest free cell (static, computed once); free cells point to their cheapest neighbour;
// the mech's own cells and unreachable cells have no direction (0, 0): the monster walks straight at the mech there.
//
// sim.monsters.mechFlow = { cols, cell, origin, blocked, escapeX, escapeZ, fields[mech], heapK, heapV, refreshTicks,
//   cursor }; fields[i] = { cols, cell, origin, dist, dirX, dirZ (flowDirection reads these), goal (cell of the last build,
//   -1 = none), builtTick, wantedTick }

import { flowDirection } from './defenseWorld.js';

const EPS = 1e-6;
const SQRT2 = Math.SQRT2;
const NB_C = [1, -1, 0, 0, 1, 1, -1, -1];   // 8 grid neighbours: 4 straight, then 4 diagonal
const NB_R = [0, 0, 1, -1, 1, -1, 1, -1];
const STRAIGHT = 4;
const SEED_RINGS = 2;        // a mech standing in a blocked cell: the free cells this many rings around it are the goal
const HEAP_PER_CELL = 8;     // lazy Dijkstra: at most one heap entry per relaxed edge

/** The per-mech fields over the building flow field's grid (once per simulation; allocation is fine here) */
export function createMechFlow(world, rules, mechCount) {
  const base = world.defense.flow;
  const R = rules.defense;
  const cols = base.cols, cell = base.cell, origin = base.origin;
  const n = cols * cols;
  const clearance = R.flowClearance;
  const obstacles = world.arena.obstacles;   // the building's box is among them (and blocks here)
  const blocked = new Uint8Array(n);
  for (let r = 0; r < cols; r++) {
    const z = origin + (r + 0.5) * cell;
    for (let c = 0; c < cols; c++) {
      const x = origin + (c + 0.5) * cell;
      for (let k = 0; k < obstacles.length; k++) {
        const o = obstacles[k];
        if (x > o.minX - clearance && x < o.maxX + clearance && z > o.minZ - clearance && z < o.maxZ + clearance) {
          blocked[r * cols + c] = 1;
          break;
        }
      }
    }
  }
  // blocked cells: out to the nearest free cell (breadth first from the free ones, straight neighbours)
  const escapeX = new Float32Array(n), escapeZ = new Float32Array(n);
  const queue = new Int32Array(n);
  const seen = new Uint8Array(n);
  let head = 0, tail = 0;
  for (let i = 0; i < n; i++) {
    if (!blocked[i]) { seen[i] = 1; continue; }
    const c = i % cols, r = (i - c) / cols;
    for (let k = 0; k < STRAIGHT; k++) {
      if (!isFree(blocked, cols, c + NB_C[k], r + NB_R[k])) continue;
      escapeX[i] = NB_C[k]; escapeZ[i] = NB_R[k];
      seen[i] = 1;
      queue[tail++] = i;
      break;
    }
  }
  while (head < tail) {
    const i = queue[head++];
    const c = i % cols, r = (i - c) / cols;
    for (let k = 0; k < STRAIGHT; k++) {
      const nc = c + NB_C[k], nr = r + NB_R[k];
      if (nc < 0 || nr < 0 || nc >= cols || nr >= cols) continue;
      const j = nr * cols + nc;
      if (seen[j]) continue;
      seen[j] = 1;
      escapeX[j] = -NB_C[k]; escapeZ[j] = -NB_R[k];
      queue[tail++] = j;
    }
  }
  const fields = [];
  for (let i = 0; i < mechCount; i++) {
    fields.push({
      cols, cell, origin,
      dist: new Float32Array(n),
      dirX: new Float32Array(n),
      dirZ: new Float32Array(n),
      goal: -1, builtTick: -1, wantedTick: -1,
    });
  }
  const cap = n * HEAP_PER_CELL + cols;
  return {
    cols, cell, origin, blocked, escapeX, escapeZ, fields,
    heapK: new Float32Array(cap), heapV: new Int32Array(cap),
    refreshTicks: Math.max(1, Math.round(R.mechFlowRefreshSeconds * rules.sim.hz)),
    cursor: 0,
  };
}

/** Round start: no field built, none wanted */
export function resetMechFlow(mf) {
  for (let i = 0; i < mf.fields.length; i++) {
    const f = mf.fields[i];
    f.goal = -1; f.builtTick = -1; f.wantedTick = -1;
  }
  mf.cursor = 0;
}

/** A monster wants the field of mech i (rebuilt from the next tick on when the mech moved) */
export function mechFlowWanted(sim, i) {
  sim.monsters.mechFlow.fields[i].wantedTick = sim.tick;
}

/**
 * Direction along mech i's field at (x, z) into out { x, z }. Returns false when the field is not built yet or gives no
 * direction there (the mech's own cells, unreachable cells): the caller walks straight at the mech.
 */
export function mechFlowDirection(mf, i, x, z, out) {
  const f = mf.fields[i];
  if (f.goal < 0) return false;
  flowDirection(f, x, z, out);
  return out.x * out.x + out.z * out.z > EPS;
}

/** Rebuilds at most one wanted, outdated field this tick (round robin from mf.cursor); call once per tick */
export function stepMechFlow(sim) {
  const mf = sim.monsters.mechFlow;
  const mechs = sim.mechs;
  const count = mf.fields.length;
  const tick = sim.tick;
  for (let k = 0; k < count; k++) {
    const i = (mf.cursor + k) % count;
    const f = mf.fields[i];
    const m = mechs[i];
    if (!m.alive || f.wantedTick < 0 || tick - f.wantedTick > mf.refreshTicks) continue;
    if (f.builtTick >= 0 && tick - f.builtTick < mf.refreshTicks) continue;
    const goal = cellOf(mf, m.x, m.z);
    if (goal === f.goal) continue;
    build(mf, f, goal);
    f.goal = goal;
    f.builtTick = tick;
    mf.cursor = (i + 1) % count;
    return;
  }
}

/** Adds the fields' state to a state hash */
export function hashMechFlow(mf, add) {
  add(mf.cursor);
  for (let i = 0; i < mf.fields.length; i++) {
    const f = mf.fields[i];
    add(f.goal); add(f.builtTick); add(f.wantedTick);
  }
}

// ---------------------------------------------------------------------------------------------------- internals

function isFree(blocked, cols, c, r) {
  return c >= 0 && r >= 0 && c < cols && r < cols && blocked[r * cols + c] === 0;
}

/** May cell (c, r) step to its neighbour k (diagonals only between two free straight neighbours)? */
function canStep(blocked, cols, c, r, k) {
  const nc = c + NB_C[k], nr = r + NB_R[k];
  if (!isFree(blocked, cols, nc, nr)) return false;
  return k < STRAIGHT || (isFree(blocked, cols, nc, r) && isFree(blocked, cols, c, nr));
}

function cellOf(mf, x, z) {
  const last = mf.cols - 1;
  let c = Math.floor((x - mf.origin) / mf.cell);
  let r = Math.floor((z - mf.origin) / mf.cell);
  c = c < 0 ? 0 : c > last ? last : c;
  r = r < 0 ? 0 : r > last ? last : r;
  return r * mf.cols + c;
}

function heapPush(mf, size, key, val) {
  const k = mf.heapK, v = mf.heapV;
  if (size >= k.length) return size;   // cannot happen with HEAP_PER_CELL entries per cell; never grows
  let i = size;
  while (i > 0) {
    const p = (i - 1) >> 1;
    if (k[p] <= key) break;
    k[i] = k[p]; v[i] = v[p];
    i = p;
  }
  k[i] = key; v[i] = val;
  return size + 1;
}

/** Removes the smallest entry (read mf.heapK[0] / mf.heapV[0] before calling); returns the new size */
function heapPop(mf, size) {
  const k = mf.heapK, v = mf.heapV;
  const n = size - 1;
  const lastK = k[n], lastV = v[n];
  if (n > 0) {
    let i = 0;
    for (;;) {
      const l = i * 2 + 1;
      if (l >= n) break;
      const r = l + 1;
      const c = r < n && k[r] < k[l] ? r : l;
      if (k[c] >= lastK) break;
      k[i] = k[c]; v[i] = v[c];
      i = c;
    }
    k[i] = lastK; v[i] = lastV;
  }
  return n;
}

/** Dijkstra from the goal cell (or the free cells around it) and the directions of every cell */
function build(mf, f, goal) {
  const cols = mf.cols;
  const blocked = mf.blocked;
  const dist = f.dist, dirX = f.dirX, dirZ = f.dirZ;
  dist.fill(Infinity);
  let size = 0;
  const gc = goal % cols, gr = (goal - gc) / cols;
  for (let ring = 0; ring <= SEED_RINGS && size === 0; ring++) {
    for (let r = gr - ring; r <= gr + ring; r++) {
      for (let c = gc - ring; c <= gc + ring; c++) {
        if (Math.max(Math.abs(r - gr), Math.abs(c - gc)) !== ring || !isFree(blocked, cols, c, r)) continue;
        const i = r * cols + c;
        dist[i] = 0;
        size = heapPush(mf, size, 0, i);
      }
    }
  }
  while (size > 0) {
    const i = mf.heapV[0];
    const d0 = mf.heapK[0];
    size = heapPop(mf, size);
    const d = dist[i];
    if (d0 > d + EPS) continue;   // stale entry
    const c = i % cols, r = (i - c) / cols;
    for (let k = 0; k < 8; k++) {
      if (!canStep(blocked, cols, c, r, k)) continue;
      const j = (r + NB_R[k]) * cols + (c + NB_C[k]);
      const nd = d + (k < STRAIGHT ? 1 : SQRT2);
      if (nd < dist[j] - EPS) { dist[j] = nd; size = heapPush(mf, size, nd, j); }
    }
  }
  const n = cols * cols;
  for (let i = 0; i < n; i++) {
    if (blocked[i]) { dirX[i] = mf.escapeX[i]; dirZ[i] = mf.escapeZ[i]; continue; }
    dirX[i] = 0; dirZ[i] = 0;
    const di = dist[i];
    if (di === 0 || di === Infinity) continue;   // at the mech / unreachable: straight at the mech
    const c = i % cols, r = (i - c) / cols;
    let best = -1, bestD = di;
    for (let k = 0; k < 8; k++) {
      if (!canStep(blocked, cols, c, r, k)) continue;
      const dj = dist[(r + NB_R[k]) * cols + (c + NB_C[k])];
      if (dj < bestD - EPS) { bestD = dj; best = k; }
    }
    if (best < 0) continue;
    const l = best < STRAIGHT ? 1 : SQRT2;
    dirX[i] = NB_C[best] / l;
    dirZ[i] = NB_R[best] / l;
  }
}
