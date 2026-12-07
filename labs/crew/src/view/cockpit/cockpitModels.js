// STEEL MEN: Crew - block C10: optional GLB models of the cockpit arms and weapons (COCKPIT_MODELS). Every path is
// optional (null = keep the grey placeholder); a file that fails to load only logs a warning, so the placeholders are
// always the fallback. Node names: docs/notes/c10-blender-spec.md.
//
//   const models = await loadCockpitModels(COCKPIT_MODELS);   // { arms: Object3D | null, weapons: { key: Object3D } }
//   arms.applyModels(models);
//   ...
//   disposeCockpitModels(models);                             // after the views that use them

import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MODEL_ROOT_URL } from '../../config.js';

/** True when at least one GLB path is set (otherwise nothing is fetched) */
export function hasCockpitModels(cfg) {
  return !!cfg.arms || Object.values(cfg.weapons ?? {}).some(Boolean);
}

/** path relative to the project root (like data/models.json), so the game, the lab and dev pages resolve it alike */
async function loadScene(loader, path) {
  const url = new URL(path, MODEL_ROOT_URL).href;
  try {
    const gltf = await loader.loadAsync(url);
    return gltf.scene;
  } catch (err) {
    console.warn('[crew] cockpit model not loaded', url, err);
    return null;
  }
}

/**
 * Loads the arms file and one file per weapon key. A weapon file's node 'weapon' (or its scene root) is the model.
 * @param {object} cfg COCKPIT_MODELS
 */
export async function loadCockpitModels(cfg) {
  const loader = new GLTFLoader();
  const out = { arms: null, weapons: {}, scenes: [] };
  if (cfg.arms) {
    out.arms = await loadScene(loader, cfg.arms);
    if (out.arms) out.scenes.push(out.arms);
  }
  for (const [key, url] of Object.entries(cfg.weapons ?? {})) {
    if (!url) continue;
    const scene = await loadScene(loader, url);
    if (!scene) continue;
    out.scenes.push(scene);
    out.weapons[key] = scene.getObjectByName('weapon') ?? scene;
  }
  return out;
}

/** Frees the geometries, materials and textures of loaded models (the views only hold clones sharing them) */
export function disposeCockpitModels(models) {
  if (!models) return;
  for (const scene of models.scenes) {
    scene.traverse((o) => {
      if (!o.isMesh) return;
      o.geometry?.dispose();
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) {
        if (!m) continue;
        for (const k in m) if (m[k]?.isTexture) m[k].dispose();
        m.dispose();
      }
    });
  }
  models.scenes.length = 0;
}
