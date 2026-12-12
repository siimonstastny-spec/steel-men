// STEEL MEN: Crew - [C88] shared library of the RTS weapon effect models (models/rts/fx/{projectiles,muzzle,impact}/*.glb,
// copied by tools/sync-from-rts.ps1). Every GLB is loaded once per game (one library for all arenas: getFxLibrary()) and
// handed out as a template { root, clips, extras }. Loading never blocks: get(name) is null until the file is there,
// callers draw today's look meanwhile. Pattern: RTS src/fx/FxLibrary.js (own code; Crew has no AssetLoader).
// Visual only.
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MODEL_ROOT_URL } from '../../config.js';

export class FxLibrary {
  constructor(rootUrl = MODEL_ROOT_URL) {
    this.rootUrl = rootUrl;
    this.entries = new Map();   // name -> { root, clips, extras }
    this.jobs = new Map();      // name -> Promise<void>
    this.failed = new Map();    // name -> error text (dev/fx-test.html)
    this.loader = new GLTFLoader();
    this.disposed = false;
  }

  /**
   * Registers and starts loading effect models (once per name). Never rejects: a failed file is logged, stays missing.
   * @param {{ name: string, path: string }[]} list  path relative to the project root (models/rts/fx/…/X.glb)
   * @returns {Promise<void>} when every file of the list has loaded or failed
   */
  load(list) {
    const jobs = [];
    for (const { name, path } of list) {
      if (!name || !path) continue;
      if (!this.jobs.has(name)) {
        const url = new URL(path, this.rootUrl).href;
        this.jobs.set(name, this.loader.loadAsync(url).then((gltf) => {
          if (!this.disposed) this.entries.set(name, makeEntry(name, gltf));
        }).catch((err) => {
          this.failed.set(name, String(err?.message ?? err));
          console.warn(`[FxLibrary] ${path}:`, err);
        }));
      }
      jobs.push(this.jobs.get(name));
    }
    return Promise.all(jobs).then(() => {});
  }

  /** Template of a loaded model, or null (not loaded yet / failed). Never change the template: clone it. */
  get(name) {
    return this.entries.get(name) ?? null;
  }

  /** Frees the GPU data of every template; get() returns null afterwards (end of the page, tests) */
  dispose() {
    this.disposed = true;
    if (shared === this) shared = null;   // [C88 review D7] the next getFxLibrary() makes a working one
    for (const entry of this.entries.values()) {
      entry.root.traverse((o) => {
        if (!o.isMesh) return;
        o.geometry?.dispose();
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        for (const m of mats) { if (!m) continue; m.map?.dispose(); m.emissiveMap?.dispose(); m.dispose(); }
      });
    }
    this.entries.clear();
    this.jobs.clear();
  }
}

function makeEntry(name, gltf) {
  const root = gltf.scene;
  // the exported root node carries the extras (fx_kind, family, scale_mode, …); GLTFLoader puts them in userData
  const node = root.getObjectByName(name) ?? root.children[0] ?? root;
  const extras = {};
  copyExtras(root.userData, extras);
  copyExtras(node.userData, extras);
  return { root, clips: gltf.animations ?? [], extras };
}

function copyExtras(src, dst) {
  if (!src) return;
  for (const key of Object.keys(src)) dst[key] = src[key];
}

let shared = null;

/** The game's one library (kept across arenas: a new match loads nothing again) */
export function getFxLibrary() {
  shared ??= new FxLibrary();
  return shared;
}
