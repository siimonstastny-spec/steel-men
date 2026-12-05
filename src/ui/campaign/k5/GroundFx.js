// Steel Men – ground overlay of the K5 mechanics: furnace glow (lit ground outside the shade zones, pulsing in the burn phase)
// and the advancing front (lava / hot ground behind the front line, glowing edge), on top of a permanent "light" base while a
// furnace mechanic runs (setAmbient): shade zones cool and dark like night, the lit ground warm (fake lighting, no extra lights).
// setShadeGlow pulses the shade blue (cutscene demo). ONE mesh for the whole map with ONE shared shader material; everything
// else is a uniform. Built lazily (first time a ground effect is needed), height samples are taken once. The overlay follows
// the fog of war (world.fog texture, like the terrain). Visual only: never reads or changes anything but the numbers it is given.
import * as THREE from 'three';
import { uiConst } from './shared.js';

const MAX_SHADE = 16;                                   // shade rects the shader knows (extra ones are dropped)
const GRID_CELL = uiConst('groundGridCell', 8);         // world units per overlay vertex row (heights sampled once)
const GRID_MAX_SEGMENTS = 160;                          // cap of the grid per edge
const LIFT = uiConst('groundLift', 0.35);               // units above the terrain
const SHADE_EDGE = uiConst('shadeEdge', 3);             // soft edge of a shade zone (units)
const FRONT_EDGE = uiConst('frontEdge', 7);             // soft edge / glow width of the front line (units)
const SUN_ALPHA = uiConst('sunAlpha', 0.34);
const LAVA_ALPHA = uiConst('lavaAlpha', 0.78);
const SUN_COLOR = uiConst('sunColor', 0xff7a1e);
const LAVA_COLOR = uiConst('lavaColor', 0x8c1a05);
const LAVA_HOT = uiConst('lavaHotColor', 0xffb43c);
const NIGHT_COLOR = uiConst('shadeNightColor', 0x0b1f4a);  // permanent tint of the shade zones (cool, dark)
const NIGHT_ALPHA = uiConst('shadeNightAlpha', 0.4);
const DAY_COLOR = uiConst('shadeDayColor', 0xffc27a);      // permanent tint of the lit ground (warm, light)
const DAY_ALPHA = uiConst('shadeDayAlpha', 0.12);
const GLOW_COLOR = uiConst('shadeGlowColor', 0x4fa8ff);    // demo highlight of the shade
const GLOW_ALPHA = uiConst('shadeGlowAlpha', 0.3);         // extra opacity at the pulse peak

const VERT = `
varying vec2 vXZ;
#ifdef USE_FOG_MAP
uniform float fogMapSize;
varying vec2 vFogMapUv;
#endif
void main() {
  vXZ = position.xz;
  #ifdef USE_FOG_MAP
  vFogMapUv = position.xz / fogMapSize + 0.5;   // the mesh sits at the origin unrotated: position.xz = world xz
  #endif
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

const FRAG = `
precision highp float;
uniform float uTime;
uniform float uSun;       // 0..1 strength of the furnace glow
uniform float uPulse;     // 0..1 pulse phase
uniform float uFrontOn;   // 0 / 1
uniform float uFrontPos;  // world coordinate of the front line on its axis
uniform float uFrontDir;  // +1 / -1 direction of advance (burnt side = behind the line)
uniform float uFrontGlow;
uniform vec2 uFrontAxis;  // (1,0) = x, (0,1) = z
uniform vec4 uShade[MAX_SHADE]; // x0, z0, x1, z1
uniform int uShadeN;
uniform vec4 uFrontShade[MAX_SHADE]; // zones that protect against the front (no lava there)
uniform int uFrontShadeN;
uniform vec3 uSunColor;
uniform vec3 uLavaColor;
uniform vec3 uLavaHot;
uniform float uSunAlpha;
uniform float uLavaAlpha;
uniform float uShadeEdge;
uniform float uFrontEdge;
uniform float uAmbient;   // 0..1 strength of the permanent night / day tint
uniform float uShadeGlow; // 0..1 demo highlight of the shade
uniform vec3 uNightColor;
uniform vec3 uDayColor;
uniform vec3 uGlowColor;
uniform float uNightAlpha;
uniform float uDayAlpha;
uniform float uGlowAlpha;
varying vec2 vXZ;
#ifdef USE_FOG_MAP
uniform sampler2D fogMap;
varying vec2 vFogMapUv;
#endif

float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
}
float shadeMask(vec2 p) {
  float m = 0.0;
  for (int i = 0; i < MAX_SHADE; i++) {
    if (i >= uShadeN) break;
    vec4 r = uShade[i];
    vec2 d = min(p - r.xy, r.zw - p);
    m = max(m, clamp(min(d.x, d.y) / uShadeEdge + 0.5, 0.0, 1.0));
  }
  return m;
}
float frontShadeMask(vec2 p) {
  float m = 0.0;
  for (int i = 0; i < MAX_SHADE; i++) {
    if (i >= uFrontShadeN) break;
    vec4 r = uFrontShade[i];
    vec2 d = min(p - r.xy, r.zw - p);
    m = max(m, clamp(min(d.x, d.y) / uShadeEdge + 0.5, 0.0, 1.0));
  }
  return m;
}
void main() {
  float shade = shadeMask(vXZ);
  float lit = 1.0 - shade;
  // permanent light: night in the shade, warm day on the lit ground; the demo glow pulses the shade blue
  float glow = uShadeGlow * (0.5 + 0.5 * uPulse);
  float aN = uAmbient * shade * min(1.0, uNightAlpha + glow * uGlowAlpha);
  float aD = uAmbient * lit * uDayAlpha;
  float a0 = aN + aD;
  vec3 c0 = a0 > 0.0 ? (mix(uNightColor, uGlowColor, glow) * aN + uDayColor * aD) / a0 : vec3(0.0);
  // furnace glow on the lit ground
  float shimmer = 0.78 + 0.22 * sin(vXZ.x * 0.09 + uTime * 1.6) * sin(vXZ.y * 0.11 - uTime * 1.2) + 0.12 * (vnoise(vXZ * 0.05 + uTime * 0.2) - 0.5);
  float a1 = uSun * lit * uSunAlpha * shimmer * (0.65 + 0.35 * uPulse);
  // front: hot ground behind the line, glowing edge on both sides
  float behind = uFrontDir * (uFrontPos - dot(vXZ, uFrontAxis));
  float safe = uFrontOn > 0.5 ? frontShadeMask(vXZ) : 0.0;   // protected zones stay free of lava
  float inside = uFrontOn * smoothstep(0.0, uFrontEdge, behind) * (1.0 - safe);
  float cracks = smoothstep(0.52, 0.8, vnoise(vXZ * 0.22 + vec2(0.0, uTime * 0.05)));
  vec3 lava = mix(uLavaColor, uLavaHot, cracks * (0.45 + 0.55 * uPulse));
  float width = behind < 0.0 ? uFrontEdge * 0.7 : uFrontEdge * 1.6;
  float edge = uFrontOn * uFrontGlow * exp(-abs(behind) / width) * (0.75 + 0.25 * uPulse) * (1.0 - safe);
  float a2 = max(inside * uLavaAlpha, edge * 0.9);
  vec3 c2 = mix(lava, uLavaHot, clamp(edge, 0.0, 1.0));
  // composite: base light, furnace glow over it, front over both ("over" operator, straight alpha)
  float a01 = a1 + a0 * (1.0 - a1);
  vec3 c01 = a01 > 0.0 ? (uSunColor * a1 + c0 * a0 * (1.0 - a1)) / a01 : vec3(0.0);
  float a = a2 + a01 * (1.0 - a2);
  if (a < 0.004) discard;
  vec3 rgb = (c2 * a2 + c01 * a01 * (1.0 - a2)) / a;
  #ifdef USE_FOG_MAP
  rgb *= texture2D(fogMap, vFogMapUv).r;   // like the terrain: black where unexplored, dim in the shroud
  #endif
  gl_FragColor = vec4(rgb, a);
  #include <colorspace_fragment>
}`;

export class GroundFx {
  /** @param {{ scene: THREE.Scene, world: { map?: { size?: number }, heightAt?: (x:number,z:number)=>number } }} opts */
  constructor({ scene, world }) {
    this.scene = scene;
    this.world = world;
    this.mesh = null;
    this.geometry = null;
    this.material = null;
    this.uniforms = null;
    this.sunOn = false;
    this.frontOn = false;
    this.ambientOn = false;
  }

  #build() {
    const size = this.world?.map?.size ?? 600;
    const seg = Math.max(8, Math.min(GRID_MAX_SEGMENTS, Math.ceil(size / GRID_CELL)));
    const geo = new THREE.PlaneGeometry(size, size, seg, seg);
    geo.rotateX(-Math.PI / 2);
    const pos = geo.attributes.position;
    const heightAt = this.world?.heightAt;
    for (let i = 0; i < pos.count; i++) {
      const h = typeof heightAt === 'function' ? heightAt.call(this.world, pos.getX(i), pos.getZ(i)) : 0;
      pos.setY(i, (Number.isFinite(h) ? h : 0) + LIFT);
    }
    pos.needsUpdate = true;
    const u = {
      uTime: { value: 0 }, uSun: { value: 0 }, uPulse: { value: 0 },
      uFrontOn: { value: 0 }, uFrontPos: { value: 0 }, uFrontDir: { value: 1 }, uFrontGlow: { value: 1 },
      uFrontAxis: { value: new THREE.Vector2(1, 0) },
      uShade: { value: Array.from({ length: MAX_SHADE }, () => new THREE.Vector4()) }, uShadeN: { value: 0 },
      uFrontShade: { value: Array.from({ length: MAX_SHADE }, () => new THREE.Vector4()) }, uFrontShadeN: { value: 0 },
      uSunColor: { value: new THREE.Color(SUN_COLOR) }, uLavaColor: { value: new THREE.Color(LAVA_COLOR) },
      uLavaHot: { value: new THREE.Color(LAVA_HOT) },
      uSunAlpha: { value: SUN_ALPHA }, uLavaAlpha: { value: LAVA_ALPHA },
      uShadeEdge: { value: SHADE_EDGE }, uFrontEdge: { value: FRONT_EDGE },
      uAmbient: { value: 0 }, uShadeGlow: { value: 0 },
      uNightColor: { value: new THREE.Color(NIGHT_COLOR) }, uDayColor: { value: new THREE.Color(DAY_COLOR) },
      uGlowColor: { value: new THREE.Color(GLOW_COLOR) },
      uNightAlpha: { value: NIGHT_ALPHA }, uDayAlpha: { value: DAY_ALPHA }, uGlowAlpha: { value: GLOW_ALPHA },
    };
    const defines = { MAX_SHADE };
    const fogU = this.world?.fog?.uniforms;  // shared uniform objects: the fog texture updates reach this material too
    if (fogU?.fogMap && fogU?.fogMapSize) { u.fogMap = fogU.fogMap; u.fogMapSize = fogU.fogMapSize; defines.USE_FOG_MAP = 1; }
    const mat = new THREE.ShaderMaterial({
      uniforms: u, vertexShader: VERT, fragmentShader: FRAG, defines,
      transparent: true, depthWrite: false, fog: false,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = 'k5GroundFx';
    mesh.frustumCulled = false;
    mesh.matrixAutoUpdate = false;
    mesh.renderOrder = 1;
    mesh.raycast = () => {};       // never picked (selection / placement rays)
    mesh.visible = false;
    this.scene.add(mesh);
    this.geometry = geo; this.material = mat; this.mesh = mesh; this.uniforms = u;
  }

  /** Permanent night / day tint 0..1 (0 switches the base layer off) */
  setAmbient(strength) {
    this.ambientOn = strength > 0.004;
    if (!this.ambientOn && !this.uniforms) return;
    if (!this.uniforms) this.#build();
    this.uniforms.uAmbient.value = strength;
    this.#updateVisible();
  }

  /** Demo highlight of the shade zones 0..1 (pulses with setPulse) */
  setShadeGlow(strength) {
    if (this.uniforms) this.uniforms.uShadeGlow.value = strength;
  }

  /** Furnace glow strength 0..1 (0 switches the sun layer off) */
  setSun(strength) {
    this.sunOn = strength > 0.004;
    if (!this.sunOn && !this.uniforms) return;
    if (!this.uniforms) this.#build();
    this.uniforms.uSun.value = strength;
    this.#updateVisible();
  }

  /** Pulse 0..1 shared by the furnace glow and the front edge */
  setPulse(pulse) {
    if (this.uniforms) this.uniforms.uPulse.value = pulse;
  }

  /** Shade zones from world rects; `rects` = array of { x0, z0, x1, z1 } (read, not kept) */
  setShade(rects, count) {
    if (!this.uniforms) { if (count <= 0) return; this.#build(); }
    const n = Math.min(count, MAX_SHADE);
    const list = this.uniforms.uShade.value;
    for (let i = 0; i < n; i++) { const r = rects[i]; list[i].set(r.x0, r.z0, r.x1, r.z1); }
    this.uniforms.uShadeN.value = n;
  }

  /** Zones that protect against the front (no lava drawn there); `rects` = array of { x0, z0, x1, z1 } (read, not kept) */
  setFrontShade(rects, count) {
    if (!this.uniforms) { if (count <= 0) return; this.#build(); }
    const n = Math.min(count, MAX_SHADE);
    const list = this.uniforms.uFrontShade.value;
    for (let i = 0; i < n; i++) { const r = rects[i]; list[i].set(r.x0, r.z0, r.x1, r.z1); }
    this.uniforms.uFrontShadeN.value = n;
  }

  /** Front: on, axis 'x' | 'z', dir ±1, pos = line coordinate, glow 0..1 (strength of the edge) */
  setFront(on, axis, dir, pos, glow) {
    this.frontOn = !!on;
    if (!this.frontOn && !this.uniforms) return;
    if (!this.uniforms) this.#build();
    const u = this.uniforms;
    u.uFrontOn.value = this.frontOn ? 1 : 0;
    if (this.frontOn) {
      if (axis === 'z') u.uFrontAxis.value.set(0, 1); else u.uFrontAxis.value.set(1, 0);
      u.uFrontDir.value = dir < 0 ? -1 : 1;
      u.uFrontPos.value = pos;
      u.uFrontGlow.value = glow;
    }
    this.#updateVisible();
  }

  update(time) {
    if (this.uniforms) this.uniforms.uTime.value = time;
  }

  #updateVisible() {
    if (this.mesh) this.mesh.visible = this.sunOn || this.frontOn || this.ambientOn;
  }

  dispose() {
    if (this.mesh) this.scene.remove(this.mesh);
    this.geometry?.dispose();
    this.material?.dispose();
    this.mesh = this.geometry = this.material = this.uniforms = null;
    this.scene = this.world = null;
  }
}
