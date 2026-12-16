// STEEL MEN: Crew - arena data (data/arenas/<id>.json) for the menus, cached by id (block C29a): the battle screen and the
// network lobby need the maps of a mode for their limits (spawn points / zones) and the host needs the chosen map at once
// inside the Start click (no fetch there). Data files do not change while the page runs: one load per id, a failed load
// is forgotten so the next call tries again. Not simulation code (fetch).
//
//   await loadArenaData('district7');   // -> parsed arena JSON (rejects when it cannot be loaded)
//   arenaDataNow('district7');          // -> the parsed JSON or null (not loaded yet / failed)
//   await loadArenasData(['duel', 'district7']);   // -> [data, data] in order
//   arenaName('district7');             // -> map name for the UI (i18n arena.name.<id>, else the id)
import { t } from '../i18n/i18n.js';
import { withMapCollision } from '../game/mapCollision.js';   // [C138]

const ARENA_URL = '../../data/arenas/{id}.json';   // relative to this module (src/ui/)
const ID_RE = /^[a-z0-9_-]+$/i;

const jobs = new Map();   // id -> promise of the parsed JSON
const ready = new Map();  // id -> parsed JSON

/** Parsed data/arenas/<id>.json (cached); rejects on a bad id or a failed load */
export function loadArenaData(id) {
  if (typeof id !== 'string' || !ID_RE.test(id)) return Promise.reject(new Error(`arena data: bad id "${id}"`));
  if (ready.has(id)) return Promise.resolve(ready.get(id));
  let job = jobs.get(id);
  if (!job) {
    job = fetch(new URL(ARENA_URL.replace('{id}', id), import.meta.url)).then((res) => {
      if (!res.ok) throw new Error(`arena data: cannot load ${id} (${res.status})`);
      return res.json();
    }).then((data) => withMapCollision(data)).then((data) => {   // [C138] model collision before any fingerprint / sim
      ready.set(id, data);
      jobs.delete(id);
      return data;
    }).catch((err) => {
      jobs.delete(id);   // the next call tries again
      throw err;
    });
    jobs.set(id, job);
  }
  return job;
}

/** Several arenas at once, in the order of `ids` */
export const loadArenasData = (ids) => Promise.all(ids.map((id) => loadArenaData(id)));

/** The cached data of an arena or null */
export const arenaDataNow = (id) => ready.get(id) ?? null;

/** Name of a map for the UI: i18n arena.name.<id> (RANDOM_ARENA = arena.name.random); a map without a key shows its id */
export function arenaName(id) {
  const key = `arena.name.${id}`;
  const s = t(key);
  return s === key ? String(id) : s;
}
