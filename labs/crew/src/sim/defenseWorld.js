// STEEL MEN: Crew - static data of the Defense mode (block C24), prepared once per simulation by buildWorld (allocation
// is fine here): monster types, tiers, waves, bosses, respawn rules from data/defense.json (balance.defense), the
// building (core) and portals from the arena layout, and the flow field that leads monsters to the building.
// Degrees become radians, type ids become indexes. Rules that are not balance come from rules.defense (ARENA_DEFENSE).
//
// Flow field: a grid of rules.defense.flowCell metres over the arena. Cells whose centre lies inside an obstacle grown by
// flowClearance are blocked; a Dijkstra search (8 neighbours, no corner cutting) runs from the cells around the building,
// every free cell then points to its cheapest neighbour, blocked cells point out to the nearest free cell (a monster
// pushed into one finds its way out), unreachable cells straight at the building. flowDirection() samples it bilinearly.
// Deterministic (no randomness), and cheap per monster per tick (four cells).

import { DEG_TO_RAD, clamp } from './math.js';

/** Monster attack kinds (data attack.kind); acid / plasma fire a projectile (WEAPON_KIND of the same name) */
export const MONSTER_ATTACK = Object.freeze({ MELEE: 'melee', ACID: 'acid', PLASMA: 'plasma' });

const EPS = 1e-6;
const SQRT2 = Math.SQRT2;
// 8 grid neighbours: 4 straight, then 4 diagonal (column / row step)
const NB_C = [1, -1, 0, 0, 1, 1, -1, -1];
const NB_R = [0, 0, 1, -1, 1, -1, 1, -1];
const STRAIGHT = 4;

function need(v, name) {
  if (!(Number.isFinite(v) && v > 0)) throw new Error(`defense: ${name} must be a number > 0`);
  return v;
}
const nonNeg = (v, fallback = 0) => (Number.isFinite(v) && v >= 0 ? v : fallback);

/**
 * Block C61: weak spots of a type (data monsters.<id>.weakSpots) -> [{ x, z (radius shares), y, r (height shares), mul }];
 * mul = the spot's own multiplier or the global weakSpot.damageMul. A missing / empty list = no weak spot; a broken
 * entry throws (data error).
 */
function prepareWeakSpots(id, list, defaultMul) {
  if (!Array.isArray(list)) return [];
  const spots = [];
  for (let i = 0; i < list.length; i++) {
    const s = list[i];
    const p = s?.at;
    if (!Array.isArray(p) || p.length < 3 || !p.every(Number.isFinite) || !(Number.isFinite(s.r) && s.r > 0)) {
      throw new Error(`defense: monsters.${id}.weakSpots[${i}] needs at [x, y, z] and r > 0`);
    }
    spots.push({ x: p[0], y: p[1], z: p[2], r: s.r, mul: Number.isFinite(s.mul) && s.mul > 0 ? s.mul : defaultMul });
  }
  return spots;
}

/** Horizontal reach (m, tier size 1) of a type's weak spots from its centre: the raycast's early rejection circle */
function weakSpotBound(spots, radius, height) {
  let b = 0;
  for (const s of spots) b = Math.max(b, Math.hypot(s.x, s.z) * radius + s.r * height);
  return b;
}

function prepareMonster(id, index, t, R, weakMul) {
  if (!t || typeof t !== 'object') throw new Error(`defense: monster "${id}" is not an object`);
  const at = t.attack ?? {};
  const weakSpots = prepareWeakSpots(id, t.weakSpots, weakMul);
  const kind = at.kind === MONSTER_ATTACK.ACID || at.kind === MONSTER_ATTACK.PLASMA ? at.kind : MONSTER_ATTACK.MELEE;
  const ranged = kind !== MONSTER_ATTACK.MELEE;
  const range = need(at.range, `monsters.${id}.attack.range`);
  const projectileSpeed = ranged ? need(at.projectileSpeed, `monsters.${id}.attack.projectileSpeed`) : 0;
  const aggroRange = nonNeg(t.aggroRange);
  const halfArc = (clamp(nonNeg(at.arcDeg, 360), 0, 360) * DEG_TO_RAD) / 2;
  return {
    id,
    index,
    hp: need(t.hp, `monsters.${id}.hp`),
    speed: nonNeg(t.speed),
    radius: need(t.radius, `monsters.${id}.radius`),
    height: need(t.height, `monsters.${id}.height`),
    turnRate: nonNeg(t.turnRateDeg) * DEG_TO_RAD,
    aggroRange,
    aggroLose: Math.max(aggroRange, nonNeg(t.aggroLose)),
    heavy: t.heavy === true,            // pushes mechs aside (mech.js collideBody) instead of being pushed
    boss: t.boss === true,
    attack: {
      kind,
      ranged,
      damage: nonNeg(at.damage),
      range,
      windup: nonNeg(at.windup),
      recover: nonNeg(at.recover),
      halfArc,
      arcCos: Math.cos(halfArc),        // a body is inside the arc when cos(bearing off the monster's front) >= this
      area: at.area === true,
      projectileSpeed,
      life: ranged ? (range / projectileSpeed) * R.projectileLifeShare : 0,
      shieldDrain: nonNeg(at.shieldDrain),
    },
    view: t.view && typeof t.view === 'object' ? { ...t.view } : null,   // look key for the view (block C25)
    weakSpots,                          // C61: [] = no weak spot (raycast.js testMonsters / weakSpotCenter)
    weakBound: weakSpotBound(weakSpots, t.radius, t.height),
    xp: nonNeg(t.xp),
    credits: nonNeg(t.credits),
  };
}

function prepareTiers(list) {
  if (!Array.isArray(list) || list.length === 0) throw new Error('defense: tiers.list is empty');
  const mul = (v) => (Number.isFinite(v) && v > 0 ? v : 1);
  const out = list.map((t, i) => ({
    index: i,
    fromWave: Number.isInteger(t.fromWave) ? t.fromWave : 1,
    hp: mul(t.hp), damage: mul(t.damage), speed: mul(t.speed), reward: mul(t.reward),
    view: typeof t.view === 'string' ? t.view : `t${i + 1}`,
    size: mul(t.size),                  // C61: drawn size; weak spots scale with it (= DEFENSE_VIEW.tiers.<view>.size)
    // C104: a boss-only tier is never picked by the wave (defense.js pickTier); bosses get it by boss.repeatTiers
    bossOnly: t.bossOnly === true,
  })).sort((a, b) => a.fromWave - b.fromWave || a.index - b.index).map((t, i) => ({ ...t, index: i }));
  if (out[0].bossOnly) throw new Error('defense: the first tier (lowest fromWave) must not be bossOnly');
  return out;
}

function prepareWaves(w, typeIndex) {
  if (!w || typeof w !== 'object') throw new Error('defense: no waves section');
  const weights = (Array.isArray(w.weights) ? w.weights : []).map((e) => {
    const type = typeIndex[e.type];
    if (type === undefined) throw new Error(`defense: waves.weights has unknown monster "${e.type}"`);
    return { type, weight: nonNeg(e.weight), fromWave: Number.isInteger(e.fromWave) ? e.fromWave : 1, perWave: nonNeg(e.perWave) };
  });
  if (weights.length === 0) throw new Error('defense: waves.weights is empty');
  return {
    first: need(w.first, 'waves.first'),
    perWave: nonNeg(w.perWave),
    perExtraMech: nonNeg(w.perExtraMech),
    firstBreak: nonNeg(w.firstBreak),
    readyBreak: nonNeg(w.readyBreak, Infinity),   // C79: first countdown once every human is ready (missing = no shortening)
    breakSeconds: nonNeg(w.break),
    spawnInterval: nonNeg(w.spawnInterval),
    maxAlive: Math.max(1, Math.floor(need(w.maxAlive, 'waves.maxAlive'))),
    hpPerWave: nonNeg(w.hpPerWave),
    damagePerWave: nonNeg(w.damagePerWave),
    // C48: common monsters' HP x hpByMechs[defenders - 1] (beyond the list its last value; missing = x 1)
    hpByMechs: Array.isArray(w.hpByMechs) ? w.hpByMechs.map((v) => nonNeg(v, 1)) : [],
    lowerTierChance: clamp(nonNeg(w.lowerTierChance), 0, 1),
    // gradual portals (missing section = every portal open from the start)
    portals: w.portals && typeof w.portals === 'object'
      ? { base: Math.max(1, Math.floor(nonNeg(w.portals.base, 1))), perExtraMech: nonNeg(w.portals.perExtraMech),
        perWaves: Math.floor(nonNeg(w.portals.perWaves)) }
      : null,
    weights,
  };
}

function prepareBoss(b, typeIndex, tiers) {
  const types = (Array.isArray(b?.types) ? b.types : []).map((id) => {
    const t = typeIndex[id];
    if (t === undefined) throw new Error(`defense: boss.types has unknown monster "${id}"`);
    return t;
  });
  // C104 (user wish 2026-12-11): every repeat of the boss list (cycle c >= 1 = boss waves 40-60, 70-90 ... with three
  // types) gives its bosses the tier repeatTiers[min(c - 1, length - 1)] (a tier view key) - another eye / skin colour
  const repeatTiers = (Array.isArray(b?.repeatTiers) ? b.repeatTiers : []).map((view) => {
    const tr = tiers.find((x) => x.view === view);
    if (!tr) throw new Error(`defense: boss.repeatTiers has unknown tier "${view}"`);
    // a common tier would give the repeat boss the look of common monsters (the user's wish lost without a sign)
    if (!tr.bossOnly) throw new Error(`defense: boss.repeatTiers "${view}" is not a bossOnly tier`);
    return tr.index;
  });
  return {
    repeatTiers,                        // tier indexes by repeat cycle (empty = the wave's tier as any monster)
    every: Number.isInteger(b?.every) && b.every > 0 && types.length > 0 ? b.every : 0,   // 0 = no boss waves
    types,
    count: Number.isInteger(b?.count) && b.count > 0 ? b.count : 1,
    escortShare: nonNeg(b?.escortShare, 1),
    hpPerBoss: nonNeg(b?.hpPerBoss),
    damagePerBoss: nonNeg(b?.damagePerBoss),
    hpPerExtraMech: nonNeg(b?.hpPerExtraMech),   // C36: boss HP x (1 + this x (defenders - 1))
  };
}

/**
 * C60: service at the building (data service, the arena's serviceZone { radius } overrides the radius) -> { radius,
 * rate, cap, armUsableAt, hpEps }, null = no service section (no service in this world). hpEps = R.serviceHpEps
 * (ARENA_DEFENSE: half the snapshot's HP quantum, C60 QA). The bots' thresholds are ARENA_DEFENSE.ai.serviceHpBelow /
 * serviceGoalDistance (DefenseBrain).
 */
function prepareService(s, zone, R) {
  if (!s || typeof s !== 'object') return null;
  const radius = Number.isFinite(zone?.radius) && zone.radius > 0 ? zone.radius : need(s.radius, 'service.radius');
  const cap = clamp(need(s.cap, 'service.cap'), 0, 1);
  return {
    radius,
    rate: need(s.rate, 'service.rate'),
    cap,
    armUsableAt: clamp(nonNeg(s.armUsableAt), 0, cap),   // never above the cap (the arm would never come back)
    hpEps: nonNeg(R?.serviceHpEps),
  };
}

/** C74: structure behaviour kinds (data build.structures.<id>.kind); the code knows no structure ids */
export const STRUCTURE_KIND = Object.freeze({ WALL: 0, TURRET: 1 });

/**
 * C74: no-build zones of the arena (respawn bunker of C75 and the like): a.bunkers / a.noBuild entries { x, z, w, d } or
 * { x, z, radius } -> [{ minX, maxX, minZ, maxZ }] (a radius becomes its square). Entries without a position are skipped.
 */
function prepareNoBuild(a) {
  const out = [];
  const add = (list) => {
    if (!Array.isArray(list)) return;
    for (const z of list) {
      if (!Number.isFinite(z?.x) || !Number.isFinite(z?.z)) continue;
      const hw = Number.isFinite(z.w) ? z.w / 2 : nonNeg(z.radius);
      const hd = Number.isFinite(z.d) ? z.d / 2 : nonNeg(z.radius);
      if (!(hw > 0 && hd > 0)) continue;
      out.push({ minX: z.x - hw, maxX: z.x + hw, minZ: z.z - hd, maxZ: z.z + hd });
    }
  };
  add(a.bunkers);
  add(a.noBuild);
  return out;
}

/**
 * C74: data build (data/defense.json) -> the prepared building rules, null = no build section (no points, crystals or
 * structures in this world). typeIndex = monster id -> index. Degrees become radians, ids indexes.
 */
function prepareBuild(b, typeIndex, typeCount, a) {
  if (!b || typeof b !== 'object') return null;
  const p = b.points ?? {};
  const typePoints = new Array(typeCount).fill(0);
  for (const [id, v] of Object.entries(p.byType ?? {})) {
    const t = typeIndex[id];
    if (t === undefined) throw new Error(`defense: build.points.byType has unknown monster "${id}"`);
    typePoints[t] = nonNeg(v);
  }
  const groups = [];          // limit groups [{ id, max }]
  const groupIndex = {};
  for (const [id, v] of Object.entries(b.limits ?? {})) {
    if (id.startsWith('_')) continue;
    groupIndex[id] = groups.length;
    groups.push({ id, max: Math.max(0, Math.floor(nonNeg(v))) });
  }
  const types = [];
  const structIndex = {};
  for (const [id, s] of Object.entries(b.structures ?? {})) {
    if (id.startsWith('_')) continue;
    const kind = s.kind === 'turret' ? STRUCTURE_KIND.TURRET : s.kind === 'wall' ? STRUCTURE_KIND.WALL : -1;
    if (kind < 0) throw new Error(`defense: build.structures.${id}.kind must be wall or turret`);
    const group = groupIndex[s.limit];
    if (group === undefined) throw new Error(`defense: build.structures.${id}.limit "${s.limit}" is no limits key`);
    const turret = kind === STRUCTURE_KIND.TURRET;
    const beam = turret && s.beam === true;
    structIndex[id] = types.length;
    types.push({
      id, index: types.length, kind, group, turret, beam,
      cost: nonNeg(s.cost),
      hp: need(s.hp, `build.structures.${id}.hp`),
      buildSeconds: need(s.buildSeconds, `build.structures.${id}.buildSeconds`),
      w: need(s.w, `build.structures.${id}.w`), d: need(s.d, `build.structures.${id}.d`), h: need(s.h, `build.structures.${id}.h`),
      range: turret ? need(s.range, `build.structures.${id}.range`) : 0,
      turnRate: turret ? need(s.turnRateDeg, `build.structures.${id}.turnRateDeg`) * DEG_TO_RAD : 0,
      damage: turret && !beam ? nonNeg(s.damage) : 0,
      fireInterval: turret && !beam ? need(s.fireInterval, `build.structures.${id}.fireInterval`) : 0,
      dps: beam ? nonNeg(s.dps) : 0,
      bossFirst: s.bossFirst === true,
      muzzleY: turret ? need(s.h, 'h') + nonNeg(s.muzzleHeight) : 0,   // muzzle height above the ground
    });
  }
  if (types.length === 0) throw new Error('defense: build.structures is empty');
  const c = b.crystal ?? {};
  const r = b.repair ?? {};
  const placeMin = nonNeg(b.placeMin);
  return {
    startPoints: nonNeg(p.start),
    wavePoints: nonNeg(p.wave),
    weakPoints: nonNeg(p.weakSpot),
    typePoints,                          // [monster type] -> crystal points
    crystal: { pickRadius: need(c.pickRadius, 'build.crystal.pickRadius'), life: need(c.lifeSeconds, 'build.crystal.lifeSeconds') },
    types,                               // structure types (index = the command's buildType)
    typeIndex: structIndex,              // structure id -> index
    groups,                              // limit groups [{ id, max }] per mech
    placeMin,
    placeMax: Math.max(placeMin, nonNeg(b.placeMax)),
    refundShare: clamp(nonNeg(b.refundShare), 0, 1),
    repair: { range: nonNeg(r.range), rate: need(r.rate, 'build.repair.rate'), costShare: nonNeg(r.costShare) },
    snapDistance: nonNeg(b.snapDistance),
    portalGap: nonNeg(b.portalGap),
    coreGap: nonNeg(b.coreGap),
    spawnGap: nonNeg(b.spawnGap),
    noBuild: prepareNoBuild(a),          // [{ minX, maxX, minZ, maxZ }] (bunkers of C75, a.noBuild)
  };
}

/** C36: rotation of the arena's building piece in degrees (0 / 90 / 180 / 270; missing = 0) */
function quarterTurn(deg, arenaId) {
  if (deg === undefined || deg === null) return 0;
  if (!Number.isFinite(deg) || deg % 90 !== 0) throw new Error(`arena "${arenaId}": core.rot ${deg} is no quarter turn`);
  return ((deg % 360) + 360) % 360;
}

/**
 * C36: guard posts of the arena [{ x, z, yawDeg, portals: [portal index] | portal: index }] -> [{ x, z, yaw, portals,
 * flow }]. A post with portals guards the way of those portals' monsters (a gate); one without = the fallback (the
 * square). flow = its path length to the building along the flow field (cells; DefenseBrain: a monster nearer got through).
 * C75: fallback = index of the post its bots fall back to (-1 = none given: the first post without portals), width = m of
 * a line across the post where its bots stand side by side (0 = one point).
 */
function prepareGuardPosts(list, portalCount, arenaId, flow) {
  if (!Array.isArray(list)) return [];
  return list.map((p, i) => {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.z)) throw new Error(`arena "${arenaId}": guardPosts[${i}] needs x, z`);
    const raw = Array.isArray(p.portals) ? p.portals : Number.isInteger(p.portal) ? [p.portal] : [];
    for (const k of raw) {
      if (!Number.isInteger(k) || k < 0 || k >= portalCount) throw new Error(`arena "${arenaId}": guardPosts[${i}] portal ${k}`);
    }
    const fb = p.fallback ?? -1;
    if (!Number.isInteger(fb) || fb < -1 || fb >= list.length || fb === i) {
      throw new Error(`arena "${arenaId}": guardPosts[${i}] fallback ${fb}`);
    }
    if (p.width !== undefined && !(Number.isFinite(p.width) && p.width >= 0)) {
      throw new Error(`arena "${arenaId}": guardPosts[${i}] width ${p.width}`);
    }
    return { x: p.x, z: p.z, yaw: (Number.isFinite(p.yawDeg) ? p.yawDeg : 0) * DEG_TO_RAD, portals: raw.slice(),
      flow: flowDistance(flow, p.x, p.z), fallback: fb, width: p.width ?? 0 };   // C75
  });
}

// ------------------------------------------------------------------------------------------------ flow field

/** Binary min-heap of (key, value) pairs (build time only) */
class MinHeap {
  constructor() { this.keys = []; this.vals = []; }
  get size() { return this.keys.length; }
  push(key, val) {
    const k = this.keys, v = this.vals;
    let i = k.length;
    k.push(key); v.push(val);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (k[p] <= key) break;
      k[i] = k[p]; v[i] = v[p];
      i = p;
    }
    k[i] = key; v[i] = val;
  }
  /** Removes the smallest entry and returns its value */
  pop() {
    const k = this.keys, v = this.vals;
    const top = v[0];
    const lastK = k.pop(), lastV = v.pop();
    const n = k.length;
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
    return top;
  }
}

/**
 * Flow field over the arena square towards the core box (see the header). obstacles = world obstacles (the core box is
 * skipped: it is the goal).
 */
export function buildFlow(obstacles, core, half, cell, clearance) {
  const cols = Math.max(1, Math.ceil((2 * half) / cell));
  const n = cols * cols;
  const origin = -half;
  const blocked = new Uint8Array(n);
  const dist = new Float32Array(n).fill(Infinity);
  const dirX = new Float32Array(n);
  const dirZ = new Float32Array(n);
  const centre = (i) => origin + (i + 0.5) * cell;
  const g = clearance + cell;   // cells this close to the building are the goal
  const heap = new MinHeap();
  for (let r = 0; r < cols; r++) {
    for (let c = 0; c < cols; c++) {
      const x = centre(c), z = centre(r);
      const i = r * cols + c;
      for (let k = 0; k < obstacles.length; k++) {
        const o = obstacles[k];
        if (o === core.box) continue;
        if (x > o.minX - clearance && x < o.maxX + clearance && z > o.minZ - clearance && z < o.maxZ + clearance) {
          blocked[i] = 1;
          break;
        }
      }
      if (!blocked[i] && x > core.minX - g && x < core.maxX + g && z > core.minZ - g && z < core.maxZ + g) {
        dist[i] = 0;
        heap.push(0, i);
      }
    }
  }
  const free = (c, r) => c >= 0 && r >= 0 && c < cols && r < cols && !blocked[r * cols + c];
  // may cell (c, r) step to its neighbour k (diagonals only between two free straight neighbours)?
  const canStep = (c, r, k) => {
    const nc = c + NB_C[k], nr = r + NB_R[k];
    if (!free(nc, nr)) return false;
    return k < STRAIGHT || (free(nc, r) && free(c, nr));
  };
  while (heap.size > 0) {
    const i = heap.pop();
    const c = i % cols, r = (i - c) / cols;
    const d = dist[i];
    for (let k = 0; k < 8; k++) {
      if (!canStep(c, r, k)) continue;
      const j = (r + NB_R[k]) * cols + (c + NB_C[k]);
      const nd = d + (k < STRAIGHT ? 1 : SQRT2);
      if (nd < dist[j] - EPS) { dist[j] = nd; heap.push(nd, j); }
    }
  }
  // directions: free cells to their cheapest neighbour (the goal ring and unreachable cells straight at the building)
  const coreX = (core.minX + core.maxX) / 2, coreZ = (core.minZ + core.maxZ) / 2;
  const towardsCore = (i, x, z) => {
    const dx = coreX - x, dz = coreZ - z;
    const l = Math.sqrt(dx * dx + dz * dz);
    dirX[i] = l > EPS ? dx / l : 0;
    dirZ[i] = l > EPS ? dz / l : 0;
  };
  for (let r = 0; r < cols; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      if (blocked[i]) continue;
      if (dist[i] === 0 || dist[i] === Infinity) { towardsCore(i, centre(c), centre(r)); continue; }
      let best = -1, bestD = dist[i];
      for (let k = 0; k < 8; k++) {
        if (!canStep(c, r, k)) continue;
        const dj = dist[(r + NB_R[k]) * cols + (c + NB_C[k])];
        if (dj < bestD - EPS) { bestD = dj; best = k; }
      }
      if (best < 0) { towardsCore(i, centre(c), centre(r)); continue; }
      const l = best < STRAIGHT ? 1 : SQRT2;
      dirX[i] = NB_C[best] / l;
      dirZ[i] = NB_R[best] / l;
    }
  }
  // blocked cells: out to the nearest free cell (breadth first from the free ones, straight neighbours)
  const queue = new Int32Array(n);
  const seen = new Uint8Array(n);
  let head = 0, tail = 0;
  for (let i = 0; i < n; i++) if (!blocked[i]) seen[i] = 1;
  for (let i = 0; i < n; i++) {
    if (!blocked[i]) continue;
    const c = i % cols, r = (i - c) / cols;
    for (let k = 0; k < STRAIGHT; k++) {
      if (!free(c + NB_C[k], r + NB_R[k])) continue;
      dirX[i] = NB_C[k]; dirZ[i] = NB_R[k];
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
      dirX[j] = -NB_C[k]; dirZ[j] = -NB_R[k];   // back towards i
      queue[tail++] = j;
    }
  }
  return { cell, cols, origin, blocked, dist, dirX, dirZ };
}

/**
 * Direction of the flow field at (x, z) (bilinear over the four nearest cell centres, unit length) into out { x, z }.
 * Pure and allocation-free.
 */
export function flowDirection(flow, x, z, out) {
  const cols = flow.cols;
  const last = cols - 1;
  let fx = (x - flow.origin) / flow.cell - 0.5;
  let fz = (z - flow.origin) / flow.cell - 0.5;
  fx = fx < 0 ? 0 : fx > last ? last : fx;
  fz = fz < 0 ? 0 : fz > last ? last : fz;
  const c0 = Math.floor(fx), r0 = Math.floor(fz);
  const c1 = c0 < last ? c0 + 1 : c0, r1 = r0 < last ? r0 + 1 : r0;
  const tx = fx - c0, tz = fz - r0;
  const i00 = r0 * cols + c0, i10 = r0 * cols + c1, i01 = r1 * cols + c0, i11 = r1 * cols + c1;
  const w00 = (1 - tx) * (1 - tz), w10 = tx * (1 - tz), w01 = (1 - tx) * tz, w11 = tx * tz;
  const dx = flow.dirX[i00] * w00 + flow.dirX[i10] * w10 + flow.dirX[i01] * w01 + flow.dirX[i11] * w11;
  const dz = flow.dirZ[i00] * w00 + flow.dirZ[i10] * w10 + flow.dirZ[i01] * w01 + flow.dirZ[i11] * w11;
  const l = Math.sqrt(dx * dx + dz * dz);
  if (l > EPS) { out.x = dx / l; out.z = dz / l; return out; }
  // opposite directions cancel (a ridge between two routes): the nearest cell decides
  const i = Math.round(fz) * cols + Math.round(fx);
  out.x = flow.dirX[i]; out.z = flow.dirZ[i];
  return out;
}

/** Path length (in flow cells) from (x, z) to the building along the flow field (nearest cell; Infinity = no way) */
export function flowDistance(flow, x, z) {
  const last = flow.cols - 1;
  let c = Math.floor((x - flow.origin) / flow.cell);
  let r = Math.floor((z - flow.origin) / flow.cell);
  c = c < 0 ? 0 : c > last ? last : c;
  r = r < 0 ? 0 : r > last ? last : r;
  return flow.dist[r * flow.cols + c];
}

/** Ground distance from (x, z) to an axis-aligned box (0 inside) */
export function distToBox(x, z, b) {
  const dx = x < b.minX ? b.minX - x : x > b.maxX ? x - b.maxX : 0;
  const dz = z < b.minZ ? b.minZ - z : z > b.maxZ ? z - b.maxZ : 0;
  return Math.sqrt(dx * dx + dz * dz);
}

// ------------------------------------------------------------------------------------------------ prepare

/**
 * @param {object} data       balance.defense (data/defense.json)
 * @param {object} a          arena layout (core { x, z, w?, d?, h?, piece?, rot? }, portals [{ x, z, radius, yawDeg }],
 *                            portalOrder? 'data', guardPosts?, waves?, serviceZone? { radius } (C60) - C36: an arena core with w / d / h replaces data core w / d / h,
 *                            piece = its look (map piece id, the view), portalOrder 'data' = portals open in array order,
 *                            waves = keys that replace data waves keys on this map)
 * @param {object[]} obstacles world obstacle boxes: the building's box is appended here (last)
 * @param {number} half       half the arena size
 * @param {object} rules      { defense: ARENA_DEFENSE, ... }
 * @param {string} [difficultyId] match.difficulty (easy / medium / hard): monster strength from data difficulty.<id>
 */
export function prepareDefense(data, a, obstacles, half, rules, difficultyId = null) {
  const R = rules.defense;
  if (!R) throw new Error('rules: no defense section (ARENA_DEFENSE)');
  const typeIndex = {};
  const types = [];
  const wm = data.weakSpot?.damageMul;
  const weakMul = Number.isFinite(wm) && wm > 0 ? wm : 1;   // C61: missing = weak spots do no extra damage
  for (const [id, t] of Object.entries(data.monsters ?? {})) {
    if (id.startsWith('_')) continue;   // _comment
    typeIndex[id] = types.length;
    types.push(prepareMonster(id, types.length, t, R, weakMul));
  }
  if (types.length === 0) throw new Error('defense: no monsters');
  const tiers = prepareTiers(data.tiers?.list);
  // C36 QA: the arena's own `waves` keys win over data/defense.json waves (e.g. Předpolí grows faster: its gates and long
  // walk make it easier to hold than the open arena)
  const ownWaves = a.waves && typeof a.waves === 'object' ? a.waves : null;
  const waves = prepareWaves(ownWaves ? { ...data.waves, ...ownWaves } : data.waves, typeIndex);
  const boss = prepareBoss(data.boss, typeIndex, tiers);
  const c = data.core ?? {};
  const cx = Number.isFinite(a.core?.x) ? a.core.x : 0;
  const cz = Number.isFinite(a.core?.z) ? a.core.z : 0;
  // C36: the arena's own building footprint / height (a map piece) wins over data/defense.json core
  const ac = a.core ?? {};
  const own = Number.isFinite(ac.w) && Number.isFinite(ac.d) && Number.isFinite(ac.h);
  const w = need(own ? ac.w : c.w, 'core.w'), d = need(own ? ac.d : c.d, 'core.d'), h = need(own ? ac.h : c.h, 'core.h');
  const box = { minX: cx - w / 2, maxX: cx + w / 2, minZ: cz - d / 2, maxZ: cz + d / 2, minY: 0, maxY: h, core: true };
  obstacles.push(box);
  const core = {
    x: cx, z: cz, w, d, h,
    piece: typeof ac.piece === 'string' ? ac.piece : null,   // look of the building (view: map piece), null = blocks
    rot: quarterTurn(ac.rot, a.id),
    minX: box.minX, maxX: box.maxX, minZ: box.minZ, maxZ: box.maxZ,
    hp: need(c.hp, 'core.hp'),
    box,
    obstacle: obstacles.length - 1,   // index in world.arena.obstacles (projectiles hit it as SURFACE.OBSTACLE)
  };
  const portals = (Array.isArray(a.portals) ? a.portals : []).map((p) => ({
    x: p.x, z: p.z, radius: nonNeg(p.radius), yaw: (Number.isFinite(p.yawDeg) ? p.yawDeg : 0) * DEG_TO_RAD,
  }));
  if (portals.length === 0) throw new Error(`arena "${a.id}": no portals`);
  const r = data.respawn ?? {};
  const dd = difficultyId ? data.difficulty?.[difficultyId] : null;
  if (difficultyId && data.difficulty && !dd) throw new Error(`defense: no difficulty "${difficultyId}"`);
  const mul = (v) => (Number.isFinite(v) && v > 0 ? v : 1);
  const flow = buildFlow(obstacles, core, half, R.flowCell, R.flowClearance);
  return {
    types,
    typeIndex,                          // monster id -> index into types
    difficulty: { id: difficultyId, hp: mul(dd?.hp), damage: mul(dd?.damage) },   // x every monster (missing = 1)
    weakSpotMul: weakMul,               // C61: data weakSpot.damageMul (each spot carries its own mul too)
    tiers,
    waves,
    boss,
    core,
    portals,
    portalOrderData: a.portalOrder === 'data',   // C36: open the portals in array order (else defense.js portalOrder)
    guardPosts: prepareGuardPosts(a.guardPosts, portals.length, a.id, flow),   // C36: [] = bots use guardDistance
    respawn: { base: nonNeg(r.base), perDeath: nonNeg(r.perDeath), max: nonNeg(r.max, Infinity), protect: nonNeg(r.protect) },
    armBreaks: data.damage?.armBreaks === true,      // C60: an arm at 0 HP breaks (stays) instead of falling off
    service: prepareService(data.service, a.serviceZone, R),   // C60: service at the building (null = none)
    build: prepareBuild(data.build, typeIndex, types.length, a),   // C74: points, crystals, structures (null = none)
    flow,
  };
}
