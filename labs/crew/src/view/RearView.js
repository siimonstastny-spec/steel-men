// STEEL MEN: Crew - [C65] rear view: a small picture of what is behind the own mech, in a thin frame at the screen edge
// (user 2026-12-08 / 2026-12-11: a setting, "at the edge, never in the middle", it must switch off completely).
// A second camera in the own eye turned 180 deg about the torso's vertical axis (no walk bob / hit shake / cabin motion),
// tilted slightly down, draws the world scene into a small render target every N-th rendered frame (graphics preset);
// in between - and on every redraw while paused - the last picture is shown again (a screen quad after the world (+ frame),
// before the arms / console).
// It is a camera, not a mirror: the picture is not flipped (left behind you is on the right of the picture).
// The pass: no shadow map update (the main pass's map is reused), no C64 lens, the own cockpit (children of the world
// camera) hidden; the own mech is never drawn by MechsView (cockpit view), so nothing else needs hiding.
//
// ArenaView owns one only while settings.controls.rearView is on (off = no RearView, camera, target, pass or DOM):
//   const rv = new RearView({ renderer, scene, worldCamera, root, t });
//   rv.setLayout(w, h, hudFitIn, hudFit);        // on resize / HUD refit: the frame's place (placeRearView)
//   rv.setColor(css);                            // HUD colour of the frame
//   rv.pose(eyeX, eyeY, eyeZ, torsoYaw);         // render(): the own eye of this frame; counts the frame
//   rv.draw(active);                             // draw(), after the world (+ frame), before the arms / console: the
//                                                // pass when due, then the picture (active = shown; no place = hidden)
//   rv.dispose();
//   this.rear = syncRearView(this.rear, on, opts)  // the setting: off disposes it (null), on creates it once
// Pure helpers (dev/rearview-test.js): rearYaw, rearForward, refreshEvery, isRefreshFrame, rearVerticalFov,
// rearTargetHeight, placeRearView, rearObstacles.
// No allocation in pose() / draw(): scratch objects are module constants or fields made once.

import * as THREE from 'three';
import { HUD_ALERTS, REAR_VIEW } from '../config.js';
import { getRenderSettings, onGraphicsChange } from '../core/Graphics.js';
import { HUD_BOXES } from './cockpit/hudFit.js';
import { el } from './dom.js';

const DEG = Math.PI / 180;
const TWO_PI = Math.PI * 2;

// ---------------------------------------------------------------- pure helpers

/** Yaw of the rear camera: the torso yaw turned by 180 deg, wrapped to (-PI, PI] */
export function rearYaw(torsoYaw) {
  let a = (torsoYaw + Math.PI) % TWO_PI;
  if (a <= -Math.PI) a += TWO_PI;
  else if (a > Math.PI) a -= TWO_PI;
  return a;
}

/**
 * Horizontal forward of a camera with yaw `yaw` (rotation order YXZ, yaw 0 looks along -Z: sim/math.js yawOf) and pitch
 * `pitch` (rad, + = up) -> out { x, y, z } (unit)
 */
export function rearForward(yaw, pitch, out) {
  const c = Math.cos(pitch);
  out.x = -Math.sin(yaw) * c;
  out.y = Math.sin(pitch);
  out.z = -Math.cos(yaw) * c;
  return out;
}

/** Refresh period (frames) of the effect density in effect ('full' | 'reduced' | 'minimal'; unknown = the slowest) */
export function refreshEvery(effectDensity, cfg = REAR_VIEW) {
  const n = cfg.refreshEvery[effectDensity];
  if (Number.isFinite(n) && n >= 1) return Math.floor(n);
  let max = 1;
  for (const k in cfg.refreshEvery) max = Math.max(max, cfg.refreshEvery[k]);
  return max;
}

/** True when rendered frame number `frame` (0, 1, 2 ...) gets a new rear pass at period `every` */
export const isRefreshFrame = (frame, every) => frame % every === 0;

/** Vertical FOV (deg, for THREE.PerspectiveCamera) of a horizontal FOV hDeg at width / height `aspect` */
export function rearVerticalFov(hDeg, aspect) {
  return (2 * Math.atan(Math.tan((hDeg * DEG) / 2) / aspect)) / DEG;
}

/** Render target height (px) of a frame cssH CSS px high at pixel ratio `ratio` and the effect density in effect */
export function rearTargetHeight(cssH, ratio, effectDensity, cfg = REAR_VIEW) {
  const s = cfg.resolutionScale[effectDensity] ?? cfg.resolutionScale.minimal ?? 1;
  return Math.round(Math.min(cfg.maxTargetPx, Math.max(cfg.minTargetPx, cssH * ratio * s)));
}

/** Placement result (one per owner): rect in CSS px (y down), ok = clear of every obstacle, side / slot it took */
export function createRearPlacement() {
  return { x: 0, y: 0, w: 0, h: 0, ok: false, side: 1, slot: '' };
}

// obstacle list of placeRearView (CSS px): HUD fit boxes + the alert band + the centre band
const OBS_MAX = HUD_BOXES.length + 2 + REAR_VIEW.touchObstacles.length;
const OBS = { n: 0, x0: new Float64Array(OBS_MAX), y0: new Float64Array(OBS_MAX), x1: new Float64Array(OBS_MAX),
  y1: new Float64Array(OBS_MAX) };

function addObs(x0, y0, x1, y1) {
  const i = OBS.n++;
  OBS.x0[i] = x0; OBS.y0[i] = y0; OBS.x1[i] = x1; OBS.y1[i] = y1;
}

/**
 * Obstacles the frame keeps clear of (CSS px, y down) -> the module list (returned for the test): every HUD fit box that
 * is on (stats / centre / Defense panels, crosshair group, glass tape / sides / arm readouts, touch pause / centre buttons,
 * control targets, mask console ears - hudFit.js fitHud), [C65 QA] the touch circles of cfg.touchObstacles (fire
 * buttons, C60 service button ...: fitHud has no box for them; with touch shown), the band of the C59 alert strips /
 * banner, and the centre band (w/2 +- centreKeepShare x w, full height: "never in the middle").
 */
export function rearObstacles(fitIn, fit, cfg = REAR_VIEW) {
  OBS.n = 0;
  const w = fitIn.w, h = fitIn.h, B = fit.boxes;
  for (let i = 0; i < HUD_BOXES.length; i++) {
    const b = B[HUD_BOXES[i]];
    if (b && b.on) addObs(b.x0, b.y0, b.x1, b.y1);
  }
  const L = fitIn.controls;
  if (L && fitIn.touchOn) {
    for (let i = 0; i < cfg.touchObstacles.length && OBS.n < OBS_MAX - 2; i++) {
      const c = L[cfg.touchObstacles[i]];
      if (c && c.r > 0) addObs(c.x - c.r, c.y - c.r, c.x + c.r, c.y + c.r);
    }
  }
  const t = fit.t;
  const ay = Math.max((HUD_ALERTS.topShare / 100) * h, (fitIn.insetT ?? 0) + HUD_ALERTS.topPx * t);
  addObs(w / 2 - cfg.alertsHalfPx * t, ay, w / 2 + cfg.alertsHalfPx * t, ay + cfg.alertsHeightPx * t);
  addObs(w / 2 - cfg.centreKeepShare * w, -1e9, w / 2 + cfg.centreKeepShare * w, 1e9);
  return OBS;
}

/** Index of the first obstacle the rect (x0, y0, x1, y1) comes closer to than `gap`, -1 = none */
function firstHit(x0, y0, x1, y1, gap) {
  for (let i = 0; i < OBS.n; i++) {
    if (x0 < OBS.x1[i] + gap && x1 > OBS.x0[i] - gap && y0 < OBS.y1[i] + gap && y1 > OBS.y0[i] - gap) return i;
  }
  return -1;
}

const SLIDE_STEPS = 24;   // obstacles passed per slide at most (the list has <= OBS_MAX entries)

/**
 * One slot: the frame (rw x rh) starts in the top corner of `side` (1 = right, -1 = left) and slides past obstacles -
 * `down` = along the side edge downwards, else along the top edge towards the middle. Writes out and returns true when a
 * clear place inside the view (bottom edge above maxBottomShare) was found.
 */
function slide(o, cfg, side, down, rw, rh, out) {
  const w = o.w, h = o.h, gap = cfg.gapPx;
  const eT = Math.max(cfg.edgePx, o.insetT ?? 0);
  const eL = Math.max(cfg.edgePx, o.insetL ?? 0), eR = Math.max(cfg.edgePx, o.insetR ?? 0);
  let x = side > 0 ? w - eR - rw : eL;
  let y = eT;
  const yMax = h * cfg.maxBottomShare;
  for (let k = 0; k < SLIDE_STEPS; k++) {
    if (x < eL - 1e-6 || x + rw > w - eR + 1e-6 || y + rh > yMax + 1e-6) return false;
    // [C65 QA] never slide across the middle to the other half (slots 3 / 4 own that side)
    if (side > 0 ? x < w / 2 : x + rw > w / 2) return false;
    const i = firstHit(x, y, x + rw, y + rh, gap);
    if (i < 0) {
      out.x = x; out.y = y; out.w = rw; out.h = rh; out.ok = true; out.side = side;
      out.slot = down ? 'edge' : 'top';
      return true;
    }
    if (down) y = OBS.y1[i] + gap;
    else if (side > 0) x = OBS.x0[i] - gap - rw;
    else x = OBS.x1[i] + gap;
  }
  return false;
}

/**
 * [C65] Where the frame goes (CSS px, y down) for a view laid out by hudFit (fitIn = createHudFitInput, fit = its fitHud
 * result). Size: heightShare x h (>= minHeightPx, width = aspect x height <= maxWidthShare x w), shrinking by shrinkStep
 * when nothing fits - [C65 QA] down to hideBelowHeightPx (48 px; below minHeightPx only where 64 px fits nowhere).
 * Slots per size, first clear one wins:
 *   1. top edge on the side away from the stats panel (right; left-handed: left), sliding towards the middle past the
 *      touch pause button / Defense panel - like a mirror beside the heading (never across the middle);
 *   2. the same side edge, sliding down past them;
 *   3. / 4. the same on the stats panel's side (past the stats panel).
 * [C65 QA] Nothing fits even at hideBelowHeightPx: ok = false, w = h = 0, slot 'none' = the frame is NOT shown (coordinator
 * 2026-12-11: no picture, nothing covers the HUD).
 */
export function placeRearView(fitIn, fit, out, cfg = REAR_VIEW) {
  const w = fitIn.w, h = fitIn.h;
  rearObstacles(fitIn, fit, cfg);
  const side = fitIn.mirror ? -1 : 1;
  const floor = Math.min(cfg.minHeightPx, cfg.hideBelowHeightPx);
  let rh = Math.max(cfg.minHeightPx, cfg.heightShare * h);
  if (rh * cfg.aspect > cfg.maxWidthShare * w) rh = Math.max(floor, (cfg.maxWidthShare * w) / cfg.aspect);
  for (;;) {
    const rw = rh * cfg.aspect;
    if (slide(fitIn, cfg, side, false, rw, rh, out) || slide(fitIn, cfg, side, true, rw, rh, out)
      || slide(fitIn, cfg, -side, false, rw, rh, out) || slide(fitIn, cfg, -side, true, rw, rh, out)) return out;
    if (rh <= floor + 1e-6) break;
    rh = Math.max(floor, rh * cfg.shrinkStep);
  }
  out.x = 0; out.y = 0; out.w = 0; out.h = 0; out.ok = false; out.side = side; out.slot = 'none';
  return out;
}

/**
 * The setting to the owner's field: off = the current one disposed and null (no camera, target, pass or DOM), on = the
 * current one or a new RearView(opts). Usage: this.rear = syncRearView(this.rear, on, opts)
 */
export function syncRearView(current, on, opts) {
  if (!on) {
    current?.dispose();
    return null;
  }
  return current ?? new RearView(opts);
}

// ---------------------------------------------------------------- the view

const CSS = `
.smc-rear { position: absolute; box-sizing: border-box; pointer-events: none; display: none;
  border: ${REAR_VIEW.borderPx}px solid var(--smc-rear-color, ${REAR_VIEW.fallbackColor});
  background: ${REAR_VIEW.waitBackground}; }
.smc-rear.smc-on { display: block; }
.smc-rear.smc-rear-live { background: transparent; }
.smc-rear-label { position: absolute; left: ${REAR_VIEW.labelInsetPx.x}px; top: ${REAR_VIEW.labelInsetPx.y}px;
  font-size: calc(${REAR_VIEW.labelFontPx}px * var(--smc-hud-t, 1));
  letter-spacing: 0.12em; text-transform: uppercase; color: var(--smc-rear-color, ${REAR_VIEW.fallbackColor});
  text-shadow: 0 0 3px rgba(0, 0, 0, 0.9); line-height: 1; }
`;

export class RearView {
  /**
   * @param {{ renderer: THREE.WebGLRenderer, scene: THREE.Scene, worldCamera: THREE.Camera, root: HTMLElement,
   *           t: (key: string) => string, cfg?: object }} opts
   *   scene / worldCamera = ArenaView's world (the world camera's children - the cockpit frame - hide in the pass);
   *   root = the HUD root (the frame hides with the HUD)
   */
  constructor({ renderer, scene, worldCamera, root, t, cfg = REAR_VIEW }) {
    this.renderer = renderer;
    this.scene = scene;
    this.worldCamera = worldCamera;
    this.cfg = cfg;
    this.camera = new THREE.PerspectiveCamera(rearVerticalFov(cfg.fovDeg, cfg.aspect), cfg.aspect, cfg.near, cfg.far);
    this.camera.rotation.order = 'YXZ';
    // sRGB storage (WebGL2: SRGB8_ALPHA8, like the C64 lens target): no banding in the dark parts of the small picture;
    // [C65 review] WebGL1 has no sRGB render target: linear 8 bit there
    // [C68] stencil: BunkerView cuts the terrain open over the sunken bunker floor / ramps
    this.target = new THREE.WebGLRenderTarget(1, 1, { depthBuffer: true, stencilBuffer: true,
      colorSpace: renderer.capabilities?.isWebGL2 ? THREE.SRGBColorSpace : THREE.NoColorSpace });
    this.targetH = 0;
    // the picture on the screen: one quad in a CSS px orthographic view (no viewport state changes)
    this.quadScene = new THREE.Scene();
    this.quadCamera = new THREE.OrthographicCamera(0, 1, 1, 0, -1, 1);
    this.quadGeo = new THREE.PlaneGeometry(1, 1);
    this.quadMat = new THREE.MeshBasicMaterial({ map: this.target.texture, depthTest: false, depthWrite: false });
    this.quad = new THREE.Mesh(this.quadGeo, this.quadMat);
    this.quad.frustumCulled = false;
    this.quadScene.add(this.quad);
    // frame + label (DOM, in the HUD root)
    this.style = el('style', '', root);
    this.style.textContent = CSS;
    this.box = el('div', 'smc-rear', root);
    this.box.style.zIndex = String(cfg.frameZIndex);
    this.label = el('div', 'smc-rear-label', this.box, t('hud.rearView.label'));
    this.place = createRearPlacement();
    this.viewW = 1;
    this.viewH = 1;
    this.frame = 0;          // rendered frames since the last pass
    this.posed = false;      // pose() ran at least once (else nothing to draw)
    this.needsPass = true;   // a pass at the next draw (new / resized target, became active)
    this.hasImage = false;   // the target holds a picture
    this.live = false;       // [C65 QA] the frame's CSS knows the picture is there (transparent background)
    this.shown = false;      // DOM frame visible and the picture drawn (ArenaView: monsters behind need drawing)
    this.savedTarget = null;
    this.offGraphics = onGraphicsChange(() => this.#sizeTarget());
  }

  /** View size (CSS px) and the HUD fit of it (Hud.fitIn / Hud.fit after Hud.resize / refit): the frame's place */
  setLayout(w, h, fitIn, fit) {
    this.viewW = Math.max(1, w);
    this.viewH = Math.max(1, h);
    placeRearView(fitIn, fit, this.place, this.cfg);
    const p = this.place;
    const s = this.box.style;
    s.left = `${p.x}px`; s.top = `${p.y}px`; s.width = `${p.w}px`; s.height = `${p.h}px`;
    const q = this.quadCamera;
    q.left = 0; q.right = this.viewW; q.top = this.viewH; q.bottom = 0;
    q.updateProjectionMatrix();
    const b = this.cfg.borderPx;   // the picture fills the frame inside its line
    this.quad.position.set(p.x + p.w / 2, this.viewH - (p.y + p.h / 2), 0);
    this.quad.scale.set(Math.max(1, p.w - 2 * b), Math.max(1, p.h - 2 * b), 1);
    this.quad.updateMatrixWorld();
    this.#sizeTarget();
  }

  /** Frame colour (CSS colour: the crosshair colour or the cockpit's glass glow) */
  setColor(css) {
    if (css && css !== this.color) {
      this.color = css;
      this.box.style.setProperty('--smc-rear-color', css);
    }
  }

  /** Render target size by the frame, pixel ratio and effect density (resize / graphics change only) */
  #sizeTarget() {
    const ratio = this.renderer.getPixelRatio();
    const density = getRenderSettings().effectDensity;
    const th = rearTargetHeight(this.place.h || this.cfg.minHeightPx, ratio, density, this.cfg);
    if (th === this.targetH) return;
    this.targetH = th;
    this.target.setSize(Math.round(th * this.cfg.aspect), th);
    this.hasImage = false;
    this.needsPass = true;
    this.#setLive(false);
  }

  /** [C65 QA] Frame background: dark until the first picture, then transparent (the DOM lies over the picture) */
  #setLive(on) {
    if (on === this.live) return;
    this.live = on;
    this.box.classList.toggle('smc-rear-live', on);
  }

  /**
   * The own eye of this rendered frame (world m) and the torso yaw (rad): the camera turned 180 deg, tilted down by
   * pitchDownDeg; no bob / shake / cabin motion. Counts the frame for the refresh period. Call once per render().
   */
  pose(x, y, z, torsoYaw) {
    const cam = this.camera;
    cam.position.set(x, y, z);
    cam.rotation.set(-this.cfg.pitchDownDeg * DEG, rearYaw(torsoYaw), 0);
    cam.updateMatrixWorld();
    this.posed = true;
    const every = refreshEvery(getRenderSettings().effectDensity, this.cfg);
    if (isRefreshFrame(this.frame, every)) this.needsPass = true;
    this.frame = (this.frame + 1) % every;
  }

  /**
   * In ArenaView.draw() after the world (+ frame), before the arms / console: the rear pass when one is due (refresh
   * frame, new target, first frame shown), then the picture. active = false (spectator, overview, shutter not fully open,
   * own mech destroyed) or [C65 QA] no place for the frame (placeRearView ok = false): nothing drawn, the frame hidden;
   * becoming shown again takes a fresh pass. A redraw without pose() (pause) shows the last picture only.
   */
  draw(active) {
    const on = active === true && this.place.ok;
    if (on !== this.shown) {
      this.shown = on;
      this.box.classList.toggle('smc-on', on);
      if (on) this.needsPass = true;
    }
    if (!on || !this.posed) return;
    const r = this.renderer;
    if (this.needsPass) {
      this.needsPass = false;
      this.#pass(r);
      this.#setLive(true);
    }
    if (!this.hasImage) return;
    r.render(this.quadScene, this.quadCamera);
  }

  /** The world from the rear camera into the target: no shadow map update, the cockpit (world camera children) hidden */
  #pass(r) {
    const sm = r.shadowMap;
    const auto = sm.autoUpdate, needs = sm.needsUpdate;
    sm.autoUpdate = false;
    sm.needsUpdate = false;
    const camVisible = this.worldCamera.visible;
    this.worldCamera.visible = false;
    // the world pass of this frame has updated the scene's matrices already (as the C64 frame pass assumes too)
    const autoMatrix = this.scene.matrixWorldAutoUpdate;
    this.scene.matrixWorldAutoUpdate = false;
    this.savedTarget = r.getRenderTarget();
    r.setRenderTarget(this.target);
    r.clear();
    r.render(this.scene, this.camera);
    r.setRenderTarget(this.savedTarget);
    this.savedTarget = null;
    this.scene.matrixWorldAutoUpdate = autoMatrix;
    this.worldCamera.visible = camVisible;
    sm.autoUpdate = auto;
    sm.needsUpdate = needs;
    this.hasImage = true;
  }

  dispose() {
    this.offGraphics?.();
    this.offGraphics = null;
    this.target.dispose();
    this.quadGeo.dispose();
    this.quadMat.dispose();
    this.quadScene.clear();
    this.box.remove();
    this.style.remove();
    this.scene = null;
    this.worldCamera = null;
  }
}
