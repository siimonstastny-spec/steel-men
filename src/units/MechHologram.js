// Steel Men – 3D "hologram" of a mech standing in an assembly bay: the assembly preview and the mech being
// assembled. Static V2 LOD0 models (no animation, no stats, not pickable) put together at the V2 attach points (legs → torso
// waist → arm shoulders, as MechV2Visual at rest). Each slot shows either its real part or a Chassis placeholder (parts not
// installed yet; [OL1-W4] the V2 Basic model of the owner's faction, MECH_V2.frame); a slot without a V2 model stays empty
// (one console warning). Look: HOLOGRAM in config.js.
import * as THREE from 'three';
import { HOLOGRAM, RACE } from '../config.js';
import { isLocal } from '../core/LocalPlayer.js';
import { partStats } from '../data/Stats.js';
import { mechV2On, loadMechV2Catalog, partModel, partAsset, requestLevel, onMechV2Release, SLOT_SIDE } from './v2/MechV2Assets.js';
import { MechV2AssemblyView } from './v2/MechV2AssemblyView.js';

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

/**
 * V2 asset (LOD0 loaded) of a part key of a slot, or null (no V2 model → today's hologram). Async: loads it.
 * [BUGV2-2/3] race = the race of the mech's owner (used only by a part without a race: Chassis); [OL1-W2] the key names
 * the part's race, so Mercury parts get Mercury V2 models.
 */
async function v2AssetOf(key, slot, race = null) {
  let stats;
  try { stats = partStats(key, slot, race); } catch { return null; }
  const model = partModel({ stats }, slot, stats.race ?? race ?? RACE, true); // [V2R-W5] quiet: warned once below
  if (!model) { warnNoModel(key, slot); return null; }
  await requestLevel(model, 0);
  const asset = partAsset(model);
  if (!asset) warnNoModel(key, slot);
  return asset;
}

const warnedNoModel = new Set();
/** [OL1-W4] A slot without a V2 model is left empty in the hologram: one console warning per part key and slot */
function warnNoModel(key, slot) {
  const id = `${key}|${slot}`;
  if (warnedNoModel.has(id)) return;
  warnedNoModel.add(id);
  console.warn(`[MechHologram] no V2 model for ${key} (${slot}) – not shown`);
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
    this.lastSlots = null;  // slots object of the last show (unchanged object = no key to rebuild)
    this.race = null;       // [BUGV2-2/3] race of the mech that will leave the bay (V2 models as the real mech resolves them)
    this.materials = {
      part: new THREE.MeshBasicMaterial({ color: HOLOGRAM.partColor, transparent: true, opacity: HOLOGRAM.partOpacity,
        depthWrite: false, blending: THREE.AdditiveBlending }),
      frame: new THREE.MeshBasicMaterial({ color: HOLOGRAM.frameColor, transparent: true, opacity: HOLOGRAM.frameOpacity,
        depthWrite: false, blending: THREE.AdditiveBlending, wireframe: HOLOGRAM.frameWireframe }),
    };
    this.seenByLocal = false; // enemy bay currently visible to the local player (fog) – display only, never read by the simulation
    this.visible = false;
    this.assembly = null;     // [ASM-V2] MechV2AssemblyView: parts already built, drawn as the real V2 robot
  }

  /**
   * Shows the given parts. @param {object} slots  { legs, torso, leftArm, rightArm } → { key, frame, real } | null (key = part key)
   * (frame = placeholder look; [ASM-V2] real = the part is built: drawn as the real V2 part in the owner's paint – only
   * when the whole hologram is V2, else it stays a hologram part). Does nothing when nothing changed.
   */
  show(slots) {
    // called every frame: the same slots object (RobotProduction keeps it while nothing changed) = nothing to compare
    if (slots === this.lastSlots) { this.visible = this.#mayShow(); return; }
    this.lastSlots = slots;
    const key = SLOTS.map((s) => (slots[s] ? `${slots[s].key}${slots[s].frame ? '#f' : ''}${slots[s].real ? '#r' : ''}` : '-')).join('|');
    this.visible = this.#mayShow();
    if (key === this.key) return;
    this.key = key;
    const job = this.#build(slots).then((built) => {
      if (this.building !== job || !built) return;
      this.clear();
      this.add(built.root);
      this.#setReal(built.real);
    }).catch((err) => console.error(err));
    this.building = job;
  }

  /** [ASM-V2] Real parts (MechV2AssemblyView, created on the first one; needs the hologram in a scene) */
  #setReal(parts) {
    if (!parts.length && !this.assembly) return;
    if (!this.assembly) {
      const scene = this.#scene();
      if (!scene) return;
      this.assembly = new MechV2AssemblyView(this, scene);
    }
    this.assembly.team = this.owner;
    this.assembly.setParts(parts);
  }

  #scene() {
    let root = this;
    while (root.parent) root = root.parent;
    return root.isScene ? root : null;
  }

  hide() { this.visible = false; }

  /** Forces a rebuild on the next show (owner / race changed) */
  invalidate() {
    this.key = '';
    this.lastSlots = null;
  }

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
    this.building = null;
    this.assembly?.dispose();
    this.assembly = null;
    this.removeFromParent();
    Object.values(this.materials).forEach((m) => m.dispose());
  }

  /** { root, real } – root = hologram objects, real = [ASM-V2] parts for MechV2AssemblyView; null = nothing to show */
  async #build(slots) {
    if (!slots.legs || !mechV2On()) return null;
    const v2 = await this.#resolveV2(slots);
    return this.#buildV2(slots, v2);
  }

  /**
   * [V2R-W2c] V2 assets { slot: asset } (LOD0 loaded) of every shown slot, real parts and [OL1-W4] Chassis placeholders alike
   * (a Chassis is the V2 Basic of the faction); a slot without a model is missing in the result (not shown).
   */
  async #resolveV2(slots) {
    await loadMechV2Catalog();
    const out = {};
    for (const s of SLOTS) {
      if (!slots[s]) continue;
      const asset = await v2AssetOf(slots[s].key, s, this.race);
      if (asset) out[s] = asset;
    }
    return out;
  }

  // V2 parts are placed at the V2 attach points (as MechV2Visual at rest): legs on y = 0, torso at the legs' waist, arms at
  // the torso's shoulders; a part whose parent is missing (no torso model → no arms) is not shown. A Chassis part uses the
  // frame material. [ASM-V2] A real (built) V2 part goes to `real` (MechV2AssemblyView) instead of a hologram mesh, same place.
  #buildV2(slots, v2) {
    const root = new THREE.Group();
    const real = [];
    const scene = this.#scene(); // real parts need the batcher of the scene (not in a scene: they stay hologram)
    const add = (slot, asset, ref, anchor) => {
      if (scene && slots[slot].real && !slots[slot].frame) real.push({ slot, path: asset.path, asset, ref: ref.clone(), anchor: anchor.clone() });
      else root.add(v2Mesh(asset, ref, anchor, slots[slot].frame ? this.materials.frame : this.materials.part));
    };
    if (!v2.legs) return { root, real };
    // legs: feet on y = 0
    add('legs', v2.legs, _zero.set(0, v2.legs.minY, 0), _origin);
    legsWaist(v2.legs, _socket);
    if (!v2.torso) return { root, real };
    const armBase = _armBase.copy(_socket);
    add('torso', v2.torso, v2.torso.pivots.waist, _socket);
    for (const s of ['leftArm', 'rightArm']) {
      if (!v2[s]) continue;
      shoulderOffset(v2.torso, s, _v).add(armBase);
      add(s, v2[s], v2[s].joints[0].pivot, _v);
    }
    return { root, real };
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
    this.target = null;   // { mech, slot, key } shown now
    this.object = null;
    this.job = null;
    this.hiddenPart = null; // MechPart whose own meshes are hidden
    this.time = 0;
  }

  /** Shows part `key` in the slot of the mech (mounting = the real part is going on: hologram gone, old part still hidden) */
  show(mech, slot, key, { mounting = false } = {}) {
    if (!hologramVisibleToLocal(mech.team)) { this.hide(); return; } // enemy service is not shown
    const t = this.target;
    if (!t || t.mech !== mech || t.slot !== slot || t.key !== key) {
      this.hide();
      this.target = { mech, slot, key };
      this.#setPartHidden(mech.parts[slot] ?? null);
      const job = this.#load(mech, slot, key).then((obj) => {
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

  // [V2R-W2c] The hologram is the part's V2 LOD0 (static geometry); null = no V2 model (nothing shown, one console warning)
  async #load(mech, slot, key) {
    const asset = mechV2On() ? await v2AssetOf(key, slot, mech.race ?? null) : null;
    if (!asset) return null;
    const mesh = v2Mesh(asset, _zero.set(0, 0, 0), _origin, this.material);
    mesh.userData.v2Asset = asset;
    return mesh;
  }

  // V2 hologram placement in the mech frame: at the V2 attach points of the mech's current legs / torso (rest pose); it waits
  // (show() asks again every frame) until the mech is drawn by V2
  #mountV2(mech, slot, mesh, asset) {
    const visual = mech.procModel;
    if (!visual?.isMechV2) return;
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

  // Same place as the V2 visual draws the real part: at the V2 attach points of the mech's legs / torso
  #mount(mech, slot, obj) {
    this.#mountV2(mech, slot, obj, obj.userData.v2Asset);
  }

  // Hides the part's own drawing (not the parts mounted on it), shows the previously hidden one again
  #setPartHidden(part) {
    const set = (p, visible) => {
      const visual = p.mech?.procModel; // the V2 visual hides the slot it draws on its own (no collapse of the parts on it)
      if (visual?.covers?.(p)) visual.setPartVisible(p.slot, visible);
    };
    if (this.hiddenPart && this.hiddenPart !== part) set(this.hiddenPart, true);
    this.hiddenPart = part;
    if (part) set(part, false);
  }
}
