// Pilot experience, levels and parts unlocked by level (block C15): constants of src/progression/**. Balance numbers (XP per
// source, difficulty multipliers, the level curve, levelUnlocks) are data: data/progression.json. Here are only code constants.
// Re-export from src/config.js is the coordinator's job (docs/notes/c15-xp.md); until then modules import this file directly.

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
/** XP for the round outcome (only on success): win = a won round / reached goal, firstClear = first completion of a mission */
export const XP_OUTCOME_KEYS = Object.freeze({ win: 'win', firstClear: 'firstClear' });
/** Outcome keys the difficulty multiplier does NOT scale */
export const XP_UNSCALED_KEYS = Object.freeze(['firstClear']);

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
