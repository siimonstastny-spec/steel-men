// Steel Men – [K8-W1] flooded footbridge overlay (script `floodBridge`): a flat sheet over the zone rect – amber pulse while
// `warning` (faster towards the end), rippling blue water while `flooded`, a short fade back to nothing when `dry`.
// Driven by the `flood` events (+ floodSnapshot after a restore). Batched: one InstancedMesh (unit plane), built lazily,
// fixed slot count, nothing allocated per frame. Visual only.
import * as THREE from 'three';
import { uiConst, TICK_RATE, clamp01 } from '../k5/shared.js';

const MAX_ZONES = uiConst('floodMaxZones', 16);
const LIFT = uiConst('floodLift', 0.5);               // above the highest sampled terrain point of the rect
const WARN_COLOR = uiConst('floodWarnColor', 0xffa630);
const WATER_COLOR = uiConst('floodWaterColor', 0x2f8cff);
const WARN_LEVEL = uiConst('floodWarnLevel', 0.3);
const WATER_LEVEL = uiConst('floodWaterLevel', 0.55);
const WARN_HZ = uiConst('floodWarnHz', [1, 4]);       // pulse at the start / end of the warning
const RIPPLE_HZ = uiConst('floodRippleHz', 0.6);
const FADE_SECONDS = uiConst('floodFadeSeconds', 0.8);
const EBB_FLOOR = uiConst('floodEbbFloor', 0.35);     // water brightness share kept while it ebbs at the end of the flood
const TAU = Math.PI * 2;
const DRY = 0, WARNING = 1, FLOODED = 2;
const PHASE_CODE = { dry: DRY, warning: WARNING, flooded: FLOODED };

const _obj = new THREE.Object3D();
const _col = new THREE.Color();
const _warn = new THREE.Color(WARN_COLOR);
const _water = new THREE.Color(WATER_COLOR);

export class FloodFx {
  /** @param {{ scene: THREE.Scene, world: object }} opts */
  constructor({ scene, world }) {
    this.scene = scene;
    this.world = world;
    this.time = 0;
    this.keys = new Array(MAX_ZONES).fill(null); // 'id|m:f1'
    this.phase = new Int8Array(MAX_ZONES);
    this.t0 = new Float64Array(MAX_ZONES);       // phase start (simulation seconds)
    this.t1 = new Float64Array(MAX_ZONES);       // phase end (simulation seconds)
    this.x0 = new Float32Array(MAX_ZONES);
    this.z0 = new Float32Array(MAX_ZONES);
    this.x1 = new Float32Array(MAX_ZONES);
    this.z1 = new Float32Array(MAX_ZONES);
    this.y = new Float32Array(MAX_ZONES);
    this.used = 0;
    this.warnedFull = false;
    this.mesh = null;
    this.geo = this.mat = null;
  }

  now() { return (this.world?.tick ?? 0) / TICK_RATE; }

  #build() {
    this.geo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    this.mat = new THREE.MeshBasicMaterial({
      color: 0xffffff, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false, toneMapped: false,
      side: THREE.DoubleSide,
    });
    const m = new THREE.InstancedMesh(this.geo, this.mat, MAX_ZONES);
    m.name = 'k8FloodSheet';
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    _col.setRGB(0, 0, 0);
    _obj.position.set(0, 0, 0); _obj.rotation.set(0, 0, 0); _obj.scale.set(0, 0, 0); _obj.updateMatrix();
    for (let i = 0; i < MAX_ZONES; i++) { m.setMatrixAt(i, _obj.matrix); m.setColorAt(i, _col); }
    m.instanceColor.setUsage(THREE.DynamicDrawUsage);
    m.count = 0;
    m.frustumCulled = false;
    m.renderOrder = 2;
    m.raycast = () => {};
    this.scene.add(m);
    this.mesh = m;
  }

  /** Highest terrain point of the rect (9 samples) + LIFT */
  #level(x0, z0, x1, z1) {
    const h = this.world?.heightAt;
    if (typeof h !== 'function') return LIFT;
    let top = -Infinity;
    for (let a = 0; a <= 2; a++) for (let b = 0; b <= 2; b++) {
      const v = h.call(this.world, x0 + ((x1 - x0) * a) / 2, z0 + ((z1 - z0) * b) / 2);
      if (v > top) top = v;
    }
    return (Number.isFinite(top) ? top : 0) + LIFT;
  }

  /** Event `flood` / snapshot entry: { zone, phase, secondsLeft, id?, x0, z0, x1, z1 } */
  set(e) {
    if (!e || !Number.isFinite(e.x0)) return;
    const key = `${e.id ?? 'flood'}|${e.zone}`;
    let i = this.keys.indexOf(key);
    if (i < 0) {
      if (this.used >= MAX_ZONES) {
        if (!this.warnedFull) { this.warnedFull = true; console.warn(`[k8] FloodFx: more than ${MAX_ZONES} flood zones (MECHANICS.ui.floodMaxZones) – ${e.zone} not drawn`); }
        return;
      }
      i = this.used++;
      this.keys[i] = key;
      this.x0[i] = e.x0; this.z0[i] = e.z0; this.x1[i] = e.x1; this.z1[i] = e.z1;
      this.y[i] = this.#level(e.x0, e.z0, e.x1, e.z1);
      this.phase[i] = DRY;
      this.t0[i] = -Infinity;
    }
    const ph = PHASE_CODE[e.phase] ?? DRY;
    const now = this.now();
    if (ph !== this.phase[i]) this.t0[i] = now; // a new zone reported dry keeps t0 = -Infinity (nothing to fade out)
    this.phase[i] = ph;
    this.t1[i] = now + Math.max(0, Number(e.secondsLeft) || 0);
  }

  clear() {
    this.keys.fill(null);
    this.used = 0;
    if (this.mesh) this.mesh.count = 0;
  }

  update(dt) {
    this.time += dt;
    if (!this.used) return;
    if (!this.mesh) this.#build();
    const now = this.now();
    for (let i = 0; i < this.used; i++) {
      const w = this.x1[i] - this.x0[i], d = this.z1[i] - this.z0[i];
      let level = 0;
      const ph = this.phase[i];
      if (ph === WARNING) {
        const span = Math.max(1e-3, this.t1[i] - this.t0[i]);
        const p = clamp01((now - this.t0[i]) / span);
        const hz = WARN_HZ[0] + (WARN_HZ[1] - WARN_HZ[0]) * p;
        level = WARN_LEVEL * (0.5 + 0.5 * Math.sin(this.time * TAU * hz));
        _col.copy(_warn).multiplyScalar(level);
      } else if (ph === FLOODED) {
        const rise = clamp01((now - this.t0[i]) / FADE_SECONDS);
        const ebb = clamp01((this.t1[i] - now) / FADE_SECONDS);
        level = WATER_LEVEL * Math.min(rise, Math.max(EBB_FLOOR, ebb)) * (0.85 + 0.15 * Math.sin(this.time * TAU * RIPPLE_HZ + i));
        _col.copy(_water).multiplyScalar(level);
      } else {
        const fade = 1 - clamp01((now - this.t0[i]) / FADE_SECONDS);
        level = WATER_LEVEL * 0.5 * fade;
        _col.copy(_water).multiplyScalar(level);
      }
      _obj.position.set((this.x0[i] + this.x1[i]) / 2, this.y[i], (this.z0[i] + this.z1[i]) / 2);
      _obj.rotation.set(0, 0, 0);
      if (level > 0) _obj.scale.set(w, 1, d); else _obj.scale.set(0, 0, 0);
      _obj.updateMatrix();
      this.mesh.setMatrixAt(i, _obj.matrix);
      this.mesh.setColorAt(i, _col);
    }
    this.mesh.count = this.used;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.mesh.instanceColor.needsUpdate = true;
  }

  dispose() {
    if (this.mesh) { this.scene?.remove(this.mesh); this.mesh.dispose?.(); }
    this.geo?.dispose();
    this.mat?.dispose();
    this.mesh = this.geo = this.mat = null;
    this.keys.fill(null);
    this.world = this.scene = null;
  }
}
