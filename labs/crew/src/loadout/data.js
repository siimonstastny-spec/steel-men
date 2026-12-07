// STEEL MEN: Crew - loads the data of the hangar / workshop (block C6): stats.json, loadout.json, balance.json, models.json,
// missions.json -> { catalog, missions, problems }. One shared promise (the menu screens and the tests all use it); a failed
// load is forgotten so the next call tries again. Fetch only here - the rest of src/loadout/** is pure.
import { LOADOUT_DATA, LOADOUT_ROOT_URL } from '../config/loadout.js';
import { buildCatalog } from './catalog.js';
import { cleanMissions } from './missions.js';
import { PROGRESSION_DATA } from '../config/progression.js';      // [C15]
import { cleanProgression } from '../progression/progression.js';

let job = null;

async function fetchJson(path, rootUrl) {
  const res = await fetch(new URL(path, rootUrl));
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return res.json();
}

/**
 * @param {object} [options]
 * @param {string} [options.rootUrl]  project root as a URL (default: derived from the config file location)
 * @param {boolean} [options.fresh]   load again, ignoring the cached result
 * @returns {Promise<{ catalog: object, missions: object[], problems: string[], balance: object, progression: object }>}
 *   problems = data warnings (catalog + missions + progression); progression = cleaned data/progression.json (block C15)
 */
export function loadLoadoutData({ rootUrl = LOADOUT_ROOT_URL, fresh = false } = {}) {
  if (job && !fresh) return job;
  const run = (async () => {
    const [stats, loadout, balance, models, rawMissions, rawProgression] = await Promise.all([
      fetchJson(LOADOUT_DATA.stats, rootUrl), fetchJson(LOADOUT_DATA.loadout, rootUrl), fetchJson(LOADOUT_DATA.balance, rootUrl),
      fetchJson(LOADOUT_DATA.models, rootUrl).catch(() => null),   // no model catalog: every faction model is trusted
      fetchJson(LOADOUT_DATA.missions, rootUrl),
      fetchJson(PROGRESSION_DATA.file, rootUrl).catch(() => null),   // [C15] missing file: neutral curve, no XP (in problems)
    ]);
    const catalog = buildCatalog({ stats, loadout, balance, models });
    const { list, problems } = cleanMissions(rawMissions, catalog, loadout.rewardDefaults);
    const progression = cleanProgression(rawProgression, catalog);
    return { catalog, missions: list, problems: [...catalog.warnings, ...problems, ...progression.problems], balance, progression: progression.data };
  })();
  job = run;
  run.catch(() => { if (job === run) job = null; });
  return run;
}

/** Forgets the cached data (tests) */
export function resetLoadoutData() { job = null; }
