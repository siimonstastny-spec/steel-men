// STEEL MEN: Crew - shared data of the hangar screens (block C6): loads the part catalog and missions once, applies the start
// state of a new player to the saved progress, hands out the cached result synchronously for click handlers (the arena must be
// started inside the click that asked for it, so those cannot wait for a fetch).
// [C18] Also the cosmetics catalog (data/cosmetics.json; a missing file = an empty catalog, never an error) as `cosmetics`; the worn
// cosmetics of the pilot's loadouts are repaired against it (unknown / other faction / not owned items dropped).
import { getCosmetics, getProgress, updateProgress } from '../core/Profile.js';
import { loadLoadoutData } from '../loadout/data.js';
import { ensureStarted } from '../loadout/progress.js';
import { modelTypeOf } from '../loadout/catalog.js';   // [C63]
import { loadCosmeticCatalog } from '../cosmetics/data.js';
import { repairProgressCosmetics } from '../cosmetics/loadout.js';

let ready = null;      // promise of { catalog, missions, problems, ..., cosmetics }
let data = null;       // the same, once resolved

/** Loads the catalog + missions (+ [C18] cosmetics) and makes the progress usable (first run: start credits and parts).
 *  Resolves to { catalog, missions, problems, balance, progression, cosmetics } */
export function ensureHangarData() {
  ready ??= loadLoadoutData().then(async (d) => {
    // [C63] faction -> mech model type: an item with variants (skull) is offered only where the type has one
    const factionModels = Object.fromEntries(d.catalog.factionIds.map((f) => [f, modelTypeOf(d.catalog, f)]));
    const cosmetics = await loadCosmeticCatalog({ factionIds: d.catalog.factionIds, factionModels });
    updateProgress((p) => {
      ensureStarted(p, d.catalog);
      repairProgressCosmetics(p, cosmetics, getCosmetics().owned);   // [C18]
    });
    data = { ...d, cosmetics };
    return data;
  }).catch((err) => { ready = null; throw err; });
  return ready;
}

/** The loaded data or null while it is still loading / failed */
export const hangarDataNow = () => data;

/** The saved progress (live object, read only: change it with updateProgress) */
export { getProgress };
