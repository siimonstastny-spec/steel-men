// STEEL MEN: Crew - shape of the mercenary's save (block C91): profile.campaign. Pure: no DOM, no storage, no clock, no random.
// Only the shape is checked here (Profile.js load / transfer use it): ids unknown to the data stay (a newer game version may
// know them), so a transfer code never loses anything; whether an id exists is checked against the data where it is used
// (src/campaign/progress.js). Cleaning a cleaned save gives the same save (the transfer compares them).
//
// profile.campaign = {
//   gender: 'm' | 'f' | null,        // chosen first (voices), null = no mercenary yet
//   portrait: id | null,             // a base / owned portrait of that gender (data/portraits.json)
//   seed: uint32,                    // rolls of the choices' effects (deterministic, made when the mercenary is created)
//   done: [missionId],               // missions finished (in the order they were finished)
//   choices: { choiceId: optionId }, // choices made
//   effects: [{ choice, option, key, value, missions: [missionId] }],   // active consequences: the missions they still apply to
//   chapters: [chapterId],           // chapters finished
//   rewards: [portraitId],           // portraits earned (kept by a campaign reset: cosmetics are never taken away)
//   ending: id | null,               // the last choice (outline 9a: stay | fly)
//   difficulty: 'easy' | 'normal' | 'hard',   // [C96] the current choice (changed when the mercenary is made / in a briefing)
//   best: { missionId: difficulty }, // [C96] the hardest difficulty each mission was done on (a done mission without an
//                                    // entry = done before C96 = normal, bestDifficulty in progress.js)
//   allHard: boolean,                // [C96] every mission of the data has best 'hard' (achievement campaign_hard; set by
//                                    // applyMissionResult, which knows the data; a campaign reset clears it)
//   flags: { flagId: value },        // [C98 parley] outcomes the missions decided (kowaczZ4: 'spared' | 'refused'); written by
//                                    // applyMissionResult (a replay overwrites), read by missions' ifFlag; a reset clears them
// }
// [C96] An old save / transfer code without difficulty / best / allHard = normal / {} / false (Profile.js aligns the missing
// keys before the transfer's "did cleaning change anything" check).
import { CAMPAIGN_DIFFICULTY as D, CAMPAIGN_LIMITS as L } from '../config/campaign.js';
import { PORTRAIT_GENDERS } from '../config/portraits.js';

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
export const validCampaignId = (v) => typeof v === 'string' && L.idPattern.test(v);
const validPortrait = (v) => typeof v === 'string' && L.portraitPattern.test(v);
/** [C98 parley] A campaign flag key (a parley choice id, camelCase like kowaczZ4: CAMPAIGN_LIMITS.keyPattern) */
export const validFlagKey = (v) => typeof v === 'string' && L.keyPattern.test(v);

/** Unique valid ids of a list, in order, at most `max` */
function idList(v, max, valid = validCampaignId) {
  if (!Array.isArray(v)) return [];
  const out = [];
  for (const id of v) {
    if (out.length >= max) break;
    if (valid(id) && !out.includes(id)) out.push(id);
  }
  return out;
}

/** One saved effect or null (a broken one is dropped) */
function cleanEffect(e) {
  if (!isObject(e) || !validCampaignId(e.choice) || !validCampaignId(e.option) || typeof e.key !== 'string' || !L.keyPattern.test(e.key)) return null;
  if (!Number.isInteger(e.value) || e.value < L.effectValue.min || e.value > L.effectValue.max) return null;
  const missions = idList(e.missions, L.maxAhead);
  if (missions.length === 0) return null;
  return { choice: e.choice, option: e.option, key: e.key, value: e.value, missions };
}

/** A save without a mercenary */
export function emptyCampaign() {
  return { gender: null, portrait: null, seed: 0, done: [], choices: {}, effects: [], chapters: [], rewards: [], ending: null,
    difficulty: D.default, best: {}, allHard: false, flags: {} };   // [C96]; [C98 parley] flags
}

/** [C96] A known difficulty id (CAMPAIGN_DIFFICULTY.ids) */
export const validDifficulty = (v) => typeof v === 'string' && D.ids.includes(v);
/** [C96] Rank of a difficulty (0 = easiest; -1 = unknown) */
export const difficultyRank = (v) => D.ids.indexOf(v);

/** profile.campaign made valid (a new object); missing / broken parts = their empty value */
export function cleanCampaignState(data) {
  const d = isObject(data) ? data : {};
  const out = emptyCampaign();
  out.gender = PORTRAIT_GENDERS.includes(d.gender) ? d.gender : null;
  out.portrait = out.gender && validPortrait(d.portrait) ? d.portrait : null;
  out.seed = Number.isInteger(d.seed) && d.seed >= 0 && d.seed <= L.maxSeed ? d.seed : 0;
  out.done = idList(d.done, L.maxMissions);
  if (isObject(d.choices)) {
    for (const [k, v] of Object.entries(d.choices)) {
      if (Object.keys(out.choices).length >= L.maxMissions) break;
      if (validCampaignId(k) && validCampaignId(v)) out.choices[k] = v;
    }
  }
  if (Array.isArray(d.effects)) {
    for (const e of d.effects) {
      if (out.effects.length >= L.maxSaveEffects) break;
      const c = cleanEffect(e);
      if (c) out.effects.push(c);
    }
  }
  out.chapters = idList(d.chapters, L.maxChapters);
  out.rewards = idList(d.rewards, L.maxRewards, validPortrait);
  out.ending = validCampaignId(d.ending) ? d.ending : null;
  // [C96] difficulty: missing / unknown = the default; best only for valid ids and difficulties (any mission id: a newer
  // data may know it, like done)
  out.difficulty = validDifficulty(d.difficulty) ? d.difficulty : D.default;
  if (isObject(d.best)) {
    for (const [k, v] of Object.entries(d.best)) {
      if (Object.keys(out.best).length >= L.maxMissions) break;
      if (validCampaignId(k) && validDifficulty(v)) out.best[k] = v;
    }
  }
  out.allHard = d.allHard === true;
  // [C98 parley] flags: key (camelCase, e.g. kowaczZ4) -> id value (any: a newer data may know it), at most maxMissions
  if (isObject(d.flags)) {
    for (const [k, v] of Object.entries(d.flags)) {
      if (Object.keys(out.flags).length >= L.maxMissions) break;
      if (validFlagKey(k) && validCampaignId(v)) out.flags[k] = v;
    }
  }
  return out;
}

/** Has the device a mercenary (gender and portrait chosen)? */
export const campaignStarted = (save) => !!save?.gender && !!save?.portrait;
