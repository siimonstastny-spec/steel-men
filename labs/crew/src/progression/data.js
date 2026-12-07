// STEEL MEN: Crew - loads data/progression.json (block C15) -> { data, problems } (cleanProgression). One shared promise; a
// failed load is forgotten so the next call tries again. Fetch only here - the rest of src/progression/** is pure.
//
//   const { catalog } = await loadLoadoutData();
//   const { data, problems } = await loadProgressionData({ catalog });   // catalog: unknown part ids -> problems
import { PROGRESSION_DATA, PROGRESSION_ROOT_URL } from '../config/progression.js';
import { cleanProgression } from './progression.js';

let job = null;

/**
 * @param {object} [options]
 * @param {object} [options.catalog]  part catalog (loadout/catalog.js) to check levelUnlocks against (only used on the first load)
 * @param {string} [options.rootUrl]  project root as a URL (default: derived from the config file location)
 * @param {boolean} [options.fresh]   load again, ignoring the cached result
 * @returns {Promise<{ data: object, problems: string[] }>}
 */
export function loadProgressionData({ catalog = null, rootUrl = PROGRESSION_ROOT_URL, fresh = false } = {}) {
  if (job && !fresh) return job;
  const run = (async () => {
    const res = await fetch(new URL(PROGRESSION_DATA.file, rootUrl));
    if (!res.ok) throw new Error(`${PROGRESSION_DATA.file}: HTTP ${res.status}`);
    return cleanProgression(await res.json(), catalog);
  })();
  job = run;
  run.catch(() => { if (job === run) job = null; });
  return run;
}

/** Forgets the cached data (tests) */
export function resetProgressionData() { job = null; }
