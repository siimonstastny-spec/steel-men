// Steel Men – campaign progress (DESIGN.md chap. 9). Own localStorage key (not Profile.js: its sanitize would drop unknown keys).
// Shape: { campaigns: { <cid>: { unlocked: n, done: { <missionId>: { difficulty, bonus: [ids], at } } } }, prefs: { difficulty } }
//   - missions are indexed 0-based in the order of the campaign data; a mission is OPEN when index <= unlocked
//     (unlocked = count of finished-in-order missions: winning mission i sets unlocked = max(unlocked, i + 1)).
//   - re-winning keeps the HIGHEST difficulty reached (easy < normal < hard) and the union of bonus objectives.
// Mission order comes from setOrder(cid, ids) (CampaignMenu calls it after loading the campaign data; main.js may call it too).
// Without a registered order the index is derived from the id digits ('M03' -> 2, 'V12' -> 11), else the mission is unknown
// (not open, not recorded). Everything touching localStorage is in try/catch: a blocked storage = nothing is saved, nothing throws.

export const CAMPAIGN_PROGRESS_KEY = 'steelMen.campaign.v1';
export const CAMPAIGN_DIFFICULTIES = ['easy', 'normal', 'hard']; // rank = index
export const DEFAULT_CAMPAIGN_DIFFICULTY = 'normal';

const orders = new Map(); // cid -> mission ids in order
let cache = null;         // parsed state (null = not read yet); a copy of the stored object

const emptyState = () => ({ campaigns: {}, prefs: { difficulty: DEFAULT_CAMPAIGN_DIFFICULTY } });
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const rankOf = (d) => CAMPAIGN_DIFFICULTIES.indexOf(d);

/** Validates stored data (a hand-edited or old save must never break the menu) */
function sanitize(raw) {
  const out = emptyState();
  if (!isObj(raw)) return out;
  if (isObj(raw.campaigns)) {
    for (const [cid, c] of Object.entries(raw.campaigns)) {
      if (!isObj(c)) continue;
      const done = {};
      if (isObj(c.done)) {
        for (const [mid, d] of Object.entries(c.done)) {
          if (!isObj(d) || rankOf(d.difficulty) < 0) continue;
          done[mid] = {
            difficulty: d.difficulty,
            bonus: Array.isArray(d.bonus) ? d.bonus.filter((b) => typeof b === 'string') : [],
            at: Number.isFinite(d.at) ? d.at : 0,
          };
        }
      }
      const unlocked = Number.isInteger(c.unlocked) && c.unlocked >= 0 ? c.unlocked : 0;
      out.campaigns[cid] = { unlocked, done };
    }
  }
  if (isObj(raw.prefs) && rankOf(raw.prefs.difficulty) >= 0) out.prefs.difficulty = raw.prefs.difficulty;
  return out;
}

function load() {
  if (cache) return cache;
  let raw = null;
  try { raw = JSON.parse(localStorage.getItem(CAMPAIGN_PROGRESS_KEY)); } catch { /* missing, broken or blocked storage */ }
  cache = sanitize(raw);
  return cache;
}

function save() {
  try { localStorage.setItem(CAMPAIGN_PROGRESS_KEY, JSON.stringify(cache)); return true; } catch { return false; } // quota / blocked
}

function entry(cid, create = false) {
  const st = load();
  if (!st.campaigns[cid] && create) st.campaigns[cid] = { unlocked: 0, done: {} };
  return st.campaigns[cid] ?? null;
}

/** Registers the mission ids of a campaign in order (data order of data/campaign/<cid>.json) */
export function setOrder(cid, missionIds) {
  orders.set(cid, Array.isArray(missionIds) ? [...missionIds] : []);
}

/** 0-based index of a mission in its campaign (registered order first, then the id digits); -1 = unknown */
export function missionIndex(cid, missionId) {
  const order = orders.get(cid);
  if (order?.length) return order.indexOf(missionId);
  const m = /(\d+)$/.exec(String(missionId));
  return m ? Number(m[1]) - 1 : -1;
}

/** Id of the mission after `missionId` (null: last mission or unknown) */
function nextMissionId(cid, missionId) {
  const i = missionIndex(cid, missionId);
  if (i < 0) return null;
  const order = orders.get(cid);
  if (order?.length) return order[i + 1] ?? null;
  const m = /^(.*?)(\d+)$/.exec(String(missionId));
  return m ? m[1] + String(Number(m[2]) + 1).padStart(m[2].length, '0') : null;
}

/** Is the mission open (unlocked, current or finished)? Unknown mission = false */
export function isOpen(cid, missionId) {
  const i = missionIndex(cid, missionId);
  if (i < 0) return false;
  const e = entry(cid);
  return i <= (e?.unlocked ?? 0) || Boolean(e?.done[missionId]);
}

/**
 * Records a mission result. Only victories are recorded, and only for an OPEN mission (DESIGN chap. 9).
 * @param {{outcome: string, difficulty: string, bonus?: string[]}} result
 * @returns {{recorded: boolean, unlockedNext: string|null}} unlockedNext = id of the mission this win newly opened
 */
export function record(cid, missionId, result) {
  const none = { recorded: false, unlockedNext: null };
  if (!result || result.outcome !== 'victory' || rankOf(result.difficulty) < 0) return none;
  if (!isOpen(cid, missionId)) return none;
  const i = missionIndex(cid, missionId);
  const e = entry(cid, true);
  const old = e.done[missionId];
  const best = old && rankOf(old.difficulty) >= rankOf(result.difficulty) ? old.difficulty : result.difficulty;
  const bonus = [...new Set([...(old?.bonus ?? []), ...(Array.isArray(result.bonus) ? result.bonus : [])])];
  e.done[missionId] = { difficulty: best, bonus, at: Date.now() }; // UI code, not simulation: real time is fine here
  const wasUnlocked = e.unlocked;
  e.unlocked = Math.max(e.unlocked, i + 1);
  const unlockedNext = e.unlocked > wasUnlocked ? nextMissionId(cid, missionId) : null;
  save();
  return { recorded: true, unlockedNext };
}

/** Copy of a campaign's progress: { unlocked, done: { [missionId]: { difficulty, bonus, at } } } (empty when never played) */
export function progress(cid) {
  const e = entry(cid);
  if (!e) return { unlocked: 0, done: {} };
  return { unlocked: e.unlocked, done: JSON.parse(JSON.stringify(e.done)) };
}

/** Highest difficulty finished in a mission, or null */
export function bestDifficulty(cid, missionId) {
  return entry(cid)?.done[missionId]?.difficulty ?? null;
}

/** Last difficulty chosen in the campaign menu (default 'normal') */
export function getDifficulty() { return load().prefs.difficulty; }

export function setDifficulty(difficulty) {
  if (rankOf(difficulty) < 0) return;
  load().prefs.difficulty = difficulty;
  save();
}

/** Drops the in-memory copy so the next call re-reads storage (used after the key was changed elsewhere, e.g. tests) */
export function reloadProgress() { cache = null; }
