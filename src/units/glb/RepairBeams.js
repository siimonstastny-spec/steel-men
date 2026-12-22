// Steel Men – [NM3-W2] repair beams of a deployed shield truck (display only, nothing here is read by the simulation).
// While the model's repair look is on (GlbUnitModel.auraOn) a beam runs from the sockets beam_origin / beam_origin_2
// (alternating) to each of the nearest damaged units the aura may heal – the same choice as Repair.updateRepairAuras
// (nearest first, at most as many as it healed in its last step). Follows the graphics setting: beams = maxBeams ×
// effectScale (at least one). Look and limits: NM3_W2.repairBeam (Nm3W2.js).
import * as THREE from 'three';
import { VFX } from '../../config.js';
import { effectScale } from '../../core/Graphics.js';
import { needsRepair, repairAllowed } from '../../game/Repair.js';
import { NM3_W2 } from './Nm3W2.js';

const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);

// One cylinder geometry + two additive materials for every beam of every vehicle (reference counted)
let shared = null;
function acquireShared() {
  if (!shared) {
    const B = NM3_W2.repairBeam;
    const geo = new THREE.CylinderGeometry(1, 1, 1, B.segments, 1, true);
    geo.translate(0, 0.5, 0);   // from the origin along +Y, length 1
    const mat = (color, opacity) => new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false,
      blending: THREE.AdditiveBlending, side: THREE.DoubleSide, fog: false });
    shared = { users: 0, geo, glow: mat(B.color, B.opacity), core: mat(B.coreColor, B.coreOpacity) };
  }
  shared.users++;
  return shared;
}
function releaseShared() {
  if (!shared || --shared.users > 0) return;
  shared.geo.dispose(); shared.glow.dispose(); shared.core.dispose();
  shared = null;
}

export class RepairBeams {
  /** @param {object} vehicle  Vehicle with a GLB model that has the sockets (none = the beams stay off) */
  constructor(vehicle) {
    const B = NM3_W2.repairBeam;
    this.v = vehicle;
    this.model = vehicle.procModel;
    this.origins = [];
    for (const n of ['beam_origin', 'beam_origin_2']) { const s = this.model?.getSocket?.(n); if (s) this.origins.push(s); }
    this.disabled = this.origins.length === 0;
    this.timer = 0;
    this.clock = (vehicle.eid ?? 0) * 0.7;   // phase of the pulse differs per vehicle
    this.count = 0;
    this.found = new Array(B.maxBeams).fill(null);   // nearest damaged units (sorted by distance)
    this.dist = new Float64Array(B.maxBeams);
    this.group = new THREE.Group();
    this.group.name = 'repairBeams';
    this.group.visible = false;
    this.glow = [];
    this.core = [];
    this.res = null;
    if (!this.disabled) {
      this.res = acquireShared();
      for (let i = 0; i < B.maxBeams; i++) {
        const g = new THREE.Mesh(this.res.geo, this.res.glow);
        const c = new THREE.Mesh(this.res.geo, this.res.core);
        for (const m of [g, c]) { m.renderOrder = VFX.renderOrder; m.castShadow = false; m.receiveShadow = false; m.raycast = () => {}; m.frustumCulled = false; m.visible = false; }
        this.glow.push(g); this.core.push(c);
        this.group.add(g, c);
      }
      vehicle.add(this.group);
    }
  }

  /** Every simulation step after the model tick */
  update(dt) {
    if (this.disabled) return;
    const m = this.v.procModel;
    const on = m === this.model && m?.auraOn === true && !this.v.dead && !this.v.world?.effects?.headless;
    if (!on) {
      if (this.group.visible) { this.group.visible = false; this.count = 0; }
      this.timer = 0;
      return;
    }
    this.clock += dt;
    this.timer -= dt;
    if (this.timer <= 0) { this.timer = NM3_W2.repairBeam.refreshInterval; this.#pick(); }
    this.#place();
  }

  // nearest damaged units the aura heals now, into this.found (no allocation: insertion into the fixed arrays)
  #pick() {
    const B = NM3_W2.repairBeam;
    const v = this.v;
    const world = v.world;
    const a = v.repairAura;
    if (!world || !a) { this.count = 0; return; }
    const want = Math.max(1, Math.min(B.maxBeams, Math.ceil(B.maxBeams * effectScale()), a.maxTargets ?? B.maxBeams, v.repairAuraTargets || 1));
    this.count = 0;
    this.#scan(world.mechs, a.range ?? 0, want);
    this.#scan(world.vehicles, a.range ?? 0, want);
  }

  #scan(list, range, want) {
    const v = this.v;
    if (!list) return;
    for (let i = 0; i < list.length; i++) {
      const u = list[i];
      if (u === v || u.destroyed || u.removed || u.inside || u.bay || !repairAllowed(v, u) || !needsRepair(u)) continue;
      const d = Math.hypot(u.position.x - v.position.x, u.position.z - v.position.z);
      if (d - v.radius - (u.radius ?? 0) > range) continue;
      this.#insert(u, d, want);
    }
  }

  #insert(u, d, want) {
    let i = this.count;
    if (i === want) { if (d >= this.dist[i - 1]) return; i--; } else this.count++;
    while (i > 0 && this.dist[i - 1] > d) { this.found[i] = this.found[i - 1]; this.dist[i] = this.dist[i - 1]; i--; }
    this.found[i] = u; this.dist[i] = d;
  }

  #place() {
    const B = NM3_W2.repairBeam;
    const n = this.count;
    this.group.visible = n > 0;
    const pulse = 1 + B.pulse * Math.sin(this.clock * B.pulseSpeed);
    for (let i = 0; i < this.glow.length; i++) {
      const g = this.glow[i];
      const c = this.core[i];
      const u = i < n ? this.found[i] : null;
      if (!u || u.destroyed || u.removed) { g.visible = false; c.visible = false; continue; }
      this.origins[i % this.origins.length].getWorldPosition(_a);
      _b.set(u.position.x, u.position.y + (u.aimHeight ?? B.aimHeightFallback), u.position.z);
      this.v.worldToLocal(_a);
      this.v.worldToLocal(_b);
      _dir.subVectors(_b, _a);
      const len = _dir.length();
      if (!(len > 1e-3)) { g.visible = false; c.visible = false; continue; }
      _dir.multiplyScalar(1 / len);
      this.#orient(g, B.radius * pulse, len);
      this.#orient(c, B.radius * B.coreFactor * pulse, len);
    }
  }

  // beam mesh from _a along _dir (unit vector), `len` long
  #orient(mesh, r, len) {
    mesh.visible = true;
    mesh.position.copy(_a);
    mesh.quaternion.setFromUnitVectors(_up, _dir);
    mesh.scale.set(r, len, r);
  }

  dispose() {
    if (this.res) {
      this.v.remove(this.group);
      this.group.clear();
      this.glow.length = 0;
      this.core.length = 0;
      this.res = null;
      releaseShared();
    }
    this.disabled = true;
    this.found.fill(null);
  }
}
