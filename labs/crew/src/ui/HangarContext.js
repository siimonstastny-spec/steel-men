// STEEL MEN: Crew - shared data of the hangar screens (block C6): loads the part catalog and missions once, applies the start
// state of a new player to the saved progress, hands out the cached result synchronously for click handlers (the arena must be
// started inside the click that asked for it, so those cannot wait for a fetch).
import { getProgress, updateProgress } from '../core/Profile.js';
import { loadLoadoutData } from '../loadout/data.js';
import { ensureStarted } from '../loadout/progress.js';

let ready = null;      // promise of { catalog, missions, problems }
let data = null;       // the same, once resolved

/** Loads the catalog + missions and makes the progress usable (first run: start credits and parts). Resolves to { catalog, missions, problems } */
export function ensureHangarData() {
  ready ??= loadLoadoutData().then((d) => {
    updateProgress((p) => { ensureStarted(p, d.catalog); });
    data = d;
    return d;
  }).catch((err) => { ready = null; throw err; });
  return ready;
}

/** The loaded data or null while it is still loading / failed */
export const hangarDataNow = () => data;

/** The saved progress (live object, read only: change it with updateProgress) */
export { getProgress };
