// Steel Men – [OL1-W2] part keys: the identity of a robot part everywhere in the game (catalog, stock, loadouts, commands,
// production queue items, repair tasks, MechPart.stats.key, salvage loot). Docs: docs/notes/ol1-w2.md.
//   '<Set>/<kind>/<race>'          native part, kind 'legs' | 'torso' | 'arm' (an arm has no side: it is universal)
//   '<Set>/<kind>/<race>@<maker>'  fusion built by `maker`, race = race of the original part (model / body source)
//   'Chassis/<kind>/-'               part without a race (Chassis): its stats take the owner's race
// Set ids are the stats.json `parts` keys. This module is the only place that builds or parses a key.
// No imports (no cycle: config.js imports this module).

/** Separator of set / kind / race */
export const KEY_SEPARATOR = '/';
/** Separator of the fusion maker (after the race) */
export const MAKER_SEPARATOR = '@';
/** Race field of a part without a race (Chassis) */
export const NO_RACE = '-';
/** Part kinds (stats.json parts.<set>.<kind>) */
export const PART_KINDS = Object.freeze(['legs', 'torso', 'arm']);

/** key → frozen { key, set, kind, race (null = none), maker (null = native), base (key without maker) } | null */
const parsed = new Map();

/** Key of a part: set id, kind ('legs' | 'torso' | 'arm'), race id (null = none), fusion maker (null = native) */
export function partKey(set, kind, race, maker = null) {
  const r = race ?? NO_RACE;
  return maker ? `${set}${KEY_SEPARATOR}${kind}${KEY_SEPARATOR}${r}${MAKER_SEPARATOR}${maker}` : `${set}${KEY_SEPARATOR}${kind}${KEY_SEPARATOR}${r}`;
}

/** { key, set, kind, race, maker, base } of a key, or null for anything else (cached: the set of keys is finite) */
export function parsePartKey(key) {
  if (typeof key !== 'string') return null;
  let info = parsed.get(key);
  if (info !== undefined) return info;
  info = null;
  const parts = key.split(KEY_SEPARATOR);
  if (parts.length === 3 && parts[0] && PART_KINDS.includes(parts[1]) && parts[2]) {
    const at = parts[2].indexOf(MAKER_SEPARATOR);
    const race = at < 0 ? parts[2] : parts[2].slice(0, at);
    const maker = at < 0 ? null : parts[2].slice(at + 1) || null;
    if (race) {
      const r = race === NO_RACE ? null : race;
      info = Object.freeze({ key, set: parts[0], kind: parts[1], race: r, maker, base: maker ? partKey(parts[0], parts[1], r) : key });
    }
  }
  // [OL1-W6] only well-formed keys are cached: keys also come from peers' commands, junk must not grow the map
  if (info) parsed.set(key, info);
  return info;
}

/** Is the value a part key? */
export const isPartKey = (v) => parsePartKey(v) !== null;
/** Set id of a key (null = no key) */
export const setOfKey = (key) => parsePartKey(key)?.set ?? null;
/** Kind of a key ('legs' | 'torso' | 'arm', null = no key) */
export const kindOfKey = (key) => parsePartKey(key)?.kind ?? null;
/** Race of a key (race of the original for a fusion; null = none / no key) */
export const raceOfKey = (key) => parsePartKey(key)?.race ?? null;
/** Fusion maker of a key, null = native part / no key */
export const fusionMakerOfKey = (key) => parsePartKey(key)?.maker ?? null;
/** Is the key a fusion? */
export const isFusionKey = (key) => Boolean(parsePartKey(key)?.maker);
/** Fusion key of a native key built by `maker` */
export const fusionKey = (key, maker) => { const k = parsePartKey(key); return k ? partKey(k.set, k.kind, k.race, maker) : null; };
