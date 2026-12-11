// STEEL MEN: Crew - [C64] curved screen edges: the world is drawn into a render target, then one full-screen pass maps it
// to the screen by the Panini projection (centre straight and exact, the edges "bend back"; a feel of a rounded view from
// the cockpit, not a wider view). Only the world goes through it: the cockpit frame, arms, console and DOM HUD are drawn
// after it, straight (ArenaView.draw). Strength 0 = no target, no pass (ArenaView draws exactly as before the block).
//
// Coordinates: "tan units" = the rectilinear image plane at distance 1 in front of the camera (x right, y up), so the
// camera's own picture spans x in [-tanH, tanH], y in [-tanV, tanV] (tanV = tan(fov / 2), tanH = aspect x tanV).
// lensForward maps a point of the rectilinear picture (where three.js projects it) to where it shows on screen;
// lensInverse is the shader's mapping back (screen pixel -> where to sample the world picture). Both read the same
// parameters (lensParams) and the GLSL in LENS_FRAGMENT mirrors lensInverse line by line: change them together
// (dev/lens-test.html checks the pair, and the shader against lensInverse on the GPU).
//
// Panini (Sharpless et al. 2010) with distance d and vertical compression s, for a direction with azimuth phi and
// elevation tangent tanTheta:  S = (d + 1) / (d + cos phi),  x = S sin phi,  y = mix(S, 1, s) tanTheta.
// d = 0, s = 0 is the rectilinear picture (x = tan phi, y = tanTheta / cos phi). The screen shows (x, y) x fit, where fit
// is the crop to fit: the screen's side edge samples exactly the picture's side edge (k = 1 / (mix(S, 1, s) cos phiMax)),
// so nothing outside the rendered picture is ever sampled and the side field of view stays today's.

import * as THREE from 'three';
import { LENS } from '../config.js';   // [C64] src/config/lens.js

const DEG_TO_RAD = Math.PI / 180;

/**
 * Lens parameters for a strength 0..1 and the camera's vertical fov / aspect, written into `out` (no allocation):
 * { d, s, fit, tanH, tanV, active }. fit >= 1 = magnification of the screen centre (crop to fit).
 */
export function lensParams(strength, fovDeg, aspect, cfg = LENS, out = {}) {
  const k = Number.isFinite(strength) ? Math.min(1, Math.max(0, strength)) : 0;
  out.active = k >= cfg.offBelow;
  out.d = out.active ? k * cfg.dMax : 0;
  out.s = out.active ? k * cfg.sMax : 0;
  out.tanV = Math.tan((fovDeg * DEG_TO_RAD) / 2);
  out.tanH = out.tanV * aspect;
  if (!out.active) { out.fit = 1; return out; }
  const c = 1 / Math.sqrt(1 + out.tanH * out.tanH);              // cos of the side edge's azimuth
  const S = (out.d + 1) / (out.d + c);
  out.fit = 1 / ((S + (1 - S) * out.s) * c);
  return out;
}

/**
 * Rectilinear picture point (tan units) -> where it shows on the curved screen (tan units): out { x, y }. The identity
 * when p.active is false. Pure, no allocation.
 */
export function lensForward(X, Y, p, out) {
  if (!p.active) { out.x = X; out.y = Y; return out; }
  const c = 1 / Math.sqrt(1 + X * X);       // cos phi (phi = atan X)
  const sn = X * c;                         // sin phi
  const tanTheta = Y * c;                   // elevation tangent of the direction
  const S = (p.d + 1) / (p.d + c);
  out.x = S * sn * p.fit;
  out.y = (S + (1 - S) * p.s) * tanTheta * p.fit;
  return out;
}

/**
 * Curved screen point (tan units) -> the rectilinear picture point it shows (tan units): out { x, y }. The JS twin of
 * the shader's lensInverse (LENS_FRAGMENT); the identity when p.active is false.
 */
export function lensInverse(u, v, p, out) {
  if (!p.active) { out.x = u; out.y = v; return out; }
  const x = u / p.fit;
  const y = v / p.fit;
  const A = p.d + 1;
  const R = Math.sqrt(x * x + A * A);
  // x (d + cos phi) = A sin phi  <=>  R cos(phi + atan2(A, x)) = -x d
  const phi = Math.acos(Math.min(1, Math.max(-1, (-x * p.d) / R))) - Math.atan2(A, x);
  const c = Math.cos(phi);
  const S = A / (p.d + c);
  const tanTheta = y / (S + (1 - S) * p.s);
  out.x = Math.tan(phi);
  out.y = tanTheta / c;
  return out;
}

const _a = { x: 0, y: 0 };
const _b = { x: 0, y: 0 };

/**
 * lensForward plus the local scale of the mapping at the point (sqrt of the Jacobian's determinant: how many times
 * bigger a small object shows there than in the rectilinear picture): out { x, y, scale }. Used for the HUD brackets
 * (pxPerM). Three lensForward calls, no allocation.
 */
export function lensForwardScaled(X, Y, p, out, h = LENS.scaleStepTan) {
  lensForward(X, Y, p, out);
  if (!p.active) { out.scale = 1; return out; }
  lensForward(X + h, Y, p, _a);
  lensForward(X, Y + h, p, _b);
  const det = (_a.x - out.x) * (_b.y - out.y) - (_b.x - out.x) * (_a.y - out.y);
  out.scale = Math.sqrt(Math.abs(det)) / h;
  return out;
}

/** Full-screen pass: the world target mapped by lensInverse. Mirrors lensInverse (keep the two in step). */
export const LENS_VERTEX = /* glsl */`
varying vec2 vNdc;
void main() {
  vNdc = position.xy;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

export const LENS_FRAGMENT = /* glsl */`
uniform sampler2D tMap;
uniform vec3 uLens;   // d, s, 1 / fit
uniform vec2 uTan;    // tanH, tanV
varying vec2 vNdc;

vec2 lensInverse(vec2 o) {
  float d = uLens.x;
  float s = uLens.y;
  vec2 q = o * uLens.z;
  float A = d + 1.0;
  float R = sqrt(q.x * q.x + A * A);
  float phi = acos(clamp(-q.x * d / R, -1.0, 1.0)) - atan(A, q.x);
  float c = cos(phi);
  float S = A / (d + c);
  float tanTheta = q.y / (S + (1.0 - S) * s);
  return vec2(tan(phi), tanTheta / c);
}

void main() {
  vec2 src = lensInverse(vNdc * uTan);
  vec2 uv = src / uTan * 0.5 + 0.5;
#ifdef LENS_DEBUG_UV
  gl_FragColor = vec4(uv, 0.0, 1.0);   // dev/lens-test.html: the sampled point instead of the colour
#else
  gl_FragColor = texture2D(tMap, uv);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
#endif
}`;

// one full-screen triangle (covers the clip square), shared by every LensPass
const TRIANGLE = new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]);
const _size = new THREE.Vector2();

export class LensPass {
  /**
   * @param {THREE.WebGLRenderer} renderer  the main renderer (its drawing buffer size = the target's size)
   * @param {object} [cfg]  LENS
   * @param {{ debugUv?: boolean }} [opts]  debugUv: the pass writes the sampled uv instead of the colour (lens test only)
   */
  constructor(renderer, cfg = LENS, { debugUv = false } = {}) {
    this.renderer = renderer;
    this.cfg = cfg;
    this.params = lensParams(0, 70, 1, cfg, {});
    this.strength = 0;
    this.fovDeg = 70;
    this.aspect = 1;
    this.target = null;
    const gl = renderer.getContext();
    const caps = renderer.capabilities;
    // MSAA like the main canvas (its context attribute: the antialias option after the size rule, Graphics.js)
    const aa = gl.getContextAttributes?.()?.antialias === true;
    this.samples = aa && caps.isWebGL2 ? Math.min(cfg.msaaSamples, caps.maxSamples ?? cfg.msaaSamples) : 0;
    // sRGB storage (8 bit, no banding in the darks) where WebGL2 has it; the pass decodes and encodes again
    this.colorSpace = caps.isWebGL2 ? THREE.SRGBColorSpace : THREE.NoColorSpace;

    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute('position', new THREE.BufferAttribute(TRIANGLE, 3));
    this.material = new THREE.ShaderMaterial({
      uniforms: {
        tMap: { value: null },
        uLens: { value: new THREE.Vector3(0, 0, 1) },
        uTan: { value: new THREE.Vector2(1, 1) },
      },
      vertexShader: LENS_VERTEX,
      fragmentShader: LENS_FRAGMENT,
      defines: debugUv ? { LENS_DEBUG_UV: '' } : {},
      depthTest: false,
      depthWrite: false,
    });
    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.frustumCulled = false;
    this.scene = new THREE.Scene();   // background null: drawing the pass never clears the screen
    this.scene.add(this.mesh);
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);   // unused by the shader, required by render()
  }

  /** True while the curve is drawn (strength above LENS.offBelow) */
  get active() { return this.params.active; }

  /**
   * Player strength 0..1 (settings.controls.lens). Same value again = nothing. Switched off: the target is freed.
   * Returns `active`.
   */
  setStrength(k) {
    if (k === this.strength) return this.params.active;
    this.strength = k;
    this.#update();
    if (!this.params.active) this.#freeTarget();
    return this.params.active;
  }

  /** Camera fov (vertical, degrees) and aspect: after a resize */
  setView(fovDeg, aspect) {
    if (fovDeg === this.fovDeg && aspect === this.aspect) return;
    this.fovDeg = fovDeg;
    this.aspect = aspect;
    this.#update();
  }

  #update() {
    const p = lensParams(this.strength, this.fovDeg, this.aspect, this.cfg, this.params);
    this.material.uniforms.uLens.value.set(p.d, p.s, 1 / p.fit);
    this.material.uniforms.uTan.value.set(p.tanH, p.tanV);
  }

  /** Rectilinear NDC (Vector3.project) -> curved screen NDC + local scale: out { x, y, scale }. No allocation. */
  mapNdc(nx, ny, out) {
    const p = this.params;
    lensForwardScaled(nx * p.tanH, ny * p.tanV, p, out, this.cfg.scaleStepTan);
    out.x /= p.tanH;
    out.y /= p.tanV;
    return out;
  }

  /** Rectilinear tan units -> curved screen tan units: out { x, y } (the aim marker's angle offsets) */
  mapTan(x, y, out) { return lensForward(x, y, this.params, out); }

  /**
   * Starts the world pass: the target (created / resized to the renderer's drawing buffer as needed) is bound and
   * cleared. Draw the world, then end().
   */
  begin() {
    const r = this.renderer;
    r.getDrawingBufferSize(_size);
    const w = Math.max(1, _size.x), h = Math.max(1, _size.y);
    if (!this.target) {
      this.target = new THREE.WebGLRenderTarget(w, h, {
        // [C68] stencil: BunkerView cuts the terrain open over the sunken bunker floor / ramps
        samples: this.samples, depthBuffer: true, stencilBuffer: true, generateMipmaps: false,
        minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, type: THREE.UnsignedByteType,
      });
      this.target.texture.colorSpace = this.colorSpace;
      this.material.uniforms.tMap.value = this.target.texture;
    } else if (this.target.width !== w || this.target.height !== h) {
      this.target.setSize(w, h);
    }
    r.setRenderTarget(this.target);
    r.clear();
  }

  /** Back to the screen and the curved picture drawn over all of it (no depth: draw the straight layers after it) */
  end() {
    const r = this.renderer;
    r.setRenderTarget(null);
    r.render(this.scene, this.camera);
  }

  #freeTarget() {
    if (!this.target) return;
    this.target.dispose();
    this.target = null;
    this.material.uniforms.tMap.value = null;
  }

  dispose() {
    this.#freeTarget();
    this.geometry.dispose();
    this.material.dispose();
    this.scene.clear();
  }
}
