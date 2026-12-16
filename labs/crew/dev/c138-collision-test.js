// STEEL MEN: Crew - headless checks of block C138 B1 (model collision of the map pieces, docs/notes/c138-buildings.md):
// - every map of duel / FFA composes its model collision (in memory for the maps still on JSON boxes) and runs;
// - Uzel / Kotviste (collision "model" in data): a mech stands under an overhead shape (bridge, gantry, deck) untouched,
//   a level shot passes under it, an upward shot stops on it (the "lintel"); spots the old JSON boxes blocked;
// - cylinders: the corner of the bounding square is free, the circle blocks, a mech is pushed out of the circle;
// - the broadphase grid gives exactly the linear loop's result (casts: surface / index / t; collideBody: x / z) on
//   every map, old JSON and model; whole matches hash the same with and without the grid; same seed = same hash;
// - step time (ms per tick) of Uzel and Kotviste (FFA 6 mechs), Uzel FFA with 8 bots and campaign mission W2 (vehicles,
//   aircraft): JSON boxes without grid (= before C138), JSON + grid, model + grid, model without grid; deep bodies in
//   the largest boxes (collideBody's linear fallback);
// - campaign missions on Uzel / Kotviste: their script points are free of the model shapes ([C138 QA]);
// - the new / changed simulation files use no forbidden API.
// Open dev/c138-collision-test.html through the local server (port 8090). Output: ALL OK or failures.
import { ArenaSim } from '../src/sim/ArenaSim.js';
import { resolveMatch, modeArenas } from '../src/sim/match.js';
import { castSegment, createHit, OVERHEAD_HIT_BASE } from '../src/sim/raycast.js';
import { collideBody } from '../src/sim/mech.js';
import { SURFACE } from '../src/sim/events.js';
import { Rng } from '../src/sim/Rng.js';
import { attachMapCollision, walkObstaclesFor, MODEL_COLLISION } from '../src/sim/mapShapes.js';
import { castObstacle } from '../src/sim/obstacleGrid.js';
import { segmentAabb } from '../src/sim/collision.js';
import { createBrain } from '../src/ai/MechBrain.js';
import { freeDistance, detourPoint } from '../src/ai/navigation.js';   // [C138 QA 2] grid = linear for the AI too
import { ARENA_RULES, MAP_PATHS } from '../src/config.js';
import { CAMPAIGN_MISSION } from '../src/config/campaign.js';
import { loadLoadoutData } from '../src/loadout/data.js';
import { mergeBalancePatch } from '../src/loadout/convert.js';
import { loadCampaign } from '../src/campaign/data.js';
import { getMission } from '../src/campaign/campaign.js';
import { cleanCampaignState } from '../src/campaign/save.js';
import { cleanMissionScript } from '../src/campaign/mission.js';
import { buildMissionSession } from '../src/campaign/missionSession.js';

const FORBIDDEN = /Math\.random|Date\.now|performance\.now|new Date\b|\bdocument\b|\bwindow\b|requestAnimationFrame|from\s+['"]three['"]|\bfetch\s*\(|localStorage|navigator\./;
const SIM_FILES = ['../src/sim/mapShapes.js', '../src/sim/obstacleGrid.js', '../src/sim/world.js', '../src/sim/raycast.js',
  '../src/sim/mech.js', '../src/sim/collision.js', '../src/sim/monsters.js', '../src/sim/vehicles.js', '../src/sim/onFoot.js',
  '../src/sim/aircraft.js', '../src/sim/activeAbilities.js'];
const MODEL_MAPS = ['node', 'anchorage'];   // collision "model" in data (B1); the others are composed in memory here
const SEED = 138;
const SHOT_Y = 6;            // m: a level shot at a mech's chest
const LOW_Y = 2;             // m: start of the upward shot
const UP_Y = 80;             // m: end of the upward shot (above every piece)
const SPOT_MARGIN = 0.5;     // m: free ring round the mech beyond its radius for an "under the overhead" spot
const SHOT_REACH = 20;       // m: longest level shot under an overhead
const CASTS = 3000;          // random casts per map for the grid vs linear comparison
const BODIES = 3000;         // random bodies per map for collideBody grid vs linear
const MATCH_TICKS = 600;     // ticks of a whole match (20 s at 30 Hz) for hashes and timing
const TIMING_RUNS = 3;       // the best of this many runs per variant (less noise)
const CYL_CORNER = 0.85;     // the corner test point at this share of the radius along x and z (outside the circle)
const DEEP_BODIES = 40;      // bodies put in the middle of the largest boxes (pushed far: collideBody's linear fallback)
const BIG_FFA_BOTS = 8;      // FFA timing with this many bots (+ the auto-played player)
const MODEL_MISSIONS = ['r4', 'w2', 'w4', 'v3', 'v5'];   // campaign missions on Uzel / Kotviste
const TIMED_MISSION = 'w2';  // campaign mission timed (vehicles + aircraft on Uzel)
const SEED_SAVE = 7;         // campaign save seed
const NAV_SHARE = 0.9;      // feeler / detour growth share of the mech radius (as ARENA_AI.feelerRadiusShare)
const NAV_MARGIN = 2.5;     // detour corner margin (m, as the Defense bots)
const detA = { x: 0, z: 0 }, detB = { x: 0, z: 0 };
const EPS = 1e-6;

const out = document.getElementById('out');
const lines = [];
let failures = 0;
const log = (s) => { lines.push(s); out.innerHTML = lines.join('\n'); };
const check = (ok, label, detail = '') => {
  if (!ok) failures++;
  log(`<span class="${ok ? 'ok' : 'bad'}">${ok ? 'OK  ' : 'FAIL'}</span> ${label}${detail ? ` - ${detail}` : ''}`);
};
const info = (s) => log(`<span class="info">INFO</span> ${s}`);
const pause = () => new Promise((r) => setTimeout(r, 0));   // let the page draw between long parts

const data = { balance: null, catalog: null, shapes: null, raw: {}, model: {} };
const rules = ARENA_RULES;
const R = rules.mech.radius;

/** A match on `arena` (data object, cloned: ArenaSim / attach must not touch the loaded one) */
function makeSim(arena, mode = 'ffa', seed = SEED, brains = true, enemies = 5) {
  const balance = structuredClone(data.balance);
  const match = resolveMatch(balance, mode, { enemies, arena: arena.id });
  return new ArenaSim({ balance, arena: structuredClone(arena), match, rules, seed,
    createBrain: brains ? createBrain : null, autoPlayer: brains });
}

/** The arena data with model collision attached (maps still on JSON boxes get collision "model" in memory) */
function modelArena(raw) {
  const a = structuredClone(raw);
  a.collision = MODEL_COLLISION;
  delete a.modelObstacles;
  return attachMapCollision(a, data.catalog, data.shapes);
}

/** 2D distance from (x, z) to the nearest walk obstacle (box rectangle or cylinder circle), <= 0 = inside */
function clearance(arena, x, z) {
  let best = Infinity;
  for (const o of arena.obstacles) {
    const d = o.r !== undefined
      ? Math.hypot(x - o.cx, z - o.cz) - o.r
      : Math.hypot(Math.max(o.minX - x, 0, x - o.maxX), Math.max(o.minZ - z, 0, z - o.maxZ))
        - (x > o.minX && x < o.maxX && z > o.minZ && z < o.maxZ ? Math.min(x - o.minX, o.maxX - x, z - o.minZ, o.maxZ - z) : 0);
    if (d < best) best = d;
  }
  return best;
}

function sameHit(a, b) { return a.surface === b.surface && a.index === b.index && a.t === b.t; }

// ---- every map composes and runs ----
async function buildChecks() {
  const rows = [];
  let fine = true;
  for (const [id, raw] of Object.entries(data.raw)) {
    try {
      const sim = makeSim(data.model[id]);
      for (let i = 0; i < 60; i++) sim.step(null);
      const a = sim.world.arena;
      const cyl = a.obstacles.filter((o) => o.r !== undefined).length + a.overheads.filter((o) => o.r !== undefined).length;
      const ok = sim.mechs.every((m) => Number.isFinite(m.x) && Number.isFinite(m.z)) && a.modelCollision === true
        && a.staticCount === a.obstacles.length && (a.obstacleGrid !== null || a.obstacles.length < rules.sim.gridMinObstacles);
      fine = fine && ok;
      rows.push(`${id}: ${raw.obstacles.length} json -> ${a.obstacles.length} walk + ${a.overheads.length} overhead (${cyl} cyl)${ok ? '' : ' BAD'}`);
    } catch (err) {
      fine = false;
      rows.push(`${id}: ${err?.message ?? err}`);
    }
    await pause();
  }
  check(fine, 'every duel / FFA map composes its model collision and runs (6 AI mechs, 60 ticks)', rows.join('; '));
  // the data flag: Uzel and Kotviste on the model, a raw load (no attach) keeps the JSON boxes, no throw
  for (const id of MODEL_MAPS) {
    const raw = data.raw[id];
    check(raw?.collision === MODEL_COLLISION, `${id}.json has collision "model"`);
    const plain = makeSim(raw, 'ffa', SEED, false);
    check(plain.world.arena.modelCollision === false && plain.world.arena.overheads.length === 0
      && plain.world.arena.obstacles.length === raw.obstacles.length,
    `${id} loaded raw (no attachMapCollision) runs on its JSON boxes`);
  }
  // a walk limit that does not match the rules is refused (shapes generated for another mech height)
  const bad = structuredClone(data.model.node);
  bad.modelWalkLimit = rules.mech.height + 7;
  let threw = false;
  try { makeSim(bad, 'ffa', SEED, false); } catch { threw = true; }
  check(threw, 'shapes made for another walk limit are refused (rerun gen-shapes.ps1)');
  check(data.shapes.walkLimit === rules.mech.height + rules.mech.headroom,
    'mapPieceShapes.json walkLimit = MECH_SHAPE height + headroom', `${data.shapes.walkLimit}`);
}

// ---- Uzel / Kotviste: under the overheads ----
function overheadChecks() {
  const hit = createHit();
  for (const id of MODEL_MAPS) {
    const sim = makeSim(data.model[id], 'ffa', SEED, false);
    const old = makeSim(data.raw[id], 'ffa', SEED, false);
    const a = sim.world.arena;
    const p = sim.mechs[0];
    for (const m of sim.mechs) { if (m !== p) { m.x = a.half * 2; m.z = a.half * 2; } }   // the others out of the way
    let spots = 0, stood = 0, levelFree = 0, upBlocked = 0, opened = 0;
    const bad = [];
    for (const o of a.overheads) {
      const x = o.r !== undefined ? o.cx : (o.minX + o.maxX) / 2;
      const z = o.r !== undefined ? o.cz : (o.minZ + o.maxZ) / 2;
      if (Math.abs(x) > a.half - R || Math.abs(z) > a.half - R) continue;
      const c = clearance(a, x, z);
      if (c < R + SPOT_MARGIN) continue;
      spots++;
      p.x = x; p.z = z; p.alt = 0;
      collideBody(sim, p);
      if (Math.abs(p.x - x) < EPS && Math.abs(p.z - z) < EPS) stood++; else if (bad.length < 3) bad.push(`stand ${x.toFixed(1)},${z.toFixed(1)}`);
      const reach = Math.min(c - EPS, SHOT_REACH);
      hit.t = 1;
      if (!castSegment(sim, x - reach, SHOT_Y, z, x + reach, SHOT_Y, z, -1, hit)) levelFree++;
      else if (bad.length < 3) bad.push(`level ${x.toFixed(1)},${z.toFixed(1)} idx ${hit.index}`);
      hit.t = 1;
      if (castSegment(sim, x, LOW_Y, z, x, UP_Y, z, -1, hit) && hit.surface === SURFACE.OBSTACLE && hit.index >= OVERHEAD_HIT_BASE
        && hit.y >= a.walkLimit - EPS) upBlocked++;
      else if (bad.length < 3) bad.push(`up ${x.toFixed(1)},${z.toFixed(1)} s${hit.surface} idx ${hit.index}`);
      if (clearance(old.world.arena, x, z) < R) opened++;
    }
    info(`${id}: ${a.overheads.length} overhead shapes, ${spots} free spots under them, ${opened} of them blocked by the old JSON boxes`);
    check(spots > 0, `${id}: there are free spots under overhead shapes (bridges, gantries, decks)`);
    check(stood === spots, `${id}: a mech under an overhead is not pushed`, `${stood}/${spots} ${bad.join(', ')}`);
    check(levelFree === spots, `${id}: a level shot (y ${SHOT_Y}) under an overhead passes`, `${levelFree}/${spots}`);
    check(upBlocked === spots, `${id}: an upward shot under an overhead stops on it (lintel, hit index >= OVERHEAD_HIT_BASE)`, `${upBlocked}/${spots}`);
    // O7 API for B2: a body taller than the walk limit gets the overheads it does not fit under
    const tall = walkObstaclesFor(a, UP_Y, 0).length;
    check(walkObstaclesFor(a, rules.mech.height, rules.mech.headroom).length === a.obstacles.length
      && tall === a.obstacles.length + a.overheads.length,
    `${id}: walkObstaclesFor(mech) = the walk obstacles, a very tall body also gets every overhead`);
    const low = a.obstacles.filter((o) => o.minY < LOW_Y).length;
    check(walkObstaclesFor(a, LOW_Y, 0).length === low,
      `${id}: walkObstaclesFor(${LOW_Y} m body) leaves out the raised walk shapes it passes under`, `${low} of ${a.obstacles.length}`);
  }
}

// ---- cylinders ----
function cylinderChecks() {
  let found = null;
  for (const id of Object.keys(data.model)) {
    const sim = makeSim(data.model[id], 'ffa', SEED, false);
    const o = sim.world.arena.obstacles.find((q) => q.r !== undefined && q.r > R);
    if (o) { found = { sim, o, id }; break; }
  }
  check(!!found, 'some map has a walk-blocking cylinder (round buildings, O6)');
  if (!found) return;
  const { sim, o, id } = found;
  const midY = (o.minY + o.maxY) / 2;
  const cx = o.cx + o.r * CYL_CORNER, cz = o.cz + o.r * CYL_CORNER;   // in the bounding square, outside the circle
  check(castObstacle(o, cx, o.minY - 1, cz, 0, o.maxY - o.minY + 2, 0) < 0
    && segmentAabb(cx, o.minY - 1, cz, 0, o.maxY - o.minY + 2, 0, o.minX, o.minY, o.minZ, o.maxX, o.maxY, o.maxZ) >= 0,
  `${id}: a vertical shot through the corner of a cylinder's bounding square misses (the square would hit)`);
  const t = castObstacle(o, o.cx - o.r * 2, midY, o.cz, o.r * 4, 0, 0);
  check(Math.abs(t - 0.25) < EPS, `${id}: a level shot through the centre hits the circle's edge`, `t ${t}`);
  const p = sim.mechs[0];
  for (const m of sim.mechs) { if (m !== p) { m.x = sim.world.arena.half * 2; m.z = m.x; } }
  p.x = o.cx + o.r + R / 2; p.z = o.cz; p.alt = 0;
  collideBody(sim, p);
  const d = Math.hypot(p.x - o.cx, p.z - o.cz);
  check(d >= o.r + R - EPS, `${id}: a mech overlapping a cylinder is pushed out of the circle`, `${d.toFixed(3)} >= ${(o.r + R).toFixed(3)}`);
}

// ---- grid vs linear ----
async function gridChecks() {
  const hitA = createHit(), hitB = createHit();
  const rows = [];
  let castOk = true, bodyOk = true;
  for (const [id, raw] of Object.entries(data.raw)) {
    for (const [kind, arena] of [['json', raw], ['model', data.model[id]]]) {
      const sim = makeSim(arena, 'ffa', SEED, false);
      const a = sim.world.arena;
      const grid = a.obstacleGrid;
      if (!grid) { rows.push(`${id}/${kind}: no grid`); continue; }
      const rng = new Rng(`grid-${id}-${kind}`);
      const span = a.half * 2;
      let castDiff = 0, bodyDiff = 0, navDiff = 0;
      for (let i = 0; i < CASTS; i++) {
        const x0 = (rng.next() - 0.5) * span, z0 = (rng.next() - 0.5) * span, y0 = rng.next() * 30;
        const x1 = (rng.next() - 0.5) * span, z1 = (rng.next() - 0.5) * span, y1 = rng.next() * 30;
        hitA.t = 1; hitB.t = 1;
        castSegment(sim, x0, y0, z0, x1, y1, z1, -1, hitA);
        a.obstacleGrid = null;
        castSegment(sim, x0, y0, z0, x1, y1, z1, -1, hitB);
        a.obstacleGrid = grid;
        if (!sameHit(hitA, hitB)) castDiff++;
        // [C138 QA 2] navigation over the same segment (feelers in every direction, detour corners)
        const len = Math.hypot(x1 - x0, z1 - z0);
        if (len > EPS) {
          const ux = (x1 - x0) / len, uz = (z1 - z0) / len;
          const fA = freeDistance(sim, x0, z0, ux, uz, len, R, NAV_SHARE);
          const okA = detourPoint(sim, x0, z0, x1, z1, R, NAV_MARGIN, NAV_SHARE, detA);
          a.obstacleGrid = null;
          const fB = freeDistance(sim, x0, z0, ux, uz, len, R, NAV_SHARE);
          const okB = detourPoint(sim, x0, z0, x1, z1, R, NAV_MARGIN, NAV_SHARE, detB);
          a.obstacleGrid = grid;
          if (fA !== fB || okA !== okB || detA.x !== detB.x || detA.z !== detB.z) navDiff++;
        }
      }
      const p = sim.mechs[0];
      for (const m of sim.mechs) { if (m !== p) { m.x = a.half * 2; m.z = m.x; } }
      // random bodies, then bodies in the middle of the largest boxes (pushed farther than the margin: linear fallback)
      const big = a.obstacles.slice(0, a.staticCount)
        .sort((u, v) => (v.maxX - v.minX) * (v.maxZ - v.minZ) - (u.maxX - u.minX) * (u.maxZ - u.minZ)).slice(0, DEEP_BODIES);
      for (let i = 0; i < BODIES + big.length; i++) {
        const deep = i >= BODIES ? big[i - BODIES] : null;
        const x = deep ? (deep.minX + deep.maxX) / 2 : (rng.next() - 0.5) * span;
        const z = deep ? (deep.minZ + deep.maxZ) / 2 : (rng.next() - 0.5) * span;
        p.x = x; p.z = z; p.alt = 0;
        collideBody(sim, p);
        const gx = p.x, gz = p.z;
        p.x = x; p.z = z;
        a.obstacleGrid = null;
        collideBody(sim, p);
        a.obstacleGrid = grid;
        if (gx !== p.x || gz !== p.z) bodyDiff++;
      }
      castOk = castOk && castDiff === 0 && navDiff === 0;
      bodyOk = bodyOk && bodyDiff === 0;
      rows.push(`${id}/${kind}: ${castDiff} casts, ${navDiff} feelers / detours, ${bodyDiff} bodies differ (${grid.cols}x${grid.rows} cells)`);
      await pause();
    }
  }
  check(castOk, `grid casts = linear casts (surface, index, t), feelers (freeDistance) and detours (detourPoint) on every map, ${CASTS} random segments each`, rows.join('; '));
  check(bodyOk, `grid collideBody = linear collideBody (x, z) on every map, ${BODIES} random bodies + ${DEEP_BODIES} deep in the largest boxes each`);
}

/** A whole match from make(seed): hash after MATCH_TICKS, best ms per tick of TIMING_RUNS (grid = false: linear loop) */
function runMatch(make, grid, seed = SEED) {
  let best = Infinity, hash = 0;
  for (let r = 0; r < TIMING_RUNS; r++) {
    const sim = make(seed);
    if (!grid) sim.world.arena.obstacleGrid = null;
    const t0 = performance.now();
    for (let i = 0; i < MATCH_TICKS; i++) sim.step(null);
    best = Math.min(best, (performance.now() - t0) / MATCH_TICKS);
    hash = sim.stateHash();
  }
  return { ms: best, hash };
}

/** Hashes and step time of one match kind: makeRaw / makeModel(seed) build it on the JSON boxes / the model shapes */
async function timeMatch(label, makeRaw, makeModel) {
  const before = runMatch(makeRaw, false);   // = before C138: JSON boxes, linear loop
  await pause();
  const jsonGrid = runMatch(makeRaw, true);
  await pause();
  const model = runMatch(makeModel, true);
  await pause();
  const modelLinear = runMatch(makeModel, false);
  await pause();
  const again = runMatch(makeModel, true);
  const other = runMatch(makeModel, true, SEED + 1);
  await pause();
  check(before.hash === jsonGrid.hash, `${label}: JSON boxes, the match hashes the same with and without the grid (old maps unchanged)`);
  check(model.hash === modelLinear.hash, `${label}: model collision, the match hashes the same with and without the grid`);
  check(model.hash === again.hash && model.hash !== other.hash, `${label}: same seed = same hash, another seed = another`);
  info(`${label} step time (best of ${TIMING_RUNS} x ${MATCH_TICKS} ticks, ms/tick): `
    + `JSON no grid (before C138) ${before.ms.toFixed(3)}, JSON + grid ${jsonGrid.ms.toFixed(3)}, `
    + `model + grid ${model.ms.toFixed(3)}, model no grid ${modelLinear.ms.toFixed(3)}`);
}

// ---- determinism + step time ----
async function matchChecks() {
  for (const id of MODEL_MAPS) {
    await timeMatch(`${id} FFA 6 mechs`, (s) => makeSim(data.raw[id], 'ffa', s), (s) => makeSim(data.model[id], 'ffa', s));
  }
  const id = MODEL_MAPS[0];
  await timeMatch(`${id} FFA ${BIG_FFA_BOTS} bots`, (s) => makeSim(data.raw[id], 'ffa', s, true, BIG_FFA_BOTS),
    (s) => makeSim(data.model[id], 'ffa', s, true, BIG_FFA_BOTS));
}

// ---- campaign missions on Uzel / Kotviste: points free of the model shapes, the timed mission ----
async function missionChecks() {
  const json = async (path) => (await fetch(`../${path}`)).json();
  const { catalog } = await loadLoadoutData();
  const campaignData = await loadCampaign({ catalog });
  const order = campaignData.missions.map((m) => m.id);
  const saveBefore = (id) => cleanCampaignState({ gender: 'm', portrait: 'merc_m1', seed: SEED_SAVE, done: order.slice(0, order.indexOf(id)) });
  const sessions = {};
  for (const id of MODEL_MISSIONS) {
    const mission = getMission(campaignData, id);
    if (!mission) { check(false, `${id}: mission in the campaign`); continue; }
    const arena = data.model[mission.arena] ?? modelArena(await json(`data/arenas/${mission.arena}.json`));
    const raw = await json(CAMPAIGN_MISSION.file.replace('{id}', id));
    const r = cleanMissionScript(raw, { mission, data: campaignData, arena, balance: data.balance, catalog });
    check(r.ok && r.problems.length === 0, `${id} (${mission.arena}): script points free of the model shapes`, r.problems.join('; '));
    const session = r.ok ? buildMissionSession(catalog, { mission, script: r.script, save: saveBefore(id) }) : null;
    if (session) sessions[id] = { session, arena: mission.arena };
  }
  const s = sessions[TIMED_MISSION];
  check(!!s, `${TIMED_MISSION}: arena session built`);
  if (!s) return;
  const balance = mergeBalancePatch(data.balance, s.session.arenaOptions.balancePatch);
  const make = (arena) => (seed) => new ArenaSim({ balance: structuredClone(balance), arena: structuredClone(arena),
    match: resolveMatch(balance, CAMPAIGN_MISSION.mode, s.session.arenaOptions), rules, seed, createBrain, autoPlayer: true });
  await timeMatch(`${TIMED_MISSION} campaign (vehicles, aircraft)`, make(data.raw[s.arena]), make(data.model[s.arena]));
}

async function sourceChecks() {
  for (const f of SIM_FILES) {
    const s = await (await fetch(f)).text();
    const m = s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '').match(FORBIDDEN);
    check(!m, `${f.slice(3)} uses no forbidden API`, m ? `found "${m[0]}"` : '');
  }
}

async function main() {
  const load = async (p) => (await fetch(p)).json();
  data.balance = await load('../data/balance.json');
  data.catalog = await load(`../${MAP_PATHS.pieces}`);
  data.shapes = await load(`../${MAP_PATHS.shapes}`);
  const ids = new Set([...modeArenas(data.balance, 'duel'), ...modeArenas(data.balance, 'ffa')]);
  for (const id of ids) {
    data.raw[id] = await load(`../data/arenas/${id}.json`);
    data.model[id] = modelArena(data.raw[id]);
  }
  for (const id of MODEL_MAPS) check(ids.has(id), `${id} is a duel / FFA map`);
  await buildChecks();
  overheadChecks();
  cylinderChecks();
  await gridChecks();
  await matchChecks();
  await missionChecks();
  await sourceChecks();
  log(`\n<b class="${failures ? 'bad' : 'ok'}">${failures ? `${failures} FAILED` : 'ALL OK'}</b>`);
}

main().catch((err) => { console.error(err); log(`<span class="bad">ERROR</span> ${err?.stack || err}`); });
