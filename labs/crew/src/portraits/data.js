// STEEL MEN: Crew - loads data/portraits.json (block C87). One shared promise (menu screens, the lobby, the arena results and the
// tests all use it); a failed load is forgotten so the next call tries again. Fetch only here - the rest of src/portraits/ is pure,
// except the HTML helpers (html.js).
// The first successful load also: checks the ids against the mech cosmetics (data/cosmetics.json; a conflict is dropped and
// reported to the console, only here at load), hands the rules to the profile (setPortraitRules: an old profile / unknown id gets
// the slot's default portrait) and keeps the catalog for synchronous readers (portraitCatalogNow: the HTML of a screen).
//
//   await loadPortraitCatalog();   portraitCatalogNow();   // null until loaded
import { PORTRAITS_DATA, PORTRAITS_ROOT_URL } from '../config/portraits.js';
import { PILOT_LIMITS } from '../config/pilots.js';
import { setPortraitRules } from '../core/Profile.js';
import { loadCosmeticData } from '../cosmetics/data.js';
import { buildPortraitCatalog, emptyPortraitCatalog, portraitRulesOf } from './catalog.js';

let job = null;
let now = null;

/** Raw data/portraits.json (parsed). Rejects when it cannot be read. */
export function loadPortraitData({ rootUrl = PORTRAITS_ROOT_URL, fresh = false } = {}) {
  if (job && !fresh) return job;
  const run = fetch(new URL(PORTRAITS_DATA.file, rootUrl)).then((res) => {
    if (!res.ok) throw new Error(`${PORTRAITS_DATA.file}: HTTP ${res.status}`);
    return res.json();
  });
  job = run;
  run.catch(() => { if (job === run) job = null; });
  return run;
}

/** Item ids of data/cosmetics.json (an unreadable file = none: nothing to clash with) */
async function cosmeticIds(rootUrl) {
  try {
    const raw = await loadCosmeticData({ rootUrl });
    return (Array.isArray(raw?.items) ? raw.items : []).map((it) => it?.id).filter((id) => typeof id === 'string');
  } catch {
    return [];
  }
}

let catalogJob = null;

/**
 * The cleaned catalog (buildPortraitCatalog); never rejects: a missing / broken file gives an empty catalog with a problem line.
 * The first load applies the rules to the profile (setPortraitRules) and makes portraitCatalogNow() return it.
 */
export function loadPortraitCatalog({ rootUrl = PORTRAITS_ROOT_URL, fresh = false } = {}) {
  if (catalogJob && !fresh) return catalogJob;
  catalogJob = (async () => {
    try {
      const [raw, reservedIds] = await Promise.all([loadPortraitData({ rootUrl, fresh }), cosmeticIds(rootUrl)]);
      const cat = buildPortraitCatalog(raw, { reservedIds });
      if (cat.problems.length > 0) console.warn('[crew] portraits:', cat.problems.join('; '));
      now = cat;
      setPortraitRules(portraitRulesOf(cat, PILOT_LIMITS.slots));
      return cat;
    } catch (err) {
      console.warn('[crew] portraits not loaded', err);
      catalogJob = null;   // the next call tries again
      const cat = emptyPortraitCatalog();
      cat.problems.push(`portraits: ${err?.message ?? err}`);
      return cat;
    }
  })();
  return catalogJob;
}

/** The loaded catalog or null (still loading / failed): the HTML helpers show the silhouette then */
export const portraitCatalogNow = () => now;

/** Forgets the cached data (tests) */
export function resetPortraitData() { job = null; catalogJob = null; now = null; }
