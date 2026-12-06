// STEEL MEN: Crew - lower cockpit console: a separate layer fixed to the screen (own scene + orthographic camera in
// CSS px, drawn after the world over a cleared depth buffer). Walk bob, shake and recoil never move it, so the levers
// stay under the thumbs. Left / right consoles are anchored to the screen edges (any aspect ratio), the centre strip
// stretches between them. The movement lever tilts with the throttle / turn input, the weapon stick with the aim
// motion; the two big trigger buttons (left / right arm) sink on a shot. Positions come from the control layout, so
// every lever / trigger sits exactly under its touch zone.

import * as THREE from 'three';
import { DEG_TO_RAD, approach, clamp } from '../sim/math.js';

export class CockpitConsole {
  /**
   * @param {object} cfg     COCKPIT_CONSOLE
   * @param {object} layout  control layout (controlLayout.js), updated in place on resize
   */
  constructor(cfg, layout) {
    this.cfg = cfg;
    this.layout = layout;
    this.scene = new THREE.Scene();
    this.camera = new THREE.OrthographicCamera(0, 1, 0, -1, 1, cfg.cameraFar);
    this.camera.position.z = cfg.cameraZ;

    this.scene.add(new THREE.HemisphereLight(cfg.hemiSky, cfg.hemiGround, cfg.hemiIntensity));
    const sun = new THREE.DirectionalLight(cfg.sunColor, cfg.sunIntensity);
    sun.position.set(cfg.sunDir.x, cfg.sunDir.y, cfg.sunDir.z);
    this.scene.add(sun);

    this.box = new THREE.BoxGeometry(1, 1, 1);
    this.cyl = new THREE.CylinderGeometry(1, 1, 1, cfg.buttonSegments);
    this.stickGeo = new THREE.CylinderGeometry(0.5, 0.5, 1, cfg.leverSegments);
    this.mat = {
      body: new THREE.MeshLambertMaterial({ color: cfg.color }),
      top: new THREE.MeshLambertMaterial({ color: cfg.topColor }),
      lever: new THREE.MeshLambertMaterial({ color: cfg.leverColor }),
      knob: new THREE.MeshLambertMaterial({ color: cfg.knobColor }),
      trigger: new THREE.MeshLambertMaterial({ color: cfg.triggerColor }),
      fire: new THREE.MeshLambertMaterial({ color: cfg.triggerFireColor, emissive: cfg.triggerFireColor, emissiveIntensity: cfg.fireEmissive }),
      button: new THREE.MeshLambertMaterial({ color: cfg.buttonColor }),
    };

    const mesh = (geo, mat) => { const m = new THREE.Mesh(geo, mat); this.scene.add(m); return m; };
    this.panelMove = mesh(this.box, this.mat.body);
    this.panelWeapon = mesh(this.box, this.mat.body);
    this.panelCenter = mesh(this.box, this.mat.body);
    this.stripMove = mesh(this.box, this.mat.top);
    this.stripWeapon = mesh(this.box, this.mat.top);
    this.stripCenter = mesh(this.box, this.mat.top);
    this.moveLever = this.makeLever(this.mat.knob, false);
    this.weaponLever = this.makeLever(this.mat.knob, true);
    this.triggers = [mesh(this.cyl, this.mat.trigger), mesh(this.cyl, this.mat.trigger)];
    for (const t of this.triggers) t.rotation.x = Math.PI / 2;
    this.centerButton = mesh(this.cyl, this.mat.button);
    this.centerButton.rotation.x = Math.PI / 2;

    // animated state
    this.moveX = 0; this.moveY = 0; this.aimX = 0; this.aimY = 0;
    this.fireTimers = [0, 0];
    this.pressLevel = [-1, -1];
    this.centerPressed = false;
    this.u = 1;
  }

  makeLever(knobMat, grip) {
    const base = new THREE.Group();     // rest lean towards the viewer
    const pivot = new THREE.Group();    // input tilt
    const stick = new THREE.Mesh(this.stickGeo, this.mat.lever);
    const knob = new THREE.Mesh(this.box, knobMat);
    pivot.add(stick, knob);
    base.add(pivot);
    this.scene.add(base);
    return { base, pivot, stick, knob, grip };
  }

  /** Re-anchors everything to the screen (call on resize, after the control layout was recomputed) */
  resize(w, h) {
    const c = this.cfg;
    const L = this.layout;
    const u = L.u;
    this.u = u;
    const cam = this.camera;
    cam.left = 0; cam.right = w; cam.top = 0; cam.bottom = -h;
    cam.updateProjectionMatrix();

    const sideW = c.sideWidth * u;
    const sideH = c.sideHeight * u;
    const depth = c.depthPx * u;
    const strip = c.stripHeight * u;
    const moveLeft = L.moveOnLeft;
    const moveX0 = moveLeft ? 0 : w - sideW;
    const weaponX0 = moveLeft ? w - sideW : 0;
    this.placeBox(this.panelMove, moveX0, h - sideH, sideW, sideH, depth, 0);
    this.placeBox(this.panelWeapon, weaponX0, h - sideH, sideW, sideH, depth, 0);
    this.placeBox(this.stripMove, moveX0, h - sideH, sideW, strip, depth, 1);
    this.placeBox(this.stripWeapon, weaponX0, h - sideH, sideW, strip, depth, 1);
    const centerW = w - 2 * sideW;
    const centerH = c.centerHeight * u;
    const showCenter = centerW > 0;
    this.panelCenter.visible = showCenter;
    this.stripCenter.visible = showCenter;
    if (showCenter) {
      this.placeBox(this.panelCenter, sideW, h - centerH, centerW, centerH, depth * c.centerDepthShare, 0);
      this.placeBox(this.stripCenter, sideW, h - centerH, centerW, strip, depth * c.centerDepthShare, 1);
    }

    this.placeLever(this.moveLever, L.moveLever, depth);
    this.placeLever(this.weaponLever, L.weaponLever, depth);
    this.placeButton(this.triggers[0], L.fireLeft, depth);
    this.placeButton(this.triggers[1], L.fireRight, depth);
    this.placeButton(this.centerButton, L.centerTorso, depth);
    this.pressLevel[0] = this.pressLevel[1] = -1;   // re-apply the press scale on the next update
  }

  /** Box from screen rect (x, y = top-left in CSS px), front face at z = depth / 2 (+ layer for strips) */
  placeBox(m, x, y, w, h, depth, layer) {
    m.scale.set(w, h, depth);
    m.position.set(x + w / 2, -(y + h / 2), layer);
  }

  placeLever(lever, at, depth) {
    const c = this.cfg;
    const u = this.u;
    const len = c.leverLength * u;
    const width = c.leverWidth * u;
    const knob = c.knobSize * u;
    lever.base.position.set(at.x, -at.y, depth / 2 + knob);
    lever.base.rotation.x = c.leverRestLeanDeg * DEG_TO_RAD;
    lever.stick.scale.set(width, len, width);
    lever.stick.position.y = len / 2;
    if (lever.grip) lever.knob.scale.set(knob * c.gripScale.x, knob * c.gripScale.y, knob * c.gripScale.z);
    else lever.knob.scale.set(knob, knob, knob);
    lever.knob.position.y = len;
  }

  placeButton(m, at, depth) {
    const r = at.r * this.cfg.buttonFaceShare;
    m.userData.r = r;
    m.userData.z = depth / 2 + this.cfg.triggerDepth * this.u / 2;
    m.scale.set(r, this.cfg.triggerDepth * this.u, r);
    m.position.set(at.x, -at.y, m.userData.z);
  }

  /** A shot of arm `ai` (from a FIRE event) */
  onFire(ai) { this.fireTimers[ai] = this.cfg.triggerFireSeconds; }

  /**
   * @param {number} dt frame seconds
   * @param {object} input { moveY, turnX, aimX (-1..1 right +), aimY (-1..1 up +), fireLeft, fireRight, center }
   */
  update(dt, input) {
    const c = this.cfg;
    const k = c.leverFollowPerSec * dt;
    this.moveX = approach(this.moveX, input.turnX, k);
    this.moveY = approach(this.moveY, input.moveY, k);
    this.aimX = approach(this.aimX, clamp(input.aimX, -1, 1), k);
    this.aimY = approach(this.aimY, clamp(input.aimY, -1, 1), k);
    const tilt = c.leverTiltDeg * DEG_TO_RAD;
    this.moveLever.pivot.rotation.set(-this.moveY * tilt, 0, -this.moveX * tilt);
    this.weaponLever.pivot.rotation.set(this.aimY * tilt, 0, -this.aimX * tilt);

    for (let i = 0; i < 2; i++) {
      if (this.fireTimers[i] > 0) this.fireTimers[i] -= dt;
      const held = i === 0 ? input.fireLeft : input.fireRight;
      const level = this.fireTimers[i] > 0 ? 1 : held ? c.triggerHoldShare : 0;
      if (level !== this.pressLevel[i]) {
        this.pressLevel[i] = level;
        this.setPressed(this.triggers[i], level, level === 1 ? this.mat.fire : this.mat.trigger);
      }
    }
    if (input.center !== this.centerPressed) {
      this.centerPressed = input.center;
      this.setPressed(this.centerButton, input.center ? 1 : 0, input.center ? this.mat.fire : this.mat.button);
    }
  }

  setPressed(m, level, mat) {
    const r = m.userData.r * (1 - (1 - this.cfg.pressedScale) * level);
    m.scale.x = r;
    m.scale.z = r;
    m.position.z = m.userData.z - this.cfg.triggerPressDepth * this.u * level;
    m.material = mat;
  }

  /** Back to rest (new round) */
  reset() {
    this.moveX = this.moveY = this.aimX = this.aimY = 0;
    this.fireTimers[0] = this.fireTimers[1] = 0;
  }

  dispose() {
    this.box.dispose();
    this.cyl.dispose();
    this.stickGeo.dispose();
    for (const m of Object.values(this.mat)) m.dispose();
    this.scene.clear();
  }
}
