// STEEL MEN: Crew - [C144] shield bubbles and area shield fields, seen from outside AND from the own cockpit.
// Before C144 no shield had a look of its own: a hit on another mech's shield gave three sparks, a hit on the own shield
// nothing, an area shield (C83) was invisible everywhere. Now (constants SHIELD_FX, src/config/activeAbilities.js):
//   - per mech a BUBBLE that lights up on a shield hit (SHIELD_HIT of every layer: reactor C4, part shield / area shield
//     C83; ARM_SHIELD_HIT / MONSTER_BLOCKED of an arm shield C8 / C108; DEFLECTED): a ring running from the hit point, a
//     glow spot, an energy grid along the sphere's triangle edges, a fresnel rim - fading hitSeconds after the last hit
//     (beam ticks keep the running ripple: no strobe); a *_SHIELD_DOWN flashes the whole bubble once;
//   - per area shield bearer a DOME over its radius: faint body, a brighter curtain at the ground (the field's edge, also
//     seen from inside), pulsing on an absorbed hit; x the charge share (areaShield / areaShieldMax);
//   - the OWN bubble in the cockpit is centred on the camera (ownRadius) instead of the hidden own model: seen from
//     inside it has no rim, only a SMALL ripple / spot towards the hit (round 3: x ownRippleShare, no grid, no down flash). The cockpit frame is drawn in the same world
//     pass, so it hides the bubble outside the windows - the view stays clear.
// One InstancedMesh (unit icosphere, additive, unlit, depthWrite off): one draw call for every bubble and dome; the
// active ones are packed to the front each frame (mesh.count). An enemy hidden by a cloak (hiddenFrom) or under the
// Steelfront fog of war (steelfrontFogOf) shows nothing. Effect density (Graphics.effectDensity, live via
// onGraphicsChange): grid share, draw distance; the sphere detail is taken when the arena is built.
// [C144 round 2] It also owns the cockpit screen overlay (CockpitShieldOverlay: own cloak veil, edge flash of an own
// shield hit outside the view), drawn by ArenaView through drawOverlay after the world pass.
// Pure view: reads the simulation and its events, never writes them; no allocation per frame.

import * as THREE from 'three';
import { SHIELD_FX } from '../config.js';
import { EV } from '../sim/events.js';
import { lerp } from '../sim/math.js';
import { groundAt } from '../sim/barriers.js';
import { hiddenFrom } from '../sim/activeAbilities.js';
import { effectDensity, onGraphicsChange } from '../core/Graphics.js';
import { steelfrontFogOf } from './steelfrontVision.js';
import { CockpitShieldOverlay } from './CockpitShieldOverlay.js';   // [C144 round 2] cloak veil, edge flash of hits

/** Colour index of a hit: 0..2 = SHIELD_LAYER (sim/abilities.js), then the arm shield and a deflect */
const LAYER_ARM = 3;
const LAYER_DEFLECT = 4;
const LAYER_COUNT = 5;

const VERT = /* glsl */ `
attribute vec3 aBary;
attribute vec4 iHit;    // xyz = hit direction on the unit sphere, w = ripple age s (< 0 = no ripple)
attribute vec4 iLook;   // x = strength (bubble: hit fade; dome: charge share), y = flash / pulse, z = 1 dome, w = grid share
attribute float iSize;  // [C144 round 3] angular scale of the ripple / spot (own bubble: ownRippleShare = small, local)
varying float vSize;
varying vec3 vLocal;
varying vec3 vBary;
varying vec3 vN;
varying vec3 vV;
varying vec4 vHit;
varying vec4 vLook;
varying vec3 vCol;
varying float vHeight;
void main() {
  vLocal = position;
  vBary = aBary;
  vHit = iHit;
  vLook = iLook;
  vSize = iSize;
  vCol = instanceColor;
  vec3 s2 = vec3(dot(instanceMatrix[0].xyz, instanceMatrix[0].xyz), dot(instanceMatrix[1].xyz, instanceMatrix[1].xyz),
    dot(instanceMatrix[2].xyz, instanceMatrix[2].xyz));
  vN = mat3(modelMatrix) * (mat3(instanceMatrix) * (position / s2));   // ellipsoid normal (axis-aligned scale)
  vec4 wp = modelMatrix * instanceMatrix * vec4(position, 1.0);
  vV = cameraPosition - wp.xyz;
  vHeight = position.y * sqrt(s2.y);   // m over the centre (dome: over the ground)
  gl_Position = projectionMatrix * viewMatrix * wp;
}`;

const FRAG = /* glsl */ `
uniform float uRimPow;
uniform float uRim;
uniform float uRipSpeed;
uniform float uRipWidth;
uniform float uRipReach;
uniform float uSpot;
uniform float uGridW;
uniform float uGrid;
uniform float uOpacity;
uniform float uDome;
uniform float uCurtain;
uniform float uCurtainK;
uniform float uPulseK;
varying vec3 vLocal;
varying vec3 vBary;
varying vec3 vN;
varying vec3 vV;
varying vec4 vHit;
varying vec4 vLook;
varying vec3 vCol;
varying float vHeight;
varying float vSize;
void main() {
  // [C144 round 4] the base is clamped: with the camera at the own bubble's centre abs(dot) rounds to just over 1 and
  // pow(negative, p) = NaN (it covered the whole view, whatever the strength: 0 x NaN = NaN)
  float rim = pow(clamp(1.0 - abs(dot(normalize(vN), normalize(vV))), 0.0, 1.0), uRimPow);
  float e = min(min(vBary.x, vBary.y), vBary.z);
  float grid = (1.0 - smoothstep(0.0, uGridW, e)) * vLook.w * uGrid;
  float a;
  if (vLook.z > 1.5) {
    // [C144 round 4] own bubble seen from the cockpit: ONLY the small ripple / spot towards the hit (no rim, grid, flash)
    if (vHit.w < 0.0) discard;
    float ang = acos(clamp(dot(normalize(vLocal), vHit.xyz), -1.0, 1.0)) / max(vSize, 0.01);
    float ring = 1.0 - smoothstep(0.0, uRipWidth, abs(ang - vHit.w * uRipSpeed));
    ring *= 1.0 - smoothstep(uRipReach * 0.4, uRipReach, ang);
    float spot = 1.0 - smoothstep(0.0, uSpot, ang);
    a = vLook.x * 0.6 * (ring + spot * spot);
  } else if (vLook.z > 0.5) {
    if (vLocal.y < 0.0) discard;   // the dome stands on the ground
    float curtain = 1.0 - smoothstep(0.0, uCurtain, vHeight);
    a = vLook.x * uDome * (1.0 + rim * uRim * 2.0 + curtain * uCurtainK)
      + vLook.y * uPulseK * uDome * (rim + curtain + grid);
  } else {
    float hit = 0.0;
    if (vHit.w >= 0.0) {
      float ang = acos(clamp(dot(normalize(vLocal), vHit.xyz), -1.0, 1.0)) / max(vSize, 0.01);
      float ring = 1.0 - smoothstep(0.0, uRipWidth, abs(ang - vHit.w * uRipSpeed));
      ring *= 1.0 - smoothstep(uRipReach * 0.4, uRipReach, ang);
      float spot = 1.0 - smoothstep(0.0, uSpot, ang);
      hit = ring + spot * spot;
    }
    a = vLook.x * (hit * (0.6 + grid) + rim * uRim * min(1.0, hit + 0.35)) + vLook.y * (0.25 + grid + rim * uRim);
  }
  a *= uOpacity;
  if (!(a >= 0.003)) discard;   // [C144 round 4] also drops a NaN (a NaN compares false both ways)
  gl_FragColor = vec4(vCol, min(a, 1.0));
  #include <colorspace_fragment>
}`;

// scratch
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _d = new THREE.Vector3();
const _e = new THREE.Vector3();

/** Unit icosphere (non-indexed: 3 vertices per face) with a barycentric attribute for the grid lines */
function sphereGeometry(detail) {
  const g = new THREE.IcosahedronGeometry(1, detail);
  const n = g.attributes.position.count;
  const bary = new Float32Array(n * 3);
  for (let v = 0; v < n; v++) bary[v * 3 + (v % 3)] = 1;
  g.setAttribute('aBary', new THREE.BufferAttribute(bary, 3));
  return g;
}

export class ShieldFieldView {
  /**
   * @param {THREE.Scene} scene
   * @param {object} sim       ArenaSim (or a network mirror): mechs, player, playerIndex, rules.mech, world.arena
   * @param {{ effects?: object, cfg?: object }} [opts]  effects = EffectsView (sparks of an arm shield hit)
   */
  constructor(scene, sim, { effects = null, cfg = SHIELD_FX } = {}) {
    this.scene = scene;
    this.sim = sim;
    this.effects = effects;
    this.cfg = cfg;
    this.fog = steelfrontFogOf(sim);   // null outside Steelfront
    const n = sim.mechs.length;
    this.n = n;
    // per mech: peak strength of the last hit, s since it, ripple age (-1 none), hit point relative to the feet (m),
    // colour layer, down flash 0..1, dome pulse 0..1
    this.peak = new Float32Array(n);
    this.since = new Float32Array(n).fill(1e9);
    this.age = new Float32Array(n).fill(-1);
    this.rel = new Float32Array(n * 3);
    this.layer = new Uint8Array(n);
    this.flash = new Float32Array(n);
    this.pulse = new Float32Array(n);
    this.colors = [];
    for (let i = 0; i < LAYER_COUNT; i++) this.colors.push(new THREE.Color(cfg.layerColors[i] ?? cfg.layerColors[0]));
    this.downColor = new THREE.Color(cfg.downColor);

    this.#applyDensity();
    const cap = Math.max(1, n * 2);   // a bubble and a dome per mech
    this.geo = sphereGeometry(this.lim.detail);
    this.iHit = new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4);
    this.iLook = new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4);
    this.iHit.setUsage(THREE.DynamicDrawUsage);
    this.iLook.setUsage(THREE.DynamicDrawUsage);
    this.geo.setAttribute('iHit', this.iHit);
    this.geo.setAttribute('iLook', this.iLook);
    this.iSize = new THREE.InstancedBufferAttribute(new Float32Array(cap).fill(1), 1);   // [C144 round 3]
    this.iSize.setUsage(THREE.DynamicDrawUsage);
    this.geo.setAttribute('iSize', this.iSize);
    this.mat = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms: {
        uRimPow: { value: cfg.rimPower }, uRim: { value: cfg.rimStrength },
        uRipSpeed: { value: cfg.rippleSpeed }, uRipWidth: { value: cfg.rippleWidth }, uRipReach: { value: cfg.rippleReach },
        uSpot: { value: cfg.spotSize }, uGridW: { value: cfg.gridWidth }, uGrid: { value: cfg.gridStrength },
        uOpacity: { value: cfg.opacity }, uDome: { value: cfg.domeOpacity }, uCurtain: { value: cfg.domeCurtain },
        uCurtainK: { value: cfg.domeCurtainStrength }, uPulseK: { value: cfg.domePulseStrength },
      },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });
    this.mesh = new THREE.InstancedMesh(this.geo, this.mat, cap);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let k = 0; k < cap; k++) this.mesh.setColorAt(k, this.colors[0]);   // creates instanceColor before the first draw
    this.mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;   // instances spread over the arena
    this.mesh.renderOrder = 2;         // after the other transparent effects of the world
    this.scene.add(this.mesh);
    this.offGraphics = onGraphicsChange(() => this.#applyDensity());
    // [C144 round 2] own cockpit screen overlay: cloak veil, edge flash of a hit outside the view (own hit of this
    // frame: ownPend = strength, its colour layer)
    this.overlay = new CockpitShieldOverlay(cfg.overlay);
    this.ownPend = 0;
    this.ownPendLayer = 0;
    this.ownArmPend = 0;   // [C147] strength of this frame's own ARM shield hit (edge glow even when the point is in view)
    this.ownRel = new Float32Array(3);   // [C147 r2] point (rel. to the feet) of ownPend's hit
    this.armRel = new Float32Array(3);   // [C147 r2] point of ownArmPend's hit
  }

  /** [C144 round 2] The cockpit overlay over the world (ArenaView.draw, own cockpit shown, after the world pass) */
  drawOverlay(renderer) {
    this.overlay.draw(renderer);
  }

  /** Limits of the effect density in effect (SHIELD_FX.byDensity; the sphere detail only counts at construction) */
  #applyDensity() {
    const B = this.cfg.byDensity;
    this.lim = B[effectDensity()] ?? B.full;
  }

  /** Is mech i's shield drawn for the player (an enemy cloaked / under the Steelfront fog: no) */
  #shown(i) {
    const sim = this.sim;
    if (i === sim.playerIndex) return true;
    const m = sim.mechs[i];
    const team = sim.player.team;
    if (m.team === team) return true;
    if (hiddenFrom(m, team)) return false;
    return !this.fog || this.fog.mechShown(i);
  }

  /**
   * [C147 round 4] Does the arm shield of mount k of mech i glow when hit? A physical shield arm (the RTS shield-bash arm,
   * mount.shieldBash) does not unless SHIELD_FX.armBashGlow; the energy ones do. Its HP / HUD bar is the same mechanic.
   */
  #armGlows(i, k) {
    if (this.cfg.armBashGlow !== false) return true;
    return this.sim.mechs[i]?.def?.mounts?.[k]?.shieldBash !== true;
  }

  /** A hit on mech i's shield (layer = colour index) at world (x, y, z), `dmg` absorbed */
  #hit(i, layer, x, y, z, dmg) {
    if (!(i >= 0 && i < this.n)) return;
    const c = this.cfg;
    const m = this.sim.mechs[i];
    const now = this.#fadeOf(i);
    const k = Math.min(1, Math.max(c.minStrength, (Number.isFinite(dmg) ? dmg : 0) / c.damageRef));
    this.peak[i] = now > k ? now : k;
    this.since[i] = 0;
    this.layer[i] = layer;
    // the point relative to the feet of the tick (the bubble follows the mech; a beam's new point moves the spot)
    const gy = groundAt(this.sim.world.arena, m.x, m.z) + (m.alt ?? 0);
    this.rel[i * 3] = x - m.x; this.rel[i * 3 + 1] = y - gy; this.rel[i * 3 + 2] = z - m.z;
    if (this.age[i] < 0 || this.age[i] >= c.restartSeconds) this.age[i] = 0;
    if (i === this.sim.playerIndex) {
      // [C147 r2] the own arm shield's hit and every other own shield hit of this frame, each with its own point
      if (layer === LAYER_ARM) {
        if (k > this.ownArmPend) { this.ownArmPend = k; this.armRel[0] = this.rel[i * 3]; this.armRel[1] = this.rel[i * 3 + 1]; this.armRel[2] = this.rel[i * 3 + 2]; }
      } else if (k > this.ownPend) {
        this.ownPend = k; this.ownPendLayer = layer;
        this.ownRel[0] = this.rel[i * 3]; this.ownRel[1] = this.rel[i * 3 + 1]; this.ownRel[2] = this.rel[i * 3 + 2];
      }
    }
  }

  /** Current hit strength of mech i (peak fading over hitSeconds) */
  #fadeOf(i) {
    const t = 1 - this.since[i] / this.cfg.hitSeconds;
    return t > 0 ? this.peak[i] * t : 0;
  }

  /** Simulation event (ArenaView.onEvent, every event of the frame) */
  onEvent(e) {
    switch (e.type) {
      case EV.SHIELD_HIT: {
        if (!(e.c > 0)) break;   // [C147] only a hit that really took shield points lights the bubble
        const layer = e.u >= 0 && e.u < LAYER_ARM ? e.u : 0;
        this.#hit(e.b, layer, e.x, e.y, e.z, e.c);
        if (layer === 2 && e.v >= 0 && e.v < this.n) this.pulse[e.v] = 1;   // SHIELD_LAYER.AREA: the bearer's dome
        break;
      }
      case EV.ARM_SHIELD_HIT: {
        if (!(e.c > 0)) break;   // [C147] as SHIELD_HIT: nothing absorbed = a plain hit (HIT_MECH sparks only)
        if (this.#armGlows(e.b, e.a)) this.#hit(e.b, LAYER_ARM, e.x, e.y, e.z, e.c);   // [C147 r4] a physical one: sparks only
        if (this.effects && e.b >= 0 && e.b < this.n && this.#shown(e.b)) {
          const own = e.b === this.sim.playerIndex;
          const c = this.cfg;
          this.effects.burst(e.x, e.y, e.z, own ? Math.round(c.armSparks * c.ownArmSparkShare) : c.armSparks);
        }
        break;
      }
      case EV.MONSTER_BLOCKED: if (this.#armGlows(e.a, e.b)) this.#hit(e.a, LAYER_ARM, e.x, e.y, e.z, e.c); break;   // sparks: ArenaView
      case EV.DEFLECTED: this.#hit(e.a, LAYER_DEFLECT, e.x, e.y, e.z, e.c); break;
      case EV.SHIELD_DOWN:
      case EV.PART_SHIELD_DOWN:
        if (e.b >= 0 && e.b < this.n) this.flash[e.b] = 1;
        break;
      case EV.AREA_SHIELD_DOWN:
        if (e.a >= 0 && e.a < this.n) { this.flash[e.a] = 1; this.pulse[e.a] = 1; }
        break;
      default: break;
    }
  }

  /**
   * Per frame, after the camera is posed. alpha = the tick share; ownCockpit = the player looks out of the own cockpit
   * (own bubble round the camera; false: spectator, overview, on foot - the own mech is drawn like the others).
   */
  update(dt, alpha, camera, ownCockpit) {
    const sim = this.sim;
    const c = this.cfg;
    const L = this.lim;
    const mesh = this.mesh;
    const arena = sim.world.arena;
    const rm = sim.rules.mech;
    const bubR = rm.radius * c.bubbleRadiusShare;
    const bubH = rm.height * c.bubbleHeightShare;
    const cy = rm.height * 0.5;
    const cam = camera.position;
    const maxD2 = L.maxDistance * L.maxDistance;
    const step = dt > 0 ? dt : 0;
    const flashStep = c.downSeconds > 0 ? step / c.downSeconds : 1;
    const pulseStep = c.domePulseSeconds > 0 ? step / c.domePulseSeconds : 1;
    const rippleEnd = (c.rippleReach + c.rippleWidth) / c.rippleSpeed;
    const me = sim.playerIndex;
    let k = 0;
    for (let i = 0; i < this.n; i++) {
      this.since[i] += step;
      if (this.age[i] >= 0) { this.age[i] += step; if (this.age[i] > rippleEnd) this.age[i] = -1; }
      if (this.flash[i] > 0) this.flash[i] = Math.max(0, this.flash[i] - flashStep);
      if (this.pulse[i] > 0) this.pulse[i] = Math.max(0, this.pulse[i] - pulseStep);
      const fade = this.#fadeOf(i);
      const m = sim.mechs[i];
      const dome = L.domes && m.alive && (m.areaShield ?? 0) > 0 && (m.areaShieldRadius ?? 0) > 0;
      if (fade <= 0 && this.flash[i] <= 0 && !dome) continue;
      if (!this.#shown(i)) continue;
      const own = i === me && ownCockpit;
      // feet: the own mech at the present (as the cockpit, last tick's motion carried on), the others interpolated
      const x = own ? m.x + (m.x - m.prevX) * alpha : lerp(m.prevX, m.x, alpha);
      const z = own ? m.z + (m.z - m.prevZ) * alpha : lerp(m.prevZ, m.z, alpha);
      const ground = groundAt(arena, x, z);
      const fy = ground + lerp(m.prevAlt ?? 0, m.alt ?? 0, alpha);
      if (fade > 0 || this.flash[i] > 0) {
        let sx, sy, sz, ox, oy, oz;
        if (own) {
          _p.copy(cam);
          sx = sy = sz = c.ownRadius;
        } else {
          _p.set(x, fy + cy, z);
          sx = sz = bubR; sy = bubH;
        }
        const dx = _p.x - cam.x, dy = _p.y - cam.y, dz = _p.z - cam.z;
        if (own || dx * dx + dy * dy + dz * dz <= maxD2) {
          // hit direction on the unit sphere: the hit point (feet + rel) seen from the bubble's centre, unscaled
          ox = (x + this.rel[i * 3] - _p.x) / sx;
          oy = (fy + this.rel[i * 3 + 1] - _p.y) / sy;
          oz = (z + this.rel[i * 3 + 2] - _p.z) / sz;
          _d.set(ox, oy, oz);
          if (_d.lengthSq() < 1e-8) _d.set(0, 1, 0);
          _d.normalize();
          _s.set(sx, sy, sz);
          _m.compose(_p, _q, _s);
          mesh.setMatrixAt(k, _m);
          const flashOn = this.flash[i] > fade;
          mesh.setColorAt(k, flashOn ? this.downColor : this.colors[this.layer[i]]);
          // [C144 round 3] own bubble seen from inside: a small ripple / glow towards the hit only (QA: the full-size
          // ripple with grid lines swept the whole view for ~0.5 s) - no grid, no whole-bubble down flash
          const ownK = own ? c.ownStrength : 1;
          this.iHit.setXYZW(k, _d.x, _d.y, _d.z, this.age[i]);
          // z: 0 = bubble seen from outside, 2 = own bubble from the cockpit (shader: ripple / spot only, round 4)
          this.iLook.setXYZW(k, fade * ownK, this.flash[i] * c.downStrength * (own ? c.ownDownShare : 1), own ? 2 : 0,
            own ? L.grid * c.ownGridShare : L.grid);
          this.iSize.setX(k, own ? c.ownRippleShare : 1);
          k++;
        }
      }
      if (dome) {
        const R = m.areaShieldRadius;
        const dx = x - cam.x, dz = z - cam.z;
        const far = Math.sqrt(dx * dx + dz * dz) - R;
        if (far <= L.maxDistance) {
          _p.set(x, ground, z);
          _s.set(R, R, R);
          _m.compose(_p, _q, _s);
          mesh.setMatrixAt(k, _m);
          mesh.setColorAt(k, this.colors[2]);
          const share = m.areaShieldMax > 0 ? Math.min(1, m.areaShield / m.areaShieldMax) : 1;
          this.iHit.setXYZW(k, 0, 1, 0, -1);
          this.iLook.setXYZW(k, share, this.pulse[i], 1, L.grid);
          this.iSize.setX(k, 1);
          k++;
        }
      }
    }
    if (k > 0 || mesh.count > 0) {
      mesh.instanceMatrix.needsUpdate = true;
      mesh.instanceColor.needsUpdate = true;
      this.iHit.needsUpdate = true;
      this.iLook.needsUpdate = true;
      this.iSize.needsUpdate = true;
    }
    mesh.count = k;
    this.#updateOverlay(step, alpha, camera, ownCockpit);
  }

  /**
   * [C144 round 2] Cockpit overlay: the veil while the own mech is cloaked (as MechsView.cloakDrawOf: cloak > 0 and
   * cloaked), the edge flash when this frame's own hit lies outside the view (behind / beside / far up or down)
   */
  /**
   * [C147 r2] Is the own hit point (feet (x, fy, z) + rel) inside the view? Leaves its camera-space point in _d (x right,
   * y up, -z ahead: the flash direction)
   */
  #seen(camera, x, fy, z, rel) {
    _e.set(x + rel[0], fy + rel[1], z + rel[2]);
    _d.copy(_e).applyMatrix4(camera.matrixWorldInverse);
    _e.project(camera);
    const lim = 1 - this.cfg.overlay.edgeMinShare;
    return _d.z < 0 && Math.abs(_e.x) <= lim && Math.abs(_e.y) <= lim;
  }

  #updateOverlay(step, alpha, camera, ownCockpit) {
    const sim = this.sim;
    const me = sim.playerIndex;
    const m = sim.mechs[me];
    const O = this.cfg.overlay;
    if (ownCockpit && m && (this.ownPend > 0 || this.ownArmPend > 0)) {
      const x = m.x + (m.x - m.prevX) * alpha;
      const z = m.z + (m.z - m.prevZ) * alpha;
      const fy = groundAt(sim.world.arena, x, z) + lerp(m.prevAlt ?? 0, m.alt ?? 0, alpha);
      // any other shield (reactor, part, area, deflect): an edge flash only when its point is outside the view (C144)
      if (this.ownPend > 0 && !this.#seen(camera, x, fy, z, this.ownRel)) {
        this.overlay.flash(_d.x, _d.y, this.ownPend, this.colors[this.ownPendLayer]);
      }
      // [C147] user: 'nevidím z kokpitu, že by laser shield svítil při zásahu' - an own ARM shield hit always lights the
      // screen edge towards ITS hit (in view: weaker, armSeenShare; straight ahead = the bottom edge, where a raised
      // shield arm sits); the view's centre stays clear (edgeInner). [C148 r2 review 6] evaluated on its own (own point)
      if (this.ownArmPend > 0) {
        const seen = this.#seen(camera, x, fy, z, this.armRel);
        this.overlay.flash(_d.x, _d.y, this.ownArmPend * (seen ? O.armSeenShare : 1), this.colors[LAYER_ARM]);
      }
    }
    this.ownPend = 0;
    this.ownArmPend = 0;
    const cloaked = ownCockpit && !!m && m.alive && m.cloak > 0 && m.cloaked === true;
    this.overlay.update(step, cloaked, this.lim.veilShimmer ?? 1);
  }

  /** New round: every bubble / dome out */
  clear() {
    this.peak.fill(0);
    this.since.fill(1e9);
    this.age.fill(-1);
    this.flash.fill(0);
    this.pulse.fill(0);
    this.mesh.count = 0;
    this.ownPend = 0;
    this.ownArmPend = 0;
    this.overlay.clear();
  }

  dispose() {
    this.offGraphics?.();
    this.offGraphics = null;
    this.scene.remove(this.mesh);
    this.mesh.dispose();
    this.geo.dispose();
    this.mat.dispose();
    this.overlay.dispose();
  }
}
