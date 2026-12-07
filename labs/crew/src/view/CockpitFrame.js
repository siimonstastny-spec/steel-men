// STEEL MEN: Crew - upper cockpit frame (window struts). A child of the world camera, so it moves with the head;
// with walk bob it lags a little behind the view (COCKPIT_FRAME / ARENA_VIEW.bobFrameFactor). Grey boxes for the PoC.
// Block C10: the canopy above the top bar (roof with two cabin lights, setLights) and the viewport shutter (two
// plates closing from the top and the bottom, setShutter) - the 3D counterpart of the C9 boot shutter. Node names:
// frame_strut_L / frame_strut_R / frame_top / roof / cabin_light_L / cabin_light_R / shutter_top / shutter_bottom.

import * as THREE from 'three';
import { clamp } from '../sim/math.js';

export class CockpitFrame {
  /**
   * @param {THREE.PerspectiveCamera} camera
   * @param {object} cfg COCKPIT_FRAME
   * @param {object} [top] COCKPIT_TOP (block C10); without it no canopy / shutter
   */
  constructor(camera, cfg, top = null) {
    this.cfg = cfg;
    this.topCfg = top;
    this.camera = camera;
    this.group = new THREE.Group();
    this.group.name = 'frame';
    this.geometry = new THREE.BoxGeometry(1, 1, 1);
    this.material = new THREE.MeshLambertMaterial({ color: cfg.color });
    this.left = new THREE.Mesh(this.geometry, this.material);
    this.right = new THREE.Mesh(this.geometry, this.material);
    this.top = new THREE.Mesh(this.geometry, this.material);
    this.left.name = 'frame_strut_L';
    this.right.name = 'frame_strut_R';
    this.top.name = 'frame_top';
    const parts = [this.left, this.right, this.top];
    this.shutter = 0;
    this.extraMats = [];
    if (top) {
      const roofMat = new THREE.MeshLambertMaterial({ color: top.roofColor });
      this.lightMat = new THREE.MeshLambertMaterial({ color: top.lightColor, emissive: top.lightColor,
        emissiveIntensity: top.lightEmissive });
      this.shutterMat = new THREE.MeshLambertMaterial({ color: top.shutterColor });
      this.extraMats.push(roofMat, this.lightMat, this.shutterMat);
      const named = (mat, name) => { const m = new THREE.Mesh(this.geometry, mat); m.name = name; parts.push(m); return m; };
      this.roof = named(roofMat, 'roof');
      this.lights = [named(this.lightMat, 'cabin_light_L'), named(this.lightMat, 'cabin_light_R')];
      this.plates = [named(this.shutterMat, 'shutter_top'), named(this.shutterMat, 'shutter_bottom')];
      for (const p of this.plates) p.visible = false;
    }
    for (const m of parts) {
      m.renderOrder = 10;
      m.frustumCulled = false;
      this.group.add(m);
    }
    this.hh = 1;
    this.hw = 1;
    camera.add(this.group);
  }

  /** Fits the struts to the view (call on resize / fov change) */
  layout() {
    const c = this.cfg;
    const cam = this.camera;
    const d = c.depth;
    const hh = d * Math.tan((cam.fov * Math.PI) / 360);
    const hw = hh * cam.aspect;
    const sw = c.strutWidth;
    const lean = Math.atan2(c.slant * hw, 2 * hh);
    // side struts: full height, leaning inwards at the top
    const sideH = (2 * hh) / Math.cos(lean) + sw;
    this.left.scale.set(sw, sideH, sw);
    this.left.position.set(-c.sideStrutX * hw, 0, -d);
    this.left.rotation.z = -lean;
    this.right.scale.set(sw, sideH, sw);
    this.right.position.set(c.sideStrutX * hw, 0, -d);
    this.right.rotation.z = lean;
    // top bar across the window
    this.top.scale.set(2 * hw + sw, c.topBarHeight, sw);
    this.top.position.set(0, c.topBarY * hh + c.topBarHeight / 2, -d);
    this.hh = hh;
    this.hw = hw;
    if (!this.topCfg) return;

    // canopy: roof from the top bar's upper edge to beyond the view's top edge, two cabin lights under it
    const t = this.topCfg;
    const roofBottom = c.topBarY * hh + c.topBarHeight;
    const roofH = Math.max(0, hh * t.roofOverscan - roofBottom);
    this.roof.scale.set(2 * hw * t.roofOverscan, roofH, sw);
    this.roof.position.set(0, roofBottom + roofH / 2, -d - t.roofDepthShift);
    for (let i = 0; i < 2; i++) {
      const l = this.lights[i];
      l.scale.set(t.lightSize.x, t.lightSize.y, t.lightSize.z);
      l.position.set((i === 0 ? -1 : 1) * t.lightX * hw, roofBottom + t.lightSize.y, -d + sw / 2);
    }
    this.setShutter(this.shutter);
  }

  /**
   * Viewport shutter: 0 = open (plates hidden), 1 = closed (the plates meet at the view's centre). Visual only; the
   * C9 boot sequence may drive it (see docs/notes/c10-cockpit.md).
   */
  setShutter(k) {
    this.shutter = clamp(k, 0, 1);
    if (!this.plates) return;
    const t = this.topCfg;
    const hh = this.hh, hw = this.hw;
    const d = this.cfg.depth - t.shutterDepthShift;
    const ph = hh + t.shutterOverlap;               // plate height: half the view + the overlap
    const travel = (1 - this.shutter) * ph * t.shutterOverscan;
    for (let i = 0; i < 2; i++) {
      const p = this.plates[i];
      const dir = i === 0 ? 1 : -1;                  // top plate comes down, bottom plate comes up
      p.visible = this.shutter > 0;
      p.scale.set(2 * hw * t.shutterOverscan, ph, this.cfg.strutWidth / 2);
      p.position.set(0, dir * (ph / 2 - t.shutterOverlap + travel), -d);
    }
  }

  /** Cabin lights 0..1 (block C9: the lights come up with the reactor) */
  setLights(k) {
    if (this.lightMat) this.lightMat.emissiveIntensity = clamp(k, 0, 1) * this.topCfg.lightEmissive;
  }

  /** Bob offset of the head (camera space, metres): the frame lags by `factor` of it */
  setBob(offsetY, factor) {
    this.group.position.y = -offsetY * factor;
  }

  dispose() {
    this.camera.remove(this.group);
    this.geometry.dispose();
    this.material.dispose();
    for (const m of this.extraMats) m.dispose();
  }
}
