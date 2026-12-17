// STEEL MEN: Crew - [C144 round 2] screen overlay of the own cockpit (user 2026-12-17, PLAN kap. 1):
//   - own cloak: a faint blue veil on the edges of the view while the cloak lasts (fades in / out, a slow ripple
//     along the edge - no ripple on the minimal effect density);
//   - a shield hit whose point is outside the view (behind, at the side, above / below): a short flash on the screen
//     edge from the hit's direction (two slots; a new hit takes the weaker one). [C147] An own ARM shield hit flashes the
//     edge also when its point is in view (weaker, SHIELD_FX.overlay.armSeenShare; ShieldFieldView decides).
// One full-screen triangle (clip space, no camera), its own scene drawn by ShieldFieldView.drawOverlay after the world
// pass - so it is not in the rear view, not bent by the lens and stays under the arms / mask console. Nothing is drawn
// while both are off. Constants SHIELD_FX.overlay (src/config/activeAbilities.js). No allocation per frame.

import * as THREE from 'three';

const VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

const FRAG = /* glsl */ `
uniform float uAspect;
uniform float uTime;
uniform vec3 uCloakColor;
uniform float uCloak;        // veil strength 0..1 x opacity
uniform vec2 uCloakEdge;     // inner, outer
uniform vec3 uShimmer;       // share, hz, waves
uniform vec4 uHit[2];        // xy = screen direction (unit), z = strength x opacity, w unused
uniform vec3 uHitColor[2];
uniform vec3 uEdge;          // inner, outer, sharpness
varying vec2 vUv;
void main() {
  vec2 p = (vUv - 0.5) * 2.0;
  p.x *= uAspect;                        // round, not stretched with the screen
  float r = max(abs(p.x) / uAspect, abs(p.y));   // 1 = the screen side (a box: follows the edges)
  float rr = length(vec2(p.x / uAspect, p.y));   // corners farther
  float d = mix(r, rr, 0.5);
  vec3 col = vec3(0.0);
  float a = 0.0;
  if (uCloak > 0.0) {
    float ang = atan(p.y, p.x);
    float sh = 1.0 + uShimmer.x * sin(ang * uShimmer.z + uTime * uShimmer.y * 6.2831853);
    float v = smoothstep(uCloakEdge.x, uCloakEdge.y, d) * uCloak * sh;
    col += uCloakColor * v; a += v;
  }
  vec2 dir = length(p) > 1e-4 ? normalize(p) : vec2(0.0, 1.0);
  float edge = smoothstep(uEdge.x, uEdge.y, d);
  for (int i = 0; i < 2; i++) {
    if (uHit[i].z <= 0.0) continue;
    float side = pow(max(0.0, dot(dir, uHit[i].xy)), uEdge.z);
    float v = edge * side * uHit[i].z;
    col += uHitColor[i] * v; a += v;
  }
  if (a < 0.003) discard;
  gl_FragColor = vec4(col / a, min(a, 1.0));
  #include <colorspace_fragment>
}`;

const _size = new THREE.Vector2();

export class CockpitShieldOverlay {
  /** @param {object} cfg  SHIELD_FX.overlay */
  constructor(cfg) {
    this.cfg = cfg;
    this.scene = new THREE.Scene();
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);   // unused by the shader (clip-space triangle)
    this.geo = new THREE.BufferGeometry();
    this.geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    this.hits = [new THREE.Vector4(), new THREE.Vector4()];
    this.hitColors = [new THREE.Color(), new THREE.Color()];
    this.mat = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms: {
        uAspect: { value: 1 }, uTime: { value: 0 },
        uCloakColor: { value: new THREE.Color(cfg.cloakColor) }, uCloak: { value: 0 },
        uCloakEdge: { value: new THREE.Vector2(cfg.cloakInner, cfg.cloakOuter) },
        uShimmer: { value: new THREE.Vector3(cfg.shimmer, cfg.shimmerHz, cfg.shimmerWaves) },
        uHit: { value: this.hits }, uHitColor: { value: this.hitColors },
        uEdge: { value: new THREE.Vector3(cfg.edgeInner, cfg.edgeOuter, cfg.edgeSharpness) },
      },
      transparent: true,
      depthTest: false,
      depthWrite: false,
    });
    this.mesh = new THREE.Mesh(this.geo, this.mat);
    this.mesh.frustumCulled = false;
    this.scene.add(this.mesh);
    this.cloakK = 0;       // eased veil 0..1
    this.time = 0;
    this.hitLeft = new Float32Array(2);   // s of each flash left
    this.hitPeak = new Float32Array(2);
  }

  /** A shield hit from screen direction (dx, dy) (camera space x right, y up; need not be unit), strength 0..1 */
  flash(dx, dy, strength, color) {
    const len = Math.hypot(dx, dy);
    const ux = len > 1e-6 ? dx / len : 0, uy = len > 1e-6 ? dy / len : -1;   // straight behind: the bottom edge
    // [C144 round 3] slot: a lit one from about the same direction is refreshed (a beam hitting every tick keeps ONE
    // slot, the other flash stays); else a dark one, else the oldest (least time left)
    const H = this.hits, left = this.hitLeft;
    const same = this.cfg.edgeSameDot;
    let k = -1;
    for (let i = 0; i < 2; i++) if (left[i] > 0 && H[i].x * ux + H[i].y * uy >= same) { k = i; break; }
    if (k < 0) k = left[0] <= 0 ? 0 : left[1] <= 0 ? 1 : left[0] <= left[1] ? 0 : 1;
    const keep = left[k] > 0 && H[k].x * ux + H[k].y * uy >= same ? this.#now(k) : 0;   // never dimmer than it is
    H[k].set(ux, uy, 0, 0);
    this.hitColors[k].copy(color);
    this.hitPeak[k] = strength > keep ? strength : keep;
    left[k] = this.cfg.edgeSeconds;
  }

  #now(k) {
    const T = this.cfg.edgeSeconds;
    return T > 0 && this.hitLeft[k] > 0 ? this.hitPeak[k] * (this.hitLeft[k] / T) : 0;
  }

  /**
   * Per frame. cloaked = the own mech is cloaked now (only true with the own cockpit shown), shimmer = the effect
   * density's veilShimmer (0 = still veil)
   */
  update(dt, cloaked, shimmer) {
    const c = this.cfg;
    const step = dt > 0 ? dt : 0;
    const fs = c.cloakFadeSeconds > 0 ? step / c.cloakFadeSeconds : 1;
    this.cloakK = cloaked ? Math.min(1, this.cloakK + fs) : Math.max(0, this.cloakK - fs);
    this.time = (this.time + step) % 1000;
    const u = this.mat.uniforms;
    u.uTime.value = this.time;
    const e = this.cloakK * this.cloakK * (3 - 2 * this.cloakK);
    u.uCloak.value = e * c.cloakOpacity;
    u.uShimmer.value.x = c.shimmer * shimmer;
    for (let k = 0; k < 2; k++) {
      if (this.hitLeft[k] > 0) this.hitLeft[k] = Math.max(0, this.hitLeft[k] - step);
      this.hits[k].z = this.#now(k) * c.edgeOpacity;
    }
  }

  /** Anything to draw this frame */
  get active() { return this.cloakK > 0 || this.hitLeft[0] > 0 || this.hitLeft[1] > 0; }

  /** Over the current target (ArenaView.draw, after the world; autoClear off) */
  draw(renderer) {
    if (!this.active) return;
    renderer.getDrawingBufferSize(_size);
    this.mat.uniforms.uAspect.value = _size.y > 0 ? _size.x / _size.y : 1;
    renderer.render(this.scene, this.camera);
  }

  clear() {
    this.cloakK = 0;
    this.hitLeft.fill(0);
    for (const h of this.hits) h.z = 0;
  }

  dispose() {
    this.scene.remove(this.mesh);
    this.geo.dispose();
    this.mat.dispose();
  }
}
