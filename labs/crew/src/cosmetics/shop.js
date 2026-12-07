// STEEL MEN: Crew - cosmetics shop rules (block C18) over profile.cosmetics = { owned: [id] } (shared by the pilots of the device).
// Pure: change the state only inside Profile.updateCosmetics((draft) => acquireCosmetic(draft, cat, id)).
// A free item is "acquired" by the same path a purchase will take; a premium item (real money later, Steam / Google Play) is
// refused with code 'soon' for now.
import { COSMETIC_CURRENCY, COSMETIC_LIMITS } from '../config/cosmetics.js';
import { cosmeticFitsFaction, getCosmetic } from './catalog.js';
import { COSMETIC_ERROR } from './loadout.js';

/** Card state in the shop: owned | get (free, can be taken now) | soon (premium, not on sale yet) */
export const SHOP_STATE = Object.freeze({ OWNED: 'owned', GET: 'get', SOON: 'soon' });

/** Can the item be acquired now? { ok, code, price } */
export function canAcquire(state, cat, id) {
  const item = getCosmetic(cat, id);
  if (!item) return { ok: false, code: COSMETIC_ERROR.UNKNOWN, price: null };
  const result = (code) => ({ ok: code === null, code, price: item.price });
  if (state?.owned?.includes(id)) return result(COSMETIC_ERROR.OWNED);
  if (item.price.currency !== COSMETIC_CURRENCY.FREE) return result(COSMETIC_ERROR.SOON);
  if ((state?.owned?.length ?? 0) >= COSMETIC_LIMITS.maxOwned) return result(COSMETIC_ERROR.INVALID);
  return result(null);
}

/** Acquires an item (adds it to `owned`); the same result as canAcquire */
export function acquireCosmetic(state, cat, id) {
  const r = canAcquire(state, cat, id);
  if (r.ok) state.owned.push(id);
  return r;
}

export const shopState = (state, item) => (state?.owned?.includes(item.id) ? SHOP_STATE.OWNED
  : (item.price.currency === COSMETIC_CURRENCY.FREE ? SHOP_STATE.GET : SHOP_STATE.SOON));

/**
 * Cards of the shop: [{ item, state, fits }] in data order. slot = filter (null = all), faction = the active pilot's faction,
 * onlyFaction = hide items the faction cannot wear (fits = may the pilot's mech wear it).
 */
export function shopEntries(cat, state, { slot = null, faction = null, onlyFaction = false } = {}) {
  const out = [];
  for (const item of cat?.list ?? []) {
    if (slot && item.slot !== slot) continue;
    const fits = cosmeticFitsFaction(item, faction);
    if (onlyFaction && !fits) continue;
    out.push({ item, state: shopState(state, item), fits });
  }
  return out;
}
