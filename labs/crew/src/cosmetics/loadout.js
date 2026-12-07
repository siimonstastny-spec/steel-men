// STEEL MEN: Crew - cosmetics in loadouts (block C18): loadout.cosmetics = { slot: id } (an empty slot is left out). Pure rules
// over plain objects (a progress draft inside Profile.updateProgress, a loadout of the network, an enemy of a mission).
//
//   repairCosmetics(cat, loadout.cosmetics, { faction, owned })   // -> { cosmetics: {...} | null, dropped: [id] }
//   updateProgress((p) => mountCosmetic(p, cat, 'head', 'bunny_ears', owned));   // -> { ok, code }
//   updateProgress((p) => mountCosmetic(p, cat, 'head', null, owned));           // take it off
//   updateProgress((p) => repairProgressCosmetics(p, cat, owned));               // active + saved loadouts (hangar data load)
// A worn item that is unknown, of another slot, of another faction or not owned is dropped (a repair, never an error).
import { cosmeticFitsFaction, getCosmetic } from './catalog.js';
import { cleanCosmeticsShape, validCosmeticSlot } from './shape.js';

/** Error codes of mountCosmetic / acquireCosmetic (i18n: cosmetics.error.<code>) */
export const COSMETIC_ERROR = Object.freeze({
  UNKNOWN: 'unknown', SLOT: 'slot', FACTION: 'faction', NOT_OWNED: 'notOwned', OWNED: 'owned', SOON: 'soon', INVALID: 'invalid',
});

const ownedSetOf = (owned) => (owned ? (owned instanceof Set ? owned : new Set(owned)) : null);

/**
 * Worn items made valid against the catalog: unknown id, an item of another slot, of another faction (faction given) or not owned
 * (owned given: an array or a Set of ids) is dropped. Returns { cosmetics: a fresh map | null (nothing worn), dropped: ids }.
 */
export function repairCosmetics(cat, data, { faction = null, owned = null } = {}) {
  const shape = cleanCosmeticsShape(data);
  const ownedSet = ownedSetOf(owned);
  const out = {};
  const dropped = [];
  let n = 0;
  for (const [slot, id] of Object.entries(shape ?? {})) {
    const item = getCosmetic(cat, id);
    if (!item || item.slot !== slot || !cosmeticFitsFaction(item, faction) || (ownedSet && !ownedSet.has(id))) { dropped.push(id); continue; }
    out[slot] = id;
    n++;
  }
  // garbage the shape check removed counts as dropped too (the caller only needs to know that something changed)
  if (data && typeof data === 'object') for (const [slot, id] of Object.entries(data)) if (id && !shape?.[slot] && typeof id === 'string') dropped.push(id);
  return { cosmetics: n > 0 ? out : null, dropped };
}

/** A loadout record with its cosmetics repaired in place (repairCosmetics with the loadout's faction); true when anything changed */
export function repairLoadoutCosmetics(loadout, cat, owned = null) {
  if (!loadout || !loadout.cosmetics) return false;
  const r = repairCosmetics(cat, loadout.cosmetics, { faction: loadout.faction, owned });
  if (r.dropped.length === 0) return false;
  if (r.cosmetics) loadout.cosmetics = r.cosmetics; else delete loadout.cosmetics;
  return true;
}

/** Active + saved loadouts of a progress draft repaired (owned = profile.cosmetics.owned); true when anything changed */
export function repairProgressCosmetics(progress, cat, owned) {
  let changed = repairLoadoutCosmetics(progress.active, cat, owned);
  for (const s of progress.slots ?? []) if (repairLoadoutCosmetics(s, cat, owned)) changed = true;
  return changed;
}

/**
 * Can this item be worn in this slot of the loadout? id null = take the slot off (always fine). { ok, code }
 * owned = the device's owned ids (profile.cosmetics.owned).
 */
export function canWearCosmetic(cat, loadout, slot, id, owned) {
  if (!validCosmeticSlot(slot) || !cat?.slots?.includes(slot)) return { ok: false, code: COSMETIC_ERROR.SLOT };
  if (id === null) return { ok: true, code: null };
  const item = getCosmetic(cat, id);
  if (!item) return { ok: false, code: COSMETIC_ERROR.UNKNOWN };
  if (item.slot !== slot) return { ok: false, code: COSMETIC_ERROR.SLOT };
  if (!cosmeticFitsFaction(item, loadout?.faction ?? null)) return { ok: false, code: COSMETIC_ERROR.FACTION };
  if (!ownedSetOf(owned)?.has(id)) return { ok: false, code: COSMETIC_ERROR.NOT_OWNED };
  return { ok: true, code: null };
}

/** Puts an item into a slot of the active loadout (id null = takes it off). The other worn items stay. { ok, code } */
export function mountCosmetic(progress, cat, slot, id, owned) {
  if (!progress?.active) return { ok: false, code: COSMETIC_ERROR.INVALID };
  const c = canWearCosmetic(cat, progress.active, slot, id, owned);
  if (!c.ok) return c;
  const next = { ...(cleanCosmeticsShape(progress.active.cosmetics) ?? {}) };
  if (id === null) delete next[slot]; else next[slot] = id;
  if (Object.keys(next).length > 0) progress.active.cosmetics = next; else delete progress.active.cosmetics;
  return { ok: true, code: null };
}

/** Item id worn in a slot of a loadout, or null */
export const wornCosmetic = (loadout, slot) => cleanCosmeticsShape(loadout?.cosmetics)?.[slot] ?? null;
