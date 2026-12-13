// STEEL MEN: Crew - faction ids [FN1] (RTS docs/roadmap/faction-ids.md; Crew docs/notes/fn1-crew-faction-ids.md).
// Faction keys are the planet ids of the RTS races (data/rts/stats.json races: earth, mars, venus, mercury); the code never
// knows them, it reads the data. Pure (no imports, no DOM, no time): the simulation, the net and the profile may use it.
// Two tables live here:
//   - LEGACY_FACTION_IDS: the old one-letter keys of stored data (profile before version 3, transfer codes, the profile
//     backup, debug overrides) - kept for good, so old data keeps loading: normalizeFactionId('X') -> 'earth'.
//   - FACTION_MODEL_SUFFIX: the letter at the end of the RTS model file names (CrewW.glb, GunTankX.glb ...) and of the keys
//     of the RTS manifests data/rts/glbModels.json / glbScale.json (these stay with letters until RTS FN2). Only code that
//     reads such a manifest uses it (src/view/unitGlb.js). [FN2] once the RTS model files carry the planet names, drop the
//     table and the helpers below it (keep LEGACY_FACTION_IDS and normalizeFactionId*).

/** Old one-letter faction keys -> planet ids (migration of stored data; never remove). One table: a permutation of letters. */
export const LEGACY_FACTION_IDS = Object.freeze({ W: 'mercury', Z: 'venus', X: 'earth', Y: 'mars' });

/**
 * Faction id of a stored / received value: an old letter becomes its planet id, a planet id (or any other string) stays,
 * a non-string becomes null.
 */
export function normalizeFactionId(v) {
  if (typeof v !== 'string') return null;
  return Object.hasOwn(LEGACY_FACTION_IDS, v) ? LEGACY_FACTION_IDS[v] : v;
}

/** normalizeFactionId of every entry of a list (a new array; null / undefined entries stay); a non-array is returned as is */
export const normalizeFactionIds = (list) => (Array.isArray(list) ? list.map((v) => (v == null ? v : normalizeFactionId(v))) : list);

// ---------- [FN1] model file suffix (until RTS FN2 renames the model files) ----------

/** Faction id -> suffix letter of its RTS model files / manifest keys */
export const FACTION_MODEL_SUFFIX = Object.freeze({ mercury: 'W', venus: 'Z', earth: 'X', mars: 'Y' });

const ID_OF_SUFFIX = Object.freeze(Object.fromEntries(Object.entries(FACTION_MODEL_SUFFIX).map(([id, s]) => [s, id])));

/** Suffix of a faction's model files; an unknown id is returned as is (null -> '') */
export const modelSuffix = (id) => (Object.hasOwn(FACTION_MODEL_SUFFIX, id ?? '') ? FACTION_MODEL_SUFFIX[id] : (id ?? ''));

/** Faction id of a model file suffix / manifest key, null when unknown */
export const factionFromModelSuffix = (suffix) => (Object.hasOwn(ID_OF_SUFFIX, suffix ?? '') ? ID_OF_SUFFIX[suffix] : null);

/**
 * A manifest map keyed by model suffix ({ X: entry, Y: entry }) keyed by faction id ({ earth: entry, mars: entry }): a new
 * object, the entries are the same objects. A key that is no known suffix is kept as it is.
 */
export function rekeyBySuffix(bySuffix) {
  const out = {};
  for (const [k, v] of Object.entries(bySuffix ?? {})) out[factionFromModelSuffix(k) ?? k] = v;
  return out;
}
