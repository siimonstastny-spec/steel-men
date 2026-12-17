// STEEL MEN: Crew - Steelfront HP bars over units (block C142; user 2026-12-17: "ukazovat životy jednotek, aby bylo snazší
// dávat poslední hit a vidět kolik má věž"). Wave tanks (both teams), mechs (not the own one), structures and jungle
// monsters - only what the own team sees (SteelfrontFog, the fade of the fog of war) and within
// STEELFRONT_HEALTH_BARS.distance[effect density] of the camera, at most max[density] bars.
// ONE draw call: an InstancedBufferGeometry quad with per-instance position / bar / colour attributes, turned to the
// camera in the vertex shader (view space), size grows with the distance beyond refDistance (readable far off) and fades
// out over the last fadeShare of the distance. Depth tested (a wall hides a bar), no depth write, no fog.
// Reads the simulation (or the network mirror), never writes. No allocation per frame (typed arrays + scratch vector).
//
//   const bars = new SteelfrontHealthBars(scene, sim, fog);   bars.update();   bars.dispose();
//   bars.count -> bars drawn this frame (dev / QA);   bars.setMist(sightMap) [C151 r3]: none in the full mist
import * as THREE from 'three';
import { STEELFRONT_HEALTH_BARS, STEELFRONT_VIEW } from '../config.js';
import { effectDensity } from '../core/Graphics.js';
import { getControls, onSettingsChange } from '../core/Profile.js';   // [C142 round 2] settings.controls.healthBars
import { groundAt } from '../sim/barriers.js';
import { lerp } from '../sim/math.js';

const _cam = new THREE.Vector3();
const MIST_FULL = 255;   // [C151 r3] R of the sight map (steelfrontFogMap.js) = sight + fog.fadeMeters and beyond

const VERT = `
attribute vec3 aPos;
attribute vec4 aBar;     // fill 0..1, width m, height m, alpha
attribute vec3 aColor;
uniform float uRef;
uniform float uMaxScale;
uniform float uFar;
uniform float uFadeShare;
uniform float uBorder;
varying vec2 vUv;
varying vec4 vBar;
varying vec3 vColor;
varying vec2 vBorder;
void main() {
  vec4 c = viewMatrix * vec4(aPos, 1.0);
  float d = max(-c.z, 0.0);
  float s = clamp(d / uRef, 1.0, uMaxScale);
  c.xy += vec2(position.x * aBar.y, position.y * aBar.z) * s;
  vBar = aBar;
  vBar.w *= 1.0 - smoothstep(uFar * (1.0 - uFadeShare), uFar, d);
  vBorder = vec2(uBorder / max(aBar.y, 1e-3), uBorder / max(aBar.z, 1e-3));
  vUv = uv;
  vColor = aColor;
  gl_Position = projectionMatrix * c;
}
`;

const FRAG = `
uniform vec3 uBack;
uniform vec3 uFrame;
uniform float uOpacity;
varying vec2 vUv;
varying vec4 vBar;
varying vec3 vColor;
varying vec2 vBorder;
void main() {
  if (vBar.w <= 0.004) discard;
  float fillX = vBorder.x + vBar.x * (1.0 - 2.0 * vBorder.x);
  vec3 col = vUv.x <= fillX ? vColor : uBack;
  if (vUv.x < vBorder.x || vUv.x > 1.0 - vBorder.x || vUv.y < vBorder.y || vUv.y > 1.0 - vBorder.y) col = uFrame;
  gl_FragColor = vec4(col, uOpacity * vBar.w);
  #include <colorspace_fragment>
}
`;

export class SteelfrontHealthBars {
  /**
   * @param {THREE.Scene} scene
   * @param {object} sim  ArenaSim or a network mirror with sim.steelfront
   * @param {import('./steelfrontVision.js').SteelfrontFog} fog  the match's fog (steelfrontFogOf(sim)): what is seen, the
   *   frame's alpha / camera
   */
  constructor(scene, sim, fog, cfg = STEELFRONT_HEALTH_BARS) {
    this.scene = scene;
    this.sim = sim;
    this.fog = fog;
    this.cfg = cfg;
    const arena = sim.world.arena;
    const list = sim.steelfront?.list ?? [];
    // structure bar: top of its box (fixed) and width
    this.structTop = new Float32Array(list.length);
    this.structWidth = new Float32Array(list.length);
    const S = cfg.structure;
    for (let i = 0; i < list.length; i++) {
      const s = list[i];
      this.structTop[i] = groundAt(arena, s.x, s.z) + s.type.h + S.lift;
      this.structWidth[i] = Math.min(S.maxWidth, Math.max(S.minWidth, Math.max(s.type.w, s.type.d) * S.widthShare));
    }
    const nUnit = sim.vehicles?.waves ? sim.vehicles.list.length : 0;
    const nMonster = sim.monsters?.list?.length ?? 0;
    this.capacity = Math.max(1, list.length + sim.mechs.length + nUnit + nMonster);
    // [C142 round 2] staging of every candidate (then the nearest max[density] go to the GPU)
    this.sPos = new Float32Array(this.capacity * 3);
    this.sBar = new Float32Array(this.capacity * 4);
    this.sCol = new Float32Array(this.capacity * 3);
    this.sD2 = new Float32Array(this.capacity);
    this.idx = new Int32Array(this.capacity);
    this.n = 0;
    this.d2 = 0;
    // [C142 round 2] settings.controls.healthBars (Game tab, user 2026-12-17: own switch); applies at once
    this.mistMap = null;   // [C151 r3] SteelfrontFogMap (setMist): no bar at a place in the full mist
    this.enabled = getControls().healthBars !== false;
    this.offSettings = onSettingsChange((s) => { this.enabled = s?.controls?.healthBars !== false; });
    this.teamColors = STEELFRONT_VIEW.teamColors.map((c) => new THREE.Color(c));
    this.monsterColor = new THREE.Color(cfg.monsterColor);
    const plane = new THREE.PlaneGeometry(1, 1);
    const geo = new THREE.InstancedBufferGeometry();
    geo.index = plane.index;
    geo.setAttribute('position', plane.getAttribute('position'));
    geo.setAttribute('uv', plane.getAttribute('uv'));
    const attr = (size) => new THREE.InstancedBufferAttribute(new Float32Array(this.capacity * size), size)
      .setUsage(THREE.DynamicDrawUsage);
    this.aPos = attr(3);
    this.aBar = attr(4);
    this.aColor = attr(3);
    geo.setAttribute('aPos', this.aPos);
    geo.setAttribute('aBar', this.aBar);
    geo.setAttribute('aColor', this.aColor);
    geo.instanceCount = 0;
    this.geo = geo;
    this.material = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms: {
        uRef: { value: cfg.refDistance },
        uMaxScale: { value: cfg.maxScale },
        uFar: { value: 1 },
        uFadeShare: { value: cfg.fadeShare },
        uBorder: { value: cfg.border },
        uBack: { value: new THREE.Color(cfg.backColor) },
        uFrame: { value: new THREE.Color(cfg.frameColor) },
        uOpacity: { value: cfg.opacity },
      },
      transparent: true,
      depthWrite: false,
      fog: false,
    });
    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.name = 'steelfrontHealthBars';
    this.mesh.frustumCulled = false;   // the instances span the map (the quad's own sphere means nothing)
    this.mesh.renderOrder = cfg.renderOrder;
    this.mesh.visible = false;
    scene.add(this.mesh);
    this.count = 0;
  }

  /**
   * One candidate bar into the staging arrays (room for every unit of the match). [C142 round 2] the cap max[density] is
   * applied afterwards by distance (#finish: the nearest first), not by kind.
   */
  #push(x, y, z, fill, width, height, a, color) {
    const n = this.n;
    const P = this.sPos, B = this.sBar, C = this.sCol;
    P[n * 3] = x; P[n * 3 + 1] = y; P[n * 3 + 2] = z;
    B[n * 4] = fill < 0 ? 0 : fill > 1 ? 1 : fill;
    B[n * 4 + 1] = width; B[n * 4 + 2] = height; B[n * 4 + 3] = a;
    C[n * 3] = color.r; C[n * 3 + 1] = color.g; C[n * 3 + 2] = color.b;
    this.sD2[n] = this.d2;
    this.idx[n] = n;
    this.n = n + 1;
  }

  /**
   * [C151 round 3] The match's sight map (SteelfrontMist.map): a bar whose place is in the full mist (R 255) is not drawn
   * - a jungle monster's bar there would tell that an enemy farms it (review C151 #5). null = no mist check.
   */
  setMist(map) { this.mistMap = map ?? null; }

  /** Within the bar distance of the camera (no camera yet = everything) and not in the full mist; remembers the distance */
  #near(x, z) {
    if (this.mistMap !== null && this.mistMap.at(x, z) >= MIST_FULL) return false;   // [C151 r3]
    if (!this.hasCam) { this.d2 = 0; return true; }
    const dx = x - _cam.x, dz = z - _cam.z;
    this.d2 = dx * dx + dz * dz;
    return this.d2 <= this.far2;
  }

  /** [C142 round 2] idx[0..k) = the k nearest candidates (quickselect on sD2, in place, no allocation) */
  #selectNearest(k) {
    const idx = this.idx, d = this.sD2;
    let lo = 0, hi = this.n - 1;
    while (lo < hi) {
      const pivot = d[idx[(lo + hi) >> 1]];
      let i = lo, j = hi;
      while (i <= j) {
        while (d[idx[i]] < pivot) i++;
        while (d[idx[j]] > pivot) j--;
        if (i <= j) { const t = idx[i]; idx[i] = idx[j]; idx[j] = t; i++; j--; }
      }
      if (k - 1 <= j) hi = j;
      else if (k - 1 >= i) lo = i;
      else break;
    }
  }

  /** The chosen candidates (all, or the cap's nearest) into the GPU attributes */
  #finish(cap) {
    const n = this.n;
    const k = n > cap ? cap : n;
    if (n > cap) this.#selectNearest(k);
    const P = this.aPos.array, B = this.aBar.array, C = this.aColor.array;
    const sP = this.sPos, sB = this.sBar, sC = this.sCol;
    for (let o = 0; o < k; o++) {
      const s = this.idx[o];
      P[o * 3] = sP[s * 3]; P[o * 3 + 1] = sP[s * 3 + 1]; P[o * 3 + 2] = sP[s * 3 + 2];
      B[o * 4] = sB[s * 4]; B[o * 4 + 1] = sB[s * 4 + 1]; B[o * 4 + 2] = sB[s * 4 + 2]; B[o * 4 + 3] = sB[s * 4 + 3];
      C[o * 3] = sC[s * 3]; C[o * 3 + 1] = sC[s * 3 + 1]; C[o * 3 + 2] = sC[s * 3 + 2];
    }
    this.count = k;
  }

  #teamColor(team) { return this.teamColors[team % this.teamColors.length]; }

  /** Per frame (after the fog's update): the bars of what is seen and near */
  update() {
    const cfg = this.cfg;
    const density = effectDensity();
    const far = cfg.distance[density] ?? cfg.distance.full;
    this.count = 0;
    this.n = 0;
    if (!this.enabled || !(far > 0)) { this.mesh.visible = false; this.geo.instanceCount = 0; return; }
    const cap = Math.min(this.capacity, cfg.max[density] ?? cfg.max.full);
    this.far2 = far * far;
    this.material.uniforms.uFar.value = far;
    const fog = this.fog;
    const cam = fog.camera;
    this.hasCam = !!cam;
    if (cam) _cam.setFromMatrixPosition(cam.matrixWorld);
    const alpha = fog.alpha;
    const sim = this.sim;
    const arena = sim.world.arena;
    // structures (fixed: no interpolation)
    const list = sim.steelfront?.list ?? [];
    const S = cfg.structure;
    for (let i = 0; i < list.length; i++) {
      const s = list[i];
      if (!s.alive) continue;
      const a = fog.structureAlpha(i);
      if (a <= 0 || !this.#near(s.x, s.z)) continue;
      this.#push(s.x, this.structTop[i], s.z, s.maxHp > 0 ? s.hp / s.maxHp : 1, this.structWidth[i], S.height, a,
        this.#teamColor(s.team));
    }
    // mechs (not the own one)
    const M = cfg.mech;
    const mechs = sim.mechs;
    for (let i = 0; i < mechs.length; i++) {
      const m = mechs[i];
      if (i === sim.playerIndex || !m.alive || m.offstage || m.arriving > 0) continue;
      const a = fog.mechAlpha(i);
      if (a <= 0) continue;
      const x = lerp(m.prevX, m.x, alpha), z = lerp(m.prevZ, m.z, alpha);
      if (!this.#near(x, z)) continue;
      const top = m.def.height > 0 ? m.def.height : m.def.aimY * M.topShare;
      const y = groundAt(arena, x, z) + lerp(m.prevAlt ?? 0, m.alt ?? 0, alpha) + top + M.lift;
      this.#push(x, y, z, m.maxHp > 0 ? m.hp / m.maxHp : 1, M.width, M.height, a, this.#teamColor(m.team));
    }
    // wave tanks
    const U = cfg.unit;
    const vs = sim.vehicles?.waves ? sim.vehicles.list : null;
    if (vs) {
      for (let i = 0; i < vs.length; i++) {
        const v = vs[i];
        if (!v.alive || v.offstage) continue;
        const a = fog.unitAlpha(i);
        if (a <= 0) continue;
        const x = lerp(v.prevX, v.x, alpha), z = lerp(v.prevZ, v.z, alpha);
        if (!this.#near(x, z)) continue;
        // def.height / aimY are already x waves.unitScale (C140 scaleWaveBody) - the drawn model's height
        const h = v.def.height > 0 ? v.def.height : v.def.aimY * M.topShare;
        this.#push(x, v.y + h + U.lift, z, v.maxHp > 0 ? v.hp / v.maxHp : 1, U.width, U.height, a, this.#teamColor(v.team));
      }
    }
    // jungle monsters (neutral; the fog of war does not cover them)
    const N = cfg.monster;
    const mons = sim.jungle ? sim.monsters?.list : null;
    if (mons) {
      for (let i = 0; i < mons.length; i++) {
        const m = mons[i];
        if (!m.active || !m.alive) continue;
        const x = lerp(m.prevX, m.x, alpha), z = lerp(m.prevZ, m.z, alpha);
        if (!this.#near(x, z)) continue;
        const y = groundAt(arena, x, z) + (m.y ?? 0) + m.height + N.lift;
        const w = Math.min(N.maxWidth, Math.max(N.width, m.radius * 2 * N.widthPerRadius));
        this.#push(x, y, z, m.maxHp > 0 ? m.hp / m.maxHp : 1, w, N.height, 1, this.monsterColor);
      }
    }
    this.#finish(cap);   // [C142 round 2] the nearest `cap` bars, whatever their kind
    this.geo.instanceCount = this.count;
    this.mesh.visible = this.count > 0;
    if (this.count > 0) {
      this.aPos.needsUpdate = true;
      this.aBar.needsUpdate = true;
      this.aColor.needsUpdate = true;
    }
  }

  dispose() {
    this.offSettings?.();   // [C142 round 2]
    this.offSettings = null;
    this.scene.remove(this.mesh);
    this.geo.dispose();
    this.material.dispose();
  }
}
