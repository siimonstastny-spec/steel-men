// STEEL MEN: Crew - loads the campaign's mission scripts (block C92): data/campaign/missions/index.json (which missions have
// a script) and data/campaign/missions/<id>.json, checked by mission.js against the campaign data, the arena, the balance
// and the part catalog. Fetch only here. A failed load is forgotten (the next call tries again); problems go to the
// console once per load. Never rejects.
//
//   const ids = await loadMissionIndex();                     // ['p2', 'r1'] ([] when the index is missing)
//   const r = await loadMissionScript(mission, { data, catalog });   // { ok, script, problems, warnings } | null (no script)
//   missionScriptNow(id);                                     // the last result (synchronous: the Start click) or null
import { CAMPAIGN_MISSION, CAMPAIGN_ROOT_URL } from '../config/campaign.js';
import { LOADOUT_DATA } from '../config/loadout.js';
import { cleanMissionScript } from './mission.js';
import { effectsFor, effectTotals } from './progress.js';   // [C101 release] the player's branch (as missionSession.js)
import { getCampaign } from '../core/Profile.js';
import { campaignNow } from './data.js';
import { withMapCollision } from '../game/mapCollision.js';   // [C138 QA] model collision for the point checks

/**
 * [C101 release] The save's branch of a mission's script - the same inputs buildMissionSession (missionSession.js) gives the
 * plan: { difficulty, effects (the choices' effects; a replay gets its first play's, C99), campaignFlags }. Keep in step.
 */
export function missionBranch(save, mission, data) {
  return {
    difficulty: save?.difficulty ?? null,
    effects: effectTotals(effectsFor(save, mission.id, data)),
    campaignFlags: { ...(save?.flags ?? {}) },
  };
}

let indexJob = null;
let balanceJob = null;
const scriptJobs = new Map();   // id -> Promise<result | null>
const results = new Map();      // id -> result (missionScriptNow)
const arenaJobs = new Map();    // arena id -> Promise<arena data | null>

const fetchJson = (path, rootUrl) => fetch(new URL(path, rootUrl)).then((res) => {
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return res.json();
});

/** Mission ids that have a script (data order); [] when the index cannot be read */
export function loadMissionIndex({ rootUrl = CAMPAIGN_ROOT_URL } = {}) {
  if (!indexJob) {
    const run = fetchJson(CAMPAIGN_MISSION.index, rootUrl)
      .then((raw) => (Array.isArray(raw?.missions) ? raw.missions.filter((id) => typeof id === 'string') : []))
      .catch((err) => { console.warn('[crew] campaign missions index not loaded', err); if (indexJob === run) indexJob = null; return []; });
    indexJob = run;
  }
  return indexJob;
}

/** data/balance.json (the mech ids and the campaign mode the check needs); null when it cannot be read */
function loadBalance(rootUrl) {
  if (!balanceJob) {
    const run = fetchJson(LOADOUT_DATA.balance, rootUrl).catch((err) => { console.warn('[crew] balance not loaded', err); if (balanceJob === run) balanceJob = null; return null; });
    balanceJob = run;
  }
  return balanceJob;
}

/** The arena layout (point checks); null when it cannot be read */
function loadArena(id, rootUrl) {
  if (!arenaJobs.has(id)) {
    // [C138 QA] an arena with collision "model": the points are checked against the composed model shapes (mission.js)
    const run = fetchJson(`data/arenas/${id}.json`, rootUrl).then((a) => withMapCollision(a))
      .catch(() => { arenaJobs.delete(id); return null; });
    arenaJobs.set(id, run);
  }
  return arenaJobs.get(id);
}

/**
 * The checked script of a mission (cleaned C91 mission object): null when the mission has none (not in the index), else
 * cleanMissionScript's { ok, script, problems, warnings } (+ balance: the loaded data/balance.json). data = the cleaned
 * campaign, catalog = the part catalog (null = shape only).
 */
export function loadMissionScript(mission, { data = null, catalog = null, save, rootUrl = CAMPAIGN_ROOT_URL } = {}) {
  const id = mission?.id;
  if (typeof id !== 'string') return Promise.resolve(null);
  // [C101 release] checked in the player's own branch (save default = the profile's campaign; null = the default plan)
  const sv = save === undefined ? (getCampaign?.() ?? null) : save;
  const branch = sv ? missionBranch(sv, mission, data ?? campaignNow()) : null;   // campaignNow = missionSession's default
  const key = `${id}|${catalog ? 1 : 0}|${branch ? JSON.stringify(branch) : ''}`;
  if (scriptJobs.has(key)) return scriptJobs.get(key);
  const run = (async () => {
    const ids = await loadMissionIndex({ rootUrl });
    if (!ids.includes(id)) return null;
    const [raw, balance, arena] = await Promise.all([
      fetchJson(CAMPAIGN_MISSION.file.replace('{id}', id), rootUrl), loadBalance(rootUrl), loadArena(mission.arena, rootUrl)]);
    const r = { ...cleanMissionScript(raw, { mission, data, arena, balance, catalog, branch }), balance };
    if (r.problems.length > 0) console.warn(`[crew] campaign mission ${id}:`, r.problems.join('; '));
    if (r.warnings.length > 0) console.info(`[crew] campaign mission ${id}:`, r.warnings.join('; '));
    results.set(id, r);
    return r;
  })().catch((err) => {
    console.warn(`[crew] campaign mission ${id} not loaded`, err);
    scriptJobs.delete(key);
    return { ok: false, script: null, problems: [String(err?.message ?? err)], warnings: [], balance: null };
  });
  scriptJobs.set(key, run);
  return run;
}

/** The last loaded result of a mission's script (null = not loaded yet / none) */
export const missionScriptNow = (id) => results.get(id) ?? null;

/** Forgets every loaded script (tests, the debug console after editing a file) */
export function resetMissionData() {
  indexJob = null; balanceJob = null;
  scriptJobs.clear(); results.clear(); arenaJobs.clear();
}
