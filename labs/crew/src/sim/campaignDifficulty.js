// STEEL MEN: Crew - campaign difficulty (block C96, user 2026-12-12: "difficulties like the RTS"). Pure function, computed once
// when a mission's plan is made (campaignPlan.js planCampaign) -> the same numbers on every run (deterministic: no state, no
// randomness, no time, no three.js / DOM). Own Crew code modelled on the RTS (../steel-mans/src/game/scenario/Difficulty.js,
// docs/campaign/DIFFICULTY.md): the player's choice x the chapter's profile x the mission's override.
//
//   const d = computeCampaignDifficulty(rules, { choice: 'hard', chapter: 'venus', override: script.difficulty, baseAi: 'medium' });
//   // rules = balance.modes.campaign.difficultyRules
//   // -> { choice, fixed, ai: 'hard', enemyCount: 1.495, playerDamage: 1.375, bossHp: 1.4375, holdTimer: 1.2075, deadline: 0.855 }
//
//   lever = choices[choice][lever] x profiles[chapter][lever] x override[lever]          (each a factor > 0; missing = 1)
//   ai    = aiLevels[clamp(index(override.ai ?? baseAi) + choices[choice].aiShift + profile.aiShift)]   (balance.ai.difficulty id)
// A profile with `fixed: true` (the prologue: P1 on foot, P2 training) ignores the choice: the levers are profile x override,
// the AI the script's. An unknown choice = rules.default ('normal'); no rules = every lever 1, the AI the script's.
// Levers (data names them, rules.levers): enemyCount (units of the enemy groups), playerDamage (x every hit on the player),
// bossHp (a boss group's effective HP: its share of a hit / bossHp), holdTimer (survive / defend seconds), deadline (the
// mission's time limit). Bigger = harder except deadline.

/** Levers when the data has no `levers` list */
export const DEFAULT_DIFFICULTY_LEVERS = Object.freeze(['enemyCount', 'playerDamage', 'bossHp', 'holdTimer', 'deadline']);
/** The choice when the data names no default / an unknown one comes (= CAMPAIGN_DIFFICULTY.default, src/config/campaign.js) */
export const DEFAULT_DIFFICULTY_CHOICE = 'normal';
const PRECISION = 1e6;   // results rounded to 6 decimals (clean numbers in logs and tests)
const MAX_SHIFT = 4;     // |aiShift| cap

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const factor = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 1);
const shift = (v) => (Number.isInteger(v) ? Math.max(-MAX_SHIFT, Math.min(MAX_SHIFT, v)) : 0);
const round = (v) => Math.round(v * PRECISION) / PRECISION;

/** The choice ids the data knows (in data order: easiest first) */
export function difficultyChoices(rules) {
  return isObj(rules?.choices) ? Object.keys(rules.choices).filter((k) => isObj(rules.choices[k])) : [];
}

/**
 * @param {object} rules  balance.modes.campaign.difficultyRules ({ default, aiLevels, levers, choices, profiles })
 * @param {{ choice?: string, chapter?: string, override?: object|string, baseAi?: string }} args
 *   choice = the player's (easy | normal | hard), chapter = the mission's chapter id (its profile), override = the script's
 *   `difficulty` (an object of lever factors + ai?; a string = only the AI base level, the old scripts), baseAi = the AI
 *   level when the override names none (the mode's)
 * @returns {Readonly<object>} { choice, fixed, ai (balance.ai.difficulty id or null), <lever>: factor }
 */
export function computeCampaignDifficulty(rules, { choice = null, chapter = null, override = null, baseAi = null } = {}) {
  const r = isObj(rules) ? rules : {};
  const choices = isObj(r.choices) ? r.choices : {};
  const fallback = typeof r.default === 'string' && isObj(choices[r.default]) ? r.default : DEFAULT_DIFFICULTY_CHOICE;
  const picked = typeof choice === 'string' && isObj(choices[choice]) ? choice : fallback;
  const profile = typeof chapter === 'string' && isObj(r.profiles?.[chapter]) ? r.profiles[chapter] : {};
  const fixed = profile.fixed === true;
  const c = !fixed && isObj(choices[picked]) ? choices[picked] : {};
  const o = isObj(override) ? override : {};
  const levers = Array.isArray(r.levers) && r.levers.length ? r.levers.filter((k) => typeof k === 'string') : DEFAULT_DIFFICULTY_LEVERS;
  const out = { choice: picked, fixed };
  for (const lever of new Set([...DEFAULT_DIFFICULTY_LEVERS, ...levers])) out[lever] = round(factor(c[lever]) * factor(profile[lever]) * factor(o[lever]));
  // the AI level: the script's base (override.ai or the old string form) moved along aiLevels by the choice and the profile
  const base = typeof o.ai === 'string' ? o.ai : (typeof override === 'string' ? override : baseAi);
  const levels = Array.isArray(r.aiLevels) ? r.aiLevels.filter((k) => typeof k === 'string') : [];
  const at = levels.indexOf(base);
  if (at < 0) out.ai = typeof base === 'string' ? base : null;   // a level outside the list stays as it is (match.js checks it)
  else out.ai = levels[Math.max(0, Math.min(levels.length - 1, at + shift(c.aiShift) + shift(profile.aiShift)))];
  return Object.freeze(out);
}

/** Enemy units of a group after the enemyCount lever: round(n x factor), at least 1 when the script had any */
export function scaledCount(n, f) {
  if (!(n > 0)) return 0;
  return Math.max(1, Math.round(n * factor(f)));
}
