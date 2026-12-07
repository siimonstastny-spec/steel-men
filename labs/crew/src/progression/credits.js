// STEEL MEN: Crew - credits of a finished round outside a mission (block C22): free battle against bots and network games
// (FFA and teams, host and client). Pure and deterministic: the arena result (Arena.js roundResult) and the cleaned
// data/progression.json come in, the credits go out; the caller adds `net` to the active pilot's progress
// (progress.js addRoundCredits inside Profile.updateProgress) and shows them next to the XP.
//
//   const credits = roundCredits(progression, result);        // null = nothing (mission, undecided / left, free targets)
//   [C26] a Defense result (result.defense) -> defense.js defenseCredits (outcome 'defense', also when left; no win / loss)
//   if (credits?.net > 0) updateProgress((p) => addRoundCredits(p, credits.net));
//
// Repairs (later): net = max(0, gross - repair). repairCost() is the one place to fill in - it returns 0 now.
import { ROUND_RESULT } from '../config/loadout.js';
import { roundGivesXp } from './award.js';
import { defenseCredits, isDefenseResult } from './defense.js';   // [C26] Defense: own rewards instead of win / loss

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Outcome of a round for the credits: 'win' | 'loss' | null (not decided: left before the end / no winner reported) */
export function creditOutcome(result) {
  if (!isObj(result)) return null;
  if (result.result === ROUND_RESULT.WIN) return 'win';
  if (result.result === ROUND_RESULT.LOSE || result.draw === true) return 'loss';   // a draw (time limit, no winner) = a loss
  return null;
}

/**
 * Repair cost of the round (credits) - block C22 prepares it, it is 0 for now. Later from the player's mech at the end of the
 * round (see docs/notes/c22-round-credits.md: e.g. result.mech = { partsHpShare } or result.stats.damageTaken x a price).
 */
export function repairCost(data, result) {   // eslint-style note: both arguments are unused until repairs exist
  return 0;
}

/** gross - repair, never below 0 (the player never loses credits on a round) */
export function settleCredits(gross, repair) {
  const g = Number.isFinite(gross) && gross > 0 ? Math.round(gross) : 0;
  const r = Number.isFinite(repair) && repair > 0 ? Math.round(repair) : 0;
  return { gross: g, repair: r, net: Math.max(0, g - r) };
}

/**
 * Credits of a round, or null when it gives none: a mission (own rewards, missions.js), no result (the arena never started),
 * free targets play (training: roundGivesXp), a round not decided (left before the end, link lost without a result).
 * @returns {null | { outcome: 'win' | 'loss', gross: number, repair: number, net: number }}
 */
export function roundCredits(data, result, { mission = false } = {}) {
  // [C26] Defense: credits of the own kills + the wave bonus, paid also when left; never the win / loss credits
  if (mission !== true && data && isDefenseResult(result)) return defenseCredits(data, result);
  if (mission === true || !data?.roundCredits || !isObj(result) || !roundGivesXp(data, result, false)) return null;
  const outcome = creditOutcome(result);
  if (outcome === null) return null;
  return { outcome, ...settleCredits(data.roundCredits[outcome], repairCost(data, result)) };
}
