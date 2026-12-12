// STEEL MEN: Crew - highlights of the map's places for the first Defense countdown and the intro flyover (block C79).
// Built from IntroFlyover.js buildMapPoints (the map's data, no map named anywhere):
//   - a light column over every portal (monster colour; a portal not open yet dimmer) - one InstancedMesh
//   - glowing arrows on the ground along the monster paths (flow field from each portal to the building), arrows of
//     merged paths left out - one InstancedMesh
//   - a pulsing ring round the building (team colour)
//   These show through the whole first countdown (wave 0) and go out when wave 1 starts; not on weak graphics
//   (ArenaView passes show = false). One material each: the pulse is its opacity (no allocation per frame).
//   - labels (HTML over the 3D, projected; only while the flyover plays: attachLabels / updateLabels / hideLabels):
//     "Portal 1 - opens first", "Gate A", "Last line", "Control room - must survive", "Bunker - you come back here",
//     "Service". A label shows only while its point is in the picture and near enough (the camera's stop: further).
// dispose() frees the geometries, materials and the label DOM.

import * as THREE from 'three';
import { ARENA_INTRO, BOOT_VIEW } from '../config.js';
import { INTRO_KIND } from './IntroFlyover.js';

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _c = new THREE.Color();
const _v = new THREE.Vector3();
const COLUMN_SEGMENTS = 16;
const RING_SEGMENTS = 64;
const TWO_PI = Math.PI * 2;
const HIDDEN = -1e6;   // label position "not shown"

export class MapMarkers {
  /**
   * @param {THREE.Scene} scene
   * @param {object} map        IntroFlyover.js buildMapPoints result
   * @param {object} o
   * @param {number} o.portalColor  monster / portal colour (hex)
   * @param {number} o.teamColor    own team colour (hex)
   * @param {object} [o.core]       world.defense.core (ring size), null = no ring
   * @param {(x: number, z: number) => number} [o.groundAt]  terrain height
   */
  constructor(scene, map, { portalColor, teamColor, core = null, groundAt = () => 0, cfg = ARENA_INTRO }) {
    this.scene = scene;
    this.map = map;
    this.cfg = cfg;
    const M = cfg.markers;
    this.time = 0;
    this.shown = false;
    this.openMask = -1;
    // portal columns
    const portals = map.points.filter((p) => p.kind === INTRO_KIND.PORTAL);
    this.portals = portals;
    this.portalColor = new THREE.Color(portalColor);
    this.columnGeo = new THREE.CylinderGeometry(1, 1, 1, COLUMN_SEGMENTS, 1, true).translate(0, 0.5, 0);
    this.columnMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: M.columnOpacity,
      blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false });
    this.columns = new THREE.InstancedMesh(this.columnGeo, this.columnMat, Math.max(1, portals.length));
    const height = Math.max(M.minColumnHeight, map.size * M.columnHeightShare);
    for (let i = 0; i < portals.length; i++) {
      const p = portals[i];
      const r = Math.max(M.minColumnRadius, (p.radius ?? 1) * M.columnRadiusShare);
      _m.compose(_p.set(p.x, p.ground, p.z), _q.identity(), _s.set(r, height, r));
      this.columns.setMatrixAt(i, _m);
      this.columns.setColorAt(i, this.portalColor);
    }
    this.columns.count = portals.length;
    this.columns.instanceMatrix.needsUpdate = true;
    this.columns.computeBoundingSphere();
    this.columns.frustumCulled = false;
    // path arrows (a flat arrow pointing -Z, laid on the ground)
    const sh = new THREE.Shape();
    const hl = M.arrowLength / 2, hw = M.arrowWidth / 2, sw = hw * M.arrowShaftShare;
    sh.moveTo(0, hl); sh.lineTo(hw, 0); sh.lineTo(sw, 0); sh.lineTo(sw, -hl);
    sh.lineTo(-sw, -hl); sh.lineTo(-sw, 0); sh.lineTo(-hw, 0); sh.closePath();
    this.arrowGeo = new THREE.ShapeGeometry(sh).rotateX(-Math.PI / 2);
    this.arrowMat = new THREE.MeshBasicMaterial({ color: portalColor, transparent: true, opacity: M.arrowOpacity,
      blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false });
    const arrows = placeArrows(map.paths, M, groundAt);
    this.arrows = new THREE.InstancedMesh(this.arrowGeo, this.arrowMat, Math.max(1, arrows.length / 4));
    for (let i = 0; i < arrows.length / 4; i++) {
      _e.set(0, arrows[i * 4 + 3], 0);
      _m.compose(_p.set(arrows[i * 4], arrows[i * 4 + 1], arrows[i * 4 + 2]), _q.setFromEuler(_e), _s.set(1, 1, 1));
      this.arrows.setMatrixAt(i, _m);
    }
    this.arrows.count = arrows.length / 4;
    this.arrows.instanceMatrix.needsUpdate = true;
    this.arrows.computeBoundingSphere();
    // ring round the building
    this.ring = null;
    if (core) {
      const r0 = Math.max(core.w, core.d) / 2 + M.ringGap;
      this.ringGeo = new THREE.RingGeometry(r0, r0 + M.ringWidth, RING_SEGMENTS).rotateX(-Math.PI / 2);
      this.ringMat = new THREE.MeshBasicMaterial({ color: teamColor, transparent: true, opacity: M.ringOpacity,
        blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false });
      this.ring = new THREE.Mesh(this.ringGeo, this.ringMat);
      this.ring.position.set(core.x, groundAt(core.x, core.z) + M.ringLift, core.z);
    }
    for (const o of [this.columns, this.arrows, this.ring]) if (o) { o.visible = false; scene.add(o); }
    this.labels = null;   // attachLabels
  }

  /**
   * Every frame: show = the highlights are wanted now (first countdown, not weak graphics); openMask = open portals
   * (portalState.js; a closed portal's column is dimmer)
   */
  update(dt, show, openMask) {
    if (show !== this.shown) {
      this.shown = show;
      for (const o of [this.columns, this.arrows, this.ring]) if (o) o.visible = show;
    }
    if (!show) return;
    const M = this.cfg.markers;
    this.time += dt;
    const k = 1 - M.pulseDepth * (0.5 + 0.5 * Math.sin(this.time * M.pulseHz * TWO_PI));
    this.columnMat.opacity = M.columnOpacity * k;
    this.arrowMat.opacity = M.arrowOpacity * k;
    if (this.ringMat) this.ringMat.opacity = M.ringOpacity * k;
    if (openMask !== this.openMask) {
      this.openMask = openMask;
      for (let i = 0; i < this.portals.length; i++) {
        const open = ((openMask >>> this.portals[i].portal) & 1) === 1;
        this.columns.setColorAt(i, _c.copy(this.portalColor).multiplyScalar(open ? 1 : M.closedShare));
      }
      if (this.columns.instanceColor) this.columns.instanceColor.needsUpdate = true;
    }
  }

  /** Label DOM for the flyover (container = the arena root); t = i18n */
  attachLabels(container, t) {
    if (this.labels) return;
    const L = this.cfg.labels;
    const layer = document.createElement('div');
    layer.style.cssText = 'position:absolute;inset:0;pointer-events:none;overflow:hidden;';
    layer.style.zIndex = String(BOOT_VIEW.zIndex + this.cfg.zIndexOffset);
    const items = this.map.points.map((p) => {
      const e = document.createElement('div');
      const s = e.style;
      s.position = 'absolute'; s.left = '0'; s.top = '0'; s.whiteSpace = 'nowrap'; s.display = 'none';
      s.fontSize = `${L.fontPx}px`; s.padding = L.padding; s.borderRadius = `${L.radiusPx}px`;
      s.background = L.background; s.textShadow = L.textShadow; s.color = L.textColor;
      s.borderLeft = `3px solid ${L.colors[p.kind] ?? L.textColor}`;
      e.textContent = t(p.key, p.params ?? undefined);
      layer.appendChild(e);
      // rx / ry = this frame's anchor, w / h = size (measured once when first shown), mark = placed in frame `mark`
      return { e, x: HIDDEN, y: HIDDEN, on: false, rx: 0, ry: 0, fy: 0, w: 0, h: 0, mark: -1 };
    });
    container.appendChild(layer);
    this.labels = { layer, items, frame: 0 };
  }

  /**
   * Places the labels for this frame's camera (w / h = CSS px of the view); stop = index of the point the camera stops
   * at (shown further away, -1 none). DOM written only on change.
   */
  updateLabels(camera, w, h, stop) {
    const lb = this.labels;
    if (!lb) return;
    const L = this.cfg.labels;
    const far = this.map.size * L.maxDistShare, farStop = this.map.size * L.focusDistShare;
    const cam = camera.position;
    const pts = this.map.points;
    const n = pts.length;
    // 1. anchors of this frame (shown / hidden written at once; a label's size is read once, when first shown)
    for (let i = 0; i < n; i++) {
      const p = pts[i];
      const it = lb.items[i];
      const d = Math.hypot(p.x - cam.x, p.y - cam.y, p.z - cam.z);
      let on = d <= (i === stop ? farStop : far);
      if (on) {
        _v.set(p.x, p.y, p.z).project(camera);
        on = _v.z > -1 && _v.z < 1 && Math.abs(_v.x) <= 1 && Math.abs(_v.y) <= 1;
        if (on) {
          it.rx = Math.round(((_v.x + 1) / 2) * w / L.pxStep) * L.pxStep;
          it.ry = Math.round(((1 - _v.y) / 2) * h / L.pxStep) * L.pxStep;
        }
      }
      if (on !== it.on) {
        it.on = on;
        it.e.style.display = on ? 'block' : 'none';
        if (on && it.w === 0) { it.w = it.e.offsetWidth; it.h = it.e.offsetHeight; }
      }
    }
    // 2. [C79 QA] declutter on the screen: the camera's stop first, then the data order; a label that would overlap one
    // placed before it moves up above that one (no allocation: marks per frame)
    const frame = ++lb.frame;
    for (let q = -1; q < n; q++) {
      const i = q < 0 ? stop : q;
      if (i < 0 || i >= n || (q >= 0 && i === stop)) continue;
      const it = lb.items[i];
      if (!it.on) continue;
      let y = it.ry;   // bottom edge (the label hangs above its anchor)
      for (let guard = 0, moved = true; moved && guard < n; guard++) {
        moved = false;
        for (let j = 0; j < n; j++) {
          const o = lb.items[j];
          if (o.mark !== frame || Math.abs(o.rx - it.rx) * 2 >= o.w + it.w) continue;
          if (y > o.fy - o.h - L.stackGapPx && y - it.h < o.fy + L.stackGapPx) { y = o.fy - o.h - L.stackGapPx; moved = true; }
        }
      }
      it.fy = y;
      it.mark = frame;
      if (it.rx !== it.x || y !== it.y) {
        it.x = it.rx; it.y = y;
        it.e.style.transform = `translate(${it.x}px, ${y}px) translate(-50%, -100%)`;
      }
    }
  }

  /** The flyover ended: the labels go (the 3D highlights stay for the countdown) */
  hideLabels() {
    if (!this.labels) return;
    this.labels.layer.remove();
    this.labels = null;
  }

  dispose() {
    this.hideLabels();
    for (const o of [this.columns, this.arrows, this.ring]) if (o) this.scene.remove(o);
    this.columns.dispose();
    this.arrows.dispose();
    this.columnGeo.dispose(); this.columnMat.dispose();
    this.arrowGeo.dispose(); this.arrowMat.dispose();
    this.ringGeo?.dispose(); this.ringMat?.dispose();
  }
}

/**
 * Arrow placements along the paths: Float32Array-like list [x, y, z, yaw] x arrows, every arrowSpacing m, an arrow near
 * another one (merged paths) left out, at most arrowMax
 */
function placeArrows(paths, M, groundAt) {
  const out = [];
  const near = M.arrowSpacing * M.arrowDedupeShare;
  for (const path of paths) {
    let run = 0;   // the first arrow one spacing from the portal ([C79 QA]: was at the portal itself)
    for (let k = 0; k + 3 < path.length; k += 2) {
      const x0 = path[k], z0 = path[k + 1], x1 = path[k + 2], z1 = path[k + 3];
      const seg = Math.hypot(x1 - x0, z1 - z0);
      if (seg < 1e-6) continue;
      let at = M.arrowSpacing - run;   // distance into this segment of the next arrow
      while (at <= seg) {
        if (out.length / 4 >= M.arrowMax) return out;
        const f = at / seg;
        const x = x0 + (x1 - x0) * f, z = z0 + (z1 - z0) * f;
        let dup = false;
        for (let j = 0; j < out.length; j += 4) if (Math.hypot(out[j] - x, out[j + 2] - z) < near) { dup = true; break; }
        if (!dup) out.push(x, groundAt(x, z) + M.arrowLift, z, Math.atan2(-(x1 - x0), -(z1 - z0)));
        at += M.arrowSpacing;
      }
      run = seg - (at - M.arrowSpacing);
    }
  }
  return out;
}
