// STEEL MEN: Crew - loads data/achievements.json (block C33). One shared promise; a failed load is forgotten so the next call tries
// again. Fetch only here - the rest of src/achievements/** is pure.
//
//   loadAchievementData()     // -> Promise<raw json>   (rejects when it cannot be read)
//   loadAchievements()        // -> Promise<cleaned data> (never rejects: a missing / broken file = no achievements + a problem line)
//   achievementsNow()         // -> the cleaned data once loaded, else null (synchronous: menu screens)
import { ACHIEVEMENTS_DATA, ACHIEVEMENTS_ROOT_URL } from '../config/achievements.js';
import { cleanAchievements, emptyAchievements } from './achievements.js';

let job = null;
let cleanJob = null;
let current = null;

/** Raw data/achievements.json (parsed). Rejects when it cannot be read. */
export function loadAchievementData({ rootUrl = ACHIEVEMENTS_ROOT_URL, fresh = false } = {}) {
  if (job && !fresh) return job;
  const run = fetch(new URL(ACHIEVEMENTS_DATA.file, rootUrl)).then((res) => {
    if (!res.ok) throw new Error(`${ACHIEVEMENTS_DATA.file}: HTTP ${res.status}`);
    return res.json();
  });
  job = run;
  run.catch(() => { if (job === run) job = null; });
  return run;
}

/** The cleaned data (cleanAchievements); never rejects. A failed load is not kept, so the next call tries the file again. */
export function loadAchievements({ rootUrl, fresh = false } = {}) {
  if (cleanJob && !fresh) return cleanJob;
  const run = loadAchievementData({ rootUrl, fresh }).then((raw) => {
    const data = cleanAchievements(raw);
    if (data.problems.length) console.warn('[crew] achievements data:', data.problems.join('; '));
    current = data;
    return data;
  }).catch((err) => {
    console.warn('[crew] achievements not loaded', err);
    if (cleanJob === run) cleanJob = null;
    const data = emptyAchievements();
    data.problems.push(`achievements: ${err?.message ?? err}`);
    return data;
  });
  cleanJob = run;
  return run;
}

/** The cleaned data once loaded (null before / after a failed load) */
export const achievementsNow = () => current;

/** Forgets the cached data (tests) */
export function resetAchievementData() { job = null; cleanJob = null; current = null; }
