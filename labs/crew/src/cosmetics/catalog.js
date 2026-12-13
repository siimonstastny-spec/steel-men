// STEEL MEN: Crew - cosmetics catalog (block C18): data/cosmetics.json cleaned into { slots, items, list, fit, problems }.
// Pure and deterministic (no I/O): the same raw data gives the same catalog on every machine.
//
//   const cat = buildCosmeticCatalog(raw, { factionIds: catalog.factionIds });
//   getCosmetic(cat, 'bunny_ears')            // { id, slot, model, placeholder, factions: null | ['earth'], price: { currency, amount }, tags }
//   cosmeticFitsFaction(item, 'mars')         // factions null = every faction
//   cosmeticsFor(cat, { slot: 'head', faction: 'mars' })
//   cosmeticFit(cat, 'earth', 'head')         // { offset: [x, y, z], scale, rotation: [x, y, z] } (defaults filled in)
//   [C63] cosmeticVariant(item, 'mars')       // { model, kind, replaces, emissive, modelSet } of the mech model type or null
//
// [C63] An item may have `variants` per mech model type (data/models.json mechTypes id: earth, venus, mars, mercury), each
// with its own model (a skin shell made on that type's head). kind: 'mount' (default: a piece on a mount point, fit per type)
// | 'shell' (a GLB in the coordinates of the torso file, drawn as it is) | 'replace' (a shell that hides the torso meshes named
// in `replaces`). With opts.factionModels (faction id -> model type) a faction whose type has no variant is dropped
// from the item's factions, so the shop / workshop never offer it there.
import { COSMETIC_CURRENCIES, COSMETIC_CURRENCY, COSMETIC_FIT_DEFAULT, COSMETIC_KINDS, COSMETIC_LIMITS } from '../config/cosmetics.js';
import { validCosmeticId, validCosmeticSlot } from './shape.js';
import { PROGRESS_LIMITS } from '../config/loadout.js';   // [FN1] shape of a faction id

const L = COSMETIC_LIMITS;
const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const FACTION_RE = PROGRESS_LIMITS.factionPattern;   // [FN1] planet ids of the data (earth, mars ...), checked against factionIds
const MODEL_RE = /^[A-Za-z0-9_\-/.]+\.(glb|gltf)$/;
const PLACEHOLDER_RE = /^[A-Za-z0-9_]{1,32}$/;
const TAG_RE = /^[a-z0-9_-]{1,24}$/;
const TYPE_RE = /^[a-z0-9_]{1,32}$/;            // mech model type id
const NODE_RE = /^[A-Za-z0-9_\-.]{1,64}$/;      // [C63] torso mesh name of `replaces`
const MODEL_SET_RE = /^[a-z0-9_]{1,16}$/;       // [C63] 'v2' = only on V2 models

/** [C63] variant of a model type: { model, kind, replaces, emissive, modelSet } (frozen) or null when unusable */
function cleanVariant(v, itemKind) {
  if (!isObject(v) || typeof v.model !== 'string' || !MODEL_RE.test(v.model)) return null;
  const kind = COSMETIC_KINDS.includes(v.kind) ? v.kind : itemKind;
  const replaces = kind === 'replace' && Array.isArray(v.replaces)
    ? [...new Set(v.replaces.filter((n) => typeof n === 'string' && NODE_RE.test(n)))].slice(0, L.maxReplaces) : [];
  if (kind === 'replace' && replaces.length === 0) return null;
  const modelSet = typeof v.modelSet === 'string' && MODEL_SET_RE.test(v.modelSet) ? v.modelSet : null;
  return Object.freeze({ model: v.model, kind, replaces: Object.freeze(replaces), emissive: v.emissive === true, modelSet });
}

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
 * @param {{ factionIds?: string[], factionModels?: object }} [opts]  known faction ids: an item listing only unknown
 *   factions is dropped; [C63] factionModels = { faction id: model type }: an item with variants keeps only the factions whose
 *   model type has a variant
 * @returns {{ slots: string[], items: object, list: object[], fit: object, problems: string[] }}
 */
export function buildCosmeticCatalog(raw, { factionIds = null, factionModels = null } = {}) {
  const cat = emptyCosmeticCatalog();
  const problems = cat.problems;
  const known = Array.isArray(factionIds) && factionIds.length > 0 ? new Set(factionIds) : null;
  const typeOf = isObject(factionModels) ? factionModels : null;   // [C63]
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
    // [C63] kind and variants per mech model type
    const kind = COSMETIC_KINDS.includes(it.kind) ? it.kind : COSMETIC_KINDS[0];
    let variants = null;
    if (isObject(it.variants)) {
      const v = {};
      for (const [type, raw2] of Object.entries(it.variants).slice(0, L.maxVariants)) {
        const clean = TYPE_RE.test(type) ? cleanVariant(raw2, kind) : null;
        if (clean) v[type] = clean; else problems.push(`${id}: bad variant "${type}"`);
      }
      if (Object.keys(v).length === 0) { problems.push(`${id}: no usable variant`); continue; }
      variants = Object.freeze(v);
      if (typeOf) {   // a faction whose model type has no variant cannot wear it
        const list = (factions ?? Object.keys(typeOf)).filter((f) => Object.hasOwn(v, typeOf[f] ?? ''));
        if (list.length === 0) { problems.push(`${id}: no faction has a variant`); continue; }
        factions = list;
      }
    }
    if (!model && !placeholder && !variants) { problems.push(`${id}: neither a model nor a placeholder`); continue; }
    const tags = (Array.isArray(it.tags) ? it.tags.filter((t) => typeof t === 'string' && TAG_RE.test(t)) : []).slice(0, L.maxTags);
    const item = Object.freeze({
      id, slot: it.slot, model, placeholder, kind, variants, factions: factions ? Object.freeze(factions) : null, price: Object.freeze(price), tags: Object.freeze(tags),
    });
    cat.items[id] = item;
    cat.list.push(item);
  }
  if (isObject(raw.fit)) {
    for (const [type, slots] of Object.entries(raw.fit)) {
      if (!TYPE_RE.test(type) || !isObject(slots)) continue;
      const per = {};
      for (const [slot, f] of Object.entries(slots)) if (cat.slots.includes(slot)) per[slot] = cleanFit(f);
      cat.fit[type] = per;
    }
  }
  return cat;
}

/** Item of an id (own keys only) or null */
export const getCosmetic = (cat, id) => (cat && typeof id === 'string' && Object.hasOwn(cat.items, id) ? cat.items[id] : null);

/**
 * [C63] What a mech of a model type draws for the item: { model, kind, replaces, emissive, modelSet } or null (the item has
 * variants but none for this type: nothing is drawn). An item without variants gives its own model (kind 'mount').
 */
export function cosmeticVariant(item, modelType) {
  if (!item) return null;
  if (!item.variants) return { model: item.model, kind: item.kind ?? COSMETIC_KINDS[0], replaces: [], emissive: false, modelSet: null };
  return typeof modelType === 'string' && Object.hasOwn(item.variants, modelType) ? item.variants[modelType] : null;
}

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
