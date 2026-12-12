// Pilot experience, levels and parts unlocked by level (block C15): constants of src/progression/**. Balance numbers (XP per
// source, difficulty multipliers, the level curve, levelUnlocks) are data: data/progression.json. Here are only code constants.
// Re-export from src/config.js is the coordinator's job (docs/notes/c15-xp.md); until then modules import this file directly.
// [C16] pilot skills: SKILL_* below (the skills themselves are data: progression.json skills[], respecCost).
import { PILOT_LIMITS } from './pilots.js';

/** Project root as a URL (this file sits in src/config/): data paths are relative to it, so the lab works too */
export const PROGRESSION_ROOT_URL = new URL('../../', import.meta.url).href;

/** Data file (path from the project root) */
export const PROGRESSION_DATA = Object.freeze({ file: 'data/progression.json' });

/**
 * XP sources counted from the round statistics (simulation mech.stats, block C15), in summary order:
 * key = progression.json xp.<key> and the summary line key, stat = the stats field it counts
 */
export const XP_STAT_SOURCES = Object.freeze([
  Object.freeze({ key: 'partLegs', stat: 'partsLegs' }),
  Object.freeze({ key: 'partArm', stat: 'partsArm' }),
  Object.freeze({ key: 'partTorso', stat: 'partsTorso' }),
  Object.freeze({ key: 'mechKill', stat: 'kills' }),
  Object.freeze({ key: 'target', stat: 'targetsDestroyed' }),
]);
/** XP for the round outcome (only on success): win = a won round. [C90] firstClear (first completion of a mission) is gone */
export const XP_OUTCOME_KEYS = Object.freeze({ win: 'win' });
/** Outcome keys the difficulty multiplier does NOT scale (none since C90) */
export const XP_UNSCALED_KEYS = Object.freeze([]);

/** [C90] Pilot level of a part that data/progression.json levelUnlocks does not list (buyRequirement of src/loadout/progress.js).
 *  Every part outside the start kit should be listed (dev/progression-test.html checks the coverage). */
export const NO_GATE_LEVEL = 1;

/** Sanity limits of the cleaned data and of saved XP (the data may be edited by hand, XP comes from a profile) */
export const PROGRESSION_LIMITS = Object.freeze({
  maxLevelCap: 100,        // levels.maxLevel above this is clamped
  maxXp: 1e9,              // XP above this is clamped (garbage in a profile)
  maxXpPerSource: 10000,   // xp.<key> above this is clamped
  maxDifficultyMult: 10,
  maxExponent: 4,
});

/**
 * Used only when data/progression.json is missing a value or has a broken one (each such case is reported in `problems`).
 * Neutral on purpose: no XP from a broken source, multiplier 1, a playable curve.
 */
export const PROGRESSION_FALLBACK = Object.freeze({
  xp: 0,
  difficultyMult: 1,
  levels: Object.freeze({ base: 100, exponent: 1, maxLevel: 30 }),
});

// ---------------------------------------------------------------------------------------------------------- [C16] skills

/** Skill branches in UI column order (i18n: skill.branch.<id>) */
export const SKILL_BRANCHES = Object.freeze(['power', 'defense', 'speed']);

/** Sanity limits of the cleaned skill data (the file may be edited by hand) */
export const SKILL_LIMITS = Object.freeze({
  maxSkills: PILOT_LIMITS.maxSkills,          // entries of skills[] (= what a profile can store, src/core/Profile.js)
  maxRank: PILOT_LIMITS.maxSkillLevel,        // maxRank above this is clamped (= the profile's limit of one skill)
  maxPerRank: 0.05,                           // effect.perRank above this is clamped (5 % per point)
  maxRequires: 8,                             // requires[] entries
  idPattern: PILOT_LIMITS.skillIdPattern,     // skill id (= the key the profile stores)
});

/** Used only when progression.json has no / a broken respecCost (reported in `problems`) */
export const SKILL_FALLBACK = Object.freeze({ respecCost: 1000 });

/** Codes of a refused addPoint / respec (i18n: skill.error.<code>) */
export const SKILL_ERROR = Object.freeze({
  UNKNOWN: 'unknown',      // no such skill
  MAX_RANK: 'maxRank',     // the skill is full
  POINTS: 'points',        // no free point
  REQUIRES: 'requires',    // a required skill has no point yet
  EMPTY: 'empty',          // respec: nothing to reset
  CREDITS: 'credits',      // respec: not enough credits
});

/** Rounding of skill multipliers and of the bonus shown in the UI (skills.js pilotMods / skillPercent, PilotFormat.js) */
export const SKILL_FORMAT = Object.freeze({
  modScale: 1e6,           // multipliers rounded to 6 decimals (1.025, not 1.0250000000000001): the same JSON on every peer
  percent: 100,            // a share shown as percent
  percentDecimals: 1,      // "+2,5 %": skillPercent rounds to this and the UI formats with at most this many decimals
});
