// STEEL MEN: Crew - loader of the Defense monster models (block C80): models/monsters/<file>.glb made by
// blender/monsters/build_monster.py (docs/monsters/GUIDE.md). One model = rigid pieces per bone, no skinning:
//   mesh nodes  lod<n>__<bone>__<role>[__t<k>][__x]   vertices in the model's rest pose, in the unit space of
//                                                       monsterShapes.js (height 1, front -Z), smooth normals
//   empty nodes bone__<bone>__<parent>                 the bone pivot ('root' = the ground frame)
// Every LOD is merged into ONE BufferGeometry with the vertex attribute `monInfo` = (bone index in MONSTER_BONES, role
// index in MONSTER_ROLES, growth tier 0..4): MonstersView draws all monsters of a family with one instanced draw call
// per LOD and poses the pieces in the vertex shader.
//
//   const models = new MonsterModels();                 // one per MonstersView (a "lease" on the shared cache)
//   models.load('thrall').then((model) => { ... });   // model | null (missing / broken file: console.warn, never rejects)
//   models.dispose();                                   // gives the geometries back (also ones that arrive later)
// model = { file, lods: [BufferGeometry, ...] (LOD0 first), bones: { name: { at: [x, y, z], parent } }, tris: [...],
//           skin, paint }
// [C119] Optional vertex attributes of the clean Defense models (blender/monsters/monster_common.py, families with the
// keys 'skin' / 'paint'; docs/notes/c119-animal-motion.md):
//   _MONB (primary bone, second bone, weight of the second) - indices into MONSTER_BONES: the primary replaces the node
//         bone in monInfo.x, the rest -> attribute monSkin (bone2, w2); model.skin = true
//   _MONC fixed sRGB colour of the part (from the reference image) -> monPaintC (linear)
//   _MONP (tier tint mask 0..1, or -1 = the old role colour; baked shade) -> monPaintK; model.paint = true
// Pieces without them (eyes, growths) get bone2 = own bone, w2 0, mask -1, shade 1. Models without any of them
// (Monster Hunter, older files) are merged exactly as before (no extra attributes).
//
// [C80 review] Shared cache: a GLB is downloaded, parsed and merged ONCE per page (module level, CACHE), not per round.
// The cache keeps the CPU copy for the page's lifetime (~2 x 3k + 0.9k vertices per model, a few hundred kB) - cheap
// and a new round / a new Defense starts with the model at once. A lease hands out the cached geometries to one view
// (that view adds its per-instance attributes monA / monB to them); a second view alive at the same time gets clones.
// dispose() of a lease removes its instance attributes and frees the GPU buffers (geometry.dispose(); three uploads
// them again when the next view draws), clones are freed completely. clearMonsterModelCache() drops the CPU copies
// too (nothing calls it today; leases still out keep working with what they have).
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DEFENSE_VIEW, MODEL_ROOT_URL } from '../../config.js';
import { MONSTER_BONES, MONSTER_ROLES } from './monsterShapes.js';

const NODE_PIECE = /^lod(\d+)$/;
const _v = new THREE.Vector3();
const _c = new THREE.Color();   // [C119] sRGB -> linear of the fixed part colours

const CACHE = new Map();   // file -> { job: Promise<model | null>, users: number }
let loader = null;

/** Parsed model of a file, loaded once per page (null = missing / broken) */
function cached(file) {
  let entry = CACHE.get(file);
  if (!entry) {
    loader ??= new GLTFLoader();
    const job = loader.loadAsync(MonsterModels.url(file))
      .then((gltf) => buildModel(file, gltf))
      .catch((err) => { console.warn(`[MonsterModels] ${file}: ${err?.message ?? err} - procedural shape stays`); return null; });
    entry = { job, users: 0 };
    CACHE.set(file, entry);
  }
  return entry;
}

/** Drops the CPU copies of every cached model (leases still out keep their geometries) */
export function clearMonsterModelCache() {
  CACHE.clear();
}

export class MonsterModels {
  #leases = [];              // { entry, lods, shared }
  #jobs = new Map();         // file -> promise of this lease's model
  #disposed = false;

  /** URL of a model file (relative to the project root, works as the RTS lab too) */
  static url(file) {
    return new URL(`${DEFENSE_VIEW.models.dir}${file}.glb`, MODEL_ROOT_URL).href;
  }

  /** Starts loading once per file (shared cache); resolves to this lease's model or null */
  load(file) {
    let job = this.#jobs.get(file);
    if (!job) {
      const entry = cached(file);
      job = entry.job.then((model) => {
        if (!model || this.#disposed) return null;
        const shared = entry.users === 0;   // a second view alive at once gets its own copies
        entry.users++;
        const lods = shared ? model.lods : model.lods.map((g) => g.clone());
        this.#leases.push({ entry, lods, shared });
        return { file: model.file, lods, bones: model.bones, tris: model.tris, skin: model.skin, paint: model.paint };
      });
      this.#jobs.set(file, job);
    }
    return job;
  }

  dispose() {
    this.#disposed = true;
    for (const lease of this.#leases) {
      for (const g of lease.lods) {
        if (lease.shared) { g.deleteAttribute('monA'); g.deleteAttribute('monB'); }
        g.dispose();   // shared: GPU buffers only (the CPU copy stays cached); clone: all of it
      }
      lease.entry.users--;
    }
    this.#leases.length = 0;
    this.#jobs.clear();
  }
}

/** glTF scene -> model (merged LOD geometries + bone pivots), or null */
function buildModel(file, gltf) {
  { // (one block: the body kept its indentation from the former method)
    const root = gltf.scene;
    root.updateMatrixWorld(true);
    const lods = [];      // per LOD: list of { geo, matrix, info }
    const bones = {};
    let skin = false, paint = false;   // [C119] the file carries two-bone weights / fixed part colours
    root.traverse((o) => {
      const parts = o.name.split('__');
      if (parts[0] === 'bone' && parts.length >= 2 && !o.isMesh) {
        if (!MONSTER_BONES.includes(parts[1])) { console.warn(`[MonsterModels] ${file}: unknown bone ${parts[1]}`); return; }
        o.getWorldPosition(_v);
        bones[parts[1]] = { at: [_v.x, _v.y, _v.z], parent: parts[2] ?? 'root' };
        return;
      }
      if (!o.isMesh) return;
      const m = NODE_PIECE.exec(parts[0]);
      if (!m || parts.length < 3) return;
      const bone = MONSTER_BONES.indexOf(parts[1]);
      const role = MONSTER_ROLES.indexOf(parts[2]);
      if (bone < 0 || role < 0) { console.warn(`[MonsterModels] ${file}: skipped node ${o.name}`); return; }
      const tier = parts[3]?.startsWith('t') ? Number(parts[3].slice(1)) || 0 : 0;
      const lod = Number(m[1]);
      (lods[lod] ??= []).push({ geo: o.geometry, matrix: o.matrixWorld, info: [bone, role, tier] });
      if (o.geometry.attributes._monb) skin = true;      // [C119]
      if (o.geometry.attributes._monc && o.geometry.attributes._monp) paint = true;
    });
    const out = { file, lods: [], bones, tris: [], skin, paint };
    for (let l = 0; l < lods.length; l++) {
      if (!lods[l]) continue;
      const geo = mergePieces(lods[l], skin, paint, file, bones);
      out.lods.push(geo);
      out.tris.push(geo.index.count / 3);
    }
    // the glTF copies are no longer needed (only the merged geometries are kept)
    root.traverse((o) => {
      if (!o.isMesh) return;
      o.geometry.dispose();
      for (const mt of Array.isArray(o.material) ? o.material : [o.material]) mt?.dispose();
    });
    if (!out.lods.length || !bones.body) {
      for (const g of out.lods) g.dispose();
      console.warn(`[MonsterModels] ${file}: no LOD pieces or no body pivot - procedural shape stays`);
      return null;
    }
    return out;
  }
}

/**
 * One BufferGeometry from the pieces of a LOD: position, normal, monInfo (bone, role, tier), uint32 / uint16 index;
 * [C119] + monSkin (bone2, w2) when `skin`, monPaintC (linear rgb) + monPaintK (mask, shade) when `paint`
 */
function mergePieces(pieces, skin = false, paint = false, file = '', bones = {}) {
  let verts = 0, idx = 0;
  for (const p of pieces) {
    verts += p.geo.attributes.position.count;
    idx += p.geo.index ? p.geo.index.count : p.geo.attributes.position.count;
  }
  const pos = new Float32Array(verts * 3);
  const nrm = new Float32Array(verts * 3);
  const info = new Float32Array(verts * 3);
  const sk = skin ? new Float32Array(verts * 2) : null;    // [C119]
  const pc = paint ? new Float32Array(verts * 3) : null;
  const pk = paint ? new Float32Array(verts * 2) : null;
  const index = verts > 65535 ? new Uint32Array(idx) : new Uint16Array(idx);
  const nm = new THREE.Matrix3();
  let vo = 0, io = 0;
  for (const p of pieces) {
    const P = p.geo.attributes.position;
    const N = p.geo.attributes.normal;
    nm.getNormalMatrix(p.matrix);
    for (let i = 0; i < P.count; i++) {
      _v.fromBufferAttribute(P, i).applyMatrix4(p.matrix);
      pos[(vo + i) * 3] = _v.x; pos[(vo + i) * 3 + 1] = _v.y; pos[(vo + i) * 3 + 2] = _v.z;
      if (N) _v.fromBufferAttribute(N, i).applyMatrix3(nm).normalize(); else _v.set(0, 1, 0);
      nrm[(vo + i) * 3] = _v.x; nrm[(vo + i) * 3 + 1] = _v.y; nrm[(vo + i) * 3 + 2] = _v.z;
      info[(vo + i) * 3] = p.info[0]; info[(vo + i) * 3 + 1] = p.info[1]; info[(vo + i) * 3 + 2] = p.info[2];
    }
    if (sk) {   // [C119] primary bone from _MONB (the node bone when absent / out of range), second bone + weight
      const B = p.geo.attributes._monb;
      for (let i = 0; i < P.count; i++) {
        let b1 = p.info[0], b2 = b1, w2 = 0;
        if (B) {
          const x = Math.round(B.getX(i)), y = Math.round(B.getY(i));
          if (x >= 0 && x < MONSTER_BONES.length && y >= 0 && y < MONSTER_BONES.length
              && bones[MONSTER_BONES[x]] && bones[MONSTER_BONES[y]]) { b1 = x; b2 = y; w2 = B.getZ(i); }
          else if (i === 0) console.warn(`[MonsterModels] ${file}: bone index out of the model's bones - rigid piece`);
        }
        info[(vo + i) * 3] = b1;
        sk[(vo + i) * 2] = b2; sk[(vo + i) * 2 + 1] = w2;
      }
    }
    if (pc) {   // [C119] fixed colour (sRGB in the file -> linear), tint mask, shade; -1 = the role colour as before
      const C = p.geo.attributes._monc, K = p.geo.attributes._monp;
      for (let i = 0; i < P.count; i++) {
        if (C && K) {
          _c.setRGB(C.getX(i), C.getY(i), C.getZ(i), THREE.SRGBColorSpace);
          pc[(vo + i) * 3] = _c.r; pc[(vo + i) * 3 + 1] = _c.g; pc[(vo + i) * 3 + 2] = _c.b;
          pk[(vo + i) * 2] = K.getX(i); pk[(vo + i) * 2 + 1] = K.getY(i);
        } else {
          pc[(vo + i) * 3] = 1; pc[(vo + i) * 3 + 1] = 1; pc[(vo + i) * 3 + 2] = 1;
          pk[(vo + i) * 2] = -1; pk[(vo + i) * 2 + 1] = 1;
        }
      }
    }
    if (p.geo.index) {
      const I = p.geo.index;
      for (let i = 0; i < I.count; i++) index[io + i] = I.getX(i) + vo;
      io += I.count;
    } else {
      for (let i = 0; i < P.count; i++) index[io + i] = vo + i;
      io += P.count;
    }
    vo += P.count;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  geo.setAttribute('monInfo', new THREE.BufferAttribute(info, 3));
  if (sk) geo.setAttribute('monSkin', new THREE.BufferAttribute(sk, 2));          // [C119]
  if (pc) { geo.setAttribute('monPaintC', new THREE.BufferAttribute(pc, 3)); geo.setAttribute('monPaintK', new THREE.BufferAttribute(pk, 2)); }
  geo.setIndex(new THREE.BufferAttribute(index, 1));
  geo.computeBoundingSphere();
  return geo;
}
