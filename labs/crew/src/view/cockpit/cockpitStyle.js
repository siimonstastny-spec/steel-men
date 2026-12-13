// STEEL MEN: Crew - block C32: the faction's cockpit from data/cockpit.json (models + glass style). The code never knows
// faction names: it looks the faction id up in the file, fills what an entry leaves out from the default entry and
// what the file leaves out from COCKPIT_MODELS / COCKPIT_DATA.glass. The file is fetched once per page (cached
// promise); a missing / broken file only logs a warning (every faction then gets the config defaults).
//
//   const style = resolveCockpitStyle(await loadCockpitData(), faction);
//   style.models.helmet / .maskConsole / .arms / .frame / .console   paths (null = none)
//   style.glass.glow ('#46c0ff'), style.glass.ring ('circle' | 'square' | 'hexagon')
//   style.layout / style.glass.layout ('earth' | 'venus'): [C37] COCKPIT_LAYOUTS key (helmet formulas, console, glass)
//
// [C37] Which entry: the cockpit follows the body the game draws, not the pilot's faction (user 2026-12-07):
//   cockpitKeyFor(loadout, catalog, { model, faction })   pure: the data key (faction id) of the torso used
//   await ownCockpitKey(loadout, { model, faction })      the same with the shared catalog (src/loadout/data.js)
//   QA: localStorage.setItem('steelMenCrew.debugCockpit', 'venus') forces an entry at the next arena start (an old letter works too)

import { COCKPIT_DATA, COCKPIT_LAYOUTS, COCKPIT_MODELS, MODEL_ROOT_URL } from '../../config.js';
import { loadLoadoutData } from '../../loadout/data.js';
import { normalizeFactionId } from '../../core/FactionIds.js';   // [FN1] QA override set with an old letter

let cached = null;

/** data/cockpit.json (parsed) or null; fetched once, later calls get the same promise. Never rejects. */
export function loadCockpitData() {
  cached ??= fetch(new URL(COCKPIT_DATA.url, MODEL_ROOT_URL))
    .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))))
    .then((d) => (d && typeof d === 'object' ? d : null))
    .catch((err) => { console.warn('[crew] cockpit data not loaded, defaults used', err); return null; });
  return cached;
}

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const COLOR_RE = /^#[0-9a-f]{6}$/i;
const PATH_RE = /^[A-Za-z0-9_./-]+\.glb$/;
const DEBUG_COCKPIT_KEY = 'steelMenCrew.debugCockpit';   // [C37] QA override (ownCockpitKey)

/** A model path from the data, or undefined when the field is missing / invalid (null stays null = none) */
function path(v) {
  if (v === null) return null;
  return typeof v === 'string' && PATH_RE.test(v) && !v.includes('..') ? v : undefined;
}

/**
 * [C37] Data key (faction id of data/cockpit.json) of the cockpit for the body used. Pure, deterministic.
 *   1. a loadout (workshop / network): the torso's faction set decides - an exclusive torso of another faction gives
 *      that faction's cockpit, a shared torso (part.factions null, or one listing the pilot's faction) loadout.faction.
 *      The model fallback does not matter (user 2026-12-07: a Venus torso gets the Venus capsule even while the mech is
 *      drawn with the Earth model);
 *   2. no loadout (the mode's default mech): the drawn model type `model` (balance mech `model`) -> the faction owning it
 *      (its own model first, else a faction drawn with it);
 *   3. else `faction` (the pilot's) when the catalog knows it; without a catalog it is taken as it is;
 *   null = the data's default entry; a faction without an entry in the data gets the default entry too. The code never
 *   knows faction names.
 * @param {object|null} loadout  { faction, torso, ... } (catalog part ids) or null
 * @param {object|null} catalog  buildCatalog() result (factions, factionIds, parts) or null
 * @param {{ model?: string|null, faction?: string|null }} [opts]
 * @returns {string|null}
 */
export function cockpitKeyFor(loadout, catalog, { model = null, faction = null } = {}) {
  if (catalog?.factions) {
    const own = loadout && typeof loadout.faction === 'string' && catalog.factions[loadout.faction] ? loadout.faction : null;
    if (own) {
      const torso = typeof loadout.torso === 'string' ? catalog.parts?.[loadout.torso] : null;
      const owners = Array.isArray(torso?.factions) && torso.factions.length > 0 ? torso.factions : null;
      return !owners || owners.includes(own) ? own : owners[0];
    }
    if (typeof model === 'string') {
      const ids = catalog.factionIds ?? Object.keys(catalog.factions);
      let any = null;
      for (const id of ids) {
        const o = catalog.factions[id];
        if (o?.model !== model) continue;
        if (!o.modelIsFallback) return id;
        any ??= id;
      }
      if (any) return any;
    }
    return typeof faction === 'string' && catalog.factions[faction] ? faction : null;
  }
  if (loadout && typeof loadout.faction === 'string') return loadout.faction;
  return typeof faction === 'string' ? faction : null;
}

/**
 * [C37] cockpitKeyFor with the shared hangar catalog (loaded once per page by the menu; fetched here only when the
 * arena starts before it, a failed load = no catalog). Never rejects.
 */
export async function ownCockpitKey(loadout, opts = {}) {
  // debugging / QA: localStorage 'steelMenCrew.debugCockpit' = a data key forces that cockpit (e.g. Venus while it is
  // still drawn with the Earth model); remove the item to return to the rule
  let forced = null;
  try { forced = normalizeFactionId(globalThis.localStorage?.getItem(DEBUG_COCKPIT_KEY) || null); } catch { forced = null; }   // [FN1] an old letter too
  if (forced) {
    console.info(`[crew] cockpit forced to "${forced}" (localStorage ${DEBUG_COCKPIT_KEY})`);
    return forced;
  }
  let catalog = null;
  try { catalog = (await loadLoadoutData()).catalog; } catch (err) { console.warn('[crew] cockpit: catalog not loaded', err); }
  return cockpitKeyFor(loadout, catalog, opts);
}

/**
 * The cockpit of `faction` (a faction id of the data, or null = default). Pure.
 * @returns {{ faction: string|null, layout: string, models: { helmet, maskConsole, arms, frame, console },
 *   glass: { glow, ring, layout } }}
 */
export function resolveCockpitStyle(data, faction) {
  const factions = isObj(data?.factions) ? data.factions : {};
  const own = typeof faction === 'string' && Object.hasOwn(factions, faction) && isObj(factions[faction]) ? factions[faction] : null;
  const defId = typeof data?.default === 'string' ? data.default : null;
  const def = defId && Object.hasOwn(factions, defId) && isObj(factions[defId]) ? factions[defId] : null;
  const pick = (group, key, check, fallback) => {
    for (const e of [own, def]) {
      const v = isObj(e?.[group]) ? check(e[group][key]) : undefined;
      if (v !== undefined) return v;
    }
    return fallback;
  };
  const ring = (v) => (COCKPIT_DATA.ringShapes.includes(v) ? v : undefined);
  const glow = (v) => (typeof v === 'string' && COLOR_RE.test(v) ? v : undefined);
  // [C37] layout: the entry's, else the default entry's, else the config's (unknown names are ignored)
  let layout = COCKPIT_LAYOUTS[COCKPIT_DATA.layout] ? COCKPIT_DATA.layout : Object.keys(COCKPIT_LAYOUTS)[0];
  for (const e of [def, own]) if (typeof e?.layout === 'string' && Object.hasOwn(COCKPIT_LAYOUTS, e.layout)) layout = e.layout;
  return {
    faction: own ? faction : defId,
    layout,
    models: {
      helmet: pick('models', 'helmet', path, COCKPIT_MODELS.helmet ?? null),
      maskConsole: pick('models', 'maskConsole', path, COCKPIT_MODELS.maskConsole ?? null),
      arms: pick('models', 'arms', path, COCKPIT_MODELS.arms ?? null),
      // fallbacks of a missing / broken helmet / mask file: always the config's (not faction data)
      frame: COCKPIT_MODELS.frame ?? null,
      console: COCKPIT_MODELS.console ?? null,
    },
    glass: {
      glow: pick('glass', 'glow', glow, COCKPIT_DATA.glass.glow),
      ring: pick('glass', 'ring', ring, COCKPIT_DATA.glass.ring),
      layout,                    // [C37] the glass HUD variant goes with the layout (Hud / TouchControlsView get glass only)
    },
  };
}
