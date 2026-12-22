// Steel Men – 3D "hologram" of a mech standing in an assembly bay: the assembly preview and the mech being
// assembled. Static V2 LOD0 models (no animation, no stats, not pickable) put together at the V2 attach points (legs → torso
// waist → arm shoulders, as MechV2Visual at rest). [CHASSIS] Under the hologram stands our own steel skeleton (chassisModel, real
// V2 drawing by MechV2AssemblyView): in every slot whose part is not built yet, also where no part is chosen. The part being
// built grows upwards in its place (HOLOGRAM.assembly.grow); a finished mech has no skeleton. A slot without a V2 model
// stays empty (one console warning). Look: HOLOGRAM in config.js; docs/notes/chassis-skeleton.md.
import * as THREE from 'three';
import { HOLOGRAM, RACE } from '../config.js';
import { isLocal } from '../core/LocalPlayer.js';
import { getBuildingQuality } from '../core/Graphics.js';
import { partStats } from '../data/Stats.js';
import { mechV2On, loadMechV2Catalog, partModel, partAsset, requestLevel, onMechV2Release, rigFaction, chassisModel, SLOT_SIDE } from './v2/MechV2Assets.js';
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

/** [CHASSIS] Bottom and top (file units, y) of a V2 model at rest */
function rangeY(asset) {
  const g = staticGeometry(asset);
  if (!g.boundingBox) g.computeBoundingBox();
  return g.boundingBox;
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

/** [CHASSIS] Skeleton asset (LOD0 loaded) of a slot with the bones of `faction`, or null (failed load: MechV2Assets warns once) */
async function chassisAssetOf(faction, slot) {
  const path = chassisModel(faction, slot);
  await requestLevel(path, 0);
  return partAsset(path);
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
/** [CHASSIS] Key of a slot's skeleton in MechV2AssemblyView (beside the real part of the same slot) */
const BONES = { legs: 'legs:chassis', torso: 'torso:chassis', leftArm: 'leftArm:chassis', rightArm: 'rightArm:chassis' };

/**
 * [CHASSIS] Hologram material: full at the outline, weak where the surface faces the camera (HOLOGRAM.facing), so the skeleton
 * inside stays readable. `line` = uniform: cut from below at that world height (the part being built stands there for real).
 */
function holoMaterial(line = null) {
  const m = new THREE.MeshBasicMaterial({ color: HOLOGRAM.partColor, transparent: true, opacity: HOLOGRAM.partOpacity,
    depthWrite: false, blending: THREE.AdditiveBlending });
  m.onBeforeCompile = (shader) => {
    if (line) shader.uniforms.uHoloLine = line;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vHoloPos;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvHoloPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vHoloPos;${line ? '\nuniform float uHoloLine;' : ''}`)
      .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>${line ? '\nif (vHoloPos.y < uHoloLine) discard;' : ''}`)
      // (the static geometry has no normals: flat normal from the screen derivatives)
      .replace('#include <color_fragment>', `#include <color_fragment>
        vec3 holoN = normalize(cross(dFdx(vHoloPos), dFdy(vHoloPos)));
        float holoFace = abs(dot(holoN, normalize(cameraPosition - vHoloPos)));
        diffuseColor.a *= mix(1.0, ${HOLOGRAM.facing.toFixed(3)}, holoFace);`);
  };
  m.customProgramCacheKey = () => `mechHologram|${line ? 1 : 0}`;
  return m;
}

export class MechHologram extends THREE.Group {
  constructor() {
    super();
    this.key = '';          // signature of the shown models (rebuilt only when it changes)
    this.building = null;   // pending rebuild (models load asynchronously)
    this.time = 0;
    this.owner = null;      // team of the bay (set it when a hologram may be created for a non-local bay) – see hologramVisibleToLocal
    this.lastSlots = null;  // slots object of the last show (unchanged object = no key to rebuild)
    this.race = null;       // [BUGV2-2/3] race of the mech that will leave the bay (V2 models as the real mech resolves them)
    this.line = { value: 0 }; // [CHASSIS] world height up to which the growing part is built (uniform)
    this.materials = {
      part: holoMaterial(),
      grow: holoMaterial(this.line),
    };
    this.seenByLocal = false; // enemy bay currently visible to the local player (fog) – display only, never read by the simulation
    this.visible = false;
    this.assembly = null;     // [ASM-V2] MechV2AssemblyView: parts already built, drawn as the real V2 robot; [CHASSIS] skeleton
    this.built = null;        // [CHASSIS] what stands now (#buildV2): { done, growing, leaving }
    this.progress = 0;        // [CHASSIS] parts built so far, with the share of the one being built (2.4 = third one at 40 %)
  }

  /**
   * Shows the given parts. @param {object} slots  { legs, torso, leftArm, rightArm } → { key, frame, real, grow } | null (key = part key)
   * ([CHASSIS] frame = no part: only the skeleton stands there; [ASM-V2] real = the part is built: drawn as the real V2 part in
   * the owner's paint; [CHASSIS] grow = the part being built now). @param {number} progress  see this.progress.
   * Does nothing when nothing changed.
   */
  show(slots, progress = 0) {
    this.progress = progress;
    // called every frame: the same slots object (RobotProduction keeps it while nothing changed) = nothing to compare
    if (slots === this.lastSlots) { this.visible = this.#mayShow(); return; }
    this.lastSlots = slots;
    const key = SLOTS.map((s) => (slots[s] ? `${slots[s].key}${slots[s].frame ? '#f' : ''}${slots[s].real ? '#r' : ''}${slots[s].grow ? '#g' : ''}` : '-')).join('|');
    this.visible = this.#mayShow();
    if (key === this.key) return;
    this.key = key;
    const job = this.#build(slots).then((built) => {
      if (this.building !== job || !built) return;
      this.clear();
      this.add(built.root);
      this.#setReal(built.real);
      this.built = built;
      this.#cut();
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
    this.materials.grow.opacity = this.materials.part.opacity;
    this.#cut();
  }

  /**
   * [CHASSIS] Per frame: the growing part is real below the line and hologram above it, its skeleton stands only above it; the
   * skeleton of slots left empty goes away with the last part. Height = share of the step from the real build progress.
   */
  #cut() {
    const b = this.built;
    if (!b || !this.assembly || (!b.growing && !b.leaving.length)) return;
    const share = HOLOGRAM.assembly.grow[getBuildingQuality().level] === false ? 0 : Math.min(1, Math.max(0, this.progress - b.done));
    const g = b.growing;
    if (g) { // (null: no part grows – preview – or it has no V2 model)
      const y = g.min + (g.max - g.min) * share;
      this.assembly.setCut(g.slot, y, 1);
      this.assembly.setCut(BONES[g.slot], y, -1);
      const e = this.matrixWorld.elements;
      this.line.value = e[13] + y * e[5];
    }
    for (let i = 0; i < b.leaving.length; i++) {
      const l = b.leaving[i];
      this.assembly.setCut(l.slot, l.min + (l.max - l.min) * share, -1);
    }
  }

  dispose() {
    this.building = null;
    this.built = null;
    this.assembly?.dispose();
    this.assembly = null;
    this.removeFromParent();
    Object.values(this.materials).forEach((m) => m.dispose());
  }

  /** { root, real, done, growing, leaving } – root = hologram objects, real = [ASM-V2] parts for MechV2AssemblyView; null = nothing to show */
  async #build(slots) {
    if (!slots.legs || !mechV2On()) return null;
    const v2 = await this.#resolveV2(slots);
    const bones = await this.#resolveChassis(slots, v2);
    if (!this.building) return null; // disposed while loading (map change): the assets may be released already
    return this.#buildV2(slots, v2, bones);
  }

  /**
   * [V2R-W2c] V2 assets { slot: asset } (LOD0 loaded) of every slot with a part; a slot without a model is missing in the
   * result (not shown).
   */
  async #resolveV2(slots) {
    await loadMechV2Catalog();
    const out = {};
    for (const s of SLOTS) {
      if (!slots[s] || slots[s].frame) continue;
      const asset = await v2AssetOf(slots[s].key, s, this.race);
      if (asset) out[s] = asset;
    }
    return out;
  }

  /**
   * [CHASSIS] Skeleton assets { slot: asset } of the slots that are not built yet. The bones are those of the faction of the part
   * coming there (same pivots); an empty slot takes the torso's / legs' faction, else the owner's.
   */
  async #resolveChassis(slots, v2) {
    const own = v2.torso?.faction ?? v2.legs?.faction ?? this.race;
    const out = {};
    for (const s of SLOTS) {
      if (!slots[s] || slots[s].real) continue;
      const faction = v2[s]?.faction ?? own;
      const asset = await chassisAssetOf(rigFaction(faction) ? faction : RACE, s);
      if (asset) out[s] = asset;
    }
    return out;
  }

  // V2 parts are placed at the V2 attach points (as MechV2Visual at rest): legs on y = 0, torso at the legs' waist, arms at
  // the torso's shoulders; a part whose parent is missing (no torso model → no arms) is not shown. [CHASSIS] A missing part
  // is measured by its skeleton. [ASM-V2] A real (built) V2 part goes to `real` (MechV2AssemblyView) instead of a hologram
  // mesh, same place; [CHASSIS] so does every skeleton, and the growing part stands in both (cut by #cut).
  #buildV2(slots, v2, bones) {
    const root = new THREE.Group();
    const real = [];
    const out = { root, real, done: 0, growing: null, leaving: [] };
    for (const s of SLOTS) if (slots[s]?.real) out.done++;
    const last = SLOTS.some((s) => slots[s]?.grow)
      && SLOTS.every((s) => !slots[s] || slots[s].real || slots[s].grow || slots[s].frame); // no part waits after the growing one
    const scene = this.#scene(); // real parts need the batcher of the scene (not in a scene: they stay hologram, no skeleton)
    const stand = (key, asset, ref, anchor) => real.push({ slot: key, path: asset.path, asset, ref: ref.clone(), anchor: anchor.clone() });
    const range = (slot, asset, ref, anchor) => {
      const box = rangeY(asset);
      return { slot, min: anchor.y + (box.min.y - ref.y) * asset.scale, max: anchor.y + (box.max.y - ref.y) * asset.scale };
    };
    const add = (slot, ref, anchor, boneRef) => {
      const asset = v2[slot];
      const bone = bones[slot];
      const { real: done, grow } = slots[slot];
      if (asset) {
        const growing = scene && grow;
        if (scene && (done || grow)) stand(slot, asset, ref, anchor);
        if (growing) out.growing = range(slot, asset, ref, anchor);
        if (!scene || !done) root.add(v2Mesh(asset, ref, anchor, growing ? this.materials.grow : this.materials.part));
      }
      if (!bone || !scene) return;
      stand(BONES[slot], bone, boneRef, _bone);
      if (!asset && last) out.leaving.push(range(BONES[slot], bone, boneRef, _bone));
    };
    const legs = v2.legs ?? bones.legs;
    if (!legs) return out;
    // legs: feet on y = 0; the skeleton hangs on the same waist
    legsWaist(legs, _socket);
    _bone.copy(_socket);
    add('legs', _zero.set(0, legs.minY, 0), _origin, bones.legs?.pivots.waist);
    const torso = v2.torso ?? bones.torso;
    if (!torso) return out;
    add('torso', torso.pivots.waist, _socket, bones.torso?.pivots.waist);
    for (const s of ['leftArm', 'rightArm']) {
      if (!slots[s]) continue;
      shoulderOffset(torso, s, _bone).add(_socket); // (not _v: staticGeometry writes it)
      add(s, v2[s]?.joints[0].pivot, _bone, bones[s]?.joints[0].pivot);
    }
    return out;
  }
}

const _socket = new THREE.Vector3();
const _bone = new THREE.Vector3(); // [CHASSIS] attach point of a skeleton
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
