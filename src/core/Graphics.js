// Steel Men – graphics quality (full / medium / reduced). Reduced = lower render resolution (pixel ratio downscale)
// and cheaper, smaller shadows. Presets are in config.js (GRAPHICS).
// Also the building quality level (procedural buildings, BUILDING_LOD): the setting `buildingDetail` high / medium /
// low / auto → effective level; `auto` follows the measured frame time. Visual only, the simulation never reads it.
// [GFX1] One graphics setting for every renderer and animation of the game (main renderer, cutscenes, previews, effects):
// render resolution cap (maxRenderResolution), FPS cap (frame gate), MSAA (rendererOptions) and effect density (effectScale).
// API and examples: docs/notes/gfx1-core.md. Nothing here allocates per frame; the simulation never reads any of it.
import * as THREE from 'three';
import { GRAPHICS, BUILDING_LOD } from '../config.js';
import { onSettingsChange, getGraphicsOptions } from './Profile.js';

// ---------------------------------------------------------------- [GFX1] render settings (cached for the frame loop)

/** The render-side options in effect, one live object updated in place (read-only for callers; see getRenderSettings) */
const render = {
  pixelRatioCap: GRAPHICS.presets.full.pixelRatioCap,
  pixelRatioScale: GRAPHICS.presets.full.pixelRatioScale,
  maxRenderResolution: GRAPHICS.presets.full.maxRenderResolution,
  fpsCap: GRAPHICS.presets.full.fpsCap,
  antialias: GRAPHICS.presets.full.antialias,
  effectDensity: GRAPHICS.presets.full.effectDensity,
  shadows: GRAPHICS.presets.full.shadows,
  shadowMapSize: GRAPHICS.presets.full.shadowMapSize,
  shadowType: GRAPHICS.presets.full.shadowType,
  maxRenderPixels: 0,   // derived: pixel count of maxRenderResolution (GRAPHICS.renderResolutions)
  frameIntervalMs: 0,   // derived: ms between drawn frames under the FPS cap, 0 = no cap
  effectScale: 1,       // derived: GRAPHICS.effectDensityScale[effectDensity]
  ready: false,
};
// option keys mirrored into `render`; a change of any of them notifies onGraphicsChange (building keys have their own listener)
const RENDER_KEYS = ['pixelRatioCap', 'pixelRatioScale', 'maxRenderResolution', 'fpsCap', 'antialias', 'effectDensity',
  'shadows', 'shadowMapSize', 'shadowType'];
const renderListeners = new Set();
// antialias of the first renderer created through rendererOptions (the main renderer at page load): the option value and
// whether the size rule switched it off. null until then. Read by the Settings screen (hint "applies after reload").
const antialiasState = { option: null, effective: null, autoOff: false };
const tmpSize = new THREE.Vector2();

function readRenderOptions(opts) {
  let changed = false;
  for (const k of RENDER_KEYS) {
    if (render[k] !== opts[k]) { render[k] = opts[k]; changed = true; }
  }
  const res = GRAPHICS.renderResolutions[render.maxRenderResolution] ?? GRAPHICS.renderResolutions[GRAPHICS.presets.full.maxRenderResolution];
  render.maxRenderPixels = res[0] * res[1];
  render.frameIntervalMs = render.fpsCap > 0 ? GRAPHICS.frameGate.msPerSecond / render.fpsCap : 0;
  render.effectScale = GRAPHICS.effectDensityScale[render.effectDensity] ?? 1;
  return changed;
}

function ensureRender() {
  if (render.ready) return;
  readRenderOptions(getGraphicsOptions());
  render.ready = true;
  onSettingsChange((s) => {   // live change, no reload (antialias only for renderers created later)
    if (!readRenderOptions(getGraphicsOptions(s.graphics))) return;
    for (const fn of renderListeners) fn(render);
  });
}

/**
 * Render options in effect: { pixelRatioCap, pixelRatioScale, maxRenderResolution, fpsCap, antialias, effectDensity, shadows,
 * shadowMapSize, shadowType, frameIntervalMs, effectScale }. One live object (updated in place), read-only for callers.
 */
export function getRenderSettings() {
  ensureRender();
  return render;
}

/**
 * Calls fn(renderSettings) whenever a render option changes (resolution, FPS cap, antialias, effect density, shadows);
 * returns unsubscribe. Not for the building options (onBuildingQualityChange). Call the unsubscribe in dispose().
 */
export function onGraphicsChange(fn) {
  ensureRender();
  renderListeners.add(fn);
  return () => renderListeners.delete(fn);
}

/**
 * Pixel ratio for a canvas of cssW × cssH CSS px: min(device ratio, pixelRatioCap) × pixelRatioScale (not below
 * GRAPHICS.minPixelRatio), then capped so the drawing buffer stays within the pixel count of maxRenderResolution; never below
 * GRAPHICS.absoluteMinPixelRatio. No allocation.
 */
export function renderPixelRatio(cssW, cssH) {
  ensureRender();
  const device = window.devicePixelRatio || 1;
  const scaled = Math.max(GRAPHICS.minPixelRatio, Math.min(device, render.pixelRatioCap) * render.pixelRatioScale);
  const area = cssW * cssH;
  const capped = area > 0 ? Math.min(scaled, Math.sqrt(render.maxRenderPixels / area)) : scaled;
  return Math.max(GRAPHICS.absoluteMinPixelRatio, capped);
}

/**
 * Sizes a WebGLRenderer to cssW × cssH CSS px at renderPixelRatio: one drawing-buffer reallocation, none when nothing
 * changed. updateStyle = false leaves the canvas CSS size alone (canvas sized by a stylesheet). Returns the pixel ratio.
 */
export function applyRendererSize(renderer, cssW, cssH, updateStyle = true) {
  const w = Math.max(1, cssW), h = Math.max(1, cssH);
  const ratio = renderPixelRatio(w, h);
  renderer.getSize(tmpSize);
  if (renderer.getPixelRatio() === ratio && tmpSize.x === w && tmpSize.y === h) return ratio;
  renderer.setDrawingBufferSize(w, h, ratio);
  if (updateStyle) {
    renderer.domElement.style.width = `${w}px`;
    renderer.domElement.style.height = `${h}px`;
  }
  return ratio;
}

/**
 * Keeps a renderer sized to `element` (null = the window) on window resize and on a graphics change; returns dispose
 * (removes both listeners). onResize(cssW, cssH) is optional (camera aspect etc.), called after the renderer was sized.
 */
export function followGraphics(renderer, element = null, onResize = null) {
  const apply = () => {
    const w = element ? element.clientWidth : window.innerWidth;
    const h = element ? element.clientHeight : window.innerHeight;
    applyRendererSize(renderer, w, h);
    onResize?.(w, h);
  };
  window.addEventListener('resize', apply);
  const off = onGraphicsChange(apply);
  apply();
  return () => { window.removeEventListener('resize', apply); off(); };
}

/**
 * Parameters for `new THREE.WebGLRenderer(...)`: antialias from the setting, switched off when the buffer for a cssW × cssH
 * canvas is already dense or large (GRAPHICS.antialiasAuto), and GRAPHICS.powerPreference. `extra` is merged last (alpha,
 * preserveDrawingBuffer… – or an explicit antialias that must not follow the setting). Creation time only (allocates).
 */
export function rendererOptions(extra = null, cssW = window.innerWidth, cssH = window.innerHeight) {
  ensureRender();
  const ratio = renderPixelRatio(cssW, cssH);
  const mpx = cssW * cssH * ratio * ratio / GRAPHICS.pixelsPerMpx;
  const A = GRAPHICS.antialiasAuto;
  const autoOff = render.antialias && (ratio >= A.maxPixelRatio || mpx >= A.maxMpx);
  const antialias = render.antialias && !autoOff;
  if (antialiasState.option === null) {
    antialiasState.option = render.antialias;
    antialiasState.effective = antialias;
    antialiasState.autoOff = autoOff;
  }
  return { antialias, powerPreference: GRAPHICS.powerPreference, ...extra };
}

/**
 * Antialias of the main renderer (the first one created through rendererOptions): { option, effective, autoOff };
 * option = null before it exists. A changed setting applies to it only after a reload.
 */
export const getAntialiasState = () => antialiasState;

/** Effect density multiplier (1 / 0.5 / 0.2 by default, GRAPHICS.effectDensityScale): scale particle, star, debris… counts */
export function effectScale() {
  ensureRender();
  return render.effectScale;
}

/** Count n scaled by the effect density, rounded, at least `min` (keep min ≥ 1 where an effect must stay visible) */
export function effectCount(n, min = 0) {
  ensureRender();
  return Math.max(min, Math.round(n * render.effectScale));
}

/**
 * FPS cap for one requestAnimationFrame / setAnimationLoop loop. Each loop owns its gate (createFrameGate); the main
 * game loop uses `frameGate`. shouldRender(now) – now = the rAF timestamp or performance.now() – says whether to draw
 * this frame; on true, `dt` holds the seconds since the previously drawn frame (0 on the first; not clamped – clamp it
 * yourself after a hidden tab). The long-run rate never exceeds fpsCap; 0 = every frame. Reads the cap live, no allocation.
 */
export class FrameGate {
  constructor() { this.reset(); }

  shouldRender(now) {
    ensureRender();
    const interval = render.frameIntervalMs;
    if (interval > 0) {
      if (this.started && now < this.next - GRAPHICS.frameGate.toleranceMs) return false;
      // advance by whole intervals (keeps the average at the cap); after a stall or a cap change start over from now
      this.next = this.started && now - this.next <= interval ? this.next + interval : now + interval;
    }
    this.dt = this.started ? (now - this.last) / GRAPHICS.frameGate.msPerSecond : 0;
    this.last = now;
    this.started = true;
    return true;
  }

  /** Forget the timing (call when the loop starts again after a pause) */
  reset() { this.started = false; this.next = 0; this.last = 0; this.dt = 0; }
}

/** A new gate for a loop of its own (cutscene, preview, loading animation) */
export const createFrameGate = () => new FrameGate();

/** The main game loop's gate (main.js only – any other loop creates its own, two loops must never share one) */
export const frameGate = new FrameGate();

/** Shorthand for frameGate.shouldRender(now) (main game loop) */
export const shouldRenderFrame = (now) => frameGate.shouldRender(now);

// ---------------------------------------------------------------- building quality level

const MS_PER_SECOND = 1000;
const quality = {
  detail: 'high',        // setting: high | medium | low | auto
  shadows: true,         // setting buildingShadows
  animations: 'full',    // setting buildingAnimations: full | near | off
  autoLevel: 'high',     // level the auto mode has reached
  ema: 0, slowTime: 0, fastTime: 0, lastMs: 0,
  ready: false,
};
const qualityListeners = new Set();

const levelNow = () => (quality.detail === 'auto' ? quality.autoLevel : quality.detail);
const notifyQuality = () => { refreshCurrent(); for (const fn of qualityListeners) fn(current); };

// The effective quality object handed out by getBuildingQuality (one object, updated in place – no allocation per call)
const current = { level: 'high', full: 0, mid: 0, textureSize: 0, shadows: true, auto: false };
function refreshCurrent() {
  const level = levelNow();
  const q = BUILDING_LOD.quality[level];
  current.level = level;
  current.full = q.full * BUILDING_LOD.animations[quality.animations];
  current.mid = q.mid;
  current.textureSize = q.textureSize;
  current.shadows = quality.shadows;
  current.auto = quality.detail === 'auto';
}

let clockSeconds = 0;   // real time of the last rendered frame, see getRenderClock

function readBuildingOptions(opts) {
  const detail = BUILDING_LOD.order.includes(opts.buildingDetail) || opts.buildingDetail === 'auto' ? opts.buildingDetail : 'high';
  const shadows = opts.buildingShadows !== false;
  const animations = Object.hasOwn(BUILDING_LOD.animations, opts.buildingAnimations) ? opts.buildingAnimations : 'full';
  const before = JSON.stringify([levelNow(), quality.shadows, quality.animations]);
  if (detail !== quality.detail) { quality.autoLevel = 'high'; quality.ema = 0; quality.slowTime = 0; quality.fastTime = 0; quality.lastMs = 0; }
  quality.detail = detail;
  quality.shadows = shadows;
  quality.animations = animations;
  refreshCurrent();
  quality.ready = true;
  if (JSON.stringify([levelNow(), quality.shadows, quality.animations]) !== before) notifyQuality();
}

function ensureQuality() {
  if (quality.ready) return;
  readBuildingOptions(getGraphicsOptions());
  onSettingsChange((s) => readBuildingOptions(getGraphicsOptions(s.graphics)));   // live change, no reload
}

/**
 * Effective building quality now: { level: 'high'|'medium'|'low', full, mid, textureSize, shadows, auto } – `full` = LOD0
 * range (already scaled by buildingAnimations), `mid` = LOD1 range. One live object, read-only for callers.
 */
export function getBuildingQuality() {
  ensureQuality();
  return current;
}

/**
 * Real time (s) of the last rendered frame, written by noteRenderFrame (render side). Visual animations that follow a
 * shared clock (sun tracking) read it; the simulation never does. 0 until the first frame was rendered.
 */
export const getRenderClock = () => clockSeconds;

/** Calls fn(buildingQuality) whenever the effective level or the building shadow flag changes; returns unsubscribe */
export function onBuildingQualityChange(fn) {
  ensureQuality();
  qualityListeners.add(fn);
  return () => qualityListeners.delete(fn);
}

/**
 * Called once per rendered frame by the building batcher (render side – the only place that reads the real clock).
 * In `auto` mode it keeps an EMA of the frame time and moves the level one step down / up after a few seconds
 * (BUILDING_LOD.auto); otherwise it does nothing.
 */
export function noteRenderFrame() {
  ensureQuality();
  const now = performance.now();
  clockSeconds = now / MS_PER_SECOND;
  if (quality.detail !== 'auto') { quality.lastMs = 0; return; }
  const A = BUILDING_LOD.auto;
  const last = quality.lastMs;
  quality.lastMs = now;
  if (!last || now - last > A.maxFrameMs) return;   // first sample / hidden tab / loading stall: not a measurement
  const ms = now - last;
  quality.ema = quality.ema ? quality.ema + (ms - quality.ema) * A.smoothing : ms;
  const dt = ms / MS_PER_SECOND;
  // [GFX1] under an FPS cap the frame time cannot drop below the cap interval: thresholds grow with it
  const capMs = getRenderSettings().frameIntervalMs;
  const degradeMs = Math.max(A.degradeMs, capMs * GRAPHICS.fpsCapLod.degradeFactor);
  const upgradeMs = Math.max(A.upgradeMs, capMs * GRAPHICS.fpsCapLod.upgradeFactor);
  quality.slowTime = quality.ema > degradeMs ? quality.slowTime + dt : 0;
  quality.fastTime = quality.ema < upgradeMs ? quality.fastTime + dt : 0;
  const order = BUILDING_LOD.order;
  const i = order.indexOf(quality.autoLevel);
  if (quality.slowTime >= A.degradeSeconds && i < order.length - 1) quality.autoLevel = order[i + 1];
  else if (quality.fastTime >= A.upgradeSeconds && i > 0) quality.autoLevel = order[i - 1];
  else return;
  quality.slowTime = 0; quality.fastTime = 0; quality.ema = 0;   // measure again at the new level
  notifyQuality();
}

/** Shadow options (shadows, shadowMapSize, shadowType) to the renderer and the scene's shadow-casting lights;
 *  recompiles every material – call only when one of them changed */
function applyShadows(renderer, scene, p) {
  renderer.shadowMap.enabled = p.shadows;
  renderer.shadowMap.type = THREE[p.shadowType] ?? THREE.PCFSoftShadowMap;
  scene.traverse((o) => {
    if (!o.isLight || !o.castShadow || !o.shadow) return;
    if (o.shadow.mapSize.x !== p.shadowMapSize) {
      o.shadow.mapSize.set(p.shadowMapSize, p.shadowMapSize);
      o.shadow.map?.dispose();
      o.shadow.map = null;
    }
  });
  // Materials must recompile when the shadow type changes
  scene.traverse((o) => { if (o.material) [].concat(o.material).forEach((m) => { m.needsUpdate = true; }); });
  renderer.shadowMap.needsUpdate = true;
}

/** Applies the graphics options (Advanced values: Full / Reduced / Custom) to the renderer and the scene's shadow-casting
 *  lights: size (resolution cap) + shadows */
export function applyGraphics(renderer, scene, opts = getGraphicsOptions()) {
  const el = renderer.domElement.parentElement;
  if (el) applyRendererSize(renderer, el.clientWidth, el.clientHeight);
  applyShadows(renderer, scene, opts);
}

/** Main renderer: applies the saved quality now and re-applies it whenever the graphics setting changes – the size on
 *  every render change, the shadows (material recompile) only when a shadow option changed. Lives with the page. */
export function initGraphics(renderer, scene) {
  const shadowKey = (o) => `${o.shadows}|${o.shadowMapSize}|${o.shadowType}`;
  ensureRender();
  ensureQuality();
  let lastShadows = shadowKey(render);
  applyGraphics(renderer, scene, render);
  onGraphicsChange(() => {
    const el = renderer.domElement.parentElement;
    if (el) applyRendererSize(renderer, el.clientWidth, el.clientHeight);
    const key = shadowKey(render);
    if (key === lastShadows) return;
    lastShadows = key;
    applyShadows(renderer, scene, render);
  });
}
