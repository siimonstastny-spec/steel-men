// [C33] Achievements: data file, shape limits, the vocabulary of conditions (what data/achievements.json may name), the toast and
// the Achievements screen. The code knows kinds of conditions only, never single achievements (those live in the data).
// Re-exported by src/config.js (until then imported directly from here).

/** Project root (the data path is resolved against it: works stand-alone and as the RTS lab labs/crew/) */
export const ACHIEVEMENTS_ROOT_URL = new URL('../../', import.meta.url).href;

/** Data file (path from the project root) */
export const ACHIEVEMENTS_DATA = Object.freeze({ file: 'data/achievements.json', version: 1 });

/** Menu screens of the achievements group (MainMenu opens / closes them with the hangar group) */
export const ACHIEVEMENT_SCREENS = Object.freeze(['achievements']);

/**
 * Kinds of achievements:
 *   state - a value of the profile (STATE_VALUES) reaches `target` (checked at start, after progress changes: retroactive)
 *   count - a counter (data `counters`) summed over rounds reaches `target`
 *   round - one round result passes `filter` and `need`
 */
export const ACHIEVEMENT_KINDS = Object.freeze(['state', 'count', 'round']);

/** Profile values a `state` achievement may name (src/achievements/achievements.js profileValues). [C90] missionsDone /
 *  missionDone are gone with the old missions. [C91] campaignChapter = the chapters of the mercenary campaign done. */
export const ACHIEVEMENT_STATE_VALUES = Object.freeze(['partsOwned', 'bestWave', 'campaignChapter', 'campaignAllHard']);   // [C96] + campaignAllHard (every campaign mission done on hard)
/** State values that need an `arg` (argPattern): [C91] campaignChapter + arg <chapter id> = 1 when that chapter is done */
export const ACHIEVEMENT_STATE_ARG_VALUES = Object.freeze(['campaignChapter']);

/**
 * [C90] Achievements removed from the data for good (the old missions): a saved unlock of these ids is dropped when the profile
 * or a transfer code is read (src/achievements/state.js cleanAchievementsState). Ids are stable: never reuse one of these.
 */
export const ACHIEVEMENT_REMOVED_IDS = Object.freeze(['campaign_first_steps', 'campaign_half', 'campaign_all', 'campaign_untouched', 'campaign_fast']);

/** Where a round was played (facts.scope): a free battle (Solo), a network match (not Defense), Defense (single / network).
 *  [C90] 'mission' is gone with the old missions (the campaign adds its own scope in C91). */
export const ACHIEVEMENT_SCOPES = Object.freeze({ free: 'free', net: 'net', defense: 'defense' });

/** facts.outcome of a round from the own side ('none' = left / not decided) */
export const ACHIEVEMENT_OUTCOMES = Object.freeze({ win: 'win', lose: 'lose', none: 'none' });

/**
 * Facts of a round a condition (filter / need / counter add) may read: plain names, or `stats.<name>` / `defense.<name>` (any
 * number of the round result's stats / defense sections). See roundFacts in src/achievements/achievements.js.
 */
export const ACHIEVEMENT_FACTS = Object.freeze({
  plain: Object.freeze(['scope', 'outcome', 'mode', 'format', 'difficulty', 'humans', 'mechCount', 'teamSize', 'seconds', 'accuracy']),
  sections: Object.freeze(['stats', 'defense']),
});

/** Shape limits of the data and of the saved state (profile.achievements) */
export const ACHIEVEMENT_LIMITS = Object.freeze({
  idPattern: /^[a-z][a-z0-9_]{0,47}$/,          // achievement id (stable: Steam / Google Play map to it)
  counterPattern: /^[a-zA-Z][a-zA-Z0-9_]{0,31}$/,
  groupPattern: /^[a-z][a-z0-9_]{0,23}$/,
  factPattern: /^[a-zA-Z]{1,32}(\.[a-zA-Z]{1,32})?$/,
  argPattern: /^[a-z0-9_-]{1,40}$/i,             // state arg (ACHIEVEMENT_STATE_ARG_VALUES)
  platformIdPattern: /^[A-Za-z0-9_.:-]{1,64}$/,  // future Steam / Google Play achievement ids
  platforms: Object.freeze(['steam', 'play']),
  maxAchievements: 200,
  maxCounters: 64,
  maxGroups: 16,
  maxConditions: 16,
  maxInList: 16,                                 // values of one `in` condition
  maxTarget: 1_000_000,
  maxCount: 1_000_000_000,                       // a saved counter
  maxAdd: 100_000,                               // most one round may add to a counter
  maxUnlocked: 500,                              // saved unlocked ids (also unknown ones of a newer game version)
  maxTimeLength: 40,                             // ISO time of an unlock ('' = unknown)
  maxRounds: 64,                                 // games of one arena visit (result.earlierRounds + the last one)
  defaultHumans: 1,                              // a round result without `humans`: only the own pilot (never counts as network play)
});

/** "Achievement unlocked" toast over the menu (src/ui/AchievementToast.js) */
export const ACHIEVEMENT_TOAST = Object.freeze({
  showSeconds: 4,      // how long one toast stays
  gapSeconds: 0.35,    // between two toasts appearing (several unlocked at once)
  maxVisible: 3,       // stacked at the same time, the rest wait
  fadeSeconds: 0.3,    // CSS fade in / out (menu.css .ach-toast)
});

/** Achievements screen (src/ui/AchievementsScreen.js) */
export const ACHIEVEMENTS_SCREEN = Object.freeze({
  dateFormat: Object.freeze({ dateStyle: 'medium' }),   // unlock date (toLocaleDateString of the UI language)
});
