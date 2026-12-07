// STEEL MEN: Crew - shape of the saved achievements (block C33): profile.achievements = { unlocked: { id: isoTime }, counters:
// { name: n } }. Owned by the device (like a Steam / Google account), resetting a pilot does not touch it. Pure: no DOM, no storage.
// Only the shape is checked here (Profile.js load / transfer use it): ids unknown to the data stay (a newer game version may know
// them), so a transfer code never loses anything. isoTime '' = unlocked at an unknown time.
import { ACHIEVEMENT_LIMITS as L } from '../config/achievements.js';

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** A saved unlock time: '' (unknown) or a parseable time string up to L.maxTimeLength characters */
export const validUnlockTime = (v) => typeof v === 'string' && v.length <= L.maxTimeLength && (v === '' || Number.isFinite(Date.parse(v)));

/** A saved counter value: a whole number 0..L.maxCount */
const validCount = (v) => Number.isInteger(v) && v >= 0 && v <= L.maxCount;

/**
 * profile.achievements made valid (a new object): unlocked = valid ids with a valid time (at most L.maxUnlocked), counters = valid
 * names with whole numbers 0..maxCount (anything else is dropped, never rounded: the transfer refuses data the cleaning changes).
 * Cleaning a cleaned state gives the same state.
 */
export function cleanAchievementsState(data) {
  const d = isObject(data) ? data : {};
  const unlocked = {};
  let n = 0;
  if (isObject(d.unlocked)) {
    for (const [id, at] of Object.entries(d.unlocked)) {
      if (n >= L.maxUnlocked) break;
      if (L.idPattern.test(id) && validUnlockTime(at)) { unlocked[id] = at; n++; }
    }
  }
  const counters = {};
  let c = 0;
  if (isObject(d.counters)) {
    for (const [name, v] of Object.entries(d.counters)) {
      if (c >= L.maxCounters) break;
      if (L.counterPattern.test(name) && validCount(v)) { counters[name] = v; c++; }
    }
  }
  return { unlocked, counters };
}

/** The earlier of two unlock times of one id; '' (unknown) gives way to a known time */
function earlierTime(a, b) {
  if (a === '') return b;
  if (b === '') return a;
  return Date.parse(b) < Date.parse(a) ? b : a;
}

/**
 * Two achievement states merged (a new, cleaned object; the inputs stay): unlocked = both sets (an id in both keeps the earlier
 * time), counters = the larger value of each. Used by the transfer code (C34 import / backup restore, Profile.js TRANSFER_MERGE):
 * an unlocked achievement never locks again, whichever device's data comes in. `current` goes first (its ids survive the
 * maxUnlocked cap).
 */
export function mergeAchievementsState(current, incoming) {
  const a = cleanAchievementsState(current);
  const b = cleanAchievementsState(incoming);
  const unlocked = { ...a.unlocked };
  for (const [id, at] of Object.entries(b.unlocked)) unlocked[id] = Object.hasOwn(unlocked, id) ? earlierTime(unlocked[id], at) : at;
  const counters = { ...a.counters };
  for (const [name, v] of Object.entries(b.counters)) counters[name] = Math.max(counters[name] ?? 0, v);
  return cleanAchievementsState({ unlocked, counters });
}
