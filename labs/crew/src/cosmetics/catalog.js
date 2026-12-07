// STEEL MEN: Crew - cosmetics catalog (block C18): data/cosmetics.json cleaned into { slots, items, list, fit, problems }.
// Pure and deterministic (no I/O): the same raw data gives the same catalog on every machine.
//
//   const cat = buildCosmeticCatalog(raw, { factionIds: catalog.factionIds });
//   getCosmetic(cat, 'bunny_ears')            // { id, slot, model, placeholder, factions: null | ['X'], price: { currency, amount }, tags }
//   cosmeticFitsFaction(item, 'Y')            // factions null = every faction
//   cosmeticsFor(cat, { slot: 'head', faction: 'Y' })
//   cosmeticFit(cat, 'earth', 'head')         // { offset: [x, y, z], scale, rotation: [x, y, z] } (defaults filled in)
import { COSMETIC_CURRENCIES, COSMETIC_CURRENCY, COSMETIC_FIT_DEFAULT, COSMETIC_LIMITS } from '../config/cosmetics.js';
import { validCosmeticId, validCosmeticSlot } from './shape.js';

const L = COSMETIC_LIMITS;
const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const FACTION_RE = /^[A-Z]$/;
const MODEL_RE = /^[A-Za-z0-9_\-/.]+\.(glb|gltf)$/;
const PLACEHOLDER_RE = /^[A-Za-z0-9_]{1,32}$/;
const TAG_RE = /^[a-z0-9_-]{1,24}$/;

const vec3 = (v, def) => (Array.isArray(v) && v.length === 3 && v.every(Number.isFinite) ? [v[0], v[1], v[2]] : [...def]);

function cleanFit(v) {
  const d = COSMETIC_FIT_DEFAULT;
  return {
    offset: vec3(v?.offset, d.offset),
    scale: Number.isFinite(v?.scale) && v.scale > 0 ? v.scale : d.scale,
    rotation: vec3(v?.rotation, d.rotation),
  };
}

function cleanPrice(v) {
  const currency = COSMETIC_CURRENCIES.includes(v?.currency) ? v.currency : null;
  if (!currency) return null;
  const amount = Number.isFinite(v?.amount) ? Math.round(Math.min(Math.max(v.amount, 0), L.maxAmount)) : 0;
  return { currency, amount: currency === COSMETIC_CURRENCY.FREE ? 0 : amount };
}

/** A catalog without any item (the data could not be loaded: nothing to sell, nothing drawn) */
export const emptyCosmeticCatalog = () => ({ slots: [], items: {}, list: [], fit: {}, problems: [] });

/**
 * @param {object} raw  parsed data/cosmetics.json
 * @param {{ factionIds?: string[] }} [opts]  known faction letters: an item listing only unknown factions is dropped
 * @returns {{ slots: string[], items: object, list: object[], fit: object, problems: string[] }}
 */
export function buildCosmeticCatalog(raw, { factionIds = null } = {}) {
  const cat = emptyCosmeticCatalog();
  const problems = cat.problems;
  const known = Array.isArray(factionIds) && factionIds.length > 0 ? new Set(factionIds) : null;
  if (!isObject(raw)) { problems.push('cosmetics: no data'); return cat; }
  cat.slots = [...new Set((Array.isArray(raw.slots) ? raw.slots : []).filter(validCosmeticSlot))].slice(0, L.maxSlots);
  for (const it of (Array.isArray(raw.items) ? raw.items : []).slice(0, L.maxItems)) {
    const id = it?.id;
    if (!validCosmeticId(id) || Object.hasOwn(cat.items, id)) { problems.push(`cosmetic "${id}": bad or repeated id`); continue; }
    if (!cat.slots.includes(it.slot)) { problems.push(`${id}: unknown slot "${it.slot}"`); continue; }
    const price = cleanPrice(it.price);
    if (!price) { problems.push(`${id}: bad price`); continue; }
    let factions = null;
    if (it.factions !== null && it.factions !== undefined) {
      const list = Array.isArray(it.factions) ? [...new Set(it.factions.filter((f) => typeof f === 'string' && FACTION_RE.test(f) && (!known || known.has(f))))] : [];
      if (list.length === 0) { problems.push(`${id}: no known faction`); continue; }
      factions = list;
    }
    const model = typeof it.model === 'string' && MODEL_RE.test(it.model) ? it.model : null;
    const placeholder = typeof it.placeholder === 'string' && PLACEHOLDER_RE.test(it.placeholder) ? it.placeholder : null;
    if (!model && !placeholder) { problems.push(`${id}: neither a model nor a placeholder`); continue; }
    const tags = (Array.isArray(it.tags) ? it.tags.filter((t) => typeof t === 'string' && TAG_RE.test(t)) : []).slice(0, L.maxTags);
    const item = Object.freeze({ id, slot: it.slot, model, placeholder, factions: factions ? Object.freeze(factions) : null, price: Object.freeze(price), tags: Object.freeze(tags) });
    cat.items[id] = item;
    cat.list.push(item);
  }
  if (isObject(raw.fit)) {
    for (const [type, slots] of Object.entries(raw.fit)) {
      if (!/^[a-z0-9_]{1,32}$/.test(type) || !isObject(slots)) continue;
      const per = {};
      for (const [slot, f] of Object.entries(slots)) if (cat.slots.includes(slot)) per[slot] = cleanFit(f);
      cat.fit[type] = per;
    }
  }
  return cat;
}

/** Item of an id (own keys only) or null */
export const getCosmetic = (cat, id) => (cat && typeof id === 'string' && Object.hasOwn(cat.items, id) ? cat.items[id] : null);

/** May a mech of this faction wear the item? (factions null = every faction; no faction given = yes) */
export const cosmeticFitsFaction = (item, faction) => !!item && (!item.factions || !faction || item.factions.includes(faction));

/** Items of the catalog in data order, filtered by slot (null = all) and faction (null = all) */
export function cosmeticsFor(cat, { slot = null, faction = null } = {}) {
  return (cat?.list ?? []).filter((it) => (!slot || it.slot === slot) && cosmeticFitsFaction(it, faction));
}

/** Slots that have at least one item (the workshop row / shop filter show only these) */
export const usedCosmeticSlots = (cat) => (cat?.slots ?? []).filter((s) => cat.list.some((it) => it.slot === s));

/** Fit of a slot on a mech model type (data/models.json mechTypes id): data values or the defaults (a fresh object) */
export function cosmeticFit(cat, modelType, slot) {
  const f = cat?.fit?.[modelType]?.[slot];
  return f ? { offset: [...f.offset], scale: f.scale, rotation: [...f.rotation] } : cleanFit(null);
}
