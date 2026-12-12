// STEEL MEN: Crew - cosmetics (block C18): shape checks of cosmetic data that is stored or arrives from outside (profile, network;
// data/missions.json until C90). Only the form is checked here (ids, at most one item per slot); whether an item exists, fits the slot and
// the faction is checked against the catalog (catalog.js / loadout.js). Pure, no catalog needed (Profile.js and net use it).
import { COSMETIC_LIMITS } from '../config/cosmetics.js';

const L = COSMETIC_LIMITS;
const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

export const validCosmeticId = (v) => typeof v === 'string' && L.idPattern.test(v);
export const validCosmeticSlot = (v) => typeof v === 'string' && L.slotPattern.test(v);

/**
 * Loadout cosmetics { slot: id | null } made valid in form: own keys only, valid slot names, valid ids, at most
 * COSMETIC_LIMITS.maxSlots slots; empty slots (null) are left out. Returns a fresh object or null when nothing is worn.
 */
export function cleanCosmeticsShape(v) {
  if (!isObject(v)) return null;
  const out = {};
  let n = 0;
  for (const slot of Object.keys(v)) {
    if (n >= L.maxSlots) break;
    const id = v[slot];
    if (!validCosmeticSlot(slot) || !validCosmeticId(id)) continue;
    out[slot] = id;
    n++;
  }
  return n > 0 ? out : null;
}

/** profile.cosmetics made valid: { owned: unique valid ids, at most maxOwned } */
export function cleanCosmeticsState(v) {
  const owned = Array.isArray(v?.owned) ? [...new Set(v.owned.filter(validCosmeticId))].slice(0, L.maxOwned) : [];
  return { owned };
}

/** Same worn items (null / {} = nothing) */
export function sameCosmetics(a, b) {
  const x = cleanCosmeticsShape(a) ?? {};
  const y = cleanCosmeticsShape(b) ?? {};
  const kx = Object.keys(x);
  return kx.length === Object.keys(y).length && kx.every((k) => x[k] === y[k]);
}
