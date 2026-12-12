// STEEL MEN: Crew - graphics quality (full / medium / reduced), cut down from the RTS Graphics.js (no buildings, no benchmark).
// One graphics setting for every renderer of the game: render resolution cap (maxRenderResolution), FPS cap (frame gate),
// MSAA (rendererOptions), effect density (effectScale) and shadows. Presets and numbers: GRAPHICS in src/config/graphics.js.
// main.js creates the renderer through rendererOptions() / followGraphics() and hands it to the arena.
// Visual only: nothing here allocates per frame and the simulation never reads any of it.
// Automatic graphics (device detection, first-run preset, dynamic resolution) are in GraphicsAuto.js.
import * as THREE from 'three';
import { GRAPHICS } from '../config.js';
import {
  onSettingsChange, getGraphicsOptions, graphicsPresetOptions, updateSettings, isGraphicsFirstRun, finishGraphicsFirstRun,
} from './Profile.js';
import { getDisplayInfo, presetForDevice, ResolutionGovernor } from './GraphicsAuto.js';

export { getDisplayInfo } from './GraphicsAuto.js';   // console / Settings screen

// ---------------------------------------------------------------- render settings (cached for the frame loop)

/** The render-side options in effect, one live object updated in place (read-only for callers; see getRenderSettings) */
const render = {
  pixelRatioCap: GRAPHICS.presets.full.pixelRatioCap,
  pixelRatioScale: GRAPHICS.presets.full.pixelRatioScale,
  maxRenderResolution: GRAPHICS.presets.full.maxRenderResolution,
  fpsCap: GRAPHICS.presets.full.fpsCap,
  dynamicResolution: GRAPHICS.presets.full.dynamicResolution,
  antialias: GRAPHICS.presets.full.antialias,
  effectDensity: GRAPHICS.presets.full.effectDensity,
  shadows: GRAPHICS.presets.full.shadows,
  shadowMapSize: GRAPHICS.presets.full.shadowMapSize,
  shadowType: GRAPHICS.presets.full.shadowType,
  maxRenderPixels: 0,   // derived: pixel count of maxRenderResolution (GRAPHICS.renderResolutions)
  frameIntervalMs: 0,   // derived: ms between drawn frames under the FPS cap, 0 = no cap (Unlimited)
  resolutionScale: 1,   // derived: dynamic resolution multiplier of the current step (1 = full), see renderPixelRatio
  effectScale: 1,       // derived: GRAPHICS.effectDensityScale[effectDensity]
  ready: false,
};
// option keys mirrored into `render`; a change of any of them notifies onGraphicsChange
const RENDER_KEYS = ['pixelRatioCap', 'pixelRatioScale', 'maxRenderResolution', 'fpsCap', 'dynamicResolution', 'antialias',
  'effectDensity', 'shadows', 'shadowMapSize', 'shadowType'];
const renderListeners = new Set();
// antialias of the first renderer created through rendererOptions (the main renderer at page load): the option value and
// whether the size rule switched it off. null until then. Read by the Settings screen (hint "applies after reload").
const antialiasState = { option: null, effective: null, autoOff: false };
const tmpSize = new THREE.Vector2();

// the dynamic resolution regulator (main loop only; works only while the option is on)
const governor = new ResolutionGovernor();

/** Frame interval of the FPS cap option (0 = Unlimited = no interval); true when it changed */
function deriveFrameRate() {
  const before = render.frameIntervalMs;
  render.frameIntervalMs = render.fpsCap > 0 ? GRAPHICS.frameGate.msPerSecond / render.fpsCap : 0;
  return before !== render.frameIntervalMs;
}

function readRenderOptions(opts) {
  let changed = false;
  for (const k of RENDER_KEYS) {
    if (render[k] !== opts[k]) { render[k] = opts[k]; changed = true; }
  }
  const res = GRAPHICS.renderResolutions[render.maxRenderResolution] ?? GRAPHICS.renderResolutions[GRAPHICS.presets.full.maxRenderResolution];
  render.maxRenderPixels = res[0] * res[1];
  if (deriveFrameRate()) changed = true;
  if (!render.dynamicResolution && render.resolutionScale !== 1) {   // switched off: back to full resolution
    governor.reset(true);
    render.resolutionScale = 1;
    changed = true;
  }
  render.effectScale = GRAPHICS.effectDensityScale[render.effectDensity] ?? 1;
  return changed;
}

const notifyRender = () => { for (const fn of renderListeners) fn(render); };

/** The target or a setting changed: the numbers of a running step judgement are stale - give it up, forget the averages,
 *  and make the scale in effect follow the regulator (the caller notifies) */
function restartExperiment() {
  governor.abortCheck();
  governor.resetMeasure();
  render.resolutionScale = governor.scale;
}

/** First run (no saved graphics): the preset from the device class, saved with the profile. Runs before the first
 *  renderer is created, because MSAA is decided when the WebGL context is created. */
function applyFirstRunPreset() {
  if (!isGraphicsFirstRun()) return;
  finishGraphicsFirstRun();
  const quality = presetForDevice(getDisplayInfo());
  updateSettings({ graphics: { quality, advanced: graphicsPresetOptions(quality) } });
}

function ensureRender() {
  if (render.ready) return;
  render.ready = true;   // first: a settings listener woken by the first-run save below may call back into this module
  applyFirstRunPreset();
  readRenderOptions(getGraphicsOptions());
  onSettingsChange((s) => {   // live change, no reload (antialias only for renderers created later)
    if (!readRenderOptions(getGraphicsOptions(s.graphics))) return;
    restartExperiment();
    notifyRender();
  });
}

/**
 * Render options in effect: { pixelRatioCap, pixelRatioScale, maxRenderResolution, fpsCap (0 = Unlimited), dynamicResolution,
 * antialias, effectDensity, shadows, shadowMapSize, shadowType, frameIntervalMs, resolutionScale, effectScale }. One live
 * object (updated in place), read-only for callers.
 */
export function getRenderSettings() {
  ensureRender();
  return render;
}

// The regulator only runs while the caller says the world is being drawn (setRegulationActive)
let regulationActive = false;

/**
 * Switches the dynamic resolution regulator on while the game world is drawn, off in menus. Call it every drawn frame of the
 * main loop with a boolean: the same value again does nothing and allocates nothing. Inactive = nothing is measured and no
 * step happens, the last step stays in effect; becoming active restarts the measurement with the start-up grace period.
 */
export function setRegulationActive(active) {
  const on = active === true;
  if (on === regulationActive) return;
  regulationActive = on;
  if (on) governor.restart(); else { governor.abortCheck(); governor.resetMeasure(); }   // an unfinished judgement is given up
  syncResolutionScale();
}

/** Makes what is drawn follow the regulator: when its step changed on its own the render scale is updated and the renderers resize */
function syncResolutionScale() {
  if (render.resolutionScale === governor.scale) return;
  render.resolutionScale = governor.scale;
  notifyRender();           // renderers resize through followGraphics
}

/** The frame time the regulator holds: the longer of the FPS cap interval and 1000 / dynamicResolution.targetFps */
function regulationTargetMs() {
  return Math.max(render.frameIntervalMs, GRAPHICS.frameGate.msPerSecond / GRAPHICS.dynamicResolution.targetFps);
}

/** Regulator input: ms since the previous drawn frame of the main loop (called by the main FrameGate) */
function regulate(ms) {
  governor.note(ms, regulationTargetMs(), render.dynamicResolution);
  if (render.resolutionScale !== governor.scale) syncResolutionScale();   // a step (or a step put back by a restart inside note)
}

/**
 * Calls fn(renderSettings) whenever a render option changes (resolution, FPS cap, antialias, effect density, shadows);
 * returns unsubscribe. Call the unsubscribe in dispose().
 */
export function onGraphicsChange(fn) {
  ensureRender();
  renderListeners.add(fn);
  return () => renderListeners.delete(fn);
}

/**
 * Pixel ratio for a canvas of cssW x cssH CSS px: min(device ratio, pixelRatioCap) x pixelRatioScale (not below
 * GRAPHICS.minPixelRatio), then capped so the drawing buffer stays within the pixel count of maxRenderResolution;
 * then multiplied by the dynamic resolution step (render.resolutionScale, 1 = full); never below
 * GRAPHICS.absoluteMinPixelRatio. No allocation.
 */
export function renderPixelRatio(cssW, cssH) {
  ensureRender();
  const device = window.devicePixelRatio || 1;
  const scaled = Math.max(GRAPHICS.minPixelRatio, Math.min(device, render.pixelRatioCap) * render.pixelRatioScale);
  const area = cssW * cssH;
  const capped = area > 0 ? Math.min(scaled, Math.sqrt(render.maxRenderPixels / area)) : scaled;
  const dynamic = Math.max(Math.min(capped, GRAPHICS.minPixelRatio), capped * render.resolutionScale);
  return Math.max(GRAPHICS.absoluteMinPixelRatio, dynamic);
}

/**
 * Sizes a WebGLRenderer to cssW x cssH CSS px at renderPixelRatio: one drawing-buffer reallocation, none when nothing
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
    // an element that is hidden or not laid out yet measures 0 x 0: the window size is used then
    const w = (element && element.clientWidth) || window.innerWidth;
    const h = (element && element.clientHeight) || window.innerHeight;
    applyRendererSize(renderer, w, h);
    onResize?.(w, h);
  };
  window.addEventListener('resize', apply);
  const off = onGraphicsChange(apply);
  apply();
  return () => { window.removeEventListener('resize', apply); off(); };
}

/**
 * Parameters for `new THREE.WebGLRenderer(...)`: antialias from the setting, switched off when the buffer for a cssW x cssH
 * canvas is already dense or large (GRAPHICS.antialiasAuto), and GRAPHICS.powerPreference. `extra` is merged last (alpha,
 * preserveDrawingBuffer... - or an explicit antialias that must not follow the setting). Creation time only (allocates).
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

/** Effect density multiplier (1 / 0.5 / 0.2 by default, GRAPHICS.effectDensityScale): scale particle, debris... counts */
export function effectScale() {
  ensureRender();
  return render.effectScale;
}

/** Count n scaled by the effect density, rounded, at least `min` (keep min >= 1 where an effect must stay visible) */
export function effectCount(n, min = 0) {
  ensureRender();
  return Math.max(min, Math.round(n * render.effectScale));
}

/**
 * [C88] Weapon effect tier of the effect density in effect (GRAPHICS.weaponFx): 'glb' = the RTS effect models
 * (src/view/fx/**), 'simple' = boxes and sparks (minimal). Live: listen with onGraphicsChange.
 */
export function weaponFxTier() {
  ensureRender();
  return GRAPHICS.weaponFx?.[render.effectDensity] === 'glb' ? 'glb' : 'simple';
}

/** [C88] effectDensity key in effect ('full' | 'reduced' | 'minimal'): limits of WEAPON_FX / WEAPON_FX_CLIPS.byDensity */
export function effectDensity() {
  ensureRender();
  return render.effectDensity;
}

/** [C28] Big-map options of the effect density in effect (GRAPHICS.map[effectDensity]: ground texture, windows, backdrop...) */
export function mapGraphics() {
  ensureRender();
  return GRAPHICS.map[render.effectDensity] ?? GRAPHICS.map.full;
}

/** [C57] Mech animation options of the effect density in effect (GRAPHICS.anim[effectDensity]: update rate of far mechs) */
export function animGraphics() {
  ensureRender();
  return GRAPHICS.anim?.[render.effectDensity] ?? GRAPHICS.anim?.full ?? null;
}

/** [C28] Building shadows of a big map: the shadows option and the effect density's map.shadows */
export function mapShadowsOn() {
  ensureRender();
  return render.shadows === true && mapGraphics().shadows === true;
}

/**
 * FPS cap for one requestAnimationFrame / setAnimationLoop loop. Each loop owns its gate (createFrameGate); the main
 * loop uses `frameGate`. shouldRender(now) - now = the rAF timestamp or performance.now() - says whether to draw
 * this frame; on true, `dt` holds the seconds since the previously drawn frame (0 on the first; not clamped - clamp it
 * yourself after a hidden tab). The long-run rate never exceeds fpsCap; 0 = every frame. Reads the cap live, no allocation.
 * The main gate (`main` = true, only `frameGate`) also feeds the dynamic resolution regulator with the interval of every
 * drawn frame (when the option is on); other gates measure nothing.
 */
export class FrameGate {
  constructor(main = false) { this.main = main; this.reset(); }

  shouldRender(now) {
    ensureRender();
    const interval = render.frameIntervalMs;
    if (interval > 0) {
      if (this.started && now < this.next - GRAPHICS.frameGate.toleranceMs) return false;
      // advance by whole intervals (keeps the average at the cap); after a stall or a cap change start over from now
      this.next = this.started && now - this.next <= interval ? this.next + interval : now + interval;
    }
    const elapsedMs = this.started ? now - this.last : 0;
    this.dt = elapsedMs / GRAPHICS.frameGate.msPerSecond;
    this.last = now;
    if (this.main && this.started && regulationActive) regulate(elapsedMs);
    this.started = true;
    return true;
  }

  /** Forget the timing (call when the loop starts again after a pause) */
  reset() { this.started = false; this.next = 0; this.last = 0; this.dt = 0; }
}

/** A new gate for a loop of its own */
export const createFrameGate = () => new FrameGate();

/** The main loop's gate (any other loop creates its own, two loops must never share one) */
export const frameGate = new FrameGate(true);

/** Shorthand for frameGate.shouldRender(now) (main loop) */
export const shouldRenderFrame = (now) => frameGate.shouldRender(now);

// ---------------------------------------------------------------- shadows

/** Shadow options (shadows, shadowMapSize, shadowType) to the renderer and the scene's shadow-casting lights;
 *  recompiles every material - call only when one of them changed */
export function applyShadows(renderer, scene, p = getRenderSettings()) {
  renderer.shadowMap.enabled = p.shadows;
  renderer.shadowMap.type = THREE[p.shadowType] ?? THREE.PCFSoftShadowMap;
  scene.traverse((o) => {
    if (o.isLight && o.castShadow && o.shadow && o.shadow.mapSize.x !== p.shadowMapSize) {
      o.shadow.mapSize.set(p.shadowMapSize, p.shadowMapSize);
      o.shadow.map?.dispose();
      o.shadow.map = null;
    }
    if (o.material) [].concat(o.material).forEach((m) => { m.needsUpdate = true; });   // the shadow type changes the shaders
  });
  renderer.shadowMap.needsUpdate = true;
}
