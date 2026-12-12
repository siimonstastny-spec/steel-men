// STEEL MEN: Crew - the mercenary's progress through the campaign (block C91). Pure and deterministic: no DOM, no storage, no
// clock, no Math.random (the effects' strengths are rolled from save.seed with the simulation's Rng). The input save is never
// changed: a new, cleaned save comes back. Change the profile only inside Profile.updateCampaign(() => result.save).
//
//   createMercenary(save, { gender, portrait, seed }, { portraits, owned })  -> { ok, code, save }
//   setMercenaryPortrait(save, portrait, { portraits, owned })              -> { ok, code, save }
//   missionStates(save, data)        -> [{ mission, state: locked | open | done }]   (data order)
//   missionState(save, data, id)     -> 'locked' | 'open' | 'done' | null (unknown id)
//   knownToPlayer(save, data)        -> { missions, clients, chapters } (Sets): what the screens may show (no spoilers)
//   nextMission(save, data)          -> the first mission not done (null = all done)
//   effectsFor(save, missionId, data?) -> the active effects that apply to the mission: [{ choice, option, key, value, left }]
//                                       [C99] with data, a done mission (replay) gets the effects of its first play again
//   effectTotals(effects)            -> { key: summed value }
//   applyMissionResult(save, missionId, { success, choice?, ending? }, data)
//       -> { ok, code, save, events: { first, chapters: [id], rewards: [portraitId], effects: [effect], finished } }
//   setCampaignEnding(save, data, endingId) -> { ok, code, save }
//   resetCampaign(save)              -> a save without a mercenary that keeps the earned portraits (save.rewards)
//   campaignSummary(save, data)      -> { started, done, total, chapters, finished }
//   chapterDone(save, data, id)      -> boolean
//   [C96] difficulty (src/sim/campaignDifficulty.js computes the levers; here only the choice and the record):
//   setCampaignDifficulty(save, id)  -> { ok, code, save }   (any time before a mission: map / briefing)
//   bestDifficulty(save, missionId)  -> the hardest difficulty the mission was done on | null (not done; done before C96 = normal)
//   allMissionsHard(save, data)      -> every mission of the data done on the hardest difficulty
//   applyMissionResult(..., { difficulty? }) records best = the harder of best and result.difficulty ?? save.difficulty
//   (replays too: a done mission played again on a harder difficulty raises it, an easier one never lowers it)
//   [C98 parley] applyMissionResult(..., { flags? }) on success lays result.flags ({ id: value }) over save.flags (replays too)
// Rules (docs/campaign/NEXT.md, OUTLINE.md): missions unlock in data order; a choice's effects last at most 3 missions ahead
// (delay + missions, checked by cleanCampaign) and their strength is rolled once from the range when the choice is made; a
// finished chapter gives its client's portrait (data chapters[].reward), the last mission the finale's (data finale.reward).
import { CAMPAIGN_DIFFICULTY as D, CAMPAIGN_ERROR as E, CAMPAIGN_LIMITS as L, CAMPAIGN_MISSION_STATE as S } from '../config/campaign.js';
import { PORTRAIT_GENDERS } from '../config/portraits.js';
import { getPortrait, portraitOwned } from '../portraits/catalog.js';
import { Rng, seedFrom } from '../sim/Rng.js';
import { getMission } from './campaign.js';
import { campaignStarted, cleanCampaignState, difficultyRank, emptyCampaign, validCampaignId, validDifficulty, validFlagKey } from './save.js';

const ok = (save) => ({ ok: true, code: null, save });
const refused = (code, save) => ({ ok: false, code, save });

/** May the mercenary wear the portrait? It exists, is of that gender and is a base one or owned (owned = cosmetics + rewards) */
function portraitFits(id, gender, portraits, owned) {
  const item = getPortrait(portraits, id);
  return !!item && item.gender === gender && portraitOwned(item, owned);
}

/**
 * The mercenary is created: gender first (voices), then a portrait of that gender the device may use. seed = uint32 of the
 * effects' rolls (the UI makes it once; tests pass a fixed one).
 */
export function createMercenary(save, { gender, portrait, seed = 0, difficulty = undefined } = {}, { portraits = null, owned = [] } = {}) {
  const s = cleanCampaignState(save);
  if (campaignStarted(s)) return refused(E.STARTED, s);
  if (!PORTRAIT_GENDERS.includes(gender)) return refused(E.GENDER, s);
  if (!portraitFits(portrait, gender, portraits, owned)) return refused(E.PORTRAIT, s);
  if (difficulty !== undefined && !validDifficulty(difficulty)) return refused(E.DIFFICULTY, s);   // [C96]
  const next = { ...emptyCampaign(), rewards: s.rewards, gender, portrait, difficulty: difficulty ?? s.difficulty,
    seed: Number.isInteger(seed) && seed >= 0 && seed <= L.maxSeed ? seed : seedFrom(String(seed)) };
  return ok(cleanCampaignState(next));
}

/** Another portrait for the mercenary (same gender: the voice stays) */
export function setMercenaryPortrait(save, portrait, { portraits = null, owned = [] } = {}) {
  const s = cleanCampaignState(save);
  if (!campaignStarted(s)) return refused(E.NOT_STARTED, s);
  if (!portraitFits(portrait, s.gender, portraits, owned)) return refused(E.PORTRAIT, s);
  return ok(cleanCampaignState({ ...s, portrait }));
}

/** The first mission (data order) not done yet; null = all done / no data */
export function nextMission(save, data) {
  const done = new Set(save?.done ?? []);
  return data?.missions.find((m) => !done.has(m.id)) ?? null;
}

/** State of every mission in data order: done, open (the next one) or locked */
export function missionStates(save, data) {
  const done = new Set(save?.done ?? []);
  const started = campaignStarted(save);
  const next = started ? nextMission(save, data) : null;
  return (data?.missions ?? []).map((mission) => ({
    mission,
    state: done.has(mission.id) ? S.DONE : (mission === next ? S.OPEN : S.LOCKED),
  }));
}

/**
 * [C91] No spoilers (user 2026-12-12): what the player already knows = the missions done or open (a locked one is not shown at
 * all) and the clients of those missions (a client of a later chapter never appears). -> { missions: Set<id>, clients: Set<id>,
 * chapters: Set<id> } (chapters = those with a known mission).
 */
export function knownToPlayer(save, data) {
  const out = { missions: new Set(), clients: new Set(), chapters: new Set() };
  for (const { mission, state } of missionStates(save, data)) {
    if (state === S.LOCKED) continue;
    out.missions.add(mission.id);
    out.chapters.add(mission.chapter);
    if (mission.client) out.clients.add(mission.client);
  }
  return out;
}

/** State of one mission; null = unknown id */
export function missionState(save, data, id) {
  const m = getMission(data, id);
  if (!m) return null;
  return missionStates(save, data)[m.index].state;
}

/** Is every mission of the chapter done? */
export function chapterDone(save, data, id) {
  const ch = data?.chapters.find((c) => c.id === id);
  const done = new Set(save?.done ?? []);
  return !!ch && ch.missions.length > 0 && ch.missions.every((m) => done.has(m));
}

/** The active effects that apply to a mission: [{ choice, option, key, value, left }] (left = missions it still lasts) */
export function effectsFor(save, missionId, data = null) {
  // [C99] a replay (the mission is done, its effects used up) with the data: the same effects as the first time, rebuilt
  // from the saved choices (the rolls are deterministic from save.seed), so a replay plays the branch the player chose
  if (data && (save?.done ?? []).includes(missionId)) return replayEffects(save, data, missionId);
  return (save?.effects ?? []).filter((e) => e.missions.includes(missionId))
    .map((e) => ({ choice: e.choice, option: e.option, key: e.key, value: e.value, left: e.missions.length }));
}

/** [C99] The effects a done mission had on its first play: every saved choice's effects again (startEffects) */
function replayEffects(save, data, missionId) {
  const out = [];
  for (const m of data.missions) {
    const choice = m.choice ? data.choices[m.choice] : null;
    const option = choice ? choice.options.find((o) => o.id === save.choices?.[choice.id]) : null;
    if (!option) continue;
    for (const e of startEffects(save, data, m, choice, option)) {
      if (e.missions.includes(missionId)) out.push({ choice: e.choice, option: e.option, key: e.key, value: e.value, left: e.missions.length });
    }
  }
  return out;
}

/** Summed value per effect key */
export function effectTotals(effects) {
  const out = {};
  for (const e of effects ?? []) out[e.key] = (out[e.key] ?? 0) + e.value;
  return out;
}

/** A deterministic generator for one roll of a choice (seed of the campaign + what is rolled) */
const rollRng = (seed, ...parts) => new Rng(seedFrom(`${seed}|${parts.join('|')}`));

/**
 * The effects a chosen option starts after mission `mission` (data order): the variant is rolled (option.variants), every
 * effect's strength is rolled from [min, max], and it applies to the missions delay+1 .. delay+missions after this one.
 */
function startEffects(save, data, mission, choice, option) {
  let list = option.effects ?? [];
  if (option.variants) list = option.variants[rollRng(save.seed, choice.id, option.id, 'variant').int(option.variants.length)];
  const out = [];
  list.forEach((e, i) => {
    const value = e.min + rollRng(save.seed, choice.id, option.id, i).int(e.max - e.min + 1);
    const from = mission.index + 1 + e.delay;
    const missions = data.missions.slice(from, from + e.missions).map((m) => m.id);
    if (value !== 0 && missions.length > 0) out.push({ choice: choice.id, option: option.id, key: e.key, value, missions });
  });
  return out;
}

/**
 * The result of a mission (block K3 calls it when a mission ends; the debug console now). success false = nothing changes
 * (the mission stays open). A first success: the mission is done, the effects that applied to it are used up, the choice's
 * option (result.choice, required when the mission has a choice) starts its effects, a finished chapter adds its reward
 * portrait, the last mission the finale's (result.ending = the ending option, optional: setCampaignEnding later).
 * A done mission again (replay): ok, nothing changes (events.first false) except [C96] its difficulty record may rise.
 * [C96] result.difficulty = the difficulty it was played on (missing = save.difficulty: it cannot change during a mission).
 */
export function applyMissionResult(save, missionId, result = {}, data = null) {
  const s = cleanCampaignState(save);
  // [C96] difficulty = the one the mission was played on; best = the mission's record after it, allHard = became true now
  const events = { first: false, chapters: [], rewards: [], effects: [], finished: false, difficulty: null, best: null, allHard: false,
    flags: {} };   // [C98 parley] flags written now
  const out = (r) => ({ ...r, events });
  if (!campaignStarted(s)) return out(refused(E.NOT_STARTED, s));
  const mission = getMission(data, missionId);
  if (!mission) return out(refused(E.UNKNOWN, s));
  const state = missionState(s, data, missionId);
  if (state === S.LOCKED) return out(refused(E.LOCKED, s));
  const played = result?.difficulty === undefined || result?.difficulty === null ? s.difficulty : result.difficulty;
  if (!validDifficulty(played)) return out(refused(E.DIFFICULTY, s));
  if (result?.success !== true) return out(ok(s));
  events.difficulty = played;
  // [C98 parley] the flags the mission decided (result.flags, Arena missionResult): written on success, a replay overwrites
  const flags = mergeFlags(s.flags, result?.flags);
  events.flags = flags === s.flags ? {} : { ...result.flags };
  if (state === S.DONE) {   // a replay: only the difficulty record may rise ([C98 parley] and the flags change)
    const base = flags === s.flags ? s : { ...s, flags };
    const next = recordBest(base, data, mission.id, played, bestDifficulty(s, mission.id), events);
    return out(ok(next === s ? s : cleanCampaignState(next)));
  }
  // the choice must be known before anything changes
  const choice = mission.choice ? data.choices[mission.choice] : null;
  const option = choice ? choice.options.find((o) => o.id === result.choice) : null;
  if (choice && !option) return out(refused(E.CHOICE, s));
  const last = mission.index === data.missions.length - 1;
  if (last && result.ending !== undefined && result.ending !== null && !data.ending?.options.includes(result.ending)) return out(refused(E.ENDING, s));

  const next = { ...s, done: [...s.done, mission.id], choices: { ...s.choices }, chapters: [...s.chapters], rewards: [...s.rewards],
    flags };   // [C98 parley]
  events.first = true;
  // effects: this mission is used up
  next.effects = s.effects.map((e) => ({ ...e, missions: e.missions.filter((id) => id !== mission.id) })).filter((e) => e.missions.length > 0);
  if (choice) {
    next.choices[choice.id] = option.id;
    events.effects = startEffects(next, data, mission, choice, option);
    next.effects = [...next.effects, ...events.effects].slice(-L.maxSaveEffects);
  }
  // a finished chapter: its reward portrait; the last mission: the finale's
  const reward = (id) => { if (id && !next.rewards.includes(id)) { next.rewards.push(id); events.rewards.push(id); } };
  const chapter = data.chapters.find((c) => c.id === mission.chapter);
  if (chapter && !next.chapters.includes(chapter.id) && chapterDone(next, data, chapter.id)) {
    next.chapters.push(chapter.id);
    events.chapters.push(chapter.id);
    reward(chapter.reward);
  }
  if (data.missions.every((m) => next.done.includes(m.id))) {
    events.finished = true;
    reward(data.finale.reward);
    if (last && result.ending) next.ending = result.ending;
  }
  return out(ok(cleanCampaignState(recordBest(next, data, mission.id, played, null, events))));
}

/**
 * [C98 parley] save.flags with the result's flags ({ id: value }, valid ids only) laid over; the same object when nothing
 * changes
 */
function mergeFlags(flags, incoming) {
  if (incoming === null || typeof incoming !== 'object' || Array.isArray(incoming)) return flags;
  let out = flags;
  for (const [k, v] of Object.entries(incoming)) {
    if (!validFlagKey(k) || !validCampaignId(v) || out[k] === v) continue;
    if (out === flags) out = { ...flags };
    out[k] = v;
  }
  return out;
}

/** [C96] The hardest difficulty a mission was done on: the save's record; a done mission without one = the default (done
 *  before difficulties existed); null = not done */
export function bestDifficulty(save, missionId) {
  const best = save?.best?.[missionId];
  if (validDifficulty(best)) return best;
  return (save?.done ?? []).includes(missionId) ? D.default : null;
}

/** [C96] Every mission of the data done on the hardest difficulty (achievement campaign_hard) */
export function allMissionsHard(save, data) {
  const list = data?.missions ?? [];
  return list.length > 0 && list.every((m) => bestDifficulty(save, m.id) === D.hardest);
}

/**
 * [C96] save (a fresh copy the caller may change, or the clean input) with the mission's record raised to `played` when
 * harder (never lowered) and allHard set once every mission is on the hardest; events.best / events.allHard filled. Returns
 * the same object when nothing changes.
 */
function recordBest(save, data, missionId, played, before, events) {
  const best = before !== null && difficultyRank(before) >= difficultyRank(played) ? before : played;
  events.best = best;
  if (save.best?.[missionId] === best && (save.allHard || !allMissionsHard(save, data))) return save;
  const next = { ...save, best: { ...save.best, [missionId]: best } };
  if (!save.allHard && allMissionsHard(next, data)) { next.allHard = true; events.allHard = true; }
  return next;
}

/** [C96] The difficulty for the next missions (any time: on the map, in a briefing; not during a mission) */
export function setCampaignDifficulty(save, id) {
  const s = cleanCampaignState(save);
  if (!validDifficulty(id)) return refused(E.DIFFICULTY, s);
  return ok(s.difficulty === id ? s : cleanCampaignState({ ...s, difficulty: id }));
}

/** The last choice of the campaign (outline 9a), only once every mission is done */
export function setCampaignEnding(save, data, endingId) {
  const s = cleanCampaignState(save);
  if (!campaignStarted(s)) return refused(E.NOT_STARTED, s);
  if (!data?.ending?.options.includes(endingId)) return refused(E.ENDING, s);
  if (nextMission(s, data)) return refused(E.LOCKED, s);
  return ok(cleanCampaignState({ ...s, ending: endingId }));
}

/** A new campaign: no mercenary, nothing done; the earned portraits stay (cosmetics are never taken away) */
export function resetCampaign(save) {
  const s = cleanCampaignState(save);
  // [C96] the difficulty choice stays (a preference); the records (best, allHard) go with the missions
  return cleanCampaignState({ ...emptyCampaign(), rewards: s.rewards, difficulty: s.difficulty });
}

/** { started, done (missions of the data done), total, chapters (done), finished } */
export function campaignSummary(save, data) {
  const ids = new Set(save?.done ?? []);
  const total = data?.missions.length ?? 0;
  const done = (data?.missions ?? []).filter((m) => ids.has(m.id)).length;
  return { started: campaignStarted(save), done, total, chapters: (save?.chapters ?? []).length, finished: total > 0 && done === total };
}
