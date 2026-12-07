// STEEL MEN: Crew - XP of a finished arena round for the active pilot (block C15, phase B). Pure and deterministic: the arena
// result (Arena.js roundResult, passed to onExit) and the pilot's XP come in, the award goes out; the caller saves `award.gain.xp`
// with Profile.updatePilot and shows the summary.
//
//   const award = roundAward(progression, result, { xp: pilot.xp, faction: pilot.faction, catalog, success, firstClear });
//   if (award) updatePilot((p) => { p.xp = award.gain.xp; });
import { ROUND_RESULT } from '../config/loadout.js';
import { applyXp, computeXp, unlocksBetween } from './progression.js';
import { defenseXp, isDefenseResult } from './defense.js';   // [C26]

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
/** balance.modes id of the targets play (result.mode); outside a mission it is training (data.freeTargetsXp) */
export const TARGETS_MODE = 'targets';

/** Does a round give XP at all? Free targets play (no mission) only with data.freeTargetsXp; everything else does */
export const roundGivesXp = (data, result, mission = false) =>
  mission === true || result?.mode !== TARGETS_MODE || data?.freeTargetsXp === true;

/**
 * The XP statistics of an arena result (stats.mechKills = mechs only; an older result without it: kills).
 * Garbage stays garbage here - computeXp turns it into 0.
 */
export function roundXpStats(result) {
  const s = isObj(result?.stats) ? result.stats : {};
  return {
    partsLegs: s.partsLegs, partsArm: s.partsArm, partsTorso: s.partsTorso,
    kills: s.mechKills !== undefined ? s.mechKills : s.kills,
    targetsDestroyed: s.targetsDestroyed,
  };
}

/** Did the player win the round (free battle / network game)? */
export const roundWon = (result) => result?.result === ROUND_RESULT.WIN;

/**
 * XP award of one round, or null when the round gives none (no result object: the arena never started / gave nothing; free
 * targets play outside a mission while data.freeTargetsXp is false - roundGivesXp). mission = the round was a mission.
 * success = won / mission goal reached (default: the round was won); firstClear = first completion of a mission (only with success);
 * difficulty = result.difficulty (network game: null -> defaultDifficulty).
 * @returns {null | { xp: { total, multiplier, lines }, gain: { xp, gained, before, after, levelsGained, pointsGained },
 *                    unlocks: Array<{ id, level }> }}   unlocks = parts the new level opened for buying (faction, catalog)
 */
export function roundAward(data, result, {
  xp = 0, faction = null, catalog = null, mission = false, success = roundWon(result), firstClear = false,
} = {}) {
  if (!data || !isObj(result) || !roundGivesXp(data, result, mission)) return null;
  const difficulty = typeof result.difficulty === 'string' ? result.difficulty : null;
  // [C26] Defense: XP of the own monster kills + the wave bonus (no part / mech kill / win XP)
  const xpResult = isDefenseResult(result) ? defenseXp(data, result)
    : computeXp(data, { stats: roundXpStats(result), success: success === true, firstClear: firstClear === true, difficulty });
  const gain = applyXp(data, xp, xpResult.total);
  const unlocks = gain.levelsGained > 0 && faction ? unlocksBetween(data, faction, gain.before.level, gain.after.level, catalog) : [];
  return { xp: xpResult, gain, unlocks };
}
