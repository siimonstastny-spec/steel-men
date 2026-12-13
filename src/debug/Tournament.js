// Steel Men – AI-vs-AI tournament for the browser console: steelMen.tour [A10-tour] (docs/notes/a10-tour.md).
// Plays a matrix of AI-vs-AI matches (maps × race line-ups × difficulties × start research × start sets × seeds),
// each on a FRESH page (startGame does not tear a match down): the plan lives in localStorage, every finished match is
// saved to IndexedDB, then the page reloads and installTournamentConsole() (main.js) continues with the next job.
// A crashed tab resumes on the next load; a job that crashed TOUR.maxAttempts times is saved as 'crashed'.
//   steelMen.tour.run({ players: 2, races: 'allPairs', difficulty: ['hard'], startSet: [2], seconds: 1800 })
//   steelMen.tour.run({ ..., dryRun: true })   – only lists the jobs
//   [AID1] steelMen.tour.run({ ..., doctrine: ['balanced', 'defender', 'vehicles'], swap: true }) – doctrine axis
//   await steelMen.tour.one({ ... })           – first job of the matrix on this page, no reload (speed measurement)
//   steelMen.tour.status() / stop() / resume(); await tour.results(); copy(await tour.markdown()); await tour.clear()
// Debug code only: it starts the match and the AIs like steelMen.det.ai, then ticks the simulation itself (world.paused)
// and READS the world, the match statistics and the AI state. No world.rng, no commands. Wall-clock time is used for
// chunking, the render throttle and the printout only.
import { SIM, TOUR, MAP_MODES, AID1 } from '../config.js';
import { updateAis, aiPlayers } from '../ai/index.js';
import { startAiVsAi } from '../ai/aiVsAi.js';
import { strengthOf } from '../ai/util.js';
import { getStats, loadStats } from '../data/Stats.js';
import { startSetOrder } from '../game/StartSets.js';
import { loadMapCatalog } from '../game/MapCatalog.js';
import { setSoundMuted } from '../audio/Sound.js';
import { stopAutosave } from '../game/SaveGame.js';
import { normalizeRaceId, normalizeRaceIds } from '../data/FactionIds.js'; // [FN1] old letters in stored plans / calls

const KINDS = ['mech', 'crew', 'vehicle', 'structure'];
const DIGITS = /\d+(\.\d+)?/g;
let matchesThisPage = 0;

const handle = () => {
  const h = window.steelMen;
  if (!h?.world || !h?.commandBus || !h?.startGame || !h?.game) throw new Error('[tour] steelMen debug handle missing');
  return h;
};

const isGone = (u) => u.destroyed || u.dead || u.removed;
const round1 = (v) => Math.round(v * 10) / 10;
const costValue = (cost) => (cost?.ore ?? 0) + (cost?.energy ?? 0) * TOUR.score.energyWeight;

// ---------- yielding without timer throttling (background tab) ----------

let channel = null;
let pendingYield = null;
function yieldTask() {
  if (!channel) {
    channel = new MessageChannel();
    channel.port1.onmessage = () => { const r = pendingYield; pendingYield = null; r?.(); };
  }
  return new Promise((resolve) => { pendingYield = resolve; channel.port2.postMessage(0); });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// [A10] rest between chunks: a dedicated worker's timer is not throttled in a hidden tab (page timers drop to ~1/min)
let restWorker = null;
let pendingRest = null;
function rest(ms) {
  if (!restWorker) {
    const src = 'onmessage = (e) => setTimeout(() => postMessage(0), e.data);';
    restWorker = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
    restWorker.onmessage = () => { const r = pendingRest; pendingRest = null; r?.(); };
  }
  return new Promise((resolve) => { pendingRest = resolve; restWorker.postMessage(ms); });
}

// ---------- storage ----------

let dbPromise = null;
function openDb() {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(TOUR.dbName, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(TOUR.store);
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => { db.close(); dbPromise = null; };
      db.onclose = () => { dbPromise = null; };
      resolve(db);
    };
    req.onerror = () => { dbPromise = null; reject(req.error); };
  });
  return dbPromise;
}

async function withStore(mode, fn) {
  const db = await openDb();
  const tx = db.transaction(TOUR.store, mode);
  return new Promise((resolve, reject) => {
    const req = fn(tx.objectStore(TOUR.store));
    tx.oncomplete = () => resolve(req?.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

const saveResult = (r) => withStore('readwrite', (s) => s.put(r, r.key));
const allResults = async () => (await withStore('readonly', (s) => s.getAll())) ?? [];
const doneKeys = async () => new Set(((await withStore('readonly', (s) => s.getAllKeys())) ?? []).map(String));

function loadPlan() {
  let plan = null;
  try { plan = JSON.parse(localStorage.getItem(TOUR.planKey) ?? 'null'); } catch { return null; }
  for (const job of plan?.jobs ?? []) job.races = normalizeRaceIds(job.races); // [FN1] plan stored before the planet ids
  return plan;
}
function savePlan(plan) {
  if (plan) localStorage.setItem(TOUR.planKey, JSON.stringify(plan));
  else localStorage.removeItem(TOUR.planKey);
}

// ---------- job matrix ----------

const raceKeys = () => Object.keys(getStats().races ?? {});

/** Start set: 1..n = startSetOrder index (docs/roadmap/16-start-sets.md), an id, or null = game default */
function resolveSet(v) {
  if (v == null) return null;
  const order = startSetOrder(getStats());
  if (typeof v === 'number') {
    const id = order[v - 1];
    if (!id) throw new Error(`[tour] start set ${v} does not exist (1..${order.length})`);
    return id;
  }
  if (!order.includes(v)) throw new Error(`[tour] unknown start set '${v}' (${order.join(', ')})`);
  return v;
}

const fill = (list, count) => Array.from({ length: count }, (_, i) => list[i % list.length]);

/** Race line-ups for `p` seats: 'allPairs' (seats alternate A/B), 'rotate', or explicit lists */
function lineupsFor(races, p, { mirror = false, swap = false } = {}) {
  const keys = raceKeys();
  const mode = races ?? (p === 2 ? 'allPairs' : 'rotate');
  if (mode === 'rotate') return keys.map((_, k) => Array.from({ length: p }, (__, i) => keys[(i + k) % keys.length]));
  if (mode === 'allPairs') {
    const out = [];
    for (let i = 0; i < keys.length; i++) {
      for (let j = i; j < keys.length; j++) {
        if (i === j && !mirror) continue;
        out.push(fill([keys[i], keys[j]], p));
        if (swap && i !== j) out.push(fill([keys[j], keys[i]], p));
      }
    }
    return out;
  }
  if (!Array.isArray(mode)) throw new Error(`[tour] races: 'allPairs' | 'rotate' | [[race, …], …]`);
  return mode.map((l) => {
    const list = fill([].concat(l).map(normalizeRaceId), p); // [FN1] an old letter still names its faction
    for (const r of list) if (!keys.includes(r)) throw new Error(`[tour] unknown race '${r}' (${keys.join(', ')})`);
    return list;
  });
}

function mapsFor(maps, p, catalog) {
  const ofCount = catalog.filter((m) => m.players === p).map((m) => m.id);
  let list;
  if (maps == null) list = ofCount.slice(0, 1);
  else if (Array.isArray(maps)) list = maps.filter((id) => ofCount.includes(id));
  else list = [].concat(maps[p] ?? []);
  if (!list.length) throw new Error(`[tour] no map for ${p} players (catalogue: ${ofCount.join(', ') || 'none'})`);
  return list;
}

const alliancesFor = (alliances, p) => {
  const a = Array.isArray(alliances) ? alliances : alliances?.[p];
  return Array.isArray(a) ? fill(a, p) : null;
};

/** All jobs of the options, in a fixed order (players, map, line-up, difficulty, doctrine, research, set, seed) */
export async function buildJobs(o = {}) {
  await loadStats();
  const catalog = await loadMapCatalog(MAP_MODES.skirmish);
  const label = o.label ?? TOUR.defaultLabel;
  const seconds = o.seconds ?? TOUR.defaultSeconds;
  const seeds = o.seeds ?? [TOUR.defaultSeed];
  const sets = (o.startSet != null ? [].concat(o.startSet) : [null]).map(resolveSet);
  const research = o.startResearch != null ? [].concat(o.startResearch) : [0];
  const diffs = [].concat(o.difficulty ?? 'hard');
  // [AID1] doctrine axis like difficulty (entry = one job: a string = every seat, a list = per seat, cyclic); missing =
  // no axis: job.doctrine null, the AIs get AID1.fallback and the job key stays the pre-AID1 one
  const docs = o.doctrine != null ? [].concat(o.doctrine) : [null];
  const jobs = [];
  for (const p of [].concat(o.players ?? 2)) {
    const alliances = alliancesFor(o.alliances, p);
    for (const map of mapsFor(o.maps, p, catalog)) {
      for (const races of lineupsFor(o.races, p, o)) {
        for (const d of diffs) {
          const difficulty = fill([].concat(d), p);
          for (const dc of docs) {
            const doctrine = dc === null ? null : fill([].concat(dc), p);
            for (const startResearch of research) {
              for (const startSet of sets) {
                for (const seed of seeds) {
                  const parts = [label, `p${p}`, map, races.join('-'), difficulty.join('-'), `r${startResearch}`, startSet ?? 'default',
                    `s${seed}`, seconds, alliances ? `a${alliances.join('')}` : ''];
                  if (doctrine) parts.push(`d${doctrine.join('-')}`);
                  jobs.push({ key: parts.join('|'), label, players: p, map, races, difficulty, doctrine, startResearch, startSet, seed,
                    seconds, alliances, victory: o.victory ?? null });
                }
              }
            }
          }
        }
      }
    }
  }
  return jobs;
}

// ---------- one match ----------

function countNote(bag, text) {
  const k = String(text).replace(DIGITS, TOUR.numberMark);
  bag.set(k, (bag.get(k) ?? 0) + 1);
}

/** [AID1] Copy of ai.metrics for the saved result (the AI keeps changing its own object) */
function copyMetrics(metrics) {
  if (!metrics) return {};
  try { return structuredClone(metrics); } catch { /* functions inside – plain JSON copy below */ }
  try { return JSON.parse(JSON.stringify(metrics)); } catch { return {}; }
}

/** Reads the running match (never writes it) and turns it into a result record */
class MatchTracker {
  constructor(h, job) {
    this.world = h.world;
    this.match = h.game.match;
    this.job = job;
    this.sampleEvery = Math.max(1, Math.round(TOUR.sampleSeconds * SIM.tickRate));
    this.progressEvery = Math.max(1, Math.round(TOUR.progressEverySeconds * SIM.tickRate));
    this.nextSample = 0;
    this.nextProgress = this.progressEvery;
    this.seen = new Set(); // unit objects already counted (debug memory, dropped with the page)
    this.teams = job.races.map((race, team) => ({
      team, race, difficulty: job.difficulty[team], doctrine: job.doctrine?.[team] ?? null, ai: null, wavesSeen: 0, waves: [], allInPrev: false, allInAt: null,
      allInCount: 0, maxTier: 0, eliminatedAt: null, notes: new Map(),
      built: { mech: {}, crew: {}, vehicle: {}, structure: {} },
    }));
    for (const ai of aiPlayers) {
      const rec = this.teams[ai.team];
      if (!rec) continue;
      rec.ai = ai;
      const original = ai.note;
      ai.note = function tourNote(text) { countNote(rec.notes, text); return original.call(this, text); };
    }
    this.#scan(true);
  }

  /** After every tick: waves / all-in (cheap), the rest every sample */
  tick() {
    const now = this.world.tick / SIM.tickRate;
    for (let i = 0; i < this.teams.length; i++) {
      const rec = this.teams[i];
      const ai = rec.ai;
      if (!ai) continue;
      const bb = ai.bb;
      while (rec.wavesSeen < ai.stats.wavesSent) {
        rec.wavesSeen++;
        rec.waves.push({ t: Math.round(now), size: bb.wave?.units?.size ?? 0, strength: Math.round(bb.wave?.initial ?? 0), allIn: !!bb.allIn });
      }
      if (bb.allIn && !rec.allInPrev) { rec.allInCount++; rec.allInAt ??= Math.round(now); }
      rec.allInPrev = !!bb.allIn;
    }
    if (this.world.tick >= this.nextSample) { this.nextSample = this.world.tick + this.sampleEvery; this.#sample(now); }
    if (this.world.tick >= this.nextProgress) { this.nextProgress += this.progressEvery; this.#progress(now); }
  }

  #sample(now) {
    this.#scan(false);
    const research = this.world.research;
    for (const rec of this.teams) {
      const tier = research?.openTier?.(rec.team) ?? 0;
      if (tier > rec.maxTier) rec.maxTier = tier;
      if (rec.eliminatedAt === null && this.match?.eliminated?.has(rec.team)) rec.eliminatedAt = Math.round(now);
    }
  }

  #progress(now) {
    const line = this.teams.map((r) => `${r.race}:${r.waves.length}w t${r.maxTier}${r.eliminatedAt !== null ? ' out' : ''}`).join('  ');
    console.info(`[tour] ${Math.round(now / 60)} min  ${line}`);
  }

  #scan(initial) {
    const w = this.world;
    this.#scanList(w.mechs, 'mech', initial);
    this.#scanList(w.crews, 'crew', initial);
    this.#scanList(w.vehicles, 'vehicle', initial);
    this.#scanList(w.structures, 'structure', initial);
  }

  #scanList(list, kind, initial) {
    for (let i = 0; i < list.length; i++) {
      const u = list[i];
      if (this.seen.has(u) || isGone(u)) continue;
      const k = u.isStructure ? 'structure' : kind;
      if (k === 'structure' && !u.complete) continue; // counted once finished
      this.seen.add(u);
      if (initial) continue; // starting units are not "built"
      const rec = this.teams[u.team];
      if (!rec) continue;
      const type = k === 'mech' ? `${u.parts?.torso?.set ?? '?'}/${u.parts?.legs?.set ?? '?'}` : k === 'crew' ? 'crew' : (u.unitId ?? '?');
      rec.built[k][type] = (rec.built[k][type] ?? 0) + 1;
    }
  }

  /** Timeout score of a team: military strength + value of finished buildings + gathered ore */
  #score(team) {
    const w = this.world;
    let military = 0;
    let structures = 0;
    for (const list of [w.mechs, w.crews, w.vehicles]) {
      for (const u of list) if (u.team === team && !isGone(u) && !u.isStructure && !u.inside) military += strengthOf(u); // a crew inside a robot counts in the robot
    }
    for (const s of w.structures) if (s.team === team && !isGone(s) && s.complete) structures += costValue(s.stats?.cost);
    const ore = this.match?.stats?.teams?.[team]?.gathered?.ore ?? 0;
    const sc = TOUR.score;
    return {
      military: Math.round(military), structures: Math.round(structures), ore: Math.round(ore),
      total: Math.round(military * sc.military + structures * sc.structures + ore * sc.ore),
    };
  }

  finish(end, wallMs) {
    const now = this.world.tick / SIM.tickRate;
    this.#sample(now);
    const res = this.match?.result ?? null;
    const job = this.job;
    const sideOf = (team) => (job.alliances ? `a${job.alliances[team]}` : `t${team}`);
    const teams = this.teams.map((rec) => {
      const st = this.match?.stats?.teams?.[rec.team] ?? {};
      const ore = st.gathered?.ore ?? 0;
      const ranked = (map, pick) => [...map.entries()].filter(pick).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, TOUR.topNotes);
      const sizes = rec.waves.map((v) => v.size);
      return {
        team: rec.team, race: rec.race, difficulty: rec.difficulty, side: sideOf(rec.team),
        doctrine: rec.doctrine ? rec.ai?.doctrineId ?? rec.doctrine : null, metrics: copyMetrics(rec.ai?.metrics), // [AID1] doctrine in use (null = job without doctrine axis), its metrics
        eliminatedAt: rec.eliminatedAt, score: this.#score(rec.team),
        oreGathered: Math.round(ore), orePerMin: now > 0 ? round1(ore / (now / 60)) : 0,
        energyGathered: Math.round(st.gathered?.energy ?? 0),
        firstAttack: rec.ai?.stats?.firstAttackAt == null ? null : Math.round(rec.ai.stats.firstAttackAt),
        waves: rec.waves.length, waveSizes: sizes,
        waveAvg: sizes.length ? round1(sizes.reduce((s, v) => s + v, 0) / sizes.length) : 0,
        waveMax: sizes.length ? Math.max(...sizes) : 0, waveList: rec.waves,
        allInAt: rec.allInAt, allInCount: rec.allInCount, maxTier: rec.maxTier, research: st.research ?? 0,
        produced: st.produced ?? {}, lost: st.lost ?? {}, kills: st.kills ?? {}, built: rec.built,
        problems: ranked(rec.notes, ([k]) => TOUR.problemPatterns.some((p) => k.includes(p))),
        topNotes: ranked(rec.notes, () => true),
      };
    });
    // Winners: the match result, else (time limit) the side with the highest summed score
    let winners = res?.winners ?? [];
    let kind = end;
    if (!res && end === 'timeout') {
      const sums = new Map();
      for (const t of teams) if (t.eliminatedAt === null) sums.set(t.side, (sums.get(t.side) ?? 0) + t.score.total);
      const best = [...sums.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]?.[0];
      winners = teams.filter((t) => t.side === best && t.eliminatedAt === null).map((t) => t.team);
    } else if (res) kind = winners.length ? 'win' : 'draw';
    const win = new Set(winners);
    const alive = (t) => (t.eliminatedAt === null ? 1 : 0);
    // winners, then teams still alive, then later eliminations, then score
    const order = [...teams].sort((a, b) => (win.has(b.team) - win.has(a.team)) || (alive(b) - alive(a))
      || ((b.eliminatedAt ?? 0) - (a.eliminatedAt ?? 0)) || (b.score.total - a.score.total) || (a.team - b.team));
    order.forEach((t, i) => { t.won = win.has(t.team); t.place = t.won ? 1 : i + 1; });
    return {
      ...job, end: kind, reason: res?.reason ?? end, winners, duration: Math.round(now),
      wallMs: Math.round(wallMs), speed: wallMs > 0 ? round1(now / (wallMs / 1000)) : 0,
      teams, date: new Date().toISOString(),
    };
  }
}

/** One tick exactly like main.js simTick minus the visual-only parts (same as steelMen.det / ai.fastForward) */
function stepOnce(h) {
  const { world, commandBus, game } = h;
  commandBus.executeTick(world, world.tick + 1);
  world.update(1 / SIM.tickRate);
  game.match?.update(1 / SIM.tickRate);
  updateAis(world.tick / SIM.tickRate);
}

/** Renders at most one frame per TOUR.renderEveryMs (WebGLRenderer.render is an instance function) */
function throttleRender(renderer) {
  if (!renderer || !(TOUR.renderEveryMs > 0)) return () => {};
  const original = renderer.render;
  let last = 0;
  renderer.render = function tourRender(scene, camera) {
    const now = performance.now();
    if (now - last < TOUR.renderEveryMs) return;
    last = now;
    original.call(this, scene, camera);
  };
  return () => { renderer.render = original; };
}

/** Starts the job's match frozen at tick 0, puts an AI on every seat and plays it to the end or the time limit */
export async function playMatch(job, { title = '' } = {}) {
  const h = handle();
  if (matchesThisPage > 0) console.warn('[tour] a match already ran on this page – results may differ from a fresh page');
  matchesThisPage++;
  h.world.paused = true;
  h.game.menu?.show?.(false);
  const settings = {
    playerCount: job.players, races: job.races, seats: job.races.map(() => 'human'), seed: job.seed, map: job.map,
    startSet: job.startSet, startResearch: job.startResearch, alliances: job.alliances, victory: job.victory,
    fixedPlayerOptions: true, // player options pinned to their defaults (like steelMen.det)
  };
  await h.startGame(Object.fromEntries(Object.entries(settings).filter(([, v]) => v !== undefined && v !== null)));
  stopAutosave(); // the tour must not overwrite the player's autosave nor spend time on saves
  if (h.world.tick !== 0) throw new Error('[tour] the game loop ticked while world.paused');
  await startAiVsAi({ difficulty: job.difficulty, doctrine: job.doctrine ?? null, seed: job.seed }); // [AID1] null = fallback
  const tracker = new MatchTracker(h, job);
  const { world, game } = h;
  const endTick = Math.round(job.seconds * SIM.tickRate);
  const undoRender = throttleRender(h.renderer);
  setSoundMuted(true);
  const t0 = performance.now();
  let lastProgress = t0;
  let end = 'timeout';
  try {
    while (world.tick < endTick && !game.match?.result) {
      const c0 = performance.now();
      let n = 0;
      while (world.tick < endTick && !game.match?.result) {
        if (!world.readyForTick()) break;
        stepOnce(h);
        tracker.tick();
        if (++n % TOUR.timeCheckTicks === 0 && performance.now() - c0 > TOUR.chunkMs) break;
      }
      const wall = performance.now();
      if (n > 0) lastProgress = wall;
      else if (wall - lastProgress > TOUR.stallMs) { end = 'stalled'; console.warn(`[tour] stalled at tick ${world.tick}`); break; }
      document.title = `${title} ${Math.floor(world.tick / SIM.tickRate / 60)}:${String(Math.floor(world.tick / SIM.tickRate) % 60).padStart(2, '0')}`;
      if (TOUR.restMs > 0) await rest(TOUR.restMs); // [A10] night mode: rest between chunks so the CPU is never saturated
      else await yieldTask();
    }
  } finally {
    undoRender();
    setSoundMuted(false);
  }
  return tracker.finish(end, performance.now() - t0);
}

// ---------- tournament across reloads ----------

function urlProblem() {
  const p = new URLSearchParams(window.location.search);
  for (const k of ['map', 'mission', 'test']) if (p.has(k)) return `remove ?${k}= from the URL (it overrides the match settings)`;
  return null;
}

function printMatch(r, i, total) {
  const teams = r.teams.map((t) => `${t.race}/${t.difficulty}${t.doctrine ? `/${t.doctrine}` : ''} #${t.place} ore ${t.orePerMin}/min atk ${t.firstAttack ?? '-'} w${t.waves}`).join(' | ');
  console.info(`[tour] ${i}/${total} ${r.map} ${r.end} ${r.duration} s (${Math.round(r.wallMs / 1000)} s wall, ×${r.speed})  ${teams}`);
}

function eta(plan) {
  const done = plan.done ?? 0;
  if (!done) return null;
  return Math.round(((plan.wallMs ?? 0) / done) * (plan.jobs.length - plan.next) / 1000);
}

let continuing = false;
async function continueTour() {
  if (continuing) return;
  continuing = true;
  try {
    for (;;) {
      const plan = loadPlan();
      if (!plan || plan.stopped || plan.finished) return;
      if (plan.next >= plan.jobs.length) {
        plan.finished = true;
        savePlan(plan);
        document.title = `tour done (${plan.jobs.length})`;
        console.info(`[tour] finished: ${plan.jobs.length} job(s), ${Math.round((plan.wallMs ?? 0) / 1000)} s wall – copy(await steelMen.tour.markdown())`);
        return;
      }
      const job = plan.jobs[plan.next];
      if (plan.running === plan.next) plan.attempts = (plan.attempts ?? 0) + 1; // the page died during this job
      else plan.attempts = 0;
      if (plan.attempts >= TOUR.maxAttempts) {
        console.error(`[tour] job ${plan.next + 1} crashed ${plan.attempts}× – saved as 'crashed', skipped`, job.key);
        await saveResult({ ...job, end: 'crashed', reason: 'crashed', winners: [], duration: 0, wallMs: 0, speed: 0, teams: [], date: new Date().toISOString() });
        plan.next++; plan.running = -1; plan.attempts = 0;
        savePlan(plan);
        continue;
      }
      if (matchesThisPage > 0) { window.location.reload(); return; }
      plan.running = plan.next;
      savePlan(plan);
      const index = plan.next + 1;
      console.info(`[tour] ${index}/${plan.jobs.length} start ${job.key}${eta(plan) !== null ? ` (ETA ${Math.round(eta(plan) / 60)} min)` : ''}`);
      let result;
      try {
        result = await playMatch(job, { title: `tour ${index}/${plan.jobs.length}` });
      } catch (err) {
        console.error('[tour] match failed', err);
        result = { ...job, end: 'error', reason: String(err?.message ?? err), winners: [], duration: 0, wallMs: 0, speed: 0, teams: [], date: new Date().toISOString() };
      }
      await saveResult(result);
      printMatch(result, index, plan.jobs.length);
      const fresh = loadPlan() ?? plan; // stop() may have been called meanwhile
      fresh.next = index; fresh.running = -1; fresh.attempts = 0;
      fresh.done = (fresh.done ?? 0) + 1; fresh.wallMs = (fresh.wallMs ?? 0) + (result.wallMs ?? 0);
      savePlan(fresh);
      if (fresh.stopped) { console.info('[tour] stopped – steelMen.tour.resume() continues'); return; }
      if (fresh.next < fresh.jobs.length) { await sleep(TOUR.reloadDelayMs); window.location.reload(); return; }
    }
  } finally {
    continuing = false;
  }
}

/**
 * Starts a tournament (continues across page reloads until every job is saved).
 * @param {object} [o]
 *   players: 2 | 4 | 8 | [2, 4, 8]  seat counts; maps: [ids] (each used for its own player count) | { 2: [...], 4: [...] }
 *     (missing = the first skirmish map of that player count)
 *   races: 'allPairs' (default 2p; seats alternate A/B with more players) | 'rotate' (default 3+ p) | [[race, …], …];
 *     mirror (A vs A too), swap (B/A too – other start positions)
 *   difficulty: ['hard', ['hard', 'normal'], …] – each entry = one job; a string = every seat, a list = per seat (cyclic)
 *   [AID1] doctrine: ['defender', ['defender', 'vehicles'], …] – like difficulty (AID1.random drawn from the job seed);
 *     missing = no axis (AIs play AID1.fallback, job keys as before). Results: team.doctrine, team.metrics (ai.metrics copy)
 *   startResearch: [0..3]; startSet: [1..4 | id]; seeds: [...]; seconds: game time limit; alliances: [per seat] | { 4: [...] }
 *   victory: condition id; label: tag of the results ('before' / 'after'); rerun: true = also jobs already saved;
 *   dryRun: true = only return the jobs
 */
export async function runTour(o = {}) {
  const problem = urlProblem();
  if (problem) throw new Error(`[tour] ${problem}`);
  const all = await buildJobs(o);
  const done = o.rerun ? new Set() : await doneKeys();
  const jobs = all.filter((j) => !done.has(j.key));
  if (o.dryRun) { console.table(jobs.map((j) => ({ key: j.key }))); return jobs; }
  if (all.length !== jobs.length) console.info(`[tour] ${all.length - jobs.length} job(s) already saved – skipped (rerun: true plays them again)`);
  if (!jobs.length) { console.info('[tour] nothing to play'); return []; }
  savePlan({ label: o.label ?? TOUR.defaultLabel, jobs, next: 0, running: -1, attempts: 0, done: 0, wallMs: 0, startedAt: new Date().toISOString() });
  console.info(`[tour] ${jobs.length} job(s) planned; each match reloads the page. Progress: tab title + console; steelMen.tour.stop() stops after the current match.`);
  if (matchesThisPage > 0 || handle().game.match) { window.location.reload(); return jobs; }
  continueTour();
  return jobs;
}

/** First job of the matrix on this page, saved like a tournament match; no reload. Measures the speed of one match. */
export async function runOne(o = {}) {
  const problem = urlProblem();
  if (problem) throw new Error(`[tour] ${problem}`);
  const [job] = await buildJobs(o);
  if (!job) throw new Error('[tour] no job');
  const r = await playMatch(job, { title: 'tour one' });
  await saveResult(r);
  printMatch(r, 1, 1);
  return r;
}

export function tourStatus() {
  const plan = loadPlan();
  if (!plan) return null;
  const s = { label: plan.label, next: plan.next, total: plan.jobs.length, done: plan.done ?? 0, stopped: !!plan.stopped,
    finished: !!plan.finished, avgWallS: plan.done ? Math.round(plan.wallMs / plan.done / 1000) : null, etaMin: eta(plan) === null ? null : Math.round(eta(plan) / 60) };
  console.table([s]);
  return s;
}

export function tourStop() {
  const plan = loadPlan();
  if (!plan) return false;
  plan.stopped = true;
  savePlan(plan);
  console.info('[tour] stops after the current match');
  return true;
}

export function tourResume() {
  const plan = loadPlan();
  if (!plan) return false;
  plan.stopped = false;
  plan.finished = false;
  savePlan(plan);
  if (matchesThisPage > 0 || handle().game.match) window.location.reload();
  else continueTour();
  return true;
}

/** Saved results (optionally only one label), in job-key order */
export async function tourResults(label = null) {
  const list = (await allResults()).filter((r) => label == null || r.label === label);
  return list.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

/** Deletes every result and the plan */
export async function tourClear() {
  savePlan(null);
  await withStore('readwrite', (s) => s.clear());
  console.info('[tour] results and plan cleared');
}

// ---------- markdown ----------

const avg = (list) => (list.length ? list.reduce((s, v) => s + v, 0) / list.length : null);
const fmt = (v, digits = 0) => (v == null || Number.isNaN(v) ? '-' : digits ? v.toFixed(digits) : String(Math.round(v)));
const pct = (a, b) => (b ? `${Math.round((100 * a) / b)} %` : '-');
const row = (cells) => `| ${cells.join(' | ')} |`;
const head = (cells) => `${row(cells)}\n${row(cells.map(() => '---'))}`;

/** [AID1] Group label of a team: race and difficulty, + doctrine when the job had a doctrine axis (old keys unchanged) */
const teamLabel = (r, t) => `${t.race} ${t.difficulty}${r.doctrine && t.doctrine ? ` ${t.doctrine}` : ''}`;

function groupTeams(results) {
  const groups = new Map(); // "earth hard" -> [{ r, t }]
  for (const r of results) for (const t of r.teams) {
    const k = teamLabel(r, t);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push({ r, t });
  }
  return [...groups.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1));
}

function summaryTable(results) {
  const lines = [head(['race diff', 'games', 'wins', 'win %', 'avg place', 'ore/min', '1st attack s', 'waves', 'avg wave', 'all-in %', 'max tier', 'lost mech/veh/str'])];
  for (const [k, list] of groupTeams(results)) {
    const ts = list.map((x) => x.t);
    const wins = ts.filter((t) => t.won).length;
    const firsts = ts.map((t) => t.firstAttack).filter((v) => v != null);
    const waveSizes = ts.flatMap((t) => t.waveSizes ?? []);
    lines.push(row([k, ts.length, wins, pct(wins, ts.length), fmt(avg(ts.map((t) => t.place)), 2), fmt(avg(ts.map((t) => t.orePerMin)), 1),
      `${fmt(avg(firsts))} (${firsts.length}/${ts.length})`, fmt(avg(ts.map((t) => t.waves)), 1), fmt(avg(waveSizes), 1),
      pct(ts.filter((t) => t.allInAt != null).length, ts.length), fmt(avg(ts.map((t) => t.maxTier)), 1),
      `${fmt(avg(ts.map((t) => t.lost?.mech ?? 0)), 1)}/${fmt(avg(ts.map((t) => t.lost?.vehicle ?? 0)), 1)}/${fmt(avg(ts.map((t) => t.lost?.structure ?? 0)), 1)}`]));
  }
  return lines.join('\n');
}

function pairTable(results) {
  const pairs = new Map();
  for (const r of results) {
    if (r.players !== 2 || r.teams.length !== 2) continue;
    const [a, b] = r.teams;
    const k = `${teamLabel(r, a)} vs ${teamLabel(r, b)}`;
    const p = pairs.get(k) ?? { games: 0, a: 0, b: 0, timeout: 0, draw: 0, dur: [] };
    p.games++;
    if (r.end === 'draw') p.draw++;
    else if (a.won) p.a++;
    else if (b.won) p.b++;
    if (r.end === 'timeout') p.timeout++;
    p.dur.push(r.duration);
    pairs.set(k, p);
  }
  if (!pairs.size) return '';
  const lines = [head(['pairing (team 0 vs 1)', 'games', 'team 0 wins', 'team 1 wins', 'draws', 'of them timeout', 'avg length s'])];
  for (const [k, p] of [...pairs.entries()].sort()) lines.push(row([k, p.games, p.a, p.b, p.draw, p.timeout, fmt(avg(p.dur))]));
  return lines.join('\n');
}

function matchTable(results) {
  const lines = [head(['#', 'map', 'set', 'res', 'seed', 'end', 'length s', 'wall s', 'teams (race/diff/doctrine #place · ore/min · 1st attack · waves(avg) · all-in · tier · lost mech · metrics)'])];
  results.forEach((r, i) => {
    const teams = r.teams.map((t) => `${t.race}/${t.difficulty}${t.doctrine ? `/${t.doctrine}` : ''} #${t.place} · ${t.orePerMin} · ${t.firstAttack ?? '-'} · ${t.waves}(${t.waveAvg}) · ${t.allInAt ?? '-'} · t${t.maxTier} · ${t.lost?.mech ?? 0}${metricsText(t.metrics)}`).join('<br>');
    lines.push(row([i + 1, r.map, r.startSet ?? 'default', r.startResearch, r.seed, r.end, r.duration, Math.round(r.wallMs / 1000), teams || r.reason]));
  });
  return lines.join('\n');
}

// ---------- [AID1] doctrines ----------

const SECONDS_PER_MINUTE = 60;

/** [key, value] pairs of a metrics object: nested objects as dotted keys, arrays as `key.count`, primitives as they are */
function flattenMetrics(obj, prefix = '', out = []) {
  for (const [k, v] of Object.entries(obj ?? {})) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (Array.isArray(v)) out.push([`${key}.count`, v.length]);
    else if (v !== null && typeof v === 'object') flattenMetrics(v, key, out);
    else if (v !== null && v !== undefined) out.push([key, v]);
  }
  return out;
}

const metricValue = (v) => (typeof v === 'number' ? String(round1(v)) : String(v).replace(/\|/g, '/'));
/** " · key: value, …" of a team's metrics ('' without any) */
function metricsText(metrics) {
  const list = flattenMetrics(metrics);
  return list.length ? ` · ${list.map(([k, v]) => `${k}: ${metricValue(v)}`).join(', ')}` : '';
}

/** Index of the AID1.lengthBuckets bucket of a match length (s) */
function lengthBucket(seconds) {
  const i = AID1.lengthBuckets.findIndex((limit) => seconds <= limit);
  return i < 0 ? AID1.lengthBuckets.length : i;
}

function bucketNames() {
  const mins = AID1.lengthBuckets.map((s) => Math.round(s / SECONDS_PER_MINUTE));
  return [...mins.map((m, i) => (i ? `${mins[i - 1]}–${m} min` : `≤ ${m} min`)), `${mins[mins.length - 1]}+ min`];
}

const byDoctrine = (results) => {
  const groups = new Map(); // doctrine -> [{ r, t }]
  for (const r of results) for (const t of r.teams) {
    if (!t.doctrine) continue;
    if (!groups.has(t.doctrine)) groups.set(t.doctrine, []);
    groups.get(t.doctrine).push({ r, t });
  }
  return [...groups.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1));
};

/** Wins per doctrine, overall and by match length (overview only, no target ratio) */
function doctrineTable(results) {
  const groups = byDoctrine(results);
  if (!groups.length) return '';
  const names = bucketNames();
  const lines = [head(['doctrine', 'games', 'wins', 'win %', ...names.map((n) => `wins ${n}`)])];
  for (const [doctrine, list] of groups) {
    const wins = list.filter((x) => x.t.won).length;
    const cells = names.map((_, b) => {
      const inB = list.filter((x) => lengthBucket(x.r.duration) === b);
      const w = inB.filter((x) => x.t.won).length;
      return `${w}/${inB.length} (${pct(w, inB.length)})`;
    });
    lines.push(row([doctrine, list.length, wins, pct(wins, list.length), ...cells]));
  }
  return lines.join('\n');
}

/** Character metrics per doctrine: numbers averaged, booleans as share true, other values counted */
function metricsTable(results) {
  const rows = [];
  for (const [doctrine, list] of byDoctrine(results)) {
    const acc = new Map(); // key -> { sum, n, yes, other: Map(value -> count) }
    for (const { t } of list) for (const [k, v] of flattenMetrics(t.metrics)) {
      const a = acc.get(k) ?? { sum: 0, n: 0, yes: 0, bools: 0, other: new Map() };
      if (typeof v === 'number') { a.sum += v; a.n++; } else if (typeof v === 'boolean') { a.bools++; if (v) a.yes++; } else a.other.set(v, (a.other.get(v) ?? 0) + 1);
      acc.set(k, a);
    }
    if (!acc.size) continue;
    const cells = [...acc.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([k, a]) => {
      if (a.n) return `${k}: ${fmt(a.sum / a.n, 1)}`;
      if (a.bools) return `${k}: ${pct(a.yes, a.bools)}`;
      return `${k}: ${[...a.other.entries()].map(([v, n]) => `${metricValue(v)} ×${n}`).join(', ')}`;
    });
    rows.push(row([doctrine, list.length, cells.join('<br>')]));
  }
  return rows.length ? [head(['doctrine', 'teams', 'metrics (average per team)']), ...rows].join('\n') : '';
}

function problemTable(results) {
  const lines = [head(['race diff', 'AI log problems (total count over all games)'])];
  for (const [k, list] of groupTeams(results)) {
    const bag = new Map();
    for (const { t } of list) for (const [text, n] of t.problems ?? []) bag.set(text, (bag.get(text) ?? 0) + n);
    const top = [...bag.entries()].sort((a, b) => b[1] - a[1]).slice(0, TOUR.topNotes).map(([text, n]) => `${n}× ${text.replace(/\|/g, '/')}`);
    lines.push(row([k, top.join('<br>') || '-']));
  }
  return lines.join('\n');
}

function builtTable(results) {
  const lines = [head(['race diff', ...KINDS.map((k) => `${k} (avg per game)`)])];
  for (const [k, list] of groupTeams(results)) {
    const cells = KINDS.map((kind) => {
      const bag = new Map();
      for (const { t } of list) for (const [id, n] of Object.entries(t.built?.[kind] ?? {})) bag.set(id, (bag.get(id) ?? 0) + n);
      return [...bag.entries()].sort((a, b) => b[1] - a[1]).slice(0, TOUR.topTypes).map(([id, n]) => `${id} ${fmt(n / list.length, 1)}`).join('<br>') || '-';
    });
    lines.push(row([k, ...cells]));
  }
  return lines.join('\n');
}

function compareTable(byLabel) {
  const labels = [...byLabel.keys()];
  if (labels.length < 2) return '';
  const keys = new Set();
  const stats = new Map(); // label -> Map(raceDiff -> { win, ore, atk })
  for (const [label, results] of byLabel) {
    const m = new Map();
    for (const [k, list] of groupTeams(results)) {
      keys.add(k);
      const ts = list.map((x) => x.t);
      m.set(k, { win: pct(ts.filter((t) => t.won).length, ts.length), ore: fmt(avg(ts.map((t) => t.orePerMin)), 1),
        atk: fmt(avg(ts.map((t) => t.firstAttack).filter((v) => v != null))) });
    }
    stats.set(label, m);
  }
  const lines = [head(['race diff', ...labels.flatMap((l) => [`${l} win %`, `${l} ore/min`, `${l} 1st attack`])])];
  for (const k of [...keys].sort()) {
    lines.push(row([k, ...labels.flatMap((l) => { const s = stats.get(l).get(k); return s ? [s.win, s.ore, s.atk] : ['-', '-', '-']; })]));
  }
  return lines.join('\n');
}

/** Markdown of the saved results for docs/notes/a10-tournament.md (grouped by label) */
export async function tourMarkdown({ label = null, matches = true } = {}) {
  const results = await tourResults(label);
  const byLabel = new Map();
  for (const r of results) {
    if (!byLabel.has(r.label)) byLabel.set(r.label, []);
    byLabel.get(r.label).push(r);
  }
  const out = [`# AI tournament (${results.length} matches)`];
  const cmp = compareTable(byLabel);
  if (cmp) out.push('## Comparison of labels', cmp);
  for (const [l, list] of byLabel) {
    const played = list.filter((r) => r.teams.length);
    const failed = list.length - played.length;
    const wall = avg(played.map((r) => r.wallMs / 1000));
    out.push(`## ${l} – ${list.length} matches${failed ? ` (${failed} crashed / error)` : ''}`,
      `End: ${['win', 'draw', 'timeout', 'stalled'].map((e) => `${e} ${played.filter((r) => r.end === e).length}`).join(', ')}; `
      + `avg wall ${fmt(wall)} s per match, avg speed ×${fmt(avg(played.map((r) => r.speed)), 1)}.`,
      '### Per race and difficulty', summaryTable(played));
    const doctrines = doctrineTable(played); // [AID1]
    if (doctrines) out.push('### Per doctrine (wins by match length)', doctrines);
    const metrics = metricsTable(played);
    if (metrics) out.push('### Doctrine metrics', metrics);
    const pairs = pairTable(played);
    if (pairs) out.push('### 1v1 pairings', pairs);
    out.push('### AI log problems', problemTable(played), '### Built (finished buildings, produced units)', builtTable(played));
    if (matches) out.push('### Matches', matchTable(list));
  }
  const md = out.join('\n\n');
  console.log(md);
  return md;
}

/** Puts steelMen.tour on the debug handle and continues a running tournament after a reload (call once from main.js) */
export function installTournamentConsole() {
  if (typeof window === 'undefined') return;
  window.steelMen ??= {};
  window.steelMen.tour = {
    run: runTour, one: runOne, jobs: buildJobs, status: tourStatus, stop: tourStop, resume: tourResume,
    results: tourResults, markdown: tourMarkdown, clear: tourClear, play: playMatch,
  };
  const plan = loadPlan();
  if (!plan || plan.stopped || plan.finished) return;
  const problem = urlProblem();
  if (problem) { console.warn(`[tour] tournament paused: ${problem}`); return; }
  const started = performance.now();
  const wait = () => {
    const h = window.steelMen;
    if (h?.game?.menu && h.startGame && !h.game.match) { continueTour(); return; }
    if (performance.now() - started > TOUR.menuTimeoutMs) { console.error('[tour] the main menu did not appear – steelMen.tour.resume()'); return; }
    setTimeout(wait, TOUR.menuWaitMs);
  };
  setTimeout(wait, TOUR.menuWaitMs);
}
