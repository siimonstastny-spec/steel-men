// STEEL MEN: Crew - grey boxes for the arena targets (one box per hit zone, from TARGET_SHAPES), interpolated between
// simulation ticks. Zone materials are shared: normal (per zone colour), hit flash, destroyed. A destroyed target sinks
// into the ground until it respawns.
// [C135] A kind with an RTS model (PRACTICE_VIEW.models.byKind: Practice's towerClose = the Earth railgun turret) draws
// that model instead of its boxes once it loads (fitted into the shape box; the `turret` node turns to aimYaw; hit flash
// = emissive, destroyed = darker). A missing file keeps the boxes. The hit zones of the simulation do not change.

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MODEL_ROOT_URL, PRACTICE_VIEW } from '../config.js';
import { lerp, lerpAngle } from '../sim/math.js';

const Y_AXIS = new THREE.Vector3(0, 1, 0);
const _q = new THREE.Quaternion();

/** Is o the node `top` or below it? */
function under(o, top) {
  for (let n = o; top && n; n = n.parent) if (n === top) return true;
  return false;
}

export class TargetsView {
  /**
   * @param {THREE.Scene} scene
   * @param {object} sim  ArenaSim
   * @param {object} cfg  ARENA_VIEW
   */
  constructor(scene, sim, cfg) {
    this.scene = scene;
    this.sim = sim;
    this.cfg = cfg;
    this.geometry = new THREE.BoxGeometry(1, 1, 1);
    this.zoneMats = new Map();   // colour -> material
    this.flashMat = new THREE.MeshLambertMaterial({ color: cfg.hitFlashColor, emissive: cfg.hitFlashColor, emissiveIntensity: cfg.hitFlashEmissive });
    this.deadMat = new THREE.MeshLambertMaterial({ color: cfg.zoneDestroyedColor });
    this.time = 0;
    this.disposed = false;
    this.modelGeos = new Set();    // [C135] geometries of the loaded models (shared by the clones)
    this.modelMats = [];           // materials cloned per drawn model
    this.modelTextures = new Set();
    this.items = sim.targets.map((t) => this.build(t));
    this.loadModels();
  }

  /** [C135] Loads the RTS models of the kinds that have one; each that loads replaces its targets' boxes */
  async loadModels() {
    const M = PRACTICE_VIEW.models;
    const byFile = new Map();   // file -> items
    for (const it of this.items) {
      const file = M.byKind[it.target.kind.id];
      if (!file) continue;
      if (!byFile.has(file)) byFile.set(file, []);
      byFile.get(file).push(it);
    }
    if (!byFile.size) return;
    const loader = new GLTFLoader();
    for (const [file, items] of byFile) {
      let gltf;
      try {
        gltf = await loader.loadAsync(new URL(M.dir + file, MODEL_ROOT_URL).href);
      } catch (err) {
        console.info(`[targets] ${file} not loaded, grey boxes stay`, err?.message ?? err);
        continue;
      }
      if (this.disposed) return;   // nothing of it was uploaded to the GPU
      try {
        const tpl = this.modelTemplate(gltf);
        for (const it of items) this.attachModel(it, tpl);
      } catch (err) {
        console.warn(`[targets] ${file}: model not usable, grey boxes stay`, err);
      }
    }
  }

  /** The model's scene without the skipped nodes and coarser LODs, its boxes (all / base = not the turret head) */
  modelTemplate(gltf) {
    const V = PRACTICE_VIEW;
    const scene = gltf.scene.children.length ? gltf.scene : (gltf.scenes.find((s) => s.children.length) ?? gltf.scene);
    const drop = [];
    scene.traverse((o) => { if (o !== scene && (V.modelSkip.test(o.name) || V.lodPattern.test(o.name))) drop.push(o); });
    for (const o of drop) o.removeFromParent();   // never drawn: no GPU buffers to free
    scene.updateMatrixWorld(true);
    const turret = scene.getObjectByName(V.turretNode) ?? null;
    const all = new THREE.Box3(), base = new THREE.Box3(), box = new THREE.Box3();
    scene.traverse((o) => {
      if (!o.isMesh) return;
      o.geometry.computeBoundingBox();
      box.copy(o.geometry.boundingBox).applyMatrix4(o.matrixWorld);
      all.union(box);
      if (!under(o, turret)) base.union(box);
      this.modelGeos.add(o.geometry);
      for (const v of Object.values(o.material)) if (v && v.isTexture) this.modelTextures.add(v);
    });
    if (all.isEmpty()) throw new Error('no meshes');
    return { scene, all, base: base.isEmpty() ? all : base };
  }

  /** Puts a clone of the model on target item it, fitted into its shape box; hides the boxes */
  attachModel(it, tpl) {
    const V = PRACTICE_VIEW;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity, top = 0;
    for (const z of it.target.kind.shape.zones) {
      const b = z.box;
      top = Math.max(top, b[4]);
      if (z.turns) continue;
      minX = Math.min(minX, b[0]); maxX = Math.max(maxX, b[3]);
      minZ = Math.min(minZ, b[2]); maxZ = Math.max(maxZ, b[5]);
    }
    if (!(maxX > minX)) { minX = minZ = -1; maxX = maxZ = 1; }   // only turning zones: a 2 m footprint
    const fb = tpl.base;
    const sxz = Math.min((maxX - minX) / Math.max(1e-3, fb.max.x - fb.min.x), (maxZ - minZ) / Math.max(1e-3, fb.max.z - fb.min.z));
    const sy = top / Math.max(1e-3, tpl.all.max.y);
    const model = tpl.scene.clone(true);   // shares the geometries
    const mats = new Map();                // source -> own copy (flash / destroyed tint per target)
    model.traverse((o) => {
      if (!o.isMesh) return;
      let m = mats.get(o.material);
      if (!m) { m = o.material.clone(); mats.set(o.material, m); this.modelMats.push(m); }
      o.material = m;
    });
    model.position.set(-(fb.min.x + fb.max.x) / 2, 0, -(fb.min.z + fb.max.z) / 2);
    const wrap = new THREE.Group();
    wrap.scale.set(sxz, sy, sxz);
    wrap.position.set((minX + maxX) / 2, 0, (minZ + maxZ) / 2);
    wrap.add(model);
    it.body.add(wrap);
    it.model = wrap;
    it.turret = model.getObjectByName(V.turretNode) ?? null;
    it.turretBase = it.turret ? it.turret.quaternion.clone() : null;
    it.modelMats = [...mats].map(([source, own]) => ({ source, own }));
    it.modelState = 0;
    for (const z of it.zones) z.mesh.visible = false;
  }

  /** Model look by state: 0 normal, 1 hit flash, 2 destroyed */
  paintModel(it, state) {
    for (let i = 0; i < it.modelMats.length; i++) {
      const { source, own } = it.modelMats[i];
      if (own.color) {
        own.color.copy(source.color);
        if (state === 2) own.color.multiplyScalar(PRACTICE_VIEW.deadShare);
      }
      if (own.emissive) {
        if (state === 1) own.emissive.setHex(this.cfg.hitFlashColor);
        else own.emissive.copy(source.emissive);
      }
    }
  }

  materialFor(color) {
    let m = this.zoneMats.get(color);
    if (!m) { m = new THREE.MeshLambertMaterial({ color }); this.zoneMats.set(color, m); }
    return m;
  }

  build(target) {
    const body = new THREE.Group();
    const head = new THREE.Group();
    body.add(head);
    const zones = target.kind.shape.zones.map((z) => {
      const [x0, y0, z0, x1, y1, z1] = z.box;
      const mat = this.materialFor(this.cfg.targetZoneColors[z.id] ?? this.cfg.targetColor);
      const mesh = new THREE.Mesh(this.geometry, mat);
      mesh.scale.set(x1 - x0, y1 - y0, z1 - z0);
      mesh.position.set((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
      (z.turns ? head : body).add(mesh);
      return { mesh, mat, flashUntil: 0, state: 0 };   // state: 0 normal, 1 flash, 2 destroyed
    });
    this.scene.add(body);
    return { target, body, head, zones, model: null, turret: null, turretBase: null, modelMats: null, modelState: 0 };
  }

  onHit(targetIndex, zoneIndex) {
    const z = this.items[targetIndex]?.zones[zoneIndex];
    if (z) z.flashUntil = this.time + this.cfg.hitFlashSeconds;
  }

  update(dt, alpha) {
    this.time += dt;
    const sink = this.cfg.wreckSink;
    for (let i = 0; i < this.items.length; i++) {
      const it = this.items[i];
      const t = it.target;
      it.body.position.set(lerp(t.prevX, t.x, alpha), t.alive ? 0 : -sink, lerp(t.prevZ, t.z, alpha));
      it.body.rotation.y = lerpAngle(t.prevYaw, t.yaw, alpha);
      it.head.rotation.y = lerpAngle(t.prevAimYaw, t.aimYaw, alpha) - it.body.rotation.y;
      let flash = false;
      for (let zi = 0; zi < it.zones.length; zi++) {
        const z = it.zones[zi];
        const state = !t.alive || t.zoneHp[zi] <= 0 ? 2 : z.flashUntil > this.time ? 1 : 0;
        if (state === 1) flash = true;
        if (state !== z.state) {
          z.state = state;
          z.mesh.material = state === 2 ? this.deadMat : state === 1 ? this.flashMat : z.mat;
        }
      }
      if (it.model) {   // [C135] the RTS model: head yaw, flash / destroyed look
        if (it.turret) {
          _q.setFromAxisAngle(Y_AXIS, it.head.rotation.y + PRACTICE_VIEW.modelForwardYaw);
          it.turret.quaternion.multiplyQuaternions(_q, it.turretBase);
        }
        const ms = !t.alive ? 2 : flash ? 1 : 0;
        if (ms !== it.modelState) { it.modelState = ms; this.paintModel(it, ms); }
      }
    }
  }

  dispose() {
    this.disposed = true;
    for (const it of this.items) this.scene.remove(it.body);
    for (const g of this.modelGeos) g.dispose();
    for (const m of this.modelMats) m.dispose();
    for (const tex of this.modelTextures) tex.dispose();
    this.modelGeos.clear(); this.modelMats.length = 0; this.modelTextures.clear();
    this.geometry.dispose();
    for (const m of this.zoneMats.values()) m.dispose();
    this.flashMat.dispose();
    this.deadMat.dispose();
  }
}
