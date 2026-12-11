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
// Block C32: the faction's helmet from inside (helmet.glb, COCKPIT_HELMET) replaces frame.glb: domes, dome tab, cabin
// lights (level full), plus the mask edges with the nose plate (level light), only the shutter (level clear). Parts
// keep their file depth around the reference plane (built for the eye at the camera origin), x stretched to the
// aspect ratio by the C30 formulas (docs/notes/c30-helmet-models.md, Zapojení 3); the helmet is rigid (no bob lag).
// Every glow* (lights, visor lines) follows setLights; the shutter plates work as frame.glb's. A missing / incomplete
// helmet loads frame.glb (then the placeholders); in level clear those show only their shutter too.
// Block C37: the helmet formulas come from the cockpit layout (COCKPIT_LAYOUTS[layout].helmet): Venus adds ear
// crescents beyond the side edges (their segments light one by one: the left ear = the shield, read from the screens'
// readout, which the HUD painter fills), capsule walls at the side edges (level full) and a lower dome in level full.
// A missing / incomplete helmet of another layout tries the Earth helmet first (COCKPIT_MODELS.helmet, Earth formulas),
// then frame.glb.
// Block C39: no placeholder box is drawn while a model is still loading (only when every model failed: the last-resort
// cockpit); `cockpitReady` = a real model with its own shutter is laid out (the boot overlay's darkness stays until
// then). The shutter animation follows the loaded model's layout (COCKPIT_LAYOUTS.<layout>.shutter.kind, SHUTTER_ANIMS);
// `shutterSpec` = that entry (times for the boot sequence), read through ArenaView.shutterSpec.
// Block C41: the Mercury helmet (COCKPIT_HELMET_MERCURY): brow plates per level, wall slats lighting one by one (left =
// heat, right = shield, from the screens' readout) on the same machinery as the Venus ear segments ("gauge sets"), and
// the shutter kind 'vsplit' (the plates part up / down along their V seam; the seam glows before the opening).
// Block C44: the Mars helmet (COCKPIT_HELMET_MARS): domes / tongues per level, cheek plates kept at the side edges, ear
// dials whose needles turn smoothly (left = speed, right = heat, from the screens' readout; level full smaller and further
// in), and the shutter kind 'drop' (the plate jerks, its latches turn out with a puff of steam, it drops behind the chin).

import * as THREE from 'three';
import { DEG_TO_RAD, clamp } from '../sim/math.js';
import { disposeCockpitScene, loadCockpitPart } from './cockpit/cockpitModels.js';
import { GLOW_PREFIX, PartBatch, addPartMeshes, collectPart, findPart, paintScene } from './cockpit/modelParts.js';
import { litOf } from './cockpit/hudValues.js';
import { qualityTier } from './cockpit/screens.js';   // [C44] steam puffs per graphics tier
import { effectScale } from '../core/Graphics.js';
import {
  COCKPIT_DATA, COCKPIT_HELMET, COCKPIT_LAYOUTS, COCKPIT_MODELS, COCKPIT_SHUTTER, COCKPIT_SHUTTER_DROP, COCKPIT_SHUTTER_VSPLIT,
} from '../config.js';

const FRAME_RENDER_ORDER = 10;
const SHUTTER_TOOTH_PER_OVERLAP = 2;   // model shutter teeth are 2 x COCKPIT_TOP.shutterOverlap deep (c12 note)

/**
 * [C39] Shutter animations of the loaded model, by COCKPIT_LAYOUTS.<layout>.shutter.kind: (frame, hh, hw, d) lay the
 * model's plates out for frame.shutter (0 open .. 1 closed). A new faction's opening = a new entry here (its model's
 * plates are in frame.helmet.plateGroups / plates); Arena.js and BootView.js stay as they are.
 */
const SHUTTER_ANIMS = {
  slide: (frame, hh, hw, d) => frame.shutterModel(hh, hw, d),   // two plates from the top and the bottom (Earth, Venus, frame.glb)
  vsplit: (frame, hh, hw, d) => frame.shutterVsplit(hh, hw, d), // [C41] Mercury: plates part up / down along the V seam
  drop: (frame, hh, hw, d) => frame.shutterDrop(hh, hw, d),     // [C44] Mars: jerk, latches + steam, drop behind the chin
};

/**
 * [C44] Opening time 0..1 of a shutter value (1 closed .. 0 open): the boot sequence eases the shutter with smoothstep
 * (BootSequence smooth), this turns it back into time (inverse smoothstep), so the drop phases keep their timing
 */
function openTime(k) {
  return 0.5 - Math.sin(Math.asin(clamp(2 * k - 1, -1, 1)) / 3);
}
const easeOut = (x) => 1 - (1 - x) * (1 - x);
const easeIn = (x) => x * x;
const easeInOut = (x) => x * x * (3 - 2 * x);
const SEAM_NODE = 'shutter_seam';   // [C41] glowing seam of the top plate (its own material clone)
const DEFAULT_SHUTTER = Object.freeze({ kind: COCKPIT_SHUTTER.defaultKind });

/** Shutter entry of the layout whose helmet formulas are H (constructor only) */
function shutterOfHelmet(H) {
  for (const l of Object.values(COCKPIT_LAYOUTS)) if (l.helmet === H && l.shutter) return l.shutter;
  return DEFAULT_SHUTTER;
}

// scratch (layout only)
const _mat = new THREE.Matrix4();
const _pos = new THREE.Vector3();
const _scl = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _eul = new THREE.Euler();
const _one = new THREE.Quaternion();   // [C44] identity (steam puffs face the eye)
const _dial = { x: 0, y: 0, k: 1 };    // [C44] ear dial placement (dialPlace)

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
   * @param {{ modelPath?: string, helmetPath?: string, teamColor?: number, level?: string, layout?: string,
   *   screens?: object }} [opts] frame.glb (COCKPIT_MODELS.frame, null = placeholders; used only with `top`), [C32] the
   *   faction's helmet.glb (tried first, frame.glb on a load error), paint of their team* materials, HUD level
   *   ('full' | 'light' | 'clear'), [C37] cockpit layout (COCKPIT_LAYOUTS key: helmet formulas), the cockpit screens
   *   (cockpit/screens.js; their readout lights the ear gauges, null = dark)
   */
  constructor(camera, cfg, top = null, { modelPath = null, helmetPath = null, teamColor = null, level = 'full',
    layout = null, screens = null } = {}) {
    this.cfg = cfg;
    this.topCfg = top;
    this.camera = camera;
    this.disposed = false;
    this.model = null;           // C12: loaded parts (applyModel), null = placeholders
    this.helmet = null;          // [C32] loaded helmet parts (applyHelmet)
    this.H = COCKPIT_HELMET;     // [C37] helmet formulas of the loaded helmet (its layout)
    this.screens = screens;      // [C37] readout of the ear gauges / [C41] wall slats
    this.segLit = null;          // [C37] lit segments per gauge set (ears, [C41] slats; cached)
    this.segLamps = null;        // [C37] { on, off, base } materials of the gauge segments
    this.seam = null;            // [C41] { mat, base } of the shutter seam (vsplit)
    this.steam = null;           // [C44] steam puffs of the drop shutter { mesh, geo, mat, tex, per }
    this.steamShown = false;     // [C72] their visibility saved over the helmet stencil mask pass (setOccluderPass)
    this.shutterOpening = true;  // [C44] the shutter's last direction (drop: jerk + steam only while opening)
    this.level = level;
    this.loadSettled = !top;     // [C39] the model chain has ended (a model applied or every file failed)
    this.shutterSpec = DEFAULT_SHUTTER;   // [C39] shutter entry of the loaded model's layout (kind + times)
    this.shutterAnim = SHUTTER_ANIMS[DEFAULT_SHUTTER.kind];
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
    this.syncPlaceholders();
    if (!top) return;
    const fallback = () => {
      if (!modelPath || this.disposed) { this.settle(); return; }
      loadCockpitPart(modelPath).then((scene) => { this.applyModel(scene, teamColor); this.settle(); });
    };
    // [C37] the layout's helmet, then (another layout) the Earth helmet with the Earth formulas, then frame.glb
    const entry = COCKPIT_LAYOUTS[layout] ?? COCKPIT_LAYOUTS[COCKPIT_DATA.layout];
    const H = entry?.helmet ?? COCKPIT_HELMET;
    const tries = [];
    if (helmetPath) tries.push({ path: helmetPath, H, shutter: entry?.shutter ?? shutterOfHelmet(H) });   // [C39]
    if (H !== COCKPIT_HELMET && COCKPIT_MODELS.helmet) {
      tries.push({ path: COCKPIT_MODELS.helmet, H: COCKPIT_HELMET, shutter: shutterOfHelmet(COCKPIT_HELMET) });
    }
    const next = (i) => {
      if (this.disposed) return;
      if (i >= tries.length) { fallback(); return; }
      const last = i === tries.length - 1;
      loadCockpitPart(tries[i].path).then((scene) => {
        if (this.applyHelmet(scene, teamColor, tries[i].H, last, tries[i].shutter)) this.settle(); else next(i + 1);
      });
    };
    next(0);
  }

  // ------------------------------------------------------------------------------------------------ HUD level (C32)

  /** HUD level: which helmet / frame parts show (the shutter always works); re-lays the parts out, loads nothing */
  setLevel(level) {
    if (level === this.level) return;
    this.level = level;
    this.syncPlaceholders();
    this.layout();
  }

  /**
   * Placeholder boxes (no model at all): struts, top bar, roof, lights only outside level clear. [C39] Never while a model
   * is still loading (they were the "cube" flashing before the helmet), only once every file failed.
   */
  syncPlaceholders() {
    const on = this.loadSettled && !this.model && !this.helmet && this.level !== 'clear';
    for (const m of this.parts) if (!this.plates?.includes(m)) m.visible = on;
  }

  /** [C39] The model chain has ended (applied or failed for good) */
  settle() {
    if (this.loadSettled || this.disposed) return;
    this.loadSettled = true;
    this.syncPlaceholders();
  }

  /** [C39] A real cockpit model (helmet or frame.glb) with its own shutter plates is laid out */
  get cockpitReady() { return !!(this.helmet || this.model); }

  /**
   * helmet.glb loaded: collects the parts (COCKPIT_HELMET names), paints team* materials, builds the shutter plates,
   * hides the placeholders. Returns false (nothing kept) when it is missing / incomplete: the caller loads frame.glb.
   */
  applyHelmet(scene, teamColor, H = COCKPIT_HELMET, last = true, shutter = DEFAULT_SHUTTER) {
    if (!scene) return false;
    if (this.disposed) { disposeCockpitScene(scene); return true; }
    const owned = [];
    paintScene(scene, teamColor, owned);
    const ears = H.ears ?? [], walls = H.walls ?? [];
    const dl = H.dials, dialParts = dl?.parts ?? [];   // [C44] Mars ear dials
    const names = [...H.domes, ...H.edges, ...H.fixed, ...H.lights, ...ears, ...walls, ...dialParts];
    // [C44] dial needles turn: drawn apart from their ear's static meshes
    const needleNodes = dialParts.map((n) => findPart(findPart(scene, n), `${n}_${dl.needle}`));
    // [C37] ear segments / [C41] wall slats light one by one: drawn apart from their part's static meshes
    const gaugeDefs = ears.map((n, e) => ({ part: n, seg: 'seg', count: H.earSegments ?? 0, gauge: H.earGauges?.[e] ?? null,
      kind: 'ear' }));
    const sl = H.slats;
    if (sl) for (let e = 0; e < sl.parts.length; e++) {
      gaugeDefs.push({ part: sl.parts[e], seg: sl.seg, count: sl.count, gauge: sl.gauges?.[e] ?? null, kind: 'wall' });
    }
    const segNodes = gaugeDefs.map((d) => {
      const owner = findPart(scene, d.part);
      const list = [];
      for (let i = 0; i < d.count; i++) { const s = findPart(owner, `${d.part}_${d.seg}_${i}`); if (s) list.push(s); }
      return list;
    });
    const parts = {};
    for (let e = 0; e < names.length; e++) {
      const n = names[e];
      const node = findPart(scene, n);
      const gi = gaugeDefs.findIndex((d) => d.part === n);
      const di = dialParts.indexOf(n);
      const skip = gi >= 0 ? segNodes[gi] : di >= 0 && needleNodes[di] ? [needleNodes[di]] : null;
      const p = collectPart(node, skip);
      if (p) p.pos = new THREE.Vector3().setFromMatrixPosition(node.matrixWorld);   // file position (three axes)
      parts[n] = p;
    }
    // [C44] drop shutter: the latches turn (drawn apart from the plate), the steam spots are Empties of the plate
    const plateNode0 = findPart(scene, H.plates[0]);
    const lockNodes = (H.shutterLocks ?? []).map((n) => findPart(plateNode0, n));
    const steamNodes = (H.shutterSteam ?? []).map((n) => findPart(plateNode0, n));
    const plates = H.plates.map((n, i) => {
      const node = findPart(scene, n);
      const p = collectPart(node, i === 0 && lockNodes.length ? lockNodes.filter(Boolean) : null);
      if (p) p.pos = new THREE.Vector3().setFromMatrixPosition(node.matrixWorld);   // [C41] file position (vsplit)
      return p;
    });
    const segsOk = segNodes.every((l, i) => l.length === gaugeDefs[i].count && l.every((s) => s.isMesh));
    const needles = needleNodes.map((n) => collectPart(n));   // [C44]
    const locks = lockNodes.map((n) => collectPart(n));
    const extrasOk = needles.every((p) => p && p.meshes.length) && locks.every((p) => p && p.meshes.length)
      && steamNodes.every(Boolean);
    if (names.some((n) => !parts[n] || !parts[n].meshes.length) || plates.some((p) => !p || !p.meshes.length) || !segsOk
      || !extrasOk) {
      console.warn(last ? '[crew] helmet model incomplete, frame.glb used' : '[crew] helmet model incomplete, Earth helmet used');
      for (const m of owned) m.dispose();
      disposeCockpitScene(scene);
      return false;
    }
    this.H = H;
    this.setShutterSpec(shutter);   // [C39] the opening of this model's layout
    this.ownedMats.push(...owned);
    this.modelScene = scene;
    // every glow* (cabin lights, visor lines, tab / nose lines) follows the cabin power
    const seen = new Set();
    for (const p of [...Object.values(parts), ...needles]) for (const s of p.meshes) {   // [C44] the needles too
      if (seen.has(s.material) || !GLOW_PREFIX.test(s.material.name ?? '')) continue;
      seen.add(s.material);
      this.glowMats.push({ mat: s.material, base: s.material.emissiveIntensity ?? 1 });
    }
    const M = { parts, plates };
    // [C41] the shutter seam (vsplit) glows on its own: a clone of its material, swapped in the top plate's group
    const seamNode = findPart(plates[0].node, SEAM_NODE);
    const seamSwap = seamNode?.isMesh ? new Map() : null;
    if (seamSwap) {
      const mat = seamNode.material.clone();
      this.ownedMats.push(mat);
      seamSwap.set(seamNode.material, mat);
      // [C41 QA] its base colour too: the amber diffuse stayed lit by the scene after the glow went out
      this.seam = { mat, base: seamNode.material.emissiveIntensity ?? 1, color: mat.color.clone() };
    }
    M.plateGroups = plates.map((p, i) => {
      const g = new THREE.Group();
      g.name = p.node.name.replace(/_\d+$/, '');
      g.visible = false;
      addPartMeshes(p, g, i === 0 ? seamSwap : null, FRAME_RENDER_ORDER);
      this.group.add(g);
      return g;
    });
    // [C44] latches: a pivot group each under the plate's group (at the latch node = its pivot), turned by shutterDrop;
    // steam spots in the plate's node space; the steam puffs (graphics tier)
    M.locks = null;
    M.steamAt = null;
    if (locks.length) {
      plateNode0.updateWorldMatrix(true, true);
      const inv = new THREE.Matrix4().copy(plateNode0.matrixWorld).invert();
      M.locks = locks.map((p, i) => {
        const g = new THREE.Group();
        g.name = `${lockNodes[i].name}_pivot`;
        _mat.copy(inv).multiply(lockNodes[i].matrixWorld);
        _mat.decompose(g.position, g.quaternion, g.scale);
        addPartMeshes(p, g, null, FRAME_RENDER_ORDER);
        M.plateGroups[0].add(g);
        return g;
      });
      M.steamAt = steamNodes.map((n) => new THREE.Vector3().setFromMatrixPosition(_mat.copy(inv).multiply(n.matrixWorld)));
      const per = COCKPIT_SHUTTER_DROP.steam.puffs[qualityTier(effectScale())] ?? 0;
      if (per > 0 && M.steamAt.length) this.buildSteam(per, M.steamAt.length);
    }
    // [C44] ear dials: a group per ear placed like it (layoutHelmet), the needle on a pivot group at its node (rotation.z)
    M.dials = null;
    if (dialParts.length) {
      M.dials = needles.map((p, i) => {
        const g = new THREE.Group();
        g.name = `${dialParts[i]}_dial`;
        g.visible = false;
        const pivot = new THREE.Group();
        _mat.copy(parts[dialParts[i]].node.matrixWorld).invert().multiply(needleNodes[i].matrixWorld);   // needle in its ear's space
        _mat.decompose(pivot.position, pivot.quaternion, pivot.scale);
        addPartMeshes(p, pivot, null, FRAME_RENDER_ORDER);
        g.add(pivot);
        this.group.add(g);
        return { name: dialParts[i], group: g, pivot, gauge: dl.gauges?.[i] ?? null, v: 0 };
      });
    }
    M.batch = new PartBatch(this.group, FRAME_RENDER_ORDER);
    // [C37] ear segments / [C41] wall slats: one group per gauge set (placed like its part), each segment swaps between
    // a lit and an unlit clone
    M.ears = null;
    if (gaugeDefs.length) {
      const src = segNodes[0][0].material;
      const on = src.clone(), off = src.clone();
      this.ownedMats.push(on, off);
      this.segLamps = { on, off, base: src.emissiveIntensity ?? 1 };
      M.ears = segNodes.map((list, e) => {
        const d = gaugeDefs[e];
        const g = new THREE.Group();
        g.name = `${d.part}_segments`;
        g.visible = false;
        const ownerNode = parts[d.part].node;
        const segs = list.map((s) => {
          const m = new THREE.Mesh(s.geometry, off);
          _mat.copy(ownerNode.matrixWorld).invert().multiply(s.matrixWorld);   // segment in its part's node space
          _mat.decompose(m.position, m.quaternion, m.scale);
          m.renderOrder = FRAME_RENDER_ORDER;
          m.frustumCulled = false;
          g.add(m);
          return m;
        });
        this.group.add(g);
        return { name: d.part, kind: d.kind, group: g, segs, gauge: d.gauge };
      });
      this.segLit = new Int8Array(gaugeDefs.length).fill(-1);
    }
    this.helmet = M;
    // the placeholder shutter plates may be shown closed already (the boot sequence runs before the load ends): from now
    // on the helmet's own plates are the shutter (shutterModel)
    for (const p of this.plates ?? []) p.visible = false;
    this.syncPlaceholders();
    this.group.position.y = 0;   // rigid (setBob)
    this.setLights(this.lightLevel);
    this.layout();
    return true;
  }

  /** Helmet parts of the current level, stretched to the aspect ratio by the C30 formulas (end of layout) */
  layoutHelmet() {
    const H = this.H, M = this.helmet, cam = this.camera;
    const s = Math.tan((cam.fov * DEG_TO_RAD) / 2) / Math.tan((H.refFovDeg * DEG_TO_RAD) / 2);   // other fov: x / y
    const hw = H.refHalfHeight * cam.aspect;                                                  // reference units
    const k = hw / H.refHalfWidth;
    const kk = (hw - H.edgeInnerX) / (H.refHalfWidth - H.edgeInnerX);
    const list = H.levels[this.level] ?? H.levels.full;
    const drop = this.level === 'full' ? H.fullDrop : null;   // [C37] Venus: the dome group lower in level full
    const b = M.batch;
    b.begin();
    for (const name of list) {
      const p = M.parts[name];
      const P = p.pos;
      const z = P.z - H.refDepth;
      const y = (P.y + (drop && drop.parts.includes(name) ? drop.y : 0)) * s;
      const side = Math.sign(P.x);
      if (H.domes.includes(name)) b.add(p, placed(P.x * k * s, y, z, 0, k * s, s, 1));
      else if (H.edges.includes(name)) {
        const xin = side * H.edgeInnerX;
        b.add(p, placed((xin + (P.x - xin) * kk) * s, y, z, 0, kk * s, s, 1));
      } else if (H.lights.includes(name)) b.add(p, placed(side * H.lightX * hw * s, y, z, 0, s, s, 1));
      else if (H.ears?.includes(name)) b.add(p, placed(side * (hw + H.earOutside) * s, y, z, 0, s, s, 1));   // [C37]
      else if (H.walls?.includes(name)) b.add(p, placed((P.x - side * (H.refHalfWidth - hw)) * s, y, z, 0, s, s, 1));
      else if (H.dials?.parts.includes(name)) {   // [C44] Mars ear dials
        const dp = this.dialPlace(P, hw, s);
        b.add(p, placed(dp.x, dp.y, z, 0, dp.k * s, dp.k * s, dp.k));
      } else b.add(p, placed(P.x * s, y, z, 0, s, s, 1));
    }
    b.end();
    if (M.dials) {   // [C44] the needles follow their ears
      for (const d of M.dials) {
        const P = M.parts[d.name].pos;
        const dp = this.dialPlace(P, hw, s);
        d.group.visible = list.includes(d.name);
        d.group.position.set(dp.x, dp.y, P.z - H.refDepth);
        d.group.scale.set(dp.k * s, dp.k * s, dp.k);
      }
    }
    if (M.ears) {   // [C37] segment groups follow their ears / [C41] their walls
      for (const e of M.ears) {
        const P = M.parts[e.name].pos;
        const side = Math.sign(P.x);
        e.group.visible = list.includes(e.name);
        if (e.kind === 'wall') e.group.position.set((P.x - side * (H.refHalfWidth - hw)) * s, P.y * s, P.z - H.refDepth);
        else e.group.position.set(side * (hw + H.earOutside) * s, P.y * s, P.z - H.refDepth);
        e.group.scale.set(s, s, 1);
      }
    }
  }

  /**
   * [C44] Placement of a Mars ear dial (file position P, three axes; half width hw of the reference view; fov scale s)
   * -> _dial { x, y (m, fov scale applied), k (own scale) }: level light like the walls (file distance from the side
   * edge), level full dials.fullScale at x = -+(hw - fullInset), y = fullY
   */
  dialPlace(P, hw, s) {
    const dl = this.H.dials, side = Math.sign(P.x);
    if (this.level === 'full') {
      _dial.x = side * (hw - dl.fullInset) * s;
      _dial.y = dl.fullY * s;
      _dial.k = dl.fullScale;
    } else {
      _dial.x = (P.x - side * (this.H.refHalfWidth - hw)) * s;
      _dial.y = P.y * s;
      _dial.k = 1;
    }
    return _dial;
  }

  /**
   * [C44] Ear dial needles (left = speed share, right = heat share of the screens' readout): the shown value follows the
   * real one by dials.followPerFrame per frame, needle rotation.z = -v x sweepDeg (file = zero). Called from setBob.
   */
  syncDials() {
    const dl = this.H.dials, rd = this.screens?.readout;
    const sweep = dl.sweepDeg * DEG_TO_RAD;
    for (const d of this.helmet.dials) {
      if (!d.group.visible) continue;
      const g = d.gauge;
      const target = !rd ? 0 : g === 'speed' ? (rd.speed ?? 0) : g === 'heat' ? (rd.heat ?? 0) : g === 'shield' ? rd.shield : 0;
      const v = clamp(target, 0, 1);
      if (Math.abs(v - d.v) < 1e-4) continue;
      d.v += (v - d.v) * dl.followPerFrame;
      d.pivot.rotation.z = -d.v * sweep;
    }
  }

  /**
   * [C37] Ear gauges / [C41] wall slats from the screens' readout (shield or heat share; a null gauge stays dark).
   * Called every frame from setBob; swaps materials only when a lit count changed.
   */
  syncEars() {
    const M = this.helmet;
    const rd = this.screens?.readout;
    for (let i = 0; i < M.ears.length; i++) {
      const e = M.ears[i];
      if (!e.group.visible) continue;
      const share = !rd ? 0 : e.gauge === 'shield' ? rd.shield : e.gauge === 'heat' ? (rd.heat ?? 0) : 0;
      const lit = litOf(share, e.segs.length);
      if (lit === this.segLit[i]) continue;
      this.segLit[i] = lit;
      for (let j = 0; j < e.segs.length; j++) e.segs[j].material = j < lit ? this.segLamps.on : this.segLamps.off;
    }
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
    this.setShutterSpec(DEFAULT_SHUTTER);   // [C39] frame.glb: the two plates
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
    if (this.helmet) this.layoutHelmet();   // [C32]
    else if (this.model) {
      if (this.level !== 'clear') this.layoutModel(lean, sideH, roofBottom, roofH);
      else { this.model.batch.begin(); this.model.batch.end(); }   // [C32] level clear: only the shutter
    }
    this.setShutter(this.shutter);
  }

  /**
   * Viewport shutter: 0 = open (plates hidden), 1 = closed (the plates meet at the view's centre). Visual only; the
   * C9 boot sequence may drive it (see docs/notes/c10-cockpit.md).
   */
  setShutter(k) {
    const prev = this.shutter;
    this.shutter = clamp(k, 0, 1);
    if (this.shutter < prev) this.shutterOpening = true;          // [C44] direction (drop: jerk + steam only opening)
    else if (this.shutter > prev) this.shutterOpening = false;
    if (!this.plates) return;
    const t = this.topCfg;
    const hh = this.hh, hw = this.hw;
    const d = this.cfg.depth - t.shutterDepthShift;
    const ph = hh + t.shutterOverlap;               // plate height: half the view + the overlap
    const travel = (1 - this.shutter) * ph * t.shutterOverscan;
    if (this.model || this.helmet) { this.shutterAnim(this, hh, hw, d); return; }   // [C39] by the model's layout
    for (let i = 0; i < 2; i++) {
      const p = this.plates[i];
      const dir = i === 0 ? 1 : -1;                  // top plate comes down, bottom plate comes up
      p.visible = this.shutter > 0;
      p.scale.set(2 * hw * t.shutterOverscan, ph, this.cfg.strutWidth / 2);
      p.position.set(0, dir * (ph / 2 - t.shutterOverlap + travel), -d);
    }
  }

  /** [C39] Shutter entry of the loaded model's layout: its animation (unknown kind = the default, with a warning) */
  setShutterSpec(spec) {
    const s = spec ?? DEFAULT_SHUTTER;
    let anim = SHUTTER_ANIMS[s.kind];
    if (!anim) {
      console.warn('[crew] unknown cockpit shutter kind, default used', s.kind);
      anim = SHUTTER_ANIMS[COCKPIT_SHUTTER.defaultKind];
    }
    this.shutterSpec = s;
    this.shutterAnim = anim;
  }

  /**
   * C12 model plates ([C39] SHUTTER_ANIMS.slide): both scaled alike (x to the view width, y so a plate reaches from the seam over the view's top),
   * closed the teeth of both plates fill the band seam +- tooth / 2 and interlock (shutter_bottom = shutter_top turned
   * 180 deg in the file); opening moves each plate away by its height x shutterOverscan
   */
  shutterModel(hh, hw, d) {
    const t = this.topCfg;
    const M = this.helmet ?? this.model;   // [C32] the helmet's plates are frame.glb's
    const [top, bottom] = M.plates;
    const tooth = SHUTTER_TOOTH_PER_OVERLAP * t.shutterOverlap;   // model units (m at scale 1)
    const plateH = sizeY(top);
    const sy = hh / (plateH - tooth / 2);
    const sx = (2 * hw * t.shutterOverscan) / sizeX(top);
    const travel = (1 - this.shutter) * plateH * sy * t.shutterOverscan;
    const groups = M.plateGroups;
    // top plate: its tooth tips (box min y) at -tooth / 2 of the seam; bottom plate mirrored (tips at box max y)
    groups[0].position.set(0, (-top.box.min.y - tooth / 2) * sy + travel, -d);
    groups[1].position.set(0, (-bottom.box.max.y + tooth / 2) * sy - travel, -d);
    for (const g of groups) {
      g.scale.set(sx, sy, 1);
      g.visible = this.shutter > 0;
    }
  }

  /**
   * [C41] SHUTTER_ANIMS.vsplit (Mercury, COCKPIT_SHUTTER_VSPLIT): closed = the plates' file position + raise (their V
   * seam across the view, 100 % covered); opening translates shutter_top up and shutter_bottom down by (1 - shutter) x
   * travel. Parts keep their file depth, x / y follow another fov like the helmet (x also widens on views wider than the
   * reference). Without a helmet (frame.glb) the plates slide.
   */
  shutterVsplit(hh, hw, d) {
    const M = this.helmet;
    if (!M) { this.shutterModel(hh, hw, d); return; }
    const H = this.H, V = COCKPIT_SHUTTER_VSPLIT, cam = this.camera;
    const s = Math.tan((cam.fov * DEG_TO_RAD) / 2) / Math.tan((H.refFovDeg * DEG_TO_RAD) / 2);
    const sx = s * Math.max(1, (H.refHalfHeight * cam.aspect) / H.refHalfWidth);
    const travel = (1 - this.shutter) * V.travel;
    for (let i = 0; i < 2; i++) {
      const P = M.plates[i].pos, g = M.plateGroups[i];
      g.position.set(P.x * sx, (P.y + V.raise + (i === 0 ? travel : -travel)) * s, P.z - H.refDepth);
      g.scale.set(sx, s, 1);
      g.visible = this.shutter > 0;
    }
    this.syncSeam();
  }

  /**
   * [C44] SHUTTER_ANIMS.drop (Mars, COCKPIT_SHUTTER_DROP): closed = the plate's file position + raise (100 % covered).
   * On the opening time t: jerk up (ease-out), latches turn out (left +, right -) while the plate settles and steam leaves
   * the steam spots, then the drop by `slide` (ease-in) behind the chin. Closing = backwards, without jerk and steam.
   * x / y follow another fov like the helmet (x also widens on views wider than the reference). No allocation.
   */
  shutterDrop(hh, hw, d) {
    const M = this.helmet;
    if (!M?.locks) { this.shutterModel(hh, hw, d); return; }
    const H = this.H, D = COCKPIT_SHUTTER_DROP, cam = this.camera;
    const s = Math.tan((cam.fov * DEG_TO_RAD) / 2) / Math.tan((H.refFovDeg * DEG_TO_RAD) / 2);
    const sx = s * Math.max(1, (H.refHalfHeight * cam.aspect) / H.refHalfWidth);
    const t = openTime(this.shutter);
    const opening = this.shutterOpening;
    const lk = D.lockEnd - D.jerkEnd;
    let jerk = 0, unlock = 0, slide = 0;
    if (t < D.jerkEnd) jerk = easeOut(t / D.jerkEnd);
    else if (t < D.lockEnd) {
      const x = easeInOut((t - D.jerkEnd) / lk);
      jerk = 1 - x;
      unlock = x;
    } else {
      unlock = 1;
      slide = easeIn((t - D.lockEnd) / (1 - D.lockEnd));
    }
    if (!opening) jerk = 0;
    const P = M.plates[0].pos, g = M.plateGroups[0];
    g.position.set(P.x * sx, (P.y + D.raise + D.jerk * jerk - D.slide * slide) * s, P.z - H.refDepth);
    g.scale.set(sx, s, 1);
    g.visible = this.shutter > 0;
    const a = D.lockDeg * DEG_TO_RAD * unlock;
    for (let i = 0; i < M.locks.length; i++) M.locks[i].rotation.z = i === 0 ? a : -a;
    this.layoutSteam(t, opening && this.shutter > 0, P, s, sx);
  }

  /**
   * [C44] Steam puffs: one InstancedMesh of a soft round sprite (shared plane geometry, one material, canvas texture),
   * `per` puffs for each of `spots` steam spots; hidden until layoutSteam shows them
   */
  buildSteam(per, spots) {
    const S = COCKPIT_SHUTTER_DROP.steam;
    const px = S.texturePx, r = px / 2;
    const c = document.createElement('canvas');
    c.width = c.height = px;
    const ctx = c.getContext('2d');
    const grad = ctx.createRadialGradient(r, r, 0, r, r, r);
    grad.addColorStop(0, 'rgba(255, 255, 255, 1)');
    grad.addColorStop(0.45, 'rgba(255, 255, 255, 0.55)');
    grad.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, px, px);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    const mat = new THREE.MeshBasicMaterial({ map: tex, color: S.color, transparent: true, opacity: 0, depthWrite: false,
      fog: false });
    const geo = new THREE.PlaneGeometry(1, 1);
    const mesh = new THREE.InstancedMesh(geo, mat, per * spots);
    mesh.name = 'shutter_steam';
    mesh.frustumCulled = false;
    mesh.renderOrder = FRAME_RENDER_ORDER + 1;
    mesh.visible = false;
    this.group.add(mesh);
    this.steam = { mesh, geo, mat, tex, per };
  }

  /**
   * [C44] Steam at opening time t (shown only while opening, between steam.from and steam.to): from each steam spot of
   * the closed plate (they leave as the latches turn, so they stay in the air while the plate drops) the puffs fan out /
   * up, grow and fade. P = the plate's file position, s / sx = the fov scales of the plate.
   */
  layoutSteam(t, on, P, s, sx) {
    const st = this.steam;
    if (!st) return;
    const S = COCKPIT_SHUTTER_DROP.steam, D = COCKPIT_SHUTTER_DROP, H = this.H, M = this.helmet;
    const a = (t - S.from) / (S.to - S.from);
    const show = on && a > 0 && a < 1;
    st.mesh.visible = show;
    if (!show) return;
    st.mat.opacity = S.opacity * Math.min(1, a / S.fadeIn) * Math.min(1, (1 - a) / S.fadeOut);   // [C44 QA] holds longer
    const fan = S.fanDeg * DEG_TO_RAD;
    const by = (P.y + D.raise) * s;
    const z = P.z - H.refDepth;
    let n = 0;
    for (let e = 0; e < M.steamAt.length; e++) {
      const at = M.steamAt[e];
      const side = Math.sign(at.x) || (e === 0 ? -1 : 1);
      for (let i = 0; i < st.per; i++) {
        const ang = ((i + 0.5) / st.per) * fan;   // from outwards (0) towards up
        const size = (S.size + S.grow * a * (0.7 + (0.3 * (i % 3)) / 2)) * s;
        const da = a * (i % 2 ? 1 - S.inner : 1);   // [C44 QA] every other puff stays nearer the pin (dense core)
        const x = (P.x + at.x) * sx + side * Math.cos(ang) * S.spread * da * s;
        const y = by + at.y * s + (Math.sin(ang) * S.spread + S.rise) * da * s;
        st.mesh.setMatrixAt(n++, _mat.compose(_pos.set(x, y, z + at.z + S.lift), _one, _scl.set(size, size, 1)));
      }
    }
    st.mesh.instanceMatrix.needsUpdate = true;
  }

  /** [C41] Seam glow: full while the shutter is (almost) closed, fading out as it opens; x the cabin power */
  syncSeam() {
    const sm = this.seam;
    if (!sm) return;
    const V = COCKPIT_SHUTTER_VSPLIT;
    const f = clamp((this.shutter - V.seamOffBelow) / (V.seamFullFrom - V.seamOffBelow), 0, 1);
    sm.mat.emissiveIntensity = sm.base * this.lightLevel * f;
    sm.mat.color.copy(sm.color).multiplyScalar(f);   // [C41 QA] darkens with the glow, hidden once out
    sm.mat.visible = f > 0;
  }

  /**
   * [C72] ArenaView's helmet stencil mask pass (one override material for everything shown): on = the see-through parts are
   * hidden meanwhile (the steam puffs, transparent: they must not cover the arms), off = shown again as they were.
   * Every other part of the frame / helmet is opaque (no alphaMode BLEND / MASK in helmet.glb / frame.glb): a new
   * see-through part (glass, a cut-out texture) goes here too.
   */
  setOccluderPass(on) {
    const st = this.steam;
    if (!st) return;
    if (on) {
      this.steamShown = st.mesh.visible;
      st.mesh.visible = false;
    } else {
      st.mesh.visible = this.steamShown === true;
    }
  }

  /** Cabin lights 0..1 (block C9: the lights come up with the reactor) */
  setLights(k) {
    this.lightLevel = clamp(k, 0, 1);
    if (this.lightMat) this.lightMat.emissiveIntensity = this.lightLevel * this.topCfg.lightEmissive;
    for (const g of this.glowMats) g.mat.emissiveIntensity = g.base * this.lightLevel;   // C12 model lenses
    const el = this.segLamps;   // [C37] ear segments / [C41] slats: lit = full glow, unlit = lampOff of it (x the cabin power)
    if (el) {
      el.on.emissiveIntensity = el.base * this.lightLevel;
      el.off.emissiveIntensity = el.base * this.lightLevel * (this.H.lampOff ?? 0);
    }
    this.syncSeam();   // [C41]
  }

  /** Bob offset of the head (camera space, metres): the frame lags by `factor` of it. [C37] Once per frame: ear gauges */
  setBob(offsetY, factor) {
    this.group.position.y = -offsetY * (this.helmet ? this.H.bobFactor : factor);   // [C32] helmet: rigid
    if (this.helmet?.ears) this.syncEars();
    if (this.helmet?.dials) this.syncDials();   // [C44]
  }

  dispose() {
    this.disposed = true;
    this.camera.remove(this.group);
    this.geometry.dispose();
    this.material.dispose();
    for (const m of this.extraMats) m.dispose();
    if (this.model) this.model.batch.dispose();   // merged copies (own geometries)
    if (this.helmet) this.helmet.batch.dispose(); // [C32]
    for (const m of this.ownedMats) m.dispose();
    this.ownedMats.length = 0;
    disposeCockpitScene(this.modelScene);         // loaded geometries / materials the shutter plates share
    this.modelScene = null;
    this.model = null;
    this.helmet = null;
    this.segLamps = null;          // [C37] its clones were in ownedMats
    this.seam = null;              // [C41] its clone was in ownedMats
    if (this.steam) {              // [C44] own geometry / material / texture
      this.steam.mesh.dispose();
      this.steam.geo.dispose();
      this.steam.mat.dispose();
      this.steam.tex.dispose();
      this.steam = null;
    }
    this.screens = null;
  }
}
