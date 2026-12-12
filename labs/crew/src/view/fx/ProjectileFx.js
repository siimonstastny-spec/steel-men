// STEEL MEN: Crew - [C88] weapon projectiles and beams drawn from the RTS Proj_* GLB models: one InstancedMesh per model
// (+ an additive halo of the same geometry when the model has extras `glow`), shared geometry and material, colour per
// instance. Pattern: RTS src/fx/ProjectileRenderer.js (own code). Draws per frame (between begin and end):
//  - shot(): a flying projectile (scale_mode size: rockets, shells, tracers, plasma, bolts, bombs; a beam model on a
//    projectile = a laser bolt segment behind it),
//  - beamNow(): a beam from -> to this frame (arm laser / arc, flame cone of scale_mode length),
//  - visual-only items with a life: ray beams (C85 RAY), EMP waves (scale_mode radius), flame cones.
// glTF axes: the models fly along local +Z, Y is up. Extras read: scale_mode, fx_shape, length, spin, spin_axis, pulse,
// flicker, flicker_frames, glow, cone_angle, expand_seconds, beam_width, arc_width. Not read (see docs/notes/c88): trail,
// trail_offset, trail_mesh, ballistic (the howitzer shell already flies a real arc), fall.
// Visual only: own random generator; nothing allocated per frame.
import * as THREE from 'three';
import { WEAPON_FX, WEAPON_FX_CLIPS } from '../../config.js';
import { effectDensity } from '../../core/Graphics.js';

export const ITEM = Object.freeze({ beam: 1, wave: 2, flame: 3 });

const TAU = Math.PI * 2;
const DEG = Math.PI / 180;
const MIN_LENGTH = 1e-4;
const GOLDEN = 0.6180339887;        // golden ratio share: spreads the shots' phases (shot id x this)
const PHASE_HASH_SCALE = 1000;      // phase (rad) -> integer for the flicker hash

const _m = new THREE.Matrix4();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _d = new THREE.Vector3();
const _side = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _qs = new THREE.Quaternion();
const _c = new THREE.Color();
const _h = new THREE.Color();
const _white = new THREE.Color(1, 1, 1);
const UP = new THREE.Vector3(0, 1, 0);
const AXIS_Z = new THREE.Vector3(0, 0, 1);
const AXIS_X = new THREE.Vector3(1, 0, 0);
const NO_RAYCAST = () => {};

function finishMesh(mesh, n) {
  mesh.count = n;
  mesh.visible = n > 0;   // no empty draw call
  if (n > 0) { mesh.instanceMatrix.needsUpdate = true; mesh.instanceColor.needsUpdate = true; }
}

function makeInstanced(scene, geo, mat, capacity, order) {
  const m = new THREE.InstancedMesh(geo, mat, capacity);
  m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  m.setColorAt(0, _white);   // allocates instanceColor
  m.instanceColor.setUsage(THREE.DynamicDrawUsage);
  m.count = 0;
  m.visible = false;
  m.frustumCulled = false;
  m.castShadow = false;
  m.receiveShadow = false;
  m.renderOrder = order;
  m.raycast = NO_RAYCAST;
  scene.add(m);
  return m;
}

/** One Proj_* model: core (+ halo) instanced meshes, extras parsed once */
class Batch {
  constructor(scene, name, entry, capacity) {
    let mesh = null;
    entry.root.traverse((o) => { if (!mesh && o.isMesh) mesh = o; });
    this.ok = !!mesh;
    if (!mesh) return;
    const ex = entry.extras ?? {};
    this.scene = scene;
    this.mode = ex.scale_mode ?? (ex.fx_shape === 'beam' ? 'beam' : 'size');
    entry.root.updateMatrixWorld(true);
    this.geo = mesh.geometry.clone();
    this.geo.applyMatrix4(_m.copy(entry.root.matrixWorld).invert().multiply(mesh.matrixWorld));
    const src = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
    this.baseColor = new THREE.Color(1, 1, 1);
    if (src?.emissive && (src.emissive.r + src.emissive.g + src.emissive.b) > 0) this.baseColor.copy(src.emissive);
    else if (src?.color) this.baseColor.copy(src.color);
    this.additive = this.mode !== 'size' || !!src?.transparent;
    this.coreMat = new THREE.MeshBasicMaterial({
      color: 0xffffff, side: THREE.DoubleSide, transparent: this.additive, depthWrite: !this.additive,
      blending: this.additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    });
    this.core = makeInstanced(scene, this.geo, this.coreMat, capacity, WEAPON_FX.renderOrder);
    this.glow = Number(ex.glow) || 0;
    this.haloMat = null;
    this.halo = null;
    if (this.glow > 0) {
      this.haloMat = new THREE.MeshBasicMaterial({
        color: 0xffffff, side: THREE.DoubleSide, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      });
      this.halo = makeInstanced(scene, this.geo, this.haloMat, capacity, WEAPON_FX.renderOrder + 1);
    }
    this.n = 0;
    this.length = Number(ex.length) || 1;   // model length at scale 1 (stretch of fast shots)
    this.spin = Number(ex.spin) || 0;
    this.spinUp = ex.spin_axis === 'up';
    this.pulseHz = Array.isArray(ex.pulse) ? Number(ex.pulse[0]) || 0 : 0;
    this.pulseAmp = Array.isArray(ex.pulse) ? Number(ex.pulse[1]) || 0 : 0;
    this.flicker = ex.flicker === 'mirror_xz';
    this.flickerFrames = Math.max(1, Number(ex.flicker_frames) || 1);
    this.coneDeg = Number(ex.cone_angle) || WEAPON_FX.flameConeDeg;
    this.expandSeconds = Number(ex.expand_seconds) || 0;
    this.beamWidth = Number(ex.beam_width ?? ex.arc_width) || 1;
    this.lengthFactor = this.mode === 'size' ? 1 + this.glow * WEAPON_FX.haloLength : 1;
    this.widthFactor = 1 + this.glow * WEAPON_FX.haloWidth;
  }

  /** One instance from the module scratch _p / _q / _s, colour _c x strength; halo = false: no halo for it */
  write(strength, limit, halo = true) {
    if (this.n >= limit) return false;
    const i = this.n++;
    _m.compose(_p, _q, _s);
    this.core.setMatrixAt(i, _m);
    _h.copy(_c).multiplyScalar(strength);
    this.core.setColorAt(i, _h);
    if (this.halo && !halo) {   // same index as the core: an invisible (black, additive) halo instance
      this.halo.setMatrixAt(i, _m);
      this.halo.setColorAt(i, _h.setRGB(0, 0, 0));
    } else if (this.halo) {
      _s.x *= this.widthFactor; _s.y *= this.widthFactor; _s.z *= this.lengthFactor;
      _m.compose(_p, _q, _s);
      this.halo.setMatrixAt(i, _m);
      _h.copy(_c).multiplyScalar(strength * this.glow * WEAPON_FX.haloStrength);
      this.halo.setColorAt(i, _h);
    }
    return true;
  }

  finish() {
    finishMesh(this.core, this.n);
    if (this.halo) finishMesh(this.halo, this.n);
  }

  dispose() {
    if (!this.ok) return;
    this.scene.remove(this.core);
    this.core.dispose();
    this.coreMat.dispose();
    if (this.halo) { this.scene.remove(this.halo); this.halo.dispose(); this.haloMat.dispose(); }
    this.geo.dispose();
  }
}

export class ProjectileFx {
  /**
   * @param {THREE.Scene} scene
   * @param {import('./FxLibrary.js').FxLibrary} library
   */
  constructor(scene, library) {
    this.scene = scene;
    this.library = library;
    this.batches = new Map();   // name -> Batch (false = model without a mesh)
    this.batchList = [];
    this.items = [];            // live visual items
    this.free = [];             // recycled items
    this.lim = WEAPON_FX.byDensity.full;
    this.onWaveFull = null;     // (item) - an EMP wave reached its radius (WeaponFx: the impact starts then)
    this.rngState = WEAPON_FX.rngSeed >>> 0;
    this.dt = 0;
    this.time = 0;
  }

  /** Own mulberry32 (visual phases) - never the simulation's generator */
  rand() {
    let t = (this.rngState = (this.rngState + 0x6d2b79f5) >>> 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** Batch of a model (created once the model has loaded; null until then / without a mesh) */
  batch(name) {
    if (!name) return null;
    let b = this.batches.get(name);
    if (b === undefined) {
      const entry = this.library.get(name);
      if (!entry) return null;
      b = new Batch(this.scene, name, entry, WEAPON_FX.byDensity.full.maxPerMesh);
      if (!b.ok) b = false; else this.batchList.push(b);
      this.batches.set(name, b);
    }
    return b || null;
  }

  /** scale_mode of a loaded model (null while not loaded) */
  mode(name) {
    return this.batch(name)?.mode ?? null;
  }

  /** Start of a frame: limits of the effect density, instance counts reset */
  begin(dt) {
    this.dt = dt;
    this.time += dt;
    this.lim = WEAPON_FX.byDensity[effectDensity()] ?? WEAPON_FX.byDensity.full;
    const list = this.batchList;
    for (let i = 0; i < list.length; i++) list[i].n = 0;
  }

  /** End of a frame: items advanced and drawn, counts uploaded, empty meshes hidden */
  end() {
    this.#updateItems(this.dt);
    const list = this.batchList;
    for (let i = 0; i < list.length; i++) list[i].finish();
  }

  // ---------------------------------------------------------------- per frame

  /**
   * A flying projectile at (x, y, z) along the unit direction d, speed m/s; v = variant (WeaponFxMap); seed = a stable
   * number of the shot (its id: phase); flown = m flown so far (wobble fade-in). @returns false = not drawn (draw simple)
   */
  shot(v, x, y, z, dx, dy, dz, speed, seed, flown) {
    const b = this.batch(v.projectile);
    if (!b) return false;
    const phase = ((seed * GOLDEN) % 1) * TAU;
    _c.copy(v.color >= 0 ? _h.setHex(v.color) : b.baseColor);
    if (b.mode === 'beam') {   // laser bolt: a short beam ending at the projectile
      const len = WEAPON_FX.boltLength;
      _d.set(dx, dy, dz);
      _p.set(x - dx * len, y - dy * len, z - dz * len);
      _q.setFromUnitVectors(AXIS_Z, _d);
      const w = this.#beamWidth(b, v) * this.#pulse(b, this.time, phase);
      _s.set(w, w, len);
      return b.write(1, this.lim.maxPerMesh);
    }
    if (b.mode !== 'size') return false;
    _d.set(dx, dy, dz);
    _p.set(x, y, z);
    if (v.wobbleAmp > 0 && speed > 0) {
      const age = flown / speed;
      _side.crossVectors(_d, UP);
      if (_side.lengthSq() < MIN_LENGTH) _side.copy(AXIS_X);
      _side.normalize();
      const ramp = Math.min(1, age / Math.max(MIN_LENGTH, WEAPON_FX.wobbleRampSeconds));
      _p.addScaledVector(_side, v.wobbleAmp * WEAPON_FX.wobbleScale * ramp * Math.sin(TAU * v.wobbleHz * age + phase));
    }
    this.#orient(b, _d, this.time, phase);
    const s = v.size * WEAPON_FX.sizeScale * this.#pulse(b, this.time, phase);
    // a fast shot stretched along its flight, the tail behind the real position
    const zs = Math.min(s * WEAPON_FX.maxStretch, Math.max(s, (speed * WEAPON_FX.stretchSeconds) / b.length));
    if (zs > s) _p.addScaledVector(_d, -(zs - s) * b.length * 0.5);
    _s.set(s, s, zs);
    return b.write(1, this.lim.maxPerMesh);
  }

  /**
   * A beam this frame (held arm laser / arc; flame cone for a model of scale_mode length). color -1 = model colour.
   * half = cone half angle (rad, length mode). @returns false = not drawn
   */
  beamNow(name, v, fx, fy, fz, tx, ty, tz, half = 0) {
    const b = this.batch(name);
    if (!b) return false;
    _d.set(tx - fx, ty - fy, tz - fz);
    const len = _d.length();
    if (len < MIN_LENGTH) return true;
    _d.multiplyScalar(1 / len);
    _c.copy(v.color >= 0 ? _h.setHex(v.color) : b.baseColor);
    _p.set(fx, fy, fz);
    _q.setFromUnitVectors(AXIS_Z, _d);
    if (b.mode === 'length') {
      const cross = (len * Math.tan(half)) / Math.tan((b.coneDeg * DEG) / 2) * this.#pulse(b, this.time, 0);
      _s.set(cross, cross, len);
    } else if (b.mode === 'beam') {
      const w = this.#beamWidth(b, v) * this.#pulse(b, this.time, 0);
      _s.set(w, w, len);
      if (b.flicker) this.#flicker(b, this.time, 0);
    } else return false;
    return b.write(1, this.lim.maxPerMesh);
  }

  // ---------------------------------------------------------------- visual-only items

  #item(type, name) {
    if (this.items.length >= this.lim.maxItems) return null;
    if (!this.batch(name)) return null;
    const it = this.free.pop() ?? { from: new THREE.Vector3(), to: new THREE.Vector3(), payload: null, own: false };
    it.type = type;
    it.name = name;
    it.age = 0;
    it.phase = this.rand() * TAU;
    it.payload = null;
    it.color = -1;
    it.width = 0; it.life = 0; it.fade = 0; it.radius = 0; it.expand = 0; it.full = false;
    it.own = false;   // WeaponFx: an own EMP wave
    this.items.push(it);
    return it;
  }

  /** Beam from -> to for `life` s (C85 RAY), fading over the last fade share; v = variant (width, colour) */
  beam(name, v, from, to, life, fade = WEAPON_FX.beamFadeFraction) {
    const it = this.#item(ITEM.beam, name);
    if (!it) return null;
    const b = this.batch(name);
    it.from.copy(from); it.to.copy(to);
    it.color = v.color; it.width = this.#beamWidth(b, v); it.life = life; it.fade = fade;
    return it;
  }

  /** EMP wave (scale_mode radius) at a ground point growing 0 -> radius over the model's expand_seconds, then fading */
  wave(name, center, color, radius, payload) {
    const it = this.#item(ITEM.wave, name);
    if (!it) return null;
    const b = this.batch(name);
    it.from.copy(center);
    it.color = color; it.radius = radius;
    it.expand = b.expandSeconds;
    it.life = b.expandSeconds + WEAPON_FX.waveFadeSeconds;
    it.payload = payload;
    return it;
  }

  #updateItems(dt) {
    const items = this.items;
    let n = 0;
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      it.age += dt;
      if (it.type === ITEM.wave && !it.full && it.age >= it.expand) {
        it.full = true;
        try { this.onWaveFull?.(it); } catch (e) { console.warn('[ProjectileFx] onWaveFull:', e); }
      }
      if (it.age >= it.life) { it.payload = null; this.free.push(it); continue; }
      this.#drawItem(it);
      items[n++] = it;
    }
    items.length = n;
  }

  /** Ends every item without its effect (tier switch, round restart) */
  clear() {
    for (let i = 0; i < this.items.length; i++) { this.items[i].payload = null; this.free.push(this.items[i]); }
    this.items.length = 0;
    const list = this.batchList;
    for (let i = 0; i < list.length; i++) { list[i].n = 0; list[i].finish(); }
  }

  #drawItem(it) {
    const b = this.batch(it.name);
    if (!b) return;
    const k = it.age / it.life;
    const strength = it.fade > 0 && k > 1 - it.fade ? (1 - k) / it.fade : 1;
    const pulse = this.#pulse(b, it.age, it.phase);
    _c.copy(it.color >= 0 ? _h.setHex(it.color) : b.baseColor);
    if (it.type === ITEM.beam) {
      _d.subVectors(it.to, it.from);
      const len = _d.length();
      if (len < MIN_LENGTH) return;
      _d.multiplyScalar(1 / len);
      _p.copy(it.from);
      _q.setFromUnitVectors(AXIS_Z, _d);
      const w = it.width * pulse;
      _s.set(w, w, len);
      if (b.flicker) this.#flicker(b, it.age, it.phase);
      b.write(strength, this.lim.maxPerMesh);
    } else if (it.type === ITEM.wave) {
      const r = it.radius * (it.expand > 0 ? Math.min(1, it.age / it.expand) : 1) * pulse;
      const kf = it.age > it.expand ? (it.age - it.expand) / Math.max(MIN_LENGTH, it.life - it.expand) : 0;
      _p.copy(it.from);
      _q.identity();
      _s.set(r, WEAPON_FX.waveHeight, r);   // [C88 QA] fixed height: no white wall round the own cockpit
      b.write(strength * (1 - kf), this.lim.maxPerMesh, !it.own);   // the own wave without halo
    }
  }

  /** [C88 review D5] Every batch visible (true) for renderer.compile; false = back to its instance count */
  showAll(on) {
    const list = this.batchList;
    for (let i = 0; i < list.length; i++) {
      const b = list[i];
      b.core.visible = on || b.n > 0;
      if (b.halo) b.halo.visible = on || b.n > 0;
    }
  }

  // ---------------------------------------------------------------- helpers (module scratch)

  #beamWidth(b, v) {
    return Math.max(WEAPON_FX.beamMinWidth, b.beamWidth * (v.beamWidth || 1) * WEAPON_FX.beamWidthScale);
  }

  // _q = direction d (unit) + spin about the flight axis (or local up for spin_axis up)
  #orient(b, d, t, phase) {
    _q.setFromUnitVectors(AXIS_Z, d);
    if (b.spin) {
      _qs.setFromAxisAngle(b.spinUp ? UP : AXIS_Z, TAU * b.spin * t + phase);
      _q.multiply(_qs);
    }
  }

  #pulse(b, t, phase) {
    return b.pulseAmp ? 1 + b.pulseAmp * Math.sin(TAU * b.pulseHz * t + phase) : 1;
  }

  // flicker mirror_xz: every flicker_frames frames mirror x and / or y by a hash of the step (no state)
  #flicker(b, t, phase) {
    const step = Math.floor((t * WEAPON_FX_CLIPS.clipFps) / b.flickerFrames);
    const h = hash2(step, Math.floor(phase * PHASE_HASH_SCALE));
    if (h & 1) _s.x = -_s.x;
    if (h & 2) _s.y = -_s.y;
  }

  dispose() {
    this.clear();
    for (const b of this.batchList) b.dispose();
    this.batchList.length = 0;
    this.batches.clear();
    this.free.length = 0;
    this.onWaveFull = null;
  }
}

function hash2(a, b) {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 0x632be5ab, 0xc2b2ae35);
  h ^= h >>> 13;
  h = Math.imul(h, 0x27d4eb2f);
  return (h ^ (h >>> 16)) >>> 0;
}
