// Steel Men – [SW1-W2] radiation stains left by superweapons (green = molten uranium, yellow = fusion).
// Visual only, driven ONLY by the simulation list world.superweapons.activeResidues() (so a loaded game shows them without
// events): [{ id, kind, race, team, x, z, radius, startTick, endTick, seed }], pending ones (startTick > tick) included.
// One merged mesh = ONE draw call for all stains: a polar grid per stain that follows the terrain (heights sampled when the
// list changes), the irregular outline, mottling, glow and bubbles are made in the fragment shader from the seed and the tick.
// Nothing is rebuilt or allocated while the list stays the same (only two uniforms change).
import * as THREE from 'three';
import { PROC_SUPERWEAPON_FX as CFG, SIM } from '../../config.js';
import { effectScale } from '../../core/Graphics.js';

const R = CFG.residue;
const RINGS = R.rings;
const SEGS = R.segments;
const VERTS = 1 + RINGS * SEGS;                       // centre + rings
const IDX = (SEGS + (RINGS - 1) * SEGS * 2) * 3;      // fan + quads
const TAU = Math.PI * 2;
const _col = new THREE.Color();

const VERT = `
  attribute vec2 aLocal; attribute vec4 aInfo; attribute vec3 aColor;
  varying vec2 vL; varying vec4 vI; varying vec3 vC;
  void main() {
    vL = aLocal; vI = aInfo; vC = aColor;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }`;

// aInfo = (startTick, endTick, seed 0..1, unused); aLocal = position on the grid in -1..1
const FRAG = `
  uniform float uTick; uniform float uTime; uniform float uGrow; uniform float uFade; uniform float uBubbles; uniform float uPulse;
  uniform float uOutline; uniform float uGrowMin; uniform float uAlpha;
  varying vec2 vL; varying vec4 vI; varying vec3 vC;
  float h21(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
  float vnoise(vec2 p) {
    vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(h21(i), h21(i + vec2(1.0, 0.0)), f.x), mix(h21(i + vec2(0.0, 1.0)), h21(i + vec2(1.0, 1.0)), f.x), f.y);
  }
  void main() {
    float grow = clamp((uTick - vI.x) / uGrow, 0.0, 1.0);
    float left = clamp((vI.y - uTick) / uFade, 0.0, 1.0);
    if (grow <= 0.0 || left <= 0.0) discard;
    float s = vI.z * 23.0;
    float r = length(vL);
    float a = atan(vL.y, vL.x);
    // irregular outline: periodic angle terms + 2D noise (no seam), shrunk while the stain is still growing
    // outline stays within ~0.85..1.05 x radius all the way round (grid extent = radius x uExtent, so edge = that / uExtent)
    float edge = uOutline + 0.035 * sin(a * 2.0 + s) + 0.025 * sin(a * 3.0 + s * 1.7 + 1.3) + 0.015 * sin(a * 5.0 + s * 2.3 + 0.6)
               + (vnoise(vL * 4.0 + s) - 0.5) * 0.02;
    float spread = 1.0 - (1.0 - grow) * (1.0 - grow);
    edge *= uGrowMin + (1.0 - uGrowMin) * spread;
    float d = r - edge;
    if (d > 0.03) discard;
    float body = 1.0 - smoothstep(-0.1, 0.02, d);
    float n = vnoise(vL * 7.0 + s * 3.0) * 0.6 + vnoise(vL * 16.0 - s) * 0.4;
    float rim = smoothstep(-0.2, 0.0, d);
    vec3 col = vC * (0.45 + 0.75 * n);
    col = mix(col, vC * 1.25, rim * 0.5);
    col += vC * 0.3 * (0.5 + 0.5 * sin(uTime * uPulse + n * 7.0 + s));
    if (uBubbles > 0.0) {
      vec2 g = vL * 12.0 + s;
      vec2 id = floor(g);
      float hh = h21(id);
      if (hh < uBubbles) {
        float ph = fract(uTime * 0.3 + hh * 7.0);
        float bd = abs(length(fract(g) - 0.5) - (0.06 + 0.3 * ph));
        col += mix(vC, vec3(1.0), 0.45) * smoothstep(0.07, 0.0, bd) * (1.0 - ph) * 1.1;
      }
    }
    float alpha = body * uAlpha * smoothstep(0.0, 0.2, grow) * left;
    gl_FragColor = vec4(col, alpha);
    #include <colorspace_fragment>
  }`;

export class SuperweaponResidue {
  /** @param {THREE.Scene} scene */
  constructor(scene) {
    this.scene = scene;
    const cap = R.max;
    this.cap = cap;
    this.n = 0;                      // stains in the mesh
    this.dirty = true;               // headless was switched off: show again at the next sync
    this.visibleAllowed = true;      // false while the effects are headless
    this.tick = -1;                  // last simulation tick seen
    this.frac = 0;                   // real seconds since that tick changed (smooths the growth between ticks)
    this.time = 0;                   // real seconds (shader animation)
    this.tickDt = 1 / SIM.tickRate;
    // per stain data (also read by SuperweaponFx for the vapour)
    this.id = new Float64Array(cap); this.start = new Float64Array(cap); this.end = new Float64Array(cap);
    this.seed = new Float64Array(cap); this.x = new Float32Array(cap); this.z = new Float32Array(cap);
    this.y = new Float32Array(cap); this.rad = new Float32Array(cap); this.col = new Float32Array(cap * 3);
    this.acc = new Float32Array(cap); this.kind = new Array(cap).fill('');
    this.colors = new Map();         // kind -> Float32Array(3) linear rgb
    for (const k of Object.keys(R.colors)) {
      _col.set(R.colors[k]);
      this.colors.set(k, new Float32Array([_col.r, _col.g, _col.b]));
    }

    const geo = new THREE.BufferGeometry();
    this.position = new THREE.BufferAttribute(new Float32Array(cap * VERTS * 3), 3);
    this.local = new THREE.BufferAttribute(new Float32Array(cap * VERTS * 2), 2);
    this.info = new THREE.BufferAttribute(new Float32Array(cap * VERTS * 4), 4);
    this.color = new THREE.BufferAttribute(new Float32Array(cap * VERTS * 3), 3);
    for (const a of [this.position, this.local, this.info, this.color]) a.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', this.position);
    geo.setAttribute('aLocal', this.local);
    geo.setAttribute('aInfo', this.info);
    geo.setAttribute('aColor', this.color);
    // Static index buffer of all slots; the draw range limits it to the stains in use
    const index = new Uint16Array(cap * IDX);
    let o = 0;
    for (let c = 0; c < cap; c++) {
      const b = c * VERTS;
      for (let s = 0; s < SEGS; s++) {                   // inner fan: centre + first ring
        index[o++] = b; index[o++] = b + 1 + s; index[o++] = b + 1 + ((s + 1) % SEGS);
      }
      for (let ri = 1; ri < RINGS; ri++) {               // quads between ring ri and ri + 1
        const r0 = b + 1 + (ri - 1) * SEGS, r1 = r0 + SEGS;
        for (let s = 0; s < SEGS; s++) {
          const s1 = (s + 1) % SEGS;
          index[o++] = r0 + s; index[o++] = r1 + s; index[o++] = r1 + s1;
          index[o++] = r0 + s; index[o++] = r1 + s1; index[o++] = r0 + s1;
        }
      }
    }
    geo.setIndex(new THREE.BufferAttribute(index, 1));
    geo.setDrawRange(0, 0);
    this.geo = geo;
    this.uniforms = {
      uTick: { value: 0 }, uTime: { value: 0 }, uBubbles: { value: 0 },
      uGrow: { value: Math.max(1, R.growSeconds * SIM.tickRate) },
      uFade: { value: Math.max(1, R.fadeSeconds * SIM.tickRate) },
      uPulse: { value: R.glowPulseHz * TAU },
      uOutline: { value: R.outlineBase }, uGrowMin: { value: R.growMin }, uAlpha: { value: R.alpha },
    };
    this.material = new THREE.ShaderMaterial({
      uniforms: this.uniforms, vertexShader: VERT, fragmentShader: FRAG,
      transparent: true, depthWrite: false, depthTest: true, side: THREE.DoubleSide, fog: false,
      polygonOffset: true, polygonOffsetFactor: R.polygonOffset, polygonOffsetUnits: R.polygonOffset,
    });
    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = this.mesh.receiveShadow = false;
    this.mesh.raycast = () => {};
    this.mesh.renderOrder = R.renderOrder;
    this.mesh.visible = false;
    scene.add(this.mesh);
  }

  /** Draw calls this layer adds when a stain is visible */
  get drawCalls() { return 1; }

  /** Real time passes (called from SuperweaponFx.update every frame) */
  advance(dt) {
    this.time += dt;
    this.frac = Math.min(this.frac + dt, this.tickDt);
  }

  /**
   * Called every rendered frame with world.superweapons.activeResidues(), the simulation tick and a heightAt(x, z)
   * function. Rebuilds only when the list differs from the last one; otherwise only the animation uniforms change.
   */
  sync(list, tick, heightAt) {
    if (tick !== this.tick) { this.tick = tick; this.frac = 0; }
    const len = list ? list.length : 0;
    let changed = this.dirty;
    let k = 0;
    for (let i = 0; i < len && k < this.cap; i++) {
      const r = list[i];
      if (!this.colors.has(r.kind)) continue;
      if (k >= this.n || this.id[k] !== r.id || this.start[k] !== r.startTick || this.end[k] !== r.endTick
        || this.seed[k] !== r.seed || this.x[k] !== r.x || this.z[k] !== r.z || this.rad[k] !== r.radius || this.kind[k] !== r.kind) changed = true;
      k++;
    }
    if (k !== this.n) changed = true;
    if (changed) this.#rebuild(list, len, heightAt);
    if (this.n === 0) return;
    const u = this.uniforms;
    u.uTick.value = tick + this.frac / this.tickDt;
    u.uTime.value = this.time;
    const sc = effectScale();
    u.uBubbles.value = sc >= R.bubbleMinScale ? R.bubbleShare * Math.min(1, sc) : 0;
  }

  #rebuild(list, len, heightAt) {
    this.dirty = false;
    let k = 0;
    const pos = this.position.array, loc = this.local.array, inf = this.info.array, col = this.color.array;
    const D = R.extent;
    for (let i = 0; i < len && k < this.cap; i++) {
      const r = list[i];
      const c = this.colors.get(r.kind);
      if (!c) continue;
      this.id[k] = r.id; this.start[k] = r.startTick; this.end[k] = r.endTick; this.seed[k] = r.seed;
      this.x[k] = r.x; this.z[k] = r.z; this.rad[k] = r.radius; this.kind[k] = r.kind; this.acc[k] = 0;
      this.y[k] = heightAt ? heightAt(r.x, r.z) : 0;
      this.col[k * 3] = c[0]; this.col[k * 3 + 1] = c[1]; this.col[k * 3 + 2] = c[2];
      const seed01 = ((r.seed >>> 0) % 997) / 997;
      const ext = r.radius * D;
      let v = k * VERTS;
      for (let ri = 0; ri <= RINGS; ri++) {
        const rr = ri / RINGS;
        const n = ri === 0 ? 1 : SEGS;
        for (let s = 0; s < n; s++, v++) {
          const ang = (s / SEGS) * TAU;
          const lx = ri === 0 ? 0 : Math.cos(ang) * rr, lz = ri === 0 ? 0 : Math.sin(ang) * rr;
          const wx = r.x + lx * ext, wz = r.z + lz * ext;
          pos[v * 3] = wx; pos[v * 3 + 1] = (heightAt ? heightAt(wx, wz) : 0) + R.lift; pos[v * 3 + 2] = wz;
          loc[v * 2] = lx; loc[v * 2 + 1] = lz;
          inf[v * 4] = r.startTick; inf[v * 4 + 1] = r.endTick; inf[v * 4 + 2] = seed01; inf[v * 4 + 3] = 0;
          col[v * 3] = c[0]; col[v * 3 + 1] = c[1]; col[v * 3 + 2] = c[2];
        }
      }
      k++;
    }
    this.n = k;
    this.position.needsUpdate = this.local.needsUpdate = this.info.needsUpdate = this.color.needsUpdate = true;
    this.geo.setDrawRange(0, k * IDX);
    this.mesh.visible = k > 0 && this.visibleAllowed;
  }

  /** Headless mode hides the stains; true shows them again (rebuilt from the next list at the next sync) */
  setVisible(on) {
    this.visibleAllowed = on;
    this.mesh.visible = on && this.n > 0;
    if (on) this.dirty = true;
  }

  dispose() {
    this.scene.remove(this.mesh);
    this.geo.dispose();
    this.material.dispose();
    this.colors.clear();
    this.n = 0;
  }
}
