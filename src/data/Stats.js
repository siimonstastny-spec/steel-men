// Steel Men – game stats: loading data/stats.json, resolving stats per model, composing mechs
import { setFromPath, ACCURACY, RESEARCH_A9, ARMS } from '../config.js';
import { MODEL_SUFFIXES, raceFromModelSuffix, fillModelRace } from './FactionIds.js'; // [FN1] model file suffix of a faction

const STATS_URL = './data/stats.json';
/** Damage types (stats.json damageTypes); exported read-only for code that walks armour per type (AI) */
export const DAMAGE_TYPES = Object.freeze(['physical', 'energy']);

/**
 * [FP1] Production categories of the race modifiers cost / buildTime: a modifier is a number (every category) or
 * { default, part, assembly, crew, vehicle, building } – a missing category takes `default`, a missing default is 1.
 * Aircraft are 'vehicle'; research has its own researchTime.
 */
export const PRODUCTION_CATEGORY = Object.freeze({
  part: 'part', assembly: 'assembly', crew: 'crew', vehicle: 'vehicle', building: 'building',
});
/** Key of the fallback entry of a per-category modifier object */
const CATEGORY_DEFAULT = 'default';

/** Mech slot -> part kind used in stats.json (left and right arm share one "arm" entry) */
export const SLOT_KIND = { legs: 'legs', torso: 'torso', leftArm: 'arm', rightArm: 'arm' };

let statsPromise = null;
let stats = null;

/** Loads stats.json once for the whole game */
export function loadStats(url = STATS_URL) {
  statsPromise ??= fetch(url)
    .then((res) => {
      if (!res.ok) throw new Error(`Stats ${url}: HTTP ${res.status}`);
      return res.json();
    })
    .then((data) => (stats = data));
  return statsPromise;
}

export function getStats() {
  if (!stats) throw new Error('Stats are not loaded yet – await loadStats() first');
  return stats;
}

// ---------- attack clips (animation, read by STEEL MEN: Crew too) ----------
// rules.combat.attackClipSet: part set -> set whose attack clips play instead (MechAnimator.attack). Entries:
//   SniperLaser -> GattlingGun: SniperLaser's own clips (anim118–123) swing the barrel ~55° inwards across the body at
//     the shot, so the rifle points at the mech's own chest; the GattlingGun clips (anim79/80) hold it straight forward.
//   RocketArm -> HomingMissile: [basic-m1] data-only set on the HomingMissile stand-in: its launch clips anim86 / anim87.
//   Remove an entry to go back to the set's own clips.
// rules.combat.attackClipSides: clip name -> arm ('left' | 'right') where AnimLibrary's motion measure is wrong (it sums
//   frame-to-frame motion; the HomingMissile launch clips move the body a lot and come out 'both'). [basic-m1]
// Both read nothing (no redirect / no override) while stats.json is not loaded; AnimLibrary loads it first.
const NO_MAP = Object.freeze({});
const combatMap = (key) => stats?.rules?.combat?.[key] ?? NO_MAP;

// [AN1-F7] Both keys were removed from data/stats.json (the MechRig animator uses rules.anim.rig): the getters below now
// always answer null; only the fallback kit (MechAnimator / AnimLibrary, GlbAttackFx.lacksOwnClip) still calls them.
/** Set whose attack clips a part set plays (rules.combat.attackClipSet), or null = its own */
export const attackClipSetOf = (set) => (Object.hasOwn(combatMap('attackClipSet'), set) ? combatMap('attackClipSet')[set] : null);

/** Arm override of a set attack clip (rules.combat.attackClipSides): 'left' | 'right' | null = measured */
export const attackClipSideOf = (clip) => (Object.hasOwn(combatMap('attackClipSides'), clip) ? combatMap('attackClipSides')[clip] : null);

// ---------- melee hit type (simulation, [AN1-F1]) ----------
/**
 * How a melee blow lands (weapons[].hitType, Combat.resolveMelee): 'single' = the target only, 'sweep' / 'sweepWide' =
 * every enemy in an arc in front, 'sweepNarrow' = weak arc: only a unit right next to the target (rules.combat.sweep
 * narrowArc / narrowReach – small vehicles side by side, never a second mech), 'slam' = shock wave (splashRadius)
 * around the target. Data only – never the clip that is played (before AN1 it came from the clip name, rules.combat.attackClips).
 */
export const HIT_TYPES = Object.freeze(['single', 'sweep', 'sweepWide', 'sweepNarrow', 'slam']);
/** Hit type of a weapon without (or with an unknown) `hitType` */
export const DEFAULT_HIT_TYPE = HIT_TYPES[0];

/** A weapon over defaults.weapon, with a valid hitType */
function resolveWeapon(w) {
  const weapon = deepMerge(getStats().defaults.weapon, w);
  if (!HIT_TYPES.includes(weapon.hitType)) {
    if (weapon.hitType !== undefined) console.warn(`[Stats] Unknown weapon hitType "${weapon.hitType}" (${weapon.id}), using ${DEFAULT_HIT_TYPE}`);
    weapon.hitType = DEFAULT_HIT_TYPE;
  }
  return weapon;
}

/**
 * [AN1-HT] Hit type per melee attack variant: rules.anim.meleeHitTypes.<family> (same order as config ANIM_V2.melee
 * <family>), family = the part's rig.melee (part stats rig wins, else rules.anim.rig.<set>.<kind>). Invalid entries are
 * replaced by DEFAULT_HIT_TYPE in place (once, the data array is shared). null = no family list → weapon hitType.
 */
function variantHitTypesOf(part) {
  const anim = getStats().rules?.anim;
  const family = part.rig?.melee ?? anim?.rig?.[part.set]?.[part.kind]?.melee;
  const list = family ? anim?.meleeHitTypes?.[family] : null;
  if (!Array.isArray(list) || !list.length) {
    if (family) console.warn(`[Stats] No rules.anim.meleeHitTypes.${family} (${part.set}), using weapon hitType`);
    return null;
  }
  for (let i = 0; i < list.length; i++) {
    if (!HIT_TYPES.includes(list[i])) {
      console.warn(`[Stats] Unknown hitType "${list[i]}" in rules.anim.meleeHitTypes.${family}[${i}], using ${DEFAULT_HIT_TYPE}`);
      list[i] = DEFAULT_HIT_TYPE;
    }
  }
  return list;
}

/** [AN1-HT] Melee weapons of a resolved part get `variantHitTypes` (null = the weapon's own hitType for every blow) */
function attachVariantHitTypes(part) {
  const weapons = part.weapons ?? [];
  let list;
  for (const w of weapons) {
    if (w.class !== 'melee') continue;
    if (list === undefined) list = variantHitTypesOf(part);
    w.variantHitTypes = list;
  }
  return part;
}

// ---------- races / factions ----------

/** Race keys in data order (stats.json → races) */
export function raceKeys() {
  return Object.keys(getStats().races ?? {});
}

/** Factions for the UI: { key, name, description, modifiers } – name falls back to the key */
export function raceList() {
  return Object.entries(getStats().races ?? {}).map(([key, r]) => ({
    key, name: r.name ?? key, description: r.description ?? '', descriptionKey: r.descriptionKey ?? '', modifiers: r.modifiers ?? {},
  }));
}

/** Display name of a race key (e.g. for unit names) */
export function raceName(race) {
  return getStats().races?.[race]?.name ?? race;
}

/** Exclusive groups used in races[*].exclusive (e.g. 'partSets', 'vehicles'), collected from the data */
function exclusiveKinds() {
  return [...new Set(Object.values(getStats().races ?? {}).flatMap((r) => Object.keys(r.exclusive ?? {})))];
}

/**
 * Empty per-player record of production unlocked from salvage research: { [kind]: Set<id> }.
 * Kinds come from races[*].exclusive, so a new group in the data needs no code change.
 */
export function createUnlocks() {
  return Object.fromEntries(exclusiveKinds().map((kind) => [kind, new Set()]));
}

/** Unlock id of one part kind of a set (salvage analysis and research unlock single kinds): 'Howitzer:torso' */
export const unlockId = (id, sub = null) => (sub ? `${id}${UNLOCK_SEPARATOR}${sub}` : id);
const UNLOCK_SEPARATOR = ':';

/** id -> Map(sub -> unlockId) – [K1 QA] canProduce hot path builds each 'Set:kind' string once, not per call */
const unlockKeys = new Map();

/** Same value as unlockId(id, sub), cached (no string allocation after the first call for a pair) */
export function unlockKey(id, sub = null) {
  if (!sub) return id;
  let bySub = unlockKeys.get(id);
  if (bySub === undefined) unlockKeys.set(id, (bySub = new Map()));
  let key = bySub.get(sub);
  if (key === undefined) bySub.set(sub, (key = unlockId(id, sub)));
  return key;
}

/** stats.json section holding the items of an exclusive group (where requiresResearch is read) */
const GROUP_DATA = { partSets: 'parts', vehicles: 'vehicles', structures: 'structures' };

/** Data entry of an item: parts[set][sub] for part sets, vehicles[id] / structures[id] otherwise */
function itemData(kind, id, sub) {
  const section = getStats()[GROUP_DATA[kind]]?.[id];
  return kind === 'partSets' ? section?.[sub] : section;
}

/** Research ids an item needs before it can be produced (stats.json requiresResearch, [] = free) */
export function researchNeeded(kind, id, sub = null) {
  return itemData(kind, id, sub)?.requiresResearch ?? [];
}

/**
 * [A15] Does a race's exclusive list of a group name this item? A part set may be listed whole ('Recon') or for one
 * part kind only ('Recon:torso', unlockId format), so one kind of a set can belong to one faction and the rest to all.
 * @param {object} raceData  stats.json races[race]
 */
export function exclusiveListed(raceData, kind, id, sub = null) {
  const list = raceData?.exclusive?.[kind];
  if (!list) return false;
  return list.includes(id) || (sub !== null && list.includes(unlockKey(id, sub)));
}

/**
 * May a race produce this item? The id must be exclusive to no race or to this race, and an item with
 * requiresResearch must be unlocked – or the player unlocked it (research or salvage analysis), which
 * opens both locks. One mechanism for research and loot.
 * @param {string} race      stats.json race key
 * @param {string} kind      exclusive group, e.g. 'partSets' | 'vehicles' | 'structures' | 'research'
 * @param {string} id        part set name or unit id, e.g. 'KatanaSword', 'gunTank'
 * @param {object} [unlocked] { [kind]: Set<id> | id[] } – see createUnlocks()
 * @param {string} [sub]     part kind ('legs' | 'torso' | 'arm') for part sets: unlocks may cover one kind only
 */
export function canProduce(race, kind, id, unlocked, sub = null) {
  return !scenarioDenies(kind, id, unlocked, sub) && contextAllows(kind, id, unlocked, sub, race) && ownedOrUnlocked(race, kind, id, unlocked, sub);
}

// ---------- [K1] scenario tech context (src/game/scenario/TechFilter.js) ----------

/** fn(team, kind, id, sub) -> boolean of the running mission, null = no mission (MP / skirmish: no extra checks) */
let scenarioAllows = null;
/** fn(unlocked) -> team owning that unlock record (-1 = unknown: not checked) */
let scenarioTeamOf = null;

/**
 * [K1] Campaign tech filter: canProduce / tierLocked (build menu, production, research, AI) also ask fn.
 * canProduce gets the team's unlock record, not the team – teamOf maps it back (TechFilter passes
 * world.research.unlocks.indexOf). A record of no team (menus, start loadouts) is never filtered. null clears it.
 * @param {((team: number, kind: string, id: string, sub: string|null) => boolean)|null} fn
 * @param {((unlocked: object) => number)|null} [teamOf]
 */
export function setScenarioContext(fn, teamOf = null) {
  scenarioAllows = typeof fn === 'function' ? fn : null;
  scenarioTeamOf = scenarioAllows && typeof teamOf === 'function' ? teamOf : null;
}

/** Does the running mission forbid this item for the team owning `unlocked`? (false without a mission) */
function scenarioDenies(kind, id, unlocked, sub) {
  if (scenarioAllows === null || scenarioTeamOf === null || !unlocked) return false;
  const team = scenarioTeamOf(unlocked);
  return team >= 0 && !scenarioAllows(team, kind, id, sub);
}

/** canProduce without the match context: faction exclusivity and requiresResearch (or an unlock opening both) */
function ownedOrUnlocked(race, kind, id, unlocked, sub) {
  const extra = unlocked?.[kind];
  const has = (key) => Boolean(extra && (extra instanceof Set ? extra.has(key) : extra.includes(key)));
  const isUnlocked = has(id) || (sub !== null && has(unlockKey(id, sub)));
  if (researchNeeded(kind, id, sub).length && !isUnlocked) return false;
  const races = getStats().races ?? {};
  const owners = Object.keys(races).filter((key) => exclusiveListed(races[key], kind, id, sub));
  return owners.length === 0 || owners.includes(race) || isUnlocked;
}

// ---------- [A15] research tier per faction ----------

/** T1: parts / vehicles of this tier (or without requiresTier) are open from the start, no research facility needed */
export const BASE_TIER = 1;

/**
 * [A15] Research tier an item needs for a race. stats requiresTier (parts.<set>.<kind>, vehicles.<id>) is a number
 * (same for every race) or { "<race>": n } (a race missing in the object = BASE_TIER). No field = BASE_TIER.
 * Pure function of the data; canProduce (contextAllows) and the production UI's "requires tier N" reason use it.
 */
export function tierFor(raw, race) {
  if (raw === null || raw === undefined) return BASE_TIER;
  if (typeof raw === 'number') return raw;
  return raw[race] ?? BASE_TIER;
}

/** [A15] Tier of an item of an exclusive group for a race (tierFor of its stats requiresTier); BASE_TIER when unknown */
export function itemTier(kind, id, race, sub = null) {
  return tierFor(rawItem(kind, id, sub)?.requiresTier, race);
}

/**
 * [A15] UI reason "requires tier N": the tier an item still needs when only its research tier blocks it (the race owns
 * it, research / unlock done, superweapons allowed), else 0. Same rules as canProduce; outside a match always 0.
 */
export function tierLocked(race, kind, id, unlocked, sub = null) {
  if (!researchContext || !unlocked || !RESEARCH_A9.tierCheckedGroups.includes(kind)) return 0;
  if (scenarioDenies(kind, id, unlocked, sub)) return 0; // [K1] not in the mission's tech: no "requires tier N" hint
  const raw = rawItem(kind, id, sub);
  if (!raw || (isSuperweaponItem(raw) && !researchContext.superweaponsEnabled())) return 0;
  const tier = kind === PART_GROUP_KIND ? partTier(raw, race, id, sub) : tierFor(raw.requiresTier, race); // [V2R-W3] fusions: fusion tier
  if (tier <= BASE_TIER || researchContext.tierOf(unlocked) >= tier) return 0;
  return ownedOrUnlocked(race, kind, id, unlocked, sub) ? tier : 0;
}

// ---------- [A9] research context: open tier per team, match option "superweapons" ----------

/**
 * Set by the running match's Research (src/game/Research.js): { tierOf(unlocked) -> open tier of the team owning that
 * unlock record (Infinity = unknown), superweaponsEnabled() -> bool }. null (menus, no match) = no extra checks.
 */
let researchContext = null;

export function setResearchContext(ctx) { researchContext = ctx ?? null; }

/** Raw stats entry of an item of an exclusive group ('research' reads stats.research) */
function rawItem(kind, id, sub) {
  return kind === 'research' ? getStats().research?.[id] : itemData(kind, id, sub);
}

/** Is the item a superweapon / superweapon program (RESEARCH_A9.superweaponFlags)? */
export function isSuperweaponItem(raw) {
  return Boolean(raw) && RESEARCH_A9.superweaponFlags.some((f) => raw[f]);
}

/** [A9-F3] Superweapon buildings one team may have in total, of any id (stats.json rules.superweapons.maxPerTeam) */
export function superweaponLimit() {
  return getStats().rules?.superweapons?.maxPerTeam ?? 1;
}

/**
 * [A9] Checks of the running match: superweapon items are not available while the option is off; groups in
 * RESEARCH_A9.tierCheckedGroups also need their stats requiresTier open (structures check it in buildCommands /
 * BuildMenu, which show the reason instead of hiding the building). [A15] The tier is per race (tierFor); BASE_TIER
 * needs nothing.
 */
function contextAllows(kind, id, unlocked, sub, race) {
  if (!researchContext) return true;
  const raw = rawItem(kind, id, sub);
  if (!raw) return true;
  if (isSuperweaponItem(raw) && !researchContext.superweaponsEnabled()) return false;
  if (!unlocked || !RESEARCH_A9.tierCheckedGroups.includes(kind)) return true;
  const tier = kind === PART_GROUP_KIND ? partTier(raw, race, id, sub) : tierFor(raw.requiresTier, race); // [V2R-W3] fusions: fusion tier
  return tier <= BASE_TIER || researchContext.tierOf(unlocked) >= tier;
}

// ---------- [A9] part sets without own GLB models (stand-in models until a procedural part is registered) ----------

/** Virtual catalog path -> stand-in GLB path (filled by withDataParts) */
const modelAliases = new Map();

/**
 * Adds catalog entries for part sets that exist only in stats.json: one entry per model, with a virtual path of the
 * new set ('RobotPartsKatanaSword/LeftKatanaSwordArmX_Skel.glb' -> 'RobotPartsIonKatana/LeftIonKatanaArmX_Skel.glb'),
 * so setFromPath / raceFromPath / stockKey work unchanged. The model comes from
 *   • parts[set][kind].standInSet – every catalog entry of that (still existing) set in the slot, or
 *   • [A15] parts[set][kind].standInModel – a GLB path template relative to models/ ({side} = ARMS.sidePrefix of the
 *     arm slot, '' for legs / torso; {race} = every race with its own models, i.e. without modelRace). The model is
 *     display only (the simulation body comes from the data), so a hand-made GLB replaces it by editing this path.
 * A set that has its own models in the catalog is left alone. Call before withModelRaceParts. Returns a new catalog;
 * the input is untouched.
 */
export function withDataParts(catalog) {
  const parts = getStats().parts ?? {};
  const modelRaces = raceKeys().filter((r) => !modelRaceOf(r));
  const out = {};
  for (const [slot, list] of Object.entries(catalog ?? {})) {
    if (!Array.isArray(list)) { out[slot] = list; continue; }
    const kind = SLOT_KIND[slot];
    const extra = [];
    for (const [set, kinds] of Object.entries(parts)) {
      const def = kinds?.[kind];
      if (!def || list.some((p) => p.set === set)) continue;
      if (def.standInModel) {
        addModelEntries(extra, set, slot, def.standInModel, modelRaces);
        continue;
      }
      const standIn = def.standInSet;
      if (!standIn) continue;
      const dir = `${PART_DIR_PREFIX}${standIn}`;
      for (const p of list) {
        const [pathDir, file] = p.path.split('/');
        if (p.set !== standIn || pathDir !== dir || !file) continue;
        const path = `${PART_DIR_PREFIX}${set}/${file.replace(standIn, set)}`;
        modelAliases.set(path, p.path);
        extra.push({ ...p, path, set });
      }
    }
    out[slot] = [...list, ...extra];
  }
  return out;
}
const PART_DIR_PREFIX = 'RobotParts';

/** [A15] Catalog entries of a standInModel template: one per race with its own models; virtual path -> real GLB */
function addModelEntries(extra, set, slot, template, races) {
  const side = ARMS.sidePrefix[slot] ?? '';
  for (const race of races) {
    const real = fillModelRace(template.replaceAll('{side}', side), race); // [FN1] {race} = model suffix
    const [dir, file] = real.split('/');
    if (!file) continue;
    const modelSet = dir.startsWith(PART_DIR_PREFIX) ? dir.slice(PART_DIR_PREFIX.length) : '';
    const path = `${PART_DIR_PREFIX}${set}/${modelSet ? file.replace(modelSet, set) : `${set}${file}`}`;
    modelAliases.set(path, real);
    extra.push({ path, set, race, sockets: [] });
  }
}

/** [A15] Part of a data-only set (stats standInSet / standInModel: no own catalog models; drawn procedurally) */
export const isDataOnlyPart = (stats) => Boolean(stats?.standInSet || stats?.standInModel);

/** GLB to load for a part model path: the stand-in model of a stats-only set, else the path itself */
export function partModelPath(path) {
  const base = parseFusionPath(path)?.base ?? path; // [V2R-W3] a fusion loads the model of its original part
  return modelAliases.get(base) ?? base;
}

// ---------- [V2R-W3] fusion parts (stats.json fusion.merges, blender/v2/FUSION-V2.md §9) ----------
// A fusion = a part kind of a foreign set built by a faction (the maker) after its salvage analysis. It is its own
// catalog entry with a virtual model path 'RobotParts<Set>/fusion-<maker>-<source>/<file of the original model>', so
// the stock, loadouts, commands, swaps and wrecks carry the maker in the path they already use (no new command fields).
// The path decides: partStats(path) of a fusion path applies parts.<set>.<kind>.fusions.<maker> and the maker's race
// modifiers; MechPart.fusionMaker reads stats.fusionMaker. A captured part keeps its own (native) path: it never turns
// into a fusion, only parts made after the analysis are fusions.

/** Path segment marking a fusion model path, followed by '<maker>-<source>' */
const FUSION_DIR = 'fusion-';
/** Exclusive group of robot part sets (races[*].exclusive.partSets) */
const PART_GROUP_KIND = 'partSets';
const FUSION_SEPARATOR = '-';
/** Fusion path -> { base, maker, source } | null (cached: the set of paths is finite, no parsing per call) */
const fusionPaths = new Map();

/** Virtual model path of a fusion of an original model path (base) built by `maker`; `source` = race of the original */
export function fusionPath(base, maker, source) {
  const i = base.indexOf('/');
  return `${base.slice(0, i)}/${FUSION_DIR}${maker}${FUSION_SEPARATOR}${source}${base.slice(i)}`;
}

/** { base, maker, source } of a fusion model path, or null for any other path */
export function parseFusionPath(path) {
  if (typeof path !== 'string') return null;
  let info = fusionPaths.get(path);
  if (info !== undefined) return info;
  info = null;
  const parts = path.split('/');
  if (parts.length === 3 && parts[1].startsWith(FUSION_DIR)) {
    const [maker, source] = parts[1].slice(FUSION_DIR.length).split(FUSION_SEPARATOR);
    if (maker && source) info = Object.freeze({ base: `${parts[0]}/${parts[2]}`, maker, source });
  }
  fusionPaths.set(path, info);
  return info;
}

/** Fusion maker of a model path (race id), or null when the path is not a fusion */
export const fusionMakerOf = (path) => parseFusionPath(path)?.maker ?? null;

let mergeData = null;  // fusion.merges the index was built from
let mergeIndex = null; // set -> kind -> merge entry

/** Merge group of a part kind of a set (stats.json fusion.merges, `slot` = part kind), or null = the set alone */
export function fusionMerge(set, kind) {
  const merges = getStats().fusion?.merges ?? null;
  if (merges !== mergeData || !mergeIndex) {
    mergeData = merges;
    mergeIndex = new Map();
    for (const m of merges ?? []) {
      for (const s of m.sets ?? []) {
        if (!mergeIndex.has(s)) mergeIndex.set(s, new Map());
        mergeIndex.get(s).set(m.slot, m);
      }
    }
  }
  return mergeIndex.get(set)?.get(kind) ?? null;
}

/** Name (part set) of the fusion a salvage analysis of this part kind yields: the merge group's name, else the set */
export const fusionName = (set, kind) => fusionMerge(set, kind)?.name ?? set;

/** Does the race own this part kind natively? (exclusive to no race, or listed for this race) */
export function raceOwnsPart(race, set, kind) {
  const races = getStats().races ?? {};
  let listed = false;
  for (const key in races) {
    if (!exclusiveListed(races[key], PART_GROUP_KIND, set, kind)) continue;
    if (key === race) return true;
    listed = true;
  }
  return !listed;
}

/** Does the race own any set of the part kind's merge group? Then it has it already: no analysis, no fusion */
export function raceHasPartGroup(race, set, kind) {
  const sets = fusionMerge(set, kind)?.sets;
  if (!sets) return raceOwnsPart(race, set, kind);
  for (let i = 0; i < sets.length; i++) if (raceOwnsPart(race, sets[i], kind)) return true;
  return false;
}

/**
 * Research tier of a fusion: the merge group's `tier`, else the tier of the named part for its owners (the highest one
 * when several races own it). Production of the fusion needs that tier open (canProduce / tierLocked).
 */
export function fusionTier(name, kind) {
  const merge = fusionMerge(name, kind);
  if (Number.isFinite(merge?.tier)) return merge.tier;
  const s = getStats();
  const raw = s.parts?.[name]?.[kind];
  let tier = BASE_TIER;
  for (const key in s.races ?? {}) {
    if (exclusiveListed(s.races[key], PART_GROUP_KIND, name, kind)) tier = Math.max(tier, tierFor(raw?.requiresTier, key));
  }
  return tier;
}

/** Tier a part kind needs for a race: its own tier when the race owns it, else the fusion tier */
function partTier(raw, race, id, sub) {
  return race && sub && !raceOwnsPart(race, id, sub) ? fusionTier(id, sub) : tierFor(raw.requiresTier, race);
}

/**
 * Adds fusion entries to the part catalog: for every part kind owned by some races (exclusive) and every race owning no
 * set of its merge group, one entry per slot { path: fusionPath, set: fusion name, race: source race, fusionMaker,
 * fusionSource } copied from the original model (merge `source` race, else an owner of the named set). Call after
 * withModelRaceParts; returns a new catalog, the input is untouched. Entries come after the native ones, so lookups
 * by set and race still find the native model first.
 */
export function withFusionParts(catalog) {
  const s = getStats();
  const races = raceKeys();
  const out = {};
  for (const [slot, list] of Object.entries(catalog ?? {})) {
    const kind = SLOT_KIND[slot];
    if (!Array.isArray(list) || !kind) { out[slot] = list; continue; }
    const extra = [];
    for (const [name, kinds] of Object.entries(s.parts ?? {})) {
      const raw = kinds?.[kind];
      if (!raw || raw.buildable === false || fusionName(name, kind) !== name) continue;
      const owners = races.filter((r) => exclusiveListed(s.races[r], PART_GROUP_KIND, name, kind));
      if (!owners.length) continue; // a common part: every faction makes it natively
      const source = fusionMerge(name, kind)?.source;
      const base = list.find((p) => p.set === name && source && p.race === source)
        ?? list.find((p) => p.set === name && owners.includes(p.race));
      if (!base) continue;
      for (const maker of races) {
        if (raceHasPartGroup(maker, name, kind)) continue;
        extra.push({ ...base, path: fusionPath(base.path, maker, base.race), set: name, fusionMaker: maker, fusionSource: base.race });
      }
    }
    out[slot] = [...list, ...extra];
  }
  return out;
}

// ---------- research effects (per team) ----------

/** team -> effects of all its completed research (Research.js sets them) */
const teamEffects = new Map();

/** Replaces the effects of a team's completed research; stats resolved afterwards include them */
export function setResearchEffects(team, effects) {
  teamEffects.set(team, effects.filter((e) => !e.pending));
}

const effectsOf = (team, type) => (team === null || team === undefined ? [] : (teamEffects.get(team) ?? []).filter((e) => e.type === type));

/**
 * Value of stats.json rules at a dotted path for a team, with its research 'rule' effects:
 * (base + Σ add) × Π mul, e.g. teamRule(0, 'repair.fieldRate')
 */
export function teamRule(team, path) {
  const base = getPath(getStats().rules, path);
  if (typeof base !== 'number') return base;
  return combine(base, effectsOf(team, 'rule').filter((e) => e.path === path));
}

/** Race multiplier of research time (races[*].modifiers.researchTime, 1 when missing) */
export function researchTimeFactor(race) {
  return getStats().races?.[race]?.modifiers?.researchTime ?? 1;
}

/**
 * [FP1] Value of a per-category modifier (cost / buildTime): a number applies to every category, an object
 * { default, <category> } gives the category's entry, else its default, else 1. Missing modifier = 1.
 */
export function categoryFactor(mod, category = null) {
  if (typeof mod === 'number') return mod;
  if (!mod || typeof mod !== 'object') return 1;
  const v = category ? mod[category] : undefined;
  return typeof v === 'number' ? v : (typeof mod[CATEGORY_DEFAULT] === 'number' ? mod[CATEGORY_DEFAULT] : 1);
}

/**
 * [FP1] Race multiplier of cost or build time ('cost' | 'buildTime') for a production category (PRODUCTION_CATEGORY),
 * from races[*].modifiers – 1 when missing. Used by the AI (how many production lines a race needs, cost limits).
 */
export function raceFactor(race, key, category = null) {
  return categoryFactor(getStats().races?.[race]?.modifiers?.[key], category);
}

/** 'RobotPartsBasic/BasicLegsY_Skel.glb' -> 'mars' ([FN1] model suffix -> faction id); models without a race suffix -> null */
export function raceFromPath(path) {
  const base = path.split('/').pop().replace(/\.glb$/i, '').replace(/_?(Skel|Anim)$/, '');
  // Longest suffix first (MODEL_SUFFIXES), so a suffix that ends with another one still wins
  const suffix = MODEL_SUFFIXES.find((s) => base.endsWith(s));
  return suffix ? raceFromModelSuffix(suffix) : null;
}

/** Race whose models a faction borrows (stats.json races[race].modelRace), or null when it has its own */
export const modelRaceOf = (race) => getStats().races?.[race]?.modelRace ?? null;

/**
 * Faction a part belongs to: the race in its model name – except that a faction using stand-in models
 * (races[owner].modelRace === that race) owns parts with these models, so its modifiers apply.
 */
function partRace(path, ownerRace) {
  const pathRace = raceFromPath(path);
  if (pathRace && ownerRace && ownerRace !== pathRace && modelRaceOf(ownerRace) === pathRace) return ownerRace;
  return pathRace ?? ownerRace;
}

/**
 * Adds, for every faction with a modelRace, catalog entries { path, set, race: faction } copied from its model
 * race (the model stays, ownership and modifiers are the faction's). Returns a new catalog; the input is untouched.
 */
export function withModelRaceParts(catalog) {
  const races = getStats().races ?? {};
  const out = {};
  for (const [slot, list] of Object.entries(catalog ?? {})) {
    if (!Array.isArray(list)) { out[slot] = list; continue; }
    const extra = [];
    for (const [key, r] of Object.entries(races)) {
      if (!r.modelRace) continue;
      for (const p of list) if (p.race === r.modelRace) extra.push({ ...p, race: key });
    }
    out[slot] = [...list, ...extra];
  }
  return out;
}

// ---------- parts ----------

/**
 * Final stats of one robot part model: defaults <- parts[set][kind] <- race modifiers <- overrides[path]
 * @param {string} path  model path relative to models/, e.g. 'RobotPartsAxe/LeftAxeArmX_Skel.glb'
 * @param {string} slot  'legs' | 'torso' | 'leftArm' | 'rightArm'
 * @param {string} [ownerRace]  faction producing the part – used for models without a race suffix (e.g. Frame)
 * @param {number} [team]       owner team – its completed research applies last (none without a team)
 * @param {string} [fusionMaker] [AB1-W3] race that built this part as a fusion – its `fusions.<maker>` variant applies
 *                               and its race modifiers instead of the model race's; [V2R-W3] a fusion path
 *                               (parseFusionPath) gives it by itself. null = the native `byRace.<race>` variant, if any
 */
export function partStats(path, slot, ownerRace = null, team = null, fusionMaker = null) {
  const s = getStats();
  const set = setFromPath(path);
  const kind = SLOT_KIND[slot];
  // [V2R-W3] a fusion path carries its maker and the race of the original model; the maker's race modifiers apply
  const fusion = parseFusionPath(path);
  const maker = fusionMaker ?? fusion?.maker ?? null;
  const race = fusion ? fusion.source : partRace(path, ownerRace);
  const raw = s.parts[set]?.[kind];
  if (!raw) console.warn(`[Stats] No stats for parts.${set}.${kind} (${path}), using defaults`);

  const part = deepMerge(s.defaults.part, partVariant(raw, race, maker));
  part.set = set;
  part.kind = kind;
  part.path = path;
  part.race = race;
  part.fusionMaker = maker; // [V2R-W3] null = a native part (MechPart.fusionMaker)
  if (kind === 'legs') {
    part.mobility = deepMerge(s.defaults.mobility, part.mobility ?? {});
    // [R2] speed = base (defaults.mobility.moveSpeed) × the legs' own part modifier; the owner's race applies in composeMech
    part.mobility.moveSpeed *= part.mobility.speedModifier ?? 1;
  }
  part.weapons = part.weapons.map(resolveWeapon); // [AN1-F1] + hitType

  // [R2] mobility race modifiers belong to the mech's owner (composeMech), not to the faction that made the part
  applyRaceModifiers(part, s.races?.[maker ?? race]?.modifiers, { mobility: false, category: PRODUCTION_CATEGORY.part }); // [V2R-W3] a fusion: its maker's
  const resolved = applyOverride(part, s.overrides?.[path]);
  // Global mech balance vs vehicles / structures (rules.mechModifiers: cost, buildTime, hp, armor) – after faction and overrides
  applyRaceModifiers(resolved, s.rules.mechModifiers, { mobility: false });
  return attachVariantHitTypes(applyResearch(resolved, 'part', team)); // [AN1-HT] hit type per melee variant
}

/**
 * Combined stats of a mech from its current parts.
 * @param {object} parts     { legs, torso, leftArm?, rightArm? } – resolved part stats (missing arm = absent)
 * @param {object} [bonuses] experience bonuses of the crew operating the mech (see rankFor)
 * @param {string} [ownerRace] [R2] race of the mech's owner – its moveSpeed / turnSpeed / acceleration modifiers apply
 *                             to the mech's mobility (captured legs move with the new owner's race); null = legs' race
 */
export function composeMech(parts, bonuses = {}, ownerRace = null) {
  const s = getStats();
  const list = Object.values(parts).filter(Boolean);
  const legs = parts.legs;

  const carriedMass = sum(list.filter((p) => p.kind !== 'legs'), (p) => p.mass);
  const loadCapacity = legs?.loadCapacity ?? 0;
  const overloaded = carriedMass > loadCapacity;
  const loadFactor = overloaded
    ? Math.max(s.rules.overload.minSpeedFactor, loadCapacity / carriedMass)
    : 1;

  const base = legs?.mobility ?? s.defaults.mobility;
  // [A16] a torso may carry a speed bonus (parts.<set>.torso.mobility.speedModifier, default 1): multiplies the final
  // speed, applied after the overload factor (the overload floor rules.overload.minSpeedFactor limits loadFactor alone)
  const torsoSpeed = parts.torso?.mobility?.speedModifier ?? 1;
  const mobility = {
    ...base,
    moveSpeed: base.moveSpeed * loadFactor * torsoSpeed,
    acceleration: base.acceleration * loadFactor,
  };
  // [R2] base × legs' part modifier (partStats) × owner's race modifier
  applyRaceMobility(mobility, s.races?.[ownerRace ?? legs?.race]?.modifiers);

  // Deep copies – bonuses below modify them and must not leak back into the part stats
  const abilities = list.flatMap((p) => p.abilities.map((a) => ({ ...structuredClone(a), source: p.kind })));
  const weapons = list.flatMap((p) => p.weapons.map((w) => applyDamageBonuses({ ...structuredClone(w), source: p.kind }, abilities)));
  applyExperience({ mobility, weapons, abilities }, bonuses);

  // Assembly belongs to the faction of the chassis (legs, else torso); parts already carry their own modifiers
  const race = legs?.race ?? parts.torso?.race ?? null;
  const assembly = mechAssemblyStats(race);

  return {
    race,
    cost: sumCost([assembly.cost, ...list.map((p) => p.cost)]),
    buildTime: assembly.buildTime + sum(list, (p) => p.buildTime),
    supply: s.rules.mechSupply,
    hp: sum(list, (p) => p.hp),
    mass: carriedMass + (legs?.mass ?? 0),
    carriedMass,
    loadCapacity,
    overloaded,
    mobility,
    sightRange: Math.max(0, ...list.map((p) => p.sightRange)),
    weapons,
    abilities,
    dps: sum(weapons, weaponDps),
    evasion: bonuses.evasion ?? 0,
    bonuses,
    requires: [...new Set(list.flatMap((p) => p.requires))],
    buildable: list.every((p) => p.buildable),
  };
}

/** Cost and time of assembling a mech from finished parts (rules.mechAssembly with the race and global mech modifiers) */
export function mechAssemblyStats(race) {
  const s = getStats();
  const assembly = { cost: structuredClone(s.rules.mechAssembly.cost), buildTime: s.rules.mechAssembly.buildTime };
  applyRaceModifiers(assembly, s.races?.[race]?.modifiers, { category: PRODUCTION_CATEGORY.assembly });
  const m = s.rules.mechModifiers;
  if (m) applyRaceModifiers(assembly, { cost: m.cost, buildTime: m.buildTime });
  return assembly;
}

/**
 * Mech stats straight from a loadout of model paths (assembly preview before anything is built)
 * @param {string} [ownerRace]  producing faction, applied to parts without a race in their model name
 */
export function mechStatsFromLoadout(loadout, ownerRace = null, team = null) {
  // An empty slot (null path, e.g. a mech assembled without an arm) is a missing part
  const parts = Object.fromEntries(Object.entries(loadout).filter(([, path]) => path)
    .map(([slot, path]) => [slot, partStats(path, slot, ownerRace, team)]));
  return composeMech(parts, {}, ownerRace);
}

// ---------- vehicles / structures ----------

/**
 * Final stats of a vehicle or structure for a race.
 * @param {'vehicles'|'structures'} group
 * @param {string} id   e.g. 'gunTank', 'outpost'
 * @param {number} [team]  owner team – its completed research applies last
 */
export function unitStats(group, id, race, team = null) {
  const s = getStats();
  const raw = s[group]?.[id];
  if (!raw) throw new Error(`[Stats] Unknown ${group}.${id}`);
  return applyResearch(resolveUnit(raw, id, race, PRODUCTION_OF_GROUP[group] ?? null), UNIT_CATEGORY[group] ?? group, team);
}

/** Research target category of a stats.json unit group */
const UNIT_CATEGORY = { vehicles: 'vehicle', structures: 'structure' };
/** [FP1] Production category (race cost / buildTime) of a stats.json unit group – aircraft are vehicles */
const PRODUCTION_OF_GROUP = { vehicles: PRODUCTION_CATEGORY.vehicle, structures: PRODUCTION_CATEGORY.building };

/**
 * Final stats of a crew squad for a race (races without their own crew model use the first available one).
 * Per-member values (costPerMember, hpPerMember, supplyPerMember) are multiplied by squadSize,
 * so changing squadSize rebalances the whole squad. Result: memberHp + hp/cost/supply for the squad.
 */
export function crewStats(race, team = null) {
  const raw = structuredClone(getStats().crew);
  raw.hp = raw.hpPerMember;       // race modifiers work on hp / cost
  raw.cost = raw.costPerMember;
  const crew = resolveUnit(raw, 'crew', race, PRODUCTION_CATEGORY.crew);
  const n = crew.squadSize;
  crew.memberHp = crew.hp;
  crew.memberCost = crew.cost;
  crew.hp = crew.memberHp * n;
  crew.cost = Object.fromEntries(Object.entries(crew.memberCost).map(([r, v]) => [r, v * n]));
  crew.supply = crew.supplyPerMember * n;
  return applyResearch(crew, 'crew', team);
}

// ---------- experience ----------

/**
 * Rank reached with the given XP.
 * @returns {{ index, id, name, xp, bonuses, next }}  next = XP needed for the next rank (null at max)
 */
export function rankFor(xp) {
  const ranks = getStats().experience.ranks;
  let index = 0;
  for (let i = 0; i < ranks.length; i++) if (xp >= ranks[i].xp) index = i;
  return { index, ...ranks[index], next: ranks[index + 1]?.xp ?? null };
}

/**
 * Applies experience bonuses (fractions, 0.1 = +10 %) in place.
 * HP and armor are hardware and never change with experience.
 */
export function applyExperience({ mobility, weapons = [], abilities = [] }, b = {}) {
  if (mobility) {
    mobility.moveSpeed *= 1 + (b.moveSpeed ?? 0);
    mobility.acceleration *= 1 + (b.acceleration ?? 0);
    mobility.turnSpeed *= 1 + (b.turnSpeed ?? 0);
  }
  const speed = 1 + (b.attackSpeed ?? 0);
  for (const w of weapons) {
    for (const t of DAMAGE_TYPES) w.damage[t] = (w.damage[t] ?? 0) * (1 + (b.damage ?? 0));
    w.attackTime /= speed;
    w.cooldown /= speed;
    w.accuracy = Math.min(1, w.accuracy + (b.accuracy ?? 0));
  }
  for (const a of abilities) if (a.cooldown) a.cooldown *= 1 - (b.abilityCooldown ?? 0);
}

// ---------- internal ----------

/**
 * [AB1-W3] Raw part data with its variant merged in: `fusions.<fusionMaker>` for a fusion, else `byRace.<race>` (or of the
 * race's modelRace) – the same shape as resolveUnit's byRace. deepMerge replaces arrays whole, so a variant's `weapons`
 * list replaces the part's list (defaults.weapon is merged into each weapon afterwards, in partStats). The variant keys
 * themselves are dropped from the result.
 */
function partVariant(raw, race, fusionMaker) {
  if (!raw) return {};
  const s = getStats();
  const variant = fusionMaker
    ? raw.fusions?.[fusionMaker]
    : raw.byRace?.[race] ?? raw.byRace?.[s.races?.[race]?.modelRace];
  if (!raw.byRace && !raw.fusions) return raw;
  const out = variant ? deepMerge(raw, variant) : { ...raw };
  delete out.byRace;
  delete out.fusions;
  return out;
}

function resolveUnit(raw, id, race, category = null) {
  const s = getStats();
  const unit = structuredClone(raw);
  const variant = raw.byRace?.[race] ?? raw.byRace?.[s.races?.[race]?.modelRace]; // [A9-F2] per-race field overrides (aaTurret weapons)
  if (variant) Object.assign(unit, structuredClone(variant));
  delete unit.byRace;
  unit.id = id;
  unit.race = race;
  // Model of the race: its own when the unit lists it, else the race's modelRace (stand-in models), else the first listed one
  const own = s.races?.[race]?.modelRace;
  const modelRace = raw.races
    ? (raw.races.includes(race) ? race : (raw.races.includes(own) ? own : raw.races[0]))
    : (own ?? race);
  // No race at all (e.g. an empty seat): the model path would contain "null" -> model is null, loaders skip it
  const raceKey = modelRace ?? race;
  unit.model = raceKey == null && raw.model.includes('{race}') ? null : fillModelRace(raw.model, raceKey); // [FN1] suffix
  if (unit.mobility) unit.mobility = deepMerge(s.defaults.mobility, unit.mobility);
  unit.weapons = (unit.weapons ?? []).map(resolveWeapon); // [AN1-F1] + hitType
  unit.abilities ??= [];
  applyRaceModifiers(unit, s.races?.[race]?.modifiers, { category });
  return applyOverride(unit, s.overrides?.[unit.model]);
}

// ---------- combat math ----------

/**
 * Damage left after armor, per damage type and in total.
 * Each type is reduced separately: taken = damage * scale / (scale + armor) * damageTaken[type]
 * [FP1] armor.damageTaken { <type>: factor } (race modifier damageTaken, written by applyRaceModifiers) multiplies the
 * damage left after armour; a missing type = 1. Callers pass stats.armor as before.
 * @param {number|object} damage  number = pure physical, or { physical, energy }
 */
export function applyArmor(damage, armor = {}) {
  const scale = stats?.rules.armorScale ?? 100;
  const dmg = typeof damage === 'number' ? { physical: damage } : damage;
  const taken = armor.damageTaken;
  const out = { total: 0 };
  for (const type of DAMAGE_TYPES) {
    const raw = dmg[type] ?? 0;
    const value = raw > 0 ? (raw * scale) / (scale + Math.max(0, armor[type] ?? 0)) * (taken?.[type] ?? 1) : 0;
    out[type] = value;
    out.total += value;
  }
  return out;
}

/**
 * [F2] Accuracy profile of a weapon, derived only from rules.combat.accuracy and the weapon data (mirrors
 * Combat.hitChance without target evasion / movement): near / far = hit chance at point blank / at max range,
 * avg = mean over distances 0…range (share `o` of the range at full accuracy, then a linear fall to the long factor).
 * @returns {{ melee: boolean, homing: boolean, near: number, far: number, avg: number, movingPenalty: number }}
 */
export function accuracyProfile(w) {
  const a = stats?.rules?.combat?.accuracy;
  const base = w.accuracy ?? 1;
  if (!a || !ACCURACY.enabled) return { melee: false, homing: false, near: base, far: base, avg: base, movingPenalty: 0 };
  if (w.class === 'melee') {
    const v = base * a.meleeAccuracyFactor;
    return { melee: true, homing: false, near: v, far: v, avg: v, movingPenalty: 0 };
  }
  const o = w.accuracyOptimalRange ?? a.optimalRangeFactor;
  const longFactor = w.accuracyLongFactor ?? a.longRangeFactor;
  const homing = !!(w.homing && a.homingIgnoresMoving);
  const rangeAvg = o + (1 - o) * (1 + longFactor) / 2;
  return {
    melee: false, homing, near: base, far: base * longFactor, avg: base * rangeAvg,
    movingPenalty: w.projectileSpeed > 0 && !homing ? a.movingPenalty : 0,
  };
}

/** Average damage per second of a weapon (no armor); hit chance is the average over distance (accuracyProfile.avg) */
export function weaponDps(w) {
  const perHit = sum(DAMAGE_TYPES, (t) => w.damage[t] ?? 0);
  return (perHit * w.burst * accuracyProfile(w).avg) / (w.attackTime + w.cooldown);
}

// ---------- helpers ----------

// Race modifiers are multipliers: hp, armor, moveSpeed, turnSpeed, acceleration, damage, cost, buildTime,
// [FP1] damageTaken { <damage type>: factor } (after armour, stored as armor.damageTaken – see applyArmor).
// cost / buildTime may be per production category (categoryFactor); `category` = what the target is (part, assembly,
// crew, vehicle, building), null = the modifier's default.
// { mobility: false } = skip moveSpeed / turnSpeed / acceleration ([R2] mech legs: the owner's race applies them)
function applyRaceModifiers(target, mod, { mobility = true, category = null } = {}) {
  if (!mod) return;
  if (mod.hp) target.hp = Math.round(target.hp * mod.hp);
  if (mod.armor && target.armor) for (const t of DAMAGE_TYPES) target.armor[t] = Math.round(target.armor[t] * mod.armor);
  if (mod.damageTaken && target.armor) applyDamageTaken(target.armor, mod.damageTaken);
  const cost = categoryFactor(mod.cost, category);
  if (cost !== 1 && target.cost) for (const r of Object.keys(target.cost)) target.cost[r] = Math.round(target.cost[r] * cost);
  const time = categoryFactor(mod.buildTime, category);
  if (time !== 1 && typeof target.buildTime === 'number') target.buildTime *= time;
  if (mobility) applyRaceMobility(target.mobility, mod);
  if (mod.damage) for (const w of target.weapons ?? []) for (const t of DAMAGE_TYPES) w.damage[t] *= mod.damage;
}

/**
 * [FP1] Multiplies armor.damageTaken (per damage type, 1 when missing) by a race's damageTaken { type: factor }.
 * Only types listed in the modifier are written; the object is created on the (already cloned) armour when needed.
 */
function applyDamageTaken(armor, taken) {
  for (const t of DAMAGE_TYPES) {
    const f = taken[t];
    if (typeof f !== 'number' || f === 1) continue;
    armor.damageTaken ??= {};
    armor.damageTaken[t] = (armor.damageTaken[t] ?? 1) * f;
  }
}

function applyRaceMobility(m, mod) {
  if (!m || !mod) return;
  if (mod.moveSpeed) m.moveSpeed *= mod.moveSpeed;
  if (mod.turnSpeed) m.turnSpeed *= mod.turnSpeed;
  if (mod.acceleration) m.acceleration *= mod.acceleration;
}

function applyOverride(target, override) {
  if (!override) return target;
  const merged = deepMerge(target, override);
  if (override.weapons) merged.weapons = override.weapons.map(resolveWeapon); // [AN1-F1] + hitType
  return merged;
}

// Abilities of type "damageBonus" multiply damage of weapons of the given class (e.g. HTHupgrade legs -> melee)
function applyDamageBonuses(weapon, abilities) {
  for (const a of abilities) {
    if (a.type !== 'damageBonus' || (a.weaponClass && a.weaponClass !== weapon.class)) continue;
    weapon.damage = Object.fromEntries(Object.entries(weapon.damage).map(([t, v]) => [t, v * a.multiplier]));
  }
  return weapon;
}

// ---------- research 'modify' effects ----------

/**
 * Objects inside a resolved unit that research can target, each with the selector fields it answers to
 * (see data/README.md → research → target): the unit itself, its weapons, the weapons' on-hit effects
 * and its abilities. Fields of the unit (kind, set, id) are inherited by its weapons and abilities.
 */
function researchTargets(unit, category) {
  // [A9] partKind: only robot parts and their weapons / abilities answer it (vehicle / building weapons never match)
  const own = { kind: unit.kind, set: unit.set, id: category === 'part' ? unit.set : unit.id, partKind: category === 'part' ? unit.kind : undefined };
  const out = [{ obj: unit, ctx: { ...own, category } }];
  for (const w of unit.weapons ?? []) {
    const damageType = Object.keys(w.damage ?? {}).filter((t) => w.damage[t] > 0);
    const wctx = { ...own, category: 'weapon', weaponClass: w.class, weaponId: w.id, damageType, targets: w.targets };
    out.push({ obj: w, ctx: wctx });
    for (const e of w.effects ?? []) out.push({ obj: e, ctx: { ...wctx, effectType: e.type } });
  }
  for (const a of unit.abilities ?? []) out.push({ obj: a, ctx: { ...own, category: 'ability', abilityType: a.type } });
  return out;
}

/** Every selector field must match (a list = any of; a field the object does not have = no match) */
function selectorMatches(target = {}, ctx) {
  return Object.entries(target).every(([key, want]) => {
    const have = ctx[key];
    if (have === undefined) return false;
    const wants = [].concat(want);
    return [].concat(have).some((h) => wants.includes(h));
  });
}

/**
 * Applies a team's research 'modify' effects to a resolved unit in place:
 * value = (base + Σ add) × Π mul, then clamped to the lowest `max` of the effects (e.g. accuracy ≤ 1).
 */
function applyResearch(unit, category, team) {
  const effects = effectsOf(team, 'modify');
  if (!effects.length) return unit;
  for (const { obj, ctx } of researchTargets(unit, category)) {
    // Effect-entry targets (weapon on-hit effects) answer only selectors that ask for an effectType
    const byStat = new Map();
    for (const e of effects) {
      if (Boolean(ctx.effectType) !== Boolean(e.target?.effectType) || !selectorMatches(e.target, ctx)) continue;
      if (!byStat.has(e.stat)) byStat.set(e.stat, []);
      byStat.get(e.stat).push(e);
    }
    for (const [stat, list] of byStat) {
      const base = getPath(obj, stat);
      if (typeof base === 'number') setPath(obj, stat, combine(base, list));
    }
  }
  return unit;
}

/** (base + Σ add) × Π mul, capped by the lowest `max` given */
function combine(base, effects) {
  let add = 0;
  let mul = 1;
  let max = Infinity;
  for (const e of effects) {
    if (e.op === 'add') add += e.value; else if (e.op === 'mul') mul *= e.value;
    if (typeof e.max === 'number') max = Math.min(max, e.max);
  }
  return Math.min(max, (base + add) * mul);
}

function getPath(obj, path) {
  return path.split('.').reduce((o, k) => (o === null || o === undefined ? undefined : o[k]), obj);
}

function setPath(obj, path, value) {
  const keys = path.split('.');
  const last = keys.pop();
  const parent = keys.reduce((o, k) => o?.[k], obj);
  if (parent) parent[last] = value;
}

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// Objects merge recursively, arrays and plain values are replaced; inputs are not mutated
function deepMerge(base, extra) {
  const out = structuredClone(base);
  for (const [k, v] of Object.entries(extra ?? {})) {
    out[k] = isObject(v) && isObject(out[k]) ? deepMerge(out[k], v) : structuredClone(v);
  }
  return out;
}

function sum(items, fn) { return items.reduce((acc, x) => acc + (fn(x) ?? 0), 0); }

function sumCost(costs) {
  const out = {};
  for (const c of costs) for (const [r, v] of Object.entries(c ?? {})) out[r] = (out[r] ?? 0) + v;
  return out;
}
