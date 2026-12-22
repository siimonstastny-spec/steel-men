// Steel Men – [FX1-W1] weapon projectiles drawn from the Proj_* GLB models: one InstancedMesh per model (+ an additive halo
// of the same geometry when the model has extras `glow`), shared geometry and material, recoloured per instance. Draws
//  - the travelling projectiles of Effects' ProjectileBatch (addProjectile, read only: rec.pos / rec.dir* are never written;
//    drawn at rec.vPos = rec.pos + the fading launch offset of a V2 mech's animated muzzle, [AN1-F7]),
//  - visual-only items of instant weapons: beams (laser, arc, rail trail), bullets flying along the shot line (hitscan guns,
//    rail dart), EMP waves and flame cones.
// scale_mode (extras): size = uniform × size, beam = origin at the muzzle, z = distance, x/y = width, length = uniform ×
// length (flame), radius = uniform × radius (EMP wave). glTF axes: the models fly along local +Z (Blender −Y), Y is up.
// Extras read: scale_mode, spin, spin_axis, pulse, flicker, flicker_frames, glow, trail, trail_offset, ballistic, cone_angle,
// expand_seconds. Visual only: own random generator, never world.rng; nothing allocated per frame.
import * as THREE from 'three';
import { VFX, WEAPON_FX, WEAPON_FX_CLIPS } from '../config.js';
import { effectScale } from '../core/Graphics.js';

export const ITEM = Object.freeze({ beam: 1, bullet: 2, wave: 3, flame: 4 });

const TAU = Math.PI * 2;
const DEG = Math.PI / 180;
const CLIP_FPS = WEAPON_FX_CLIPS.clipFps;   // flicker_frames are frames of the Blender scene
const MIN_LENGTH = 1e-4;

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

/** One Proj_* model: core (+ halo) instanced meshes */
class Batch {
  constructor(scene, name, entry, capacity) {
    let mesh = null;
    entry.root.traverse((o) => { if (!mesh && o.isMesh) mesh = o; });
    this.ok = !!mesh;
    if (!mesh) return;
    const ex = entry.extras ?? {};
    this.name = name;
    this.scene = scene;
    this.extras = ex;
    this.mode = ex.scale_mode ?? (ex.fx_shape === 'beam' ? 'beam' : 'size');
    // geometry in the root's space (the exported root has no transform; this keeps it right if it ever has)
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
    this.core = makeInstanced(scene, this.geo, this.coreMat, capacity, WEAPON_FX_RENDER_ORDER);
    this.glow = Number(ex.glow) || 0;
    this.haloMat = null;
    this.halo = null;
    if (this.glow > 0) {
      this.haloMat = new THREE.MeshBasicMaterial({
        color: 0xffffff, side: THREE.DoubleSide, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      });
      this.halo = makeInstanced(scene, this.geo, this.haloMat, capacity, WEAPON_FX_RENDER_ORDER + 1);
    }
    this.capacity = capacity;
    this.n = 0;
    // extras, parsed once
    this.spin = Number(ex.spin) || 0;
    this.spinUp = ex.spin_axis === 'up';
    this.pulseHz = Array.isArray(ex.pulse) ? Number(ex.pulse[0]) || 0 : 0;
    this.pulseAmp = Array.isArray(ex.pulse) ? Number(ex.pulse[1]) || 0 : 0;
    this.flicker = ex.flicker === 'mirror_xz';
    this.flickerFrames = Math.max(1, Number(ex.flicker_frames) || 1);
    this.trail = WEAPON_FX.trails[ex.trail] ?? null;
    this.trailOffset = Number(ex.trail_offset) || 0;
    this.ballistic = ex.ballistic === true;
    this.coneDeg = Number(ex.cone_angle) || WEAPON_FX.flameConeDeg;
    this.expandSeconds = Number(ex.expand_seconds) || 0;
    this.lengthFactor = this.mode === 'size' ? 1 + this.glow * WEAPON_FX.haloLength : 1;
    this.widthFactor = 1 + this.glow * WEAPON_FX.haloWidth;
  }

  /** Writes one instance: position _p, rotation _q, scale _s (all module scratch), colour _c × strength */
  write(strength, limit) {
    if (this.n >= limit) return false;
    const i = this.n++;
    _m.compose(_p, _q, _s);
    this.core.setMatrixAt(i, _m);
    _h.copy(_c).multiplyScalar(strength);
    this.core.setColorAt(i, _h);
    if (this.halo) {
      // cross-section = local x / y, length = local z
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

// drawn after the units, with the other weapon effects
const WEAPON_FX_RENDER_ORDER = VFX.renderOrder;

function finishMesh(mesh, n) {
  mesh.count = n;
  mesh.visible = n > 0; // no empty draw call
  if (n > 0) { mesh.instanceMatrix.needsUpdate = true; mesh.instanceColor.needsUpdate = true; }
}

function makeInstanced(scene, geo, mat, capacity, order) {
  const m = new THREE.InstancedMesh(geo, mat, capacity);
  m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  m.setColorAt(0, _white); // allocates instanceColor
  m.instanceColor.setUsage(THREE.DynamicDrawUsage);
  m.count = 0;
  m.visible = false;
  m.frustumCulled = false; // instances move; the geometry's bounding sphere would cull them
  m.castShadow = false;
  m.receiveShadow = false;
  m.renderOrder = order;
  m.raycast = () => {};
  scene.add(m);
  return m;
}

export class ProjectileRenderer {
  /**
   * @param {THREE.Scene} scene
   * @param {import('./FxLibrary.js').FxLibrary} library
   * @param {() => (object|null)} getField  explosion ParticleField for trails (null = no trails)
   */
  constructor(scene, library, getField) {
    this.scene = scene;
    this.library = library;
    this.getField = getField;
    this.batches = new Map();   // name -> Batch (false = model without a mesh)
    this.items = [];            // live visual items
    this.free = [];             // recycled items
    this.density = WEAPON_FX.byDensity.full;
    this.onItemEnd = null;      // (item, cancelled) – set by Effects: bullet impact, endHold of beams / flames
    this.rngState = WEAPON_FX.rngSeed >>> 0;
    this.dt = 0;
    this.time = 0;
    this.trailScale = 1;
  }

  /** Own mulberry32 (visual phases, flicker) – never world.rng */
  rand() {
    let t = (this.rngState = (this.rngState + 0x6d2b79f5) >>> 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** WEAPON_FX.byDensity entry of the current effect density */
  setDensity(cfg) {
    this.density = cfg ?? WEAPON_FX.byDensity.full;
  }

  /** Batch of a model, created when the model is loaded (null until then / for a model without mesh) */
  batch(name) {
    if (!name) return null;
    let b = this.batches.get(name);
    if (b === undefined) {
      const entry = this.library.get(name);
      if (!entry) return null;
      b = new Batch(this.scene, name, entry, WEAPON_FX.maxInstancesPerMesh);
      if (!b.ok) b = false;
      this.batches.set(name, b);
    }
    return b || null;
  }

  /** Extras of a loaded model (null while not loaded) */
  extras(name) {
    return name ? this.library.get(name)?.extras ?? null : null;
  }

  /** Start of a drawn frame: instance counts reset */
  begin(dt) {
    this.dt = dt;
    this.time += dt;
    this.trailScale = this.density.trails ? effectScale() : 0;
    for (const b of this.batches.values()) if (b) b.n = 0;
  }

  /** End of a drawn frame: counts and buffers uploaded, empty meshes hidden */
  end() {
    for (const b of this.batches.values()) if (b) b.finish();
  }

  // ---------------------------------------------------------------- travelling projectiles (ProjectileBatch records)

  /**
   * Draws one live projectile record (read only except its visual fields vAge, vTotal, vTrail). Visual offsets (ballistic
   * arc, wobble), spin and pulse are in the drawn matrix only. @returns false when its model is not loaded (draw it simple)
   */
  addProjectile(rec) {
    const v = rec.vis;
    const b = v ? this.batch(v.projectile) : null;
    if (!b || b.mode !== 'size') return false;
    rec.vAge += this.dt;
    _d.set(rec.dirX, rec.dirY, rec.dirZ);
    const len = _d.length();
    if (len < MIN_LENGTH) return true; // no direction yet: skip one frame
    if (rec.vTotal < 0) rec.vTotal = len; // first frame: distance from the launch point to the aim point
    _d.multiplyScalar(1 / len);
    _p.copy(rec.vPos ?? rec.pos); // [AN1-F7 muzzle] drawn position (simulated + fading offset from the animated muzzle)
    const t = rec.vTotal > MIN_LENGTH ? Math.min(1, (rec.speed * rec.vAge) / rec.vTotal) : 1;
    if (b.ballistic) {
      const h = Math.min(WEAPON_FX.ballisticMaxHeight, rec.vTotal * WEAPON_FX.ballisticArc);
      _p.y += h * 4 * t * (1 - t);
      _d.y += (h * 4 * (1 - 2 * t)) / Math.max(rec.vTotal, MIN_LENGTH); // slope of the arc tilts the shell
      _d.normalize();
    }
    if (v.wobbleAmp > 0) {
      _side.crossVectors(_d, UP);
      if (_side.lengthSq() < MIN_LENGTH) _side.copy(AXIS_X);
      _side.normalize();
      const env = WEAPON_FX.wobbleEnvelope ? Math.sin(Math.PI * t) : 1;
      _p.addScaledVector(_side, v.wobbleAmp * env * Math.sin(TAU * v.wobbleHz * rec.vAge + rec.vPhase));
    }
    this.#orient(b, _d, rec.vAge, rec.vPhase);
    const s = rec.vSize * this.#pulse(b, rec.vAge, rec.vPhase);
    _s.set(s, s, s);
    this.#color(b, rec.vColor);
    b.write(1, this.#limit());
    if (b.trail && this.trailScale > 0) rec.vTrail = this.#trail(b, rec.vPos ?? rec.pos, _d, rec.vSize, rec.vTrail);
    return true;
  }

  // ---------------------------------------------------------------- visual-only items

  #item(type, name) {
    if (this.items.length >= Math.min(WEAPON_FX.maxItems, this.density.maxItems)) return null;
    const b = this.batch(name);
    if (!b) return null;
    const it = this.free.pop() ?? { from: new THREE.Vector3(), to: new THREE.Vector3(), dir: new THREE.Vector3() };
    it.type = type;
    it.name = name;
    it.age = 0;
    it.phase = this.rand() * TAU;
    it.trail = 0;
    it.muzzle = -1;   // ClipFxPool handles held by the item (Effects ends them in onItemEnd)
    it.impact = -1;
    it.payload = null;
    it.color = -1;
    it.strength = 1;  // [NM3-W1b] brightness of the item (side beams of a prism are weaker)
    this.items.push(it);
    return it;
  }

  /**
   * Beam from `from` to `to` (scale_mode beam: laser, arc, rail trail) for `life` s, fading over fadeFraction.
   * @param {number} width  absolute x / y scale (extras beam_width × weapon beamWidth …, computed by the caller)
   * @returns item or null (pool full / model not loaded)
   */
  beam(name, from, to, color, width, life, fadeFraction = WEAPON_FX.beamFadeFraction) {
    const it = this.#item(ITEM.beam, name);
    if (!it) return null;
    it.from.copy(from); it.to.copy(to);
    it.color = color; it.width = width; it.life = life; it.fade = fadeFraction;
    return it;
  }

  /** Bullet (scale_mode size model) flying from `from` to `to` at `speed`; onItemEnd fires at arrival */
  bullet(name, from, to, color, size, speed) {
    const it = this.#item(ITEM.bullet, name);
    if (!it) return null;
    it.from.copy(from); it.to.copy(to);
    it.dir.subVectors(to, from);
    const len = it.dir.length();
    it.length = len;
    if (len > MIN_LENGTH) it.dir.multiplyScalar(1 / len); else it.dir.copy(AXIS_Z);
    it.life = Math.min(WEAPON_FX.bulletMaxSeconds, Math.max(WEAPON_FX.bulletMinSeconds, len / speed));
    it.color = color; it.size = size; it.fade = 0;
    return it;
  }

  /** EMP wave (scale_mode radius) at a ground point growing 0 → radius over the model's expand_seconds, then fading */
  wave(name, center, color, radius) {
    const it = this.#item(ITEM.wave, name);
    if (!it) return null;
    const b = this.batch(name);
    it.from.copy(center);
    it.color = color; it.radius = radius;
    it.expand = b.expandSeconds;
    it.life = b.expandSeconds + WEAPON_FX.waveFadeSeconds;
    it.fade = 0;
    return it;
  }

  /** Flame cone (scale_mode length) from `from` along `dir` (unit), `length` long, half angle `half` (rad) */
  flame(name, from, dir, color, length, half, life = WEAPON_FX.flameSeconds) {
    const it = this.#item(ITEM.flame, name);
    if (!it) return null;
    it.from.copy(from); it.dir.copy(dir);
    it.color = color; it.length = length; it.half = half; it.life = life; it.fade = 1;
    return it;
  }

  /** Advances and draws the visual items (between begin and end); ended items go to onItemEnd and back to the pool */
  updateItems(dt) {
    const items = this.items;
    let n = 0;
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      it.age += dt;
      if (it.age >= it.life) { this.#end(it, false); continue; }
      this.#drawItem(it);
      items[n++] = it;
    }
    items.length = n;
  }

  /** Ends every item without its effect (tier switch, dispose): onItemEnd(item, true) */
  clear() {
    const items = this.items;
    for (let i = 0; i < items.length; i++) this.#end(items[i], true);
    items.length = 0;
    for (const b of this.batches.values()) if (b) { b.n = 0; b.finish(); }
  }

  #end(it, cancelled) {
    try { this.onItemEnd?.(it, cancelled); } catch (e) { console.warn('[ProjectileRenderer] onItemEnd:', e); } finally { it.payload = null; this.free.push(it); }
  }

  #drawItem(it) {
    const b = this.batch(it.name);
    if (!b) return;
    const k = it.age / it.life;
    const strength = (it.fade > 0 && k > 1 - it.fade ? (1 - k) / it.fade : 1) * it.strength;
    const pulse = this.#pulse(b, it.age, it.phase);
    this.#color(b, it.color);
    switch (it.type) {
      case ITEM.beam: {
        _d.subVectors(it.to, it.from);
        const len = _d.length();
        if (len < MIN_LENGTH) return;
        _d.multiplyScalar(1 / len);
        _p.copy(it.from);
        _q.setFromUnitVectors(AXIS_Z, _d);
        const w = it.width * pulse;
        _s.set(w, w, len);
        if (b.flicker) this.#flicker(b, it.age, it.phase);
        break;
      }
      case ITEM.bullet: {
        const t = Math.min(1, it.age / it.life);
        _p.copy(it.from).addScaledVector(it.dir, it.length * t);
        this.#orient(b, it.dir, it.age, it.phase);
        const s = it.size * pulse;
        _s.set(s, s, s);
        if (b.trail && this.trailScale > 0) it.trail = this.#trail(b, _p, it.dir, it.size, it.trail);
        break;
      }
      case ITEM.wave: {
        const r = it.radius * (it.expand > 0 ? Math.min(1, it.age / it.expand) : 1) * pulse;
        const kf = it.age > it.expand ? (it.age - it.expand) / Math.max(MIN_LENGTH, it.life - it.expand) : 0;
        _p.copy(it.from);
        _q.identity();
        _s.set(r, r, r);
        b.write(strength * (1 - kf), this.#limit());
        return;
      }
      case ITEM.flame: {
        const l = it.length;
        const cross = (l * Math.tan(it.half)) / Math.tan((b.coneDeg * DEG) / 2) * pulse;
        _p.copy(it.from);
        _q.setFromUnitVectors(AXIS_Z, it.dir);
        _s.set(cross, cross, l);
        break;
      }
      default: return;
    }
    b.write(strength, this.#limit());
  }

  // ---------------------------------------------------------------- helpers (all write module scratch)

  #limit() {
    return Math.min(WEAPON_FX.maxInstancesPerMesh, this.density.maxPerMesh);
  }

  // _q = flight direction d (unit) + spin about the flight axis (or about local up for spin_axis up)
  #orient(b, d, age, phase) {
    _q.setFromUnitVectors(AXIS_Z, d);
    if (b.spin) {
      _qs.setFromAxisAngle(b.spinUp ? UP : AXIS_Z, TAU * b.spin * age + phase);
      _q.multiply(_qs);
    }
  }

  #pulse(b, age, phase) {
    return b.pulseAmp ? 1 + b.pulseAmp * Math.sin(TAU * b.pulseHz * age + phase) : 1;
  }

  // flicker mirror_xz: every flicker_frames frames mirror x and / or y (Blender x / z) by a hash of the step (no state)
  #flicker(b, age, phase) {
    const step = Math.floor((age * CLIP_FPS) / b.flickerFrames);
    const h = hash2(step, Math.floor(phase * 1000));
    if (h & 1) _s.x = -_s.x;
    if (h & 2) _s.y = -_s.y;
  }

  #color(b, color) {
    if (color >= 0) _c.setHex(color); else _c.copy(b.baseColor);
  }

  /**
   * Trail puffs behind a moving model into the explosion particle field (own visual rng). Returns the new accumulator.
   * pos = real (undrawn) position, d = unit flight direction, size = model scale.
   */
  #trail(b, pos, d, size, acc) {
    const field = this.getField();
    if (!field) return 0;
    const cfg = b.trail;
    const pool = field.pools[cfg.pool];
    if (!pool) return 0;
    acc += cfg.rate * this.dt * this.trailScale;
    let count = 0;
    const back = b.trailOffset * size;
    while (acc >= 1 && count < WEAPON_FX.trailMax) {
      acc -= 1;
      count++;
      const sp = cfg.spread;
      const x = pos.x - d.x * back + (this.rand() - 0.5) * sp;
      const y = pos.y - d.y * back + (this.rand() - 0.5) * sp;
      const z = pos.z - d.z * back + (this.rand() - 0.5) * sp;
      const life = cfg.life[0] + this.rand() * (cfg.life[1] - cfg.life[0]);
      const col = cfg.color;
      const r = col ? col[0] : _c.r;
      const g = col ? col[1] : _c.g;
      const bl = col ? col[2] : _c.b;
      pool.add(x, y, z, 0, cfg.rise, 0, life, cfg.size[0] * size, cfg.size[1] * size, r, g, bl, 0, 0, y);
    }
    return acc >= 1 ? 0 : acc; // a long frame does not store a burst
  }

  dispose() {
    this.clear();
    for (const b of this.batches.values()) if (b) b.dispose();
    this.batches.clear();
    this.free.length = 0;
    this.onItemEnd = null;
  }
}

// small integer hash (flicker): deterministic, stateless
function hash2(a, b) {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 0x632be5ab, 0xc2b2ae35);
  h ^= h >>> 13;
  h = Math.imul(h, 0x27d4eb2f);
  return (h ^ (h >>> 16)) >>> 0;
}
