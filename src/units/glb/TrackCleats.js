// Steel Men – [MD1] moving track cleats of the tracked vehicle GLBs (docs/notes/md1-vz2-game.md). DISPLAY ONLY, render side.
// Only with the graphics option `trackCleats` (highest preset) and only for LOD0 of a live vehicle: the cleats leave the
// merged model (its mesh draws a range without them, TrackLoop.withoutCleats) and are drawn by one InstancedMesh per vehicle
// type (+ one for hovered vehicles, lit like the rest of the model). Every other case keeps the static merged cleats.
// One batcher per scene runs in scene.onBeforeRender, after the renderer updated every matrixWorld (interpolated pose): a
// track travels by what its own node really moved along the hull since the last frame, so both sides get the right speed
// while turning (on the spot they run against each other). Standing vehicles rewrite nothing. No allocation per frame.
import * as THREE from 'three';
import { VEHICLE_GLB } from '../../config.js';
import { getRenderSettings, onGraphicsChange } from '../../core/Graphics.js';
import { acquirePaint, releasePaint } from './GlbAssets.js';
import { cleatPose } from './TrackLoop.js';

const C = VEHICLE_GLB.cleats;
const MATRIX = 16;             // floats per instance matrix
const NEUTRAL = 0xffffff;      // cleats have no team paint (_TEAM 0), so one colour serves every team
const _pose = { y: 0, z: 0, sin: 0, cos: 1 };
const noRaycast = () => {};

/** Is the option on? (live setting, no allocation) */
export const trackCleatsOn = () => getRenderSettings().trackCleats === true;

// ---------------------------------------------------------------- one InstancedMesh (vehicle type × highlight)

class CleatBatch {
  constructor(scene, tpl, highlight) {
    this.tpl = tpl;
    this.used = 0;             // instances handed out this frame
    this.from = Infinity;      // instances rewritten this frame [from, to)
    this.to = 0;
    this.range = { start: 0, count: 0 };   // recycled upload range (floats)
    this.material = acquirePaint(tpl.cleats.material, NEUTRAL, highlight, true);
    const capacity = tpl.cleats.total * C.initialVehicles;
    this.mesh = new THREE.InstancedMesh(tpl.cleats.geometry.clone(), this.material, capacity);
    this.mesh.name = `TrackCleats:${tpl.file}${highlight ? ':hover' : ''}`;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = true;
    this.mesh.raycast = noRaycast;
    this.mesh.count = 0;
    this.mesh.visible = false;
    scene.add(this.mesh);
  }

  /** Hands out `n` instances; grows the buffer when needed (rare) */
  take(n) {
    const start = this.used;
    this.used += n;
    const old = this.mesh.instanceMatrix;
    if (this.used > old.count) {
      const grown = new THREE.InstancedBufferAttribute(new Float32Array(Math.max(this.used, old.count * 2) * MATRIX), MATRIX);
      grown.array.set(old.array);
      grown.setUsage(THREE.DynamicDrawUsage);
      this.mesh.dispose();     // frees the old GPU buffer (the new one is uploaded whole)
      this.mesh.instanceMatrix = grown;
    }
    return start;
  }

  wrote(start, n) {
    if (start < this.from) this.from = start;
    if (start + n > this.to) this.to = start + n;
  }

  finish() {
    this.mesh.count = this.used;
    this.mesh.visible = this.used > 0;
    if (this.to > this.from) {
      const attr = this.mesh.instanceMatrix;
      const r = this.range;
      let a = this.from * MATRIX;
      let b = this.to * MATRIX;
      if (attr.updateRanges.length) {   // an earlier range was not uploaded yet: the union
        a = Math.min(a, r.start);
        b = Math.max(b, r.start + r.count);
      } else attr.updateRanges.push(r);
      r.start = a;
      r.count = b - a;
      attr.needsUpdate = true;
    }
    this.from = Infinity;
    this.to = 0;
  }

  dispose() {
    this.mesh.removeFromParent();
    this.mesh.dispose();
    this.mesh.geometry.dispose();
    releasePaint(this.material);
  }
}

// ---------------------------------------------------------------- one vehicle

class CleatRig {
  constructor(model) {
    const cleats = model.tpl.cleats;
    this.model = model;
    this.belts = cleats.belts;
    this.total = cleats.total;
    this.nodes = cleats.nodes.map((n) => model.getBone(n));
    this.seen = this.nodes.map(() => new THREE.Matrix4());   // node matrices of the last drawn frame
    this.travel = this.nodes.map(() => 0);                   // model units the track of a node ran so far
    this.frame = -1;           // last frame this rig was drawn (−1 = the stored matrices are stale)
    this.batch = null;
    this.slot = -1;
    this.hosts = [];           // meshes whose geometry holds the cleats: { mesh, full }
    model.root.traverse((o) => {
      if (o.isMesh && o.userData.glbCleatHost !== undefined) this.hosts.push({ mesh: o, full: o.geometry });
    });
    for (const h of this.hosts) {
      const bare = cleats.hosts[h.mesh.userData.glbCleatHost];
      if (bare) h.mesh.geometry = bare; else h.mesh.visible = false;
    }
  }

  /** The static cleats of the model come back */
  restore() {
    for (const h of this.hosts) { h.mesh.geometry = h.full; h.mesh.visible = true; }
    this.hosts.length = 0;
    this.batch = null;
    this.model.cleatRig = null;
  }

  /** Runs the tracks by what their nodes moved since the last frame; true when anything changed */
  advance(frame) {
    const fresh = this.frame === frame - 1;   // drawn in the previous frame: the movement is known
    this.frame = frame;
    let changed = !fresh;
    for (let i = 0; i < this.nodes.length; i++) {
      const now = this.nodes[i].matrixWorld;
      const seen = this.seen[i];
      if (fresh && seen.equals(now)) continue;
      changed = true;
      if (fresh) {
        const a = seen.elements;
        const b = now.elements;
        const dx = b[12] - a[12];
        const dy = b[13] - a[13];
        const dz = b[14] - a[14];
        if (dx * dx + dy * dy + dz * dz <= C.maxStep * C.maxStep) {   // else a jump (teleport), not a drive
          this.travel[i] += (dx * b[8] + dy * b[9] + dz * b[10]) / (b[8] * b[8] + b[9] * b[9] + b[10] * b[10]);
        }
      }
      seen.copy(now);
    }
    return changed;
  }

  /** Writes the matrices of every cleat: node matrix × translation (0, y, z) × rotation about X */
  write(array, start) {
    let o = start * MATRIX;
    for (let i = 0; i < this.belts.length; i++) {
      const belt = this.belts[i];
      const e = this.seen[belt.node].elements;
      const first = belt.phase + this.travel[belt.node];
      for (let k = 0; k < belt.count; k++, o += MATRIX) {
        const p = cleatPose(belt, first + k * belt.step, _pose);
        for (let c = 0; c < 3; c++) {
          const y = e[4 + c];
          const z = e[8 + c];
          array[o + c] = e[c];
          array[o + 4 + c] = y * p.cos + z * p.sin;
          array[o + 8 + c] = z * p.cos - y * p.sin;
          array[o + 12 + c] = e[12 + c] + y * p.y + z * p.z;
        }
        array[o + 3] = 0; array[o + 7] = 0; array[o + 11] = 0; array[o + 15] = 1;
      }
    }
  }
}

// ---------------------------------------------------------------- batcher (one per scene)

const sceneHooks = new WeakMap(); // scene -> { batcher, prev, hook } (one persistent onBeforeRender link, as BuildingBatcher)

class CleatBatcher {
  constructor(scene) {
    this.scene = scene;
    this.rigs = [];
    this.types = new Map();    // template -> { users, batches: [normal, hovered] }
    this.batchList = [];       // every batch (loop without iterators)
    this.frame = 0;
    let entry = sceneHooks.get(scene);
    if (!entry) {
      entry = { batcher: null, prev: scene.onBeforeRender, hook: null };
      entry.hook = (renderer, sc, camera, target) => {
        entry.prev.call(sc, renderer, sc, camera, target);
        entry.batcher?.renderFrame();
      };
      scene.onBeforeRender = entry.hook;
      sceneHooks.set(scene, entry);
    }
    entry.batcher = this;
    this.entry = entry;
    this.unsubscribe = onGraphicsChange(() => { if (!trackCleatsOn()) this.releaseAll(); });   // also while the game is paused
  }

  add(model) {
    const rig = new CleatRig(model);
    this.rigs.push(rig);
    let type = this.types.get(model.tpl);
    if (!type) this.types.set(model.tpl, type = { users: 0, batches: [null, null] });
    type.users++;
    rig.type = type;
    model.cleatRig = rig;
    rig.batcher = this;
  }

  remove(rig) {
    const i = this.rigs.indexOf(rig);
    if (i < 0) return;
    this.rigs[i] = this.rigs[this.rigs.length - 1];
    this.rigs.pop();
    const tpl = rig.model.tpl;
    rig.restore();
    if (--rig.type.users === 0) {
      for (const b of rig.type.batches) {
        if (!b) continue;
        this.batchList.splice(this.batchList.indexOf(b), 1);
        b.dispose();
      }
      this.types.delete(tpl);
    }
    if (!this.rigs.length) this.dispose();
  }

  releaseAll() { while (this.rigs.length) this.remove(this.rigs[this.rigs.length - 1]); }

  #batchOf(rig) {
    const k = rig.model.highlighted ? 1 : 0;
    let b = rig.type.batches[k];
    if (!b) {
      b = new CleatBatch(this.scene, rig.model.tpl, k === 1);
      rig.type.batches[k] = b;
      this.batchList.push(b);
    }
    return b;
  }

  /** Per rendered frame, from the scene hook */
  renderFrame() {
    this.frame++;
    for (let i = 0; i < this.batchList.length; i++) this.batchList[i].used = 0;
    for (let i = 0; i < this.rigs.length; i++) {
      const rig = this.rigs[i];
      if (rig.model.lodLevel !== 0 || !rig.model.chainVisible()) { rig.slot = -1; continue; }   // far / in the fog
      const changed = rig.advance(this.frame);
      const batch = this.#batchOf(rig);
      const slot = batch.take(rig.total);
      if (!changed && slot === rig.slot && batch === rig.batch) continue;
      rig.slot = slot;
      rig.batch = batch;
      rig.write(batch.mesh.instanceMatrix.array, slot);
      batch.wrote(slot, rig.total);
    }
    for (let i = 0; i < this.batchList.length; i++) this.batchList[i].finish();
  }

  /** Without rigs (remove): the hook stays as a pass-through when another one chained after it */
  dispose() {
    const entry = this.entry;
    if (entry.batcher === this) entry.batcher = null;
    if (this.scene.onBeforeRender === entry.hook) {
      this.scene.onBeforeRender = entry.prev;
      sceneHooks.delete(this.scene);
    }
    this.unsubscribe();
  }
}

/** Switches a live model (GlbUnitModel with tpl.cleats) to moving cleats; false while it is not in a scene yet */
export function attachCleats(model) {
  let scene = model;
  while (scene.parent) scene = scene.parent;
  if (!scene.isScene) return false;
  (sceneHooks.get(scene)?.batcher ?? new CleatBatcher(scene)).add(model);
  return true;
}

/** Back to the static cleats (option off, wreck, cloak, dispose); no-op without moving ones */
export function releaseCleats(model) {
  model.cleatRig?.batcher.remove(model.cleatRig);
}

/** { vehicles, batches, instances } of a scene (console, tests), or null when no cleats move */
export function trackCleatStats(scene) {
  const b = sceneHooks.get(scene)?.batcher;
  return b ? { vehicles: b.rigs.length, batches: b.batchList.length, instances: b.batchList.reduce((n, x) => n + x.used, 0) } : null;
}
