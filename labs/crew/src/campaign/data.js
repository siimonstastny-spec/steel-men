// STEEL MEN: Crew - loads data/campaign.json (block C91) and checks it: the arenas it names must exist (data/arenas/<id>.json),
// the parts against the part catalog, the reward portraits against data/portraits.json. Fetch only here - the rest of
// src/campaign/ is pure. A failed load is forgotten so the next call tries again; problems go to the console once per load.
//
//   const data = await loadCampaign({ catalog, portraits });   // cleanCampaign(...) result; never rejects (no file = empty + problem)
//   campaignNow();                                             // the last cleaned data or null (synchronous readers, debug)
import { CAMPAIGN_DATA, CAMPAIGN_ROOT_URL } from '../config/campaign.js';
import { cleanCampaign, emptyCampaignData } from './campaign.js';

let rawJob = null;
let arenaJob = null;
let last = null;   // { catalog, portraits, data }

/** Raw data/campaign.json (parsed). Rejects when it cannot be read. */
export function loadCampaignData({ rootUrl = CAMPAIGN_ROOT_URL, fresh = false } = {}) {
  if (rawJob && !fresh) return rawJob;
  const run = fetch(new URL(CAMPAIGN_DATA.file, rootUrl)).then((res) => {
    if (!res.ok) throw new Error(`${CAMPAIGN_DATA.file}: HTTP ${res.status}`);
    return res.json();
  });
  rawJob = run;
  run.catch(() => { if (rawJob === run) rawJob = null; });
  return run;
}

/** The arena ids of the raw data that exist (their data/arenas/<id>.json loads); null = could not check (shape check only) */
function existingArenas(raw, rootUrl) {
  if (arenaJob) return arenaJob;
  const ids = [...new Set((Array.isArray(raw?.missions) ? raw.missions : []).map((m) => m?.arena).filter((id) => typeof id === 'string' && /^[a-z0-9_-]+$/i.test(id)))];
  const run = Promise.all(ids.map((id) => fetch(new URL(CAMPAIGN_DATA.arenaFile.replace('{id}', id), rootUrl))
    .then((res) => (res.ok ? id : null), () => null)))
    .then((list) => list.filter(Boolean));
  arenaJob = run;
  return run;
}

/**
 * The cleaned campaign (cleanCampaign); never rejects. catalog = the part catalog (HangarContext ensureHangarData().catalog),
 * portraits = the portrait catalog (loadPortraitCatalog()); null = that check is done in shape only. The same inputs give the
 * cached result.
 */
export async function loadCampaign({ catalog = null, portraits = null, rootUrl = CAMPAIGN_ROOT_URL, fresh = false } = {}) {
  if (!fresh && last && last.catalog === catalog && last.portraits === portraits) return last.data;
  if (fresh) arenaJob = null;
  try {
    const raw = await loadCampaignData({ rootUrl, fresh });
    const arenas = await existingArenas(raw, rootUrl);
    const data = cleanCampaign(raw, { catalog, arenas, portraits });
    if (data.problems.length > 0) console.warn('[crew] campaign:', data.problems.join('; '));
    last = { catalog, portraits, data };
    return data;
  } catch (err) {
    console.warn('[crew] campaign not loaded', err);
    const data = emptyCampaignData();
    data.problems.push(`campaign: ${err?.message ?? err}`);
    return data;
  }
}

/** The last cleaned data or null */
export const campaignNow = () => last?.data ?? null;

/** Forgets the cached data (tests) */
export function resetCampaignData() { rawJob = null; arenaJob = null; last = null; }
