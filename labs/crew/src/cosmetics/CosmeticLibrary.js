// STEEL MEN: Crew - cosmetic pieces for drawing (block C18): loads data/cosmetics.json and the GLB of each item on demand, keeps
// one shared copy of every geometry / material / texture and hands out pieces that MechModel.setCosmetics attaches to a mech.
// A missing or broken GLB falls back to the item's built-in placeholder (src/cosmetics/placeholders.js) without an error.
//
//   const lib = new CosmeticLibrary();
//   lib.request('bunny_ears').then((piece) => ...);   // piece or null; never rejects
//   lib.piece('bunny_ears')                           // the loaded piece or null (no allocation)
//   lib.teamMaterial(material, 0x3ea6ff)              // team* materials x the team paint (shared per material and colour)
//   lib.dispose();                                    // frees everything (mechs wearing its pieces must be gone first)
//
// piece = { id, slot, relative, parts: [{ geometry, material, matrix }] }: matrix = place of the part relative to the piece's
// origin (the base centre on the mount point, +Y up, +Z forward like the RTS models). relative = sizes in head units
// (placeholders), else RTS model units (GLB modelled on the RTS heads).
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { effectScale } from '../core/Graphics.js';
import { COSMETICS_ROOT_URL } from '../config/cosmetics.js';   // until config.js re-exports it
import { MODEL_QUALITY, MODEL_TEAM_PAINT } from '../config.js';
import { cosmeticFit, emptyCosmeticCatalog, getCosmetic } from './catalog.js';
import { loadCosmeticCatalog } from './data.js';
import { buildPlaceholder } from './placeholders.js';

const TEAM_PREFIX = /^team/i;   // material slots by name prefix, as the cockpit models of block C12 (body*, team*)
const WHITE = new THREE.Color(1, 1, 1);
const _color = new THREE.Color();
const _paint = new THREE.Color();
const _inv = new THREE.Matrix4();

/** Team paint like the RTS (ModelLibrary paintColor): the team colour with its luminance kept in minLum..maxLum */
function paintColor(color, out) {
  const p = MODEL_TEAM_PAINT;
  out.copy(color);
  const lum = p.lumaR * out.r + p.lumaG * out.g + p.lumaB * out.b;
  if (lum < p.minLum) out.lerp(WHITE, (p.minLum - lum) / (1 - lum));
  else if (lum > p.maxLum) out.multiplyScalar(p.maxLum / lum);
  return out;
}

const isTeamMaterial = (m) => TEAM_PREFIX.test(m?.name ?? '') || m?.userData?.runtimeColor === MODEL_TEAM_PAINT.tag;

export class CosmeticLibrary {
  #loader = new GLTFLoader();
  #catalog = null;          // cleaned data/cosmetics.json (null until loaded)
  #catalogJob = null;
  #jobs = new Map();        // id -> promise of the piece (or null)
  #pieces = new Map();      // id -> piece
  #failed = new Set();      // ids without any piece (unknown item, no GLB and no placeholder)
  #geometries = new Set();
  #materials = new Set();
  #textures = new Set();
  #team = new Map();        // `${material.uuid}|${hex}` -> team-painted clone
  #disposed = false;

  /**
   * @param {object} [options]
   * @param {object} [options.catalog]  cleaned cosmetics catalog (buildCosmeticCatalog) instead of loading data/cosmetics.json
   * @param {string} [options.rootUrl]  project root as a URL (default: derived from the config file location)
   * @param {boolean} [options.simple]  cheaper materials (default from the graphics settings, like ModelLibrary)
   * @param {boolean} [options.placeholdersOnly]  never load a GLB (tests)
   */
  constructor({ catalog = null, rootUrl = COSMETICS_ROOT_URL, simple = null, placeholdersOnly = false } = {}) {
    this.rootUrl = rootUrl;
    this.simple = simple ?? effectScale() < MODEL_QUALITY.simpleBelowEffectScale;
    this.placeholdersOnly = placeholdersOnly;
    if (catalog) this.#catalog = catalog;
  }

  /** The catalog (loads data/cosmetics.json once; an empty catalog when it cannot be read) */
  loadCatalog() {
    if (this.#catalog) return Promise.resolve(this.#catalog);
    this.#catalogJob ??= loadCosmeticCatalog().then((cat) => {
      this.#catalog = cat ?? emptyCosmeticCatalog();
      return this.#catalog;
    });
    return this.#catalogJob;
  }

  /** The loaded catalog or null */
  get catalog() { return this.#catalog; }

  /** The loaded piece of an item or null (no allocation: safe in a frame) */
  piece(id) { return this.#pieces.get(id) ?? null; }

  /** Has the item no piece at all (unknown, or neither its GLB nor a placeholder could be built)? Do not request it again */
  isFailed(id) { return this.#failed.has(id); }

  /** Fit of a slot on a mech model type ({ offset, scale, rotation }; defaults until the catalog is loaded) */
  fit(modelType, slot) { return cosmeticFit(this.#catalog, modelType, slot); }

  /** Loads the piece of an item (GLB, else its placeholder); resolves to the piece or null, never rejects */
  request(id) {
    let job = this.#jobs.get(id);
    if (job) return job;
    job = this.#load(id).catch((err) => {
      console.warn(`[cosmetics] ${id}:`, err);
      return null;
    }).then((piece) => {
      if (this.#disposed) return null;
      if (piece) this.#pieces.set(id, piece); else this.#failed.add(id);
      return piece;
    });
    this.#jobs.set(id, job);
    return job;
  }

  /** team* material x the team paint (shared per source material and colour); any other material is returned as it is */
  teamMaterial(material, color) {
    if (!isTeamMaterial(material)) return material;
    _color.set(color);
    const key = `${material.uuid}|${_color.getHexString()}`;
    let m = this.#team.get(key);
    if (!m) {
      m = material.clone();
      if (m.color) m.color.multiply(paintColor(_color, _paint));
      this.#team.set(key, m);
      this.#materials.add(m);
    }
    return m;
  }

  /** Frees every geometry, material and texture (the mechs wearing pieces of this library must be disposed first) */
  dispose() {
    this.#disposed = true;
    for (const g of this.#geometries) g.dispose();
    for (const m of this.#materials) m.dispose();
    for (const t of this.#textures) t.dispose();
    this.#geometries.clear();
    this.#materials.clear();
    this.#textures.clear();
    this.#team.clear();
    this.#pieces.clear();
    this.#jobs.clear();
  }

  // ---- internals ---------------------------------------------------------------------------------------------------

  async #load(id) {
    const cat = await this.loadCatalog();
    const item = getCosmetic(cat, id);
    if (!item || this.#disposed) return null;
    if (item.model && !this.placeholdersOnly) {
      try {
        const gltf = await this.#loader.loadAsync(new URL(item.model, this.rootUrl).href);
        if (this.#disposed) { this.#freeScene(gltf.scene); return null; }
        const piece = this.#fromScene(item, gltf.scene.children.length ? gltf.scene : (gltf.scenes.find((s) => s.children.length) ?? gltf.scene));
        if (piece) return piece;
      } catch (err) {
        // the GLB of the modeller may not exist yet: the placeholder stands in (one line in the console, no error)
        console.info(`[cosmetics] ${id}: model not loaded (${err?.message ?? err}), placeholder used`);
      }
    }
    const ph = item.placeholder ? buildPlaceholder(item.placeholder) : null;
    if (!ph) return null;
    for (const g of ph.geometries) this.#geometries.add(g);
    for (const m of ph.materials) this.#materials.add(m);   // MeshStandardMaterial already (nothing to simplify)
    return { id, slot: item.slot, relative: true, parts: ph.parts };
  }

  /** Meshes of a loaded GLB scene with matrices relative to the scene root; geometries / materials registered for dispose */
  #fromScene(item, scene) {
    scene.updateMatrixWorld(true);
    _inv.copy(scene.matrixWorld).invert();
    const parts = [];
    const swapped = new Map();
    scene.traverse((o) => {
      if (!o.isMesh || Array.isArray(o.material) || !o.material) return;
      this.#geometries.add(o.geometry);
      let m = swapped.get(o.material);
      if (!m) {
        m = this.#simplify(o.material);
        swapped.set(o.material, m);
        this.#materials.add(m);
        for (const v of Object.values(m)) if (v && v.isTexture) this.#textures.add(v);
      }
      parts.push({ geometry: o.geometry, material: m, matrix: new THREE.Matrix4().multiplyMatrices(_inv, o.matrixWorld) });
    });
    return parts.length > 0 ? { id: item.id, slot: item.slot, relative: false, parts } : null;
  }

  /** Low graphics: MeshPhysicalMaterial -> MeshStandardMaterial (as ModelLibrary) */
  #simplify(material) {
    if (!this.simple || !material.isMeshPhysicalMaterial) return material;
    const out = new THREE.MeshStandardMaterial();
    out.copy(material);
    out.name = material.name;
    material.dispose();
    return out;
  }

  #freeScene(scene) {
    scene.traverse((o) => {
      if (!o.isMesh) return;
      o.geometry?.dispose();
      const list = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of list) m?.dispose();
    });
  }
}
