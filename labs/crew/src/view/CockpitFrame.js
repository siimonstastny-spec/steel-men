// STEEL MEN: Crew - upper cockpit frame (window struts). A child of the world camera, so it moves with the head;
// with walk bob it lags a little behind the view (COCKPIT_FRAME / ARENA_VIEW.bobFrameFactor). Grey boxes for the PoC.
// Block C10: the canopy above the top bar (roof with two cabin lights, setLights) and the viewport shutter (two
// plates closing from the top and the bottom, setShutter) - the 3D counterpart of the C9 boot shutter. Node names:
// frame_strut_L / frame_strut_R / frame_top / roof / cabin_light_L / cabin_light_R / shutter_top / shutter_bottom.
// Block C12: optional model (COCKPIT_MODELS.frame, frame.glb, metres, parts centred): loaded here, placed and stretched
// by the same layout (struts stretched in height and leaned by the code, top bar / roof / shutter stretched in width;
// their cross-sections are constant). Static parts are merged per material on layout (PartBatch); the two shutter
// plates move (same x / y scale, teeth interlock at the seam); the glow* lenses follow setLights. Load error =
// placeholders.

import * as THREE from 'three';
import { clamp } from '../sim/math.js';
import { disposeCockpitScene, loadCockpitPart } from './cockpit/cockpitModels.js';
import { GLOW_PREFIX, PartBatch, addPartMeshes, collectPart, findPart, paintScene } from './cockpit/modelParts.js';

const FRAME_RENDER_ORDER = 10;
const SHUTTER_TOOTH_PER_OVERLAP = 2;   // model shutter teeth are 2 x COCKPIT_TOP.shutterOverlap deep (c12 note)

// scratch (layout only)
const _mat = new THREE.Matrix4();
const _pos = new THREE.Vector3();
const _scl = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _eul = new THREE.Euler();

/** Matrix of a placed part: position, rotation about z, scale (layout only) */
function placed(x, y, z, rz, sx, sy, sz) {
  return _mat.compose(_pos.set(x, y, z), _quat.setFromEuler(_eul.set(0, 0, rz)), _scl.set(sx, sy, sz));
}

const sizeX = (p) => p.box.max.x - p.box.min.x;
const sizeY = (p) => p.box.max.y - p.box.min.y;

export class CockpitFrame {
  /**
   * @param {THREE.PerspectiveCamera} camera
   * @param {object} cfg COCKPIT_FRAME
   * @param {object} [top] COCKPIT_TOP (block C10); without it no canopy / shutter
   * @param {{ modelPath?: string, teamColor?: number }} [opts] frame.glb (COCKPIT_MODELS.frame, null = placeholders;
   *   used only with `top`), paint of its team* materials
   */
  constructor(camera, cfg, top = null, { modelPath = null, teamColor = null } = {}) {
    this.cfg = cfg;
    this.topCfg = top;
    this.camera = camera;
    this.disposed = false;
    this.model = null;           // C12: loaded parts (applyModel), null = placeholders
    this.modelScene = null;
    this.ownedMats = [];
    this.glowMats = [];          // { mat, base } of the cabin light lenses
    this.lightLevel = 1;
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
    this.parts = parts;
    this.hh = 1;
    this.hw = 1;
    camera.add(this.group);
    if (modelPath && top) loadCockpitPart(modelPath).then((scene) => this.applyModel(scene, teamColor));
  }

  /**
   * frame.glb loaded: collects the parts (node names: docs/notes/c12-cockpit-models.md), paints team* materials, builds
   * the shutter plates and hides the placeholders. A missing part keeps the placeholders.
   */
  applyModel(scene, teamColor) {
    if (!scene) return;
    if (this.disposed) { disposeCockpitScene(scene); return; }
    paintScene(scene, teamColor, this.ownedMats);
    const part = (name) => collectPart(findPart(scene, name));
    const M = {
      struts: [part('frame_strut_L'), part('frame_strut_R')], top: part('frame_top'), roof: part('roof'),
      lights: [part('cabin_light_L'), part('cabin_light_R')], plates: [part('shutter_top'), part('shutter_bottom')],
    };
    const all = [...M.struts, M.top, M.roof, ...M.lights, ...M.plates];
    if (all.some((p) => !p || !p.meshes.length)) {
      console.warn('[crew] frame model incomplete, placeholders kept');
      for (const m of this.ownedMats) m.dispose();
      this.ownedMats.length = 0;
      disposeCockpitScene(scene);
      return;
    }
    this.modelScene = scene;
    const seen = new Set();
    for (const p of M.lights) for (const s of p.meshes) {
      if (seen.has(s.material) || !GLOW_PREFIX.test(s.material.name ?? '')) continue;
      seen.add(s.material);
      this.glowMats.push({ mat: s.material, base: s.material.emissiveIntensity ?? 1 });
    }
    M.plateGroups = M.plates.map((p) => {
      const g = new THREE.Group();
      g.name = p.node.name.replace(/_\d+$/, '');
      g.visible = false;
      addPartMeshes(p, g, null, FRAME_RENDER_ORDER);
      this.group.add(g);
      return g;
    });
    M.batch = new PartBatch(this.group, FRAME_RENDER_ORDER);
    for (const m of this.parts) m.visible = false;
    this.model = M;
    this.setLights(this.lightLevel);
    this.layout();
  }

  /** Static model parts merged per material, placed like the placeholders (end of layout) */
  layoutModel(lean, sideH, roofBottom, roofH) {
    const c = this.cfg, t = this.topCfg, M = this.model;
    const hw = this.hw, d = c.depth, sw = c.strutWidth;
    const b = M.batch;
    b.begin();
    for (let i = 0; i < 2; i++) {
      const p = M.struts[i];
      const dir = i === 0 ? -1 : 1;
      b.add(p, placed(dir * c.sideStrutX * hw, 0, -d, dir * lean, 1, sideH / sizeY(p), 1));
    }
    b.add(M.top, placed(0, c.topBarY * this.hh + c.topBarHeight / 2, -d, 0, (2 * hw + sw) / sizeX(M.top),
      c.topBarHeight / sizeY(M.top), 1));
    if (roofH > 0) {
      b.add(M.roof, placed(0, roofBottom + roofH / 2, -d - t.roofDepthShift, 0, (2 * hw * t.roofOverscan) / sizeX(M.roof),
        roofH / sizeY(M.roof), 1));
    }
    for (let i = 0; i < 2; i++) {
      b.add(M.lights[i], placed((i === 0 ? -1 : 1) * t.lightX * hw, roofBottom + t.lightSize.y, -d + sw / 2, 0, 1, 1, 1));
    }
    b.end();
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
    if (this.model) this.layoutModel(lean, sideH, roofBottom, roofH);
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
    if (this.model) { this.shutterModel(hh, hw, d); return; }
    for (let i = 0; i < 2; i++) {
      const p = this.plates[i];
      const dir = i === 0 ? 1 : -1;                  // top plate comes down, bottom plate comes up
      p.visible = this.shutter > 0;
      p.scale.set(2 * hw * t.shutterOverscan, ph, this.cfg.strutWidth / 2);
      p.position.set(0, dir * (ph / 2 - t.shutterOverlap + travel), -d);
    }
  }

  /**
   * C12 model plates: both scaled alike (x to the view width, y so a plate reaches from the seam over the view's top),
   * closed the teeth of both plates fill the band seam +- tooth / 2 and interlock (shutter_bottom = shutter_top turned
   * 180 deg in the file); opening moves each plate away by its height x shutterOverscan
   */
  shutterModel(hh, hw, d) {
    const t = this.topCfg;
    const [top, bottom] = this.model.plates;
    const tooth = SHUTTER_TOOTH_PER_OVERLAP * t.shutterOverlap;   // model units (m at scale 1)
    const plateH = sizeY(top);
    const sy = hh / (plateH - tooth / 2);
    const sx = (2 * hw * t.shutterOverscan) / sizeX(top);
    const travel = (1 - this.shutter) * plateH * sy * t.shutterOverscan;
    const groups = this.model.plateGroups;
    // top plate: its tooth tips (box min y) at -tooth / 2 of the seam; bottom plate mirrored (tips at box max y)
    groups[0].position.set(0, (-top.box.min.y - tooth / 2) * sy + travel, -d);
    groups[1].position.set(0, (-bottom.box.max.y + tooth / 2) * sy - travel, -d);
    for (const g of groups) {
      g.scale.set(sx, sy, 1);
      g.visible = this.shutter > 0;
    }
  }

  /** Cabin lights 0..1 (block C9: the lights come up with the reactor) */
  setLights(k) {
    this.lightLevel = clamp(k, 0, 1);
    if (this.lightMat) this.lightMat.emissiveIntensity = this.lightLevel * this.topCfg.lightEmissive;
    for (const g of this.glowMats) g.mat.emissiveIntensity = g.base * this.lightLevel;   // C12 model lenses
  }

  /** Bob offset of the head (camera space, metres): the frame lags by `factor` of it */
  setBob(offsetY, factor) {
    this.group.position.y = -offsetY * factor;
  }

  dispose() {
    this.disposed = true;
    this.camera.remove(this.group);
    this.geometry.dispose();
    this.material.dispose();
    for (const m of this.extraMats) m.dispose();
    if (this.model) this.model.batch.dispose();   // merged copies (own geometries)
    for (const m of this.ownedMats) m.dispose();
    this.ownedMats.length = 0;
    disposeCockpitScene(this.modelScene);         // loaded geometries / materials the shutter plates share
    this.modelScene = null;
    this.model = null;
  }
}
