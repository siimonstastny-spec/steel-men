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
// kappa, R = tan theta.
//
// [C103] Overscan: the world target is NOT drawn with the camera's projection but with a wider one, srcTanH x srcTanV
// (tan units, lensParams: the screen corner's lensInverse x (1 + overscanMargin); the mapping is radial, so the corner
// is the farthest point on both axes). Every screen pixel incl. the corners then samples inside the rendered picture:
// the edges show the real world bent by the curve, no clamped smear (C73 stretched the border pixels there, which swam in
// motion). The shader reads uv = src / srcTan * 0.5 + 0.5 (clamp only as a guard). The HUD keeps the camera's own tan
// units (mapNdc / mapTan): only the world pass sees the wider projection (begin / end swap the camera's matrices).
// The target's size = drawing buffer x srcTan / tan per axis (the centre keeps today's pixel density), capped per graphics
// tier (lensTargetSize, LENS.overscanByDensity). A faint glass vignette is optional (LENS.vignetteMin, lensFade).

import * as THREE from 'three';
import { LENS } from '../config.js';   // [C64] src/config/lens.js

const DEG_TO_RAD = Math.PI / 180;
const KAPPA_EPS = 1e-4;                // below this kappa the equidistant limit r = theta is used (no 0 / 0)
const R_EPS = 1e-9;                    // radius treated as the centre
const FADE_START_MAX = 0.999;          // vignette start (screen fraction) kept below the edge (smoothstep needs a < b)
const INITIAL_FOV_DEG = 70;           // [C103 review] placeholder view until the first setView (any fov; ArenaView sets the camera's)
const _e = { x: 0, y: 0 };

/**
 * Lens parameters for a strength 0..1 and the camera's vertical fov / aspect, written into `out` (no allocation):
 * { active, kappa, kappaWanted, bendReduced, tanH, tanV, maxTheta, srcTanH, srcTanV, edgeX, edgeY, fadeX0, fadeY0,
 * fadeMin }. kappa = the effective bend (kappaWanted = from the strength; [C103 review 2] raised when the source range
 * would exceed LENS.maxSrcTanRatio, bendReduced true).
 * srcTanH / srcTanV = [C103] half extent (tan units) of the world target's wider projection (= tanH / tanV when off);
 * edgeX / edgeY = where the camera's own view edge shows on the screen (fraction of the half width / height, <= 1);
 * fadeX0 / fadeY0 = where the glass vignette starts (same units); fadeMin = its brightness at the screen's edge.
 */
export function lensParams(strength, fovDeg, aspect, cfg = LENS, out = {}) {
  const k = Number.isFinite(strength) ? Math.min(1, Math.max(0, strength)) : 0;
  out.active = k >= cfg.offBelow;
  out.kappa = out.active ? 1 - k * cfg.bendMax : 1;
  out.kappaWanted = out.kappa;
  out.maxTheta = cfg.maxThetaRad;
  out.tanV = Math.tan((fovDeg * DEG_TO_RAD) / 2);
  out.tanH = out.tanV * aspect;
  out.bendReduced = false;
  if (out.active) {
    sourceRange(out, cfg);
    // [C103 review 2] guard against near-180 degree projections (coordinator 2026-12-13): when the source would exceed
    // tan x maxSrcTanRatio on an axis, the EFFECTIVE bend is reduced (kappa raised towards 1) until it just fits, so
    // every pixel still samples the real picture (no clamped smear), only less curved. Bisection over kappa (the range
    // shrinks monotonically as kappa grows; kappa 1 = rectilinear, range 1 + margin < the cap): only here, i.e. on a
    // strength / fov / aspect change, never per frame; no allocation. HUD and shader read this same out.kappa.
    if (exceedsCap(out, cfg)) {
      let lo = out.kappa, hi = 1;
      for (let i = 0; i < cfg.bendSearchIterations; i++) {
        out.kappa = (lo + hi) / 2;
        sourceRange(out, cfg);
        if (exceedsCap(out, cfg)) lo = out.kappa; else hi = out.kappa;
      }
      out.kappa = hi;   // the fitting side
      sourceRange(out, cfg);
      out.bendReduced = true;
    }
  } else {
    out.srcTanH = out.tanH;
    out.srcTanV = out.tanV;
  }
  out.edgeX = lensForward(out.tanH, 0, out, _e).x / out.tanH;
  out.edgeY = lensForward(0, out.tanV, out, _e).y / out.tanV;
  out.fadeMin = cfg.vignetteMin;
  out.fadeX0 = Math.min(FADE_START_MAX, cfg.vignetteStart);
  out.fadeY0 = out.fadeX0;
  return out;
}

/**
 * [C103] Source range (srcTanH / srcTanV, with the margin) for p's current kappa: the farthest point the screen samples
 * per axis. The inverse is radial, x = u x f(r) with f = tan(theta) / r growing with r, so the corner decides; only past
 * the maxTheta guard f falls again (the corner of an extreme config, e.g. the test's equidistant one), then the point of
 * the screen edge at the guard's radius wins. No allocation.
 */
function sourceRange(p, cfg) {
  const rc = Math.sqrt(p.tanH * p.tanH + p.tanV * p.tanV);
  const kt = p.kappa * p.maxTheta;
  const rGuard = p.kappa < KAPPA_EPS ? p.maxTheta : (kt < Math.PI / 2 ? Math.tan(kt) / p.kappa : Infinity);
  const rh = Math.min(rc, Math.max(p.tanH, rGuard));
  const rv = Math.min(rc, Math.max(p.tanV, rGuard));
  p.srcTanH = lensInverse(p.tanH, Math.sqrt(Math.max(0, rh * rh - p.tanH * p.tanH)), p, _e).x * (1 + cfg.overscanMargin);
  p.srcTanV = lensInverse(Math.sqrt(Math.max(0, rv * rv - p.tanV * p.tanV)), p.tanV, p, _e).y * (1 + cfg.overscanMargin);
}

/** [C103 review 2] The source range is over tan x maxSrcTanRatio on an axis */
function exceedsCap(p, cfg) {
  return p.srcTanH > p.tanH * cfg.maxSrcTanRatio || p.srcTanV > p.tanV * cfg.maxSrcTanRatio;
}

/**
 * [C103] World target size for the lens parameters p and a drawing buffer of bufW x bufH px, written into `out` (no
 * allocation): { w, h, scale } (px; scale = the target's centre pixel density relative to the screen's, 1 = today's, < 1
 * = capped by the tier). Ideal: bufW x srcTanH / tanH, bufH x srcTanV / tanV; then uniformly scaled down to the tier's caps
 * (LENS.overscanByDensity[density]: maxBufferFactor x buffer pixels, maxRenderFactor x maxRenderPixels when > 0) and to
 * maxSide (GPU texture limit; 0 = none). Off: the buffer size.
 */
export function lensTargetSize(p, bufW, bufH, density, maxRenderPixels, maxSide, cfg = LENS, out = {}) {
  const w0 = Math.max(1, bufW), h0 = Math.max(1, bufH);
  if (!p.active) { out.w = w0; out.h = h0; out.scale = 1; return out; }
  const tier = cfg.overscanByDensity[density] ?? cfg.overscanByDensity[cfg.overscanDefaultDensity];
  const iw = w0 * (p.srcTanH / p.tanH), ih = h0 * (p.srcTanV / p.tanV);
  let maxPx = w0 * h0 * tier.maxBufferFactor;
  if (maxRenderPixels > 0) maxPx = Math.min(maxPx, maxRenderPixels * tier.maxRenderFactor);
  let s = Math.min(1, Math.sqrt(maxPx / (iw * ih)));
  if (maxSide > 0) s = Math.min(s, maxSide / iw, maxSide / ih);
  out.w = Math.max(1, Math.floor(iw * s));
  out.h = Math.max(1, Math.floor(ih * s));
  out.scale = s;
  return out;
}

/**
 * [C73] Vignette brightness at a screen point (NDC, -1..1): the JS twin of the shader's fade (lens test). 1 = untouched.
 * [C103] Now only the faint glass vignette (LENS.vignetteStart / vignetteMin), the edges show the real world.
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
uniform vec2 uTan;    // tanH, tanV (the screen in the camera's tan units)
uniform vec2 uSrc;    // [C103] srcTanH, srcTanV (the world target's wider projection)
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
  vec2 uv = src / uSrc * 0.5 + 0.5;   // [C103] inside 0..1 for every screen pixel (overscan); clamp below = guard only
  // [C103] faint glass vignette (mirrors lensFade)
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
   * @param {THREE.WebGLRenderer} renderer  the main renderer ([C103] its drawing buffer x the overscan = the target size)
   * @param {object} [cfg]  LENS
   * @param {{ debugUv?: boolean, renderSettings?: { effectDensity: string, maxRenderPixels: number } | null }} [opts]
   *   debugUv: the pass writes the sampled uv instead of the colour (lens test only); renderSettings: [C103] the live render
   *   settings of Graphics.js (getRenderSettings(), read only: the tier and maxRenderPixels cap the target), null = the
   *   LENS.overscanDefaultDensity tier without a maxRenderResolution cap
   */
  constructor(renderer, cfg = LENS, { debugUv = false, renderSettings = null } = {}) {
    this.renderer = renderer;
    this.cfg = cfg;
    this.renderSettings = renderSettings;
    this.params = lensParams(0, INITIAL_FOV_DEG, 1, cfg, {});
    this.strength = 0;
    this.fovDeg = INITIAL_FOV_DEG;
    this.aspect = 1;
    this.target = null;
    // [C103] target size (lensTargetSize) and what it was computed from: recomputed only when one of them changes
    this.size = { w: 1, h: 1, scale: 1 };
    this.sizeBufW = -1;
    this.sizeBufH = -1;
    this.sizeDensity = '';
    this.sizeMaxPixels = -1;
    this.sizeDirty = true;
    // [C103] the overscan projection (for the camera's near / far) and the camera's own matrices kept during the pass
    this.projMatrix = new THREE.Matrix4();
    this.projMatrixInverse = new THREE.Matrix4();
    this.projNear = -1;
    this.projFar = -1;
    this.projDirty = true;
    this.savedProj = new THREE.Matrix4();
    this.savedProjInverse = new THREE.Matrix4();
    this.swapped = null;   // the camera whose matrices are swapped between begin and end
    this.cullCam = new THREE.PerspectiveCamera();   // cullCamera(): the camera's pose with the overscan projection
    this.cullCam.matrixAutoUpdate = false;
    this.cullCam.matrixWorldAutoUpdate = false;
    const gl = renderer.getContext();
    const caps = renderer.capabilities;
    this.maxSide = Math.min(caps.maxTextureSize || 0, gl.getParameter?.(gl.MAX_RENDERBUFFER_SIZE) || caps.maxTextureSize || 0);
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
        uSrc: { value: new THREE.Vector2(1, 1) },   // [C103]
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
    this.material.uniforms.uSrc.value.set(p.srcTanH, p.srcTanV);   // [C103] overscan range
    this.sizeDirty = true;
    this.projDirty = true;
  }

  /**
   * [C103] The target size for the drawing buffer bufW x bufH (this.size { w, h, scale }); recomputed only when the
   * buffer, the lens parameters or the graphics tier / maxRenderResolution changed. No allocation.
   */
  updateSize(bufW, bufH) {
    const rs = this.renderSettings;
    const density = rs ? rs.effectDensity : this.cfg.overscanDefaultDensity;
    const maxPixels = rs ? rs.maxRenderPixels : 0;
    if (!this.sizeDirty && bufW === this.sizeBufW && bufH === this.sizeBufH && density === this.sizeDensity
      && maxPixels === this.sizeMaxPixels) return this.size;
    this.sizeDirty = false;
    this.sizeBufW = bufW;
    this.sizeBufH = bufH;
    this.sizeDensity = density;
    this.sizeMaxPixels = maxPixels;
    return lensTargetSize(this.params, bufW, bufH, density, maxPixels, this.maxSide, this.cfg, this.size);
  }

  /** [C103] The overscan projection matrix (and inverse) for the camera's near / far: rebuilt only on a change */
  #updateProjection(camera) {
    if (!this.projDirty && camera.near === this.projNear && camera.far === this.projFar) return;
    this.projDirty = false;
    this.projNear = camera.near;
    this.projFar = camera.far;
    const p = this.params;
    const n = camera.near;
    this.projMatrix.makePerspective(-n * p.srcTanH, n * p.srcTanH, n * p.srcTanV, -n * p.srcTanV, n, camera.far);
    this.projMatrixInverse.copy(this.projMatrix).invert();
  }

  /**
   * [C103] A camera for view-side culling (e.g. MonstersView's frustum test) that sees what the curved screen shows:
   * the camera itself when the lens is off, else an internal camera with its pose (matrixWorld / matrixWorldInverse,
   * position) and the overscan projection. Copies, no allocation; valid until the next call.
   */
  cullCamera(camera) {
    if (!this.params.active) return camera;
    this.setView(camera.fov, camera.aspect);
    this.#updateProjection(camera);
    const c = this.cullCam;
    c.position.copy(camera.position);
    c.quaternion.copy(camera.quaternion);
    c.matrix.copy(camera.matrix);
    c.matrixWorld.copy(camera.matrixWorld);
    c.matrixWorldInverse.copy(camera.matrixWorldInverse);
    c.near = camera.near;
    c.far = camera.far;
    c.fov = camera.fov;
    c.aspect = camera.aspect;
    c.projectionMatrix.copy(this.projMatrix);
    c.projectionMatrixInverse.copy(this.projMatrixInverse);
    return c;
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
   * Starts the world pass: the target (created / resized as needed: [C103] the drawing buffer x the overscan,
   * lensTargetSize) is bound and cleared, and [C103] the camera gets the wider overscan projection (its own matrices
   * are kept and put back by end(camera)). Draw the world with that camera, then end(camera). camera = null: no swap
   * (the caller's own projection; lens test).
   */
  begin(camera = null) {
    const r = this.renderer;
    this.#restoreCamera();   // [C103 review] a pass that threw before end(): its camera gets its own matrices back first
    r.getDrawingBufferSize(_size);
    if (camera) this.setView(camera.fov, camera.aspect);   // [C103] a fov change without a resize (on foot)
    const s = this.updateSize(Math.max(1, _size.x), Math.max(1, _size.y));
    const w = s.w, h = s.h;
    if (camera) {
      this.#updateProjection(camera);
      this.savedProj.copy(camera.projectionMatrix);
      this.savedProjInverse.copy(camera.projectionMatrixInverse);
      camera.projectionMatrix.copy(this.projMatrix);
      camera.projectionMatrixInverse.copy(this.projMatrixInverse);
      this.swapped = camera;
    }
    if (!this.target) {
      this.target = new THREE.WebGLRenderTarget(w, h, {
        // [C68] stencil: BunkerView cuts the terrain open over the sunken bunker floor / ramps
        samples: this.samples, depthBuffer: true, stencilBuffer: true, generateMipmaps: false,
        minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, type: THREE.UnsignedByteType,
      });
      this.target.texture.colorSpace = this.colorSpace;
      this.material.uniforms.tMap.value = this.target.texture;
    } else if (this.#needsResize(w, h)) {
      this.target.setSize(w, h);
    }
    r.setRenderTarget(this.target);
    r.clear();
  }

  /**
   * Back to the screen and the curved picture drawn over all of it (no depth: draw the straight layers after it).
   * [C103] The camera swapped by begin gets its own projection back.
   */
  end() {
    const r = this.renderer;
    this.#restoreCamera();
    r.setRenderTarget(null);
    r.render(this.scene, this.camera);
  }

  /** [C103] The camera swapped by begin gets its own projection back (nothing when none is swapped) */
  #restoreCamera() {
    const cam = this.swapped;
    if (!cam) return;
    cam.projectionMatrix.copy(this.savedProj);
    cam.projectionMatrixInverse.copy(this.savedProjInverse);
    this.swapped = null;
  }

  /**
   * [C103 review] Resize hysteresis (LENS.resizeTolerance): a wanted size above the target's on either axis = grow at
   * once; below (1 - tolerance) x it on either axis = shrink; else the target stays (only a slightly different density).
   */
  #needsResize(w, h) {
    const tw = this.target.width, th = this.target.height;
    if (w > tw || h > th) return true;
    const keep = 1 - this.cfg.resizeTolerance;
    return w < tw * keep || h < th * keep;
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
