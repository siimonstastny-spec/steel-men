/**
 * [C105] Monster Hunter progression: the pilot's own wave record (progress.hunter.bestWave), apart from the Defense record
 * (progress.defense.bestWave, src/loadout/progress.js recordDefenseWave). XP / credits of a Hunter game are the Defense
 * ones (src/progression/defense.js defenseGameAward reads result.defense.rewards = data/hunter.json rewards and the
 * monster xp / credits of data/hunter.json), so only the record lives here.
 *
 * src/core/Profile.js cleans the record on load (cleanProgress: hunter.bestWave) and lets a transfer code without it
 * import (alignHunterRecord).
 */
import { PROGRESS_LIMITS } from '../config/loadout.js';

/** True when an Arena.js round result is a Monster Hunter one (result.defense.hunter, Arena.js defenseResult) */
export function isHunterResult(result) {
  return !!result && typeof result === 'object' && !!result.defense && result.defense.hunter === true;
}

/**
 * The pilot's Monster Hunter record: keeps the highest wave reached (progress.hunter.bestWave).
 * Returns { best, previous, isRecord } (same shape as recordDefenseWave; wave 0 never is a record).
 */
export function recordHunterWave(progress, wave) {
  const old = progress.hunter?.bestWave;
  const previous = Number.isFinite(old) && old > 0 ? Math.floor(old) : 0;
  const w = Number.isFinite(wave) && wave > 0 ? Math.min(Math.floor(wave), PROGRESS_LIMITS.maxCount) : 0;
  const isRecord = w > previous;
  if (!progress.hunter || typeof progress.hunter !== 'object') progress.hunter = { bestWave: previous };
  if (isRecord) progress.hunter.bestWave = w;
  return { best: isRecord ? w : previous, previous, isRecord };
}
