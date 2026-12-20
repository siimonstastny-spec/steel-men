// Steel Men – [SW1-W2] superweapon effects (bombIon, bombNuclear, bombPlasma, bombFusion).
// Visual only: own seeded generator (never world.rng / Math.random / time), nothing the simulation reads.
// Flow: launch() = the warhead climbs straight up from the building and vanishes; descent() = it appears high above the
// target and falls; impact() = giant explosion of the weapon's kind (no destruction circle, only a short fading shock wave);
// syncResidues() = radiation stains drawn from the simulation state (SuperweaponResidue.js).
// The look follows the weapon id (CFG.colors keys), never the faction. `race` is accepted and ignored;
// `source` finds the building whose own missile the warhead takes over ([MD1] #setHandover).
// Everything is batched: 3 particle InstancedMeshes (glow / smoke / debris) + 4 shape InstancedMeshes
// (cylinder, sphere, dome, ring) shared by all running effects + 1 stain mesh = 8 draw calls, no extra lights; the warhead
// model (SuperweaponWarhead.js) adds 1 per weapon id used so far, only while something is playing.
// Ground height = `at.y` (the caller passes points already on the terrain). Density follows Graphics.effectScale().
import * as THREE from 'three';
import { PROC_SUPERWEAPON_FX as CFG, SIM } from '../../config.js';
import { createFrameGate, effectScale } from '../../core/Graphics.js';
import { SuperweaponResidue } from './SuperweaponResidue.js';
import { SuperweaponWarhead } from './SuperweaponWarhead.js';

const KINDS = ['bombIon', 'bombNuclear', 'bombPlasma', 'bombFusion']; // index = style
const SHAPE_MAX = CFG.shapeMax;
const MODE_ASCENT = 0, MODE_DESCENT = 1, MODE_BLAST = 2;
const TAU = Math.PI * 2;

const _col = new THREE.Color();
const _c3 = new Float32Array(3);    // scratch colour (mix3 result)

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const easeOut = (k) => 1 - (1 - k) * (1 - k) * (1 - k);
const easeIn = (k) => k * k;

/** Pure seeded hash (no state): n -> 0..1. Used for arcs / tongues that are re-rolled a few times per second */
function hash01(n) {
  let t = (n + 0x6d2b79f5) | 0;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

function mix3(out, a, b, k) {
  out[0] = a[0] + (b[0] - a[0]) * k; out[1] = a[1] + (b[1] - a[1]) * k; out[2] = a[2] + (b[2] - a[2]) * k;
}

// ---------- batched particles ----------

class ParticlePool {
  constructor(scene, geo, material, max, mode) {
    this.mode = mode; // 0 glow, 1 smoke, 2 debris
    this.max = max;
    this.n = 0;
    this.scene = scene;
    this.mesh = new THREE.InstancedMesh(geo, material, max);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.setColorAt(0, _col.set(0xffffff));
    this.mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = this.mesh.receiveShadow = false;
    this.mesh.raycast = () => {};
    this.mesh.renderOrder = CFG.renderOrder;
    scene.add(this.mesh);
    for (const k of ['x', 'y', 'z', 'vx', 'vy', 'vz', 'age', 'life', 's0', 's1', 'r', 'g', 'b', 'grav', 'drag', 'gy']) this[k] = new Float32Array(max);
  }

  add(x, y, z, vx, vy, vz, life, s0, s1, r, g, b, grav, drag, gy) {
    if (this.n >= this.max) return;
    const i = this.n++;
    this.x[i] = x; this.y[i] = y; this.z[i] = z; this.vx[i] = vx; this.vy[i] = vy; this.vz[i] = vz;
    this.age[i] = 0; this.life[i] = life; this.s0[i] = s0; this.s1[i] = s1; this.r[i] = r; this.g[i] = g; this.b[i] = b;
    this.grav[i] = grav; this.drag[i] = drag; this.gy[i] = gy;
  }

  #move(d, s) {
    this.x[d] = this.x[s]; this.y[d] = this.y[s]; this.z[d] = this.z[s];
    this.vx[d] = this.vx[s]; this.vy[d] = this.vy[s]; this.vz[d] = this.vz[s];
    this.age[d] = this.age[s]; this.life[d] = this.life[s]; this.s0[d] = this.s0[s]; this.s1[d] = this.s1[s];
    this.r[d] = this.r[s]; this.g[d] = this.g[s]; this.b[d] = this.b[s];
    this.grav[d] = this.grav[s]; this.drag[d] = this.drag[s]; this.gy[d] = this.gy[s];
  }

  clear() { this.n = 0; this.mesh.count = 0; }

  update(dt) {
    for (let i = this.n - 1; i >= 0; i--) {
      this.age[i] += dt;
      if (this.age[i] >= this.life[i]) { this.#move(i, --this.n); continue; }
      const damp = Math.max(0, 1 - this.drag[i] * dt);
      this.vx[i] *= damp; this.vz[i] *= damp; this.vy[i] = this.vy[i] * damp - this.grav[i] * dt;
      this.x[i] += this.vx[i] * dt; this.y[i] += this.vy[i] * dt; this.z[i] += this.vz[i] * dt;
      if (this.mode === 2 && this.y[i] <= this.gy[i]) { this.y[i] = this.gy[i]; this.vy[i] = 0; this.vx[i] *= 0.9; this.vz[i] *= 0.9; }
    }
    const mat = this.mesh.instanceMatrix.array;
    const col = this.mesh.instanceColor.array;
    for (let i = 0; i < this.n; i++) {
      const k = this.age[i] / this.life[i];
      let s = this.s0[i] + (this.s1[i] - this.s0[i]) * k;
      let c = 1;
      if (this.mode === 0) c = (1 - k) ** CFG.glowFadePower;
      else if (k > CFG.smokeFadeStart) s *= 1 - (k - CFG.smokeFadeStart) / (1 - CFG.smokeFadeStart);
      const o = i * 16;
      mat[o] = s; mat[o + 1] = 0; mat[o + 2] = 0; mat[o + 3] = 0;
      mat[o + 4] = 0; mat[o + 5] = s; mat[o + 6] = 0; mat[o + 7] = 0;
      mat[o + 8] = 0; mat[o + 9] = 0; mat[o + 10] = s; mat[o + 11] = 0;
      mat[o + 12] = this.x[i]; mat[o + 13] = this.y[i]; mat[o + 14] = this.z[i]; mat[o + 15] = 1;
      const q = i * 3;
      col[q] = this.r[i] * c; col[q + 1] = this.g[i] * c; col[q + 2] = this.b[i] * c;
    }
    this.mesh.count = this.n;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.mesh.instanceColor.needsUpdate = true;
  }

  dispose() {
    this.scene.remove(this.mesh);
    this.mesh.dispose();
    this.mesh.material.dispose();
  }
}

// ---------- batched shapes (rewritten every frame from the running effects) ----------

class ShapeBatch {
  constructor(scene, geo, material) {
    this.scene = scene;
    this.geo = geo;
    this.n = 0;
    this.mesh = new THREE.InstancedMesh(geo, material, SHAPE_MAX);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.setColorAt(0, _col.set(0xffffff));
    this.mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = this.mesh.receiveShadow = false;
    this.mesh.raycast = () => {};
    this.mesh.renderOrder = CFG.renderOrder + 1;
    scene.add(this.mesh);
  }

  begin() { this.n = 0; }

  /** Axis aligned: scale (sx, sy, sz), colour (r, g, b) already multiplied by brightness */
  add(x, y, z, sx, sy, sz, r, g, b) {
    if (this.n >= SHAPE_MAX || sx <= 0 || sz <= 0) return;
    const o = this.n * 16;
    const m = this.mesh.instanceMatrix.array;
    m[o] = sx; m[o + 1] = 0; m[o + 2] = 0; m[o + 3] = 0;
    m[o + 4] = 0; m[o + 5] = sy; m[o + 6] = 0; m[o + 7] = 0;
    m[o + 8] = 0; m[o + 9] = 0; m[o + 10] = sz; m[o + 11] = 0;
    m[o + 12] = x; m[o + 13] = y; m[o + 14] = z; m[o + 15] = 1;
    const c = this.mesh.instanceColor.array;
    c[this.n * 3] = r; c[this.n * 3 + 1] = g; c[this.n * 3 + 2] = b;
    this.n++;
  }

  /** Y axis along the unit direction (dx, dy, dz): radius rad, length len */
  addDir(x, y, z, dx, dy, dz, rad, len, r, g, b) {
    if (this.n >= SHAPE_MAX || rad <= 0) return;
    // x = normalize(helper x d), z = d x x
    let hx = 0, hy = 1, hz = 0;
    if (Math.abs(dy) > 0.99) { hx = 1; hy = 0; }
    let ax = hy * dz - hz * dy, ay = hz * dx - hx * dz, az = hx * dy - hy * dx;
    const al = Math.hypot(ax, ay, az) || 1;
    ax /= al; ay /= al; az /= al;
    const bx = dy * az - dz * ay, by = dz * ax - dx * az, bz = dx * ay - dy * ax;
    const o = this.n * 16;
    const m = this.mesh.instanceMatrix.array;
    m[o] = ax * rad; m[o + 1] = ay * rad; m[o + 2] = az * rad; m[o + 3] = 0;
    m[o + 4] = dx * len; m[o + 5] = dy * len; m[o + 6] = dz * len; m[o + 7] = 0;
    m[o + 8] = bx * rad; m[o + 9] = by * rad; m[o + 10] = bz * rad; m[o + 11] = 0;
    m[o + 12] = x; m[o + 13] = y; m[o + 14] = z; m[o + 15] = 1;
    const c = this.mesh.instanceColor.array;
    c[this.n * 3] = r; c[this.n * 3 + 1] = g; c[this.n * 3 + 2] = b;
    this.n++;
  }

  end() {
    this.mesh.count = this.n;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.mesh.instanceColor.needsUpdate = true;
  }

  dispose() {
    this.scene.remove(this.mesh);
    this.mesh.dispose();
    this.mesh.material.dispose();
    this.geo.dispose();
  }
}

// Additive shell with a fresnel rim: bright edge, faded centre (gives domes volume). Per-instance colour = brightness.
function rimMaterial() {
  const m = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, fog: false,
    uniforms: { uCenter: { value: CFG.rim.centerLevel }, uPower: { value: CFG.rim.power } },
    vertexShader: `
      varying vec3 vN; varying vec3 vV; varying vec3 vC;
      void main() {
        mat4 m = modelViewMatrix * instanceMatrix;
        vec4 mv = m * vec4(position, 1.0);
        vN = normalize(transpose(inverse(mat3(m))) * normal);
        vV = mv.xyz;
        #ifdef USE_INSTANCING_COLOR
          vC = instanceColor;
        #else
          vC = vec3(1.0);
        #endif
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: `
      uniform float uCenter; uniform float uPower;
      varying vec3 vN; varying vec3 vV; varying vec3 vC;
      void main() {
        float f = pow(1.0 - abs(dot(normalize(vN), normalize(-vV))), uPower);
        gl_FragColor = vec4(vC * mix(uCenter, 1.0, f), 1.0);
        #include <colorspace_fragment>
      }`,
  });
  m.forceSinglePass = true;
  return m;
}

// Soft-edged shell (inverse of the rim material): brightest where the surface faces the camera, fading to nothing at the
// silhouette, with a little animated noise so spheres read as fire / smoke and tubes as beams, never as a flat polygon disc.
// additive = glow (per-instance colour = brightness); otherwise normal blending with alpha = opacity x softness.
function softMaterial(time, o) {
  const m = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: o.additive ? THREE.AdditiveBlending : THREE.NormalBlending, side: o.side, fog: false,
    uniforms: { uTime: time, uPower: { value: o.power }, uNoise: { value: o.noise }, uOpacity: { value: o.opacity ?? 1 }, uAdd: { value: o.additive ? 1 : 0 } },
    vertexShader: `
      varying vec3 vN; varying vec3 vV; varying vec3 vC; varying vec3 vO;
      void main() {
        mat4 m = modelViewMatrix * instanceMatrix;
        vec4 mv = m * vec4(position, 1.0);
        vN = normalize(transpose(inverse(mat3(m))) * normal);
        vV = mv.xyz;
        vO = instanceMatrix[3].xyz;
        #ifdef USE_INSTANCING_COLOR
          vC = instanceColor;
        #else
          vC = vec3(1.0);
        #endif
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: `
      uniform float uTime; uniform float uPower; uniform float uNoise; uniform float uOpacity; uniform float uAdd;
      varying vec3 vN; varying vec3 vV; varying vec3 vC; varying vec3 vO;
      float h31(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
      float vn(vec3 x) {
        vec3 i = floor(x); vec3 f = fract(x); f = f * f * (3.0 - 2.0 * f);
        return mix(mix(mix(h31(i), h31(i + vec3(1.0, 0.0, 0.0)), f.x), mix(h31(i + vec3(0.0, 1.0, 0.0)), h31(i + vec3(1.0, 1.0, 0.0)), f.x), f.y),
                   mix(mix(h31(i + vec3(0.0, 0.0, 1.0)), h31(i + vec3(1.0, 0.0, 1.0)), f.x), mix(h31(i + vec3(0.0, 1.0, 1.0)), h31(i + vec3(1.0, 1.0, 1.0)), f.x), f.y), f.z);
      }
      void main() {
        vec3 n = normalize(vN);
        float soft = pow(abs(dot(n, normalize(-vV))), uPower);
        if (uNoise > 0.0) {
          float nz = vn(n * 2.5 + vO * 0.05 + vec3(0.0, uTime * 0.5, 0.0)) * 0.65 + vn(n * 6.0 - vec3(uTime * 0.8, 0.0, vO.y * 0.1)) * 0.35;
          soft *= mix(1.0, 0.35 + 1.1 * nz, uNoise);
        }
        gl_FragColor = uAdd > 0.5 ? vec4(vC * soft, 1.0) : vec4(vC, clamp(uOpacity * soft, 0.0, 1.0));
        #include <colorspace_fragment>
      }`,
  });
  m.forceSinglePass = true;
  return m;
}

// ---------- palettes (data from config, converted once per race) ----------

function rgb(hex) { _col.set(hex); return new Float32Array([_col.r, _col.g, _col.b]); }

function makePalette(src) {
  const p = {};
  for (const k of Object.keys(src)) p[k] = rgb(src[k]);
  return p;
}

// ---------- effect slots ----------

function makeSlot() {
  return {
    active: false, mode: 0, kind: 0, t: 0, dur: 0, time: 1, stage: 0, acc: 0, acc2: 0, acc3: 0,
    fx: 0, fy: 0, fz: 0, tx: 0, ty: 0, tz: 0, radius: 30, s: 1, sb: 1, pal: null,
    // [MD1] take-over from the building's clip: time (0 = none), height above `fy` and speed there, end of the blend
    hand: 0, handY: 0, handV: 0, join: 0,
  };
}

export class SuperweaponFx {
  constructor(scene) {
    this.scene = scene;
    this.headless = false;
    this.slots = [];
    for (let i = 0; i < CFG.maxEffects; i++) this.slots.push(makeSlot());
    this.pals = KINDS.map((k) => makePalette(CFG.colors[k]));   // palette per weapon id
    this.vs = { s: CFG.residue.vapor.seed };                                  // seeded state of the stain vapour
    this.res = new SuperweaponResidue(scene);

    const seg = CFG.segments;
    // forceSinglePass: a transparent DoubleSide material would otherwise cost two draw calls (back + front)
    const glowMat = (side) => {
      const m = new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false, side });
      m.forceSinglePass = true;
      return m;
    };
    this.partGeos = CFG.sphereDetail.map((d) => new THREE.IcosahedronGeometry(1, d));
    this.timeU = { value: 0 };   // shared shader time of the soft materials
    const S = CFG.soft;
    const smokeMat = softMaterial(this.timeU, { additive: false, power: S.smokePower, noise: S.smokeNoise, opacity: CFG.smokeOpacity, side: THREE.FrontSide });
    this.pools = [
      new ParticlePool(scene, this.partGeos[0], softMaterial(this.timeU, { additive: true, power: S.glowPower, noise: 0, side: THREE.FrontSide }), CFG.pools.glow, 0),
      new ParticlePool(scene, this.partGeos[1], smokeMat, CFG.pools.smoke, 1),
      new ParticlePool(scene, this.partGeos[2], new THREE.MeshBasicMaterial({ transparent: CFG.debrisOpacity < 1, opacity: CFG.debrisOpacity, fog: false }), CFG.pools.debris, 2),
    ];
    const cylGeo = new THREE.CylinderGeometry(1, 1, 1, seg, 1, true);
    cylGeo.translate(0, 0.5, 0);
    const ringGeo = new THREE.RingGeometry(0.86, 1, seg * 2);
    ringGeo.rotateX(-Math.PI / 2);
    this.cyl = new ShapeBatch(scene, cylGeo, softMaterial(this.timeU, { additive: true, power: S.beamPower, noise: S.beamNoise, side: THREE.DoubleSide }));
    this.sph = new ShapeBatch(scene, new THREE.SphereGeometry(1, seg, CFG.sphereRows), softMaterial(this.timeU, { additive: true, power: S.ballPower, noise: S.ballNoise, side: THREE.FrontSide }));
    this.dome = new ShapeBatch(scene, new THREE.SphereGeometry(1, seg, CFG.sphereRows, 0, TAU, 0, Math.PI / 2), rimMaterial());
    this.ring = new ShapeBatch(scene, ringGeo, glowMat(THREE.DoubleSide));
    this.batches = [this.cyl, this.sph, this.dome, this.ring];
    this.warhead = new SuperweaponWarhead(scene, KINDS);   // [MD1] the model; loads nothing before the first launch / descent
  }

  /** Number of draw calls this module adds when something is playing (for the budget note) */
  get drawCalls() { return this.pools.length + this.batches.length + this.res.drawCalls + this.warhead.drawCalls; }

  /** Something is still playing (a warhead or an explosion; smoke already released does not count) */
  get busy() { return this.slots.some((s) => s.active); }

  setHeadless(on) {
    this.headless = !!on;
    this.res.setVisible(!on);
    if (on) this.#clearAll();
  }

  /** The warhead climbs straight up from the building and vanishes. { kind, race, source, from: {x,y,z}, ascentTime, seed } */
  launch(o) {
    if (this.headless) return null;
    const e = this.#slot(o.kind, o.seed, 0);
    if (!e) return null;
    e.mode = MODE_ASCENT;
    e.fx = e.tx = o.from.x; e.fy = e.ty = o.from.y; e.fz = e.tz = o.from.z;
    e.time = Math.max(0.1, o.ascentTime ?? CFG.demo.ascentTime);
    e.dur = e.time;
    this.warhead.prepare(e.kind);
    this.#setHandover(e, o.kind, o.source);
    this.#spawnLaunch(e);
    return e;
  }

  /** [MD1] Starts loading the warhead model of a weapon (optional: launch / descent do it too, but later) */
  prepare(kind) {
    const ki = KINDS.indexOf(kind);
    if (ki >= 0 && !this.headless) this.warhead.prepare(ki);
  }

  /**
   * [MD1] The GLB building throws its own missile in the `fire` clip: the effect's warhead appears where and when the clip
   * hides it (CFG.warhead.handover), with the building's rotation and model scale. `source` = eid of the building. Other buildings (procedural fallback, demo) start at once (hand 0).
   */
  #setHandover(e, kind, source) {
    const w = CFG.warhead, h = w.handover[kind];
    if (!h || source == null || h.time >= e.time) return;
    let building = null;   // read only: buildings are direct children of the scene (World.addStructure)
    for (const o of this.scene.children) if (o.eid === source && o.unitId === kind) { building = o; break; }
    const model = building?.procModel;   // the model really shown: GLB or procedural fallback
    if (!model?.isGlbModel || !model.hasClip('fire')) return;
    const scale = model.scale.x, yaw = building.rotation.y;
    const right = (h.x ?? 0) * scale, front = (h.z ?? 0) * scale;
    e.fx += right * Math.cos(yaw) + front * Math.sin(yaw);   // the whole launch (smoke too) stands over the silo
    e.fz += front * Math.cos(yaw) - right * Math.sin(yaw);
    e.hand = h.time;
    e.handY = building.position.y + h.height * scale - e.fy;
    e.handV = h.speed * scale;
    e.join = Math.min(e.time, h.time + w.handoverBlend);
  }

  /** The warhead appears high above the target and falls; `at.y` = terrain. { kind, race, at, fallTime, radius, seed } */
  descent(o) {
    if (this.headless) return null;
    const e = this.#slot(o.kind, o.seed, o.radius);
    if (!e) return null;
    e.mode = MODE_DESCENT;
    e.tx = o.at.x; e.ty = o.at.y; e.tz = o.at.z;
    e.time = Math.max(0.1, o.fallTime ?? CFG.demo.fallTime);
    e.dur = e.time;
    this.warhead.prepare(e.kind);
    return e;
  }

  /** Giant explosion of the weapon's kind at a point. { kind, race, at, radius, seed } */
  impact(o) {
    if (this.headless) return null;
    const e = this.#slot(o.kind, o.seed, o.radius);
    if (!e) return null;
    e.mode = MODE_BLAST;
    e.tx = o.at.x; e.ty = o.at.y; e.tz = o.at.z;
    this.#spawnImpact(e);
    return e;
  }

  /** Radiation stains from the simulation state (every rendered frame): list = world.superweapons.activeResidues() */
  syncResidues(list, tick, heightAt) {
    if (this.headless) return;
    this.res.sync(list, tick, heightAt);
  }

  #slot(kind, seed, radius) {
    const ki = KINDS.indexOf(kind);
    if (ki < 0) return null;
    let e = null;
    for (const s of this.slots) if (!s.active) { e = s; break; }
    if (!e) return null;
    e.active = true; e.kind = ki; e.t = 0; e.stage = 0; e.acc = 0; e.acc2 = 0; e.acc3 = 0;
    e.radius = radius > 0 ? radius : CFG.demo.radius;
    e.hand = 0;
    e.sb = ((seed ?? 1) * 2654435761 + 0x9e3779b9) >>> 0;
    e.s = e.sb;
    e.pal = this.pals[ki];
    return e;
  }

  #rnd(e) {
    let t = (e.s = (e.s + 0x6d2b79f5) >>> 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  #range(e, r) { return r[0] + this.#rnd(e) * (r[1] - r[0]); }

  /** Burst into a pool. speed/up/life/size are [min,max]; a, b = colours mixed per particle */
  #burst(e, pool, n, x, y, z, speed, up, life, s0, s1, a, b, grav, drag, gy, spread) {
    const p = this.pools[pool];
    const sc = effectScale();
    n = Math.max(1, Math.round(n * sc));   // [GFX1] burst density follows the setting (visual only, own seeded rng)
    if (pool === 1) { const boost = 1 + CFG.lowDensityPuffBoost * (1 - sc); s0 *= boost; s1 *= boost; }  // fewer puffs stay readable
    for (let i = 0; i < n; i++) {
      const ang = this.#rnd(e) * TAU;
      const sp = this.#range(e, speed);
      const m = this.#rnd(e);
      const ox = spread > 0 ? Math.cos(ang + 1.7) * spread * this.#rnd(e) : 0;
      const oz = spread > 0 ? Math.sin(ang + 1.7) * spread * this.#rnd(e) : 0;
      p.add(x + ox, y, z + oz, Math.cos(ang) * sp, this.#range(e, up), Math.sin(ang) * sp, this.#range(e, life),
        s0 * (0.6 + this.#rnd(e) * 0.8), s1 * (0.6 + this.#rnd(e) * 0.8),
        a[0] + (b[0] - a[0]) * m, a[1] + (b[1] - a[1]) * m, a[2] + (b[2] - a[2]) * m, grav, drag, gy);
    }
  }

  // Scratch ranges (module-level, rewritten before use: no allocation in update/impact)
  #r1 = [0, 0]; #r2 = [0, 0]; #r3 = [0, 0];
  #rg(r, a, b) { r[0] = a; r[1] = b; return r; }

  /** Burst described by a config object { n, speed, up, life, size, sizeEnd, spread, grav, drag } (speed / up / size / spread are xR) */
  #puff(e, pool, o, x, y, z, a, b, gy) {
    const R = e.radius;
    this.#burst(e, pool, o.n, x, y, z, this.#rg(this.#r1, o.speed[0] * R, o.speed[1] * R), this.#rg(this.#r2, o.up[0] * R, o.up[1] * R),
      o.life, R * o.size, R * o.sizeEnd, a, b, CFG.gravity * (o.grav ?? 0), o.drag ?? CFG.drag, gy, R * (o.spread ?? 0));
  }

  /** One smoke puff with a colour mixed between a and b; size gets the low density boost */
  #smokePuff(e, x, y, z, vx, vy, vz, life, s0, s1, a, b, drag) {
    const boost = 1 + CFG.lowDensityPuffBoost * (1 - effectScale());
    const m = this.#rnd(e);
    this.pools[1].add(x, y, z, vx, vy, vz, life, s0 * boost, s1 * boost,
      a[0] + (b[0] - a[0]) * m, a[1] + (b[1] - a[1]) * m, a[2] + (b[2] - a[2]) * m, 0, drag, 0);
  }

  /** Launch puff on the ground at the building */
  #spawnLaunch(e) {
    const c = CFG.launch, pal = e.pal;
    const x = e.fx, y = e.fy, z = e.fz;
    this.#burst(e, 1, c.smoke, x, y + 1, z, c.smokeSpeed, c.smokeUp, c.smokeLife, (c.smokeSize[0] + c.smokeSize[1]) * 0.5, c.smokeSizeEnd,
      pal.smoke, pal.dust, 0, c.drag, y, c.spread);
    this.#burst(e, 0, c.sparks, x, y + 2, z, c.sparkSpeed, c.sparkUp, c.sparkLife, c.sparkSize, c.sparkSize * 0.1,
      pal.core, pal.glow, CFG.gravity * 0.5, CFG.drag, y, c.spread);
  }

  #spawnImpact(e) {
    const R = e.radius;
    const pal = e.pal;
    const x = e.tx, y = e.ty, z = e.tz;
    if (e.kind === 0) {
      const c = CFG.ion;
      e.dur = c.dur;
      this.#puff(e, 0, c.sparks, x, y + 2, z, pal.core, pal.glow, y);
      this.#puff(e, 1, c.mist, x, y + 1, z, pal.smoke, pal.dust, y);
      this.#puff(e, 2, c.debris, x, y + 1, z, pal.smoke, pal.dust, y);
    } else if (e.kind === 1) {
      const c = CFG.nuclear;
      e.dur = c.dur;
      this.#puff(e, 1, c.skirt, x, y + 2, z, pal.dust, pal.smoke, y);
      this.#puff(e, 2, c.debris, x, y + 1, z, pal.smoke, pal.dust, y);
      this.#puff(e, 0, c.embers, x, y + 3, z, pal.glow, pal.accent, y);
    } else if (e.kind === 2) {
      const c = CFG.plasma;
      e.dur = Math.max(c.implodeLife + Math.max(c.tongues.life, c.hotRing.life, c.wave.life, c.flash.life), c.linger.until) + 0.2;
      this.#inward(e, c, x, y + R * c.lift, z);
    } else {
      const c = CFG.fusion;
      e.dur = c.swellTime + Math.max(c.mush.emitTime, c.mush.hotLife, c.remnant.life, c.waveGap + c.wave2.life, c.flash.life) + 0.2;
    }
  }

  /** Plasma: sparks fall into the centre of the violet sphere while it collapses */
  #inward(e, c, cx, cy, cz) {
    const R = e.radius, pal = e.pal, o = c.inward;
    const n = Math.max(1, Math.round(o.n * effectScale()));
    const ring = R * c.sphereSize * 1.15;
    for (let i = 0; i < n; i++) {
      const u = this.#rnd(e) * 2 - 1, a = this.#rnd(e) * TAU, rr = Math.sqrt(1 - u * u);
      const dx = Math.cos(a) * rr, dy = u, dz = Math.sin(a) * rr;
      const life = this.#range(e, o.life);
      const dist = ring * (0.85 + 0.3 * this.#rnd(e));
      this.pools[0].add(cx + dx * dist, Math.max(e.ty + 0.5, cy + dy * dist), cz + dz * dist, -dx * dist / life, -dy * dist / life, -dz * dist / life,
        life, R * o.size, R * o.sizeEnd, pal.glow[0], pal.glow[1], pal.glow[2], 0, 0, e.ty);
    }
  }

  update(dt) {
    if (this.headless) return;
    this.res.advance(dt);
    this.timeU.value += dt;
    let running = this.res.n > 0;                         // stains blow vapour
    for (const s of this.slots) if (s.active) { running = true; break; }
    for (const p of this.pools) { if (p.n > 0) running = true; }
    if (!running) {
      this.warhead.hide();
      if (this.cyl.mesh.count > 0 || this.sph.mesh.count > 0 || this.dome.mesh.count > 0 || this.ring.mesh.count > 0 || this.pools[0].mesh.count > 0) this.#clearAll();
      return;
    }
    for (const b of this.batches) b.begin();
    this.warhead.begin();
    for (const e of this.slots) {
      if (!e.active) continue;
      e.t += dt;
      if (e.mode === MODE_ASCENT) this.#ascent(e, dt);
      else if (e.mode === MODE_DESCENT) this.#descent(e, dt);
      else this.#blast(e, dt);
      if (e.t >= e.dur) e.active = false;
    }
    for (const b of this.batches) b.end();
    this.warhead.end();
    this.#vapor(dt);
    for (const p of this.pools) p.update(dt);
  }

  // ---------- warhead ----------

  /** Middle of the climbing warhead above `fy`. After a take-over a cubic curve joins the clip's height and speed to the path */
  #ascentHeight(e) {
    const w = CFG.warhead, p = w.ascentPower;
    const t = e.hand > 0 && e.t < e.join ? e.join : e.t;
    const u = clamp01(t / e.time);
    const y = w.ascentHeight * (u ** p) + w.length * 0.5;
    if (t === e.t) return y;
    const d = e.join - e.hand, k = clamp01((e.t - e.hand) / d), k2 = k * k, k3 = k2 * k;
    const v = (w.ascentHeight * p * (u ** (p - 1))) / e.time;   // speed of the path at `join`
    return (2 * k3 - 3 * k2 + 1) * e.handY + (k3 - 2 * k2 + k) * d * e.handV + (3 * k2 - 2 * k3) * y + (k3 - k2) * d * v;
  }

  #ascent(e, dt) {
    const w = CFG.warhead, c = CFG.launch;
    if (e.t >= e.hand) {   // before that the building's clip shows its own missile
      const y = e.fy + this.#ascentHeight(e);
      this.#drawWarhead(e, e.fx, y, e.fz, 1);
      this.#trail(e, e.fx, y - w.length * 0.5, e.fz, 1, dt);
    }
    if (e.t < c.smokeTime) {   // the engine keeps blowing smoke along the ground at the start
      const pal = e.pal;
      e.acc2 += dt * c.smokeRate * effectScale();
      while (e.acc2 >= 1) {
        e.acc2 -= 1;
        const a = this.#rnd(e) * TAU, sp = this.#range(e, c.smokeSpeed);
        this.#smokePuff(e, e.fx + Math.cos(a) * c.spread * this.#rnd(e), e.fy + 1, e.fz + Math.sin(a) * c.spread * this.#rnd(e),
          Math.cos(a) * sp, this.#range(e, c.smokeUp), Math.sin(a) * sp, this.#range(e, c.smokeLife), c.smokeSize[0], c.smokeSizeEnd, pal.smoke, pal.dust, c.drag);
      }
    }
  }

  #descent(e, dt) {
    const w = CFG.warhead;
    const u = clamp01(e.t / e.time);
    const y = e.ty + w.descentHeight * (1 - u ** w.descentPower) + w.length * 0.5;
    this.#drawWarhead(e, e.tx, y, e.tz, -1);
    this.#trail(e, e.tx, y + w.length * 0.5, e.tz, -1, dt);
  }

  /** Model (simple body + nose + collar until it is loaded) + halo + three stacked flame cylinders + streak; dirY +1 = nose up (climbing), -1 = nose down (falling) */
  #drawWarhead(e, x, y, z, dirY) {
    const w = CFG.warhead, pal = e.pal;
    const half = w.length * 0.5;
    const tailY = y - dirY * half, noseY = y + dirY * half;
    const solid = this.warhead.add(e.kind, x, y, z, dirY);
    if (!solid) {
      const bb = w.bodyBrightness;
      this.cyl.addDir(x, tailY, z, 0, dirY, 0, w.radius, w.length, pal.core[0] * bb, pal.core[1] * bb, pal.core[2] * bb);
      this.cyl.addDir(x, tailY, z, 0, dirY, 0, w.collarRadius, w.length * w.collarShare, pal.accent[0], pal.accent[1], pal.accent[2]);
      this.sph.add(x, noseY, z, w.radius, w.noseLength, w.radius, pal.glow[0], pal.glow[1], pal.glow[2]);
    }
    const hs = w.haloSize, hb = solid ? w.model.haloShare : w.haloShare;
    this.sph.add(x, y, z, hs, hs, hs, pal.glow[0] * hb, pal.glow[1] * hb, pal.glow[2] * hb);
    const flick = 1 + w.flameFlicker * (Math.sin(e.t * w.flameHz) * 0.6 + Math.sin(e.t * w.flameHz * 1.7 + 1.3) * 0.4);
    const fl = w.flameLength * flick, os = w.flameOuterShare;
    this.cyl.addDir(x, tailY, z, 0, -dirY, 0, w.flameRadius, fl, pal.glow[0] * os, pal.glow[1] * os, pal.glow[2] * os);
    this.cyl.addDir(x, tailY, z, 0, -dirY, 0, w.flameRadius * w.flameMidRadius, fl * w.flameMidLength, pal.glow[0], pal.glow[1], pal.glow[2]);
    this.cyl.addDir(x, tailY, z, 0, -dirY, 0, w.flameRadius * w.flameCoreRadius, fl * w.flameCoreLength, pal.core[0], pal.core[1], pal.core[2]);
    const sl = w.streakLength * clamp01((e.t - e.hand) / (e.time * w.streakRamp)), ss = w.streakShare;
    if (sl > w.streakMin) this.cyl.addDir(x, tailY - dirY * fl * w.streakGap, z, 0, -dirY, 0, w.streakRadius, sl, pal.glow[0] * ss, pal.glow[1] * ss, pal.glow[2] * ss);
  }

  /** Smoke and sparks left behind the tail (tail point x, y, z; dirY = flight direction) */
  #trail(e, x, y, z, dirY, dt) {
    const w = CFG.warhead, ts = w.trailSmoke, sp = w.trailSpark, pal = e.pal;
    e.acc += dt * w.trailRate * effectScale();
    while (e.acc >= 1) {
      e.acc -= 1;
      const a = this.#rnd(e) * TAU, v = ts.speed * this.#rnd(e);
      this.#smokePuff(e, x + (this.#rnd(e) - 0.5) * ts.spread, y - dirY * this.#rnd(e) * ts.back, z + (this.#rnd(e) - 0.5) * ts.spread,
        Math.cos(a) * v, 0, Math.sin(a) * v, this.#range(e, ts.life), ts.size, ts.sizeEnd, pal.smoke, pal.dust, ts.drag);
      if (this.#rnd(e) < sp.chance) {
        const b = this.#rnd(e) * TAU, sv = sp.speed * this.#rnd(e);
        this.pools[0].add(x, y, z, Math.cos(b) * sv, -dirY * sv, Math.sin(b) * sv, this.#range(e, sp.life), sp.size, sp.sizeEnd,
          pal.glow[0], pal.glow[1], pal.glow[2], 0, 1, 0);
      }
    }
  }

  // ---------- explosions ----------

  #blast(e, dt) {
    if (e.kind === 0) this.#blastIon(e, dt);
    else if (e.kind === 1) this.#blastNuclear(e, dt);
    else if (e.kind === 2) this.#blastPlasma(e, dt);
    else this.#blastFusion(e, dt);
  }

  /** White-hot flash sphere + halo starting at time t0, centred `base + size * lift` above the ground point */
  #flash(e, f, t0, base) {
    const fk = clamp01((e.t - t0) / f.life);
    if (e.t < t0 || fk >= 1) return;
    const pal = e.pal, k = 1 - fk;
    const s = e.radius * f.size * (f.min + (1 - f.min) * easeOut(fk));
    const hs = s * f.haloSize, hb = k * f.haloShare;
    const ly = base + s * f.lift;
    this.sph.add(e.tx, ly, e.tz, s, s, s, pal.core[0] * k, pal.core[1] * k, pal.core[2] * k);
    this.sph.add(e.tx, ly, e.tz, hs, hs, hs, pal.glow[0] * hb, pal.glow[1] * hb, pal.glow[2] * hb);
  }

  /** Short pressure wave starting at t0: a ground ring + a low dome that expand and fade out fast (never a standing outline) */
  #wave(e, w, t0) {
    const k = clamp01((e.t - t0) / w.life);
    if (e.t < t0 || k >= 1) return;
    const pal = e.pal, f = (1 - k) * (1 - k);
    const rr = e.radius * w.size * easeOut(k);
    const rc = pal[w.ring], rs = f * w.ringShare;
    this.ring.add(e.tx, e.ty + w.lift, e.tz, rr, 1, rr, rc[0] * rs, rc[1] * rs, rc[2] * rs);
    const ds = f * w.domeShare;
    if (ds > 0.002) {
      const dc = pal[w.dome];
      this.dome.add(e.tx, e.ty, e.tz, rr * w.domeWidth, rr * w.domeHeight, rr * w.domeWidth, dc[0] * ds, dc[1] * ds, dc[2] * ds);
    }
  }

  /** Jagged electric arcs from (cx, cy, cz): chains of thin cylinders, re-rolled `hz` times per second from a pure hash */
  #arcs(e, a, cx, cy, cz, fade) {
    const R = e.radius, pal = e.pal;
    const step = Math.floor(e.t * a.hz);
    const n = Math.max(2, Math.round(a.count * effectScale()));
    const segLen = (R * a.reach) / a.segments;
    const b = a.brightness * fade;
    for (let i = 0; i < n; i++) {
      const h0 = e.sb * 7 + step * 131 + i * 17;
      let ang = hash01(h0) * TAU;
      let px = cx, py = cy, pz = cz;
      for (let s = 0; s < a.segments; s++) {
        ang += (hash01(h0 + s * 3 + 1) - 0.5) * a.jitter * Math.PI;
        const ux = Math.cos(ang) * segLen, uz = Math.sin(ang) * segLen;
        const uy = a.rise * (0.3 + hash01(h0 + s * 3 + 2) * 1.4) * segLen;
        const len = Math.hypot(ux, uy, uz);
        this.cyl.addDir(px, py, pz, ux / len, uy / len, uz / len, a.radius, len, pal.core[0] * b, pal.core[1] * b, pal.core[2] * b);
        px += ux; py += uy; pz += uz;
      }
    }
  }

  /** Plasma tongues: straight spikes from the centre into the upper hemisphere, re-rolled `hz` times per second */
  #tongues(e, o, cx, cy, cz, len, fade, col) {
    const R = e.radius, pal = e.pal;
    const step = Math.floor(e.t * o.hz);
    const n = Math.max(3, Math.round(o.count * effectScale()));
    const b = o.brightness * fade;
    for (let i = 0; i < n; i++) {
      const h0 = e.sb * 5 + step * 97 + i * 13;
      const a = hash01(h0) * TAU, u = 0.05 + hash01(h0 + 1) * 0.9, rr = Math.sqrt(1 - u * u);
      const L = len * (0.55 + 0.45 * hash01(h0 + 2)), rad = R * o.radius * (0.6 + 0.8 * hash01(h0 + 3));
      const dx = Math.cos(a) * rr, dz = Math.sin(a) * rr;
      this.cyl.addDir(cx, cy, cz, dx, u, dz, rad, L, col[0] * b * o.outerShare, col[1] * b * o.outerShare, col[2] * b * o.outerShare);
      this.cyl.addDir(cx, cy, cz, dx, u, dz, rad * o.coreRadius, L * o.coreLength, pal.core[0] * b, pal.core[1] * b, pal.core[2] * b);
    }
  }

  /** Aftermath over the whole radius: low drifting smoke and flickering sparks that die down until o.until */
  #linger(e, o, dt) {
    const t = e.t;
    if (t >= o.until) return;
    const R = e.radius, pal = e.pal, sc = effectScale();
    const x = e.tx, y = e.ty, z = e.tz;
    e.acc += dt * o.sparkRate * sc * (1 - t / o.until);
    while (e.acc >= 1) {
      e.acc -= 1;
      const a = this.#rnd(e) * TAU, rr = R * o.spread * Math.sqrt(this.#rnd(e)), m = this.#rnd(e);
      this.pools[0].add(x + Math.cos(a) * rr, y + 0.4 + this.#rnd(e) * 2, z + Math.sin(a) * rr, (this.#rnd(e) - 0.5) * 4, this.#range(e, o.up), (this.#rnd(e) - 0.5) * 4,
        this.#range(e, o.life), o.size, o.sizeEnd,
        pal.core[0] + (pal.glow[0] - pal.core[0]) * m, pal.core[1] + (pal.glow[1] - pal.core[1]) * m, pal.core[2] + (pal.glow[2] - pal.core[2]) * m, 0, 1, y);
    }
    e.acc2 += dt * o.smokeRate * sc;
    while (e.acc2 >= 1) {
      e.acc2 -= 1;
      const a = this.#rnd(e) * TAU, rr = R * o.spread * Math.sqrt(this.#rnd(e)), sp = this.#rnd(e) * 2;
      this.#smokePuff(e, x + Math.cos(a) * rr, y + 1 + this.#rnd(e) * 2, z + Math.sin(a) * rr, Math.cos(a) * sp, this.#rnd(e) * 1.5, Math.sin(a) * sp,
        this.#range(e, o.smokeLife), R * o.smokeSize, R * o.smokeSizeEnd, pal.smoke, pal.dust, 1);
    }
  }

  #blastIon(e, dt) {
    const c = CFG.ion, R = e.radius, t = e.t, pal = e.pal;
    const x = e.tx, y = e.ty, z = e.tz;
    this.#flash(e, c.flash, 0, y);
    const col = c.column, ck = clamp01(t / col.life);
    if (ck < 1) {
      const f = (1 - ck) ** col.fadePower * col.brightness;
      const w = R * col.radius * (1 + col.grow * ck), gw = w * col.glowWidth, gs = f * col.glowShare, h = R * col.height;
      this.cyl.add(x, y, z, w, h, w, pal.core[0] * f, pal.core[1] * f, pal.core[2] * f);
      this.cyl.add(x, y, z, gw, h, gw, pal.glow[0] * gs, pal.glow[1] * gs, pal.glow[2] * gs);
    }
    this.#wave(e, c.wave, 0);
    this.#wave(e, c.wave2, c.waveGap);
    const ak = t / c.arcs.life;
    if (ak < 1) this.#arcs(e, c.arcs, x, y + c.arcs.lift, z, 1 - ak);
    this.#linger(e, c.linger, dt);
  }

  #blastNuclear(e, dt) {
    const c = CFG.nuclear, R = e.radius, t = e.t, pal = e.pal;
    const x = e.tx, y = e.ty, z = e.tz;
    this.#flash(e, c.flash, 0, y);
    const fb = c.fireball, fk = clamp01(t / fb.life);
    if (fk < 1) {
      const s = R * fb.size * (fb.min + (1 - fb.min) * easeOut(clamp01(t / fb.grow)));
      const cy = y + R * fb.lift * easeOut(fk) + s * fb.baseLift;
      const b = (1 - fk) ** fb.fadePower;
      if (fk < fb.split) mix3(_c3, pal.core, pal.glow, fk / fb.split);
      else mix3(_c3, pal.glow, pal.accent, (fk - fb.split) / (1 - fb.split));   // white-hot -> orange -> deep red
      this.sph.add(x, cy, z, s, s * fb.squash, s, _c3[0] * b, _c3[1] * b, _c3[2] * b);
      const hs = s * fb.haloSize, hb = b * fb.haloShare;
      this.sph.add(x, cy, z, hs, hs * fb.squash, hs, pal.glow[0] * hb, pal.glow[1] * hb, pal.glow[2] * hb);
    }
    this.#mushroom(e, c.mush, 0, dt);
    this.#wave(e, c.wave, 0);
    const vp = c.vapor, vk = clamp01(t / vp.life);
    if (vk < 1) {   // condensation ring high in the air
      const f = (1 - vk) * vp.share, rr = R * vp.size * easeOut(vk);
      this.ring.add(x, y + R * vp.height, z, rr, 1, rr, pal.core[0] * f, pal.core[1] * f, pal.core[2] * f);
    }
  }

  /**
   * Rising mushroom from time t0: a glowing stem + cap (shapes, fade as they cool) and dark smoke puffs that stay
   * (stem puffs along the column, cap puffs thrown outwards at the head, embers).
   */
  #mushroom(e, m, t0, dt) {
    const t = e.t - t0;
    if (t < 0) return;
    const R = e.radius, pal = e.pal;
    const x = e.tx, y = e.ty, z = e.tz;
    const rk = clamp01(t / m.riseTime), re = easeOut(rk);
    const H = R * m.capHeight * re;
    const capR = R * m.capRadius * (m.capMin + (1 - m.capMin) * re);
    const stemR = R * m.stemRadius * (1 + m.stemFlare * (1 - rk));
    const hk = clamp01(t / m.hotLife);
    if (hk < 1 && H > 0.5) {
      const f = (1 - hk) ** m.hotFadePower * m.hotBrightness;
      mix3(_c3, pal.glow, pal.accent, hk);
      const sg = f * m.stemGlow;   // a faint glow inside the stem (soft tube, no visible rectangle)
      this.cyl.add(x, y, z, stemR * 0.8, H * m.stemShare, stemR * 0.8, _c3[0] * sg, _c3[1] * sg, _c3[2] * sg);
      this.sph.add(x, y + H * m.capLift, z, capR, capR * m.capSquash, capR, _c3[0] * f, _c3[1] * f, _c3[2] * f);
    }
    if (t >= m.emitTime) return;
    const sc = effectScale();
    const so = m.stem, co = m.cap, eo = m.ember;
    e.acc += dt * m.stemRate * sc;
    while (e.acc >= 1) {
      e.acc -= 1;
      const a = this.#rnd(e) * TAU, sp = this.#range(e, so.speed);
      if (this.#rnd(e) < m.baseShare) {   // dust fed in at the foot: wide, low, spreading outwards (the skirt)
        const rr = R * m.baseRadius * Math.sqrt(this.#rnd(e)), bs = m.baseSpeed * (0.4 + this.#rnd(e));
        this.#smokePuff(e, x + Math.cos(a) * rr, y + 1.5, z + Math.sin(a) * rr, Math.cos(a) * bs, this.#rnd(e) * 3, Math.sin(a) * bs,
          this.#range(e, so.life), R * m.baseSize, R * m.baseSizeEnd, pal.dust, pal.smoke, so.drag);
        continue;
      }
      const rr = stemR * (0.3 + 0.9 * this.#rnd(e)), h = H * m.stemShare * this.#rnd(e);
      this.#smokePuff(e, x + Math.cos(a) * rr, y + h, z + Math.sin(a) * rr, Math.cos(a) * sp, this.#range(e, so.up), Math.sin(a) * sp,
        this.#range(e, so.life), R * this.#range(e, so.size), R * so.sizeEnd * (0.8 + 0.4 * this.#rnd(e)), pal.smoke, pal.dust, so.drag);
    }
    e.acc2 += dt * m.capRate * sc;
    while (e.acc2 >= 1) {
      e.acc2 -= 1;
      // Cap puffs sit on a rounded dome shell at the head (slightly below the equator too) and barely move: the cap keeps its shape
      const a = this.#rnd(e) * TAU, el = this.#rnd(e) * 1.4 - 0.3, ce = Math.cos(el), sh = capR * (0.8 + 0.2 * this.#rnd(e)), sp = this.#range(e, co.speed);
      this.#smokePuff(e, x + Math.cos(a) * sh * ce, y + H * m.capLift + Math.sin(el) * sh * m.capSquash, z + Math.sin(a) * sh * ce,
        Math.cos(a) * sp, this.#range(e, co.up), Math.sin(a) * sp, this.#range(e, co.life), R * this.#range(e, co.size), R * co.sizeEnd * (0.8 + 0.4 * this.#rnd(e)),
        pal.dust, pal.smoke, co.drag);
    }
    e.acc3 += dt * m.emberRate * sc;
    while (e.acc3 >= 1) {
      e.acc3 -= 1;
      const a = this.#rnd(e) * TAU, rr = capR * this.#rnd(e), mm = this.#rnd(e), sp = eo.speed * this.#rnd(e);
      this.pools[0].add(x + Math.cos(a) * rr, y + H * m.capLift, z + Math.sin(a) * rr, Math.cos(a) * sp, sp * 0.3, Math.sin(a) * sp,
        this.#range(e, eo.life), R * eo.size, R * eo.sizeEnd,
        pal.glow[0] + (pal.accent[0] - pal.glow[0]) * mm, pal.glow[1] + (pal.accent[1] - pal.glow[1]) * mm, pal.glow[2] + (pal.accent[2] - pal.glow[2]) * mm, 0, 1, 0);
    }
  }

  #blastPlasma(e, dt) {
    const c = CFG.plasma, R = e.radius, t = e.t, pal = e.pal;
    const x = e.tx, y = e.ty, z = e.tz;
    const cy = y + R * c.lift;
    const il = c.implodeLife;
    if (t < il) {
      // Violet sphere: swells at once, then collapses to a point while crackling
      const gk = easeOut(clamp01(t / c.growLife));
      const ik = clamp01((t - c.growLife) / (il - c.growLife));
      const s = R * c.sphereSize * gk * (1 - easeIn(ik) * c.shrink) + c.minSize;
      const b = c.brightMin + (1 - c.brightMin) * ik, bs = b * c.shellShare, cs = s * c.coreSize;
      this.sph.add(x, cy, z, s, s, s, pal.glow[0] * bs, pal.glow[1] * bs, pal.glow[2] * bs);
      this.sph.add(x, cy, z, cs, cs, cs, pal.core[0] * b, pal.core[1] * b, pal.core[2] * b);
      const cr = c.crackle;
      this.#tongues(e, cr, x, cy, z, s * (1 + cr.length) , gk * (1 - ik), pal.glow);
      return;
    }
    if (e.stage === 0) {
      e.stage = 1;
      this.#puff(e, 0, c.sparks, x, cy, z, pal.core, pal.accent, y);
      this.#puff(e, 1, c.puff, x, y + 2, z, pal.glow, pal.accent, y);
    }
    const xt = t - il;
    this.#flash(e, c.flash, il, cy);
    const tg = c.tongues, tk = xt / tg.life;
    if (tk < 1) this.#tongues(e, tg, x, cy, z, R * tg.length * easeOut(clamp01(tk * tg.rampSpeed)), (1 - tk) ** tg.fadePower, pal.glow);
    this.#wave(e, c.wave, il);
    this.#linger(e, c.linger, dt);
    const hr = c.hotRing, hk = xt / hr.life;
    if (hk < 1) {   // glowing ring: bright inner band and a wider glow band, expanding and cooling
      const f = 1 - hk, rr = R * hr.size * easeOut(hk), gl = f * hr.glowShare, sh = f * hr.share;
      this.ring.add(x, y + 0.6, z, rr, 1, rr, pal.core[0] * sh, pal.core[1] * sh, pal.core[2] * sh);
      this.ring.add(x, y + 1.2, z, rr * 0.82, 1, rr * 0.82, pal.glow[0] * gl, pal.glow[1] * gl, pal.glow[2] * gl);
    }
  }

  #blastFusion(e, dt) {
    const c = CFG.fusion, R = e.radius, t = e.t, pal = e.pal;
    const x = e.tx, y = e.ty, z = e.tz;
    const sw = c.swellTime;
    const cy0 = y + R * (c.lift + c.sunSize * 0.4);   // centre of the sun when it is full size
    if (t < sw) {
      const k = t / sw, ke = easeOut(k);
      const s = R * c.sunSize * (c.sunMin + (1 - c.sunMin) * ke) * (1 + c.pulseAmp * k * Math.sin(t * c.pulseHz * TAU));
      const cy = y + R * c.lift * ke + s * 0.4;
      const b = 0.55 + 0.45 * k;
      this.sph.add(x, cy, z, s, s, s, pal.core[0] * b, pal.core[1] * b, pal.core[2] * b);
      const hs = s * c.haloSize, hb = c.haloShare * b, cs = s * c.coronaSize, cb = c.coronaShare * b;
      this.sph.add(x, cy, z, hs, hs, hs, pal.glow[0] * hb, pal.glow[1] * hb, pal.glow[2] * hb);
      this.sph.add(x, cy, z, cs, cs, cs, pal.accent[0] * cb, pal.accent[1] * cb, pal.accent[2] * cb);
      // Prominences: flaring spikes on the surface, turning slowly
      const sp = c.spikes, nsp = Math.max(3, Math.round(sp.count * effectScale()));
      for (let i = 0; i < nsp; i++) {
        const ang = hash01(e.sb + i * 7) * TAU + sp.spin * t;
        const el = (hash01(e.sb + i * 7 + 1) - sp.elevBias) * sp.elevRange;
        const ce = Math.cos(el);
        const dx = Math.cos(ang) * ce, dy = Math.sin(el), dz = Math.sin(ang) * ce;
        const ph = Math.sin(t * sp.hz * TAU + i * 2.1) * 0.5 + 0.5;
        const len = s * sp.length * (sp.lenMin + sp.lenVar * ph) * ke, sb = sp.brightness * b;
        this.cyl.addDir(x + dx * s * sp.baseShare, cy + dy * s * sp.baseShare, z + dz * s * sp.baseShare, dx, dy, dz, s * sp.radius * (sp.radiusMin + sp.radiusVar * ph), len,
          pal.glow[0] * sb, pal.glow[1] * sb, pal.glow[2] * sb);
      }
      return;
    }
    if (e.stage === 0) {
      e.stage = 1;
      this.#puff(e, 0, c.sparks, x, cy0, z, pal.core, pal.glow, y);
      this.#puff(e, 1, c.skirt, x, y + 2, z, pal.dust, pal.smoke, y);
    }
    this.#flash(e, c.flash, sw, cy0);
    const rm = c.remnant, rk = (t - sw) / rm.life;
    if (rk < 1) {   // the sun cools: white -> gold -> orange
      const s = R * rm.size * (1 + 0.3 * rk), b = (1 - rk) ** rm.fadePower;
      if (rk < rm.split) mix3(_c3, pal.core, pal.glow, rk / rm.split);
      else mix3(_c3, pal.glow, pal.accent, (rk - rm.split) / (1 - rm.split));
      this.sph.add(x, cy0, z, s, s, s, _c3[0] * b, _c3[1] * b, _c3[2] * b);
    }
    this.#wave(e, c.wave1, sw);
    this.#wave(e, c.wave2, sw + c.waveGap);
    this.#mushroom(e, c.mush, sw, dt);
  }

  /** Vapour rising from the radiation stains (density follows effectScale; the stain itself is drawn by SuperweaponResidue) */
  #vapor(dt) {
    const r = this.res, v = CFG.residue.vapor, sc = effectScale();
    if (r.n === 0 || sc < v.minScale || !r.visibleAllowed) return;
    const tick = r.tick + r.frac / r.tickDt;
    const fadeTicks = CFG.residue.fadeSeconds * SIM.tickRate;
    const growTicks = CFG.residue.growSeconds * SIM.tickRate;
    for (let i = 0; i < r.n; i++) {
      // strength follows the stain: nothing before it has spread, fading out with it (no vapour in the last seconds)
      const str = clamp01((tick - r.start[i]) / growTicks) * clamp01((r.end[i] - tick) / fadeTicks);
      if (str < 0.08) continue;
      const area = (r.rad[i] / CFG.residue.vaporRefRadius) ** 2;
      r.acc[i] += dt * v.rate * area * sc * str;
      const k = v.glow * str;
      const c0 = r.col[i * 3] * k, c1 = r.col[i * 3 + 1] * k, c2 = r.col[i * 3 + 2] * k;
      while (r.acc[i] >= 1) {
        r.acc[i] -= 1;
        const a = this.#rnd(this.vs) * TAU, rr = r.rad[i] * v.spread * Math.sqrt(this.#rnd(this.vs));
        // additive and dim = translucent; the glow fade of the particle makes it vanish smoothly
        this.pools[0].add(r.x[i] + Math.cos(a) * rr, r.y[i] + 0.8, r.z[i] + Math.sin(a) * rr,
          (this.#rnd(this.vs) - 0.5) * 1.5, this.#range(this.vs, v.rise), (this.#rnd(this.vs) - 0.5) * 1.5,
          this.#range(this.vs, v.life), v.size, v.sizeEnd, c0, c1, c2, 0, v.drag, 0);
      }
    }
  }

  #clearAll() {
    for (const s of this.slots) s.active = false;
    for (const p of this.pools) p.clear();
    for (const b of this.batches) { b.n = 0; b.mesh.count = 0; }
    this.warhead.hide();
  }

  dispose() {
    this.#clearAll();
    for (const p of this.pools) p.dispose();
    for (const b of this.batches) b.dispose();
    for (const g of this.partGeos) g.dispose();
    this.res.dispose();
    this.warhead.dispose();
    this.pals.length = 0;
  }
}

/**
 * Debug helper: plays all 4 weapons side by side around `at` ({x, y, z}): launch, pause, fall, impact, stains (nuclear green,
 * fusion yellow) and repeats. Drives itself with requestAnimationFrame (visual only, outside the simulation); the stains are fed
 * with a fake list like world.superweapons.activeResidues(). heightAt(x, z) is optional (flat at `at.y` otherwise).
 * Returns { fx, stop() } – stop() also disposes the effect. Console: `const m = await import('./src/procedural/fx/SuperweaponFx.js');
 * window.swDemo = m.demo(window.steelMen.game.scene, { x: 0, y: 0, z: 0 });`
 */
export function demo(scene, at, heightAt = null) {
  const fx = new SuperweaponFx(scene);
  const d = CFG.demo;
  const rate = SIM.tickRate;
  const total = d.ascentTime + d.pause + d.fallTime + d.afterSeconds;
  const gate = createFrameGate();   // [GFX1] FPS cap of the setting
  const heights = heightAt ?? (() => at.y);
  const from = { x: 0, y: 0, z: 0 };
  const pt = { x: 0, y: 0, z: 0 };
  const list = [];
  let clock = total;
  let stage = 3;
  let tick = 0, tickAcc = 0;
  let raf = 0;
  let stopped = false;
  const px = (i) => at.x + (i - (KINDS.length - 1) / 2) * d.spacing;
  const frame = (now) => {
    if (stopped) return;
    raf = requestAnimationFrame(frame);
    if (!gate.shouldRender(now)) return;
    const dt = Math.min(0.1, gate.dt);
    tickAcc += dt * rate;
    const whole = Math.floor(tickAcc);
    tickAcc -= whole; tick += whole;
    clock += dt;
    if (clock >= total) { clock = 0; stage = 0; list.length = 0; }
    if (stage === 0) {
      for (let i = 0; i < KINDS.length; i++) {
        from.x = px(i); from.z = at.z; from.y = heights(from.x, from.z);
        fx.launch({ kind: KINDS[i], race: '', from, ascentTime: d.ascentTime, seed: 100 + i });
      }
      stage = 1;
    } else if (stage === 1 && clock >= d.ascentTime + d.pause) {
      for (let i = 0; i < KINDS.length; i++) {
        pt.x = px(i); pt.z = at.z; pt.y = heights(pt.x, pt.z);
        fx.descent({ kind: KINDS[i], race: '', at: pt, fallTime: d.fallTime, radius: d.radius, seed: 100 + i });
      }
      stage = 2;
    } else if (stage === 2 && clock >= d.ascentTime + d.pause + d.fallTime) {
      for (let i = 0; i < KINDS.length; i++) {
        pt.x = px(i); pt.z = at.z; pt.y = heights(pt.x, pt.z);
        fx.impact({ kind: KINDS[i], race: '', at: pt, radius: d.radius, seed: 100 + i });
        if (CFG.residue.colors[KINDS[i]]) {
          list.push({
            id: i + 1, kind: KINDS[i], race: '', team: 0, x: pt.x, z: pt.z, radius: d.radius, seed: 100 + i,
            startTick: tick + d.residueDelay * rate, endTick: tick + (d.residueDelay + d.residueSeconds) * rate,
          });
        }
      }
      stage = 3;
    }
    fx.update(dt);
    fx.syncResidues(list, tick, heights);
  };
  raf = requestAnimationFrame(frame);
  return {
    fx,
    stop() { stopped = true; cancelAnimationFrame(raf); fx.dispose(); },
  };
}
