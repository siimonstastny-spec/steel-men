// STEEL MEN: Crew - loads data/cosmetics.json (block C18). One shared promise of the raw data (the menu, the arena view and the
// tests all use it); a failed load is forgotten so the next call tries again. Fetch only here - the rest of src/cosmetics/** is
// pure, except the view helpers (CosmeticLibrary.js, placeholders.js).
import { COSMETICS_DATA, COSMETICS_ROOT_URL } from '../config/cosmetics.js';
import { buildCosmeticCatalog, emptyCosmeticCatalog } from './catalog.js';

let job = null;

/**
 * Raw data/cosmetics.json (parsed). Rejects when it cannot be read.
 * @param {{ rootUrl?: string, fresh?: boolean }} [options]
 */
export function loadCosmeticData({ rootUrl = COSMETICS_ROOT_URL, fresh = false } = {}) {
  if (job && !fresh) return job;
  const run = fetch(new URL(COSMETICS_DATA.file, rootUrl)).then((res) => {
    if (!res.ok) throw new Error(`${COSMETICS_DATA.file}: HTTP ${res.status}`);
    return res.json();
  });
  job = run;
  run.catch(() => { if (job === run) job = null; });
  return run;
}

/** The cleaned catalog (buildCosmeticCatalog); never rejects: a missing / broken file gives an empty catalog with a problem line */
export async function loadCosmeticCatalog({ factionIds = null, factionModels = null, rootUrl, fresh = false } = {}) {
  try {
    return buildCosmeticCatalog(await loadCosmeticData({ rootUrl, fresh }), { factionIds, factionModels });   // [C63] factionModels
  } catch (err) {
    console.warn('[crew] cosmetics not loaded', err);
    const cat = emptyCosmeticCatalog();
    cat.problems.push(`cosmetics: ${err?.message ?? err}`);
    return cat;
  }
}

/** Forgets the cached data (tests) */
export function resetCosmeticData() { job = null; }
