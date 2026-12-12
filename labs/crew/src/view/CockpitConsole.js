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
// Block C32: HUD levels. Level full shows the faction's mask console (mask_console.glb, COCKPIT_MASK; layout from
// docs/notes/c30-helmet-models.md, Zapojení 4): mask sides anchored to the bottom corners, two stretched fill strips,
// centre part, three MFDs placed by their screen rects, two ears (round screens; smaller on narrow screens), two
// joysticks under the move joystick zone and its mirror (tilting like the old levers; ring / display / red fire lamp
// light on tilt / shot), missile lights on the left MFD (one per ready missile, setMissiles). Parts keep the file's
// depth (three z = file z x u), so the mask lies behind the MFDs / ears / joysticks. The five screens show the atlas'
// mask profile (screens.setMode('mask')). A missing / incomplete mask file loads console.glb instead (then the
// placeholders). Levels light / clear: the console is hidden (visible = false, ArenaView skips its pass) and the
// screens are off; nothing is loaded until level full is first shown, and nothing is loaded twice.
// Block C37: the console kind comes from the cockpit layout (COCKPIT_LAYOUTS[layout].console). 'capsule' = the Venus
// capsule (capsule_console.glb, COCKPIT_CAPSULE; C35 Zapojení 3): sides in the corners, fill strips only on wide
// screens, the centre part with the energy core (orb pulses, rings 0 / 1 / 2 glow by the shield / weapons / move share
// of screens.readout; dragging over it sets the split: screens.rects.tri), four translucent holo boards (atlas profile
// 'capsule'), two control spheres tilting on the file's pivot (base at +-(W/2 - 0.12 W)). A missing / incomplete
// capsule tries the Earth mask console (COCKPIT_MODELS.maskConsole), then console.glb.
// Block C41: 'shield' = the Mercury shield console (shield_console.glb, COCKPIT_SHIELD; C40 Zapojení 3): sides scaled in
// x by W / (16/9) from their corners (with their charge dots: left / right arm), the centre part with the energy prism
// (beams 0 / 1 / 2 glow by the shield / weapons / move share, the sensor dot pulses; dragging over it sets the split),
// four opaque chamfered screens (atlas profile 'shield'), two prism levers tilting on the file's pivot (strip lamp on
// tilt / shot), triggers. A missing / incomplete shield console tries the Earth mask console, then console.glb.
// Block C44: 'heavy' = the Mars heavy console (heavy_console.glb, COCKPIT_HEAVY; C43 Zapojení 3): sides scaled in x by
// W / (16/9) from their corners, the centre part with the riveted energy triangle (segments 0 / 1 / 2 glow by the shield /
// weapons / move share; dragging over it sets the split) and the roller counter (three atlas digits), four opaque CRTs
// (atlas profile 'heavy'), two heavy levers tilting on the file's pivot (the grip button lights on a shot), hoses
// following the levers' feet, triggers. A missing / incomplete heavy console tries the Earth mask console, then console.glb.

import * as THREE from 'three';
import { DEG_TO_RAD, approach, clamp, lerp } from '../sim/math.js';
import { layoutScreens } from './cockpit/screens.js';
import { disposeCockpitScene, loadCockpitPart } from './cockpit/cockpitModels.js';
import { GLOW_PREFIX, PartBatch, SCREEN_PREFIX, addPartMeshes, collectPart, findPart, paintScene } from './cockpit/modelParts.js';
import { litOf } from './cockpit/hudValues.js';
import { innerMaxPx, innerMaxWithFloor, placeSideScreen } from './cockpit/sideScreens.js';   // [C41 QA], [C44 QA] innerMaxPx
import { hudViewScale } from './cockpit/hudFit.js';   // [C46 QA] side screen minimum grows with the view
import {
  COCKPIT_CAPSULE, COCKPIT_CAPSULE_SCREENS, COCKPIT_DATA, COCKPIT_LAYOUTS, COCKPIT_MASK, COCKPIT_MASK_SCREENS, COCKPIT_MODELS,
  COCKPIT_SHIELD, COCKPIT_SHIELD_SCREENS, COCKPIT_HEAVY, COCKPIT_HEAVY_SCREENS, COCKPIT_ENERGY_ICONS,
} from '../config.js';
import { drawEnergyIcon, energyIconPos, ENERGY_ICON_COUNT } from './cockpit/energyIcons.js';   // [C81 B]

const QUAD_VERTS = 4;
const QUAD_INDEX = [0, 2, 1, 2, 3, 1];
const MODEL_LEVERS = ['lever_legs', 'lever_torso'];               // index = moveLever / weaponLever
// [C41 QA] side screen placement input / result (placeSideScreen; resize only, reused)
const SIDE_IN = { limit: 0, outer: 0, bottom: 0, k: 0, fw: 1, fh: 1, leverOut: 0, leverIn: 0, leverTop: 0, gap: 0, innerMax: 0, minShare: 0,
  minK: 0 };   // [C46 QA] minK: size floor, set by layoutCapsule only (reset after use)
const SIDE_OUT = { k: 0, outer: 0, bottom: 0, mode: 'free' };
const MODEL_BUTTONS = ['trigger_L', 'trigger_R', 'button_center']; // index = fireLeft / fireRight / centerTorso
const BODY_PREFIX = /^body/i;
const FIRE_PREFIX = /^glow_fire/i;
const CORE_NODES = ['core_orb', 'core_ring_0', 'core_ring_1', 'core_ring_2'];   // [C37] orb, shield, weapons, move
const PRISM_NODES = ['sensor_dot', 'core_beam_0', 'core_beam_1', 'core_beam_2'];  // [C41] sensor, shield, weapons, move
const PRISM_NODE = 'core_prism';                                                  // [C41] the drag area's centre
const SHIELD_SIDES = ['mask_side_L', 'mask_side_R'];                              // [C41] index = arm mount (dots)
const TRI_SEGS = ['core_tri_seg_0', 'core_tri_seg_1', 'core_tri_seg_2'];          // [C44] shield, weapons, move
const TRI_NODE = 'core_tri';                                                      // [C44] the drag area's centre
const TAU = Math.PI * 2;
const EVEN = 1 / 3;

// scratch (resize only)
const _mat = new THREE.Matrix4();
const _pos = new THREE.Vector3();
const _scl = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _eul = new THREE.Euler();
const _inv = new THREE.Matrix4();
const _ip = { x: 0, y: 0 };   // [C81 B] icon centre (load time)

/** Matrix of a placed part: position, rotation about x, scale (resize only) */
function placed(x, y, z, rx, sx, sy, sz) {
  return _mat.compose(_pos.set(x, y, z), _quat.setFromEuler(_eul.set(rx, 0, 0)), _scl.set(sx, sy, sz));
}

/** [C32] Bounds of `child`'s meshes in `parent`'s node space (load time) */
function boxIn(parent, child) {
  const p = collectPart(child);
  if (!p || !p.meshes.length) return null;
  parent.updateWorldMatrix(true, true);
  _inv.copy(parent.matrixWorld).invert();
  return p.box.clone().applyMatrix4(_inv.multiply(child.matrixWorld));
}

/** [C32] File depth (three z) of a part's node (load time; the scene root is the identity) */
const fileZ = (part) => part.node.matrixWorld.elements[14];

/** [C37] Bounds of the screen* meshes of `node` (itself or its descendants) in the node's space, or null (load time) */
function screenBoxOf(node) {
  if (!node) return null;
  node.updateWorldMatrix(true, true);
  const inv = new THREE.Matrix4().copy(node.matrixWorld).invert();
  let box = null;
  node.traverse((o) => {
    if (!o.isMesh || !SCREEN_PREFIX.test(o.material?.name ?? '')) return;
    if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
    const b = o.geometry.boundingBox.clone().applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld));
    box = box ? box.union(b) : b;
  });
  return box;
}

export class CockpitConsole {
  /**
   * @param {object} cfg     COCKPIT_CONSOLE
   * @param {object} layout  control layout (controlLayout.js), updated in place on resize
   * @param {{ screens?: object, modelPath?: string, maskPath?: string, teamColor?: number, level?: string }} [opts]
   *   screens = CockpitScreens (cockpit/screens.js; without it no screen panel); modelPath = console.glb
   *   (COCKPIT_MODELS.console, null = placeholders); maskPath = [C32] the faction's mask_console.glb (tried first; a
   *   load error / incomplete file falls back to modelPath); teamColor = paint of the model's team* materials;
   *   level = [C32] HUD level ('full' shows the console, 'light' / 'clear' hide it); cockpit = [C37] cockpit layout
   *   (COCKPIT_LAYOUTS key: 'mask' or 'capsule' console; maskPath is then the capsule file)
   */
  constructor(cfg, layout, { screens = null, modelPath = null, maskPath = null, teamColor = null, level = 'full',
    cockpit = null } = {}) {
    this.cfg = cfg;
    this.mcfg = COCKPIT_MASK;
    this.ccfg = COCKPIT_CAPSULE;  // [C37]
    this.scfg = COCKPIT_SHIELD;   // [C41]
    this.shield = null;           // [C41] loaded shield console parts (applyShield)
    this.prism = null;            // [C41] prism lamps { sensor, beams[3] }
    this.hcfg = COCKPIT_HEAVY;    // [C44]
    this.heavy = null;            // [C44] loaded heavy console parts (applyHeavy)
    this.triLamps = null;         // [C44] energy triangle segment lamps [3]
    this.kind = (COCKPIT_LAYOUTS[cockpit] ?? COCKPIT_LAYOUTS[COCKPIT_DATA.layout])?.console ?? 'mask';
    this.layout = layout;
    this.disposed = false;
    this.w = 1; this.h = 1;
    this.model = null;           // C12: loaded parts (applyModel), null = placeholders
    this.mask = null;            // [C32] loaded mask console parts (applyMask)
    this.capsule = null;         // [C37] loaded capsule parts (applyCapsule)
    this.time = 0;               // [C37] seconds shown (core pulse)
    this.core = null;            // [C37] core lamps { orb, rings[3] } of the capsule
    this.modelScene = null;
    this.ownedMats = [];         // team / cap clones of the model materials
    this.icons = null;           // [C81 B] energy corner icons { tex, mat, geos[3] } (addEnergyIcons)
    this.glowMats = [];          // model glow materials { mat, base } (follow the screen power)
    this.lamps = [];             // [C32] mask lamps { mat, base, on } (power x on, or x lampOff)
    this.power = 1;
    this.modelPath = modelPath;
    this.maskPath = maskPath;
    this.teamColor = teamColor;
    this.loadStarted = false;
    this.loadSettled = false;    // [C39] the model chain has ended (a model applied or every file failed): ArenaView.cockpitReady
    this.level = '';
    this.visible = true;         // [C32] false = HUD level without the console (ArenaView skips its pass)
    this.missilesReady = -1;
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
    // [C32] mask placement (resize only): node origins of the MFDs / ears in px, ear scale
    this.maskAt = { weapons: new THREE.Vector3(), heat: new THREE.Vector3(), tri: new THREE.Vector3(),
      radar: new THREE.Vector3(), mid: new THREE.Vector3() };
    this.earScale = 1;
    this.setLevel(level);
  }

  // ------------------------------------------------------------------------------------------------ HUD level (C32)

  /** HUD level: 'full' shows the console (loads the mask / console model the first time), others hide it */
  setLevel(level) {
    if (level === this.level) return;
    this.level = level;
    this.visible = level === 'full';
    if (this.visible && !this.loadStarted) this.startLoad();
    this.syncScreenMode();
  }

  /** Which atlas profile the screens show: the mask's, [C37] the capsule's, the panel's or none */
  syncScreenMode() {
    if (!this.screens) return;
    const mode = !this.visible ? 'off' : this.heavy ? 'heavy' : this.shield ? 'shield' : this.capsule ? 'capsule' : this.mask ? 'mask' : 'panel';
    const was = this.screens.mode;
    this.screens.setMode(mode);
    // [C37] the holo boards are translucent (their atlas rects are painted with alpha); the other profiles stay opaque
    const clear = this.screens.mode === 'capsule';
    if (this.screenMat && this.screenMat.transparent !== clear) {
      this.screenMat.transparent = clear;
      this.screenMat.depthWrite = !clear;
      this.screenMat.needsUpdate = true;
    }
    if (mode !== was && mode !== 'off' && this.w > 1) this.resize(this.w, this.h);   // rects / quads of the profile
  }

  /**
   * Mask console first, console.glb if it is missing or incomplete (each file at most once per console). [C37] A
   * capsule layout tries its capsule, then the Earth mask console, then console.glb.
   */
  startLoad() {
    this.loadStarted = true;
    const fallback = () => {
      if (!this.modelPath || this.disposed) { this.loadSettled = true; return; }
      loadCockpitPart(this.modelPath).then((scene) => { this.applyModel(scene, this.teamColor); this.loadSettled = true; });
    };
    const tries = [];
    if (this.maskPath) tries.push({ path: this.maskPath, kind: this.kind });
    if (this.kind !== 'mask' && COCKPIT_MODELS.maskConsole) tries.push({ path: COCKPIT_MODELS.maskConsole, kind: 'mask' });
    const next = (i) => {
      if (this.disposed) return;
      if (i >= tries.length) { fallback(); return; }
      const last = i === tries.length - 1;
      loadCockpitPart(tries[i].path).then((scene) => {
        const k = tries[i].kind;
        const ok = k === 'capsule' ? this.applyCapsule(scene, last) : k === 'shield' ? this.applyShield(scene, last)   // [C41]
          : k === 'heavy' ? this.applyHeavy(scene, last)   // [C44]
          : this.applyMask(scene, last);
        if (ok) this.loadSettled = true; else next(i + 1);
      });
    };
    next(0);
  }

  /**
   * Bezel panels + one merged quad mesh for every screen of both profiles ([C32] panel quads first, then the mask's;
   * the profile not shown keeps its quads collapsed); uv = the screen's atlas rect (fixed)
   */
  buildScreens(mesh) {
    const s = this.screens;
    const ids = s.cfg.order;
    const maskIds = s.maskCfg ? s.maskCfg.order : [];
    const capIds = s.capsuleCfg ? s.capsuleCfg.order : [];   // [C37]
    const shIds = s.shieldCfg ? s.shieldCfg.order : [];      // [C41]
    this.maskQuad0 = ids.length;   // index of the first mask quad
    this.capsuleQuad0 = ids.length + maskIds.length;   // [C37] index of the first capsule quad
    this.shieldQuad0 = this.capsuleQuad0 + capIds.length;   // [C41] index of the first shield quad
    const hvIds = s.heavyCfg ? s.heavyCfg.order : [];       // [C44]
    this.heavyQuad0 = this.shieldQuad0 + shIds.length;      // [C44] index of the first heavy quad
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
    const n = (ids.length + maskIds.length + capIds.length + shIds.length + hvIds.length) * QUAD_VERTS;
    this.screenPos = new THREE.BufferAttribute(new Float32Array(n * 3), 3);
    this.screenPos.setUsage(THREE.DynamicDrawUsage);
    const uv = new Float32Array(n * 2);
    const index = [];
    const cw = s.canvas.width, ch = s.canvas.height;
    const quad = (a, q) => {
      const u0 = a.x / cw, u1 = (a.x + a.w) / cw;
      const v1 = 1 - a.y / ch, v0 = 1 - (a.y + a.h) / ch;   // canvas y down, texture v up (flipY)
      // vertex order: top-left, top-right, bottom-left, bottom-right
      uv.set([u0, v1, u1, v1, u0, v0, u1, v0], q * QUAD_VERTS * 2);
      for (const k of QUAD_INDEX) index.push(q * QUAD_VERTS + k);
    };
    ids.forEach((id, q) => quad(s.atlas[id], q));
    maskIds.forEach((id, q) => quad(s.maskAtlas[id], this.maskQuad0 + q));
    capIds.forEach((id, q) => quad(s.capsuleAtlas[id], this.capsuleQuad0 + q));
    shIds.forEach((id, q) => quad(s.shieldAtlas[id], this.shieldQuad0 + q));   // [C41]
    hvIds.forEach((id, q) => quad(s.heavyAtlas[id], this.heavyQuad0 + q));     // [C44]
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
    s.cfg.order.forEach((id, q) => {
      const r = s.rects[id];
      if (r.on) this.setQuad(q, r.x, -r.y, r.x + r.w, -(r.y + r.h), zq);
      else this.setQuad(q, 0, 0, 0, 0, zq);
    });
    const total = this.screenPos.count / QUAD_VERTS;
    for (let q = this.maskQuad0; q < total; q++) this.setQuad(q, 0, 0, 0, 0, 0);   // [C32] mask profile hidden
    this.screenPos.needsUpdate = true;
  }

  /** Quad q of the screen mesh: left x0, top y0, right x1, bottom y1 (three px, y up), depth z (resize only) */
  setQuad(q, x0, y0, x1, y1, z) {
    const pos = this.screenPos.array;
    const o = q * QUAD_VERTS * 3;
    pos[o] = x0; pos[o + 1] = y0; pos[o + 2] = z;
    pos[o + 3] = x1; pos[o + 4] = y0; pos[o + 5] = z;
    pos[o + 6] = x0; pos[o + 7] = y1; pos[o + 8] = z;
    pos[o + 9] = x1; pos[o + 10] = y1; pos[o + 11] = z;
  }

  /** Screen brightness 0..1 (block C9 start sequence: the screens come up with the reactor) */
  setScreenPower(k) {
    this.power = clamp(k, 0, 1);
    if (this.screenMat) this.screenMat.color.setScalar(lerp(this.screens.cfg.powerOff, 1, this.power));
    for (const g of this.glowMats) g.mat.emissiveIntensity = g.base * this.power;   // C12: model indicator lamps
    for (const l of this.lamps) this.lightLamp(l, l.on);                            // [C32] mask lamps
    if (this.icons) {   // [C81 B] energy corner icons fade like the screens
      this.icons.mat.opacity = COCKPIT_ENERGY_ICONS.opacity * (this.screens ? lerp(this.screens.cfg.powerOff, 1, this.power) : this.power);
    }
  }

  /** [C32] Mask lamp on / off (its glow x the power; off keeps lampOff of it) */
  lightLamp(l, on) {
    l.on = on;
    l.mat.emissiveIntensity = l.base * this.power * (on ? 1 : this.mcfg.lampOff);
  }

  /** [C32] Ready missiles (missile lights on the left MFD; hudValues.missileReadout().ready, missiles only) */
  setMissiles(ready) {
    if (ready === this.missilesReady) return;
    this.missilesReady = ready;
    const lights = this.mask?.missileLights;
    if (!lights) return;
    for (let i = 0; i < lights.length; i++) lights[i].material = i < ready ? lights[i].userData.on : lights[i].userData.off;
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
    M.press = this.buildPress(M.buttons);
    M.batch = new PartBatch(this.scene);
    this.model = M;
    this.resize(this.w, this.h);
  }

  // ------------------------------------------------------------------------------------------------ mask console (C32)

  /**
   * mask_console.glb loaded: collects the parts (node names: docs/notes/c30-helmet-models.md), paints team* materials,
   * builds the moving parts (joystick sticks, rings, triggers), the missile lights and the lamps, hides the
   * placeholders. Returns false (scene disposed, nothing kept) when it is missing / incomplete: the caller loads the
   * fallback console.
   */
  applyMask(scene, last = true) {
    if (!scene) return false;
    if (this.disposed) { disposeCockpitScene(scene); return true; }
    const owned = [];
    paintScene(scene, this.teamColor, owned);
    const node = (name) => findPart(scene, name);
    const part = (name, skipScreens = false, skip = null) => collectPart(node(name), skip, skipScreens);
    const mc = COCKPIT_MASK_SCREENS;   // MFD boxes are needed for the layout even without a screens atlas
    // left MFD without its missile lights (they light one by one, drawn apart)
    const lightNodes = [];
    for (let i = 0; i < this.mcfg.missileLights; i++) { const n = node(`missile_light_${i}`); if (n) lightNodes.push(n); }
    // lamps by node (C30 Zapojení 7): ring + display light on tilt, fire on a shot, other glow* (line) power only
    const levers = this.collectLevers(scene, ['display'], ['fire']);
    const M = {
      sides: [part('mask_side_L'), part('mask_side_R')], fill: part('mask_fill'), center: part('mask_center'),
      bezels: [part('bezel_mask_L', true, lightNodes), part('bezel_mask_C', true), part('bezel_mask_R', true)],
      ears: [part('ear_L', true), part('ear_R', true)],
      lights: lightNodes.map((n) => collectPart(n)),
      levers, buttons: MODEL_BUTTONS.map((name) => part(name)),
    };
    // screen rects in their parent part's space: weapons / heat / tri in the bezels, radar / mid in the ears
    const parents = { weapons: M.bezels[0], heat: M.bezels[1], tri: M.bezels[2], radar: M.ears[0], mid: M.ears[1] };
    M.screenBox = {};
    for (const id of mc.order) M.screenBox[id] = parents[id] ? boxIn(parents[id].node, node(mc.mesh[id])) : null;
    const parts = [...M.sides, M.fill, M.center, ...M.bezels, ...M.ears, ...levers.flatMap((l) => [l.boot, l.stick, l.ring]),
      ...M.buttons];
    const screensOk = mc.order.every((id) => M.screenBox[id]);
    if (parts.some((p) => !p || !p.meshes.length) || !screensOk || M.lights.length !== this.mcfg.missileLights) {
      console.warn(last ? '[crew] mask console model incomplete, console.glb used' : '[crew] mask console model incomplete');
      for (const m of owned) m.dispose();
      disposeCockpitScene(scene);
      return false;
    }
    this.ownedMats.push(...owned);
    this.modelScene = scene;
    for (const p of [...M.sides, M.fill, M.center, ...M.bezels, ...M.ears]) p.z = fileZ(p);
    // indicator lamps (glow*) of the static parts follow the screen power
    const seen = new Set();
    for (const p of [...M.sides, M.fill, M.center, ...M.bezels, ...M.ears, ...levers.map((l) => l.boot), ...M.buttons]) {
      for (const s of p.meshes) {
        if (seen.has(s.material) || !GLOW_PREFIX.test(s.material.name ?? '')) continue;
        seen.add(s.material);
        this.glowMats.push({ mat: s.material, base: s.material.emissiveIntensity ?? 1 });
      }
    }
    // joysticks: stick under the placeholder pivot (tilts), ring under the base; their glow* materials cloned per
    // joystick (ring / display light on tilt, the red fire lamp on a shot)
    M.sticks = this.buildJoysticks(levers, seen);
    // missile lights: one mesh each, swapping between a lit and an unlit clone of their glow material
    const src = M.lights[0].meshes[0].material;
    const onLamp = this.lamp(src), offLamp = this.lamp(src);
    onLamp.on = true;
    M.lightGroup = new THREE.Group();
    M.missileLights = M.lights.map((p) => {
      const s = p.meshes[0];
      const m = new THREE.Mesh(s.geometry, offLamp.mat);
      m.userData.on = onLamp.mat;
      m.userData.off = offLamp.mat;
      p.node.updateWorldMatrix(true, false);
      // position inside the left MFD's node space (the group gets the MFD's placement)
      _inv.copy(M.bezels[0].node.matrixWorld).invert().multiply(p.node.matrixWorld).multiply(s.matrix);
      _inv.decompose(m.position, m.quaternion, m.scale);
      m.frustumCulled = false;
      M.lightGroup.add(m);
      return m;
    });
    this.scene.add(M.lightGroup);
    for (const l of this.lamps) this.lightLamp(l, l.on);
    this.missilesReady = -1;
    // triggers / centre button: as the console.glb ones (cap lights on a shot)
    M.press = this.buildPress(M.buttons);
    M.batch = new PartBatch(this.scene);
    this.mask = M;
    const was = this.screens?.mode;
    this.syncScreenMode();   // re-lays out by itself when the profile changed
    if (!this.screens || this.screens.mode === was) this.resize(this.w, this.h);
    return true;
  }

  // ------------------------------------------------------------------------------------------------ capsule (C37)

  /**
   * capsule_console.glb loaded (node names: docs/notes/c35-venus-helmet-models.md): static parts, the energy core (orb
   * + three rings, own material clones), the holo boards' outlines and screen rects, the control spheres (stick on the
   * file's pivot), triggers. Returns false (scene disposed, nothing kept) when it is missing / incomplete: the caller
   * tries the next console.
   */
  applyCapsule(scene, last = true) {
    if (!scene) return false;
    if (this.disposed) { disposeCockpitScene(scene); return true; }
    const C = this.ccfg, cs = COCKPIT_CAPSULE_SCREENS;
    const owned = [];
    paintScene(scene, this.teamColor, owned);
    const node = (name) => findPart(scene, name);
    const centerNode = node('mask_center');
    const coreNodes = CORE_NODES.map((n) => findPart(centerNode, n));
    const levers = this.collectLevers(scene, C.leverLamps.tilt, C.leverLamps.fire);
    const M = {
      sides: [collectPart(node('mask_side_L')), collectPart(node('mask_side_R'))],
      fill: collectPart(node('mask_fill')),
      center: collectPart(centerNode, coreNodes.filter(Boolean)),
      holos: cs.order.map((id) => collectPart(node(cs.mesh[id]), null, true)),   // outlines; the quad is the atlas'
      levers, buttons: MODEL_BUTTONS.map((name) => collectPart(node(name))),
    };
    M.screenBox = {};
    for (const id of cs.order) M.screenBox[id] = screenBoxOf(node(cs.mesh[id]));
    const parts = [...M.sides, M.fill, M.center, ...M.holos, ...levers.flatMap((l) => [l.boot, l.stick, l.ring]), ...M.buttons];
    if (parts.some((p) => !p || !p.meshes.length) || coreNodes.some((n) => !n || !n.isMesh)
      || cs.order.some((id) => !M.screenBox[id])) {
      console.warn(last ? '[crew] capsule console model incomplete, console.glb used'
        : '[crew] capsule console model incomplete, Earth mask console used');
      for (const m of owned) m.dispose();
      disposeCockpitScene(scene);
      return false;
    }
    this.ownedMats.push(...owned);
    this.modelScene = scene;
    for (const p of [...M.sides, M.fill, M.center, ...M.holos]) p.z = fileZ(p);
    M.center.fileY = centerNode.matrixWorld.elements[13];   // the centre part keeps its file height
    for (const l of levers) l.z = l.base.matrixWorld.elements[14];
    // indicator lamps (glow*) of the static parts follow the screen power
    const seen = new Set();
    for (const p of [...M.sides, M.fill, M.center, ...M.holos, ...levers.map((l) => l.boot), ...M.buttons]) {
      for (const s of p.meshes) {
        if (seen.has(s.material) || !GLOW_PREFIX.test(s.material.name ?? '')) continue;
        seen.add(s.material);
        this.glowMats.push({ mat: s.material, base: s.material.emissiveIntensity ?? 1 });
      }
    }
    // energy core: one mesh per node in the centre part's space, each with its own glow clone (orb pulse, ring share)
    M.coreGroup = new THREE.Group();
    M.coreGroup.name = 'core';
    const lamps = coreNodes.map((n) => {
      const mat = n.material.clone();
      this.ownedMats.push(mat);
      const m = new THREE.Mesh(n.geometry, mat);
      _inv.copy(centerNode.matrixWorld).invert().multiply(n.matrixWorld);
      _inv.decompose(m.position, m.quaternion, m.scale);
      m.frustumCulled = false;
      M.coreGroup.add(m);
      return { mat, base: n.material.emissiveIntensity ?? 1 };
    });
    this.core = { orb: lamps[0], rings: lamps.slice(1) };
    M.orbPos = new THREE.Vector3().setFromMatrixPosition(_inv.copy(centerNode.matrixWorld).invert().multiply(coreNodes[0].matrixWorld));
    this.scene.add(M.coreGroup);
    // [C81 B] shield / arm / leg past the rings, in the ring directions
    this.addEnergyIcons(M.coreGroup, M.orbPos, coreNodes.map((n) => boxIn(centerNode, n)), C.energyIcon);
    // control spheres: the stick (orb, core, orbit ring) on the pivot, which stands on the file's *_pivot node
    M.sticks = this.buildJoysticks(levers, seen);
    // [C37 QA] the spheres' reach above / beside their base (u, file space): the holo boards keep clear of it
    M.leverTop = 0; M.leverHalf = 0;
    for (const l of levers) {
      const ringY = l.ring.node.matrixWorld.elements[13] - l.base.matrixWorld.elements[13];
      const ringX = l.ring.node.matrixWorld.elements[12] - l.base.matrixWorld.elements[12];
      M.leverTop = Math.max(M.leverTop, l.boot.box.max.y, l.pivotPos.y + l.stick.box.max.y, ringY + l.ring.box.max.y);
      M.leverHalf = Math.max(M.leverHalf, -l.boot.box.min.x, l.boot.box.max.x,
        -(l.pivotPos.x + l.stick.box.min.x), l.pivotPos.x + l.stick.box.max.x, -(ringX + l.ring.box.min.x), ringX + l.ring.box.max.x);
    }
    for (const l of this.lamps) this.lightLamp(l, l.on);
    M.press = this.buildPress(M.buttons);
    M.batch = new PartBatch(this.scene);
    M.at = {};
    for (const id of cs.order) M.at[id] = { x: 0, y: 0, z: 0, k: 1 };
    this.capsule = M;
    const was = this.screens?.mode;
    this.syncScreenMode();   // re-lays out by itself when the profile changed
    if (!this.screens || this.screens.mode === was) this.resize(this.w, this.h);
    return true;
  }

  /**
   * Capsule laid out for a w x h screen (C35 Zapojení 3): static parts merged per material, holo boards and their
   * screen quads, spheres, triggers, the core's drag area (end of resize)
   */
  layoutCapsule(w, h) {
    const C = this.ccfg, M = this.capsule, L = this.layout, u = this.u;
    const W = w / u;
    const bottom = -h;
    const X = (xu) => w / 2 + xu * u;     // u from the screen centre -> px
    const Y = (zu) => bottom + zu * u;    // u above the bottom edge -> three y
    const b = M.batch;
    b.begin();
    const [sl, sr] = M.sides;
    b.add(sl, placed(-sl.box.min.x * u, Y(-sl.box.min.y), sl.z * u, 0, u, u, u));
    b.add(sr, placed(w - sr.box.max.x * u, Y(-sr.box.min.y), sr.z * u, 0, u, u, u));
    const c = M.center;
    const cy = Y(c.fileY);
    b.add(c, placed(X(0), cy, c.z * u, 0, u, u, u));
    M.coreGroup.position.set(X(0), cy, c.z * u);
    M.coreGroup.scale.setScalar(u);
    this.liftEnergyIcons(cy, h);   // [C81 B]
    // fill strips (only where the sides and the centre part leave a gap: 19.5:9)
    if (W >= 2 * (C.sideInset + C.centerHalf)) {
      const f = M.fill;
      const fw = f.box.max.x - f.box.min.x;
      const fillLen = W / 2 - C.sideInset - C.centerHalf + 2 * C.fillOverlap;
      const sx = (fillLen * u) / fw;
      const y = Y(-f.box.min.y);
      b.add(f, placed(X(-W / 2 + C.sideInset - C.fillOverlap) - f.box.min.x * sx, y, f.z * u, 0, sx, u, u));
      b.add(f, placed(X(W / 2 - C.sideInset + C.fillOverlap) - f.box.max.x * sx, y, f.z * u, 0, sx, u, u));
    }
    // holo boards: L / R at the side edges (smaller on narrow screens, in a smaller unit when their top would pass the
    // console limit), radar / camo on the mask at -+ centerW x W
    const cs = COCKPIT_CAPSULE_SCREENS, sb = M.screenBox, at = M.at;
    const hs = lerp(C.holoScaleNarrow, 1, clamp((W - C.holoNarrowW) / (C.holoWideW - C.holoNarrowW), 0, 1));
    const uh = Math.min(u, (this.cfg.sideHeight * h) / C.holoSide.top);
    // [C37 QA] bigger touch scale = bigger spheres (u) while the boards are capped (uh); [C41 QA] the board goes above
    // the sphere only while it keeps a fair size, else beside it (sideScreens.js; it used to shrink to nothing)
    const lx = W / 2 - C.lever.insetW * W;
    const lc = w / 2 - lx * u;   // left sphere foot, px from the left
    const so = SIDE_IN;
    so.limit = this.cfg.sideHeight * h;
    so.outer = C.holoSide.fromEdge * uh;
    so.bottom = C.holoSide.bottom * uh;
    so.k = hs * uh;
    so.fw = Math.max(sb.holoL.max.x - sb.holoL.min.x, sb.holoR.max.x - sb.holoR.min.x);
    so.fh = C.holoSide.top - C.holoSide.bottom;
    so.leverOut = lc - M.leverHalf * u; so.leverIn = lc + M.leverHalf * u;
    so.leverTop = (C.lever.height + M.leverTop + C.holoLeverGap) * u;
    so.gap = C.holoLeverGap * u;
    // [C46 QA] room beside the sphere for at least holoMinFramePx x view (not into the centre part)
    const holoMinPx = C.holoMinFramePx * hudViewScale(w, h);
    so.innerMax = innerMaxWithFloor(C.holoInnerMaxW * w, so.leverIn, so.gap, holoMinPx, w / 2 - C.centerHalf * u - so.gap);
    so.minShare = C.holoMinShare;
    // [C46 QA] size floor: no room beside the sphere (big touch scale) = above it at holoMinPx wide, past the console limit
    so.minK = holoMinPx / so.fw;
    const sp = placeSideScreen(so, SIDE_OUT);
    so.minK = 0;
    const kh = sp.k;
    const hb = bottom + sp.bottom;
    for (let i = 0; i < cs.order.length; i++) {
      const id = cs.order[i], box = sb[id], a = at[id];
      if (id === 'holoL' || id === 'holoR') {
        a.k = kh;
        a.x = id === 'holoL' ? sp.outer - box.min.x * kh : w - sp.outer - box.max.x * kh;
        a.y = hb - box.min.y * kh;
      } else {
        a.k = u;
        a.x = X((id === 'holoRadar' ? -1 : 1) * C.holoLow.centerW * W) - ((box.min.x + box.max.x) / 2) * u;
        a.y = Y(C.holoLow.bottom) - box.min.y * u;
      }
      a.z = M.holos[i].z * u;
      b.add(M.holos[i], placed(a.x, a.y, a.z, 0, a.k, a.k, a.k));
    }
    // control spheres: legs on the move side, torso mirrored; the pivot at the file's *_pivot node (x: lx above)
    for (let i = 0; i < 2; i++) {
      const left = (i === 0) === L.moveOnLeft;
      const x = X(left ? -lx : lx), y = Y(C.lever.height), z = M.levers[i].z * u;
      const lever = i === 0 ? this.moveLever : this.weaponLever;
      lever.base.position.set(x, y, z);
      lever.base.rotation.x = 0;
      lever.pivot.position.copy(M.sticks[i].pivotPos).multiplyScalar(u);
      b.add(M.levers[i].boot, placed(x, y, z, 0, u, u, u));
      M.sticks[i].stick.scale.setScalar(u);
      M.sticks[i].ring.scale.setScalar(u);
    }
    b.end();
    // triggers under the fire zones (only with the big fire buttons), centre button per config (as the Earth mask)
    const showTriggers = C.triggersWithFireButtons && L.fireButtons;
    const buttonAt = [L.fireLeft, L.fireRight, L.centerTorso];
    for (let i = 0; i < M.press.length; i++) {
      const p = M.press[i];
      const z0 = buttonAt[i];
      p.group.visible = i < 2 ? showTriggers : C.showCenterButton;
      const s = (z0.r * this.cfg.buttonFaceShare) / p.r;
      p.z = p.back * u;
      p.group.scale.set(s, s, u);
      p.group.position.set(z0.x, -z0.y, p.z);
      p.level = -1;
    }
    this.placeCapsuleScreens(X(0) + M.orbPos.x * u, cy + M.orbPos.y * u);
  }

  /** Capsule screen quads on their boards (+ CSS rects), the core's drag area = rects.tri; other profiles collapsed */
  placeCapsuleScreens(coreX, coreY) {
    const s = this.screens;
    if (!s) return;
    const cs = s.capsuleCfg, M = this.capsule, u = this.u;
    for (let q = 0; q < this.capsuleQuad0; q++) this.setQuad(q, 0, 0, 0, 0, 0);
    const total = this.screenPos.count / QUAD_VERTS;
    for (let q = this.shieldQuad0; q < total; q++) this.setQuad(q, 0, 0, 0, 0, 0);   // [C41] shield profile hidden
    for (const id in s.rects) s.rects[id].on = false;
    cs.order.forEach((id, i) => {
      const box = M.screenBox[id], a = M.at[id], k = a.k;
      const x0 = a.x + box.min.x * k, x1 = a.x + box.max.x * k;
      const y1 = a.y + box.max.y * k, y0 = a.y + box.min.y * k;   // three y: top / bottom
      this.setQuad(this.capsuleQuad0 + i, x0, y1, x1, y0, a.z + box.max.z * k + cs.quadLift * u);
      const r = s.rects[id];
      r.on = true; r.x = x0; r.y = -y1; r.w = x1 - x0; r.h = y1 - y0;
    });
    const R = this.ccfg.coreHit * u;
    const t = s.rects.tri;
    t.on = true; t.x = coreX - R; t.y = -coreY - R; t.w = 2 * R; t.h = 2 * R;
    this.screenPos.needsUpdate = true;
    s.split = false;
    s.layoutVersion++;
  }

  /** [C37] Core lamps: the orb pulses, each ring glows by its energy share (screens.readout), all x the screen power */
  updateCore(dt) {
    const C = this.ccfg, core = this.core;
    const period = 1 / C.corePulseHz;
    this.time = (this.time + dt) % period;
    const pulse = C.corePulseMin + (1 - C.corePulseMin) * (0.5 + 0.5 * Math.sin((this.time / period) * TAU));
    core.orb.mat.emissiveIntensity = core.orb.base * this.power * pulse;
    const rd = this.screens?.readout;
    this.ringGlow(core.rings[0], rd ? rd.energyShield : EVEN);
    this.ringGlow(core.rings[1], rd ? rd.energyWeapons : EVEN);
    this.ringGlow(core.rings[2], rd ? rd.energyMove : EVEN);
  }

  ringGlow(l, share) {
    const C = this.ccfg;
    l.mat.emissiveIntensity = l.base * this.power * lerp(C.coreRingMin, 1, clamp(share / C.coreFullShare, 0, 1));
  }

  // ------------------------------------------------------------------------------------------------ shield console (C41)

  /**
   * shield_console.glb loaded (node names: docs/notes/c40-mercury-cockpit-models.md): static parts, the prism lamps
   * (sensor dot + three beams, own material clones), the mask dots (lit / unlit lamp clones), the screens' frames and
   * plate rects, the prism levers (stick on the file's pivot), triggers. Returns false (scene disposed, nothing kept)
   * when it is missing / incomplete: the caller tries the next console.
   */
  applyShield(scene, last = true) {
    if (!scene) return false;
    if (this.disposed) { disposeCockpitScene(scene); return true; }
    const C = this.scfg, cs = COCKPIT_SHIELD_SCREENS;
    const owned = [];
    paintScene(scene, this.teamColor, owned);
    const node = (name) => findPart(scene, name);
    const centerNode = node('mask_center');
    const prismNodes = PRISM_NODES.map((n) => findPart(centerNode, n));
    const prismNode = findPart(centerNode, PRISM_NODE);
    const sideNodes = SHIELD_SIDES.map(node);
    const dotNodes = sideNodes.map((sn, i) => {
      const list = [];
      for (let j = 0; j < C.sideDots; j++) { const d = findPart(sn, `${SHIELD_SIDES[i]}_dot_${j}`); if (d) list.push(d); }
      return list;
    });
    const levers = this.collectLevers(scene, C.leverLamps.tilt, C.leverLamps.fire);
    const M = {
      sides: sideNodes.map((sn, i) => collectPart(sn, dotNodes[i])),
      fill: collectPart(node('mask_fill')),
      center: collectPart(centerNode, prismNodes.filter(Boolean)),
      frames: cs.order.map((id) => collectPart(node(cs.mesh[id]), null, true)),   // frames; the plate is the atlas quad
      levers, buttons: MODEL_BUTTONS.map((name) => collectPart(node(name))),
    };
    M.screenBox = {};
    for (const id of cs.order) M.screenBox[id] = screenBoxOf(node(cs.mesh[id]));
    const parts = [...M.sides, M.fill, M.center, ...M.frames, ...levers.flatMap((l) => [l.boot, l.stick]), ...M.buttons];
    const dotsOk = dotNodes.every((l) => l.length === C.sideDots && l.every((d) => d.isMesh));
    if (parts.some((p) => !p || !p.meshes.length) || prismNodes.some((n) => !n || !n.isMesh) || !prismNode || !dotsOk
      || cs.order.some((id) => !M.screenBox[id])) {
      console.warn(last ? '[crew] shield console model incomplete, console.glb used'
        : '[crew] shield console model incomplete, Earth mask console used');
      for (const m of owned) m.dispose();
      disposeCockpitScene(scene);
      return false;
    }
    this.ownedMats.push(...owned);
    this.modelScene = scene;
    for (const p of [...M.sides, M.fill, M.center, ...M.frames]) {
      p.z = fileZ(p);
      p.fileY = p.node.matrixWorld.elements[13];   // heights from the bottom edge (u)
    }
    for (const l of levers) l.z = l.base.matrixWorld.elements[14];
    // indicator lamps (glow*) of the static parts follow the screen power (base glow of the levers, prism outline, ...)
    const seen = new Set();
    for (const p of [...M.sides, M.fill, M.center, ...M.frames, ...levers.map((l) => l.boot), ...M.buttons]) {
      for (const s of p.meshes) {
        if (seen.has(s.material) || !GLOW_PREFIX.test(s.material.name ?? '')) continue;
        seen.add(s.material);
        this.glowMats.push({ mat: s.material, base: s.material.emissiveIntensity ?? 1 });
      }
    }
    // prism lamps: one mesh per node in the centre part's space, each with its own glow clone (pulse, beam share)
    centerNode.updateWorldMatrix(true, true);
    M.prismGroup = new THREE.Group();
    M.prismGroup.name = 'prism';
    const lamps = prismNodes.map((n) => {
      const mat = n.material.clone();
      this.ownedMats.push(mat);
      const m = new THREE.Mesh(n.geometry, mat);
      _inv.copy(centerNode.matrixWorld).invert().multiply(n.matrixWorld);
      _inv.decompose(m.position, m.quaternion, m.scale);
      m.frustumCulled = false;
      M.prismGroup.add(m);
      return { mat, base: n.material.emissiveIntensity ?? 1 };
    });
    this.prism = { sensor: lamps[0], beams: lamps.slice(1) };
    M.prismPos = new THREE.Vector3().setFromMatrixPosition(_inv.copy(centerNode.matrixWorld).invert().multiply(prismNode.matrixWorld));
    this.scene.add(M.prismGroup);
    // [C81 B] shield / arm / leg past the prism and its beams, along the beams
    this.addEnergyIcons(M.prismGroup, M.prismPos, [prismNode, ...prismNodes].map((n) => boxIn(centerNode, n)), C.energyIcon);
    // mask dots: one group per side (placed like its side), each dot swapping between a lit and an unlit lamp clone
    const src = dotNodes[0][0].material;
    const onLamp = this.lamp(src), offLamp = this.lamp(src);
    onLamp.on = true;
    M.dots = dotNodes.map((list, i) => {
      const g = new THREE.Group();
      g.name = `${SHIELD_SIDES[i]}_dots`;
      const sn = sideNodes[i];
      const meshes = list.map((d) => {
        const m = new THREE.Mesh(d.geometry, offLamp.mat);
        _inv.copy(sn.matrixWorld).invert().multiply(d.matrixWorld);   // dot in its side's node space
        _inv.decompose(m.position, m.quaternion, m.scale);
        m.frustumCulled = false;
        g.add(m);
        return m;
      });
      this.scene.add(g);
      return { group: g, meshes, lit: -1 };
    });
    M.dotOn = onLamp.mat;
    M.dotOff = offLamp.mat;
    // prism levers: the stick (shaft, grip, strip, trigger) on the pivot, which stands on the file's *_pivot node
    M.sticks = this.buildJoysticks(levers, seen);
    // the levers' reach above / beside their foot (u, file space): the side screens keep clear of it
    M.leverTop = 0; M.leverHalf = 0;
    for (const l of levers) {
      M.leverTop = Math.max(M.leverTop, l.boot.box.max.y, l.pivotPos.y + l.stick.box.max.y);
      M.leverHalf = Math.max(M.leverHalf, -l.boot.box.min.x, l.boot.box.max.x, -(l.pivotPos.x + l.stick.box.min.x),
        l.pivotPos.x + l.stick.box.max.x);
    }
    for (const l of this.lamps) this.lightLamp(l, l.on);
    M.press = this.buildPress(M.buttons);
    M.batch = new PartBatch(this.scene);
    M.at = {};
    for (const id of cs.order) M.at[id] = { x: 0, y: 0, z: 0, k: 1 };
    this.shield = M;
    const was = this.screens?.mode;
    this.syncScreenMode();   // re-lays out by itself when the profile changed
    if (!this.screens || this.screens.mode === was) this.resize(this.w, this.h);
    return true;
  }

  /**
   * Shield console laid out for a w x h screen (C40 Zapojení 3): static parts merged per material, the screens and their
   * quads, levers, triggers, the prism's drag area (end of resize)
   */
  layoutShield(w, h) {
    const C = this.scfg, M = this.shield, L = this.layout, u = this.u;
    const W = w / u;
    const bottom = -h;
    const X = (xu) => w / 2 + xu * u;     // u from the screen centre -> px
    const Y = (zu) => bottom + zu * u;    // u above the bottom edge -> three y
    const b = M.batch;
    b.begin();
    // sides: scaled in x by W / (16/9) from their corner (the knee stays at 0.2 W), dots with them
    const sx = W / C.sideRefW;
    for (let i = 0; i < 2; i++) {
      const sp = M.sides[i];
      const x = X((i === 0 ? -1 : 1) * (W / 2 - sx * C.sideOrigin)), y = Y(sp.fileY), z = sp.z * u;
      b.add(sp, placed(x, y, z, 0, sx * u, u, u));
      const g = M.dots[i].group;
      g.position.set(x, y, z);
      g.scale.set(sx * u, u, u);
    }
    // centre part with the prism at its file height
    const c = M.center;
    const cy = Y(c.fileY);
    b.add(c, placed(X(0), cy, c.z * u, 0, u, u, u));
    M.prismGroup.position.set(X(0), cy, c.z * u);
    M.prismGroup.scale.setScalar(u);
    this.liftEnergyIcons(cy, h);   // [C81 B]
    // fill strips only where the sides and the centre leave a gap (not before ~21:9 with the scaled sides)
    const gap = W / 2 - C.centerHalf - C.sideLen * sx;
    if (gap > 0) {
      const f = M.fill;
      const fw = f.box.max.x - f.box.min.x, fc = (f.box.min.x + f.box.max.x) / 2;
      const xa = -W / 2 + C.sideLen * sx - C.fillOverlap, xb = -C.centerHalf + C.fillOverlap;
      const fsx = ((xb - xa) * u) / fw;
      const y = Y(f.fileY);
      b.add(f, placed(X((xa + xb) / 2) - fc * fsx, y, f.z * u, 0, fsx, u, u));
      b.add(f, placed(X(-(xa + xb) / 2) - fc * fsx, y, f.z * u, 0, fsx, u, u));
    }
    // screens L / R: outer frame edge fromEdge from the side, frame bottom at screenSide.bottom; smaller on narrow screens,
    // in a smaller unit when the top would pass the console limit, above a lever reaching under them
    const cs = COCKPIT_SHIELD_SCREENS, at = M.at;
    const ks = lerp(C.screenScaleNarrow, 1, clamp((W - C.screenNarrowW) / (C.screenWideW - C.screenNarrowW), 0, 1));
    const fbL = M.frames[0].box, fbR = M.frames[1].box;
    const frameH = fbL.max.y - fbL.min.y;
    const frameW = Math.max(fbL.max.x - fbL.min.x, fbR.max.x - fbR.min.x);
    const uh = Math.min(u, (this.cfg.sideHeight * h) / (C.screenSide.bottom + frameH));
    // [C41 QA] the levers are sized in u, the screens capped (uh): beside / above the lever (sideScreens.js)
    const lx = W / 2 - C.lever.insetW * W;
    const lc = w / 2 - lx * u;   // left lever foot, px from the left
    // [C44 QA] lever unit: the levers shrink so their top stays within the console limit (foot x stays in u)
    const lu = Math.min(u, (this.cfg.sideHeight * h) / (C.lever.height + M.leverTop));
    const so = SIDE_IN;
    so.limit = this.cfg.sideHeight * h;
    so.outer = C.screenSide.fromEdge * uh;
    so.bottom = C.screenSide.bottom * uh;
    so.k = ks * uh;
    so.fw = frameW; so.fh = frameH;
    so.leverOut = lc - M.leverHalf * lu; so.leverIn = lc + M.leverHalf * lu;
    so.leverTop = (C.lever.height + M.leverTop) * lu + C.screenLeverGap * u;
    so.gap = C.screenLeverGap * u;
    // [C44 QA] narrow views reach farther in; [C46 QA] room beside the lever for at least screenMinFramePx x view
    so.innerMax = innerMaxWithFloor(innerMaxPx(w, h, C.screenInnerMaxW, C.screenInnerMaxNarrowW, C.screenInnerAspect),
      so.leverIn, so.gap, C.screenMinFramePx * hudViewScale(w, h), w / 2 - C.centerHalf * u - so.gap);
    so.minShare = C.screenMinShare;
    const sp = placeSideScreen(so, SIDE_OUT);
    const kh = sp.k;
    for (let i = 0; i < cs.order.length; i++) {
      const id = cs.order[i], a = at[id], fr = M.frames[i];
      if (i < 2) {
        a.k = kh;
        a.x = i === 0 ? sp.outer - fbL.min.x * kh : w - sp.outer - fbR.max.x * kh;
        a.y = bottom + sp.bottom - (i === 0 ? fbL : fbR).min.y * kh;
      } else {
        a.k = u;
        a.x = X((id === 'shRadar' ? -1 : 1) * C.screenLow.centerW * W);
        a.y = Y(fr.fileY);
      }
      a.z = fr.z * u;
      b.add(fr, placed(a.x, a.y, a.z, 0, a.k, a.k, a.k));
    }
    // prism levers: legs on the move side, torso mirrored; the pivot at the file's *_pivot node (sized in lu)
    for (let i = 0; i < 2; i++) {
      const left = (i === 0) === L.moveOnLeft;
      const x = X(left ? -lx : lx), y = bottom + C.lever.height * lu, z = M.levers[i].z * u;
      const lever = i === 0 ? this.moveLever : this.weaponLever;
      lever.base.position.set(x, y, z);
      lever.base.rotation.x = 0;
      lever.pivot.position.copy(M.sticks[i].pivotPos).multiplyScalar(lu);
      b.add(M.levers[i].boot, placed(x, y, z, 0, lu, lu, lu));
      M.sticks[i].stick.scale.setScalar(lu);
    }
    b.end();
    // triggers under the fire zones (only with the big fire buttons), centre button per config (as the Earth mask)
    const showTriggers = C.triggersWithFireButtons && L.fireButtons;
    const buttonAt = [L.fireLeft, L.fireRight, L.centerTorso];
    for (let i = 0; i < M.press.length; i++) {
      const p = M.press[i];
      const z0 = buttonAt[i];
      p.group.visible = i < 2 ? showTriggers : C.showCenterButton;
      const s = (z0.r * this.cfg.buttonFaceShare) / p.r;
      p.z = p.back * u;
      p.group.scale.set(s, s, u);
      p.group.position.set(z0.x, -z0.y, p.z);
      p.level = -1;
    }
    this.placeShieldScreens(X(0) + M.prismPos.x * u, cy + M.prismPos.y * u);
  }

  /** Shield screen quads on their plates (+ CSS rects), the prism's drag area = rects.tri; other profiles collapsed */
  placeShieldScreens(prismX, prismY) {
    const s = this.screens;
    if (!s) return;
    const cs = s.shieldCfg, M = this.shield, u = this.u;
    for (let q = 0; q < this.shieldQuad0; q++) this.setQuad(q, 0, 0, 0, 0, 0);
    const total = this.screenPos.count / QUAD_VERTS;
    for (let q = this.heavyQuad0; q < total; q++) this.setQuad(q, 0, 0, 0, 0, 0);   // [C44] heavy profile hidden
    for (const id in s.rects) s.rects[id].on = false;
    cs.order.forEach((id, i) => {
      const box = M.screenBox[id], a = M.at[id], k = a.k;
      const x0 = a.x + box.min.x * k, x1 = a.x + box.max.x * k;
      const y1 = a.y + box.max.y * k, y0 = a.y + box.min.y * k;   // three y: top / bottom
      this.setQuad(this.shieldQuad0 + i, x0, y1, x1, y0, a.z + box.max.z * k + cs.quadLift * u);
      const r = s.rects[id];
      r.on = true; r.x = x0; r.y = -y1; r.w = x1 - x0; r.h = y1 - y0;
    });
    const R = this.scfg.coreHit * u;
    const t = s.rects.tri;
    t.on = true; t.x = prismX - R; t.y = -prismY - R; t.w = 2 * R; t.h = 2 * R;
    this.screenPos.needsUpdate = true;
    s.split = false;
    s.layoutVersion++;
  }

  /**
   * [C41] Prism lamps (the sensor dot pulses, each beam glows by its energy share) and the mask dots (left / right arm
   * charge, lit from the edge), all x the screen power; dots swap materials only when a lit count changed
   */
  updateShield(dt) {
    const C = this.scfg, pr = this.prism;
    const period = 1 / C.sensorPulseHz;
    this.time = (this.time + dt) % period;
    const pulse = C.sensorPulseMin + (1 - C.sensorPulseMin) * (0.5 + 0.5 * Math.sin((this.time / period) * TAU));
    pr.sensor.mat.emissiveIntensity = pr.sensor.base * this.power * pulse;
    const rd = this.screens?.readout;
    this.beamGlow(pr.beams[0], rd ? rd.energyShield : EVEN);
    this.beamGlow(pr.beams[1], rd ? rd.energyWeapons : EVEN);
    this.beamGlow(pr.beams[2], rd ? rd.energyMove : EVEN);
    const M = this.shield;
    for (let i = 0; i < M.dots.length; i++) {
      const d = M.dots[i];
      const lit = litOf(rd?.armCharge ? rd.armCharge[i] : 0, d.meshes.length);
      if (lit === d.lit) continue;
      d.lit = lit;
      for (let j = 0; j < d.meshes.length; j++) d.meshes[j].material = j < lit ? M.dotOn : M.dotOff;
    }
  }

  beamGlow(l, share) {
    const C = this.scfg;
    l.mat.emissiveIntensity = l.base * this.power * lerp(C.coreBeamMin, 1, clamp(share / C.coreFullShare, 0, 1));
  }

  // ------------------------------------------------------------------------------------------------ heavy console (C44)

  /**
   * heavy_console.glb loaded (node names: docs/notes/c43-mars-cockpit-models.md): static parts (sides, fill, centre
   * without its counter digits and triangle segments, CRT frames, hoses), the triangle segment lamps (own material
   * clones), the CRT plate rects and the counter digit rects (atlas quads), the heavy levers (stick on the file's pivot,
   * grip button = fire lamp), triggers. Returns false (scene disposed, nothing kept) when it is missing / incomplete:
   * the caller tries the next console.
   */
  applyHeavy(scene, last = true) {
    if (!scene) return false;
    if (this.disposed) { disposeCockpitScene(scene); return true; }
    const C = this.hcfg, hs = COCKPIT_HEAVY_SCREENS;
    const owned = [];
    paintScene(scene, this.teamColor, owned);
    const node = (name) => findPart(scene, name);
    const centerNode = node('mask_center');
    const triNode = findPart(centerNode, TRI_NODE);
    const segNodes = TRI_SEGS.map((n) => findPart(centerNode, n));
    const segParts = segNodes.map((n) => collectPart(n));
    const levers = this.collectLevers(scene, C.leverLamps.tilt, C.leverLamps.fire);
    const M = {
      sides: SHIELD_SIDES.map((n) => collectPart(node(n))),
      fill: collectPart(node('mask_fill')),
      center: collectPart(centerNode, segNodes.filter(Boolean), true),   // digits = atlas quads, segments = lamps
      frames: hs.screens.map((id) => collectPart(node(hs.mesh[id]), null, true)),   // frames; the plate is the atlas quad
      hoses: C.hoses.map((n) => collectPart(node(n))),
      levers, buttons: MODEL_BUTTONS.map((name) => collectPart(node(name))),
    };
    M.screenBox = {};
    for (const id of hs.screens) M.screenBox[id] = screenBoxOf(node(hs.mesh[id]));
    for (const id of hs.digits) {   // counter digits in the centre part's space
      const dn = findPart(centerNode, hs.mesh[id]);
      M.screenBox[id] = dn ? boxIn(centerNode, dn) : null;
    }
    const parts = [...M.sides, M.fill, M.center, ...M.frames, ...M.hoses, ...levers.flatMap((l) => [l.boot, l.stick]),
      ...M.buttons, ...segParts];
    if (parts.some((p) => !p || !p.meshes.length) || !triNode || hs.order.some((id) => !M.screenBox[id])) {
      console.warn(last ? '[crew] heavy console model incomplete, console.glb used'
        : '[crew] heavy console model incomplete, Earth mask console used');
      for (const m of owned) m.dispose();
      disposeCockpitScene(scene);
      return false;
    }
    this.ownedMats.push(...owned);
    this.modelScene = scene;
    for (const p of [...M.sides, M.fill, M.center, ...M.frames, ...M.hoses]) {
      p.z = fileZ(p);
      p.fileY = p.node.matrixWorld.elements[13];   // heights from the bottom edge (u)
    }
    for (const l of levers) l.z = l.base.matrixWorld.elements[14];
    // hoses: their offset from the lever foot on their side in the file (they follow the levers' feet)
    const lxFile = levers.map((l) => l.base.matrixWorld.elements[12]);
    const lyFile = levers.map((l) => l.base.matrixWorld.elements[13]);
    M.hoseOff = M.hoses.map((hp, i) => {
      const e = hp.node.matrixWorld.elements;
      const j = (lxFile[0] < lxFile[1]) === (i === 0) ? 0 : 1;
      return { x: e[12] - lxFile[j], y: e[13] - lyFile[j] };
    });
    // indicator lamps (glow*) of the static parts follow the screen power (triangle outline, red lines, ...)
    const seen = new Set();
    for (const p of [...M.sides, M.fill, M.center, ...M.frames, ...M.hoses, ...levers.map((l) => l.boot), ...M.buttons]) {
      for (const s of p.meshes) {
        if (seen.has(s.material) || !GLOW_PREFIX.test(s.material.name ?? '')) continue;
        seen.add(s.material);
        this.glowMats.push({ mat: s.material, base: s.material.emissiveIntensity ?? 1 });
      }
    }
    // triangle segments: one group per segment in the centre part's space, each with its own glow clone (energy share)
    centerNode.updateWorldMatrix(true, true);
    M.triGroup = new THREE.Group();
    M.triGroup.name = 'energy_triangle';
    this.triLamps = segParts.map((part, i) => {
      const src = part.meshes[0].material;
      const mat = src.clone();
      this.ownedMats.push(mat);
      const swap = new Map();
      for (const s of part.meshes) swap.set(s.material, mat);
      const g = new THREE.Group();
      addPartMeshes(part, g, swap);
      _inv.copy(centerNode.matrixWorld).invert().multiply(segNodes[i].matrixWorld);
      _inv.decompose(g.position, g.quaternion, g.scale);
      M.triGroup.add(g);
      return { mat, base: src.emissiveIntensity ?? 1 };
    });
    M.triPos = new THREE.Vector3().setFromMatrixPosition(_inv.copy(centerNode.matrixWorld).invert().multiply(triNode.matrixWorld));
    this.scene.add(M.triGroup);
    // [C81 B] shield / arm / leg past the triangle and its segments, at its corners' directions
    this.addEnergyIcons(M.triGroup, M.triPos, [triNode, ...segNodes].map((n) => boxIn(centerNode, n)), C.energyIcon);
    // heavy levers: the stick (boot rings, shaft, grip, button, trigger) on the pivot at the file's *_pivot node
    M.sticks = this.buildJoysticks(levers, seen);
    // the levers' reach above / beside their foot (u, file space): the side screens keep clear of it
    M.leverTop = 0; M.leverHalf = 0;
    for (const l of levers) {
      M.leverTop = Math.max(M.leverTop, l.boot.box.max.y, l.pivotPos.y + l.stick.box.max.y);
      M.leverHalf = Math.max(M.leverHalf, -l.boot.box.min.x, l.boot.box.max.x, -(l.pivotPos.x + l.stick.box.min.x),
        l.pivotPos.x + l.stick.box.max.x);
    }
    for (const l of this.lamps) this.lightLamp(l, l.on);
    M.press = this.buildPress(M.buttons);
    M.batch = new PartBatch(this.scene);
    M.at = {};
    for (const id of hs.order) M.at[id] = { x: 0, y: 0, z: 0, k: 1 };
    this.heavy = M;
    const was = this.screens?.mode;
    this.syncScreenMode();   // re-lays out by itself when the profile changed
    if (!this.screens || this.screens.mode === was) this.resize(this.w, this.h);
    return true;
  }

  /**
   * Heavy console laid out for a w x h screen (C43 Zapojení 3): static parts merged per material, the CRTs and their
   * quads, the counter digits, levers, hoses, triggers, the triangle's drag area (end of resize)
   */
  layoutHeavy(w, h) {
    const C = this.hcfg, M = this.heavy, L = this.layout, u = this.u;
    const W = w / u;
    const bottom = -h;
    const X = (xu) => w / 2 + xu * u;     // u from the screen centre -> px
    const Y = (zu) => bottom + zu * u;    // u above the bottom edge -> three y
    const b = M.batch;
    b.begin();
    // sides: scaled in x by W / (16/9) from their corner (origin = middle of the side, sideOrigin from the corner)
    const sx = W / C.sideRefW;
    for (let i = 0; i < 2; i++) {
      const sp = M.sides[i];
      b.add(sp, placed(X((i === 0 ? -1 : 1) * (W / 2 - sx * C.sideOrigin)), Y(sp.fileY), sp.z * u, 0, sx * u, u, u));
    }
    // centre part with the triangle and the counter at its file height
    const c = M.center;
    const cy = Y(c.fileY);
    b.add(c, placed(X(0), cy, c.z * u, 0, u, u, u));
    M.triGroup.position.set(X(0), cy, c.z * u);
    M.triGroup.scale.setScalar(u);
    this.liftEnergyIcons(cy, h);   // [C81 B]
    // fill strips only where the sides and the centre leave a gap (from ~2.5 : 1 with the scaled sides)
    const gap = W / 2 - C.centerHalf - C.sideLen * sx;
    if (gap > 0) {
      const f = M.fill;
      const fw = f.box.max.x - f.box.min.x, fc = (f.box.min.x + f.box.max.x) / 2;
      const xa = -W / 2 + C.sideLen * sx - C.fillOverlap, xb = -C.centerHalf + C.fillOverlap;
      const fsx = ((xb - xa) * u) / fw;
      const y = Y(f.fileY);
      b.add(f, placed(X((xa + xb) / 2) - fc * fsx, y, f.z * u, 0, fsx, u, u));
      b.add(f, placed(X(-(xa + xb) / 2) - fc * fsx, y, f.z * u, 0, fsx, u, u));
    }
    // CRTs L / R: plate centre centerIn from the side, frame bottom at the file's height; smaller (screenScaleNarrow) and
    // nearer the edge on narrow screens, in a smaller unit when the top would pass the console limit, beside / above a
    // lever reaching under them (sideScreens.js)
    const hs = COCKPIT_HEAVY_SCREENS, at = M.at;
    const t = clamp((W - C.screenNarrowW) / (C.screenWideW - C.screenNarrowW), 0, 1);
    const ks = lerp(C.screenScaleNarrow, 1, t);
    const cIn = lerp(C.screenSide.centerInNarrow, C.screenSide.centerIn, t);
    const fbL = M.frames[0].box, fbR = M.frames[1].box;
    const frameH = fbL.max.y - fbL.min.y;
    const frameW = Math.max(fbL.max.x - fbL.min.x, fbR.max.x - fbR.min.x);
    const frBottom = M.frames[0].fileY + fbL.min.y;
    const uh = Math.min(u, (this.cfg.sideHeight * h) / (frBottom + frameH * ks));
    const lx = W / 2 - C.lever.insetW * W;
    const lc = w / 2 - lx * u;   // left lever foot, px from the left
    // [C44 QA] lever unit: the levers (with hoses) shrink so their top stays within the console limit at a large touch
    // scale; the foot stays under the touch zone (x in u)
    const lu = Math.min(u, (this.cfg.sideHeight * h) / (C.lever.height + M.leverTop));
    const so = SIDE_IN;
    so.limit = this.cfg.sideHeight * h;
    so.outer = (cIn + fbL.min.x * ks) * uh;
    so.bottom = frBottom * uh;
    so.k = ks * uh;
    so.fw = frameW; so.fh = frameH;
    so.leverOut = lc - M.leverHalf * lu; so.leverIn = lc + M.leverHalf * lu;
    so.leverTop = (C.lever.height + M.leverTop) * lu + C.screenLeverGap * u;
    so.gap = C.screenLeverGap * u;
    so.innerMax = innerMaxPx(w, h, C.screenInnerMaxW, C.screenInnerMaxNarrowW, C.screenInnerAspect);   // [C44 QA]
    so.minShare = C.screenMinShare;
    const sp = placeSideScreen(so, SIDE_OUT);
    const kh = sp.k;
    for (let i = 0; i < hs.screens.length; i++) {
      const id = hs.screens[i], a = at[id], fr = M.frames[i];
      if (i < 2) {
        a.k = kh;
        a.x = i === 0 ? sp.outer - fbL.min.x * kh : w - sp.outer - fbR.max.x * kh;
        a.y = bottom + sp.bottom - (i === 0 ? fbL : fbR).min.y * kh;
      } else {   // hammer / heat on the chin at -+ screenLow.centerW x W
        a.k = u;
        a.x = X((i === 2 ? -1 : 1) * C.screenLow.centerW * W);
        a.y = Y(fr.fileY);
      }
      a.z = fr.z * u;
      b.add(fr, placed(a.x, a.y, a.z, 0, a.k, a.k, a.k));
    }
    for (const id of hs.digits) {   // the counter's digits ride with the centre part
      const a = at[id];
      a.x = X(0); a.y = cy; a.z = c.z * u; a.k = u;
    }
    // heavy levers: legs on the move side, torso mirrored; the pivot at the file's *_pivot node (sized in lu)
    for (let i = 0; i < 2; i++) {
      const left = (i === 0) === L.moveOnLeft;
      const x = X(left ? -lx : lx), y = bottom + C.lever.height * lu, z = M.levers[i].z * u;
      const lever = i === 0 ? this.moveLever : this.weaponLever;
      lever.base.position.set(x, y, z);
      lever.base.rotation.x = 0;
      lever.pivot.position.copy(M.sticks[i].pivotPos).multiplyScalar(lu);
      b.add(M.levers[i].boot, placed(x, y, z, 0, lu, lu, lu));
      M.sticks[i].stick.scale.setScalar(lu);
    }
    // hoses at the lever foot of their side (file offset, in the lever unit)
    for (let i = 0; i < M.hoses.length; i++) {
      const hp = M.hoses[i], off = M.hoseOff[i];
      b.add(hp, placed(X((i === 0 ? -1 : 1) * lx) + off.x * lu, bottom + (C.lever.height + off.y) * lu, hp.z * u, 0, lu, lu, lu));
    }
    b.end();
    // triggers under the fire zones (only with the big fire buttons), centre button per config (as the Earth mask)
    const showTriggers = C.triggersWithFireButtons && L.fireButtons;
    const buttonAt = [L.fireLeft, L.fireRight, L.centerTorso];
    for (let i = 0; i < M.press.length; i++) {
      const p = M.press[i];
      const z0 = buttonAt[i];
      p.group.visible = i < 2 ? showTriggers : C.showCenterButton;
      const s = (z0.r * this.cfg.buttonFaceShare) / p.r;
      p.z = p.back * u;
      p.group.scale.set(s, s, u);
      p.group.position.set(z0.x, -z0.y, p.z);
      p.level = -1;
    }
    this.placeHeavyScreens(X(0) + M.triPos.x * u, cy + M.triPos.y * u);
  }

  /** Heavy screen quads on their plates / counter digits (+ CSS rects), the triangle's drag area = rects.tri */
  placeHeavyScreens(triX, triY) {
    const s = this.screens;
    if (!s) return;
    const hs = s.heavyCfg, M = this.heavy, u = this.u;
    for (let q = 0; q < this.heavyQuad0; q++) this.setQuad(q, 0, 0, 0, 0, 0);
    for (const id in s.rects) s.rects[id].on = false;
    hs.order.forEach((id, i) => {
      const box = M.screenBox[id], a = M.at[id], k = a.k;
      const x0 = a.x + box.min.x * k, x1 = a.x + box.max.x * k;
      const y1 = a.y + box.max.y * k, y0 = a.y + box.min.y * k;   // three y: top / bottom
      this.setQuad(this.heavyQuad0 + i, x0, y1, x1, y0, a.z + box.max.z * k + hs.quadLift * u);
      const r = s.rects[id];
      r.on = true; r.x = x0; r.y = -y1; r.w = x1 - x0; r.h = y1 - y0;
    });
    const R = this.hcfg.coreHit * u;
    const t = s.rects.tri;
    t.on = true; t.x = triX - R; t.y = -triY - R; t.w = 2 * R; t.h = 2 * R;
    this.screenPos.needsUpdate = true;
    s.split = false;
    s.layoutVersion++;
  }

  /** [C44] Triangle segments: each glows by its energy share (screens.readout) x the screen power */
  updateHeavy() {
    const rd = this.screens?.readout, l = this.triLamps;
    this.segGlow(l[0], rd ? rd.energyShield : EVEN);
    this.segGlow(l[1], rd ? rd.energyWeapons : EVEN);
    this.segGlow(l[2], rd ? rd.energyMove : EVEN);
  }

  segGlow(l, share) {
    const C = this.hcfg;
    l.mat.emissiveIntensity = l.base * this.power * lerp(C.coreSegMin, 1, clamp(share / C.coreFullShare, 0, 1));
  }

  /**
   * [C32 / C37] The two joysticks of a mask / capsule file: boot (static, without pivot and ring), stick (the pivot's
   * subtree), ring, the base node, the materials of the pivot nodes named <lever>_<tilt suffix> (light on tilt) /
   * <lever>_<fire suffix> (light on a shot), and the pivot's offset from the base (file units; Earth 0, Venus 0.072 u).
   * Missing nodes give null parts (the caller's completeness check fails). Model load only.
   */
  collectLevers(scene, tiltSuffixes, fireSuffixes) {
    const mats = (n) => new Set((collectPart(n)?.meshes ?? []).map((s) => s.material));
    const union = (pivot, name, suffixes) => {
      const out = new Set();
      for (const sfx of suffixes) for (const m of mats(findPart(pivot, `${name}_${sfx}`))) out.add(m);
      return out;
    };
    return MODEL_LEVERS.map((name) => {
      const base = findPart(scene, name);
      const pivot = findPart(base, `${name}_pivot`);
      const ring = findPart(base, `${name}_ring`);
      const pivotPos = new THREE.Vector3();
      if (base && pivot) {
        base.updateWorldMatrix(true, true);
        pivotPos.setFromMatrixPosition(_inv.copy(base.matrixWorld).invert().multiply(pivot.matrixWorld));
      }
      return { boot: collectPart(base, [pivot, ring].filter(Boolean)), stick: collectPart(pivot), ring: collectPart(ring),
        base, pivotPos, tiltMats: union(pivot, name, tiltSuffixes), fireMats: union(pivot, name, fireSuffixes) };
    });
  }

  /** [C32] A lamp: clone of a glow material (owned), lit = its glow x the power, unlit = lampOff of it */
  lamp(mat) {
    const m = mat.clone();
    this.ownedMats.push(m);
    const l = { mat: m, base: mat.emissiveIntensity ?? 1, on: false };
    this.lamps.push(l);
    return l;
  }

  /**
   * [C32 / C37] Joystick meshes: stick under the placeholder pivot (tilts), ring under the base; their glow* materials
   * cloned per joystick into tilt / fire lamps, other glow* (e.g. the grip line) follow the screen power only (`seen`
   * = glow materials already registered). Model load only.
   */
  buildJoysticks(levers, seen) {
    return levers.map((l, i) => {
      const swap = new Map();
      const tilt = [], fire = [];
      const ringMeshes = l.ring ? l.ring.meshes : [];   // [C41] the prism levers have no ring
      for (const s of ringMeshes) l.tiltMats.add(s.material);
      for (const s of [...l.stick.meshes, ...ringMeshes]) {
        const name = s.material.name ?? '';
        if (swap.has(s.material) || !GLOW_PREFIX.test(name)) continue;
        const isFire = l.fireMats.has(s.material) || FIRE_PREFIX.test(name);
        if (!isFire && !l.tiltMats.has(s.material)) {   // e.g. the grip line: follows the screen power only
          if (seen.has(s.material)) continue;
          seen.add(s.material);
          this.glowMats.push({ mat: s.material, base: s.material.emissiveIntensity ?? 1 });
          continue;
        }
        const lp = this.lamp(s.material);
        swap.set(s.material, lp.mat);
        (isFire ? fire : tilt).push(lp);
      }
      const lever = i === 0 ? this.moveLever : this.weaponLever;
      const stick = new THREE.Group();
      addPartMeshes(l.stick, stick, swap);
      lever.pivot.add(stick);
      let ring = null;
      if (l.ring) {
        ring = new THREE.Group();
        addPartMeshes(l.ring, ring, swap);
        // keep the ring's own offset from its lever node (file space = the base's space)
        _mat.copy(l.base.matrixWorld).invert().multiply(l.ring.node.matrixWorld);
        _mat.decompose(ring.position, ring.quaternion, ring.scale);
        lever.base.add(ring);
      }
      return { stick, ring, tilt, fire, lit: null, fireLit: null, pivotPos: l.pivotPos };
    });
  }

  /** Trigger / button groups: own group each, the body cap a clone that lights up on a shot (model load) */
  buildPress(buttons) {
    const fire = new THREE.Color(this.cfg.triggerFireColor);
    return buttons.map((p) => {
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
  }

  /**
   * Mask console laid out for a w x h screen (C30 Zapojení 4): static parts merged per material, screens on their
   * meshes, joysticks under the move zone and its mirror, triggers under the fire zones (end of resize)
   */
  layoutMask(w, h) {
    const mc = this.mcfg, M = this.mask, L = this.layout, u = this.u;
    const W = w / u;
    const bottom = -h;
    const X = (xu) => w / 2 + xu * u;     // u from the screen centre -> px
    const Y = (zu) => bottom + zu * u;    // u above the bottom edge -> three y
    const b = M.batch;
    b.begin();
    // sides: their outer bottom corner on the screen corner
    const [sl, sr] = M.sides;
    b.add(sl, placed(-sl.box.min.x * u, Y(-sl.box.min.y), sl.z * u, 0, u, u, u));
    b.add(sr, placed(w - sr.box.max.x * u, Y(-sr.box.min.y), sr.z * u, 0, u, u, u));
    // centre part, bottom centre
    const c = M.center;
    b.add(c, placed(X(-(c.box.min.x + c.box.max.x) / 2), Y(-c.box.min.y), c.z * u, 0, u, u, u));
    // fill strips between the sides and the centre (each fillOverlap under its neighbours)
    const fillLen = W / 2 - mc.sideInset - mc.centerHalf + 2 * mc.fillOverlap;
    if (W >= 2 * (mc.sideInset + mc.centerHalf)) {
      const f = M.fill;
      const fw = f.box.max.x - f.box.min.x;
      const sx = (fillLen * u) / fw;
      const y = Y(-f.box.min.y);
      const left = -W / 2 + mc.sideInset - mc.fillOverlap;
      b.add(f, placed(X(left) - f.box.min.x * sx, y, f.z * u, 0, sx, u, u));
      const right = W / 2 - mc.sideInset + mc.fillOverlap;
      b.add(f, placed(X(right) - f.box.max.x * sx, y, f.z * u, 0, sx, u, u));
    }
    // MFDs by their screen rects
    const sb = M.screenBox;
    const bez = M.bezels;
    const at = this.maskAt;
    at.weapons.set(-sb.weapons.min.x * u + mc.screenWeapons.fromEdge * u, Y(mc.screenWeapons.bottom - sb.weapons.min.y), bez[0].z * u);
    at.heat.set(X(-(sb.heat.min.x + sb.heat.max.x) / 2), Y(mc.screenHeat.bottom - sb.heat.min.y), bez[1].z * u);
    at.tri.set(w - mc.screenTri.fromEdge * u - sb.tri.max.x * u, Y(mc.screenTri.bottom - sb.tri.min.y), bez[2].z * u);
    b.add(bez[0], placed(at.weapons.x, at.weapons.y, at.weapons.z, 0, u, u, u));
    b.add(bez[1], placed(at.heat.x, at.heat.y, at.heat.z, 0, u, u, u));
    b.add(bez[2], placed(at.tri.x, at.tri.y, at.tri.z, 0, u, u, u));
    M.lightGroup.position.copy(at.weapons);
    M.lightGroup.scale.setScalar(u);
    // ears: disc centre earInset in from the edges, smaller on narrow screens
    const k = clamp((W - mc.earNarrowW) / (mc.earWideW - mc.earNarrowW), 0, 1);
    const es = lerp(mc.earScaleNarrow, 1, k) * u;
    this.earScale = es;
    at.radar.set(mc.earInset * u, Y(mc.earHeight), M.ears[0].z * u);
    at.mid.set(w - mc.earInset * u, Y(mc.earHeight), M.ears[1].z * u);
    b.add(M.ears[0], placed(at.radar.x, at.radar.y, at.radar.z, 0, es, es, es));
    b.add(M.ears[1], placed(at.mid.x, at.mid.y, at.mid.z, 0, es, es, es));
    // joysticks: legs under the move joystick zone, torso at its mirror (the aim half); collar tilt is in the file
    const legsAt = L.moveLever;
    for (let i = 0; i < 2; i++) {
      const x = i === 0 ? legsAt.x : w - legsAt.x;
      const lever = i === 0 ? this.moveLever : this.weaponLever;
      lever.base.position.set(x, -legsAt.y, 0);
      lever.base.rotation.x = 0;
      b.add(M.levers[i].boot, placed(x, -legsAt.y, 0, 0, u, u, u));
      M.sticks[i].stick.scale.setScalar(u);
      M.sticks[i].ring.scale.setScalar(u);
    }
    b.end();
    // triggers under the fire zones (only with the big fire buttons), centre button per config
    const showTriggers = mc.triggersWithFireButtons && L.fireButtons;
    const buttonAt = [L.fireLeft, L.fireRight, L.centerTorso];
    for (let i = 0; i < M.press.length; i++) {
      const p = M.press[i];
      const z0 = buttonAt[i];
      p.group.visible = i < 2 ? showTriggers : mc.showCenterButton;
      const s = (z0.r * this.cfg.buttonFaceShare) / p.r;
      p.z = p.back * u;
      p.group.scale.set(s, s, u);
      p.group.position.set(z0.x, -z0.y, p.z);
      p.level = -1;
    }
    this.placeMaskScreens();
  }

  /** Mask screen quads on their meshes (+ CSS rects for the triangle hit area), panel quads collapsed */
  placeMaskScreens() {
    const s = this.screens;
    if (!s) return;
    const mc = s.maskCfg, M = this.mask, u = this.u;
    for (let q = 0; q < this.maskQuad0; q++) this.setQuad(q, 0, 0, 0, 0, 0);
    const total = this.screenPos.count / QUAD_VERTS;
    for (let q = this.capsuleQuad0; q < total; q++) this.setQuad(q, 0, 0, 0, 0, 0);   // [C37] capsule profile hidden
    for (const id in s.rects) s.rects[id].on = false;
    mc.order.forEach((id, i) => {
      const box = M.screenBox[id];
      const at = this.maskAt[id];
      const k = id === 'radar' || id === 'mid' ? this.earScale : u;
      const x0 = at.x + box.min.x * k, x1 = at.x + box.max.x * k;
      const y1 = at.y + box.max.y * k, y0 = at.y + box.min.y * k;   // three y: top / bottom
      this.setQuad(this.maskQuad0 + i, x0, y1, x1, y0, at.z + box.max.z * k + mc.quadLift * u);
      const r = s.rects[id];
      r.on = true; r.x = x0; r.y = -y1; r.w = x1 - x0; r.h = y1 - y0;
    });
    this.screenPos.needsUpdate = true;
    s.split = false;
    s.layoutVersion++;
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
    const p = (this.model ?? this.mask ?? this.capsule ?? this.shield ?? this.heavy).press[i];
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
    if (this.mask) {                                // [C32] mask console (its screens included)
      this.hidePlaceholders();
      this.layoutMask(w, h);
      this.centerPressed = !this.centerPressed;
      return;
    }
    if (this.capsule) {                             // [C37] capsule (its holo boards included)
      this.hidePlaceholders();
      this.layoutCapsule(w, h);
      this.centerPressed = !this.centerPressed;
      return;
    }
    if (this.shield) {                              // [C41] shield console (its screens included)
      this.hidePlaceholders();
      this.layoutShield(w, h);
      this.centerPressed = !this.centerPressed;
      return;
    }
    if (this.heavy) {                               // [C44] heavy console (its screens included)
      this.hidePlaceholders();
      this.layoutHeavy(w, h);
      this.centerPressed = !this.centerPressed;
      return;
    }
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
    if (!this.visible) return;   // [C32] HUD level without the console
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
        if (this.model || this.mask || this.capsule || this.shield || this.heavy) this.pressModel(i, level, level === 1);
      }
    }
    if (input.center !== this.centerPressed) {
      this.centerPressed = input.center;
      this.setPressed(this.centerButton, input.center ? 1 : 0, input.center ? this.mat.fire : this.mat.button);
      if (this.model || this.mask || this.capsule || this.shield || this.heavy) this.pressModel(2, input.center ? 1 : 0, input.center);
    }
    if (this.mask) this.updateLamps();
    if (this.capsule) { this.updateLamps(); this.updateCore(dt); }   // [C37]
    if (this.shield) { this.updateLamps(); this.updateShield(dt); }  // [C41]
    if (this.heavy) { this.updateLamps(); this.updateHeavy(); }      // [C44]
  }

  /** [C32] Joystick lamps: ring / display while deflected or firing, the red fire lamp while that arm fires */
  updateLamps() {
    const sticks = (this.mask ?? this.capsule ?? this.shield ?? this.heavy).sticks;
    for (let i = 0; i < 2; i++) {
      const s = sticks[i];
      const firing = this.fireTimers[i] > 0;
      const dx = i === 0 ? this.moveX : this.aimX, dy = i === 0 ? this.moveY : this.aimY;
      const tl = this.mcfg.tiltLitShare;
      const lit = firing || Math.abs(dx) > tl || Math.abs(dy) > tl;
      if (lit !== s.lit) { s.lit = lit; for (const l of s.tilt) this.lightLamp(l, lit); }
      if (firing !== s.fireLit) { s.fireLit = firing; for (const l of s.fire) this.lightLamp(l, firing); }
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
    if (this.mask) this.mask.batch.dispose();     // [C32]
    if (this.capsule) this.capsule.batch.dispose();   // [C37]
    if (this.shield) this.shield.batch.dispose();     // [C41]
    if (this.heavy) this.heavy.batch.dispose();       // [C44]
    for (const m of this.ownedMats) m.dispose();
    this.ownedMats.length = 0;
    this.lamps.length = 0;
    disposeCockpitScene(this.modelScene);         // the loaded geometries / materials the moving parts share
    this.modelScene = null;
    this.model = null;
    this.mask = null;
    this.capsule = null;
    this.shield = null;
    this.heavy = null;      // [C44]
    this.triLamps = null;
    this.prism = null;
    this.core = null;
    this.box.dispose();
    this.cyl.dispose();
    this.stickGeo.dispose();
    for (const m of Object.values(this.mat)) m.dispose();
    if (this.screenMesh) {
      this.screenGeo.dispose();
      this.screenMat.dispose();
      this.screenTex.dispose();
    }
    if (this.icons) {   // [C81 B]
      for (const g of this.icons.geos) g.dispose();
      this.icons.mat.dispose();
      this.icons.tex.dispose();
      this.icons = null;
    }
    this.scene.clear();
  }

  /**
   * [C81 B] Shield / arm / leg icons (energyIcons.js) by the 3D energy element of the capsule / shield / heavy console:
   * three quads in `group` (the centre part's node space, u), each I.deg[i] from `centre` past the farthest xy extent
   * of `boxes` (the element's parts in that space) by I.gap + half the icon, I.lift in front of them. One texture /
   * material / three geometries per console (dispose), the material fades with the screen power. Load time only.
   */
  addEnergyIcons(group, centre, boxes, I) {
    const E = COCKPIT_ENERGY_ICONS;
    let reach = 0, front = centre.z;
    for (const b of boxes) {
      if (!b) continue;
      for (let j = 0; j < 4; j++) {
        const x = (j & 1) ? b.max.x : b.min.x, y = (j & 2) ? b.max.y : b.min.y;
        reach = Math.max(reach, Math.hypot(x - centre.x, y - centre.y));
      }
      front = Math.max(front, b.max.z);
    }
    if (!this.icons) {
      const n = ENERGY_ICON_COUNT, px = E.texPx;
      const canvas = document.createElement('canvas');
      canvas.width = n * px; canvas.height = px;
      const ctx = canvas.getContext('2d');
      for (let i = 0; i < n; i++) {
        drawEnergyIcon(ctx, i, (i + 0.5) * px, px / 2, px * E.fill, '#ffffff', E.line, E.rimColor, E.rim);
      }
      const tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      const mat = new THREE.MeshBasicMaterial({ map: tex, color: I.color, transparent: true, depthWrite: false });
      const geos = [];
      for (let i = 0; i < n; i++) {   // one cell of the texture each
        const geo = new THREE.PlaneGeometry(1, 1);
        const uv = geo.attributes.uv;
        for (let k = 0; k < uv.count; k++) uv.setX(k, (i + uv.getX(k)) / n);
        geos.push(geo);
      }
      this.icons = { tex, mat, geos, placed: [] };   // placed: { m, y0 } (liftEnergyIcons)
      this.setScreenPower(this.power);
    }
    const dist = reach + I.gap + I.size / 2;
    for (let i = 0; i < ENERGY_ICON_COUNT; i++) {
      const m = new THREE.Mesh(this.icons.geos[i], this.icons.mat);
      energyIconPos(centre.x, centre.y, I.deg[i], dist, _ip);
      m.position.set(_ip.x, -_ip.y + 2 * centre.y, front + I.lift);   // energyIconPos is y down, three y up
      m.scale.setScalar(I.size);
      m.frustumCulled = false;
      m.renderOrder = 1;
      group.add(m);
      this.icons.placed.push({ m, y0: m.position.y });
    }
  }

  /**
   * [C81 B] Keeps the energy icons above the screen's bottom edge (verify-c81-c82 V1: the 3D elements sit by the edge):
   * an icon whose lower edge would come closer than COCKPIT_ENERGY_ICONS.bottomShare x h moves up (only up, never
   * past its own place). cy = three y of the element group (its parent space: CSS px, bottom edge = -h). Resize only.
   */
  liftEnergyIcons(cy, h) {
    if (!this.icons) return;
    const u = this.u, floor = -h + COCKPIT_ENERGY_ICONS.bottomShare * h;
    for (const p of this.icons.placed) {
      const minY = (floor - cy) / u + p.m.scale.y / 2;   // icon centre in the group's units
      p.m.position.y = Math.max(p.y0, minY);
    }
  }
}
