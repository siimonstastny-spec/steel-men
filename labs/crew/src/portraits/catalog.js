// STEEL MEN: Crew - pilot portraits catalog (block C87): data/portraits.json cleaned into { items, list, defaults, problems }.
// Pure and deterministic (no I/O, like src/cosmetics/catalog.js): the same raw data gives the same catalog on every machine.
// The code knows no portrait id: everything comes from the data (order of items = order in the picker).
//
//   const cat = buildPortraitCatalog(raw, { reservedIds: cosmeticItemIds });
//   getPortrait(cat, 'merc_m1')                    // { id, gender, image, set, price: { currency, amount }, tags } | null
//   portraitsFor(cat, { gender: 'f', owned })      // [{ item, owned }] in data order (gender null = both)
//   portraitOwned(item, owned)                     // base = always; cosmetic = its id in profile.cosmetics.owned
//   portraitImageUrl(cat, id)                      // './data/image/portraits/merc_m1.jpg' | null (unknown id)
//   defaultPortrait(cat, slot)                     // the portrait of a pilot slot without one (data defaults[slot])
//   resolvePortrait(cat, id, { slot, owned })      // id when it exists and is owned, else defaultPortrait(cat, slot)
// [C91] Set `campaign`: a portrait earned in the mercenary campaign (item.campaign = the chapter id whose end gives it, or
// 'finale'); never bought (price free, ignored). It is owned like a cosmetic one: its id in `owned` - pass
// Profile.getOwnedPortraitIds() (cosmetics.owned + campaign.rewards). item.campaign is null for the other sets.
import { COSMETIC_CURRENCIES, COSMETIC_CURRENCY, COSMETIC_LIMITS } from '../config/cosmetics.js';
import { PORTRAIT_GENDERS, PORTRAIT_IMAGE_BASE, PORTRAIT_LIMITS, PORTRAIT_SET, PORTRAIT_SETS } from '../config/portraits.js';
import { CAMPAIGN_LIMITS, CAMPAIGN_PORTRAIT } from '../config/campaign.js';   // [C91]
import { validPortraitId } from './shape.js';

const L = PORTRAIT_LIMITS;
/** Sets a portrait may have: base / cosmetic / [C91] campaign (config/portraits.js) */
const SETS = PORTRAIT_SETS;
/** [C91] Is the item a portrait earned in the campaign? */
export const isCampaignPortrait = (item) => item?.set === CAMPAIGN_PORTRAIT.set;
const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

/** Price like data/cosmetics.json ({ currency: free | premium, amount }); null = invalid */
function cleanPrice(v) {
  const currency = COSMETIC_CURRENCIES.includes(v?.currency) ? v.currency : null;
  if (!currency) return null;
  const amount = Number.isFinite(v?.amount) ? Math.round(Math.min(Math.max(v.amount, 0), COSMETIC_LIMITS.maxAmount)) : 0;
  return { currency, amount: currency === COSMETIC_CURRENCY.FREE ? 0 : amount };
}

const FREE = Object.freeze({ currency: COSMETIC_CURRENCY.FREE, amount: 0 });

/** A catalog without any portrait (the data could not be loaded: every face is the silhouette) */
export const emptyPortraitCatalog = () => ({ items: {}, list: [], defaults: [], problems: [] });

/**
 * @param {object} raw  parsed data/portraits.json
 * @param {{ reservedIds?: Iterable<string> }} [opts]  ids already used by the mech cosmetics (data/cosmetics.json items):
 *   a portrait with such an id is dropped with a problem line (the two would share one entry of profile.cosmetics.owned)
 * @returns {{ items: object, list: object[], defaults: string[], problems: string[] }}
 */
export function buildPortraitCatalog(raw, { reservedIds = null } = {}) {
  const cat = emptyPortraitCatalog();
  const problems = cat.problems;
  if (!isObject(raw)) { problems.push('portraits: no data'); return cat; }
  const reserved = reservedIds ? new Set(reservedIds) : null;
  for (const it of (Array.isArray(raw.items) ? raw.items : []).slice(0, L.maxItems)) {
    const id = it?.id;
    if (!validPortraitId(id) || Object.hasOwn(cat.items, id)) { problems.push(`portrait "${id}": bad or repeated id`); continue; }
    if (reserved?.has(id)) { problems.push(`portrait "${id}": the id is a mech cosmetic too (shared ownership)`); continue; }
    if (!PORTRAIT_GENDERS.includes(it.gender)) { problems.push(`${id}: unknown gender "${it.gender}"`); continue; }
    if (typeof it.image !== 'string' || !L.imagePattern.test(it.image) || it.image.includes('..')) { problems.push(`${id}: bad image`); continue; }
    const set = SETS.includes(it.set) ? it.set : null;
    if (!set) { problems.push(`${id}: unknown set "${it.set}"`); continue; }
    const earned = set === CAMPAIGN_PORTRAIT.set;   // [C91] earned in the campaign: needs the chapter (or 'finale'), no price
    if (earned && !(typeof it.campaign === 'string' && CAMPAIGN_LIMITS.idPattern.test(it.campaign))) { problems.push(`${id}: campaign portrait without a chapter`); continue; }
    const price = set === PORTRAIT_SET.BASE || earned ? FREE : cleanPrice(it.price);
    if (!price) { problems.push(`${id}: bad price`); continue; }
    const tags = (Array.isArray(it.tags) ? it.tags.filter((t) => typeof t === 'string' && L.tagPattern.test(t)) : []).slice(0, L.maxTags);
    const item = Object.freeze({ id, gender: it.gender, image: it.image, set, price: Object.freeze({ ...price }), tags: Object.freeze(tags),
      campaign: earned ? it.campaign : null });
    cat.items[id] = item;
    cat.list.push(item);
  }
  // defaults per pilot slot: base portraits only (a pilot never starts with a locked face); a bad entry = the base at that index
  const base = cat.list.filter((it) => it.set === PORTRAIT_SET.BASE);
  const wanted = Array.isArray(raw.defaults) ? raw.defaults.slice(0, L.maxDefaults) : [];
  for (let i = 0; i < wanted.length; i++) {
    const it = cat.items[wanted[i]];
    if (it && it.set === PORTRAIT_SET.BASE) cat.defaults.push(it.id);
    else {
      problems.push(`portraits: default ${i} "${wanted[i]}" is not a base portrait`);
      if (base.length > 0) cat.defaults.push(base[i % base.length].id);
    }
  }
  if (base.length === 0 && cat.list.length > 0) problems.push('portraits: no base portrait (no default)');
  return cat;
}

/** Item of an id (own keys only) or null */
export const getPortrait = (cat, id) => (cat && typeof id === 'string' && Object.hasOwn(cat.items, id) ? cat.items[id] : null);

/** Is the portrait usable by the device? Base = always; cosmetic / [C91] campaign = its id in `owned` (Profile.getOwnedPortraitIds) */
export const portraitOwned = (item, owned = null) => !!item && (item.set === PORTRAIT_SET.BASE || (Array.isArray(owned) && owned.includes(item.id)));

/**
 * Portraits in data order: [{ item, owned }]. gender = 'm' | 'f' (the campaign mercenary) or null (a pilot: both);
 * owned = profile.cosmetics.owned (null = nothing cosmetic owned); onlyOwned = leave out the locked ones.
 * [C91] A campaign portrait not earned yet is never listed (no spoilers, user 2026-12-12): it appears once earned.
 */
export function portraitsFor(cat, { gender = null, owned = null, onlyOwned = false } = {}) {
  const out = [];
  for (const item of cat?.list ?? []) {
    if (gender && item.gender !== gender) continue;
    const has = portraitOwned(item, owned);
    if ((onlyOwned || isCampaignPortrait(item)) && !has) continue;
    out.push({ item, owned: has });
  }
  return out;
}

/** Image URL relative to the document ('./data/image/portraits/<id>.jpg'); null = unknown id (show the silhouette) */
export function portraitImageUrl(cat, id, base = PORTRAIT_IMAGE_BASE) {
  const item = getPortrait(cat, id);
  return item ? base + item.image : null;
}

/** The portrait of pilot slot `slot` without one: data defaults[slot], else the base portrait at that index; null = no data */
export function defaultPortrait(cat, slot = 0) {
  const i = Number.isInteger(slot) && slot >= 0 ? slot : 0;
  if (i < (cat?.defaults?.length ?? 0)) return cat.defaults[i];
  const base = (cat?.list ?? []).filter((it) => it.set === PORTRAIT_SET.BASE);
  return base.length > 0 ? base[i % base.length].id : null;
}

/** The portrait shown for a stored id: the id when it exists and is owned, else the slot's default (deterministic) */
export function resolvePortrait(cat, id, { slot = 0, owned = null } = {}) {
  const item = getPortrait(cat, id);
  return item && portraitOwned(item, owned) ? item.id : defaultPortrait(cat, slot);
}

/** Rules for src/core/Profile.js setPortraitRules: { ids, locked (cosmetic ids), defaults (one per pilot slot) } */
export function portraitRulesOf(cat, slots) {
  return {
    ids: cat.list.map((it) => it.id),
    locked: cat.list.filter((it) => it.set !== PORTRAIT_SET.BASE).map((it) => it.id),
    defaults: Array.from({ length: slots }, (_, i) => defaultPortrait(cat, i)),
  };
}
