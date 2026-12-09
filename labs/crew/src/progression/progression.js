// STEEL MEN: Crew - pilot experience, levels and parts unlocked by level (block C15). Pure and deterministic: no I/O, no DOM,
// no storage, no random / time. data/progression.json is cleaned once (cleanProgression); every other function takes the
// cleaned data. The round statistics come from the simulation (mech.stats: partsLegs / partsArm / partsTorso / kills /
// targetsDestroyed), the pilot's XP from the profile (block C14) - both are passed in, nothing is changed here.
//
//   const { data, problems } = cleanProgression(rawJson, catalog);   // catalog optional: unknown part ids -> problems
//   const xp = computeXp(data, { stats, success, firstClear, difficulty });   // -> { total, lines: [{ key, count, xp }] }
//   levelFromXp(data, pilot.xp)               // -> { level, xpInLevel, xpForNext, maxed }
//   pointsForLevel(level)                     // skill points of a level (block C16): level - 1
//   levelGate(data, 'Armor.legs', 'Y')        // -> 3 (pilot level needed to BUY the part) | null = the tier rule
//   applyXp(data, pilot.xp, xp.total)         // -> { xp, before, after, levelsGained, pointsGained }
//   unlocksBetween(data, faction, 4, 6, catalog)   // part ids whose level gate is 5..6, for the faction
import {
  XP_STAT_SOURCES, XP_OUTCOME_KEYS, XP_UNSCALED_KEYS, PROGRESSION_LIMITS, PROGRESSION_FALLBACK,
} from '../config/progression.js';
import { availableTo } from '../loadout/catalog.js';
import { PROGRESS_LIMITS } from '../config/loadout.js';   // [C22] credits cap
import { cleanSkillData } from './skillData.js';           // [C16] skills + respecCost

/** [C22] Keys of progression.json roundCredits (outcome of a round outside a mission) */
export const ROUND_CREDIT_KEYS = Object.freeze(['win', 'loss']);

const L = PROGRESSION_LIMITS;
const isNum = (v) => Number.isFinite(v);
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
/** A count from the statistics: a non-negative integer, garbage = 0 */
const count = (v) => (isNum(v) && v > 0 ? Math.floor(v) : 0);
/** Every XP key of progression.json in summary order */
const XP_KEYS = Object.freeze([...XP_STAT_SOURCES.map((s) => s.key), XP_OUTCOME_KEYS.win, XP_OUTCOME_KEYS.firstClear]);

// ---------------------------------------------------------------------------------------------------------------- cleaning

function cleanXp(raw, problems) {
  const xp = {};
  const src = isObj(raw) ? raw : {};
  if (!isObj(raw)) problems.push('progression: xp missing');
  for (const key of XP_KEYS) {
    const v = src[key];
    if (isNum(v) && v >= 0) xp[key] = Math.min(v, L.maxXpPerSource);
    else { xp[key] = PROGRESSION_FALLBACK.xp; problems.push(`progression: xp.${key} missing or invalid`); }
  }
  for (const key of Object.keys(src)) if (!XP_KEYS.includes(key) && !key.startsWith('_')) problems.push(`progression: unknown xp.${key}`);
  return xp;
}

function cleanDifficulty(raw, defaultId, problems) {
  const difficulty = {};
  for (const [id, v] of Object.entries(isObj(raw) ? raw : {})) {
    if (id.startsWith('_')) continue;
    if (isNum(v) && v > 0) difficulty[id] = Math.min(v, L.maxDifficultyMult);
    else problems.push(`progression: difficulty.${id} invalid`);
  }
  let def = typeof defaultId === 'string' ? defaultId : null;
  if (def === null || !(def in difficulty)) {
    problems.push(`progression: defaultDifficulty "${defaultId}" is not in difficulty (multiplier ${PROGRESSION_FALLBACK.difficultyMult})`);
    def = null;
  }
  return { difficulty, defaultDifficulty: def };
}

function cleanLevels(raw, problems) {
  const F = PROGRESSION_FALLBACK.levels;
  const r = isObj(raw) ? raw : {};
  if (!isObj(raw)) problems.push('progression: levels missing');
  let base = r.base;
  if (!(isNum(base) && base > 0)) { problems.push('progression: levels.base invalid'); base = F.base; }
  let exponent = r.exponent;
  if (!(isNum(exponent) && exponent >= 0 && exponent <= L.maxExponent)) { problems.push('progression: levels.exponent invalid'); exponent = F.exponent; }
  let maxLevel = r.maxLevel;
  if (!(Number.isInteger(maxLevel) && maxLevel >= 1)) { problems.push('progression: levels.maxLevel invalid'); maxLevel = F.maxLevel; }
  if (maxLevel > L.maxLevelCap) { problems.push(`progression: levels.maxLevel over ${L.maxLevelCap}`); maxLevel = L.maxLevelCap; }
  // thresholds[n] = total XP to reach level n (thresholds[1] = 0; index 0 unused); every step at least 1 XP
  const thresholds = [0, 0];
  for (let lv = 1; lv < maxLevel; lv++) thresholds.push(thresholds[lv] + Math.max(1, Math.round(base * lv ** exponent)));
  return { base, exponent, maxLevel, thresholds };
}

/** A level gate value: integer 1..maxLevel (rounded / clamped with a problem), anything else = null */
function gateValue(v, where, maxLevel, problems) {
  if (!isNum(v)) { problems.push(`progression: levelUnlocks ${where} is not a number`); return null; }
  const lv = clamp(Math.round(v), 1, maxLevel);
  if (lv !== v) problems.push(`progression: levelUnlocks ${where} ${v} -> ${lv}`);
  return lv;
}

function cleanUnlocks(raw, maxLevel, catalog, problems) {
  const unlocks = {};
  for (const [id, v] of Object.entries(isObj(raw) ? raw : {})) {
    if (id.startsWith('_')) continue;
    if (catalog && !catalog.parts?.[id]) { problems.push(`progression: levelUnlocks "${id}" is not a part of the catalog`); continue; }
    if (isObj(v)) {
      const map = {};
      for (const [faction, fv] of Object.entries(v)) {
        if (catalog?.factions && !catalog.factions[faction]) { problems.push(`progression: levelUnlocks ${id}: unknown faction "${faction}"`); continue; }
        const lv = gateValue(fv, `${id}.${faction}`, maxLevel, problems);
        if (lv !== null) map[faction] = lv;
      }
      if (Object.keys(map).length > 0) unlocks[id] = Object.freeze(map);
      else problems.push(`progression: levelUnlocks ${id}: empty map (tier rule)`);
      continue;
    }
    const lv = gateValue(v, id, maxLevel, problems);
    if (lv !== null) unlocks[id] = lv;
  }
  return unlocks;
}

/** [C22] Credits of a round outside a mission: { win, loss } whole credits 0..maxCredits; broken = 0 (no credits) + a problem */
function cleanRoundCredits(raw, problems) {
  const r = isObj(raw) ? raw : {};
  if (!isObj(raw)) problems.push('progression: roundCredits missing (no credits for rounds outside missions)');
  const out = {};
  for (const key of ROUND_CREDIT_KEYS) {
    const v = r[key];
    if (isNum(v) && v >= 0) out[key] = Math.min(Math.round(v), PROGRESS_LIMITS.maxCredits);
    else {
      out[key] = 0;
      if (isObj(raw)) problems.push(`progression: roundCredits.${key} missing or invalid (0)`);
    }
  }
  return out;
}

/**
 * data/progression.json normalised: broken values get a neutral fallback (PROGRESSION_FALLBACK) and a message in `problems`,
 * unknown part ids / factions in levelUnlocks are dropped (with a catalog; without one only the values are checked).
 * Never throws (no data at all = a playable neutral curve, no XP).
 * @returns {{ data: { xp, difficulty, defaultDifficulty, freeTargetsXp, roundCredits: { win, loss },
 *                     levels: { base, exponent, maxLevel, thresholds }, levelUnlocks,
 *                     skills: [{ id, branch, maxRank, requires, effect: { mod, perRank } }], respecCost },   ([C16] skillData.js)
 *             problems: string[] }}
 */
export function cleanProgression(raw, catalog = null) {
  const problems = [];
  const r = isObj(raw) ? raw : {};
  if (!isObj(raw)) problems.push('progression: no data');
  const xp = cleanXp(r.xp, problems);
  const { difficulty, defaultDifficulty } = cleanDifficulty(r.difficulty, r.defaultDifficulty, problems);
  const levels = cleanLevels(r.levels, problems);
  const levelUnlocks = cleanUnlocks(r.levelUnlocks, levels.maxLevel, catalog, problems);
  // free targets play (training) gives XP only when the data says so explicitly (missing / broken = false: no farming)
  if (typeof r.freeTargetsXp !== 'boolean') problems.push('progression: freeTargetsXp missing or not true / false (false)');
  const freeTargetsXp = r.freeTargetsXp === true;
  const roundCredits = cleanRoundCredits(r.roundCredits, problems);   // [C22]
  const { skills, respecCost } = cleanSkillData(r.skills, r.respecCost, problems);   // [C16] skillData.js
  return { data: { xp, difficulty, defaultDifficulty, freeTargetsXp, roundCredits, levels, levelUnlocks, skills, respecCost }, problems };
}

// ---------------------------------------------------------------------------------------------------------------- XP

/** XP multiplier of a difficulty id (unknown / none = defaultDifficulty's; network games pass null) */
export function difficultyMultiplier(data, difficulty) {
  const d = data.difficulty;
  if (typeof difficulty === 'string' && isNum(d[difficulty])) return d[difficulty];
  return data.defaultDifficulty !== null ? d[data.defaultDifficulty] : PROGRESSION_FALLBACK.difficultyMult;
}

/**
 * XP of one finished round (changes nothing). stats = the player's round statistics (garbage = 0); success = the round was
 * won / the mission goal reached; firstClear = the mission was completed for the first time (counts only with success);
 * difficulty = balance.ai.difficulty id (null = defaultDifficulty, e.g. network games). XP is never negative: a lost round
 * keeps its part / kill / target XP. Each line is rounded on its own; total = the sum of the lines.
 * @returns {{ total: number, multiplier: number, lines: Array<{ key: string, count: number, xp: number }> }}  only lines with XP
 */
export function computeXp(data, { stats = null, success = false, firstClear = false, difficulty = null } = {}) {
  const s = isObj(stats) ? stats : {};
  const mult = difficultyMultiplier(data, difficulty);
  const lines = [];
  let total = 0;
  const add = (key, n) => {
    if (n <= 0) return;
    const per = data.xp[key] ?? 0;
    const xp = Math.round(n * per * (XP_UNSCALED_KEYS.includes(key) ? 1 : mult));
    if (xp <= 0) return;
    lines.push({ key, count: n, xp });
    total += xp;
  };
  for (const src of XP_STAT_SOURCES) add(src.key, count(s[src.stat]));
  if (success === true) {
    add(XP_OUTCOME_KEYS.win, 1);
    if (firstClear === true) add(XP_OUTCOME_KEYS.firstClear, 1);
  }
  return { total, multiplier: mult, lines };
}

// ---------------------------------------------------------------------------------------------------------------- levels

/** Saved XP made safe: a non-negative integer up to PROGRESSION_LIMITS.maxXp */
export const cleanXpValue = (xp) => Math.min(count(xp), L.maxXp);

/**
 * Level of a total XP. xpInLevel = XP gathered towards the next level, xpForNext = XP that level step needs (0 at the cap).
 * @returns {{ level: number, xpInLevel: number, xpForNext: number, maxed: boolean }}
 */
export function levelFromXp(data, xp) {
  const t = data.levels.thresholds;
  const max = data.levels.maxLevel;
  const v = cleanXpValue(xp);
  let level = 1;
  while (level < max && v >= t[level + 1]) level++;
  const maxed = level >= max;
  return { level, xpInLevel: v - t[level], xpForNext: maxed ? 0 : t[level + 1] - t[level], maxed };
}

/** Total XP needed to reach a level (1 = 0; past the cap = the cap's) */
export function xpForLevel(data, level) {
  const t = data.levels.thresholds;
  const lv = clamp(Number.isInteger(level) ? level : 1, 1, data.levels.maxLevel);
  return t[lv];
}

/** Skill points a level gives in total (block C16): 1 point per level above 1 */
export const pointsForLevel = (level) => (Number.isInteger(level) && level > 1 ? level - 1 : 0);

/**
 * Adds XP to a pilot's total (changes nothing - the caller saves `xp`).
 * @returns {{ xp: number, gained: number, before: object, after: object, levelsGained: number, pointsGained: number }}
 *   before / after = levelFromXp results
 */
export function applyXp(data, oldXp, gained) {
  const from = cleanXpValue(oldXp);
  const xp = Math.min(from + count(gained), L.maxXp);
  const before = levelFromXp(data, from);
  const after = levelFromXp(data, xp);
  return {
    xp, gained: xp - from, before, after,
    levelsGained: after.level - before.level,
    pointsGained: pointsForLevel(after.level) - pointsForLevel(before.level),
  };
}

// ---------------------------------------------------------------------------------------------------------------- unlocks

/**
 * Pilot level needed to BUY a part (block C15), or null = the part is not in levelUnlocks (the tier rule applies).
 * A map without the faction: its highest value (like catalog tierFor).
 */
export function levelGate(data, partId, faction) {
  const v = typeof partId === 'string' ? data.levelUnlocks[partId] : undefined;
  if (v === undefined) return null;
  if (typeof v === 'number') return v;
  if (isNum(v[faction])) return v[faction];
  return Math.max(...Object.values(v));
}

/** Is the part's level gate (if any) met by a pilot level? Parts without a gate: true (the tier decides) */
export const levelGateMet = (data, partId, faction, level) => {
  const gate = levelGate(data, partId, faction);
  return gate === null || (Number.isInteger(level) && level >= gate);
};

/**
 * Part ids whose level gate lies in (fromLevel, toLevel] for a faction, sorted (level, id) - "unlocked by the new level".
 * With a catalog only parts the faction can mount (shared + its exclusive ones); without one a per-faction map that does
 * not name the faction is skipped.
 * @returns {Array<{ id: string, level: number }>}
 */
export function unlocksBetween(data, faction, fromLevel, toLevel, catalog = null) {
  const out = [];
  for (const [id, v] of Object.entries(data.levelUnlocks)) {
    if (catalog) {
      const part = catalog.parts?.[id];
      if (!part || !availableTo(part, faction)) continue;
    } else if (typeof v !== 'number' && !isNum(v[faction])) continue;
    const level = levelGate(data, id, faction);
    if (level > fromLevel && level <= toLevel) out.push({ id, level });
  }
  out.sort((a, b) => a.level - b.level || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return out;
}
