// STEEL MEN: Crew - [C64] curved screen edges: the world is drawn into a render target, then one full-screen pass maps it
// to the screen by a barrel projection ([C73], was Panini in C64: centre straight, exact and unzoomed, the edges squeezed
// and bent like behind rounded glass; a feel of a rounded view from the cockpit, not a wider view). Only the world goes
// through it: the cockpit frame, arms, console and DOM HUD are drawn after it, straight (ArenaView.draw). Strength 0 = no target, no pass (ArenaView draws exactly as before the block).
//
// Coordinates: "tan units" = the rectilinear image plane at distance 1 in front of the camera (x right, y up), so the
// camera's own picture spans x in [-tanH, tanH], y in [-tanV, tanV] (tanV = tan(fov / 2), tanH = aspect x tanV).
// lensForward maps a point of the rectilinear picture (where three.js projects it) to where it shows on screen;
// lensInverse is the shader's mapping back (screen pixel -> where to sample the world picture). Both read the same
// parameters (lensParams) and the GLSL in LENS_FRAGMENT mirrors lensInverse line by line: change them together
// (dev/lens-test.html checks the pair, and the shader against lensInverse on the GPU).
//
// [C73] Barrel, radial: a ray at angle theta from the view axis (rectilinear radius R = tan theta) shows at the screen
// radius r = tan(kappa theta) / kappa, kappa = 1 - k x bendMax (kappa 1 = rectilinear, 0.5 = stereographic, -> 0 =
// equidistant r = theta). dr/dR = 1 at the centre: no zoom, the crosshair stays exact. Inverse: theta = atan(kappa r) /
// kappa, R = tan theta. The screen's edge samples beyond the rendered picture (it would show more than today): the pass
// shows that strip as the picture's border stretched outward (clamped sampling, no new information) under a wide
// screen-space vignette (lensFade; [C73 QA A1], was a hard black band), so the view is never wider than today's.

import * as THREE from 'three';
import { LENS } from '../config.js';   // [C64] src/config/lens.js

const DEG_TO_RAD = Math.PI / 180;
const KAPPA_EPS = 1e-4;                // below this kappa the equidistant limit r = theta is used (no 0 / 0)
const R_EPS = 1e-9;                    // radius treated as the centre
const FADE_START_MAX = 0.999;          // vignette start (screen fraction) kept below the edge (smoothstep needs a < b)
const _e = { x: 0, y: 0 };

/**
 * Lens parameters for a strength 0..1 and the camera's vertical fov / aspect, written into `out` (no allocation):
 * { active, kappa, tanH, tanV, maxTheta, edgeX, edgeY, fadeX0, fadeY0, fadeMin }.
 * edgeX / edgeY = where today's view ends on the screen (fraction of the half width / height, on the axes, <= 1);
 * fadeX0 / fadeY0 = where the vignette starts (same units); fadeMin = brightness at the screen's edge.
 */
export function lensParams(strength, fovDeg, aspect, cfg = LENS, out = {}) {
  const k = Number.isFinite(strength) ? Math.min(1, Math.max(0, strength)) : 0;
  out.active = k >= cfg.offBelow;
  out.kappa = out.active ? 1 - k * cfg.bendMax : 1;
  out.maxTheta = cfg.maxThetaRad;
  out.tanV = Math.tan((fovDeg * DEG_TO_RAD) / 2);
  out.tanH = out.tanV * aspect;
  out.fadeMin = cfg.edgeFadeMin;
  out.edgeX = lensForward(out.tanH, 0, out, _e).x / out.tanH;
  out.edgeY = lensForward(0, out.tanV, out, _e).y / out.tanV;
  out.fadeX0 = Math.min(FADE_START_MAX, out.edgeX - cfg.edgeFadeInner * (1 - out.edgeX));
  out.fadeY0 = Math.min(FADE_START_MAX, out.edgeY - cfg.edgeFadeInner * (1 - out.edgeY));
  return out;
}

/**
 * [C73] Vignette brightness at a screen point (NDC, -1..1): the JS twin of the shader's fade (lens test). 1 = untouched.
 */
export function lensFade(nx, ny, p) {
  if (!p.active) return 1;
  return fadeAxis(Math.abs(nx), p.fadeX0, p.fadeMin) * fadeAxis(Math.abs(ny), p.fadeY0, p.fadeMin);
}

function fadeAxis(s, a, min) {
  const t = Math.min(1, Math.max(0, (s - a) / (1 - a)));
  return 1 + (min - 1) * t * t * (3 - 2 * t);   // mix(1, min, smoothstep(a, 1, s))
}

/** Screen radius (tan units) of a ray at angle theta */
function radiusOf(theta, kappa) {
  return kappa < KAPPA_EPS ? theta : Math.tan(kappa * theta) / kappa;
}

/**
 * Rectilinear picture point (tan units) -> where it shows on the curved screen (tan units): out { x, y }. The identity
 * when p.active is false. Pure, no allocation.
 */
export function lensForward(X, Y, p, out) {
  const R = Math.sqrt(X * X + Y * Y);
  if (!p.active || R < R_EPS) { out.x = X; out.y = Y; return out; }
  const f = radiusOf(Math.atan(R), p.kappa) / R;
  out.x = X * f;
  out.y = Y * f;
  return out;
}

/**
 * Curved screen point (tan units) -> the rectilinear picture point it shows (tan units): out { x, y }. The JS twin of
 * the shader's lensInverse (LENS_FRAGMENT); the identity when p.active is false. A ray beyond p.maxTheta is held there
 * (far outside the picture -> dark in the pass).
 */
export function lensInverse(u, v, p, out) {
  const r = Math.sqrt(u * u + v * v);
  if (!p.active || r < R_EPS) { out.x = u; out.y = v; return out; }
  const theta = Math.min(p.kappa < KAPPA_EPS ? r : Math.atan(p.kappa * r) / p.kappa, p.maxTheta);
  const f = Math.tan(theta) / r;
  out.x = u * f;
  out.y = v * f;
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
uniform vec2 uLens;   // kappa, maxTheta
uniform vec3 uFade;   // vignette start x, y (screen fraction), brightness at the edge (lensFade)
uniform vec2 uTan;    // tanH, tanV
varying vec2 vNdc;

vec2 lensInverse(vec2 o) {
  float r = length(o);
  if (r < 1e-9) return o;
  float kappa = uLens.x;
  float theta = min(kappa < 1e-4 ? r : atan(kappa * r) / kappa, uLens.y);
  return o * (tan(theta) / r);
}

void main() {
  vec2 src = lensInverse(vNdc * uTan);
  vec2 uv = src / uTan * 0.5 + 0.5;
  // [C73] beyond today's view (the edge would show more): the border pixels stretched outward (clamped, nothing new)
  // under a wide screen-space vignette; mirrors lensFade
  vec2 sAbs = abs(vNdc);
  float fade = mix(1.0, uFade.z, smoothstep(uFade.x, 1.0, sAbs.x)) * mix(1.0, uFade.z, smoothstep(uFade.y, 1.0, sAbs.y));
#ifdef LENS_DEBUG_UV
  gl_FragColor = vec4(uv, fade, 1.0);   // dev/lens-test.html: the sampled point and the vignette instead of the colour
#else
  gl_FragColor = texture2D(tMap, clamp(uv, 0.0, 1.0));
  gl_FragColor.rgb *= fade;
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
        uLens: { value: new THREE.Vector2(1, cfg.maxThetaRad) },   // set by #update
        uFade: { value: new THREE.Vector3(FADE_START_MAX, FADE_START_MAX, 1) },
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
    this.material.uniforms.uLens.value.set(p.kappa, p.maxTheta);
    this.material.uniforms.uFade.value.set(p.fadeX0, p.fadeY0, p.fadeMin);   // [C73] vignette (lensFade)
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
