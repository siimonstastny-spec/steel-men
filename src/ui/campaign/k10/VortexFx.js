// Steel Men – [K10] VORTEX effect (docs/notes/k10-w2.md): a dust funnel of spiralling puffs + a ground ring showing the
// radius of every vortex body of `world.scenario.k10vortex`. Two InstancedMeshes for all bodies (batched), created lazily
// on the first frame a vortex exists; positions read from the simulation every frame (bx / bz / count / radius / strength).
// The clock stops while world.paused; puff randomness is an own LCG (visual only). No allocation in update(); dispose().
import * as THREE from 'three';
import { VORTEX_FX as FX } from './shared.js';
import { effectCount } from '../../../core/Graphics.js';

const TAU = Math.PI * 2;
const LCG_A = 1664525;     // Numerical Recipes LCG (visual only)
const LCG_C = 1013904223;
const LCG_SEED = 0x5eed10;
const UINT32 = 4294967296;
const JITTER = FX.jitter;             // config.js SCENARIO_K10.vortex.fx.jitter – per-puff speed factor range
const SPIN_FALLOFF = FX.spinFalloff;  // fx.spinFalloff – spin × (spinFalloff − height share)
const _m = new THREE.Matrix4();

export class VortexFx {
  /** @param {{ world: object, scene: THREE.Scene }} opts */
  constructor({ world, scene }) {
    this.world = world;
    this.scene = scene;
    this.sc = null;
    this.time = 0;
    this.shown = 0;          // drawn strength 0..1 (follows the simulated one)
    this.puffs = null;
    this.rings = null;
    this.max = 0;
    this.per = effectCount(Math.max(1, FX.particles | 0), 1);   // [GFX1] puffs per vortex follow the effect density (buffer built once)
    this.disposed = false;
  }

  attach(scenario) { this.sc = scenario ?? null; this.shown = 0; }

  #build(max) {
    this.max = max;
    const n = this.per;
    let seed = LCG_SEED;
    const rnd = () => { seed = (Math.imul(seed, LCG_A) + LCG_C) >>> 0; return seed / UINT32; };
    this.h0 = new Float32Array(n);
    this.a0 = new Float32Array(n);
    this.sz = new Float32Array(n);
    this.jit = new Float32Array(n);
    for (let j = 0; j < n; j++) {
      this.h0[j] = rnd();
      this.a0[j] = rnd() * TAU;
      this.sz[j] = FX.size[0] + (FX.size[1] - FX.size[0]) * rnd();
      this.jit[j] = JITTER[0] + (JITTER[1] - JITTER[0]) * rnd();
    }
    const puffGeo = new THREE.OctahedronGeometry(1, 0);
    const puffMat = new THREE.MeshBasicMaterial({ color: FX.color, transparent: true, opacity: FX.opacity, depthWrite: false });
    this.puffs = new THREE.InstancedMesh(puffGeo, puffMat, max * n);
    this.puffs.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.puffs.frustumCulled = false;
    this.puffs.count = 0;
    const ringGeo = new THREE.RingGeometry(FX.ringInner, 1, FX.ringSegments);
    ringGeo.rotateX(-Math.PI / 2);
    const ringMat = new THREE.MeshBasicMaterial({ color: FX.ringColor, transparent: true, opacity: FX.ringOpacity, depthWrite: false, side: THREE.DoubleSide });
    this.rings = new THREE.InstancedMesh(ringGeo, ringMat, max);
    this.rings.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.rings.frustumCulled = false;
    this.rings.count = 0;
    this.scene.add(this.puffs, this.rings);
  }

  /** Per frame (dt = frame seconds) */
  update(dt) {
    if (this.disposed) return;
    const v = this.sc?.k10vortex ?? null;
    const target = v && v.on ? v.strength : 0;
    const k = Math.min(1, dt * FX.fadeRate);
    this.shown += (target - this.shown) * k;
    if (!v || this.shown < 0.01 || !(v.count > 0)) { if (this.puffs) { this.puffs.visible = false; this.rings.visible = false; } return; }
    if (!this.puffs) this.#build(v.max);
    if (!this.world.paused) this.time += dt;
    const count = Math.min(v.count, this.max);
    const R = v.radius;
    const s = this.shown;
    const n = this.per;
    const t = this.time;
    let w = 0;
    for (let i = 0; i < count; i++) {
      const cx = v.bx[i];
      const cz = v.bz[i];
      const gy = this.world.heightAt?.(cx, cz) ?? 0;
      _m.makeScale(R * s, 1, R * s).setPosition(cx, gy + FX.lift, cz);
      this.rings.setMatrixAt(i, _m);
      for (let j = 0; j < n; j++) {
        const h = (this.h0[j] + t * FX.rise * this.jit[j]) % 1;
        const r = R * s * (FX.funnelBase + (1 - FX.funnelBase) * h);
        const a = this.a0[j] + t * FX.spin * this.jit[j] * (SPIN_FALLOFF - h);
        const size = this.sz[j] * s * (1 - FX.sizeTopFade * h);
        _m.makeScale(size, size, size).setPosition(cx + Math.cos(a) * r, gy + h * FX.height * s, cz + Math.sin(a) * r);
        this.puffs.setMatrixAt(w++, _m);
      }
    }
    this.rings.count = count;
    this.puffs.count = w;
    this.rings.instanceMatrix.needsUpdate = true;
    this.puffs.instanceMatrix.needsUpdate = true;
    this.rings.visible = true;
    this.puffs.visible = true;
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    for (const mesh of [this.puffs, this.rings]) {
      if (!mesh) continue;
      this.scene.remove(mesh);
      mesh.geometry.dispose();
      mesh.material.dispose();
      mesh.dispose?.();
    }
    this.puffs = null;
    this.rings = null;
    this.sc = null;
  }
}
