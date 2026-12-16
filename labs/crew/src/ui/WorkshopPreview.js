// STEEL MEN: Crew - mech preview of the hangar and the workshop (block C6): a small canvas with its own WebGLRenderer showing
// a mech of the RTS models (ModelLibrary + MechModel of block C2M), slowly turning; drag with the mouse / a finger to turn it.
// Follows the graphics settings (pixel ratio, FPS cap, cheaper materials through ModelLibrary). Without WebGL it shows nothing
// (`ok` = false). Call dispose() when the screen is left: it frees the renderer, the models and the listeners.
//
//   const preview = new WorkshopPreview(hostElement);
//   preview.setModel('mars', 0x3ea6ff);      // RTS model type (data/models.json mechTypes) + team colour; loads on demand
//   preview.setModel('mars', 0x3ea6ff, loadout);   // [C62] + the loadout: its V2 parts (legs / torso / armL / armR part ids)
//   preview.setCosmetics({ head: 'bunny_ears' });   // [C18] worn cosmetic pieces (null = none); kept across setModel
//   preview.setFocus('head');                       // [C18] camera moves to a cosmetic slot (null = the whole mech again)
//   preview.start();  ...  preview.stop();  preview.dispose();
import * as THREE from 'three';
import { MECH_PREVIEW } from '../config/loadout.js';
import { COSMETICS_VIEW } from '../config/cosmetics.js';   // [C18] camera focus on a cosmetic slot
import { createFrameGate, followGraphics, rendererOptions } from '../core/Graphics.js';
import { ModelLibrary } from '../view/assets/ModelLibrary.js';
import { mechModelKey } from '../view/assets/mechModelKey.js';   // [C62] V2 parts of the loadout
import { CosmeticLibrary } from '../cosmetics/CosmeticLibrary.js';   // [C18]
import { sameCosmetics } from '../cosmetics/shape.js';
import { getPaint, onPaintChange } from '../core/Profile.js';   // [C136] the active pilot's mech paint
import { loadPaintPalette, paintColor, paintPaletteNow } from '../cosmetics/paints.js';

/** [C136] setModel colour "the active pilot's paint" (user 2026-12-16: hangar / workshop previews in the chosen colour): follows
 *  a paint change and the palette's late load */
export const PREVIEW_OWN_PAINT = 'ownPaint';

/** [C136] The active pilot's paint as a colour (MECH_PREVIEW.teamColor until data/paints.json is loaded) */
export function ownPaintColor() {
  const pal = paintPaletteNow();
  return pal ? paintColor(pal, getPaint()) : MECH_PREVIEW.teamColor;
}

const DEG = Math.PI / 180;
const FULL_TURN = Math.PI * 2;

export class WorkshopPreview {
  /** @param {HTMLElement} host  an element with a size (CSS); the canvas fills it */
  constructor(host) {
    this.host = host;
    this.ok = false;
    this.library = null;
    this.mech = null;
    this.type = null;
    this.color = MECH_PREVIEW.teamColor;
    this.ownPaint = false;   // [C136] the colour is the active pilot's paint (PREVIEW_OWN_PAINT)
    this.offPaint = null;
    this.wantedType = null;
    this.yaw = MECH_PREVIEW.yawStartDeg * DEG;
    this.running = false;
    this.disposed = false;
    this.raf = 0;
    this.last = 0;
    this.phase = 0;
    this.dragging = false;
    this.dragX = 0;
    this.gate = createFrameGate();
    try {
      this.renderer = new THREE.WebGLRenderer(rendererOptions({ alpha: true }, host.clientWidth || window.innerWidth, host.clientHeight || window.innerHeight));
    } catch (err) {
      console.warn('[crew] mech preview unavailable', err);
      return;
    }
    const P = MECH_PREVIEW;
    this.renderer.setClearColor(P.background, P.backgroundAlpha);
    this.canvas = this.renderer.domElement;
    this.canvas.className = 'mech-preview-canvas';
    this.canvas.style.touchAction = 'none';
    host.appendChild(this.canvas);
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(P.fovDeg, 1, P.near, P.far);
    this.scene.add(new THREE.HemisphereLight(P.hemiSky, P.hemiGround, P.hemiIntensity));
    const sun = new THREE.DirectionalLight(P.sunColor, P.sunIntensity);
    sun.position.set(...P.sunPosition);
    this.scene.add(sun);
    this.lookAt = new THREE.Vector3(0, 1, 0);
    this.stopFollowing = followGraphics(this.renderer, host, (w, h) => {
      this.camera.aspect = w / Math.max(1, h);
      this.camera.updateProjectionMatrix();
      this.#placeCamera();
    });
    this.onDown = (e) => { this.dragging = true; this.dragX = e.clientX; this.canvas.setPointerCapture?.(e.pointerId); };
    this.onMove = (e) => {
      if (!this.dragging) return;
      this.yaw += (e.clientX - this.dragX) * MECH_PREVIEW.dragDegPerPx * DEG;
      this.dragX = e.clientX;
    };
    this.onUp = (e) => { this.dragging = false; this.canvas.releasePointerCapture?.(e.pointerId); };
    this.canvas.addEventListener('pointerdown', this.onDown);
    this.canvas.addEventListener('pointermove', this.onMove);
    this.canvas.addEventListener('pointerup', this.onUp);
    this.canvas.addEventListener('pointercancel', this.onUp);
    this.tick = (now) => this.#frame(now);
    this.library = new ModelLibrary();
    this.cosmetics = null;          // [C18] worn pieces { slot: id } | null
    this.cosmeticLibrary = null;    // created on the first worn piece
    this.focus = 0;                 // [C18] 0 = whole mech, 1 = the focused slot (eased in between)
    this.focusTo = 0;
    this.focusView = null;          // COSMETICS_VIEW.previewFocus entry of the slot (kept while moving back)
    this.ok = true;
  }

  /**
   * [C18] Camera on a cosmetic slot ('head' ...) or on the whole mech (null). Slots without a framing in
   * COSMETICS_VIEW.previewFocus keep the whole mech. The camera moves there over ~1 / previewFocusSpeed seconds.
   */
  setFocus(slot) {
    if (!this.ok || this.disposed) return;
    const views = COSMETICS_VIEW.previewFocus;
    const view = slot && Object.hasOwn(views, slot) ? views[slot] : null;
    if (view) this.focusView = view;
    this.focusTo = view ? 1 : 0;
    if (!this.running) { this.focus = this.focusTo; this.#placeCamera(); }
  }

  /** [C18] Worn cosmetic pieces of the shown mech ({ slot: id } | null); applied now and to every later model */
  setCosmetics(map) {
    if (!this.ok || this.disposed) return;
    const next = map && typeof map === 'object' && Object.keys(map).length > 0 ? { ...map } : null;
    if (sameCosmetics(next, this.cosmetics) && (this.mech?.hasCosmetics || !next)) { this.cosmetics = next; return; }
    this.cosmetics = next;
    this.#applyCosmetics();
  }

  #applyCosmetics() {
    if (!this.mech) return;
    if (this.cosmetics) this.cosmeticLibrary ??= new CosmeticLibrary();
    this.mech.setCosmetics(this.cosmetics, this.cosmeticLibrary);
  }

  /**
   * Shows the mech of an RTS model type in a team colour (same type: only the colour changes). Loads the model when needed.
   * [C62] parts = the loadout ({ legs, torso, armL, armR } part ids; null = Basic V2): the preview draws those V2 parts
   * (typeId may also be a ready model key of src/view/assets/mechModelKey.js).
   */
  setModel(typeId, color = this.color, parts = null) {
    if (!this.ok || this.disposed) return;
    // [C136] PREVIEW_OWN_PAINT = the active pilot's paint, re-painted on a change / once the palette is loaded
    this.ownPaint = color === PREVIEW_OWN_PAINT;
    if (this.ownPaint) {
      color = ownPaintColor();
      this.#followPaint();
    }
    typeId = parts ? mechModelKey(typeId, parts) : typeId;
    this.color = color;
    if (this.type === typeId && this.mech) { this.mech.setTeamColor(color); return; }
    this.wantedType = typeId;
    this.library.loadMech(typeId).then((type) => {
      if (this.disposed || !type || this.wantedType !== typeId) return;
      this.mech?.dispose();
      this.mech = type.create(this.color);
      this.type = typeId;
      this.scene.add(this.mech.root);
      this.#applyCosmetics();   // [C18]
      this.#placeCamera();
    });
  }

  /** [C136] Subscribes once: a paint change / the palette's load re-paints the mech while it shows the own paint */
  #followPaint() {
    if (this.offPaint) return;
    const repaint = () => {
      if (this.disposed || !this.ownPaint) return;
      this.color = ownPaintColor();
      this.mech?.setTeamColor(this.color);
    };
    this.offPaint = onPaintChange(repaint);
    if (!paintPaletteNow()) loadPaintPalette().then(repaint);
  }

  /** Camera and target from the mech height; [C18] blended towards the focused slot by `focus` (smoothstep) */
  #placeCamera() {
    const h = this.type ? (this.library.getMechType(this.type)?.info.height ?? 10) : 10;
    const P = MECH_PREVIEW;
    let camY = h * P.cameraHeightShare;
    let lookY = camY;
    let dist = h * P.distanceFactor;
    const v = this.focusView;
    if (v && this.focus > 0) {
      const k = this.focus * this.focus * (3 - 2 * this.focus);
      camY += (h * v.cameraHeightShare - camY) * k;
      lookY += (h * v.lookHeightShare - lookY) * k;
      dist += (h * v.distanceFactor - dist) * k;
    }
    this.camera.position.set(0, camY, dist);
    this.lookAt.set(0, lookY, 0);
    this.camera.lookAt(this.lookAt);
  }

  start() {
    if (!this.ok || this.running || this.disposed) return;
    this.running = true;
    this.gate.reset();
    this.raf = requestAnimationFrame(this.tick);
  }

  stop() {
    this.running = false;
    cancelAnimationFrame(this.raf);
  }

  #frame(now) {
    if (!this.running) return;
    this.raf = requestAnimationFrame(this.tick);
    const interval = MECH_PREVIEW.frameMs;
    if (now - this.last < interval || !this.gate.shouldRender(now)) return;   // a menu preview: ~30 fps at most, and the graphics FPS cap
    const dt = Math.min(this.gate.dt, interval / 1000 * 4);
    this.last = now;
    if (this.focus !== this.focusTo) {   // [C18] camera on its way to / from a cosmetic slot
      const step = COSMETICS_VIEW.previewFocusSpeed * dt;
      this.focus = this.focusTo > this.focus ? Math.min(this.focusTo, this.focus + step) : Math.max(this.focusTo, this.focus - step);
      this.#placeCamera();
    }
    if (!this.mech) { this.renderer.render(this.scene, this.camera); return; }
    if (!this.dragging) this.yaw = (this.yaw + MECH_PREVIEW.yawSpeedDegPerSec * DEG * dt) % FULL_TURN;
    this.phase = (this.phase + dt * MECH_PREVIEW.swingHz) % 1;
    this.mech.root.rotation.y = Math.PI + this.yaw;     // the model faces -Z (arena): turned to the camera
    this.mech.setPose(0, 0, MECH_PREVIEW.armRaiseRad, Math.sin(this.phase * FULL_TURN) * MECH_PREVIEW.swingRad);
    this.renderer.render(this.scene, this.camera);
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.offPaint?.();   // [C136]
    this.offPaint = null;
    this.stop();
    if (!this.ok) return;
    this.canvas.removeEventListener('pointerdown', this.onDown);
    this.canvas.removeEventListener('pointermove', this.onMove);
    this.canvas.removeEventListener('pointerup', this.onUp);
    this.canvas.removeEventListener('pointercancel', this.onUp);
    this.stopFollowing?.();
    this.mech?.dispose();
    this.mech = null;
    this.cosmeticLibrary?.dispose();   // [C18] after the mech that wore its pieces
    this.cosmeticLibrary = null;
    this.library.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss?.();
    this.canvas.remove();
    this.scene.clear();
  }
}
