// STEEL MEN: Crew - spawn zones (block C27): on arenas with `spawnZones` the mechs of a duel (solo vs. bots), a free for
// all or a team match do not start on fixed points but are drawn into zones at every round start (ArenaSim.reset).
// Pure and deterministic (own Rng passed in, no Math.random / clock / three.js / DOM); allocation only in prepare /
// createSpawnRoll, a roll reuses its scratch arrays.
//
// Arena data (data/arenas/<id>.json):
//   "spawnZones": { "zones": [{ "id": "N", "x": 0, "z": -153, "w": 60, "d": 30, "faceDeg"?: 180 }, ...],
//                   "teamPairs": [["N", "S"], ["E", "W"], ...] }
//   zone = axis-aligned rectangle (centre x / z, width w along x, depth d along z, metres); faceDeg = yaw of the mechs
//   that start there (default: facing the arena centre). teamPairs = opposite zones for team matches (missing / invalid:
//   every zone paired with the zone farthest from it).
//
// Rules (rules.spawn = ARENA_SPAWN): a point in a zone lies inside the zone shrunk by `margin`, at least `margin` from
// every obstacle grown by the mech radius and at least `mateGap` from mechs already placed in the same zone (up to
// `pointTries` tries, else the best one = a "cramped" mech). Team match: a random pair and side, team 0 in one zone,
// team 1 in the other; only the points are drawn again (up to `tries`) while someone sees an enemy or a mech is cramped
// (best: fewer visible pairs, then fewer cramped). Free for all / solo duel: zones far apart (largest smallest centre
// distance, ties by the rng), mechs in a random order; the whole roll is repeated (up to `tries`) until everybody is
// `ffaMinDistance` apart and nobody sees anybody (else the best roll: fewer visible pairs, then fewer cramped, then the
// larger smallest distance). More mechs than zones: a new round of zone picks starts from the zone farthest
// from the last one. Sight = castSegment (TEAM.NONE: static world) from the eye height to `targetHeight` on the other
// mech, either way; the view direction is ignored.
//
//   world.arena.spawnZones = prepareSpawnZones(arena.spawnZones, half, rules);   // buildWorld (null = no zones)
//   const roll = createSpawnRoll(mechCount);
//   rollSpawns(sim, match, rng, roll);   // roll.x / z / yaw / zone per mech (match.mechs order) + roll statistics

import { castSegment, createHit } from './raycast.js';
import { DEG_TO_RAD } from './math.js';

const TIE_EPS = 1e-9;          // squared zone distances closer than this are a tie (decided by the rng)
const STATIC_WORLD = -1;       // = TEAM.NONE (world.js imports this module): casts hit walls / obstacles only

/** Number of valid zones in raw arena data (lobby limits, matchSetup); 0 = an arena without spawn zones */
export function zoneCount(arenaData) {
  const z = arenaData?.spawnZones?.zones;
  return Array.isArray(z) ? z.filter(validZone).length : 0;
}

function validZone(z) {
  return !!z && typeof z === 'object' && typeof z.id === 'string' && Number.isFinite(z.x) && Number.isFinite(z.z)
    && Number.isFinite(z.w) && Number.isFinite(z.d) && z.w > 0 && z.d > 0;
}

const centreDist2 = (a, b) => (a.x - b.x) * (a.x - b.x) + (a.z - b.z) * (a.z - b.z);

/**
 * Prepared spawn zones of an arena (buildWorld), or null when it has none.
 * @param {object} data   arena.spawnZones (raw)
 * @param {number} half   half the arena size
 * @param {object} rules  { spawn: ARENA_SPAWN, mech: MECH_SHAPE }
 * @returns {{ zones: { id, x, z, w, d, face: boolean, faceYaw: number }[], pairs: number[][], rules: object,
 *   radius: number, eyeHeight: number } | null}  pairs = [zone index, zone index] for team matches
 */
export function prepareSpawnZones(data, half, rules) {
  if (!data || !Array.isArray(data.zones) || data.zones.length === 0) return null;
  if (!rules.spawn) throw new Error('rules.spawn (ARENA_SPAWN) missing for an arena with spawn zones');
  const zones = data.zones.map((z, i) => {
    if (!validZone(z)) throw new Error(`spawnZones.zones[${i}]: needs id, x, z, w > 0, d > 0`);
    if (z.x - z.w / 2 < -half || z.x + z.w / 2 > half || z.z - z.d / 2 < -half || z.z + z.d / 2 > half) {
      throw new Error(`spawnZones zone "${z.id}" lies outside the arena`);
    }
    const face = Number.isFinite(z.faceDeg);
    return { id: z.id, x: z.x, z: z.z, w: z.w, d: z.d, face, faceYaw: face ? z.faceDeg * DEG_TO_RAD : 0 };
  });
  const index = (id) => zones.findIndex((z) => z.id === id);
  const pairs = [];
  if (Array.isArray(data.teamPairs)) {
    for (const p of data.teamPairs) {
      if (!Array.isArray(p) || p.length !== 2) continue;
      const a = index(p[0]), b = index(p[1]);
      if (a >= 0 && b >= 0 && a !== b) pairs.push([a, b]);
    }
  }
  if (pairs.length === 0 && zones.length >= 2) {   // fallback: every zone with the zone farthest from it (no repeats)
    const seen = new Set();
    for (let a = 0; a < zones.length; a++) {
      let best = -1, bd = -1;
      for (let b = 0; b < zones.length; b++) {
        const d = centreDist2(zones[a], zones[b]);
        if (b !== a && d > bd) { bd = d; best = b; }
      }
      const key = a < best ? `${a}:${best}` : `${best}:${a}`;
      if (!seen.has(key)) { seen.add(key); pairs.push([a, best]); }
    }
  }
  return { zones, pairs, rules: rules.spawn, radius: rules.mech.radius, eyeHeight: rules.mech.eyeHeight };
}

/**
 * Scratch + result of rolls for `count` mechs (one per ArenaSim). Result fields after rollSpawns:
 *   x, z, yaw, zone (zone index) per mech (match.mechs order); tries (attempts made), bestTry (the attempt kept),
 *   visible (pairs of different groups in sight), cramped (mechs placed without meeting margin / mateGap: a full zone),
 *   minDistance (smallest distance between mechs of different groups),
 *   mateDistance (smallest distance between two mechs of one zone, Infinity = none), pair (team match: index into the
 *   prepared pairs, else -1), flip (team 0 took the pair's second zone)
 */
export function createSpawnRoll(count) {
  const f = () => new Float64Array(count);
  const i16 = () => new Int16Array(count);
  return {
    count,
    x: f(), z: f(), yaw: f(), zone: i16(),
    tries: 0, bestTry: 0, visible: 0, cramped: 0, minDistance: 0, mateDistance: Infinity, pair: -1, flip: false,
    // scratch of the attempt in progress
    cx: f(), cz: f(), cyaw: f(), czone: i16(), group: i16(), order: i16(), pick: i16(), placed: i16(),
    used: null,   // Uint8Array per zone (sized on first use)
    hit: createHit(),
  };
}

/**
 * Draws the start of every mech of `match` into the arena's prepared zones (sim.world.arena.spawnZones).
 * @param {{ world: object }} sim  anything with the prepared world (castSegment reads sim.world.arena only)
 * @param {object} match  resolved match (mechs, teamMatch, ffa): a team match keeps its teams together, a free for all
 *                        and single player (solo duel vs. bots) place every mech on its own
 * @param {import('./Rng.js').Rng} rng  the roll's own generator (seeded by the caller)
 * @param {object} roll  createSpawnRoll(match.mechs.length)
 */
export function rollSpawns(sim, match, rng, roll) {
  const prep = sim.world.arena.spawnZones;
  const n = roll.count;
  if (!roll.used || roll.used.length !== prep.zones.length) roll.used = new Uint8Array(prep.zones.length);
  const teams = match.teamMatch && !match.ffa;
  for (let i = 0; i < n; i++) roll.group[i] = teams ? match.mechs[i].team : i;
  roll.visible = Infinity;
  roll.cramped = Infinity;
  roll.minDistance = -1;
  roll.pair = -1;
  roll.flip = false;
  if (teams && prep.pairs.length > 0) rollTeams(sim, prep, rng, roll);
  else rollApart(sim, prep, rng, roll, !teams);
}

/** Team match: one pair, one side; only the points are drawn again while an enemy is in sight */
function rollTeams(sim, prep, rng, roll) {
  const rules = prep.rules;
  const n = roll.count;
  const pi = rng.int(prep.pairs.length);
  const flip = rng.next() < 0.5;
  roll.pair = pi;
  roll.flip = flip;
  const zoneA = prep.pairs[pi][flip ? 1 : 0], zoneB = prep.pairs[pi][flip ? 0 : 1];
  let tr = 0;
  while (tr < rules.tries) {
    tr++;
    let cramped = 0;
    for (let i = 0; i < n; i++) {
      if (!placePoint(sim, prep, rng, roll, i, roll.group[i] === 0 ? zoneA : zoneB, i)) cramped++;
      roll.placed[i] = i;
    }
    const vis = visiblePairs(sim, prep, roll);
    if (vis < roll.visible || (vis === roll.visible && cramped < roll.cramped)) {
      keepAttempt(roll, tr, vis, cramped, minGroupDistance(roll));
    }
    if (vis === 0 && cramped === 0) break;
  }
  roll.tries = tr;
}

/**
 * Free for all / solo duel (apart = true: one group per mech) - zones far apart, the whole roll again until everybody
 * is apart and hidden. apart = false only for a team match on an arena without pairs (a single zone).
 */
function rollApart(sim, prep, rng, roll, apart) {
  const rules = prep.rules;
  const n = roll.count;
  let tr = 0;
  while (tr < rules.tries) {
    tr++;
    pickZones(prep, rng, roll, n);
    for (let i = 0; i < n; i++) roll.order[i] = i;   // mechs in a random order (Fisher-Yates)
    for (let i = n - 1; i > 0; i--) {
      const j = rng.int(i + 1);
      const t = roll.order[i]; roll.order[i] = roll.order[j]; roll.order[j] = t;
    }
    let cramped = 0;
    for (let k = 0; k < n; k++) {
      const mech = roll.order[k];
      if (!placePoint(sim, prep, rng, roll, mech, roll.pick[k], k)) cramped++;
      roll.placed[k] = mech;
    }
    const vis = visiblePairs(sim, prep, roll);
    const minD = minGroupDistance(roll);
    if (vis < roll.visible || (vis === roll.visible && (cramped < roll.cramped
      || (cramped === roll.cramped && minD > roll.minDistance)))) keepAttempt(roll, tr, vis, cramped, minD);
    if (vis === 0 && cramped === 0 && (!apart || minD >= rules.ffaMinDistance)) break;
  }
  roll.tries = tr;
}

/**
 * roll.pick[0..n-1] = zone per slot: the first at random, each next one the unused zone with the largest smallest
 * centre distance to the zones picked in this round of picks (ties by the rng). All zones used: a new round starts
 * with the zone farthest from the last pick.
 */
function pickZones(prep, rng, roll, n) {
  const zones = prep.zones;
  const used = roll.used;
  const zc = zones.length;
  used.fill(0);
  let usedCount = 0;
  let roundStart = 0;   // first slot of the current round of picks
  for (let k = 0; k < n; k++) {
    if (usedCount === zc) { used.fill(0); usedCount = 0; roundStart = k; }
    let best = 0;
    if (k === 0) best = rng.int(zc);
    else {
      let bd = -1, ties = 0;
      for (let z = 0; z < zc; z++) {
        if (used[z]) continue;
        let d = Infinity;
        if (k === roundStart) d = centreDist2(zones[z], zones[roll.pick[k - 1]]);   // new round: from the last pick
        else {
          for (let q = roundStart; q < k; q++) {
            const dq = centreDist2(zones[z], zones[roll.pick[q]]);
            if (dq < d) d = dq;
          }
        }
        if (d > bd + TIE_EPS) { bd = d; best = z; ties = 1; } else if (Math.abs(d - bd) <= TIE_EPS && rng.int(++ties) === 0) best = z;
      }
    }
    roll.pick[k] = best;
    used[best] = 1;
    usedCount++;
  }
}

/** Smallest 2D distance from (x, z) to an obstacle box (0 inside) */
function obstacleGap(obstacles, x, z) {
  let best = Infinity;
  for (let i = 0; i < obstacles.length; i++) {
    const b = obstacles[i];
    const dx = x < b.minX ? b.minX - x : x > b.maxX ? x - b.maxX : 0;
    const dz = z < b.minZ ? b.minZ - z : z > b.maxZ ? z - b.maxZ : 0;
    const d2 = dx * dx + dz * dz;
    if (d2 < best) best = d2;
  }
  return Math.sqrt(best);
}

/**
 * Places mech `mech` in zone `zi` (scratch cx / cz / cyaw / czone); roll.placed[0..placed-1] = mechs already placed.
 * Score = min(obstacle gap / (margin + radius), gap to placed mechs of the zone / mateGap): the first point scoring
 * >= 1 wins, else the best of pointTries. Returns false when no point met the rules (a cramped zone).
 */
function placePoint(sim, prep, rng, roll, mech, zi, placed) {
  const rules = prep.rules;
  const arena = sim.world.arena;
  const zone = prep.zones[zi];
  const need = rules.margin + prep.radius;
  const hx = Math.max(0, zone.w / 2 - rules.margin);
  const hz = Math.max(0, zone.d / 2 - rules.margin);
  const lim = arena.half - prep.radius;
  let bx = zone.x, bz = zone.z, bs = -1;
  for (let t = 0; t < rules.pointTries; t++) {
    let px = zone.x + (rng.next() * 2 - 1) * hx;
    let pz = zone.z + (rng.next() * 2 - 1) * hz;
    px = px < -lim ? -lim : px > lim ? lim : px;
    pz = pz < -lim ? -lim : pz > lim ? lim : pz;
    let s = obstacleGap(arena.obstacles, px, pz) / need;
    for (let q = 0; q < placed; q++) {
      const o = roll.placed[q];
      if (roll.czone[o] !== zi) continue;
      const dx = roll.cx[o] - px, dz = roll.cz[o] - pz;
      const g = Math.sqrt(dx * dx + dz * dz) / rules.mateGap;
      if (g < s) s = g;
    }
    if (s > bs) { bs = s; bx = px; bz = pz; }
    if (s >= 1) break;
  }
  const base = zone.face ? zone.faceYaw : Math.atan2(bx, bz);   // yaw 0 = facing -Z: atan2(x, z) faces the centre
  roll.cx[mech] = bx;
  roll.cz[mech] = bz;
  roll.cyaw[mech] = base + (rng.next() * 2 - 1) * rules.jitterDeg * DEG_TO_RAD;
  roll.czone[mech] = zi;
  return bs >= 1;
}

/** Pairs of mechs of different groups where one sees the other (eye height -> targetHeight, static world) */
function visiblePairs(sim, prep, roll) {
  const eye = prep.eyeHeight;
  const th = prep.rules.targetHeight;
  const hit = roll.hit;
  const n = roll.count;
  let v = 0;
  for (let a = 0; a < n; a++) {
    for (let b = a + 1; b < n; b++) {
      if (roll.group[a] === roll.group[b]) continue;
      const ax = roll.cx[a], az = roll.cz[a], bx = roll.cx[b], bz = roll.cz[b];
      if (!castSegment(sim, ax, eye, az, bx, th, bz, STATIC_WORLD, hit)
        || !castSegment(sim, bx, eye, bz, ax, th, az, STATIC_WORLD, hit)) v++;
    }
  }
  return v;
}

/** Smallest distance between mechs of different groups of the attempt (Infinity = one group only) */
function minGroupDistance(roll) {
  const n = roll.count;
  let best = Infinity;
  for (let a = 0; a < n; a++) {
    for (let b = a + 1; b < n; b++) {
      if (roll.group[a] === roll.group[b]) continue;
      const dx = roll.cx[a] - roll.cx[b], dz = roll.cz[a] - roll.cz[b];
      const d = Math.sqrt(dx * dx + dz * dz);
      if (d < best) best = d;
    }
  }
  return best;
}

/** The attempt in progress becomes the result */
function keepAttempt(roll, attempt, vis, cramped, minD) {
  const n = roll.count;
  let mate = Infinity;
  for (let a = 0; a < n; a++) {
    roll.x[a] = roll.cx[a]; roll.z[a] = roll.cz[a]; roll.yaw[a] = roll.cyaw[a]; roll.zone[a] = roll.czone[a];
    for (let b = a + 1; b < n; b++) {
      if (roll.czone[a] !== roll.czone[b]) continue;
      const dx = roll.cx[a] - roll.cx[b], dz = roll.cz[a] - roll.cz[b];
      const d = Math.sqrt(dx * dx + dz * dz);
      if (d < mate) mate = d;
    }
  }
  roll.bestTry = attempt;
  roll.visible = vis;
  roll.cramped = cramped;
  roll.minDistance = minD;
  roll.mateDistance = mate;
}
