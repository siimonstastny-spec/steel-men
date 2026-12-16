// Steel Men – robot parts as goods: the part catalog (which parts exist per slot), which parts a faction may make
// (canProduce 'partSets'), and the per-team stock of finished parts that the part factory (RobotPartFactory) fills and
// the assembly bay (RobotAssemblyBay) takes from. One stock lives in world.economy.parts.
// [OL1-W2] A part is identified by its key (src/data/PartKeys.js: '<Set>/<kind>/<race>[@<maker>]'): catalog entries, stock
// entries, loadouts and commands all carry the key. An arm key has no side (universal arm: one stock entry, either side).
// The catalog comes from stats.json (Stats.nativePartCatalog + withFusionParts), not from a model catalog file.
// Only the simulation changes the stock (Production.js, Repair.js); the UI reads it.
// [V2R-W3] A fusion part has its own catalog entry and stock key (the key carries the maker), so a produced fusion and a
// captured original of the same set are never mixed in one stock entry.
import { loadStats, partStats, canProduce, tierLocked, nativePartCatalog, withFusionParts, raceOwnsPart, SLOT_KIND } from '../data/Stats.js';
import { ARMS } from '../config.js';

export const MECH_SLOTS = ['legs', 'torso', 'leftArm', 'rightArm'];
/** Slots of the part factory / stock: an arm is ONE universal part (ARMS.slot), mounted on either side */
export const PART_SLOTS = ['legs', 'torso', ARMS.slot];
export const ARM_SLOTS = ARMS.slots;

/** Catalog slot behind a factory slot ('arm' -> the canonical arm slot; both arm slots list the same entries) */
export const catalogSlot = (slot) => (slot === ARMS.slot ? ARMS.canonicalSlot : slot);

const PRODUCTION_KIND = 'partSets'; // races[*].exclusive group that limits part production
const BASE_SET = 'Basic';           // listed first in every slot
const FRAME_SET = 'Chassis';          // placeholder part of a slot without a part (assembly preview)

let catalogPromise = null;

/**
 * [OL1-W2] The part catalog once for the whole game, by mech slot: { legs: [entry], torso: [...], leftArm: [...],
 * rightArm: [...] } – both arm slots hold the SAME array (an arm key has no side). entry = { key, set, kind, race,
 * fusionMaker?, fusionSource? } (race null = Chassis). Built from stats.json (Stats.nativePartCatalog: every set × race,
 * then the fusion entries after every native one).
 */
export function loadPartCatalog() {
  catalogPromise ??= loadStats().then(() => {
    const byKind = withFusionParts(nativePartCatalog());
    const out = {};
    for (const slot of MECH_SLOTS) out[slot] = byKind[SLOT_KIND[slot]] ?? [];
    return out;
  });
  return catalogPromise;
}

/**
 * [V2R-W3] Is a catalog entry one the faction makes itself? A fusion entry only for its maker; a native entry of the
 * faction only for a part kind it owns (a foreign set it analysed is made as a fusion, never as the original);
 * parts without a race (e.g. Chassis) for every faction unless their stats say buildable: false.
 */
function madeBy(p, slot, race) {
  if (p.fusionMaker) return p.fusionMaker === race;
  if (p.race === race) return raceOwnsPart(race, p.set, SLOT_KIND[slot]);
  return p.race === null && partStats(p.key, slot, race).buildable;
}

/** Parts of a slot a faction may make, Basic first (madeBy + canProduce: research / salvage unlock per part kind) */
export function partOptions(catalog, factorySlot, race, unlocked = null) {
  const slot = catalogSlot(factorySlot); // 'arm' lists the canonical side; its key stands for both sides
  return (catalog?.[slot] ?? [])
    .filter((p) => madeBy(p, slot, race) && canProduce(race, PRODUCTION_KIND, p.set, unlocked, SLOT_KIND[slot]))
    .sort((a, b) => (a.set === BASE_SET ? -1 : b.set === BASE_SET ? 1 : a.set.localeCompare(b.set)));
}

/**
 * [A15] Parts of a slot the faction will make once its research tier opens (UI "requires tier N"): [{ entry, tier }],
 * same order as partOptions. Only parts that only the tier blocks (Stats.tierLocked); [] outside a match.
 */
export function tierLockedParts(catalog, factorySlot, race, unlocked = null) {
  const slot = catalogSlot(factorySlot);
  const kind = SLOT_KIND[slot];
  const out = [];
  for (const p of catalog?.[slot] ?? []) {
    if (p.race === null || !madeBy(p, slot, race)) continue; // [V2R-W3] own native parts and own fusions
    const tier = tierLocked(race, PRODUCTION_KIND, p.set, unlocked, kind);
    if (tier) out.push({ entry: p, tier });
  }
  return out.sort((a, b) => a.entry.set.localeCompare(b.entry.set));
}

/** Catalog entry of a part key in a slot, or null (validates keys coming from commands) */
export function catalogEntry(catalog, slot, key) {
  return (catalog?.[slot] ?? []).find((p) => p.key === key) ?? null;
}

/**
 * Stocked parts of a catalog slot as catalog entries (count > 0), in catalog order. [OL1-W2] A captured part is the
 * catalog entry of its own race's key (no origin suffix any more).
 */
export function stockedEntries(catalog, slot, stock, team) {
  return (catalog?.[slot] ?? []).filter((p) => (stock?.count(team, p.key) ?? 0) > 0);
}

/** Chassis part of a slot (placeholder shown in the assembly preview for a slot without a part) */
export function framePart(catalog, slot) {
  return (catalog?.[slot] ?? []).find((p) => p.set === FRAME_SET) ?? null;
}

/**
 * Finished robot parts per team: part key -> count. [OL1-W2] An arm key has no side, so one entry serves both arm slots.
 */
export class PartStock {
  constructor(teams) {
    this.counts = Array.from({ length: teams }, () => new Map());
    this.version = 0; // bumped on every change; read only by the UI (cached views), never by the simulation or its hash
  }

  count(team, key) { return this.counts[team]?.get(key) ?? 0; }

  add(team, key, n = 1) {
    const m = this.counts[team];
    if (m && key) m.set(key, (m.get(key) ?? 0) + n);
    this.version++;
  }

  /** Takes one part; false when there is none */
  take(team, key) {
    const n = this.count(team, key);
    if (n <= 0) return false;
    if (n === 1) this.counts[team].delete(key); else this.counts[team].set(key, n - 1);
    this.version++;
    return true;
  }

  /** Part keys in stock (count > 0), in insertion order (simulation order – deterministic) */
  keys(team) { return [...(this.counts[team]?.keys() ?? [])]; }

  /** Total number of parts in stock */
  total(team) { let n = 0; for (const v of this.counts[team]?.values() ?? []) n += v; return n; }
}
