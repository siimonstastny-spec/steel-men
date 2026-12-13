// Steel Men – faction ids [FN1] (docs/roadmap/faction-ids.md, docs/notes/fn1-faction-ids.md).
// Faction keys are the planet names of stats.json races (UI order = that order). Two tables live here:
//   - LEGACY_FACTION_IDS: the old one-letter keys of stored data (profile, saves, tournament plans, debug calls) – kept
//     for good, so old data keeps loading: normalizeRaceId('W') → 'mercury', a new id or anything else is returned as is.
//   - FACTION_MODEL_SUFFIX: the letter at the end of model file names (BasicTorsoX_V2.glb, RobotCrewY_Anim.glb …) and of
//     the keys of the model manifests data/glbModels.json / glbScale.json / parts.json. Only code that builds a model path
//     or reads a model manifest uses it (modelSuffix, raceFromModelSuffix, fillModelRace).
//     [FN2] once the model files carry the planet names, change the values (or drop the table and the three helpers and
//     use the id directly). It is a code constant, not a JSON file, because config.js builds model paths at import time,
//     before any data file is loaded.

/** Old one-letter faction keys → planet ids (migration of stored data; never remove) */
export const LEGACY_FACTION_IDS = Object.freeze({ W: 'mercury', Z: 'venus', X: 'earth', Y: 'mars' });

/**
 * Faction id of a stored / received value: an old letter becomes its planet id, a planet id (or any other string) stays,
 * a non-string becomes null.
 */
export function normalizeRaceId(v) {
  if (typeof v !== 'string') return null;
  return LEGACY_FACTION_IDS[v] ?? v;
}

/** normalizeRaceId of every entry of a list (a new array); a non-array is returned as is */
export const normalizeRaceIds = (list) => (Array.isArray(list) ? list.map((v) => (v == null ? v : normalizeRaceId(v))) : list);

// ---------- [FN1] model file suffix (until FN2 renames the model files) ----------

/** Faction id → suffix letter of its model files */
export const FACTION_MODEL_SUFFIX = Object.freeze({ mercury: 'W', venus: 'Z', earth: 'X', mars: 'Y' });

const ID_OF_SUFFIX = Object.freeze(Object.fromEntries(Object.entries(FACTION_MODEL_SUFFIX).map(([id, s]) => [s, id])));

/** Suffixes, longest first (a suffix that ends with another one still wins in raceFromModelSuffix callers) */
export const MODEL_SUFFIXES = Object.freeze(Object.values(FACTION_MODEL_SUFFIX).sort((a, b) => b.length - a.length));

/** Suffix of a faction's model files; an unknown id is returned as is (null → '') */
export const modelSuffix = (id) => FACTION_MODEL_SUFFIX[id] ?? id ?? '';

/** Faction id of a model file suffix / manifest key, null when unknown */
export const raceFromModelSuffix = (suffix) => ID_OF_SUFFIX[suffix] ?? null;

/**
 * parts.json (model catalog, race = model suffix letter, null = no race) with faction ids: a new catalog, input untouched.
 * { legs: [{ path, set, race: 'X' }], … } → { legs: [{ path, set, race: 'earth' }], … }
 */
export function catalogWithRaceIds(catalog) {
  const out = {};
  for (const [slot, list] of Object.entries(catalog ?? {})) {
    out[slot] = Array.isArray(list) ? list.map((p) => (p?.race ? { ...p, race: raceFromModelSuffix(p.race) ?? p.race } : p)) : list;
  }
  return out;
}

/** Model path template with '{race}' filled for a faction: 'vehicles/RobotCrew{race}_Anim.glb' → '…RobotCrewX_Anim.glb' */
export const fillModelRace = (template, id) => template.replaceAll('{race}', modelSuffix(id));
