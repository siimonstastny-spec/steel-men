// STEEL MEN: Crew - achievements (block C33). Pure and deterministic: no DOM, no storage, no clock (the unlock time comes in as
// ctx.now). The data (data/achievements.json) names kinds of conditions only; this module never knows single achievements.
//
//   const data = cleanAchievements(raw)                         // -> { version, groups, counters, achievements, index, problems }
//   applyRound(state, data, result, { now? })                   // -> { state, unlocked: [id] }   after an arena visit
//   syncFromProfile(state, data, profile, { now? })             // -> { state, unlocked: [id] }   kind 'state' (retroactive)
//   roundFacts(result)                                          // -> the facts conditions read (see ACHIEVEMENT_FACTS)
//   profileValues(profile)                                      // -> { partsOwned, bestWave, campaignChapter: Set ([C91]), campaignAllHard ([C96]) }
// [C90] The old missions are gone: no scope 'mission', no fact `mission`, no state values missionsDone / missionDone.
//   progressOf(entry, state, values)                            // -> { unlocked, at, current, target } (Achievements screen)
//   achievementSummary(state, data)                             // -> { unlocked, total }
//
// state = profile.achievements { unlocked: { id: isoTime }, counters: { name: n } } (src/achievements/state.js). The input state is
// never changed: a new state comes back. Unlocked achievements never lock again (nothing here removes an id; [C90] only the ids
// removed from the game for good, ACHIEVEMENT_REMOVED_IDS, are dropped by state.js cleanAchievementsState).
// A round result = Arena.js roundResult (+ result.earlierRounds: the games of the same arena visit before a restart - each counts).
import {
  ACHIEVEMENTS_DATA, ACHIEVEMENT_FACTS, ACHIEVEMENT_KINDS, ACHIEVEMENT_LIMITS as L, ACHIEVEMENT_OUTCOMES, ACHIEVEMENT_SCOPES,
  ACHIEVEMENT_STATE_ARG_VALUES, ACHIEVEMENT_STATE_VALUES,
} from '../config/achievements.js';
import { RESULT } from '../sim/match.js';
import { cleanAchievementsState, validUnlockTime } from './state.js';

// [C91] campaignChapter <chapter id> = 1 when that chapter is done (profile.campaign.chapters; retroactive like the others)
// [C96] campaignAllHard = 1 when every campaign mission was done on hard (profile.campaign.allHard; retroactive)
const STATE_VALUES = ACHIEVEMENT_STATE_VALUES;
const STATE_ARG_VALUES = ACHIEVEMENT_STATE_ARG_VALUES;

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const finite = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const positiveInt = (v, max) => Number.isInteger(v) && v > 0 && v <= max;

// ------------------------------------------------------------------------------------------------ data

/** A fact name of a condition -> its keys (['seconds'] / ['stats', 'mechKills']), or null when the data may not name it */
function factKeys(path) {
  if (typeof path !== 'string' || !L.factPattern.test(path)) return null;
  const keys = path.split('.');
  if (keys.length === 1) return ACHIEVEMENT_FACTS.plain.includes(keys[0]) ? keys : null;
  return ACHIEVEMENT_FACTS.sections.includes(keys[0]) ? keys : null;
}

const scalar = (v) => typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v));

/** One condition { fact: spec } -> { path, keys, eq? | list? | min?/max? } or null (spec: a value, a list of values, { min, max }) */
function cleanCondition(path, spec) {
  const keys = factKeys(path);
  if (!keys) return null;
  if (scalar(spec)) return { path, keys, eq: spec };
  if (Array.isArray(spec)) {
    if (spec.length === 0 || spec.length > L.maxInList || !spec.every(scalar)) return null;
    return { path, keys, list: spec.slice() };
  }
  if (!isObject(spec)) return null;
  const extra = Object.keys(spec).some((k) => k !== 'min' && k !== 'max');
  const hasMin = spec.min !== undefined, hasMax = spec.max !== undefined;
  if (extra || (!hasMin && !hasMax)) return null;
  if ((hasMin && !(typeof spec.min === 'number' && Number.isFinite(spec.min))) || (hasMax && !(typeof spec.max === 'number' && Number.isFinite(spec.max)))) return null;
  if (hasMin && hasMax && spec.min > spec.max) return null;
  const c = { path, keys };
  if (hasMin) c.min = spec.min;
  if (hasMax) c.max = spec.max;
  return c;
}

/** A conditions object -> a list of conditions, or null when any of them is broken (missing = no condition) */
function cleanConditions(obj) {
  if (obj === undefined) return [];
  if (!isObject(obj)) return null;
  const entries = Object.entries(obj);
  if (entries.length > L.maxConditions) return null;
  const out = [];
  for (const [path, spec] of entries) {
    const c = cleanCondition(path, spec);
    if (!c) return null;
    out.push(c);
  }
  return out;
}

function cleanPlatform(p) {
  const out = {};
  for (const k of L.platforms) out[k] = isObject(p) && typeof p[k] === 'string' && L.platformIdPattern.test(p[k]) ? p[k] : null;
  return out;
}

/** A counter { filter, add } -> cleaned or null; add = a number per round or a fact name */
function cleanCounter(c) {
  if (!isObject(c)) return null;
  const filter = cleanConditions(c.filter);
  if (!filter) return null;
  if (typeof c.add === 'number') return Number.isFinite(c.add) && c.add > 0 && c.add <= L.maxAdd ? { filter, add: c.add } : null;
  const keys = factKeys(c.add);
  return keys ? { filter, add: { path: c.add, keys } } : null;
}

/** One achievement -> cleaned entry or a problem text */
function cleanEntry(a, groups, counters) {
  if (!isObject(a) || typeof a.id !== 'string' || !L.idPattern.test(a.id)) return 'bad id';
  if (!groups.includes(a.group)) return `${a.id}: unknown group`;
  if (!ACHIEVEMENT_KINDS.includes(a.kind)) return `${a.id}: unknown kind`;
  const base = { id: a.id, group: a.group, kind: a.kind, platform: cleanPlatform(a.platform) };
  if (a.kind === 'state') {
    if (!STATE_VALUES.includes(a.value)) return `${a.id}: unknown state value`;
    if (!positiveInt(a.target, L.maxTarget)) return `${a.id}: bad target`;
    const needsArg = STATE_ARG_VALUES.includes(a.value);
    if (needsArg && !(typeof a.arg === 'string' && L.argPattern.test(a.arg))) return `${a.id}: bad arg`;
    return { ...base, value: a.value, arg: needsArg ? a.arg : null, target: a.target };
  }
  if (a.kind === 'count') {
    if (!Object.hasOwn(counters, a.counter)) return `${a.id}: unknown counter`;
    if (!positiveInt(a.target, L.maxTarget)) return `${a.id}: bad target`;
    return { ...base, counter: a.counter, target: a.target };
  }
  const filter = cleanConditions(a.filter);
  const need = cleanConditions(a.need);
  if (!filter || !need) return `${a.id}: bad condition`;
  if (filter.length + need.length === 0) return `${a.id}: no condition`;
  return { ...base, filter, need };
}

/** Empty data (nothing to unlock) */
export function emptyAchievements() {
  return { version: ACHIEVEMENTS_DATA.version, groups: [], counters: {}, achievements: [], index: {}, problems: [] };
}

/**
 * data/achievements.json (parsed) made valid. A broken entry is dropped (never unlocked by a condition that vanished), with a
 * line in `problems`; a broken counter drops itself and the achievements counting it.
 * @returns {{ version, groups: string[], counters: { [name]: { filter, add } }, achievements: object[], index: { [id]: n }, problems: string[] }}
 */
export function cleanAchievements(raw) {
  const out = emptyAchievements();
  if (!isObject(raw)) { out.problems.push('achievements: not an object'); return out; }
  if (Number.isInteger(raw.version)) {
    out.version = raw.version;
    if (raw.version > ACHIEVEMENTS_DATA.version) out.problems.push(`achievements: data version ${raw.version} is newer than ${ACHIEVEMENTS_DATA.version}`);
  }
  const list = Array.isArray(raw.achievements) ? raw.achievements : [];
  // groups: the data's order; without a list, in the order the achievements name them
  const named = Array.isArray(raw.groups) ? raw.groups : list.map((a) => a?.group);
  for (const g of named) {
    if (out.groups.length >= L.maxGroups) break;
    if (typeof g === 'string' && L.groupPattern.test(g) && !out.groups.includes(g)) out.groups.push(g);
  }
  if (isObject(raw.counters)) {
    for (const [name, c] of Object.entries(raw.counters)) {
      if (Object.keys(out.counters).length >= L.maxCounters) { out.problems.push('achievements: too many counters'); break; }
      const clean = L.counterPattern.test(name) ? cleanCounter(c) : null;
      if (clean) out.counters[name] = clean; else out.problems.push(`achievements: counter ${name} dropped`);
    }
  }
  for (const a of list) {
    if (out.achievements.length >= L.maxAchievements) { out.problems.push('achievements: too many'); break; }
    const e = cleanEntry(a, out.groups, out.counters);
    if (typeof e === 'string') { out.problems.push(`achievements: ${e}`); continue; }
    if (Object.hasOwn(out.index, e.id)) { out.problems.push(`achievements: ${e.id} twice`); continue; }
    out.index[e.id] = out.achievements.length;
    out.achievements.push(e);
  }
  return out;
}

// ------------------------------------------------------------------------------------------------ facts of a round

/** The own numbers of a result section (stats / defense): finite numbers only */
function numbers(section) {
  const out = {};
  if (!isObject(section)) return out;
  for (const [k, v] of Object.entries(section)) if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
  return out;
}

const text = (v) => (typeof v === 'string' ? v : null);
const count = (v, fallback) => (Number.isInteger(v) && v >= 0 ? v : fallback);

/**
 * What the conditions read about one round: scope (a Defense result = 'defense' also over the network; else net / free),
 * outcome, mode, format, difficulty, humans (people incl. the player; missing = ACHIEVEMENT_LIMITS.defaultHumans), mechCount,
 * teamSize, seconds, accuracy (hits / shots), stats.<n>, defense.<n>. [C90] the mission scope / fact is gone.
 * @param {object} result  Arena.js roundResult
 */
export function roundFacts(result) {
  const r = isObject(result) ? result : {};
  const defense = isObject(r.defense);
  const S = ACHIEVEMENT_SCOPES;
  const scope = defense ? S.defense : r.net === true ? S.net : S.free;
  const stats = numbers(r.stats);
  const shots = finite(stats.shots);
  return {
    scope,
    outcome: r.result === RESULT.WIN ? ACHIEVEMENT_OUTCOMES.win : r.result === RESULT.LOSE ? ACHIEVEMENT_OUTCOMES.lose : ACHIEVEMENT_OUTCOMES.none,
    mode: text(r.mode),
    format: text(r.format),
    difficulty: text(r.difficulty),
    humans: Math.max(1, count(r.humans, L.defaultHumans)),
    mechCount: count(r.mechCount, 0),
    teamSize: count(r.teamSize, 0),
    seconds: finite(r.seconds),
    accuracy: shots > 0 ? finite(stats.hits) / shots : 0,
    stats,
    defense: numbers(r.defense),
  };
}

const factOf = (facts, keys) => (keys.length === 1 ? facts[keys[0]] : facts[keys[0]]?.[keys[1]]);

function test(c, facts) {
  const v = factOf(facts, c.keys);
  if (c.eq !== undefined) return v === c.eq;
  if (c.list) return c.list.includes(v);
  if (typeof v !== 'number' || !Number.isFinite(v)) return false;
  return (c.min === undefined || v >= c.min) && (c.max === undefined || v <= c.max);
}

const passes = (conditions, facts) => conditions.every((c) => test(c, facts));

/** What a counter adds for a round: its number, or the fact (a whole number 0..maxAdd; anything else = 0) */
function amountOf(add, facts) {
  const v = typeof add === 'number' ? add : factOf(facts, add.keys);
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(Math.min(v, L.maxAdd)) : 0;
}

/** The games of one arena visit: result.earlierRounds (restarts) then the result itself */
export function roundsOf(result) {
  if (!isObject(result)) return [];
  const earlier = Array.isArray(result.earlierRounds) ? result.earlierRounds.filter(isObject).slice(-(L.maxRounds - 1)) : [];
  return [...earlier, result];
}

// ------------------------------------------------------------------------------------------------ unlocking

const unlockTime = (now) => (typeof now === 'string' && validUnlockTime(now) ? now : '');

/** Unlocks `id` in the (new) state s unless it is already there; adds it to `got` */
function unlock(s, id, now, got) {
  if (Object.hasOwn(s.unlocked, id) || Object.keys(s.unlocked).length >= L.maxUnlocked) return;
  s.unlocked[id] = now;
  got.push(id);
}

const inDataOrder = (data, ids) => ids.sort((a, b) => data.index[a] - data.index[b]);

/**
 * Evaluates the round result of an arena visit: counters (every game that passes a counter's filter adds to it), kind 'round'
 * (one game passes filter + need) and kind 'count' (a counter reached its target). Call it only for a round that ran (not when
 * the arena failed to start).
 * @param {object} state   profile.achievements
 * @param {object} data    cleanAchievements(...)
 * @param {object} result  Arena.js roundResult
 * @param {{ now?: string }} [ctx]  now = ISO time of the unlock
 * @returns {{ state: object, unlocked: string[] }}  a new state; the ids unlocked now, in data order
 */
export function applyRound(state, data, result, ctx = {}) {
  const s = cleanAchievementsState(state);
  const got = [];
  if (!data || !isObject(result)) return { state: s, unlocked: got };
  const now = unlockTime(ctx.now);
  for (const round of roundsOf(result)) {
    const facts = roundFacts(round);
    for (const [name, c] of Object.entries(data.counters)) {
      if (!passes(c.filter, facts)) continue;
      const add = amountOf(c.add, facts);
      if (add > 0) s.counters[name] = Math.min(L.maxCount, (s.counters[name] ?? 0) + add);
    }
    for (const a of data.achievements) {
      if (a.kind === 'round' && passes(a.filter, facts) && passes(a.need, facts)) unlock(s, a.id, now, got);
    }
  }
  for (const a of data.achievements) {
    if (a.kind === 'count' && (s.counters[a.counter] ?? 0) >= a.target) unlock(s, a.id, now, got);
  }
  return { state: s, unlocked: inDataOrder(data, got) };
}

/**
 * Profile values of kind 'state', the best pilot of the device: partsOwned (parts one pilot owns), bestWave (highest Defense
 * wave of one pilot). [C90] missionsDone / missionDone are gone with the old missions.
 */
export function profileValues(profile) {
  // [C91] campaignChapter = the chapters the mercenary finished (a Set: an arg value, see stateValue)
  const chapters = Array.isArray(profile?.campaign?.chapters) ? profile.campaign.chapters.filter((c) => typeof c === 'string') : [];
  // [C96] campaignAllHard = 1 once every campaign mission was done on hard (profile.campaign.allHard, set by applyMissionResult)
  const out = { partsOwned: 0, bestWave: 0, campaignChapter: new Set(chapters), campaignAllHard: profile?.campaign?.allHard === true ? 1 : 0 };
  const slots = Array.isArray(profile?.pilots?.slots) ? profile.pilots.slots : [];
  for (const pilot of slots) {
    const p = pilot?.progress;
    if (!isObject(p)) continue;
    out.partsOwned = Math.max(out.partsOwned, Array.isArray(p.owned) ? p.owned.length : 0);
    out.bestWave = Math.max(out.bestWave, finite(p.defense?.bestWave));
  }
  return out;
}

/** The current value of a 'state' achievement (a value with an arg, ACHIEVEMENT_STATE_ARG_VALUES: values[value] is a Set of
 *  the args reached - 1 when it holds a.arg; none since C90) */
function stateValue(a, values) {
  if (a.arg !== null) return values[a.value] instanceof Set && values[a.value].has(a.arg) ? 1 : 0;
  return finite(values[a.value]);
}

/**
 * Unlocks the achievements of kind 'state' the profile already reaches (at start, after progress changes, after an import):
 * the retroactive part - parts owned and the wave record were saved before achievements existed.
 * @returns {{ state: object, unlocked: string[] }}
 */
export function syncFromProfile(state, data, profile, ctx = {}) {
  const s = cleanAchievementsState(state);
  const got = [];
  if (!data) return { state: s, unlocked: got };
  const now = unlockTime(ctx.now);
  const values = profileValues(profile);
  for (const a of data.achievements) {
    if (a.kind === 'state' && stateValue(a, values) >= a.target) unlock(s, a.id, now, got);
  }
  return { state: s, unlocked: inDataOrder(data, got) };
}

/**
 * Where an achievement stands (Achievements screen): unlocked + at (the saved time, '' = unknown, null = locked); current / target
 * for 'count' (the counter) and 'state' (the profile value, values = profileValues(profile)), null for 'round'.
 */
export function progressOf(entry, state, values = null) {
  const unlocked = isObject(state?.unlocked) && Object.hasOwn(state.unlocked, entry.id);
  const at = unlocked ? state.unlocked[entry.id] : null;
  if (entry.kind === 'round') return { unlocked, at, current: null, target: null };
  const current = entry.kind === 'count' ? finite(state?.counters?.[entry.counter]) : (values ? stateValue(entry, values) : 0);
  return { unlocked, at, current: Math.min(current, entry.target), target: entry.target };
}

/** { unlocked, total } over the achievements of the data (saved ids unknown to the data are not counted) */
export function achievementSummary(state, data) {
  const list = data?.achievements ?? [];
  const u = isObject(state?.unlocked) ? state.unlocked : {};
  return { unlocked: list.filter((a) => Object.hasOwn(u, a.id)).length, total: list.length };
}
