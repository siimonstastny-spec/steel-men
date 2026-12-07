// STEEL MEN: Crew - player progress operations (block C6): the pure rules that change the `progress` section of the profile
// (core/Profile.js stores and cleans it). Every function takes the progress object to change (a draft: use it inside
// Profile.updateProgress(draft => ...)) and returns a small result; none of them touches storage, DOM or the clock, so they run
// the same in tests and, later, on a server.
//
//   updateProgress((p) => ensureStarted(p, catalog));                      // first run: credits, owned parts, active loadout
//   updateProgress((p) => buyPart(p, catalog, 'TankCannon.arm', 'X'));     // -> { ok, code, price }
//   updateProgress((p) => mountPart(p, catalog, 'armL', 'TankCannon.arm'));
//   updateProgress((p) => beginMission(p, mission));                       // pays the entry cost
//   updateProgress((p) => applyMissionResult(p, mission, outcome));        // credits, record, tier -> the reward (computeReward)
import { LOADOUT_SLOTS, PROGRESS_LIMITS, SLOT_SECTION } from '../config/loadout.js';
import { getPart, tierFor, availableTo } from './catalog.js';
import { canMount, copyLoadout, repairLoadout, validateLoadout } from './loadout.js';
import { computeReward, normalizeOutcome } from './missions.js';

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const addCredits = (p, delta) => { p.credits = clamp(Math.round(p.credits + delta), 0, PROGRESS_LIMITS.maxCredits); };

/** Error codes of buyPart / mountPart / beginMission (i18n: workshop.error.<code>) */
export const PROGRESS_ERROR = Object.freeze({
  UNKNOWN_PART: 'unknownPart', OWNED: 'owned', NOT_OWNED: 'notOwned', TIER: 'tier', CREDITS: 'credits', FACTION: 'faction',
  LOCKED: 'locked', INVALID: 'invalid', SLOT: 'slot',
});

/**
 * First run (and repair of a damaged profile): applies data/loadout.json `start` when the progress was never initialised, then
 * makes sure the active loadout is valid (owned parts only; a broken one is repaired or replaced by the start loadout).
 * Returns true when anything changed.
 */
export function ensureStarted(progress, catalog) {
  const start = catalog.config.start;
  let changed = false;
  if (!progress.initialized) {
    progress.initialized = true;
    progress.credits = clamp(start.credits, 0, PROGRESS_LIMITS.maxCredits);
    progress.tier = clamp(start.tier, 1, PROGRESS_LIMITS.maxTier);
    progress.owned = start.owned.filter((id) => getPart(catalog, id)).slice(0, PROGRESS_LIMITS.maxOwned);
    progress.active = null;
    changed = true;
  }
  // the basic parts every faction can mount stay owned even when the saved list lost them (a loadout must always be possible)
  for (const id of start.owned) if (getPart(catalog, id) && !progress.owned.includes(id)) { progress.owned.push(id); changed = true; }
  const owned = new Set(progress.owned);
  const fixed = progress.active ? repairLoadout(catalog, progress.active, owned) : null;
  const next = fixed ?? repairLoadout(catalog, start.loadout, owned) ?? copyLoadout(start.loadout);
  if (!progress.active || LOADOUT_SLOTS.some((s) => progress.active[s] !== next[s]) || progress.active.faction !== next.faction) {
    progress.active = next;
    changed = true;
  }
  return changed;
}

/** Can the player buy the part for this faction now? { ok, code, price } (price of the part also when it is refused) */
export function canBuy(progress, catalog, id, faction) {
  const part = getPart(catalog, id);
  if (!part) return { ok: false, code: PROGRESS_ERROR.UNKNOWN_PART, price: 0 };
  const result = (code) => ({ ok: code === null, code, price: part.price });
  if (progress.owned.includes(id)) return result(PROGRESS_ERROR.OWNED);
  if (faction && !availableTo(part, faction)) return result(PROGRESS_ERROR.FACTION);
  if (tierFor(part, faction) > progress.tier) return result(PROGRESS_ERROR.TIER);
  if (progress.credits < part.price) return result(PROGRESS_ERROR.CREDITS);
  return result(null);
}

/** Buys a part: pays the price, adds it to `owned` */
export function buyPart(progress, catalog, id, faction) {
  const r = canBuy(progress, catalog, id, faction);
  if (!r.ok) return r;
  if (progress.owned.length >= PROGRESS_LIMITS.maxOwned) return { ok: false, code: PROGRESS_ERROR.INVALID, price: r.price };
  addCredits(progress, -r.price);
  progress.owned.push(id);
  return r;
}

/** Mounts an owned part into a slot of the active loadout (checked: slot, faction, torso fit) */
export function mountPart(progress, catalog, slot, id) {
  if (!LOADOUT_SLOTS.includes(slot)) return { ok: false, code: PROGRESS_ERROR.SLOT };
  const part = getPart(catalog, id);
  if (!part || part.section !== SLOT_SECTION[slot]) return { ok: false, code: PROGRESS_ERROR.UNKNOWN_PART };
  if (!progress.owned.includes(id)) return { ok: false, code: PROGRESS_ERROR.NOT_OWNED };
  const c = canMount(catalog, progress.active, slot, id, { owned: progress.owned });
  if (!c.ok) return { ok: false, code: c.code };
  progress.active = { ...copyLoadout(progress.active), [slot]: id };
  return { ok: true, code: null };
}

/**
 * Changes the faction of the active loadout: slots the new faction cannot mount are replaced by the cheapest owned part that fits.
 * { ok: false } when the faction is unknown or has no usable part.
 */
export function setFaction(progress, catalog, faction) {
  if (!catalog.factions[faction]) return { ok: false, code: PROGRESS_ERROR.FACTION };
  const fixed = repairLoadout(catalog, { ...progress.active, faction }, new Set(progress.owned), faction);
  if (!fixed) return { ok: false, code: PROGRESS_ERROR.INVALID };
  progress.active = fixed;
  return { ok: true, code: null };
}

/** Saves the active loadout into a saved slot (0 .. saveSlots-1) with an optional name */
export function saveSlot(progress, index, name = '') {
  if (!Number.isInteger(index) || index < 0 || index >= PROGRESS_LIMITS.saveSlots || !progress.active) return { ok: false, code: PROGRESS_ERROR.SLOT };
  const clean = typeof name === 'string' && PROGRESS_LIMITS.namePattern.test(name) ? name.trim() : '';
  progress.slots[index] = { ...copyLoadout(progress.active), ...(clean ? { name: clean } : {}) };
  return { ok: true, code: null };
}

/** Loads a saved slot as the active loadout (parts no longer owned / valid are repaired) */
export function loadSlot(progress, catalog, index) {
  const saved = Number.isInteger(index) ? progress.slots[index] : null;
  if (!saved) return { ok: false, code: PROGRESS_ERROR.SLOT };
  const fixed = repairLoadout(catalog, saved, new Set(progress.owned));
  if (!fixed) return { ok: false, code: PROGRESS_ERROR.INVALID };
  progress.active = fixed;
  return { ok: true, code: null, repaired: LOADOUT_SLOTS.some((s) => fixed[s] !== saved[s]) || fixed.faction !== saved.faction };
}

/** Is the active loadout usable in the arena (valid and owned)? */
export const activeUsable = (progress, catalog) => !!progress.active && validateLoadout(catalog, progress.active, { owned: progress.owned }).ok;

// ---------------------------------------------------------------------------------------------------------------- missions

/** Starts a mission: it must be open (requires completed) and affordable; pays the entry cost. { ok, code, cost } */
export function beginMission(progress, mission) {
  const cost = mission.reward.entryCost;
  const open = mission.requires === null || progress.missions[mission.requires]?.done === true;
  if (!open) return { ok: false, code: PROGRESS_ERROR.LOCKED, cost };
  if (progress.credits < cost) return { ok: false, code: PROGRESS_ERROR.CREDITS, cost };
  addCredits(progress, -cost);
  return { ok: true, code: null, cost };
}

/**
 * Applies the result of a mission round: pays the reward, updates the mission record (plays, wins, best time, done), raises the
 * tier on the first completion. Returns the reward (computeReward) plus { newTier } (the tier reached now, or null).
 * The entry cost was paid by beginMission, so only the gross reward is added here.
 */
export function applyMissionResult(progress, mission, rawOutcome) {
  const outcome = normalizeOutcome(rawOutcome);
  const record = progress.missions[mission.id] ?? { done: false, plays: 0, wins: 0, bestSeconds: 0 };
  const reward = computeReward(mission, outcome, { repeat: record.done });
  addCredits(progress, reward.gross);
  record.plays = Math.min(record.plays + 1, PROGRESS_LIMITS.maxCount);
  let newTier = null;
  if (reward.success) {
    record.wins = Math.min(record.wins + 1, PROGRESS_LIMITS.maxCount);
    if (!record.done && mission.unlockTier && mission.unlockTier > progress.tier) {
      progress.tier = clamp(mission.unlockTier, 1, PROGRESS_LIMITS.maxTier);
      newTier = progress.tier;
    }
    record.done = true;
    if (outcome.seconds > 0 && (record.bestSeconds === 0 || outcome.seconds < record.bestSeconds)) record.bestSeconds = Math.round(outcome.seconds * 10) / 10;
  }
  progress.missions[mission.id] = record;
  return { ...reward, outcome, newTier };
}
