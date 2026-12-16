// STEEL MEN: Crew - [C138 B1] loader of the model collision: an arena with `collision: "model"` gets its obstacles
// composed from the piece catalog and the generated shapes (src/sim/mapShapes.js attachMapCollision) BEFORE the
// simulation is built or the network data fingerprint is taken. Both files are loaded once per page; a failed load is
// forgotten so the next call tries again. Not simulation code (fetch).
//
//   const arena = await withMapCollision(await loadJson(url));   // every loader of data/arenas/<id>.json that feeds a sim
//
// Loaders: src/game/Arena.js (local play, campaign), src/ui/ArenaDataCache.js (lobby host and client), dev tests.

import { MAP_PATHS, MODEL_ROOT_URL } from '../config.js';
import { attachMapCollision, MODEL_COLLISION } from '../sim/mapShapes.js';

let job = null;   // promise of { catalog, shapes }

async function fetchJson(path) {
  const res = await fetch(new URL(path, MODEL_ROOT_URL));
  if (!res.ok) throw new Error(`map collision: cannot load ${path} (${res.status})`);
  return res.json();
}

/** data/mapPieces.json + data/mapPieceShapes.json (cached) */
export function loadMapCollisionData() {
  if (!job) {
    const run = Promise.all([fetchJson(MAP_PATHS.pieces), fetchJson(MAP_PATHS.shapes)])
      .then(([catalog, shapes]) => ({ catalog, shapes }))
      .catch((err) => { if (job === run) job = null; throw err; });
    job = run;
  }
  return job;
}

/** The arena with its model collision attached (arenas without `collision: "model"` come back untouched, no load) */
export async function withMapCollision(arena) {
  if (!arena || arena.collision !== MODEL_COLLISION || arena.modelObstacles) return arena;
  const { catalog, shapes } = await loadMapCollisionData();
  return attachMapCollision(arena, catalog, shapes);
}
