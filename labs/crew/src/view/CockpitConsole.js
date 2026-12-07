// STEEL MEN: Crew - lower cockpit console: a separate layer fixed to the screen (own scene + orthographic camera in
// CSS px, drawn after the world over a cleared depth buffer). Walk bob, shake and recoil never move it, so the levers
// stay under the thumbs. Left / right consoles are anchored to the screen edges (any aspect ratio), the centre strip
// stretches between them. The movement lever tilts with the throttle / turn input, the weapon stick with the aim
// motion; the two big trigger buttons (left / right arm) sink on a shot. Positions come from the control layout, so
// every lever / trigger sits exactly under its touch zone.
// Block C10: the instrument screens (heat, energy triangle, shield + schematic, radar) sit on a panel in the centre gap
// (or split above the side consoles on narrow aspect ratios, cockpit/screens.js layoutScreens): one atlas
// CanvasTexture painted by the HUD's CockpitInstruments, all screens in one merged quad mesh = one draw call; the
// texture is re-uploaded only when the painter bumped screens.version. Parts carry fixed node names (console_legs,
// console_torso, console_center, lever_legs, lever_torso, trigger_L, trigger_R, button_center, bezel_0/1, screens) -
// see docs/notes/c10-blender-spec.md.
// Block C12: optional model (COCKPIT_MODELS.console, console.glb, 1 unit = u): loaded here, placed by the same layout as
// the placeholders (which stay on a load error). Static parts (side consoles, centre strip stretched in x, bezels, lever
// boots) are merged per material on resize (PartBatch: one draw call per material); lever sticks tilt on their pivot,
// triggers / centre button sink along their axis and light their body cap (emissive). The model's screen quads are
// not drawn: the merged atlas quad mesh lies on the same rects (one draw call, also in split mode).

import * as THREE from 'three';
import { DEG_TO_RAD, approach, clamp, lerp } from '../sim/math.js';
import { layoutScreens } from './cockpit/screens.js';
import { disposeCockpitScene, loadCockpitPart } from './cockpit/cockpitModels.js';
import { GLOW_PREFIX, PartBatch, addPartMeshes, collectPart, findPart, paintScene } from './cockpit/modelParts.js';

const QUAD_VERTS = 4;
const QUAD_INDEX = [0, 2, 1, 2, 3, 1];
const MODEL_LEVERS = ['lever_legs', 'lever_torso'];               // index = moveLever / weaponLever
const MODEL_BUTTONS = ['trigger_L', 'trigger_R', 'button_center']; // index = fireLeft / fireRight / centerTorso
const BODY_PREFIX = /^body/i;

// scratch (resize only)
const _mat = new THREE.Matrix4();
const _pos = new THREE.Vector3();
const _scl = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _eul = new THREE.Euler();

/** Matrix of a placed part: position, rotation about x, scale (resize only) */
function placed(x, y, z, rx, sx, sy, sz) {
  return _mat.compose(_pos.set(x, y, z), _quat.setFromEuler(_eul.set(rx, 0, 0)), _scl.set(sx, sy, sz));
}

export class CockpitConsole {
  /**
   * @param {object} cfg     COCKPIT_CONSOLE
   * @param {object} layout  control layout (controlLayout.js), updated in place on resize
   * @param {{ screens?: object, modelPath?: string, teamColor?: number }} [opts]  screens = CockpitScreens
   *   (cockpit/screens.js; without it no screen panel); modelPath = console.glb (COCKPIT_MODELS.console, null =
   *   placeholders); teamColor = paint of the model's team* materials
   */
  constructor(cfg, layout, { screens = null, modelPath = null, teamColor = null } = {}) {
    this.cfg = cfg;
    this.layout = layout;
    this.disposed = false;
    this.w = 1; this.h = 1;
    this.model = null;           // C12: loaded parts (applyModel), null = placeholders
    this.modelScene = null;
    this.ownedMats = [];         // team / cap clones of the model materials
    this.glowMats = [];          // model glow materials { mat, base } (follow the screen power)
    this.power = 1;
    if (modelPath) {
      loadCockpitPart(modelPath).then((scene) => this.applyModel(scene, teamColor));
    }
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
    this.panelMove.name = 'console_legs';
    this.panelWeapon.name = 'console_torso';
    this.panelCenter.name = 'console_center';
    this.moveLever.base.name = 'lever_legs';
    this.moveLever.pivot.name = 'lever_legs_pivot';
    this.weaponLever.base.name = 'lever_torso';
    this.weaponLever.pivot.name = 'lever_torso_pivot';
    this.triggers[0].name = 'trigger_L';
    this.triggers[1].name = 'trigger_R';
    this.centerButton.name = 'button_center';

    // instrument screens (block C10)
    this.screens = screens;
    this.bezels = [];
    this.screenMesh = null;
    this.texVersion = -1;
    if (screens) this.buildScreens(mesh);

    // animated state
    this.moveX = 0; this.moveY = 0; this.aimX = 0; this.aimY = 0;
    this.fireTimers = [0, 0];
    this.pressLevel = [-1, -1];
    this.centerPressed = false;
    this.u = 1;
  }

  /** Bezel panels + one merged quad mesh for every screen; uv = the screen's atlas rect (fixed) */
  buildScreens(mesh) {
    const s = this.screens;
    const ids = s.cfg.order;
    for (let i = 0; i < s.groups.length; i++) {
      const b = mesh(this.box, this.mat.top);
      b.name = `bezel_${i}`;
      b.visible = false;
      this.bezels.push(b);
    }
    this.screenTex = new THREE.CanvasTexture(s.canvas);
    this.screenTex.colorSpace = THREE.SRGBColorSpace;
    this.screenTex.generateMipmaps = false;
    this.screenTex.minFilter = THREE.LinearFilter;
    this.screenMat = new THREE.MeshBasicMaterial({ map: this.screenTex, toneMapped: false });
    const geo = new THREE.BufferGeometry();
    const n = ids.length * QUAD_VERTS;
    this.screenPos = new THREE.BufferAttribute(new Float32Array(n * 3), 3);
    this.screenPos.setUsage(THREE.DynamicDrawUsage);
    const uv = new Float32Array(n * 2);
    const index = [];
    const cw = s.canvas.width, ch = s.canvas.height;
    ids.forEach((id, q) => {
      const a = s.atlas[id];
      const u0 = a.x / cw, u1 = (a.x + a.w) / cw;
      const v1 = 1 - a.y / ch, v0 = 1 - (a.y + a.h) / ch;   // canvas y down, texture v up (flipY)
      // vertex order: top-left, top-right, bottom-left, bottom-right
      uv.set([u0, v1, u1, v1, u0, v0, u1, v0], q * QUAD_VERTS * 2);
      for (const k of QUAD_INDEX) index.push(q * QUAD_VERTS + k);
    });
    geo.setAttribute('position', this.screenPos);
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setIndex(index);
    this.screenGeo = geo;
    this.screenMesh = new THREE.Mesh(geo, this.screenMat);
    this.screenMesh.name = 'screens';
    this.screenMesh.frustumCulled = false;
    this.scene.add(this.screenMesh);
  }

  /** Lays the screens out (cockpit/screens.js) and moves the bezels / quads there */
  placeScreens(w, h, depth) {
    const s = this.screens;
    layoutScreens(s, w, h, this.layout, this.cfg);
    const bezelDepth = s.cfg.bezelDepth * this.u;
    const z0 = depth / 2;   // bezels stand on the console front
    s.groups.forEach((g, i) => {
      const b = this.bezels[i];
      b.visible = g.on && !this.model;
      if (g.on) this.placeBox(b, g.x, g.y, g.w, g.h, bezelDepth, 0);
      b.position.z = z0 + bezelDepth / 2;
    });
    // screen quads 1 px in front of the bezel (the model bezel's bed front, else the placeholder's front face)
    const front = this.model ? this.model.bezel.box.max.z * this.u : bezelDepth / 2;
    const zq = z0 + bezelDepth / 2 + front + 1;
    const pos = this.screenPos.array;
    s.cfg.order.forEach((id, q) => {
      const r = s.rects[id];
      const o = q * QUAD_VERTS * 3;
      const x0 = r.on ? r.x : 0, x1 = r.on ? r.x + r.w : 0;
      const y0 = r.on ? -r.y : 0, y1 = r.on ? -(r.y + r.h) : 0;
      pos[o] = x0; pos[o + 1] = y0; pos[o + 2] = zq;
      pos[o + 3] = x1; pos[o + 4] = y0; pos[o + 5] = zq;
      pos[o + 6] = x0; pos[o + 7] = y1; pos[o + 8] = zq;
      pos[o + 9] = x1; pos[o + 10] = y1; pos[o + 11] = zq;
    });
    this.screenPos.needsUpdate = true;
  }

  /** Screen brightness 0..1 (block C9 start sequence: the screens come up with the reactor) */
  setScreenPower(k) {
    this.power = clamp(k, 0, 1);
    if (this.screenMat) this.screenMat.color.setScalar(lerp(this.screens.cfg.powerOff, 1, this.power));
    for (const g of this.glowMats) g.mat.emissiveIntensity = g.base * this.power;   // C12: model indicator lamps
  }

  // ------------------------------------------------------------------------------------------------ model (C12)

  /**
   * console.glb loaded: collects the parts (node names: docs/notes/c12-cockpit-models.md), paints team* materials,
   * builds the moving parts and hides the placeholders. A missing part keeps the placeholders.
   */
  applyModel(scene, teamColor) {
    if (!scene) return;
    if (this.disposed) { disposeCockpitScene(scene); return; }
    paintScene(scene, teamColor, this.ownedMats);
    const part = (name, skipScreens = false) => collectPart(findPart(scene, name), null, skipScreens);
    const levers = MODEL_LEVERS.map((name) => {
      const node = findPart(scene, name);
      const pivot = findPart(node, `${name}_pivot`);
      return { boot: collectPart(node, pivot ? [pivot] : null), stick: collectPart(pivot) };
    });
    const M = {
      legs: part('console_legs'), torso: part('console_torso'), center: part('console_center'),
      bezel: part('bezel_0', true), levers, buttons: MODEL_BUTTONS.map((name) => part(name)),
    };
    const parts = [M.legs, M.torso, M.center, M.bezel, ...levers.map((l) => l.boot), ...levers.map((l) => l.stick),
      ...M.buttons];
    if (parts.some((p) => !p || !p.meshes.length)) {
      console.warn('[crew] console model incomplete, placeholders kept');
      for (const m of this.ownedMats) m.dispose();
      this.ownedMats.length = 0;
      disposeCockpitScene(scene);
      return;
    }
    this.modelScene = scene;
    // indicator lamps (glow*) follow the screen power
    const seen = new Set();
    for (const p of parts) for (const s of p.meshes) {
      if (seen.has(s.material) || !GLOW_PREFIX.test(s.material.name ?? '')) continue;
      seen.add(s.material);
      this.glowMats.push({ mat: s.material, base: s.material.emissiveIntensity ?? 1 });
    }
    this.setScreenPower(this.power);
    // lever sticks under the placeholder pivots (they tilt), scaled to u in resize
    M.sticks = levers.map((l, i) => {
      const g = new THREE.Group();
      addPartMeshes(l.stick, g);
      (i === 0 ? this.moveLever : this.weaponLever).pivot.add(g);
      return g;
    });
    // triggers / centre button: own group each, the body cap a clone that lights up on a shot
    const fire = new THREE.Color(this.cfg.triggerFireColor);
    M.press = M.buttons.map((p) => {
      const swap = new Map();
      const caps = [];
      for (const s of p.meshes) {
        if (swap.has(s.material) || !BODY_PREFIX.test(s.material.name ?? '')) continue;
        const cap = s.material.clone();
        if (cap.emissive) { cap.emissive.copy(fire); cap.emissiveIntensity = 0; }
        swap.set(s.material, cap);
        caps.push(cap);
        this.ownedMats.push(cap);
      }
      const group = new THREE.Group();
      addPartMeshes(p, group, swap);
      this.scene.add(group);
      const b = p.box;
      return { group, caps, r: Math.max(1e-6, (b.max.x - b.min.x) / 2), back: -b.min.z, z: 0, level: -1 };
    });
    M.batch = new PartBatch(this.scene);
    this.model = M;
    this.resize(this.w, this.h);
  }

  /** Static model parts merged per material, moving parts placed (end of resize, after placeScreens) */
  layoutModel(w, h, depth, moveX0, weaponX0, centerW, showCenter) {
    const c = this.cfg;
    const L = this.layout;
    const M = this.model;
    const u = this.u;
    const sideW = c.sideWidth * u, sideH = c.sideHeight * u, centerH = c.centerHeight * u;
    const b = M.batch;
    b.begin();
    b.add(M.legs, placed(moveX0 + sideW / 2, -(h - sideH / 2), 0, 0, u, u, u));
    b.add(M.torso, placed(weaponX0 + sideW / 2, -(h - sideH / 2), 0, 0, u, u, u));
    if (showCenter) {
      const cw = M.center.box.max.x - M.center.box.min.x;   // the strip stretches in x only (constant cross-section)
      b.add(M.center, placed(sideW + centerW / 2, -(h - centerH / 2), 0, 0, centerW / cw, u, u));
    }
    if (this.screens) {
      const bz = depth / 2 + this.screens.cfg.bezelDepth * u / 2;
      const bw = M.bezel.box.max.x - M.bezel.box.min.x, bh = M.bezel.box.max.y - M.bezel.box.min.y;
      for (const g of this.screens.groups) {
        if (g.on) b.add(M.bezel, placed(g.x + g.w / 2, -(g.y + g.h / 2), bz, 0, g.w / bw, g.h / bh, u));
      }
    }
    const lean = c.leverRestLeanDeg * DEG_TO_RAD;
    const leverAt = [L.moveLever, L.weaponLever];
    for (let i = 0; i < 2; i++) {
      const at = leverAt[i];
      b.add(M.levers[i].boot, placed(at.x, -at.y, depth / 2 + c.knobSize * u, lean, u, u, u));
      M.sticks[i].scale.setScalar(u);
    }
    b.end();
    const buttonAt = [L.fireLeft, L.fireRight, L.centerTorso];
    for (let i = 0; i < M.press.length; i++) {
      const p = M.press[i];
      const at = buttonAt[i];
      const s = (at.r * c.buttonFaceShare) / p.r;   // drawn radius as the placeholder: under its touch zone
      p.z = depth / 2 + p.back * u;
      p.group.scale.set(s, s, u);
      p.group.position.set(at.x, -at.y, p.z);
      p.level = -1;
    }
  }

  /** Placeholder meshes off while the model is shown */
  hidePlaceholders() {
    for (const m of [this.panelMove, this.panelWeapon, this.panelCenter, this.stripMove, this.stripWeapon,
      this.stripCenter, this.moveLever.stick, this.moveLever.knob, this.weaponLever.stick, this.weaponLever.knob,
      ...this.triggers, this.centerButton, ...this.bezels]) m.visible = false;
  }

  /** Model trigger / button i (0 = left, 1 = right, 2 = centre): sunk by `level`, cap lit while `lit` */
  pressModel(i, level, lit) {
    const p = this.model.press[i];
    if (p.level === level) return;
    p.level = level;
    p.group.position.z = p.z - this.cfg.triggerPressDepth * this.u * level;
    for (const cap of p.caps) cap.emissiveIntensity = lit ? this.cfg.fireEmissive : 0;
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
    this.w = w; this.h = h;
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
    if (this.screens) this.placeScreens(w, h, depth);
    if (this.model) {
      this.hidePlaceholders();
      this.layoutModel(w, h, depth, moveX0, weaponX0, centerW, showCenter);
      this.centerPressed = !this.centerPressed;     // re-apply the centre button press on the next update
    }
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
    if (this.screens && this.screens.version !== this.texVersion) {
      this.texVersion = this.screens.version;
      this.screenTex.needsUpdate = true;
    }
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
        if (this.model) this.pressModel(i, level, level === 1);
      }
    }
    if (input.center !== this.centerPressed) {
      this.centerPressed = input.center;
      this.setPressed(this.centerButton, input.center ? 1 : 0, input.center ? this.mat.fire : this.mat.button);
      if (this.model) this.pressModel(2, input.center ? 1 : 0, input.center);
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
    this.disposed = true;
    if (this.model) this.model.batch.dispose();   // merged copies (own geometries)
    for (const m of this.ownedMats) m.dispose();
    this.ownedMats.length = 0;
    disposeCockpitScene(this.modelScene);         // the loaded geometries / materials the moving parts share
    this.modelScene = null;
    this.model = null;
    this.box.dispose();
    this.cyl.dispose();
    this.stickGeo.dispose();
    for (const m of Object.values(this.mat)) m.dispose();
    if (this.screenMesh) {
      this.screenGeo.dispose();
      this.screenMat.dispose();
      this.screenTex.dispose();
    }
    this.scene.clear();
  }
}
