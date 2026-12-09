// Model library (block C2M): loads the RTS GLB files listed in data/models.json (mech parts, map objects), keeps one
// shared copy of every geometry / material / texture and hands out mechs and map object data.
//
//   const library = new ModelLibrary();
//   library.loadAll();                       // starts loading, never blocks the game; each load resolves on its own
//   ...
//   const mech = library.createMech('earth', 0xc8302c);   // null until the type is loaded: draw the grey fallback meanwhile
//   library.dispose();                       // frees every geometry, material and texture of the library
//
// Loading never rejects: a missing / broken file is logged (console.warn) and the library answers null for it.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { effectScale } from '../../core/Graphics.js';
import { MODEL_CATALOG_PATH, MODEL_QUALITY, MODEL_ROOT_URL, MODEL_TEAM_PAINT } from '../../config.js';
import { MechType } from './MechModel.js';
import { measureTree, requireNode } from './measure.js';

const WHITE = new THREE.Color(1, 1, 1);
const _color = new THREE.Color();

/** Team paint: the team colour, luminance clamped (as GlbSkinVisual.nativePaint of the RTS) */
function paintColor(color, out) {
  const p = MODEL_TEAM_PAINT;
  out.copy(color);
  const lum = p.lumaR * out.r + p.lumaG * out.g + p.lumaB * out.b;
  if (lum < p.minLum) out.lerp(WHITE, (p.minLum - lum) / (1 - lum));
  else if (lum > p.maxLum) out.multiplyScalar(p.maxLum / lum);
  return out;
}

/** Team-painted glow: the team hue at the brightness of the source emission (as GlbSkinVisual.nativeGlow) */
function paintGlow(source, color, out) {
  out.copy(color);
  const top = Math.max(out.r, out.g, out.b);
  return top > 0 ? out.multiplyScalar(Math.max(source.r, source.g, source.b) / top) : out.copy(source);
}

const isGlowMaterial = (m) => !!m.emissive && m.emissiveIntensity > 0 && (m.emissive.r + m.emissive.g + m.emissive.b) > 0;

export class ModelLibrary {
  #loader = new GLTFLoader();
  #jobs = new Map();            // 'mech:<id>' / 'map' / 'catalog' -> promise
  #scenes = new Map();          // path -> promise of the glTF scene holding the nodes
  #geometries = new Set();
  #materials = new Set();
  #textures = new Set();
  #teamMaterials = new Map();   // `${source.uuid}|${hex}` -> team material
  #catalog = null;
  #disposed = false;

  /**
   * @param {object} [options]
   * @param {object} [options.catalog]  catalog object instead of fetching data/models.json
   * @param {string} [options.rootUrl]  project root as a URL (default: derived from the config file location)
   * @param {boolean} [options.simple]  force (true) or forbid (false) the cheaper materials; default from the graphics settings
   */
  constructor({ catalog = null, rootUrl = MODEL_ROOT_URL, simple = null } = {}) {
    this.rootUrl = rootUrl;
    this.simple = simple ?? effectScale() < MODEL_QUALITY.simpleBelowEffectScale;
    this.noGlow = effectScale() < MODEL_QUALITY.noGlowBelowEffectScale;
    this.mechTypes = new Map();      // id -> MechType (loaded types only)
    this.mapModels = new Map();      // root name -> map model data (loaded after loadMapObjects())
    this.mapModelList = [];          // the same in catalog order (deterministic picking)
    this.mapReady = false;
    this.failed = new Set();         // keys of what could not be loaded ('mech:<id>', 'map:<file>')
    this.#catalog = catalog;
  }

  // ---- loading -----------------------------------------------------------------------------------------------------

  /** Catalog (data/models.json); resolves to the object, or null when it cannot be read */
  loadCatalog() {
    return this.#job('catalog', async () => {
      if (this.#catalog) return this.#catalog;
      const response = await fetch(new URL(MODEL_CATALOG_PATH, this.rootUrl));
      if (!response.ok) throw new Error(`${MODEL_CATALOG_PATH}: HTTP ${response.status}`);
      this.#catalog = await response.json();
      return this.#catalog;
    });
  }

  /** Loads one mech type; resolves to its MechType or null */
  loadMech(typeId) {
    return this.#job(`mech:${typeId}`, async () => {
      const catalog = await this.loadCatalog();
      const def = catalog?.mechTypes?.[typeId];
      if (!def) throw new Error(`unknown mech type "${typeId}"`);
      const names = ['legs', 'torso', 'armL', 'armR'];
      const scenes = await Promise.all(names.map((n) => this.#loadScene(catalog.mechDir + def[n].file)));
      if (this.#disposed) return null;
      const roots = {};
      names.forEach((n, i) => { roots[n] = requireNode(scenes[i], def[n].root, `${typeId}.${n}`); });
      const type = new MechType(typeId, def, roots, this);
      this.mechTypes.set(typeId, type);
      return type;
    });
  }

  /** Loads every mech type of the catalog; resolves to the array of loaded MechTypes */
  async loadMechs() {
    const catalog = await this.loadCatalog();
    const ids = Object.keys(catalog?.mechTypes ?? {});
    return (await Promise.all(ids.map((id) => this.loadMech(id)))).filter(Boolean);
  }

  /** Loads the map object models; resolves to the Map (root name -> data) or null when nothing loaded */
  loadMapObjects() {
    return this.#job('map', async () => {
      const catalog = await this.loadCatalog();
      const entries = catalog?.mapModels ?? [];
      const scenes = await Promise.all(entries.map((e) => this.#loadScene(catalog.mapDir + e.file).catch((err) => {
        console.warn(`[models] map:${e.file}:`, err);
        this.failed.add(`map:${e.file}`);
        return null;
      })));
      if (this.#disposed) return null;
      entries.forEach((entry, i) => {
        const scene = scenes[i];
        if (!scene) return;
        for (const rootName of entry.roots) {
          const root = scene.getObjectByName(rootName);
          if (!root) { console.warn(`[models] ${entry.file}: root "${rootName}" not found`); continue; }
          const model = this.#measureMapModel(rootName, entry.file, root);
          this.mapModels.set(rootName, model);
          this.mapModelList.push(model);
        }
      });
      this.mapReady = this.mapModelList.length > 0;
      return this.mapReady ? this.mapModels : null;
    });
  }

  /**
   * [C28] Loads the model pieces of the map piece catalog (data/mapPieces.json): entries = [{ file, root }] (files under
   * `dir`). Resolves to a Map `${file}|${root}` -> { file, root, parts: [{ geometry, material, matrix (in the root's own
   * frame), glow, path (node names from the mesh up to the root, [C53] catalog `lift`) }] } of what loaded; a missing file / root is logged (console.warn) and left out. Never rejects.
   */
  async loadMapPieces(dir, entries) {
    const files = [...new Set(entries.map((e) => e.file))];
    const scenes = await Promise.all(files.map((file) => this.#job(`piece:${file}`, () => this.#loadScene(dir + file))));
    const out = new Map();
    if (this.#disposed) return out;
    const byFile = new Map(files.map((f, i) => [f, scenes[i]]));
    const inverse = new THREE.Matrix4();
    for (const e of entries) {
      const key = `${e.file}|${e.root}`;
      if (out.has(key)) continue;
      const scene = byFile.get(e.file);
      if (!scene) continue;   // the job logged the failure
      const root = scene.getObjectByName(e.root);
      if (!root) { console.warn(`[models] ${e.file}: root "${e.root}" not found`); this.failed.add(`piece:${key}`); continue; }
      const { meshes } = measureTree(root);
      inverse.copy(root.matrixWorld).invert();
      const parts = [];
      for (const mesh of meshes) {
        if (Array.isArray(mesh.material)) continue;   // the RTS map GLBs have one material per primitive
        // [C53] node names from the mesh up to (not incl.) the root: catalog `lift` raises a named node (MapPieceWorld)
        const path = [];
        for (let o = mesh; o && o !== root; o = o.parent) path.push(o.name);
        parts.push({ geometry: mesh.geometry, material: mesh.material, path,
          matrix: new THREE.Matrix4().multiplyMatrices(inverse, mesh.matrixWorld),
          glow: isGlowMaterial(mesh.material) && !mesh.material.userData?.detailAtlas });   // atlas facades are no glow parts
      }
      out.set(key, { file: e.file, root: e.root, parts });
    }
    return out;
  }

  /** Starts loading everything (all mech types + map objects); resolves when all finished */
  loadAll() {
    return Promise.all([this.loadMechs(), this.loadMapObjects()]);
  }

  // ---- use ---------------------------------------------------------------------------------------------------------

  /** Ids of the mech types in the catalog (empty until the catalog is loaded) */
  mechTypeIds() {
    return Object.keys(this.#catalog?.mechTypes ?? {});
  }

  hasMech(typeId) {
    return this.mechTypes.has(typeId);
  }

  /** MechType (measured info, create()) or null while it is not loaded */
  getMechType(typeId) {
    return this.mechTypes.get(typeId) ?? null;
  }

  /** New MechModel in a team colour, or null while the type is not loaded (draw the grey fallback meanwhile) */
  createMech(typeId, teamColor) {
    return this.mechTypes.get(typeId)?.create(teamColor) ?? null;
  }

  /**
   * Team version of a source material (shared per source material and colour); a material without the team tag is returned
   * as it is. colour = 0xRRGGBB / '#rrggbb' / THREE.Color.
   */
  teamMaterial(source, color) {
    if (source.userData?.runtimeColor !== MODEL_TEAM_PAINT.tag) return source;
    _color.set(color);
    const key = `${source.uuid}|${_color.getHexString()}`;
    let material = this.#teamMaterials.get(key);
    if (!material) {
      material = source.clone();
      paintColor(_color, material.color);
      if (material.emissive && source.emissive) paintGlow(source.emissive, _color, material.emissive);
      this.#teamMaterials.set(key, material);
      this.#materials.add(material);
    }
    return material;
  }

  /** Frees every geometry, material and texture of the library (mechs / map objects built from it must be gone first) */
  dispose() {
    this.#disposed = true;
    this.#freeAll();
    this.#teamMaterials.clear();
    this.#jobs.clear();
    this.#scenes.clear();
    this.mechTypes.clear();
    this.mapModels.clear();
    this.mapModelList.length = 0;
    this.mapReady = false;
  }

  // ---- internals ---------------------------------------------------------------------------------------------------

  /** One shared job per key; a failure is logged, remembered in `failed` and resolves to null (a later call tries again) */
  #job(key, run) {
    let job = this.#jobs.get(key);
    if (!job) {
      job = run().catch((err) => {
        console.warn(`[models] ${key}:`, err);
        this.failed.add(key);
        if (this.#jobs.get(key) === job) this.#jobs.delete(key);
        return null;
      });
      this.#jobs.set(key, job);
    }
    return job;
  }

  /** Loads a GLB once and resolves to the glTF scene that holds the nodes (a Blender export may leave the default scene empty) */
  #loadScene(path) {
    let job = this.#scenes.get(path);
    if (!job) {
      job = this.#loader.loadAsync(new URL(path, this.rootUrl).href).then((gltf) => {
        const scene = gltf.scene.children.length ? gltf.scene : (gltf.scenes.find((s) => s.children.length) ?? gltf.scene);
        this.#prepare(scene);
        if (this.#disposed) this.#freeAll();
        return scene;
      }).catch((err) => {
        this.#scenes.delete(path);   // a failed file may be tried again by a later load
        throw err;
      });
      this.#scenes.set(path, job);
    }
    return job;
  }

  /** Registers geometries / materials / textures for dispose and simplifies materials on low quality */
  #prepare(scene) {
    const swapped = new Map();
    scene.traverse((o) => {
      if (!o.isMesh) return;
      this.#geometries.add(o.geometry);
      if (Array.isArray(o.material)) {
        o.material = o.material.map((m) => this.#register(m, swapped));
      } else {
        o.material = this.#register(o.material, swapped);
      }
    });
  }

  #register(material, swapped) {
    let out = swapped.get(material);
    if (out) return out;
    out = material;
    if (this.simple && material.isMeshPhysicalMaterial) {
      out = new THREE.MeshStandardMaterial();
      out.copy(material);
      material.dispose();
    }
    swapped.set(material, out);
    this.#materials.add(out);
    for (const value of Object.values(out)) {
      if (value && value.isTexture) this.#textures.add(value);
    }
    return out;
  }

  #freeAll() {
    for (const g of this.#geometries) g.dispose();
    for (const m of this.#materials) m.dispose();
    for (const t of this.#textures) t.dispose();
    this.#geometries.clear();
    this.#materials.clear();
    this.#textures.clear();
  }

  /** Size and parts (geometry, material, matrix in the model frame) of one map model */
  #measureMapModel(id, file, root) {
    const { box, meshes } = measureTree(root);
    const size = box.getSize(new THREE.Vector3());
    const centre = box.getCenter(new THREE.Vector3());
    const parts = [];
    for (const mesh of meshes) {
      const glow = !Array.isArray(mesh.material) && isGlowMaterial(mesh.material);
      parts.push({ geometry: mesh.geometry, material: mesh.material, matrix: mesh.matrixWorld.clone(), glow });
    }
    return { id, file, size, centre: { x: centre.x, z: centre.z }, minY: box.min.y, parts };
  }
}
