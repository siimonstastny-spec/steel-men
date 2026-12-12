// Steel Men – [FX1-W1] shared library of the weapon effect models (models/fx/{projectiles,muzzle,impact}/*.glb).
// Every GLB is loaded once (AssetLoader cache) and handed out as a template: { root, clips, extras }. Loading never
// blocks the game: get(name) is null until the file is there, callers draw something simpler meanwhile. Visual only.
import { loadGltf } from '../core/AssetLoader.js';

// userData keys added by AssetLoader.markNodes – not glTF extras
const LOADER_KEYS = ['gltfNode', 'rest'];

export class FxLibrary {
  constructor() {
    this.entries = new Map();   // name -> { root, clips, extras }
    this.paths = new Map();     // name -> model path (relative to MODELS_BASE)
    this.jobs = new Map();      // name -> Promise<void>
    this.disposed = false;
  }

  /**
   * Registers and starts loading effect models. Never rejects: a failed file is logged and stays missing (get → null).
   * @param {{ name: string, path: string }[]} list  name = GLB root name (e.g. 'Proj_Rocket'), path e.g. 'fx/projectiles/Proj_Rocket.glb'
   * @returns {Promise<void>} resolves when every file has loaded or failed
   */
  load(list) {
    const jobs = [];
    for (const { name, path } of list) {
      if (!name || !path) continue;
      if (!this.jobs.has(name)) {
        this.paths.set(name, path);
        this.jobs.set(name, loadGltf(path).then((gltf) => {
          if (this.disposed) return;
          this.entries.set(name, makeEntry(name, gltf));
        }).catch((err) => console.warn(`[FxLibrary] ${path}:`, err)));
      }
      jobs.push(this.jobs.get(name));
    }
    return Promise.all(jobs).then(() => {});
  }

  /**
   * Template of a loaded model, or null while it is not loaded (or failed).
   * root = glTF scene (template: clone it, never change it), clips = AnimationClip[], extras = glTF extras of the named
   * root node (merged over the scene's own), plain object.
   */
  get(name) {
    return this.entries.get(name) ?? null;
  }

  /** True when the name is registered (loaded or still loading) */
  known(name) {
    return this.jobs.has(name);
  }

  /** Frees the GPU data of every template (geometries, materials, textures); get() returns null afterwards */
  dispose() {
    this.disposed = true;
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
    this.paths.clear();
  }
}

function makeEntry(name, gltf) {
  const root = gltf.scene;
  // the exported root node carries the extras (fx_kind, family, scale_mode, …); fall back to the first child
  const node = root.getObjectByName(name) ?? root.children[0] ?? root;
  const extras = {};
  copyExtras(root.userData, extras);
  copyExtras(node.userData, extras);
  return { root, clips: gltf.animations ?? [], extras };
}

function copyExtras(src, dst) {
  if (!src) return;
  for (const key of Object.keys(src)) if (!LOADER_KEYS.includes(key)) dst[key] = src[key];
}
