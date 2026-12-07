// STEEL MEN: Crew - mech preview of the hangar and the workshop (block C6): a small canvas with its own WebGLRenderer showing
// a mech of the RTS models (ModelLibrary + MechModel of block C2M), slowly turning; drag with the mouse / a finger to turn it.
// Follows the graphics settings (pixel ratio, FPS cap, cheaper materials through ModelLibrary). Without WebGL it shows nothing
// (`ok` = false). Call dispose() when the screen is left: it frees the renderer, the models and the listeners.
//
//   const preview = new WorkshopPreview(hostElement);
//   preview.setModel('mars', 0x3ea6ff);      // RTS model type (data/models.json mechTypes) + team colour; loads on demand
//   preview.start();  ...  preview.stop();  preview.dispose();
import * as THREE from 'three';
import { MECH_PREVIEW } from '../config/loadout.js';
import { createFrameGate, followGraphics, rendererOptions } from '../core/Graphics.js';
import { ModelLibrary } from '../view/assets/ModelLibrary.js';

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
    this.ok = true;
  }

  /** Shows the mech of an RTS model type in a team colour (same type: only the colour changes). Loads the model when needed. */
  setModel(typeId, color = this.color) {
    if (!this.ok || this.disposed) return;
    this.color = color;
    if (this.type === typeId && this.mech) { this.mech.setTeamColor(color); return; }
    this.wantedType = typeId;
    this.library.loadMech(typeId).then((type) => {
      if (this.disposed || !type || this.wantedType !== typeId) return;
      this.mech?.dispose();
      this.mech = type.create(this.color);
      this.type = typeId;
      this.scene.add(this.mech.root);
      this.lookAt.set(0, type.info.height * MECH_PREVIEW.cameraHeightShare, 0);
      this.#placeCamera();
    });
  }

  #placeCamera() {
    const h = this.type ? (this.library.getMechType(this.type)?.info.height ?? 10) : 10;
    const dist = h * MECH_PREVIEW.distanceFactor;
    this.camera.position.set(0, h * MECH_PREVIEW.cameraHeightShare, dist);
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
    this.stop();
    if (!this.ok) return;
    this.canvas.removeEventListener('pointerdown', this.onDown);
    this.canvas.removeEventListener('pointermove', this.onMove);
    this.canvas.removeEventListener('pointerup', this.onUp);
    this.canvas.removeEventListener('pointercancel', this.onUp);
    this.stopFollowing?.();
    this.mech?.dispose();
    this.mech = null;
    this.library.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss?.();
    this.canvas.remove();
    this.scene.clear();
  }
}
