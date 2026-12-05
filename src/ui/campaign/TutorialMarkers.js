// Steel Men – tutorial markers (UPR2b): a pulsing ring on the ground under highlighted units, a ring (+ dot on the minimap) on a
// highlighted place, and an arrow at the edge of the screen pointing to a target that is out of view. Generic: any mission's
// tutorial coach may use it. UI only (reads units / terrain, writes nothing into the simulation). Pattern: ObjectiveMarkers.js.
//   const m = new TutorialMarkers({ scene, camera, minimap, world });
//   m.setUnits(units)        // units (objects or entity ids): ring under each, arrow when none of them is in view; [] / null = off
//   m.setPoint(x, z, r)      // ring of radius r on the ground at x, z + minimap dot + arrow when out of view; r optional
//   m.clearPoint()           // only the place off (setPoint(null) does the same)
//   m.clear()                // everything off
//   m.update(dt)             // every frame (animation, follows the units, arrows); no allocations
//   m.dispose()              // meshes, geometry, material, DOM, listeners
// Pulsing follows the graphics setting (effect density, tutorialHighlight.isUiPulsing): minimal density = static rings and arrows.
// The minimap dot is a DOM element inside #minimap (Minimap.setMarkers belongs to ObjectiveMarkers – one list only).
import * as THREE from 'three';
import { TUTORIAL_FX as FX } from '../../config.js';
import { isUiPulsing, syncTutorialFx } from '../tutorialHighlight.js';
import { onGraphicsChange } from '../../core/Graphics.js';

const TAU = Math.PI * 2;
const HALF = 0.5;
const CSS_SCALE_VAR = '--hud-scale';

/** Arrow state: a DOM element + the last placed values (moved only when they change) */
function makeArrow() {
  const el = document.createElement('div');
  el.className = 'tut-arrow';
  document.body.appendChild(el);
  return { el, on: false, x: Infinity, y: Infinity, angle: Infinity };
}

export class TutorialMarkers {
  /**
   * @param {{ scene: THREE.Scene, camera: THREE.Camera, minimap?: object|null, world?: object|null }} opts
   *   world: heightAt() for rings on the terrain, entityById() for ids, map.size for the minimap dot (default minimap.world)
   */
  constructor({ scene, camera, minimap = null, world = null }) {
    this.scene = scene;
    this.camera = camera;
    this.minimap = minimap;
    this.world = world ?? minimap?.world ?? null;
    this.refs = [];                 // highlighted units (objects or entity ids)
    this.unitRings = [];            // pooled ring meshes, one per unit slot
    this.point = { on: false, x: 0, z: 0, r: FX.pointDefaultRadius };
    this.pointRing = null;
    this.time = 0;
    this.pulsing = true;
    this.hudScale = 1;
    this.disposed = false;
    this.dotDirty = false;
    // shared by every ring: one flat ring of outer radius 1 (scaled per ring), one material (opacity pulses for all)
    this.ringGeometry = new THREE.RingGeometry(FX.ringInnerRatio, 1, FX.ringSegments);
    this.ringGeometry.rotateX(-Math.PI / 2);
    this.ringMaterial = new THREE.MeshBasicMaterial({
      color: FX.color, transparent: true, opacity: FX.ringOpacity, depthWrite: false, depthTest: FX.ringDepthTest, side: THREE.DoubleSide,
    });
    this.unitArrow = makeArrow();
    this.pointArrow = makeArrow();
    this.dot = null;                // minimap dot (created on the first setPoint)
    this.tmp = new THREE.Vector3();
    this.centroid = new THREE.Vector3();
    this.scaleDirty = false;
    this.offGraphics = onGraphicsChange(() => { this.pulsing = isUiPulsing(); syncTutorialFx(); this.#readHudScale(); });
    this._onResize = () => { this.dotDirty = true; this.scaleDirty = true; };
    window.addEventListener('resize', this._onResize);
    this.pulsing = isUiPulsing();
    syncTutorialFx();
    this.#readHudScale();
  }

  /** Caches --hud-scale (read on construction, setUnits / setPoint, graphics change and once after a resize – never every frame) */
  #readHudScale() {
    this.scaleDirty = false;
    this.hudScale = parseFloat(document.documentElement.style.getPropertyValue(CSS_SCALE_VAR)) || 1;
  }

  /** Ring under each of these units (objects or entity ids); null / [] = no unit highlight */
  setUnits(units) {
    this.refs.length = 0;
    if (units) for (const u of units) if (u !== null && u !== undefined) this.refs.push(u);
    while (this.unitRings.length < this.refs.length) this.unitRings.push(this.#makeRing());
    for (let i = this.refs.length; i < this.unitRings.length; i++) this.unitRings[i].visible = false;
    if (!this.refs.length) this.#hideArrow(this.unitArrow);
    syncTutorialFx();
    this.#readHudScale();
  }

  /** Ring of radius r (world units) on the ground at x, z, a dot on the minimap and an arrow while it is out of view; null = off */
  setPoint(x, z, r = FX.pointDefaultRadius) {
    if (x === null || x === undefined) { this.clearPoint(); return; }
    const p = this.point;
    p.on = true; p.x = x; p.z = z; p.r = r;
    this.pointRing ??= this.#makeRing();
    const ring = this.pointRing;
    ring.position.set(x, (this.world?.heightAt?.(x, z) ?? 0) + FX.ringLift, z);
    ring.scale.setScalar(r);
    ring.visible = true;
    this.dotDirty = true;
    syncTutorialFx();
    this.#readHudScale();
  }

  /** Only the place off */
  clearPoint() {
    this.point.on = false;
    if (this.pointRing) this.pointRing.visible = false;
    this.#hideArrow(this.pointArrow);
    if (this.dot) this.dot.classList.remove('on');
  }

  /** Everything off */
  clear() {
    this.setUnits(null);
    this.clearPoint();
  }

  /** Every frame: pulse, rings follow the units, arrows to targets out of view. No allocations. */
  update(dt) {
    if (this.disposed) return;
    this.time += dt;
    const wave = this.pulsing ? (Math.sin(this.time * FX.pulseSpeed) + 1) * HALF : 0; // 0..1, always 0 when static
    const grow = 1 + FX.pulseScale * wave;
    this.ringMaterial.opacity = FX.ringOpacity * (1 - FX.pulseOpacityDrop * wave);
    const world = this.world;
    const refs = this.refs;
    let live = 0;
    let visibleOnScreen = 0;
    const centroid = this.centroid.set(0, 0, 0);
    for (let i = 0; i < refs.length; i++) {
      const ref = refs[i];
      const u = typeof ref === 'number' ? world?.entityById?.(ref) : ref;
      const ring = this.unitRings[i];
      if (!u || u.dead || u.destroyed || u.removed || !u.position) { ring.visible = false; continue; }
      const p = u.position;
      ring.visible = true;
      ring.position.set(p.x, (world?.heightAt?.(p.x, p.z) ?? p.y) + FX.ringLift, p.z);
      ring.scale.setScalar(FX.unitRingRadius * grow);
      centroid.x += p.x; centroid.y += p.y; centroid.z += p.z;
      live++;
      if (this.#project(p.x, p.y, p.z)) visibleOnScreen++;
    }
    if (this.point.on && this.pointRing) this.pointRing.scale.setScalar(this.point.r * grow);
    if (this.dotDirty) this.#placeDot();

    // arrows: only when something is highlighted and none of it is in view
    if (this.scaleDirty) this.#readHudScale(); // once after a resize (Hud applies the new --hud-scale in its own resize handler)
    if (live > 0 && visibleOnScreen === 0) {
      centroid.multiplyScalar(1 / live);
      this.#arrowTo(this.unitArrow, centroid.x, centroid.y, centroid.z);
    } else this.#hideArrow(this.unitArrow);
    if (this.point.on) {
      const p = this.point;
      if (this.#project(p.x, this.pointRing.position.y, p.z)) this.#hideArrow(this.pointArrow);
      else this.#arrowTo(this.pointArrow, p.x, this.pointRing.position.y, p.z);
    }
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.offGraphics?.();
    this.offGraphics = null;
    window.removeEventListener('resize', this._onResize);
    document.documentElement.classList.remove(FX.staticClass); // syncTutorialFx puts it back when a highlight needs it
    for (const ring of this.unitRings) this.scene?.remove(ring);
    if (this.pointRing) this.scene?.remove(this.pointRing);
    this.unitRings.length = 0;
    this.refs.length = 0;
    this.pointRing = null;
    this.ringGeometry.dispose();
    this.ringMaterial.dispose();
    this.unitArrow.el.remove();
    this.pointArrow.el.remove();
    this.dot?.remove();
    this.dot = null;
    this.scene = this.camera = this.minimap = this.world = null;
  }

  // ---------- internals ----------

  #makeRing() {
    const ring = new THREE.Mesh(this.ringGeometry, this.ringMaterial);
    ring.renderOrder = FX.ringRenderOrder;
    ring.visible = false;
    this.scene.add(ring);
    return ring;
  }

  /** Projects a world point into this.tmp (NDC); true when it is inside the visible area of the window (not behind the camera) */
  #project(x, y, z) {
    const v = this.tmp.set(x, y, z).project(this.camera);
    return v.z < FX.arrowOffscreenZ && Math.abs(v.x) <= 1 && Math.abs(v.y) <= 1;
  }

  /** Puts the arrow at the window edge in the direction of the world point */
  #arrowTo(arrow, x, y, z) {
    const v = this.tmp.set(x, y, z).project(this.camera);
    if (v.z >= FX.arrowOffscreenZ) { v.x = -v.x; v.y = -v.y; } // behind the camera: the opposite side
    const W = window.innerWidth;
    const H = window.innerHeight;
    const s = this.hudScale;
    const m = FX.arrowMarginPx * s;
    const top = m;
    const bottom = H - FX.arrowMarginBottomPx * s;
    const cx = W * HALF;
    const cy = (top + bottom) * HALF;
    const dx = (v.x * HALF + HALF) * W - cx;
    const dy = (HALF - v.y * HALF) * H - cy;
    const hx = Math.max(1, W * HALF - m);
    const hy = Math.max(1, (bottom - top) * HALF);
    const t = Math.min(dx === 0 ? Infinity : hx / Math.abs(dx), dy === 0 ? Infinity : hy / Math.abs(dy));
    const px = cx + dx * (Number.isFinite(t) ? t : 0);
    const py = cy + dy * (Number.isFinite(t) ? t : 0);
    const angle = Math.atan2(dy, dx);
    if (!arrow.on) { arrow.on = true; arrow.el.classList.add('on'); arrow.x = Infinity; }
    if (Math.abs(px - arrow.x) < FX.arrowMovePx && Math.abs(py - arrow.y) < FX.arrowMovePx && Math.abs(angle - arrow.angle) < FX.arrowMovePx / hx) return;
    arrow.x = px; arrow.y = py; arrow.angle = angle;
    arrow.el.style.transform = `translate(${px.toFixed(1)}px, ${py.toFixed(1)}px) rotate(${(angle % TAU).toFixed(3)}rad)`;
  }

  #hideArrow(arrow) {
    if (!arrow.on) return;
    arrow.on = false;
    arrow.el.classList.remove('on');
  }

  /** Dot on the minimap at the point (position inside #minimap; recomputed on setPoint and window resize) */
  #placeDot() {
    this.dotDirty = false;
    const mm = this.minimap;
    const canvas = mm?.canvas;
    const size = this.world?.map?.size;
    if (!this.point.on || !canvas || !size || !mm.el) { this.dot?.classList.remove('on'); return; }
    if (!this.dot || this.dot.parentElement !== mm.el) {   // the minimap element may have been rebuilt
      this.dot?.remove();
      this.dot = document.createElement('div');
      this.dot.className = 'tut-mini-dot';
      this.dot.style.width = this.dot.style.height = `${FX.minimapDotPx}px`;
      this.dot.style.zIndex = String(FX.minimapZIndex);
      mm.el.appendChild(this.dot);
    }
    const p = this.point;
    this.dot.style.left = `${canvas.offsetLeft + (p.x / size + HALF) * canvas.clientWidth}px`;
    this.dot.style.top = `${canvas.offsetTop + (p.z / size + HALF) * canvas.clientHeight}px`;
    this.dot.classList.add('on');
  }
}
