// Steel Men – 3D "hologram" of a mech standing in an assembly bay: the assembly preview and the mech being
// assembled. Static models (no animation, no stats, not pickable) put together like ModularMech (legs → torso
// socket → arm sockets). Each slot shows either its real part or a Frame placeholder (parts not installed yet);
// a slot without a model stays empty. Look: HOLOGRAM in config.js.
import * as THREE from 'three';
import { loadModel } from '../core/AssetLoader.js';
import { SOCKETS, HOLOGRAM } from '../config.js';
import { resetPose } from '../anim/AnimLibrary.js';
import { isLocal } from '../core/LocalPlayer.js';
import { partStats } from '../data/Stats.js';
import { mechV2On, loadMechV2Catalog, partModel, partAsset, requestLevel, onMechV2Release, SLOT_SIDE } from './v2/MechV2Assets.js';

// ---------------------------------------------------------------- [V2R-W2c] V2 LOD0 static geometry
// A V2 part (joint table + batches with vertices in their joint's frame) is turned into ONE static geometry in the file
// frame (joint rest transforms applied) and shared by every hologram of the part. The hologram mesh scales it by the
// faction scale (game height) and places it at the V2 attach points, exactly like MechV2Visual at rest.
const v2Geometry = new Map(); // model path -> BufferGeometry (file frame)
const _v = new THREE.Vector3();
const _m = new THREE.Matrix4();

function staticGeometry(asset) {
  let geo = v2Geometry.get(asset.path);
  if (geo) return geo;
  const rest = asset.joints.map((j) => (j.frame ? j.frame.clone().invert() : new THREE.Matrix4().makeTranslation(j.pivot.x, j.pivot.y, j.pivot.z)));
  const batches = asset.levels[0].batches;
  let vertices = 0;
  let indices = 0;
  for (const b of batches) {
    vertices += b.geometry.attributes.position.count;
    indices += b.geometry.index ? b.geometry.index.count : b.geometry.attributes.position.count;
  }
  const pos = new Float32Array(vertices * 3);
  const index = new Uint32Array(indices);
  let v0 = 0;
  let i0 = 0;
  for (const b of batches) {
    const g = b.geometry;
    const p = g.attributes.position;
    const jt = g.attributes.aJoint;
    for (let k = 0; k < p.count; k++) {
      _m.copy(rest[jt.getX(k)] ?? rest[0]);
      _v.fromBufferAttribute(p, k).applyMatrix4(_m).toArray(pos, (v0 + k) * 3);
    }
    if (g.index) for (let k = 0; k < g.index.count; k++) index[i0 + k] = g.index.getX(k) + v0;
    else for (let k = 0; k < p.count; k++) index[i0 + k] = v0 + k;
    v0 += p.count;
    i0 += g.index ? g.index.count : p.count;
  }
  geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setIndex(new THREE.BufferAttribute(index, 1));
  v2Geometry.set(asset.path, geo);
  return geo;
}

// [V2R-W5] released V2 assets (map change): their cached static geometry leaves the GPU too (module lifetime listener)
onMechV2Release((assets) => {
  for (const a of assets) {
    const g = v2Geometry.get(a.path);
    if (!g) continue;
    g.dispose();
    v2Geometry.delete(a.path);
  }
});

/** Releases the shared V2 hologram geometries (page teardown; no hologram may be alive) */
export function disposeHologramGeometry() {
  for (const g of v2Geometry.values()) g.dispose();
  v2Geometry.clear();
}

/** V2 asset (LOD0 loaded) of a part model path of a slot, or null (no V2 model → today's hologram). Async: loads it. */
async function v2AssetOf(path, slot) {
  let stats;
  try { stats = partStats(path, slot); } catch { return null; }
  const model = partModel({ stats }, slot, stats.race, true); // [V2R-W5] quiet: a hologram query is no reason to warn
  if (!model) return null;
  await requestLevel(model, 0);
  return partAsset(model);
}

/** Attach point of the torso on the legs (mech frame, feet on y = 0) */
export function legsWaist(legs, out) {
  const { waist } = legs.pivots;
  return out.set(waist.x, waist.y - legs.minY, waist.z).multiplyScalar(legs.scale);
}

/** Attach point of an arm slot on the torso, relative to the torso's waist pivot (mech frame units) */
export function shoulderOffset(torso, slot, out) {
  const t = torso.pivots;
  const s = SLOT_SIDE[slot] === 'plusX' ? t.shoulderPlusX : t.shoulderMinusX;
  return out.set(s.x - t.waist.x, s.y - t.waist.y, s.z - t.waist.z).multiplyScalar(torso.scale);
}

/** Mesh of a V2 part placed so that its reference point (file frame) lies at `anchor` (mech frame) */
function v2Mesh(asset, ref, anchor, material) {
  const mesh = new THREE.Mesh(staticGeometry(asset), material);
  mesh.scale.setScalar(asset.scale);
  mesh.position.set(anchor.x - ref.x * asset.scale, anchor.y - ref.y * asset.scale, anchor.z - ref.z * asset.scale);
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  mesh.raycast = () => {};
  return mesh;
}

/**
 * Who may see an assembly hologram of a bay owned by `ownerTeam`: its owner (and allies once the game has
 * alliances – extend here). An enemy who sees the building does not see the mech inside it. null owner = shown.
 */
export function hologramVisibleToLocal(ownerTeam) {
  return ownerTeam == null || isLocal(ownerTeam);
}

const SLOTS = ['legs', 'torso', 'leftArm', 'rightArm'];

export class MechHologram extends THREE.Group {
  constructor() {
    super();
    this.key = '';          // signature of the shown models (rebuilt only when it changes)
    this.building = null;   // pending rebuild (models load asynchronously)
    this.time = 0;
    this.owner = null;      // team of the bay (set it when a hologram may be created for a non-local bay) – see hologramVisibleToLocal
    this.materials = {
      part: new THREE.MeshBasicMaterial({ color: HOLOGRAM.partColor, transparent: true, opacity: HOLOGRAM.partOpacity,
        depthWrite: false, blending: THREE.AdditiveBlending }),
      frame: new THREE.MeshBasicMaterial({ color: HOLOGRAM.frameColor, transparent: true, opacity: HOLOGRAM.frameOpacity,
        depthWrite: false, blending: THREE.AdditiveBlending, wireframe: HOLOGRAM.frameWireframe }),
    };
    this.seenByLocal = false; // enemy bay currently visible to the local player (fog) – display only, never read by the simulation
    this.visible = false;
  }

  /**
   * Shows the given models. @param {object} slots  { legs, torso, leftArm, rightArm } → { path, frame } | null
   * (frame = placeholder look). Does nothing when nothing changed.
   */
  show(slots) {
    const key = SLOTS.map((s) => (slots[s] ? `${slots[s].path}${slots[s].frame ? '#f' : ''}` : '-')).join('|');
    this.visible = this.#mayShow();
    if (key === this.key) return;
    this.key = key;
    const job = this.#build(slots).then((root) => {
      if (this.building !== job || !root) return;
      this.clear();
      this.add(root);
    }).catch((err) => console.error(err));
    this.building = job;
  }

  hide() { this.visible = false; }

  // Own bay: always; an enemy bay only while the owner of the view sees it (RobotProduction sets seenByLocal each frame)
  #mayShow() { return hologramVisibleToLocal(this.owner) || this.seenByLocal; }

  update(dt) {
    if (this.key && !this.#mayShow()) this.visible = false; // owner changed / local team switched / bay left the fog view
    if (!this.visible) return;
    this.time += dt;
    const pulse = 1 + HOLOGRAM.pulse * Math.sin(this.time * HOLOGRAM.pulseSpeed);
    this.materials.part.opacity = HOLOGRAM.partOpacity * pulse;
    this.materials.frame.opacity = HOLOGRAM.frameOpacity * pulse;
  }

  dispose() {
    this.removeFromParent();
    Object.values(this.materials).forEach((m) => m.dispose());
  }

  async #build(slots) {
    if (!slots.legs) return null;
    const v2 = await this.#resolveV2(slots);
    const entries = SLOTS.filter((s) => slots[s] && !v2?.[s]);
    const objects = await Promise.all(entries.map((s) => loadModel(slots[s].path)));
    const obj = Object.fromEntries(entries.map((s, i) => [s, objects[i]]));
    for (const s of entries) {
      resetPose(obj[s]);
      const mat = slots[s].frame ? this.materials.frame : this.materials.part;
      obj[s].traverse((o) => { if (o.isMesh) { o.material = mat; o.castShadow = false; o.receiveShadow = false; o.raycast = () => {}; } });
    }
    if (v2) return this.#buildV2(slots, v2, obj);
    const root = new THREE.Group();
    root.add(obj.legs);
    const socket = (parent, name) => parent.getObjectByName(name) ?? parent;
    if (obj.torso) {
      socket(obj.legs, SOCKETS.torso).add(obj.torso);
      for (const s of ['leftArm', 'rightArm']) if (obj[s]) socket(obj.torso, SOCKETS[s]).add(obj[s]);
    }
    // Feet on the group's y = 0 (the legs' origin is in the pelvis)
    root.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(obj.legs);
    obj.legs.position.y = -box.min.y;
    return root;
  }

  /**
   * [V2R-W2c] V2 assets { slot: asset } of the real (non-frame) parts, or null = today's hologram (V2 off, or a real part
   * without a V2 model). Frame placeholders stay stand-in objects.
   */
  async #resolveV2(slots) {
    if (!mechV2On()) return null;
    await loadMechV2Catalog();
    const out = {};
    let any = false;
    for (const s of SLOTS) {
      if (!slots[s] || slots[s].frame) continue;
      const asset = await v2AssetOf(slots[s].path, s);
      if (!asset) return null;
      out[s] = asset;
      any = true;
    }
    return any ? out : null;
  }

  // Mixed hologram: V2 parts are placed at the V2 attach points (as MechV2Visual at rest), frames are stand-in objects
  // put at the same points (their origin = their socket). `obj` = the stand-in objects of the non-V2 slots.
  #buildV2(slots, v2, obj) {
    const root = new THREE.Group();
    const part = this.materials.part;
    const socket = _socket;
    // legs: feet on y = 0
    if (v2.legs) {
      root.add(v2Mesh(v2.legs, _zero.set(0, v2.legs.minY, 0), _origin, part));
      legsWaist(v2.legs, socket);
    } else {
      root.add(obj.legs);
      root.updateMatrixWorld(true);
      obj.legs.position.y = -new THREE.Box3().setFromObject(obj.legs).min.y;
      root.updateMatrixWorld(true);
      socket.setFromMatrixPosition((obj.legs.getObjectByName(SOCKETS.torso) ?? obj.legs).matrixWorld);
    }
    // torso
    const armBase = _armBase.copy(socket);
    if (v2.torso) {
      root.add(v2Mesh(v2.torso, v2.torso.pivots.waist, socket, part));
    } else if (obj.torso) {
      obj.torso.position.copy(socket);
      root.add(obj.torso);
    }
    for (const s of ['leftArm', 'rightArm']) {
      const a = v2[s] ?? obj[s];
      if (!a) continue;
      if (v2.torso) {
        shoulderOffset(v2.torso, s, _v).add(armBase);
        if (v2[s]) root.add(v2Mesh(v2[s], v2[s].joints[0].pivot, _v, part));
        else { obj[s].position.copy(_v); root.add(obj[s]); }
      } else if (obj.torso) {
        if (v2[s]) { // V2 arm on a stand-in torso frame: at the torso's arm socket
          root.updateMatrixWorld(true);
          _v.setFromMatrixPosition((obj.torso.getObjectByName(SOCKETS[s]) ?? obj.torso).matrixWorld);
          root.add(v2Mesh(v2[s], v2[s].joints[0].pivot, _v, part));
        } else (obj.torso.getObjectByName(SOCKETS[s]) ?? obj.torso).add(obj[s]);
      }
    }
    return root;
  }
}

const _socket = new THREE.Vector3();
const _armBase = new THREE.Vector3();
const _zero = new THREE.Vector3();
const _origin = new THREE.Vector3();

/**
 * Hologram of ONE part being mounted on a real mech (service in an assembly bay, Repair.js): it sits in the
 * part's slot of the mech, and the part it replaces is hidden meanwhile. While the real part is being put on
 * (task.mounting – the model loads) the hologram is taken away, so it never counts into the mech's new size.
 */
export class PartHologram {
  constructor() {
    this.material = new THREE.MeshBasicMaterial({ color: HOLOGRAM.partColor, transparent: true, opacity: HOLOGRAM.partOpacity,
      depthWrite: false, blending: THREE.AdditiveBlending });
    this.target = null;   // { mech, slot, path } shown now
    this.object = null;
    this.job = null;
    this.hiddenPart = null; // MechPart whose own meshes are hidden
    this.time = 0;
  }

  /** Shows `path` in the slot of the mech (mounting = the real part is going on: hologram gone, old part still hidden) */
  show(mech, slot, path, { mounting = false } = {}) {
    if (!hologramVisibleToLocal(mech.team)) { this.hide(); return; } // enemy service is not shown
    const t = this.target;
    if (!t || t.mech !== mech || t.slot !== slot || t.path !== path) {
      this.hide();
      this.target = { mech, slot, path };
      this.#setPartHidden(mech.parts[slot] ?? null);
      const job = this.#load(mech, slot, path).then((obj) => {
        if (this.job !== job) return;
        this.object = obj;
      }).catch((err) => console.error(err));
      this.job = job;
    }
    if (mounting) this.object?.removeFromParent();
    else if (this.object && !this.object.parent) this.#mount(mech, slot, this.object);
  }

  hide() {
    this.job = null;
    this.object?.removeFromParent();
    this.object = null;
    this.target = null;
    this.#setPartHidden(null);
  }

  update(dt) {
    if (!this.object) return;
    this.time += dt;
    this.material.opacity = HOLOGRAM.partOpacity * (1 + HOLOGRAM.pulse * Math.sin(this.time * HOLOGRAM.pulseSpeed));
  }

  dispose() { this.hide(); this.material.dispose(); }

  // [V2R-W2c] On a mech drawn by V2 the hologram is the part's V2 LOD0 (static geometry); else the stand-in model
  async #load(mech, slot, path) {
    const asset = mechV2On() && mech.procModel?.isMechV2 ? await v2AssetOf(path, slot) : null;
    if (asset) {
      const mesh = v2Mesh(asset, _zero.set(0, 0, 0), _origin, this.material);
      mesh.userData.v2Asset = asset;
      return mesh;
    }
    const obj = await loadModel(path);
    resetPose(obj);
    obj.traverse((o) => { if (o.isMesh) { o.material = this.material; o.castShadow = false; o.receiveShadow = false; o.raycast = () => {}; } });
    return obj;
  }

  // V2 hologram placement in the mech frame: at the V2 attach points of the mech's current legs / torso (rest pose)
  #mountV2(mech, slot, mesh, asset) {
    const visual = mech.procModel;
    const legs = visual.slots.legs?.asset ?? null;
    const torso = visual.slots.torso?.asset ?? null;
    const s = asset.scale;
    if (slot === 'legs') {
      mesh.position.set(0, -asset.minY * s, 0);
    } else if (legs) {
      legsWaist(legs, _socket);
      if (slot === 'torso') {
        const w = asset.pivots.waist;
        mesh.position.set(_socket.x - w.x * s, _socket.y - w.y * s, _socket.z - w.z * s);
      } else if (torso) {
        shoulderOffset(torso, slot, _v).add(_socket);
        const p = asset.joints[0].pivot;
        mesh.position.set(_v.x - p.x * s, _v.y - p.y * s, _v.z - p.z * s);
      } else return;
    } else return;
    mech.add(mesh);
  }

  // Same place as ModularMech mounts the real part: arm sockets of the torso, torso socket of the legs, legs on the root
  #mount(mech, slot, obj) {
    if (obj.userData.v2Asset) { this.#mountV2(mech, slot, obj, obj.userData.v2Asset); return; }
    obj.position.set(0, 0, 0);
    obj.quaternion.identity();
    obj.scale.set(1, 1, 1);
    if (slot === 'legs') {
      obj.position.y = mech.parts.legs?.object.position.y ?? 0;
      mech.add(obj);
    } else if (slot === 'torso') {
      const legs = mech.parts.legs.object;
      (legs.getObjectByName(SOCKETS.torso) ?? legs).add(obj);
    } else {
      mech.sockets[slot]?.add(obj);
    }
  }

  // Hides the part's own meshes (not the parts mounted on it), shows the previously hidden one again
  #setPartHidden(part) {
    const set = (p, visible) => {
      const mech = p.mech;
      // [proc-robot] procedurally drawn mech: its GLB meshes stay hidden (ProcMechVisual); an arm slot of the robot hides
      // instead (legs / torso would collapse the parts on them, so the old body stays under the hologram)
      // [W-skin] a GLB skin hides any covered slot on its own (no collapse); a part it does not draw is a plain GLB part
      if (mech?.procModel?.isGlbSkin) {
        if (mech.procModel.covers(p)) { mech.procModel.setPartVisible(p.slot, visible); return; }
      } else if (mech?.procModel) {
        if (p.isArm) mech.procModel.setPartVisible(p.slot, visible);
        return;
      }
      const others = new Set(Object.values(mech?.parts ?? {}).filter((o) => o !== p).map((o) => o.object));
      const walk = (o) => {
        if (others.has(o) || o === this.object) return;
        if (o.isMesh) o.visible = visible;
        o.children.forEach(walk);
      };
      walk(p.object);
    };
    if (this.hiddenPart && this.hiddenPart !== part) set(this.hiddenPart, true);
    this.hiddenPart = part;
    if (part) set(part, false);
  }
}
