// STEEL MEN: Crew - portals and the building of the Defense mode (block C25). Reads sim.world.defense (portals, the
// building's footprint and height from the data) and sim.core (HP, hit tick, destroyed), never writes them.
//
//   portals  - an upright ring and a swirling disc per portal (emissive shader, one InstancedMesh each = 2 draw calls
//              for all portals) and a dark scorch on the ground; a monster coming out (MONSTER_SPAWN) speeds the swirl
//              up and brightens it for a moment, with a burst of coloured particles
//   building - procedural blocks fitted into the simulation's box (DEFENSE_SCENE.core.parts, shares of w / d / h; lit
//              + glow batch = 2 draw calls); darkens with lost HP, the glow turns orange / red, smoke and sparks when
//              badly damaged; destroyed (CORE_DESTROYED or core.alive false) = explosion, the blocks sink and tilt
// The portal swirl phase is integrated on the CPU (per portal instance colour: r = activity, g = phase, b = open share),
// so a change of speed never jumps. No allocation per frame.
// Portals open one by one (portalState.js; missing state = all open): a closed portal is a dark ring without a swirl;
// opening = the swirl grows out of the centre over portal.openSeconds with a burst of particles and sparks.
// [C36] An arena building with core.piece (a map piece of data/mapPieces.json, e.g. earth_tower_control) is drawn as
// that RTS model instead of the blocks (they stay until it loads, and when it fails): its bounds centred on the
// simulation's box, own materials (MapAtlasMaterials) so the HP tint (darker, flash, glow colour, windows dimmed) touches
// only this building; collapse = the whole model sinks and tilts. Smoke, sparks and the explosion use the box as before.
// [C60] Service zone: a flat band on the ground at world.defense.service.radius around the building's footprint (the same
// rule as inServiceZone in sim/service.js: distance to the box), brighter while the own mech is inside, pulsing amber while
// it services; shown only while the own mech needs repair or services, hidden once the building has fallen. Other mechs' service shows as welding sparks (MechsView.emitSparks).

import * as THREE from 'three';
import { clamp, DEG_TO_RAD } from '../sim/math.js';
import { EV } from '../sim/events.js';
import { DEFENSE_SCENE, GRAPHICS, MAP_PATHS, MAP_PLANETS, MODEL_ROOT_URL } from '../config.js';
import { getRenderSettings, mapGraphics, effectScale } from '../core/Graphics.js';
import { inServiceZone, needsRepair } from '../sim/service.js';   // [C60] pure reads of the service rule
import { openPortalMask, portalIsOpen } from './portalState.js';
import { ModelLibrary } from './assets/ModelLibrary.js';
import { MapAtlasMaterials, isGlowMaterial } from './assets/MapAtlasMaterials.js';
import { MapPieceWorld, piecesToLoad } from './assets/MapPieceWorld.js';
import { pieceCultures, placementBounds } from './assets/mapLayout.js';

const NEUTRAL_CULTURE = 'neutral';

const TAU = Math.PI * 2;
const GOLDEN_ANGLE = 2.399963;   // rad: spreads the collapse tilt directions of the blocks evenly

const PORTAL_VERT = /* glsl */`
varying vec2 vUv;
varying vec3 vInst;
void main() {
  vUv = uv;
#ifdef USE_INSTANCING_COLOR
  vInst = instanceColor;
#else
  vInst = vec3(0.0);
#endif
  gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
}`;

// ring: bands running around the torus (u along the ring), brighter with activity; closed (b = 0) = dark, no bands
const RING_FRAG = /* glsl */`
uniform vec3 uA;
uniform vec3 uB;
uniform vec3 uDead;
varying vec2 vUv;
varying vec3 vInst;
void main() {
  float act = vInst.r;
  float k = 0.5 + 0.5 * sin(6.2831853 * (vUv.x * 10.0 - vInst.g));
  vec3 live = mix(uA, uB, k * k) * (0.85 + 0.9 * act);
  gl_FragColor = vec4(mix(uDead, live, vInst.b), 1.0);
}`;

// disc: a spiral swirl, darker towards the rim, transparent edge; while opening (b 0 -> 1) it grows out of the centre,
// closed = nothing
const DISC_FRAG = /* glsl */`
uniform vec3 uA;
uniform vec3 uB;
uniform float uOpacity;
varying vec2 vUv;
varying vec3 vInst;
void main() {
  vec2 p = vUv * 2.0 - 1.0;
  float r = length(p);
  float a = atan(p.y, p.x);
  float act = vInst.r;
  float open = vInst.b;
  float s = 0.5 + 0.5 * sin(a * 3.0 + r * 12.0 - 6.2831853 * vInst.g);
  vec3 c = mix(uB, uA, s) * (1.1 - r * 0.7) * (0.7 + 0.8 * act);
  float alpha = uOpacity * (1.0 - smoothstep(0.82 * open, open + 0.001, r)) * (0.75 + 0.25 * act) * open;
  if (alpha < 0.004) discard;
  gl_FragColor = vec4(c, alpha);
}`;

// scratch
const _m = new THREE.Matrix4();
const _t = new THREE.Matrix4();
const _e = new THREE.Euler();
const _c = new THREE.Color();
const _v = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();

export class DefenseSceneView {
  /**
   * @param {THREE.Scene} scene
   * @param {object} sim   ArenaSim (sim.world.defense, sim.core)
   * @param {{ cfg?: object, effects?: object, rng?: object }} [opts]  cfg = DEFENSE_SCENE, effects = EffectsView
   *   (portal particles, smoke, explosion; null = none), rng = the view's PRNG
   */
  constructor(scene, sim, { cfg = DEFENSE_SCENE, effects = null, rng = null } = {}) {
    this.scene = scene;
    this.sim = sim;
    this.cfg = cfg;
    this.effects = effects;
    this.rng = rng;
    const def = sim.world.defense;
    this.portals = def.portals;
    this.coreDef = def.core;
    this.disposed = false;
    // [C36] the building as a map piece (null until loaded / without core.piece)
    this.coreRoot = null;        // group at the box centre: sinks and tilts on collapse
    this.coreModel = null;       // MapPieceWorld of the one piece
    this.coreMaterials = null;   // its own MapAtlasMaterials (tinted by HP)
    this.coreLibrary = null;     // ModelLibrary holding its GLB (source textures of the materials)
    this.modelMats = null;       // [{ m, base }] lit materials and their own colours
    this.modelGlowMats = null;   // [{ m, base }] glow materials and their own emission
    this.modelWinMats = null;    // [{ m, base }] lit-window materials and their emission strength
    this.coreK = 0;              // last collapse progress drawn
    this.buildPortals(cfg.portal);
    this.buildCore(cfg.core);
    this.buildServiceZone(cfg.service, def.service);   // [C60]
    this.reset();
    if (this.coreDef.piece) this.loadCoreModel();
  }

  /** [C36] Loads the building's map piece (core.piece) and swaps it in for the blocks; a failure keeps the blocks */
  async loadCoreModel() {
    const c = this.coreDef;
    try {
      const res = await fetch(new URL(MAP_PATHS.pieces, MODEL_ROOT_URL));
      if (!res.ok) throw new Error(`${MAP_PATHS.pieces}: HTTP ${res.status}`);
      const catalog = await res.json();
      if (this.disposed) return;
      // bounds centre on the box centre; the placement is relative to the group (which stands at the box centre)
      const b = placementBounds(catalog, { piece: c.piece, x: 0, z: 0, rot: c.rot });
      const placement = { piece: c.piece, x: -(b.minX + b.maxX) / 2, z: -(b.minZ + b.maxZ) / 2, rot: c.rot };
      const culture = pieceCultures(catalog, c.piece).find((k) => k !== NEUTRAL_CULTURE);
      const planet = Object.values(MAP_PLANETS).find((p) => p.cultures.includes(culture)) ?? MAP_PLANETS.earth;
      const graphics = mapGraphics();
      this.coreLibrary = new ModelLibrary();
      const models = await this.coreLibrary.loadMapPieces(catalog.dir, piecesToLoad(catalog, [placement]));
      if (this.disposed) return;
      this.coreMaterials = new MapAtlasMaterials({ windows: graphics.windows, windowEmit: planet.look.windowEmit,
        anisotropy: graphics.anisotropy });
      this.coreModel = new MapPieceWorld({ catalog, placements: [placement], models, materials: this.coreMaterials,
        glow: graphics.glow });
      if (this.coreModel.stats.missing.length) throw new Error(`model pieces missing: ${this.coreModel.stats.missing.join(', ')}`);
    } catch (err) {
      console.warn('[defense] building model not loaded (blocks stay)', err);
      this.disposeCoreModel();
      return;
    }
    if (this.disposed) { this.disposeCoreModel(); return; }
    this.coreRoot = new THREE.Group();
    this.coreRoot.name = 'defenseCore';
    this.coreRoot.add(this.coreModel.group);
    this.scene.add(this.coreRoot);
    this.modelMats = [];
    this.modelGlowMats = [];
    this.modelWinMats = [];
    for (const m of this.coreMaterials.all()) {
      if (this.coreMaterials.emitting.includes(m)) this.modelWinMats.push({ m, base: m.emissiveIntensity });
      if (isGlowMaterial(m) && !this.coreMaterials.emitting.includes(m)) this.modelGlowMats.push({ m, base: m.emissive.clone() });
      else if (m.color) this.modelMats.push({ m, base: m.color.clone() });
    }
    this.coreBlocks.visible = false;
    this.coreGlow.visible = false;
    this.placeCore(this.coreK);
    this.shownState = -1;
    if (this.collapse >= 0) this.paintCore(-2, false);
  }

  /** [C36] Frees the building model (scene, merged geometry, its materials and library) */
  disposeCoreModel() {
    this.coreRoot?.removeFromParent();
    this.coreModel?.dispose();
    this.coreMaterials?.dispose();
    this.coreLibrary?.dispose();
    this.coreRoot = null;
    this.coreModel = null;
    this.coreMaterials = null;
    this.coreLibrary = null;
    this.modelMats = null;
    this.modelGlowMats = null;
    this.modelWinMats = null;
    if (this.coreBlocks) { this.coreBlocks.visible = true; this.coreGlow.visible = true; }
  }

  buildPortals(pc) {
    const n = Math.max(1, this.portals.length);
    this.ringGeo = new THREE.TorusGeometry(1, pc.tube, pc.tubeSegments, pc.ringSegments);
    this.discGeo = new THREE.CircleGeometry(1 - pc.tube, pc.discSegments);
    this.groundGeo = new THREE.CircleGeometry(1, pc.discSegments).rotateX(-Math.PI / 2);
    const uA = { value: new THREE.Color(pc.colorA) };
    const uB = { value: new THREE.Color(pc.colorB) };
    const uDead = { value: new THREE.Color(pc.closedColor) };
    this.ringMat = new THREE.ShaderMaterial({ uniforms: { uA, uB, uDead }, vertexShader: PORTAL_VERT, fragmentShader: RING_FRAG });
    this.discMat = new THREE.ShaderMaterial({
      uniforms: { uA, uB, uOpacity: { value: pc.discOpacity } }, vertexShader: PORTAL_VERT, fragmentShader: DISC_FRAG,
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
    });
    this.groundMat = new THREE.MeshBasicMaterial({ color: pc.groundColor });
    this.rings = new THREE.InstancedMesh(this.ringGeo, this.ringMat, n);
    this.discs = new THREE.InstancedMesh(this.discGeo, this.discMat, n);
    this.grounds = new THREE.InstancedMesh(this.groundGeo, this.groundMat, n);
    for (let i = 0; i < this.portals.length; i++) {
      const p = this.portals[i];
      const r = Math.max(0.1, p.radius);
      _e.set(0, p.yaw, 0);
      _m.compose(_v.set(p.x, r * pc.heightShare, p.z), _q.setFromEuler(_e), _s.set(r, r, r));
      this.rings.setMatrixAt(i, _m);
      this.discs.setMatrixAt(i, _m);
      _m.makeScale(r * pc.groundShare, 1, r * pc.groundShare);
      _m.setPosition(p.x, 0.03, p.z);
      this.grounds.setMatrixAt(i, _m);
      this.rings.setColorAt(i, _c.setRGB(0, 0, 0));
      this.discs.setColorAt(i, _c.setRGB(0, 0, 0));
    }
    for (const mesh of [this.rings, this.discs]) mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    for (const mesh of [this.rings, this.discs, this.grounds]) {
      mesh.count = this.portals.length;
      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingSphere();
      this.scene.add(mesh);
    }
    this.activity = new Float32Array(n);
    this.swirl = new Float32Array(n);
    this.openK = new Float32Array(n);   // 0 closed .. 1 open (animated while opening)
    this.portalColor = new THREE.Color(pc.colorA).lerp(_c.setHex(pc.colorB), 0.5);
  }

  buildCore(cc) {
    const c = this.coreDef;
    this.boxGeo = new THREE.BoxGeometry(1, 1, 1);
    this.coreMat = new THREE.MeshLambertMaterial({ color: 0xffffff });
    this.coreGlowMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    const place = (list) => list.map(([cx, cy, cz, sx, sy, sz]) => ({
      x: c.x + cx * c.w, y: cy * c.h, z: c.z + cz * c.d, sx: sx * c.w, sy: sy * c.h, sz: sz * c.d,
    }));
    this.coreParts = place(cc.parts);
    this.coreGlowParts = place(cc.glow);
    this.coreBlocks = new THREE.InstancedMesh(this.boxGeo, this.coreMat, this.coreParts.length);
    this.coreGlow = new THREE.InstancedMesh(this.boxGeo, this.coreGlowMat, this.coreGlowParts.length);
    for (const mesh of [this.coreBlocks, this.coreGlow]) {
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.scene.add(mesh);
    }
    this.coreColors = cc.partColors.map((k) => new THREE.Color(k ? cc.darkColor : cc.color));
    while (this.coreColors.length < this.coreParts.length) this.coreColors.push(new THREE.Color(cc.color));
    this.scorch = new THREE.Color(cc.scorchColor);
    this.ruin = new THREE.Color(cc.ruinColor);
    this.coreFlash = new THREE.Color(cc.flashColor);
    this.glowOk = new THREE.Color(cc.glowColor);
    this.glowWarn = new THREE.Color(cc.glowWarnColor);
    this.glowDanger = new THREE.Color(cc.glowDangerColor);
    this.fireColor = new THREE.Color(cc.fireColor);
    // per block: a fixed tilt direction for the collapse (index based, repeatable)
    const n = this.coreParts.length + this.coreGlowParts.length;
    this.tiltX = new Float32Array(n);
    this.tiltZ = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      this.tiltX[i] = Math.sin(i * GOLDEN_ANGLE) * cc.collapseTiltDeg * DEG_TO_RAD;
      this.tiltZ[i] = Math.cos(i * GOLDEN_ANGLE) * cc.collapseTiltDeg * DEG_TO_RAD;
    }
    this.paintCore(1, false);   // creates the instance colours before the first draw
    for (const mesh of [this.coreBlocks, this.coreGlow]) mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
  }

  /**
   * [C60] Band on the ground along the edge of the service zone: the footprint box grown by radius with round corners,
   * band m wide inside that edge. One BufferGeometry (triangle strip as indexed triangles), built once.
   */
  buildServiceZone(sc, service) {
    this.zone = null;
    this.zoneGeo = null;
    this.zoneMat = null;
    if (!sc || !service || !(service.radius > 0)) return;
    const c = this.coreDef;
    const minX = c.minX ?? c.x - c.w / 2, maxX = c.maxX ?? c.x + c.w / 2;
    const minZ = c.minZ ?? c.z - c.d / 2, maxZ = c.maxZ ?? c.z + c.d / 2;
    const R = service.radius;
    const r0 = Math.max(0, R - sc.band);
    const seg = Math.max(sc.cornerSegmentsMin, Math.round(sc.cornerSegments * effectScale()));
    // corners in order around the box (centre of the arc, start angle); each arc spans a quarter turn
    const corners = [[maxX, maxZ, 0], [minX, maxZ, Math.PI / 2], [minX, minZ, Math.PI], [maxX, minZ, Math.PI * 1.5]];
    const n = corners.length * (seg + 1);
    const pos = new Float32Array(n * 2 * 3);
    let k = 0;
    for (const [cx, cz, a0] of corners) {
      for (let i = 0; i <= seg; i++) {
        const a = a0 + (i / seg) * (Math.PI / 2);
        const ca = Math.cos(a), sa = Math.sin(a);
        pos[k++] = cx + ca * R; pos[k++] = sc.y; pos[k++] = cz + sa * R;
        pos[k++] = cx + ca * r0; pos[k++] = sc.y; pos[k++] = cz + sa * r0;
      }
    }
    const index = [];
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const o0 = i * 2, i0 = i * 2 + 1, o1 = j * 2, i1 = j * 2 + 1;
      index.push(o0, i0, o1, i0, i1, o1);
    }
    this.zoneGeo = new THREE.BufferGeometry();
    this.zoneGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.zoneGeo.setIndex(index);
    this.zoneGeo.computeBoundingSphere();
    this.zoneMat = new THREE.MeshBasicMaterial({ color: sc.color, transparent: true, opacity: sc.opacity,
      depthWrite: false, side: THREE.DoubleSide });
    this.zone = new THREE.Mesh(this.zoneGeo, this.zoneMat);
    this.zone.name = 'defenseServiceZone';
    this.zone.renderOrder = 1;
    this.scene.add(this.zone);
    this.zoneIdle = new THREE.Color(sc.color);
    this.zoneInside = new THREE.Color(sc.insideColor);
    this.zoneServicing = new THREE.Color(sc.servicingColor);
    this.zoneK = 0;        // 0 idle .. 1 own mech inside
    this.zoneSvcK = 0;     // 0 .. 1 own mech servicing
    this.zonePulse = 0;    // pulse phase (turns)
  }

  /** [C60] Zone band colour / opacity from the own mech (inside / servicing); hidden after the building fell */
  updateServiceZone(dt, frozen) {
    if (!this.zone) return;
    const sc = this.cfg.service;
    const p = this.sim.player;
    const def = this.sim.world.defense;
    // shown only while the own mech has something to repair (parts, broken arm, arm shield) or is servicing (user
    // 2026-12-10); never after the building fell
    const wanted = this.collapse < 0 && !!p && (p.servicing === true || (p.alive && needsRepair(p, def.service)));
    if (!wanted) {
      this.zone.visible = false;
      this.zoneK = 0; this.zoneSvcK = 0;   // fresh look when it shows again
      return;
    }
    this.zone.visible = true;
    const inside = !!p && p.alive && inServiceZone(def, p.x, p.z);
    const servicing = !!p && p.servicing === true;
    const step = Math.min(1, sc.followPerSec * dt);
    this.zoneK += ((inside ? 1 : 0) - this.zoneK) * step;
    this.zoneSvcK += ((servicing ? 1 : 0) - this.zoneSvcK) * step;
    if (!frozen) this.zonePulse = (this.zonePulse + dt * sc.pulseHz) % 1;
    const pulse = 0.5 + 0.5 * Math.sin(this.zonePulse * TAU);
    const mat = this.zoneMat;
    mat.color.copy(this.zoneIdle).lerp(this.zoneInside, this.zoneK).lerp(this.zoneServicing, this.zoneSvcK);
    const base = sc.opacity + (sc.insideOpacity - sc.opacity) * this.zoneK;
    const svc = sc.servicingOpacity + (sc.pulseOpacity - sc.servicingOpacity) * pulse;
    mat.opacity = base + (svc - base) * this.zoneSvcK;
  }

  /** New round: the building stands again, portals calm */
  reset() {
    this.activity.fill(0);
    this.openK.fill(0);
    this.knownMask = -1;         // open portals last seen (-1 = not read yet: the first read sets it without effects)
    this.time = 0;
    this.collapse = -1;          // < 0 = standing, else seconds since destroyed
    this.smokeAcc = 0;
    this.sparkTimer = 0;
    this.shownState = -1;        // last drawn colour key of the building (redraw on change only)
    this.placeCore(0);
  }

  /** Block matrices; k = collapse progress 0..1 */
  placeCore(k) {
    const cc = this.cfg.core;
    const h = this.coreDef.h;
    const sink = cc.collapseSinkShare * h * k * k;
    const put = (mesh, list, base) => {
      for (let i = 0; i < list.length; i++) {
        const p = list[i];
        _e.set(this.tiltX[base + i] * k, 0, this.tiltZ[base + i] * k);
        _m.compose(_v.set(p.x, p.y - sink * (0.5 + p.y / h), p.z), _q.setFromEuler(_e), _s.set(p.sx, p.sy, p.sz));
        mesh.setMatrixAt(i, _m);
      }
      mesh.instanceMatrix.needsUpdate = true;
    };
    put(this.coreBlocks, this.coreParts, 0);
    put(this.coreGlow, this.coreGlowParts, this.coreParts.length);
    if (k === 0) { this.coreBlocks.computeBoundingSphere(); this.coreGlow.computeBoundingSphere(); }
    this.coreK = k;
    if (this.coreRoot) {   // [C36] the model sinks as a whole and tilts one way
      this.coreRoot.position.set(this.coreDef.x, -sink, this.coreDef.z);
      this.coreRoot.rotation.set(this.tiltX[0] * k, 0, this.tiltZ[0] * k);
    }
  }

  onEvent(e) {
    const fx = this.effects;
    switch (e.type) {
      case EV.MONSTER_SPAWN: {
        const i = e.d;
        if (i >= 0 && i < this.portals.length) {
          this.activity[i] = 1;
          const p = this.portals[i];
          fx?.splat(p.x, p.radius * this.cfg.portal.heightShare, p.z, this.cfg.portal.spawnParticles, this.portalColor);
        }
        break;
      }
      case EV.CORE_HIT: fx?.burst(e.x, e.y, e.z, this.cfg.core.sparks); break;
      case EV.CORE_DESTROYED: this.explode(); break;
      default: break;
    }
  }

  /** The building blows up (once per round) */
  explode() {
    if (this.collapse >= 0) return;
    this.collapse = 0;
    const fx = this.effects;
    if (!fx) return;
    const cc = this.cfg.core;
    const c = this.coreDef;
    fx.burst(c.x, c.h * 0.5, c.z, cc.explosionSparks);
    fx.splat(c.x, c.h * 0.5, c.z, cc.explosionFire, this.fireColor, 2.5);
    for (let i = 0; i < cc.explosionSmoke; i++) {
      const r = this.rng;
      fx.smoke(c.x + (r ? r.range(-0.5, 0.5) : 0) * c.w, c.h * (r ? r.range(0.3, 1) : 0.6), c.z + (r ? r.range(-0.5, 0.5) : 0) * c.d, 1, 2);
    }
  }

  /**
   * @param {number} dt       frame seconds
   * @param {boolean} frozen  round over (portals keep swirling; the building finishes its collapse)
   */
  update(dt, frozen = false) {
    const pc = this.cfg.portal;
    this.time += dt;
    // portals: open state, activity decays, the swirl phase runs at rest speed + activity (only while open)
    const mask = openPortalMask(this.sim, this.portals.length);
    const first = this.knownMask < 0;
    for (let i = 0; i < this.portals.length; i++) {
      const open = portalIsOpen(mask, i);
      if (first) this.openK[i] = open ? 1 : 0;
      else if (open && !portalIsOpen(this.knownMask, i)) this.openPortal(i);
      if (!open) this.openK[i] = 0;
      else if (this.openK[i] < 1) this.openK[i] = Math.min(1, this.openK[i] + dt / pc.openSeconds);
      const o = this.openK[i];
      const a = this.activity[i] = Math.max(0, this.activity[i] - pc.activityDecayPerSec * dt);
      this.swirl[i] = (this.swirl[i] + dt * o * (pc.swirlSpeed + pc.activeSpeed * a)) % 1;
      _c.setRGB(a, this.swirl[i], o * o * (3 - 2 * o));
      this.rings.setColorAt(i, _c);
      this.discs.setColorAt(i, _c);
    }
    this.knownMask = mask;
    this.rings.instanceColor.needsUpdate = true;
    this.discs.instanceColor.needsUpdate = true;
    this.updateCore(dt, frozen);
    this.updateServiceZone(dt, frozen);   // [C60] after the core (collapse state)
  }

  /** Portal i has just opened: the swirl starts growing, a burst of portal particles and sparks */
  openPortal(i) {
    const pc = this.cfg.portal;
    this.openK[i] = 0;
    this.activity[i] = 1;
    const fx = this.effects;
    if (!fx) return;
    const p = this.portals[i];
    const y = p.radius * pc.heightShare;
    fx.splat(p.x, y, p.z, pc.openParticles, this.portalColor, pc.openParticleSize);
    fx.burst(p.x, y, p.z, pc.openSparks);
  }

  updateCore(dt, frozen) {
    const cc = this.cfg.core;
    const core = this.sim.core;
    if (!core) return;
    if (!core.alive && this.collapse < 0) this.explode();   // destroyed before this view saw the event (late join)
    if (this.collapse >= 0) {
      if (this.collapse < cc.collapseSeconds) {
        this.collapse = Math.min(cc.collapseSeconds, this.collapse + dt);
        const k = this.collapse / cc.collapseSeconds;
        this.placeCore(k * k * (3 - 2 * k));
        this.paintCore(-2, false);
      }
      return;
    }
    const share = core.maxHp > 0 ? clamp(core.hp / core.maxHp, 0, 1) : 1;
    const flash = core.hitTick >= 0 && (this.sim.tick - core.hitTick) * this.sim.dt < cc.flashSeconds;
    const danger = share < cc.dangerBelow;
    const flicker = danger && !frozen ? Math.sin(this.time * TAU * cc.flickerHz) > 0 : true;
    const key = Math.round(share * 100) * 4 + (flash ? 2 : 0) + (flicker ? 1 : 0);
    if (key !== this.shownState) { this.shownState = key; this.paintCore(share, flash, flicker); }

    // damage: smoke from the top, sparks when in danger
    const fx = this.effects;
    if (!fx || frozen) return;
    const c = this.coreDef;
    const r = this.rng;
    if (share < cc.smokeFromShare && r) {
      const dmg = 1 - share / cc.smokeFromShare;
      const tier = GRAPHICS.defense[getRenderSettings().effectDensity] ?? GRAPHICS.defense.full;
      this.smokeAcc += tier.smokePerSec * dmg * dt;
      while (this.smokeAcc >= 1) {
        this.smokeAcc -= 1;
        fx.smoke(c.x + r.range(-0.4, 0.4) * c.w, c.h * r.range(0.6, 0.95), c.z + r.range(-0.4, 0.4) * c.d, 1);
      }
    }
    if (danger && r) {
      this.sparkTimer -= dt;
      if (this.sparkTimer <= 0) {
        this.sparkTimer = cc.sparkEverySeconds;
        const side = r.next() < 0.5;
        const x = c.x + (side ? r.range(-0.5, 0.5) * c.w : (r.next() < 0.5 ? -0.5 : 0.5) * c.w);
        const z = c.z + (side ? (r.next() < 0.5 ? -0.5 : 0.5) * c.d : r.range(-0.5, 0.5) * c.d);
        fx.burst(x, c.h * r.range(0.2, 0.8), z, cc.sparks);
      }
    }
  }

  /** Building colours: share = HP share (-2 = ruin), flash = just hit, flicker = glow on in this half of its flicker */
  paintCore(share, flash, flicker = true) {
    const cc = this.cfg.core;
    const ruin = share === -2;
    for (let i = 0; i < this.coreParts.length; i++) {
      _c.copy(this.coreColors[i]);
      if (ruin) _c.lerp(this.ruin, 0.85);
      else {
        _c.lerp(this.scorch, (1 - share) * cc.scorchShare);
        if (flash) _c.lerp(this.coreFlash, cc.flashShare);
      }
      this.coreBlocks.setColorAt(i, _c);
    }
    const glow = ruin ? this.ruin : share < cc.dangerBelow ? this.glowDanger : share < cc.warnBelow ? this.glowWarn : this.glowOk;
    for (let i = 0; i < this.coreGlowParts.length; i++) {
      _c.copy(glow);
      if (!ruin && !flicker) _c.multiplyScalar(0.25);
      this.coreGlow.setColorAt(i, _c);
    }
    this.coreBlocks.instanceColor.needsUpdate = true;
    this.coreGlow.instanceColor.needsUpdate = true;
    if (this.modelMats) this.paintModel(share, flash, flicker, glow);
  }

  /** [C36] The same HP look on the building model's own materials (glow kept while healthy, windows dim with HP) */
  paintModel(share, flash, flicker, glow) {
    const cc = this.cfg.core;
    const ruin = share === -2;
    for (const e of this.modelMats) {
      _c.copy(e.base);
      if (ruin) _c.lerp(this.ruin, 0.85);
      else {
        _c.lerp(this.scorch, (1 - share) * cc.scorchShare);
        if (flash) _c.lerp(this.coreFlash, cc.flashShare);
      }
      e.m.color.copy(_c);
    }
    for (const e of this.modelGlowMats) {
      if (glow === this.glowOk) _c.copy(e.base);
      else _c.copy(glow).multiplyScalar(Math.max(e.base.r, e.base.g, e.base.b));
      if (!ruin && !flicker) _c.multiplyScalar(0.25);
      e.m.emissive.copy(_c);
    }
    for (const e of this.modelWinMats) e.m.emissiveIntensity = ruin ? 0 : e.base * share;
  }

  dispose() {
    this.disposed = true;
    this.disposeCoreModel();
    this.scene.remove(this.rings, this.discs, this.grounds, this.coreBlocks, this.coreGlow);
    for (const m of [this.rings, this.discs, this.grounds, this.coreBlocks, this.coreGlow]) m.dispose();
    for (const g of [this.ringGeo, this.discGeo, this.groundGeo, this.boxGeo]) g.dispose();
    for (const m of [this.ringMat, this.discMat, this.groundMat, this.coreMat, this.coreGlowMat]) m.dispose();
    if (this.zone) {   // [C60]
      this.scene.remove(this.zone);
      this.zoneGeo.dispose();
      this.zoneMat.dispose();
      this.zone = null;
    }
  }
}
