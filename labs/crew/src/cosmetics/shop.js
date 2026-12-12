// STEEL MEN: Crew - cosmetics shop rules (block C18) over profile.cosmetics = { owned: [id] } (shared by the pilots of the device).
// Pure: change the state only inside Profile.updateCosmetics((draft) => acquireCosmetic(draft, cat, id)).
// A free item is "acquired" by the same path a purchase will take; a premium item (real money later, Steam / Google Play) is
// refused with code 'soon' for now. [C87] Cosmetic pilot portraits use the same rules and the same `owned` list (acquirePortrait).
import { COSMETIC_CURRENCY, COSMETIC_LIMITS } from '../config/cosmetics.js';
import { cosmeticFitsFaction, getCosmetic } from './catalog.js';
import { COSMETIC_ERROR } from './loadout.js';
import { PORTRAIT_SET } from '../config/portraits.js';   // [C87] portraits in the shop
import { getPortrait, isCampaignPortrait } from '../portraits/catalog.js';
import { CAMPAIGN_PORTRAIT } from '../config/campaign.js';   // [C91] portraits earned in the campaign

/** Card state in the shop: owned | get (free, can be taken now) | soon (premium, not on sale yet) | [C91] campaign (earned in the
 *  campaign only, never sold: the card names the chapter) */
export const SHOP_STATE = Object.freeze({ OWNED: 'owned', GET: 'get', SOON: 'soon', CAMPAIGN: CAMPAIGN_PORTRAIT.shopState });

/** Can the item (a mech cosmetic or [C87] a portrait: { id, price }) be acquired now? { ok, code, price }; null item = unknown */
function canAcquireItem(state, item) {
  if (!item) return { ok: false, code: COSMETIC_ERROR.UNKNOWN, price: null };
  const result = (code) => ({ ok: code === null, code, price: item.price });
  if (state?.owned?.includes(item.id) || item.set === PORTRAIT_SET.BASE) return result(COSMETIC_ERROR.OWNED);   // [C87] base = owned
  if (isCampaignPortrait(item)) return result(CAMPAIGN_PORTRAIT.errorCode);   // [C91] earned in the campaign only
  if (item.price.currency !== COSMETIC_CURRENCY.FREE) return result(COSMETIC_ERROR.SOON);
  if ((state?.owned?.length ?? 0) >= COSMETIC_LIMITS.maxOwned) return result(COSMETIC_ERROR.INVALID);
  return result(null);
}

/** Can the item be acquired now? { ok, code, price } */
export const canAcquire = (state, cat, id) => canAcquireItem(state, getCosmetic(cat, id));

/** Acquires an item (adds it to `owned`); the same result as canAcquire */
export function acquireCosmetic(state, cat, id) {
  const r = canAcquire(state, cat, id);
  if (r.ok) state.owned.push(id);
  return r;
}

export const shopState = (state, item) => (state?.owned?.includes(item.id) || item.set === PORTRAIT_SET.BASE ? SHOP_STATE.OWNED
  : isCampaignPortrait(item) ? SHOP_STATE.CAMPAIGN   // [C91] never sold (earned: portraitShopEntries with `earned`)
    : (item.price.currency === COSMETIC_CURRENCY.FREE ? SHOP_STATE.GET : SHOP_STATE.SOON));

// ---------- [C87] portraits (data/portraits.json, src/portraits/catalog.js) ----------
// A cosmetic portrait is owned in the same list (profile.cosmetics.owned; the catalog drops a portrait whose id is a mech cosmetic).
// Change the state only inside Profile.updateCosmetics((draft) => acquirePortrait(draft, portraitCat, id)).

/** Can the portrait be acquired now? { ok, code, price } (a base portrait = owned) */
export const canAcquirePortrait = (state, portraitCat, id) => canAcquireItem(state, getPortrait(portraitCat, id));

/** Acquires a cosmetic portrait (adds it to `owned`); the same result as canAcquirePortrait */
export function acquirePortrait(state, portraitCat, id) {
  const r = canAcquirePortrait(state, portraitCat, id);
  if (r.ok) state.owned.push(id);
  return r;
}

/**
 * Cards of the shop's Portraits tab: [{ item, state }] of the cosmetic portraits in data order (gender null = both).
 * [C91] + the campaign portraits once earned (`earned` = profile.campaign.rewards; state owned). One not earned yet is not listed
 * at all (no spoilers, user 2026-12-12).
 */
export function portraitShopEntries(portraitCat, state, { gender = null, earned = [] } = {}) {
  const out = [];
  for (const item of portraitCat?.list ?? []) {
    if (item.set === PORTRAIT_SET.BASE || (gender && item.gender !== gender)) continue;
    if (isCampaignPortrait(item) && !earned?.includes(item.id)) continue;
    const s = isCampaignPortrait(item) ? SHOP_STATE.OWNED : shopState(state, item);
    out.push({ item, state: s });
  }
  return out;
}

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
