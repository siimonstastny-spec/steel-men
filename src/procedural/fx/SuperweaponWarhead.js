// Steel Men – [MD1] the shared superweapon warhead model (models/fx/warhead/, made by blender/fx/warhead/warhead.py).
// Visual only, owned by SuperweaponFx: one mesh for all weapons, the base colour texture tells them apart, the glow mask is
// shared and tinted by the weapon's glow colour. One InstancedMesh per weapon id that has been used (1 draw call each).
// Nothing is loaded before prepare(kind): a match without superweapons loads nothing. add() answers false until the files
// are there (or when they failed) and the caller draws its simple shapes instead.
import * as THREE from 'three';
import { PROC_SUPERWEAPON_FX as CFG, MODELS_BASE } from '../../config.js';
import { loadGltf } from '../../core/AssetLoader.js';

export class SuperweaponWarhead {
  /** @param {string[]} kinds  weapon ids; the index is the `ki` of the other methods */
  constructor(scene, kinds) {
    this.scene = scene;
    this.kinds = kinds;
    this.meshes = kinds.map(() => null);   // InstancedMesh per weapon, null = not loaded
    this.counts = kinds.map(() => 0);
    this.jobs = kinds.map(() => null);     // running / finished load per weapon
    this.shared = null;                    // Promise<{ geometry, glow }>: parts used by every weapon
    this.textureLoader = new THREE.TextureLoader();
    this.owned = new Set();                // geometry + textures to dispose
    this.disposed = false;
  }

  /** Number of draw calls while every loaded weapon is in the air */
  get drawCalls() {
    let n = 0;
    for (const m of this.meshes) if (m) n++;
    return n;
  }

  /** Starts loading the model for a weapon (once; a failed load is tried again by the next call) */
  prepare(ki) {
    if (this.disposed || this.jobs[ki]) return;
    this.jobs[ki] = this.#load(ki).catch((err) => {
      this.jobs[ki] = null;
      console.warn(`[SuperweaponWarhead] ${this.kinds[ki]}: model failed, simple shapes are drawn`, err);
    });
  }

  async #load(ki) {
    const c = CFG.warhead.model, kind = this.kinds[ki];
    this.shared ??= this.#loadShared().catch((err) => { this.shared = null; throw err; });
    const [{ geometry, glow }, map] = await Promise.all([this.shared, this.#texture(`Warhead_${kind}.png`, THREE.SRGBColorSpace)]);
    if (this.disposed) return;
    const material = new THREE.MeshStandardMaterial({
      map, roughness: c.roughness, metalness: c.metalness, fog: false,
      emissive: CFG.colors[kind].glow, emissiveMap: glow, emissiveIntensity: c.emissive,
    });
    const mesh = new THREE.InstancedMesh(geometry, material, CFG.maxEffects);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.count = 0;                        // in the scene at once: shader and textures are ready before the first instance
    mesh.frustumCulled = false;
    mesh.castShadow = mesh.receiveShadow = false;
    mesh.raycast = () => {};
    this.scene.add(mesh);
    this.meshes[ki] = mesh;
  }

  async #loadShared() {
    const c = CFG.warhead.model;
    const [gltf, glow] = await Promise.all([loadGltf(`${c.dir}Warhead.glb`), this.#texture('Warhead_glow.png', THREE.NoColorSpace)]);
    let source = null;
    gltf.scene.traverse((o) => { if (o.isMesh && !source) source = o.geometry; });
    if (!source) throw new Error('Warhead.glb has no mesh');
    return { geometry: this.#own(source.clone()), glow };   // own copy: the glTF stays in the AssetLoader cache
  }

  async #texture(file, colorSpace) {
    const tex = await this.textureLoader.loadAsync(MODELS_BASE + CFG.warhead.model.dir + file);
    tex.flipY = false;                     // glTF uv
    tex.colorSpace = colorSpace;
    tex.anisotropy = CFG.warhead.model.anisotropy;
    return this.#own(tex);
  }

  /** Remembers a resource for dispose(); one that arrives after dispose() is freed at once */
  #own(res) {
    if (this.disposed) res.dispose(); else this.owned.add(res);
    return res;
  }

  begin() { for (let i = 0; i < this.counts.length; i++) this.counts[i] = 0; }

  /** One warhead with its middle at (x, y, z), nose up (dirY 1) or down (-1); false = model not loaded, nothing drawn */
  add(ki, x, y, z, dirY) {
    const mesh = this.meshes[ki];
    if (!mesh || this.counts[ki] >= CFG.maxEffects) return false;
    const s = CFG.warhead.length / CFG.warhead.model.length, f = s * dirY;
    const o = this.counts[ki]++ * 16;
    const m = mesh.instanceMatrix.array;   // nose down = half a turn around X (a rotation, so the faces stay front faces)
    m[o] = s; m[o + 1] = 0; m[o + 2] = 0; m[o + 3] = 0;
    m[o + 4] = 0; m[o + 5] = f; m[o + 6] = 0; m[o + 7] = 0;
    m[o + 8] = 0; m[o + 9] = 0; m[o + 10] = f; m[o + 11] = 0;
    m[o + 12] = x; m[o + 13] = y; m[o + 14] = z; m[o + 15] = 1;
    return true;
  }

  end() {
    for (let i = 0; i < this.meshes.length; i++) {
      const mesh = this.meshes[i];
      if (!mesh) continue;
      mesh.visible = true;
      mesh.count = this.counts[i];
      if (mesh.count > 0) mesh.instanceMatrix.needsUpdate = true;
    }
  }

  /** Nothing is flying: no draw call until the next end() */
  hide() {
    for (const mesh of this.meshes) if (mesh) { mesh.count = 0; mesh.visible = false; }
  }

  dispose() {
    this.disposed = true;
    for (const mesh of this.meshes) {
      if (!mesh) continue;
      this.scene.remove(mesh);
      mesh.material.dispose();
      mesh.dispose();
    }
    this.meshes.fill(null);
    for (const res of this.owned) res.dispose();
    this.owned.clear();
  }
}
