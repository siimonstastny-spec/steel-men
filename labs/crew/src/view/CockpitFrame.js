// STEEL MEN: Crew - upper cockpit frame (window struts). A child of the world camera, so it moves with the head;
// with walk bob it lags a little behind the view (COCKPIT_FRAME / ARENA_VIEW.bobFrameFactor). Grey boxes for the PoC.

import * as THREE from 'three';

export class CockpitFrame {
  /**
   * @param {THREE.PerspectiveCamera} camera
   * @param {object} cfg COCKPIT_FRAME
   */
  constructor(camera, cfg) {
    this.cfg = cfg;
    this.camera = camera;
    this.group = new THREE.Group();
    this.geometry = new THREE.BoxGeometry(1, 1, 1);
    this.material = new THREE.MeshLambertMaterial({ color: cfg.color });
    this.left = new THREE.Mesh(this.geometry, this.material);
    this.right = new THREE.Mesh(this.geometry, this.material);
    this.top = new THREE.Mesh(this.geometry, this.material);
    for (const m of [this.left, this.right, this.top]) {
      m.renderOrder = 10;
      m.frustumCulled = false;
      this.group.add(m);
    }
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
  }

  /** Bob offset of the head (camera space, metres): the frame lags by `factor` of it */
  setBob(offsetY, factor) {
    this.group.position.y = -offsetY * factor;
  }

  dispose() {
    this.camera.remove(this.group);
    this.geometry.dispose();
    this.material.dispose();
  }
}
