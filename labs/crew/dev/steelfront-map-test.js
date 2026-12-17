// STEEL MEN: Crew - checks of the real Steelfront map (block C129, data/arenas/<id>.json, default steelfront1): mirror
// symmetry along z = x (team 1 = (x, z) -> (z, x)), free lanes (laneWidth wide, only the structures stand on them), closed
// jungle walls (a segment across the wall line hits a box everywhere except the entries, the entries are open), boss dens
// open only towards the common path, bosses equally far from both main buildings, gaps between the ranges of the first
// towers, assemblies, and the reachability of the lanes, both jungle halves and the bosses from every bay of both bunkers
// (grid, mech radius + clearance, the own team's light barriers passable). Constants: MAP_TEST.steelfront (src/config/maps.js).
// Open dev/steelfront-map-test.html through the local server (?arena=<id>). Output: ALL OK or the list of failures.
// Reads data/steelfront.json for the structures' collision sizes (falls back to MAP_TEST.steelfront.structureBox) and
// [C131] its `models`: every faction of the vote x role has a GLB that loads, the fitted size (SteelfrontView.fitModelScale,
// the same formula the game draws with) against the collision box (STEELFRONT_MODEL_TEST), tower head / assembly floor nodes.
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import * as THREE from 'three';
import { MAP_PATHS, MAP_TEST, MECH_SHAPE, MODEL_ROOT_URL, STEELFRONT_MODEL_TEST, STEELFRONT_MODEL_VIEW } from '../src/config.js';
import { prepareBarriers } from '../src/sim/barriers.js';
import { fitModelScale } from '../src/view/SteelfrontView.js';

const DEFAULT_ARENA = 'steelfront1';
const SF_DATA = 'data/steelfront.json';
const DEG = Math.PI / 180;
const LANE_REACH_STEP = 10;   // m between the lane samples of the reachability check
const SNAP_CELLS = 4;         // a target inside a blocked cell: the nearest free cell within this many cells counts
const TEAMS = 2;

const cfg = MAP_TEST.steelfront;
const out = document.getElementById('out');
const lines = [];
let failures = 0;
const log = (s) => { lines.push(s); out.innerHTML = lines.join('\n'); };
const check = (ok, label, detail = '') => {
  if (!ok) failures++;
  log(`<span class="${ok ? 'ok' : 'bad'}">${ok ? 'OK  ' : 'FAIL'}</span> ${label}${detail ? ` - ${detail}` : ''}`);
};
const info = (s) => log(`<span class="info">    ${s}</span>`);
const list = (errors, max = 12) => errors.slice(0, max).join('; ') + (errors.length > max ? ` (+${errors.length - max})` : '');
const f1 = (v) => v.toFixed(1);
const pt = (p) => `(${f1(p.x)}, ${f1(p.z)})`;

async function fetchJson(path) {
  const res = await fetch(new URL(path, MODEL_ROOT_URL));
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return res.json();
}

// ---- geometry --------------------------------------------------------------------------------------------------------

const boxOf = (x, z, w, d, extra = {}) => ({ minX: x - w / 2, maxX: x + w / 2, minZ: z - d / 2, maxZ: z + d / 2, ...extra });

/** Distance from (x, z) to a box (0 inside) */
function boxDist(b, x, z) {
  const dx = Math.max(b.minX - x, 0, x - b.maxX);
  const dz = Math.max(b.minZ - z, 0, z - b.maxZ);
  return Math.hypot(dx, dz);
}

const nearest = (boxes, x, z) => {
  let best = Infinity, which = null;
  for (const b of boxes) { const d = boxDist(b, x, z); if (d < best) { best = d; which = b; } }
  return { d: best, box: which };
};

/** Parameter t in [0, 1] where the segment (x0, z0) -> (x1, z1) enters the box, Infinity when it misses (2D slabs) */
function segBox(x0, z0, x1, z1, b) {
  let t0 = 0, t1 = 1;
  const dx = x1 - x0, dz = z1 - z0;
  for (const [p, d, lo, hi] of [[x0, dx, b.minX, b.maxX], [z0, dz, b.minZ, b.maxZ]]) {
    if (Math.abs(d) < 1e-9) { if (p < lo || p > hi) return Infinity; continue; }
    let a = (lo - p) / d, c = (hi - p) / d;
    if (a > c) [a, c] = [c, a];
    t0 = Math.max(t0, a); t1 = Math.min(t1, c);
    if (t0 > t1) return Infinity;
  }
  return t0;
}

const segHitsAny = (boxes, x0, z0, x1, z1) => boxes.some((b) => segBox(x0, z0, x1, z1, b) !== Infinity);

/** Points every `step` m along a polyline (closed = back to the first point), with the segment's unit normal */
function samplePolyline(points, step, closed = false, endSkip = 0) {
  const res = [];
  const n = points.length;
  const segs = closed ? n : n - 1;
  for (let i = 0; i < segs; i++) {
    const a = points[i], b = points[(i + 1) % n];
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    if (len < 1e-6) continue;
    const ux = (b.x - a.x) / len, uz = (b.z - a.z) / len;
    for (let s = endSkip; s <= len - endSkip + 1e-6; s += step) {
      res.push({ x: a.x + ux * s, z: a.z + uz * s, nx: -uz, nz: ux, seg: i });
    }
  }
  return res;
}

/**
 * Cells (keys 'i|k', centres ((i + 0.5) c, (k + 0.5) c), c = cfg.coverCell) whose centre lies inside any box: the area the
 * boxes cover, independent of how it is split into boxes. S maps the cell i|k onto k|i.
 */
function coverage(boxes) {
  const c = cfg.coverCell;
  const cells = new Set();
  for (const b of boxes) {
    for (let k = Math.ceil(b.minZ / c - 0.5); (k + 0.5) * c <= b.maxZ; k++) {
      for (let i = Math.ceil(b.minX / c - 0.5); (i + 0.5) * c <= b.maxX; i++) cells.add(`${i}|${k}`);
    }
  }
  return cells;
}

const mirror = (p) => ({ x: p.z, z: p.x });   // S: team 0 <-> team 1
const near = (a, b, eps = cfg.mirror) => Math.abs(a.x - b.x) <= eps && Math.abs(a.z - b.z) <= eps;
const angleDiff = (a, b) => Math.abs((((a - b) % 360) + 540) % 360 - 180);

// ---- data ------------------------------------------------------------------------------------------------------------

function structureBoxes(sf, sizes) {
  return (sf.structures ?? []).map((s) => {
    const def = sizes[s.type] ?? {};
    const side = cfg.structureBox[s.type] ?? cfg.structureBox.tower;
    const w = def.w ?? side, d = def.d ?? side;
    const odd = Math.round((s.yawDeg ?? 0) / 90) % 2 !== 0;
    return boxOf(s.x, s.z, odd ? d : w, odd ? w : d, { kind: 'structure', id: s.id, team: s.team });
  });
}

/** Bunkers as the simulation prepares them: solid boxes, light barriers per team, bays in the world */
function bunkerWorld(arena) {
  const bunkers = arena.bunkers ?? [];
  const prepared = prepareBarriers(bunkers, arena.id);
  const bays = bunkers.map((b) => {
    const yaw = (b.yawDeg ?? 0) * DEG;
    const c = Math.cos(yaw), s = Math.sin(yaw);
    return (b.bays ?? []).map((q) => ({ x: b.x + q.x * c + q.z * s, z: b.z - q.x * s + q.z * c }));
  });
  return { bunkers, boxes: prepared.boxes, barriers: prepared.barriers, bays };
}

// ---- checks ----------------------------------------------------------------------------------------------------------

function checkSymmetry(arena, sf, obstacles, bw) {
  const eps = cfg.mirror;
  // structures: every team-0 structure has its team-1 twin (id prefix a_ -> b_) at S, same type and lane
  const bad = [];
  const byId = new Map(sf.structures.map((s) => [s.id, s]));
  for (const s of sf.structures.filter((q) => q.team === 0)) {
    const twin = byId.get(s.id.replace(/^a_/, 'b_'));
    if (!twin || twin.team !== 1 || twin.type !== s.type || twin.lane !== s.lane || !near(mirror(s), twin)) bad.push(`${s.id} ${pt(s)}`);
  }
  check(!bad.length && sf.structures.length === 2 * sf.structures.filter((q) => q.team === 0).length,
    'structures: team 1 = mirror of team 0 along z = x', list(bad));

  // bunkers: the area covered by team 1's prepared boxes / barriers = S of team 0's (exits mirrored, not just the centre).
  // [C129 round 2] compared as covered area: yaw 90 and 270 split the outer wall's corner into boxes differently
  const sameBoxes = (A, B) => {
    const a = coverage(A), b = coverage(B);
    if (a.size !== b.size) return false;
    for (const key of a) { const [i, k] = key.split('|'); if (!b.has(`${k}|${i}`)) return false; }
    return true;
  };
  const boxesOfB = (list, i) => list.filter((q) => q.bunker === i);
  const t0 = bw.bunkers.findIndex((b) => b.team === 0), t1 = bw.bunkers.findIndex((b) => b.team === 1);
  const bunkerOk = t0 >= 0 && t1 >= 0 && near(mirror(bw.bunkers[t0]), bw.bunkers[t1])
    && sameBoxes(boxesOfB(bw.boxes, t0), boxesOfB(bw.boxes, t1)) && sameBoxes(boxesOfB(bw.barriers, t0), boxesOfB(bw.barriers, t1))
    && bw.bays[t0].every((p) => bw.bays[t1].some((q) => near(mirror(p), q)));
  check(bunkerOk, 'bunkers: team 1 boxes, barriers and bays = mirror of team 0',
    t0 >= 0 && t1 >= 0 ? `${pt(bw.bunkers[t0])} / ${pt(bw.bunkers[t1])}, yaw ${bw.bunkers[t0].yawDeg} / ${bw.bunkers[t1].yawDeg}` : 'missing bunker');

  // assemblies
  const as = sf.assemblies ?? [];
  const badA = as.filter((a) => a.team === 0 && !as.some((b) => b.team === 1 && near(mirror(a), b))).map(pt);
  check(!badA.length && as.filter((a) => a.team === 1).length === as.filter((a) => a.team === 0).length,
    'assemblies: team 1 = mirror of team 0', list(badA));

  // jungle: camps mirrored with the same difficulty and the other side; bosses on the axis
  const jungle = sf.jungle ?? [];
  const camps = jungle.filter((j) => j.kind === 'camp');
  const badC = camps.filter((c) => !camps.some((o) => o.difficulty === c.difficulty && o.side === 1 - c.side && near(mirror(c), o))).map((c) => c.id);
  check(!badC.length, 'jungle camps: every camp has its mirrored twin (same difficulty, other side)', list(badC));
  const bosses = jungle.filter((j) => j.kind === 'boss');
  const offAxis = bosses.filter((b) => Math.abs(b.x - b.z) > eps).map((b) => `${b.id} ${pt(b)}`);
  check(bosses.length === 2 && !offAxis.length, 'bosses: two, both on the axis z = x', list(offAxis));

  // lanes: S maps every lane onto itself, reversed
  const badL = [];
  for (const lane of sf.lanes ?? []) {
    const p = lane.points, n = p.length;
    if (!p.every((q, i) => near(mirror(q), p[n - 1 - i]))) badL.push(lane.id);
  }
  check(!badL.length && (sf.lanes ?? []).length === 3, 'lanes: three, each = its own mirror reversed', list(badL));

  // obstacles: every box has its mirror (w <-> d, same height)
  const badO = [];
  for (const o of obstacles) {
    if (!obstacles.some((q) => Math.abs(q.x - o.z) <= eps && Math.abs(q.z - o.x) <= eps && Math.abs(q.w - o.d) <= eps
      && Math.abs(q.d - o.w) <= eps && Math.abs(q.h - o.h) <= eps)) badO.push(`(${f1(o.x)}, ${f1(o.z)}) ${f1(o.w)}x${f1(o.d)}`);
  }
  check(!badO.length, `obstacles: all ${obstacles.length} boxes mirrored along z = x`, list(badO));

  // jungle walls: the outline of side 1 = S of side 0's (ids ..._a <-> ..._b)
  const walls = sf.walls ?? [];
  const badW = [];
  for (const w of walls.filter((q) => q.closed && q.side === 0)) {
    const twin = walls.find((q) => q.id === w.id.replace(/_a$/, '_b'));
    if (!twin || twin.points.length !== w.points.length || !w.points.every((p, i) => near(mirror(p), twin.points[i]))) badW.push(w.id);
  }
  check(!badW.length, 'jungle wall outlines: side 1 = mirror of side 0', list(badW));

  // info: the top / bottom symmetry inside a half, M (x, z) -> (-z, -x) (broken on purpose by the middle lane's towers)
  const m = (o) => obstacles.some((q) => Math.abs(q.x + o.z) <= eps && Math.abs(q.z + o.x) <= eps && Math.abs(q.w - o.d) <= eps && Math.abs(q.d - o.w) <= eps);
  info(`top / bottom (M) symmetry: ${obstacles.filter(m).length} / ${obstacles.length} boxes have an M twin (info)`);
}

function checkLanes(arena, sf, blockers) {
  const half = arena.size / 2;
  const need = (sf.laneWidth ?? cfg.laneWidth) / 2;
  for (const lane of sf.lanes ?? []) {
    let worst = Infinity, where = null;
    let outside = 0;
    for (const p of samplePolyline(lane.points, cfg.laneStep)) {
      if (Math.abs(p.x) > half || Math.abs(p.z) > half) outside++;
      const n = nearest(blockers, p.x, p.z);
      if (n.d < worst) { worst = n.d; where = p; }
    }
    check(worst >= need - cfg.mirror && !outside, `lane ${lane.id}: free ${need} m to each side (structures excepted)`,
      `nearest box ${f1(worst)} m at ${where ? pt(where) : '-'}${outside ? `, ${outside} samples outside the map` : ''}`);
  }
}

/**
 * A segment of 2 x rayHalf across the wall line at p: [C129 round 2] only the wall boxes count (an inner block near the
 * wall must not hide a gap), and every wall box it hits must be at least wallMinH high. null = gap, else the lowest hit.
 */
function wallRay(walls, p) {
  const r = cfg.rayHalf;
  let low = null;
  for (const b of walls) {
    if (segBox(p.x - p.nx * r, p.z - p.nz * r, p.x + p.nx * r, p.z + p.nz * r, b) === Infinity) continue;
    if (!low || b.h < low.h) low = b;
  }
  return low;
}

function checkJungleWalls(sf, obstacles, wallBoxes) {
  for (const w of (sf.walls ?? []).filter((q) => q.closed)) {
    const entries = w.entries ?? [];
    const inEntry = (p) => entries.some((e) => Math.hypot(p.x - e.x, p.z - e.z) < e.width / 2 + cfg.wallEnd);
    const gaps = [], low = [];
    for (const p of samplePolyline(w.points, cfg.wallStep, true, cfg.wallEnd)) {
      if (inEntry(p)) continue;
      const hit = wallRay(wallBoxes, p);
      if (!hit) gaps.push(pt(p));
      else if (hit.h < cfg.wallMinH) low.push(`${pt(p)} h ${hit.h}`);
    }
    check(!gaps.length, `jungle wall ${w.id}: no gap except the entries (wall boxes only, ray ±${cfg.rayHalf} m)`, list(gaps));
    check(!low.length, `jungle wall ${w.id}: at least ${cfg.wallMinH} m high`, list(low));
    const shut = entries.map((e) => ({ e, d: nearest(obstacles, e.x, e.z).d })).filter((q) => 2 * q.d < cfg.entryMin);
    const lanes = entries.filter((e) => e.kind === 'lane').length, paths = entries.filter((e) => e.kind === 'path').length;
    check(!shut.length && lanes === 4 && paths === 1, `jungle wall ${w.id}: 4 lane entries + 1 path entry, each open >= ${cfg.entryMin} m`,
      `${lanes} lane / ${paths} path${shut.length ? `; narrow: ${shut.map((q) => `${pt(q.e)} ${f1(2 * q.d)} m`).join(', ')}` : ''}`);
  }
  // the den walls (open polylines) are solid along their whole length
  for (const w of (sf.walls ?? []).filter((q) => !q.closed)) {
    const gaps = [], low = [];
    for (const p of samplePolyline(w.points, cfg.wallStep, false, cfg.wallEnd)) {
      const hit = wallRay(wallBoxes, p);
      if (!hit) gaps.push(pt(p));
      else if (hit.h < cfg.wallMinH) low.push(`${pt(p)} h ${hit.h}`);
    }
    check(!gaps.length && !low.length, `den wall ${w.id}: no gap, at least ${cfg.wallMinH} m high`, list([...gaps, ...low]));
  }
}

function checkDens(arena, sf, obstacles) {
  const half = arena.size / 2;
  const cores = sf.structures.filter((s) => s.type === 'core');
  for (const boss of (sf.jungle ?? []).filter((j) => j.kind === 'boss')) {
    const free = [], wrong = [];
    for (let deg = 0; deg < 360; deg += cfg.denStepDeg) {
      const dx = Math.cos(deg * DEG), dz = Math.sin(deg * DEG);
      const x1 = boss.x + dx * cfg.denRange, z1 = boss.z + dz * cfg.denRange;
      const leaves = Math.abs(x1) > half || Math.abs(z1) > half;   // the map boundary closes the ray
      if (leaves || segHitsAny(obstacles, boss.x, boss.z, x1, z1)) continue;
      free.push(deg);
      if (angleDiff(deg, boss.openingDeg) > cfg.denOpeningDeg) wrong.push(deg);
    }
    const opening = free.some((d) => angleDiff(d, boss.openingDeg) < cfg.denStepDeg);
    check(opening && !wrong.length, `den ${boss.id}: open only towards the path (${boss.openingDeg}° ± ${cfg.denOpeningDeg}°)`,
      `free rays ${free.join(', ') || 'none'}${wrong.length ? `; outside the opening: ${wrong.join(', ')}` : ''}`);
    const n = nearest(obstacles, boss.x, boss.z);
    check(n.d >= (boss.r ?? 0), `den ${boss.id}: fighting circle r ${boss.r} free`, `nearest box ${f1(n.d)} m`);
    if (cores.length === 2) {
      const d0 = Math.hypot(boss.x - cores[0].x, boss.z - cores[0].z), d1 = Math.hypot(boss.x - cores[1].x, boss.z - cores[1].z);
      check(Math.abs(d0 - d1) <= cfg.mirror, `boss ${boss.id}: equally far from both main buildings`, `${f1(d0)} / ${f1(d1)} m`);
    }
  }
}

function checkTowers(sf, range) {
  for (const lane of sf.lanes ?? []) {
    const a = sf.structures.find((s) => s.team === 0 && s.lane === lane.id && /_t1$/.test(s.id));
    const b = sf.structures.find((s) => s.team === 1 && s.lane === lane.id && /_t1$/.test(s.id));
    if (!a || !b) { check(false, `lane ${lane.id}: first towers of both teams`, 'missing'); continue; }
    const gap = Math.hypot(a.x - b.x, a.z - b.z) - 2 * range;
    check(gap > cfg.towerGapMin, `lane ${lane.id}: gap between the first towers' ranges > ${cfg.towerGapMin} m (range ${f1(range)} from data/steelfront.json)`, `${f1(gap)} m`);
  }
}

function checkAssemblies(arena, sf, allBoxes) {
  const half = arena.size / 2;
  for (let team = 0; team < TEAMS; team++) {
    const as = (sf.assemblies ?? []).filter((a) => a.team === team);
    let gap = Infinity;
    for (let i = 0; i < as.length; i++) for (let j = i + 1; j < as.length; j++) gap = Math.min(gap, Math.hypot(as[i].x - as[j].x, as[i].z - as[j].z));
    const bad = as.filter((a) => Math.abs(a.x) + a.r > half || Math.abs(a.z) + a.r > half || nearest(allBoxes, a.x, a.z).d < a.r).map(pt);
    check(as.length === 4 && gap >= cfg.assemblyGap && !bad.length, `team ${team}: 4 assemblies, >= ${cfg.assemblyGap} m apart, free and inside`,
      `${as.length} points, min spacing ${f1(gap)} m${bad.length ? `; blocked: ${bad.join(', ')}` : ''}`);
  }
}

// ---- reachability ----------------------------------------------------------------------------------------------------

function makeGrid(size, cell, boxes, grow) {
  const n = Math.ceil(size / cell);
  const half = size / 2;
  const blocked = new Uint8Array(n * n);
  const centre = (i) => -half + (i + 0.5) * cell;
  for (const b of boxes) {
    const i0 = Math.max(0, Math.floor((b.minX - grow + half) / cell)), i1 = Math.min(n - 1, Math.floor((b.maxX + grow + half) / cell));
    const k0 = Math.max(0, Math.floor((b.minZ - grow + half) / cell)), k1 = Math.min(n - 1, Math.floor((b.maxZ + grow + half) / cell));
    for (let k = k0; k <= k1; k++) for (let i = i0; i <= i1; i++) if (boxDist(b, centre(i), centre(k)) < grow) blocked[k * n + i] = 1;
  }
  return { n, half, cell, blocked, centre };
}

const cellOf = (g, x, z) => {
  const i = Math.floor((x + g.half) / g.cell), k = Math.floor((z + g.half) / g.cell);
  return i < 0 || k < 0 || i >= g.n || k >= g.n ? -1 : k * g.n + i;
};

/** The nearest free cell to (x, z) within SNAP_CELLS, -1 when none */
function freeCell(g, x, z) {
  const c = cellOf(g, x, z);
  if (c < 0) return -1;
  if (!g.blocked[c]) return c;
  const ci = c % g.n, ck = (c - ci) / g.n;
  let best = -1, bestD = Infinity;
  for (let dk = -SNAP_CELLS; dk <= SNAP_CELLS; dk++) {
    for (let di = -SNAP_CELLS; di <= SNAP_CELLS; di++) {
      const i = ci + di, k = ck + dk;
      if (i < 0 || k < 0 || i >= g.n || k >= g.n || g.blocked[k * g.n + i]) continue;
      const d = di * di + dk * dk;
      if (d < bestD) { bestD = d; best = k * g.n + i; }
    }
  }
  return best;
}

/** Breadth-first flood over the free cells (8 neighbours) from the start cells */
function flood(g, starts) {
  const seen = new Uint8Array(g.n * g.n);
  const queue = new Int32Array(g.n * g.n);
  let head = 0, tail = 0;
  for (const s of starts) if (s >= 0 && !seen[s]) { seen[s] = 1; queue[tail++] = s; }
  while (head < tail) {
    const c = queue[head++];
    const ci = c % g.n, ck = (c - ci) / g.n;
    for (let dk = -1; dk <= 1; dk++) {
      for (let di = -1; di <= 1; di++) {
        const i = ci + di, k = ck + dk;
        if ((di === 0 && dk === 0) || i < 0 || k < 0 || i >= g.n || k >= g.n) continue;
        const q = k * g.n + i;
        if (seen[q] || g.blocked[q]) continue;
        seen[q] = 1; queue[tail++] = q;
      }
    }
  }
  return seen;
}

function checkReach(arena, sf, solid, bw) {
  const grow = MECH_SHAPE.radius + cfg.reach.clearance;
  const targets = [];
  for (const lane of sf.lanes ?? []) for (const p of samplePolyline(lane.points, LANE_REACH_STEP)) targets.push({ label: `lane ${lane.id} ${pt(p)}`, x: p.x, z: p.z });
  for (const j of sf.jungle ?? []) targets.push({ label: j.id, x: j.x, z: j.z });
  for (let team = 0; team < TEAMS; team++) {
    const bi = bw.bunkers.findIndex((b) => b.team === team);
    if (bi < 0) { check(false, `team ${team}: bunker for the reachability check`, 'missing'); continue; }
    // the enemy's light barriers block, the own team's let it through
    const g = makeGrid(arena.size, cfg.reach.cell, solid.concat(bw.barriers.filter((q) => q.team !== team)), grow);
    const bays = bw.bays[bi];
    const badBays = [];
    for (let k = 0; k < bays.length; k++) {
      const start = freeCell(g, bays[k].x, bays[k].z);
      if (start < 0) { badBays.push(`bay ${k} blocked`); continue; }
      const seen = flood(g, [start]);
      const miss = targets.filter((t) => { const c = freeCell(g, t.x, t.z); return c < 0 || !seen[c]; }).map((t) => t.label);
      if (miss.length) badBays.push(`bay ${k}: ${list(miss, 6)}`);
    }
    check(!badBays.length, `team ${team}: every bay reaches all lanes, both jungle halves and both bosses (grid ${cfg.reach.cell} m, radius ${f1(grow)} m)`,
      badBays.length ? list(badBays, 4) : `${bays.length} bays x ${targets.length} targets`);
  }
}

/**
 * [C129 round 2] A den is reached only along the common path: the path is cut across (cfg.denCut: dist m from the boss
 * towards the centre, half length) and a flood from the boss must reach no camp and no lane.
 */
function checkDenLeak(arena, sf, solid) {
  const grow = MECH_SHAPE.radius + cfg.reach.clearance;
  const base = makeGrid(arena.size, cfg.reach.cell, solid, grow);
  const targets = [];
  for (const lane of sf.lanes ?? []) for (const p of samplePolyline(lane.points, LANE_REACH_STEP)) targets.push({ label: `lane ${lane.id} ${pt(p)}`, x: p.x, z: p.z });
  for (const j of (sf.jungle ?? []).filter((q) => q.kind === 'camp')) targets.push({ label: j.id, x: j.x, z: j.z });
  for (const boss of (sf.jungle ?? []).filter((j) => j.kind === 'boss')) {
    const g = { ...base, blocked: base.blocked.slice() };
    const dx = Math.cos(boss.openingDeg * DEG), dz = Math.sin(boss.openingDeg * DEG);
    const cx = boss.x + dx * cfg.denCut.dist, cz = boss.z + dz * cfg.denCut.dist;
    // the cut: cells along the perpendicular segment, thick enough that no diagonal step slips through
    for (let s = -cfg.denCut.half; s <= cfg.denCut.half; s += cfg.reach.cell / 4) {
      for (const [ox, oz] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
        const c = cellOf(g, cx - dz * s + ox * g.cell / 2, cz + dx * s + oz * g.cell / 2);
        if (c >= 0) g.blocked[c] = 1;
      }
    }
    const start = freeCell(g, boss.x, boss.z);
    if (start < 0) { check(false, `den ${boss.id}: flood start`, 'boss cell blocked'); continue; }
    const seen = flood(g, [start]);
    const leak = targets.filter((t) => { const c = cellOf(g, t.x, t.z); return c >= 0 && seen[c]; }).map((t) => t.label);
    check(!leak.length, `den ${boss.id}: with the path cut ${cfg.denCut.dist} m out, the den reaches no camp and no lane`, list(leak));
  }
}

/** [C129 round 2] tower range from data/steelfront.json: the largest reduced weapon range x tower.rangeShare */
function towerRangeOf(sfData) {
  const wr = sfData?.weaponRanges;
  const tower = sfData?.structures?.tower;
  if (!wr || !tower) return cfg.towerRange;
  const caps = [wr.longCap, ...Object.values(wr.arms ?? {}), ...Object.values(wr.aux ?? {})].filter((v) => Number.isFinite(v));
  return caps.length ? Math.max(...caps) * (tower.rangeShare ?? 1) : cfg.towerRange;
}

/**
 * [C131] LOD0 bounds of a building GLB as SteelfrontView draws it (skipped nodes out, y = 0 = the model ground), plus the
 * nodes the view needs and the team-mask material.
 */
function modelInfo(gltf) {
  const M = STEELFRONT_MODEL_VIEW;
  const scene = gltf.scene.children.length ? gltf.scene : (gltf.scenes.find((s) => s.children.length) ?? gltf.scene);
  scene.updateMatrixWorld(true);
  const skipped = (o) => { for (let n = o; n && n !== scene; n = n.parent) if (M.modelSkip.test(n.name) || M.lodPattern.test(n.name)) return true; return false; };
  const bounds = new THREE.Box3();
  const b = new THREE.Box3();
  let meshes = 0, tris = 0, teamMask = false, turret = null, stand = null;
  scene.traverse((o) => {
    if (o.name === M.turretNode) turret = o;
    if (o.name === M.standNode) stand = o;
    if (!o.isMesh || skipped(o)) return;
    meshes++;
    const g = o.geometry;
    tris += (g.index ? g.index.count : g.getAttribute('position').count) / 3;
    if (o.material?.userData?.runtimeColor === M.teamMaskTag) teamMask = true;
    g.computeBoundingBox();
    bounds.union(b.copy(g.boundingBox).applyMatrix4(o.matrixWorld));
  });
  const standY = stand ? new THREE.Vector3().setFromMatrixPosition(stand.matrixWorld).y : null;
  return { bounds, meshes, tris: Math.round(tris), teamMask, turret: !!turret, standY };
}

/** [C131] Models of every faction (vote candidates + defaults) x role, fitted to the collision boxes */
async function checkModels(sfData, arena) {
  const models = sfData?.models;
  if (!models) { check(false, 'models: data/steelfront.json has a models section'); return; }
  const T = STEELFRONT_MODEL_TEST;
  const sizes = sfData.structures ?? {};
  const r = arena.steelfront?.assemblies?.[0]?.r ?? 0;
  const side = 2 * r * (models.assemblyFootprintShare ?? 1);
  const boxes = { tower: sizes.tower, generator: sizes.generator, core: sizes.core, assembly: { w: side, d: side, h: 0 } };
  const factions = [...new Set([...(sfData.vote?.factions ?? []), ...(sfData.factions?.default ?? []), models.fallback])];
  check(!!models.byFaction?.[models.fallback], `models: fallback faction "${models.fallback}" has models`);
  const loader = new GLTFLoader();
  const f2 = (v) => v.toFixed(2);
  for (const faction of factions) {
    const byRole = models.byFaction?.[faction];
    check(!!byRole, `models: faction ${faction} listed`);
    if (!byRole) continue;
    for (const role of Object.keys(boxes)) {
      const file = byRole[role];
      const box = boxes[role];
      if (typeof file !== 'string' || !box) { check(false, `models ${faction} ${role}: file named and box known`); continue; }
      let gltf;
      try { gltf = await loader.loadAsync(new URL(models.dir + file, MODEL_ROOT_URL).href); } catch (e) {
        check(false, `models ${faction} ${role}: ${file} loads`, e?.message ?? String(e));
        continue;
      }
      const m = modelInfo(gltf);
      gltf.scene.traverse((o) => { if (o.isMesh) o.geometry.dispose(); });
      const fit = models.fit?.[role] ?? 'footprint';
      let f;
      try { f = fitModelScale(m.bounds, box, fit); } catch (e) { check(false, `models ${faction} ${role}: fit ${fit}`, e.message); continue; }
      const foot = Math.max(f.width, f.depth);
      const errs = [];
      if (!m.meshes) errs.push('no meshes');
      if (!m.teamMask) errs.push('no team-mask material');
      if (role === 'tower') {
        if (!m.turret) errs.push(`no node ${STEELFRONT_MODEL_VIEW.turretNode}`);
        if (f.width > box.w + T.tol || f.depth > box.d + T.tol) errs.push(`footprint ${f2(f.width)} x ${f2(f.depth)} over box`);
        if (Math.abs(f.height - box.h) > T.tol) errs.push(`height ${f2(f.height)} != ${box.h}`);
      } else if (role === 'generator') {
        if (f.width > box.w + T.tol || f.depth > box.d + T.tol) errs.push(`footprint ${f2(f.width)} x ${f2(f.depth)} over box`);
        if (f.height > box.h * T.generatorHeightMax) errs.push(`height ${f2(f.height)} > ${T.generatorHeightMax} x box`);
      } else if (role === 'core') {
        if (Math.abs(f.height - box.h) > T.tol) errs.push(`height ${f2(f.height)} != ${box.h}`);
        if (foot > Math.max(box.w, box.d) * T.coreFootprintMax) errs.push(`footprint ${f2(foot)} > ${T.coreFootprintMax} x box`);
      } else {
        if (m.standY === null) errs.push(`no node ${STEELFRONT_MODEL_VIEW.standNode}`);
        else if (m.standY < -T.tol || m.standY > T.floorMax) errs.push(`floor socket at ${f2(m.standY)} m`);
        if (Math.abs(foot - side) > T.tol) errs.push(`footprint ${f2(foot)} != ${f2(side)}`);
      }
      check(!errs.length, `models ${faction} ${role}: ${file} fit ${fit} -> ${f2(f.width)} x ${f2(f.depth)} x ${f2(f.height)} m`
        + ` (box ${box.w}${box.h ? ` x ${box.d} x ${box.h}` : ''}), LOD0 ${m.tris} tris`, errs.join('; '));
    }
  }
}

// ---- run -------------------------------------------------------------------------------------------------------------

async function run() {
  const id = new URLSearchParams(location.search).get('arena') ?? DEFAULT_ARENA;
  log(`Steelfront map test - arena ${id}`);
  const [arena, sfData] = await Promise.all([fetchJson(`${MAP_PATHS.arenaDir}${id}.json`), fetchJson(SF_DATA).catch(() => null)]);
  const sf = arena.steelfront;
  if (!sf) throw new Error(`arena "${id}" has no steelfront section`);
  const sizes = sfData?.structures ?? {};
  const obstacles = arena.obstacles ?? [];
  const obstacleBoxes = obstacles.map((o) => boxOf(o.x, o.z, o.w, o.d, { kind: 'obstacle' }));
  const bw = bunkerWorld(arena);
  const structures = structureBoxes(sf, sizes);
  const solid = obstacleBoxes.concat(bw.boxes);   // what stands on the map without the structures

  check(Array.isArray(arena.slots) && arena.slots.length === obstacles.length,
    'obstacles = the role slots (collision does not depend on the faction)', `${arena.slots?.length ?? 0} slots / ${obstacles.length} obstacles`);
  checkSymmetry(arena, sf, obstacles, bw);
  checkLanes(arena, sf, solid);
  // the wall boxes: slots of a wall run (group set; the inner blocks have none). [C129 round 3] `group` lives only in
  // `slots` (obstacles carry no group): take the slots, which are the obstacles 1:1 (checked above)
  const wallBoxes = (arena.slots ?? []).filter((s) => s.group).map((s) => boxOf(s.x, s.z, s.w, s.d, { kind: 'wall', h: s.h }));
  checkJungleWalls(sf, obstacleBoxes, wallBoxes);
  // [C152] a wall run is drawn as a wall: long boxes = wall tiles, squarish ones = solid fill blocks (never the inner
  // jungle buildings of role 'block', which made the slanted walls look like rows of odd buildings)
  const wallRoleBad = (arena.slots ?? []).filter((s) => s.group && s.role !== 'wall' && s.role !== 'wall_block')
    .map((s) => `(${s.x}, ${s.z}) ${s.role}`);
  check(!wallRoleBad.length, 'jungle wall slots have role wall / wall_block', list(wallRoleBad));
  checkDens(arena, sf, obstacleBoxes);
  checkTowers(sf, towerRangeOf(sfData));
  checkAssemblies(arena, sf, solid.concat(structures));
  checkReach(arena, sf, solid.concat(structures), bw);
  checkDenLeak(arena, sf, solid.concat(structures));
  await checkModels(sfData, arena);   // [C131]

  info(`simulation boxes: ${obstacles.length} obstacles + ${bw.boxes.length} bunker boxes + ${structures.length} structures`
    + ` = ${obstacles.length + bw.boxes.length + structures.length} (castSegment / freeAhead test them all, no broadphase)`);
  log(failures ? `<span class="bad">${failures} FAILED</span>` : '<span class="ok">ALL OK</span>');
}

run().catch((e) => { failures++; log(`<span class="bad">ERROR ${e.message}</span>`); console.error(e); });
