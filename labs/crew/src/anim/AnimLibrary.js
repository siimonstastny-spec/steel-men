// STEEL MEN: Crew - animation library of the RTS robot skeleton (block C57). Copied from RTS src/anim/AnimLibrary.js and
// adapted (own code of Crew from now on): one skeleton GLB (node animations, no skinning) with ~120 clips; the nodes of a
// MechModel's parts are paired with the skeleton nodes by their rest position (nearest node within bindMaxDistance), the
// clips are re-targeted onto them (rotations + the pelvis offset). Re-targeted clips are cached PER MECH TYPE, not per mech.
//
//   const lib = await loadAnimLibrary();          // once per page (shared promise); getAnimLibrary() = loaded or null
//   const animator = lib.createAnimator(mechModel);   // src/anim/MechAnimator.js
//
// Differences from the RTS: data in data/animation.json (paths, segment roots, weapon -> clip table, marks); the torso body
// of a MechModel is not under the pelvis and the arms are not under the torso body (MechModel builds them from groups), so
// the clip's pelvis motion drives MechModel.torsoBase and the torso rotation drives MechModel.torsoLean (re-expressed in the
// arena frame); the arms sit in torsoLean and follow. Nodes socket_* / pst_* (pistons, RTS RIG-V2) are never paired.
// Weapon sections are ranges (from / to) of the ORIGINAL clips, never baked: src/anim/source.js turns them into the marks
// (raiseFrom / ready / hit / end) and checks every clip's source reference (fingerprint) on load -> this.sourceWarnings.
// [C62] V2 parts: MechType.boneMap (data/models-v2.json bones: joint group name -> skeleton node) pairs the joint groups
// explicitly; nodes without an entry fall back to the nearest rest position (M1 parts: boneMap null = all nearest).
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MODEL_ROOT_URL, MODEL_FACING_YAW } from '../config.js';
import { ANIM_DATA_PATH, ANIM_NODES } from '../config/anim.js';   // until config.js re-exports it
import { markGltfNodes } from './rest.js';
import { verifySources } from './source.js';
import { MechAnimator } from './MechAnimator.js';

/** Segments of a mech: legs (pelvis + legs + torso base), torso (lean + torso nodes), the two arms (Crew sides) */
export const ANIM_SEGMENTS = ['legs', 'torso', 'armL', 'armR'];

const FACING = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), MODEL_FACING_YAW);
const FACING_INV = FACING.clone().invert();

let shared = null;        // promise of the page's library
let sharedLib = null;     // the library once loaded
let sharedFailed = false; // the last load failed: getAnimLibrary() does not try again by itself (loadAnimLibrary() does)

/**
 * The page's animation library (skeleton + data), loaded once. Never rejects: resolves to null (logged) when the
 * skeleton or the data cannot be read - the views then keep their old fixed poses.
 * @param {object} [options] { rootUrl, data (object instead of fetching data/animation.json) } - only the first call counts
 */
export function loadAnimLibrary(options = {}) {
  shared ??= AnimLibrary.load(options).then((lib) => { sharedLib = lib; sharedFailed = false; return lib; }).catch((err) => {
    console.warn('[anim] library:', err);
    shared = null;          // an explicit later call tries again
    sharedFailed = true;
    return null;
  });
  return shared;
}

/** The loaded library or null (starts loading on the first call; after a failed load it stays null) */
export function getAnimLibrary() {
  if (!sharedLib && !shared && !sharedFailed) loadAnimLibrary();
  return sharedLib;
}

export class AnimLibrary {
  /** Loads data/animation.json and the skeleton; resolves to an AnimLibrary (rejects on a missing file) */
  static async load({ rootUrl = MODEL_ROOT_URL, data = null } = {}) {
    let d = data;
    if (!d) {
      const res = await fetch(new URL(ANIM_DATA_PATH, rootUrl));
      if (!res.ok) throw new Error(`${ANIM_DATA_PATH}: HTTP ${res.status}`);
      d = await res.json();
    }
    const gltf = await new GLTFLoader().loadAsync(new URL(d.skeleton, rootUrl).href);
    markGltfNodes(gltf);
    return new AnimLibrary(d, gltf);
  }

  /**
   * @param {object} data  data/animation.json
   * @param {object} gltf  loaded skeleton (nodes marked by markGltfNodes)
   */
  constructor(data, gltf) {
    this.data = data;
    this.skeleton = gltf.scene.children.length ? gltf.scene : (gltf.scenes.find((s) => s.children.length) ?? gltf.scene);
    this.clips = new Map(gltf.animations.map((c) => [c.name, c]));
    // pelvis height in the stand clip: the pelvis offset of other legs is counted from it (RTS pelvisRef)
    const legsRoot = data.roots.legs;
    const stand = this.clips.get(data.locomotion.stand)?.tracks.find((t) => t.name === `${legsRoot}.position`);
    const restP = this.skeleton.getObjectByName(legsRoot)?.userData.rest?.p ?? [0, 0, 0];
    this.pelvisRef = stand ? new THREE.Vector3().fromArray(stand.values, 0) : new THREE.Vector3().fromArray(restP);
    this.skipPrefixes = data.skipNodePrefixes ?? ['socket_'];
    this.maxDist2 = (data.bindMaxDistance ?? 6) ** 2;
    this.missing = new Set();          // clip names asked for but not in the skeleton (warned once)
    this.types = new WeakMap();        // MechType -> TypeBinding
    // source references (src/anim/source.js): sections -> marks on the weapon entries, fingerprints vs. the skeleton
    this.sourceWarnings = verifySources(data, (n) => this.clips.get(n));
    for (const w of this.sourceWarnings) console.warn(`[anim] ${w}`);
  }

  /** Clip of the skeleton or null (warns once per name) */
  sourceClip(name) {
    const c = this.clips.get(name);
    if (!c && !this.missing.has(name)) { this.missing.add(name); console.warn(`[anim] clip "${name}" not in the skeleton`); }
    return c ?? null;
  }

  /** Weapon entry of data.weapons for a Crew weapon type (null = no clips: the arm only follows walk / stand) */
  weapon(type) {
    const w = type ? this.data.weapons?.[type] : null;
    return w && typeof w === 'object' ? w : null;
  }

  /** New animator of a MechModel (binding of its type built on the first one) */
  createAnimator(model) {
    return new MechAnimator(this, model);
  }

  /** Binding of the model's type (built from this model's nodes the first time, then shared by every mech of the type) */
  bindingFor(model) {
    const type = model.mechType;
    let b = this.types.get(type);
    if (!b) { b = new TypeBinding(this, model); this.types.set(type, b); }
    return b;
  }

  /** Drops the cached clips (they hold no GPU data; the mechs animated with them must be gone) */
  dispose() {
    this.types = new WeakMap();
    // the skeleton GLB may carry helper meshes: free their GPU data (the skeleton is never added to a scene)
    this.skeleton?.traverse((o) => {
      o.geometry?.dispose();
      const mats = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
      for (const m of mats) {
        for (const k of Object.keys(m)) if (m[k]?.isTexture) m[k].dispose();
        m.dispose();
      }
    });
    if (sharedLib === this) { sharedLib = null; shared = null; }
  }

  // ---- binding (load / first mech of a type only: allocates) -------------------------------------------------------

  /** Non-socket node children of a node (marked glTF nodes or the extra groups of a MechModel) */
  nodeChildren(o) {
    return o.children.filter((c) => c.userData.gltfNode && !this.skipPrefixes.some((p) => c.name.startsWith(p)));
  }

  /**
   * Pairs a part tree with a skeleton subtree (RTS bindTree). out: skeleton node name -> [entry]; entry = { name (target
   * node name), restP, restQ, skelRestInv, mode: 'node' | 'delta', pelvis, base }.
   */
  bindTree(partNode, skelNode, stops, out, rootEntry = null, boneMap = null) {
    const rest = partNode?.userData.rest;
    const skelRest = skelNode?.userData.rest;
    if (!rest || !skelRest) return;
    const entry = rootEntry ?? {
      name: partNode.name, mode: 'node', pelvis: false, base: null,
      restP: new THREE.Vector3().fromArray(rest.p),
      restQ: new THREE.Quaternion().fromArray(rest.q),
    };
    entry.skelRestInv = new THREE.Quaternion().fromArray(skelRest.q).invert();
    if (!out.has(skelNode.name)) out.set(skelNode.name, []);
    out.get(skelNode.name).push(entry);
    const skelKids = this.nodeChildren(skelNode).filter((n) => !stops.has(n.name));
    const used = new Set();
    const p = new THREE.Vector3();
    const s = new THREE.Vector3();
    for (const child of this.nodeChildren(partNode)) {
      // [C62] explicit pairing (V2 joint groups, data/models-v2.json bones): the named skeleton child, no distance check
      const named = boneMap && Object.hasOwn(boneMap, child.name) ? boneMap[child.name] : null;
      if (named) {
        const k = skelKids.find((n) => n.name === named && !used.has(n));
        if (k) { used.add(k); this.bindTree(child, k, stops, out, null, boneMap); }
        continue;   // not under this skeleton node: stays still (reported as unbound)
      }
      p.fromArray(child.userData.rest.p);
      let best = null;
      let bestDist = Infinity;
      for (const k of skelKids) {
        if (used.has(k)) continue;
        const d = p.distanceToSquared(s.fromArray(k.userData.rest.p));
        if (d < bestDist) { bestDist = d; best = k; }
      }
      // a node with no skeleton counterpart nearby (an extra gun, a turret) stays still instead of taking a wrong clip
      if (!best || bestDist > this.maxDist2) continue;
      used.add(best);
      this.bindTree(child, best, stops, out, null, boneMap);
    }
  }

  /**
   * Re-targets one skeleton clip onto the entries of a segment (a new AnimationClip whose tracks address target nodes by
   * name; resolved under the action's root). scale = metres per model unit (the torso base moves in metres).
   */
  retarget(src, entries, scale, name) {
    const tracks = [];
    const q = new THREE.Quaternion();
    const v = new THREE.Vector3();
    for (const t of src.tracks) {
      const dot = t.name.lastIndexOf('.');
      const list = entries.get(t.name.slice(0, dot));
      if (!list) continue;
      const prop = t.name.slice(dot + 1);
      for (const b of list) {
        if (prop === 'quaternion') {
          const out = t.values.slice();
          for (let i = 0; i < out.length; i += 4) {
            q.fromArray(out, i).multiply(b.skelRestInv);
            if (b.mode === 'node') q.multiply(b.restQ);
            else q.premultiply(FACING).multiply(FACING_INV);   // a change of the model frame, said in the arena frame
            q.toArray(out, i);
          }
          tracks.push(new THREE.QuaternionKeyframeTrack(`${b.name}.quaternion`, t.times, out));
        } else if (prop === 'position' && b.pelvis) {
          const out = t.values.slice();
          const ref = this.pelvisRef;
          for (let i = 0; i < out.length; i += 3) {
            v.set(out[i] - ref.x, out[i + 1] - ref.y, out[i + 2] - ref.z);
            if (b.mode === 'node') v.add(b.restP);                       // model units, inside the scaled wrap
            else v.multiplyScalar(scale).applyQuaternion(FACING).add(b.base);   // metres, arena frame
            v.toArray(out, i);
          }
          tracks.push(new THREE.VectorKeyframeTrack(`${b.name}.position`, t.times, out));
        }
      }
    }
    return new THREE.AnimationClip(name, src.duration, tracks);
  }
}

/** Bindings and re-targeted clips of one mech type */
class TypeBinding {
  constructor(lib, model) {
    this.lib = lib;
    this.scale = model.mechType.scale;
    this.clips = new Map();    // `${clip}|${segment}|${copy}` -> AnimationClip
    this.entries = {};         // segment -> Map(skeleton node name -> [entry])
    this.unbound = [];         // part nodes without a skeleton pair (dev page / tests)
    const roots = lib.data.roots;
    const skel = (n) => lib.skeleton.getObjectByName(n);
    const r = model.animRoots;
    const map = model.mechType.boneMap ?? null;   // [C62] V2: joint group -> skeleton node (data), else nearest rest position
    // legs: the pelvis node + the torso base group (follows the pelvis in the arena frame, pivot at the torso mount)
    const legs = new Map();
    const pelvisRest = r.legs.userData.rest ?? { p: [0, 0, 0], q: [0, 0, 0, 1] };   // unmarked (old library): see the check below
    if (!r.legs.userData.rest) console.warn(`[anim] ${model.mechType.id}: part nodes carry no rest pose (ModelLibrary must mark them)`);
    const pelvisEntry = { name: r.legs.name, mode: 'node', pelvis: true, base: null,
      restP: new THREE.Vector3().fromArray(pelvisRest.p), restQ: new THREE.Quaternion().fromArray(pelvisRest.q) };
    lib.bindTree(r.legs, skel(roots.legs), new Set([roots.torso]), legs, pelvisEntry, map);
    const follow = { name: ANIM_NODES.torsoBase, mode: 'delta', pelvis: true, base: model.torsoBase.position.clone(),
      restP: null, restQ: null, skelRestInv: pelvisEntry.skelRestInv };
    if (follow.skelRestInv) legs.get(roots.legs)?.push(follow);
    this.entries.legs = legs;
    // torso: the torso body's own rotation -> the lean group; its child nodes (head...) as they are
    const torso = new Map();
    const leanEntry = { name: ANIM_NODES.torsoLean, mode: 'delta', pelvis: false, base: null, restP: null, restQ: null };
    lib.bindTree(r.torso, skel(roots.torso), new Set([roots.armL, roots.armR]), torso, leanEntry, map);
    this.entries.torso = torso;
    // arms (Crew sides)
    for (const side of ['armL', 'armR']) {
      const m = new Map();
      lib.bindTree(r[side], skel(roots[side]), new Set(), m, null, map);
      this.entries[side] = m;
    }
    this.#checkNames(model);
    this.#findUnbound(model);
  }

  /** Re-targeted clip (cached); copy = 0 / 1 (two copies of one clip may play at once: pose cross-fade) or null when missing */
  clip(name, segment, copy = 0) {
    const key = `${name}|${segment}|${copy}`;
    let c = this.clips.get(key);
    if (c === undefined) {
      const src = this.lib.sourceClip(name);
      c = src ? this.lib.retarget(src, this.entries[segment], this.scale, key) : null;
      this.clips.set(key, c);
    }
    return c;
  }

  /** A name that is not unique under its action root would animate the wrong node: drop it (warned) */
  #checkNames(model) {
    const count = (root, name) => { let n = 0; root.traverse((o) => { if (o.name === name) n++; }); return n; };
    for (const seg of ANIM_SEGMENTS) {
      const root = seg === 'armL' || seg === 'armR' ? model[seg] : model.root;
      for (const [skelName, list] of this.entries[seg]) {
        const ok = list.filter((e) => count(root, e.name) === 1);
        if (ok.length !== list.length) console.warn(`[anim] ${model.mechType.id}: node name not unique in ${seg}, not animated`);
        if (ok.length) this.entries[seg].set(skelName, ok); else this.entries[seg].delete(skelName);
      }
    }
  }

  #findUnbound(model) {
    const bound = new Set();
    for (const seg of ANIM_SEGMENTS) for (const list of this.entries[seg].values()) for (const e of list) bound.add(e.name);
    const r = model.animRoots;
    for (const seg of ANIM_SEGMENTS) {
      r[seg].traverse((o) => {
        if (o === r.torso) return;   // the torso body itself drives the lean group
        if (o.userData.gltfNode && !this.lib.skipPrefixes.some((p) => o.name.startsWith(p)) && !bound.has(o.name)) {
          this.unbound.push(`${seg}:${o.name}`);
        }
      });
    }
  }
}
