// Steel Men – [K8-W1] artillery / eruption effect (script `artillerySalvo`): a pulsing warning ring with a fill that grows
// until the impact (`artyWarn`), then a flash and an expanding ring (`artyHit`); `artyEnd` removes the circles of a salvo.
// Batched: 2 InstancedMeshes (ring, disc) with shared geometries and additive materials, a fixed slot pool, built lazily on
// the first event, nothing allocated per frame. Fade = instance colour towards black (additive). Visual only.
import * as THREE from 'three';
import { uiConst, TICK_RATE, clamp01 } from '../k5/shared.js';

const MAX_CIRCLES = uiConst('artyMaxCircles', 32);      // circles drawn at once (the oldest slot is reused)
const LIFT = uiConst('artyLift', 0.6);                  // units above the terrain
const RING_WIDTH = uiConst('artyRingWidth', 0.08);      // ring width as a share of the radius
const SEGMENTS = uiConst('artySegments', 48);
const IMPACT_SECONDS = uiConst('artyImpactSeconds', 0.9);
const IMPACT_GROW = uiConst('artyImpactGrow', 0.4);     // the impact ring grows by this share of the radius
const WARN_COLOR = uiConst('artyWarnColor', 0xff3b1f);
const FILL_COLOR = uiConst('artyFillColor', 0xff6a2a);
const IMPACT_COLOR = uiConst('artyImpactColor', 0xffd27a);
const FILL_LEVEL = uiConst('artyFillLevel', 0.35);      // brightness of the countdown fill
const PULSE_HZ = uiConst('artyPulseHz', [1.5, 6]);      // ring pulse frequency at the start / end of the warning
const STALE_SECONDS = uiConst('artyStaleSeconds', 2);  // a warning circle without its impact disappears this long after it
const TAU = Math.PI * 2;
const FREE = 0;
const WARN = 1;
const HIT = 2;

const _obj = new THREE.Object3D();
const _col = new THREE.Color();
const _warnCol = new THREE.Color(WARN_COLOR);
const _fillCol = new THREE.Color(FILL_COLOR);
const _hitCol = new THREE.Color(IMPACT_COLOR);

export class ArtyFx {
  /** @param {{ scene: THREE.Scene, world: { heightAt?: (x:number, z:number) => number, scenario?: object } }} opts */
  constructor({ scene, world }) {
    this.scene = scene;
    this.world = world;
    this.time = 0;
    this.kind = new Uint8Array(MAX_CIRCLES);
    this.x = new Float32Array(MAX_CIRCLES);
    this.y = new Float32Array(MAX_CIRCLES);
    this.z = new Float32Array(MAX_CIRCLES);
    this.r = new Float32Array(MAX_CIRCLES);
    this.t0 = new Float64Array(MAX_CIRCLES);  // warning start (simulation seconds)
    this.t1 = new Float64Array(MAX_CIRCLES);  // impact (simulation seconds)
    this.age = new Float32Array(MAX_CIRCLES); // impact age (visual seconds)
    this.ids = new Array(MAX_CIRCLES).fill(null);
    this.idx = new Int32Array(MAX_CIRCLES);
    this.next = 0;
    this.live = 0;
    this.warnedFull = false;
    this.ring = null;
    this.disc = null;
    this.ringGeo = this.discGeo = this.ringMat = this.discMat = null;
  }

  /** Simulation clock in seconds (pause and game speed are right) */
  now() { return (this.world?.tick ?? 0) / TICK_RATE; }

  #build() {
    this.ringGeo = new THREE.RingGeometry(1 - RING_WIDTH, 1, SEGMENTS).rotateX(-Math.PI / 2);
    this.discGeo = new THREE.CircleGeometry(1, SEGMENTS).rotateX(-Math.PI / 2);
    const mat = (depthTest) => new THREE.MeshBasicMaterial({
      color: 0xffffff, transparent: true, depthWrite: false, depthTest, blending: THREE.AdditiveBlending,
      fog: false, toneMapped: false, side: THREE.DoubleSide,
    });
    this.ringMat = mat(false); // the warning stays visible behind hills and units
    this.discMat = mat(true);
    this.ring = this.#mesh(this.ringGeo, this.ringMat, 'k8ArtyRing', 3);
    this.disc = this.#mesh(this.discGeo, this.discMat, 'k8ArtyDisc', 2);
  }

  #mesh(geo, mat, name, order) {
    const m = new THREE.InstancedMesh(geo, mat, MAX_CIRCLES);
    m.name = name;
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    _obj.position.set(0, 0, 0); _obj.rotation.set(0, 0, 0); _obj.scale.set(0, 0, 0); _obj.updateMatrix();
    _col.setRGB(0, 0, 0);
    for (let i = 0; i < MAX_CIRCLES; i++) { m.setMatrixAt(i, _obj.matrix); m.setColorAt(i, _col); }
    m.instanceColor.setUsage(THREE.DynamicDrawUsage);
    m.count = 0;
    m.frustumCulled = false;
    m.renderOrder = order;
    m.raycast = () => {}; // never picked
    this.scene.add(m);
    return m;
  }

  #slot() {
    for (let n = 0; n < MAX_CIRCLES; n++) {
      const i = (this.next + n) % MAX_CIRCLES;
      if (this.kind[i] === FREE) { this.next = (i + 1) % MAX_CIRCLES; return i; }
    }
    const i = this.next; // full: reuse the oldest-ish slot
    if (!this.warnedFull) { this.warnedFull = true; console.warn(`[k8] ArtyFx: more than ${MAX_CIRCLES} circles (MECHANICS.ui.artyMaxCircles) – reusing slots`); }
    this.next = (i + 1) % MAX_CIRCLES;
    this.live--;
    return i;
  }

  #place(i, x, z, r) {
    const h = typeof this.world?.heightAt === 'function' ? this.world.heightAt(x, z) : 0;
    this.x[i] = x; this.z[i] = z; this.r[i] = r > 0 ? r : 1;
    this.y[i] = (Number.isFinite(h) ? h : 0) + LIFT;
  }

  /** Warning circle: { id, index, x, z, r, seconds }; `secondsLeft` (restore) defaults to `seconds` */
  warn(id, index, x, z, r, seconds, secondsLeft = seconds) {
    if (!this.ring) this.#build();
    const i = this.#slot();
    const now = this.now();
    this.#place(i, x, z, r);
    this.kind[i] = WARN;
    this.t1[i] = now + Math.max(0, secondsLeft);
    this.t0[i] = this.t1[i] - Math.max(1e-3, seconds);
    this.ids[i] = id;
    this.idx[i] = index;
    this.live++;
  }

  /** Impact: turns the matching warning circle into the flash (or adds one) */
  hit(id, index, x, z, r) {
    if (!this.ring) this.#build();
    let i = -1;
    for (let k = 0; k < MAX_CIRCLES; k++) if (this.kind[k] === WARN && this.ids[k] === id && this.idx[k] === index) { i = k; break; }
    if (i < 0) { i = this.#slot(); this.live++; }
    this.#place(i, x, z, r);
    this.kind[i] = HIT;
    this.age[i] = 0;
    this.ids[i] = id;
    this.idx[i] = index;
  }

  /** The salvo ended: its warning circles disappear (flashes play out) */
  end(id) {
    for (let k = 0; k < MAX_CIRCLES; k++) if (this.kind[k] === WARN && this.ids[k] === id) this.#free(k);
  }

  clear() {
    for (let k = 0; k < MAX_CIRCLES; k++) if (this.kind[k] !== FREE) this.#free(k);
    this.#flush(0);
  }

  #free(k) {
    this.kind[k] = FREE;
    this.ids[k] = null;
    this.live--;
    if (this.ring) this.#hide(k); // hidden once here, not every frame in update
  }

  update(dt) {
    if (!this.ring) return;
    if (this.live <= 0) { if (this.ring.count) this.#flush(0); return; }
    this.time += dt;
    const now = this.now();
    let hi = -1;
    for (let i = 0; i < MAX_CIRCLES; i++) {
      const kind = this.kind[i];
      if (kind === FREE) continue;
      const r = this.r[i];
      _obj.position.set(this.x[i], this.y[i], this.z[i]);
      if (kind === WARN) {
        if (now > this.t1[i] + STALE_SECONDS) { this.#free(i); continue; } // impact never came (missed event)
        const p = clamp01((now - this.t0[i]) / (this.t1[i] - this.t0[i]));
        const hz = PULSE_HZ[0] + (PULSE_HZ[1] - PULSE_HZ[0]) * p;
        const pulse = 0.6 + 0.4 * Math.sin(this.time * TAU * hz);
        this.#set(this.ring, i, r, _col.copy(_warnCol).multiplyScalar(pulse));
        this.#set(this.disc, i, Math.max(1e-3, r * p), _col.copy(_fillCol).multiplyScalar(FILL_LEVEL * (0.5 + 0.5 * p)));
      } else {
        this.age[i] += dt;
        const a = this.age[i] / IMPACT_SECONDS;
        if (a >= 1) { this.#free(i); continue; }
        const fade = (1 - a) * (1 - a);
        this.#set(this.ring, i, r * (1 + IMPACT_GROW * a), _col.copy(_hitCol).multiplyScalar(fade));
        this.#set(this.disc, i, r * (0.5 + 0.5 * clamp01(a * 3)), _col.copy(_hitCol).multiplyScalar(fade));
      }
      hi = i;
    }
    this.#flush(hi + 1);
  }

  #set(mesh, i, scale, color) {
    _obj.scale.set(scale, 1, scale);
    _obj.updateMatrix();
    mesh.setMatrixAt(i, _obj.matrix);
    mesh.setColorAt(i, color);
  }

  #hide(i) {
    _obj.scale.set(0, 0, 0);
    _obj.updateMatrix();
    this.ring.setMatrixAt(i, _obj.matrix);
    this.disc.setMatrixAt(i, _obj.matrix);
  }

  #flush(count) {
    if (!this.ring) return;
    this.ring.count = this.disc.count = count;
    this.ring.instanceMatrix.needsUpdate = this.disc.instanceMatrix.needsUpdate = true;
    this.ring.instanceColor.needsUpdate = this.disc.instanceColor.needsUpdate = true;
  }

  dispose() {
    if (this.ring) { this.scene.remove(this.ring); this.ring.dispose(); }
    if (this.disc) { this.scene.remove(this.disc); this.disc.dispose(); }
    this.ringGeo?.dispose(); this.discGeo?.dispose();
    this.ringMat?.dispose(); this.discMat?.dispose();
    this.ring = this.disc = this.ringGeo = this.discGeo = this.ringMat = this.discMat = null;
    this.scene = this.world = null;
  }
}
