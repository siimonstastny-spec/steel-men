// STEEL MEN: Crew - water around a round island (block C106, Monster Hunter map Isle; docs/notes/c106-isle.md).
// ONE ring mesh from the beach to the horizon with ONE ShaderMaterial (no texture, no light: colours by the distance from
// the arena centre), transparent over the ground so the bottom shows through the shallows; fog like the rest of the map.
// Visual only: the simulation knows the same radii (arena.water, src/sim/barriers.js) and nothing of this.
//
//   const water = new WaterView({ water: arena.water, sunDir: look.sunDir, tier: mapGraphics().water });
//   scene.add(water.mesh);  ...  water.dispose();
//
// Detail tier (GRAPHICS.map.water, read once when the map is built): 0 = flat colour bands + a slow tone ripple + pulsing
// foam lines; 1 = + ripple normals with the sun glint; 2 = + vertex swell and broken foam. The time uniform is set in
// onBeforeRender from the page clock (view only), so no per-frame update() call is needed. Constants: MAP_WATER.
// Every small pattern is a sum of MAP_WATER.waves (off-axis directions) and fades out with the camera distance
// (detailFade), on every tier - QA C106 saw a grid of white dashes from high up with the old x * z sine products.
import * as THREE from 'three';
import { MAP_WATER } from '../config.js';

const MS_PER_S = 1000;

const VERTEX = /* glsl */ `
uniform float wTime;
uniform float wShore;
uniform float wSwellH;
uniform float wSwellK;
uniform float wSwellSpeed;
varying vec3 vWorld;
#include <fog_pars_vertex>
void main() {
  vec3 p = position;
#ifdef W_SWELL
  float sw = smoothstep(wShore, wShore + 8.0, length(p.xz));
  p.y += wSwellH * sw * 0.5 * (sin(p.x * wSwellK + wTime * wSwellSpeed) + sin(p.z * wSwellK * 0.8 - wTime * wSwellSpeed * 1.3));
#endif
  vec4 wp = modelMatrix * vec4(p, 1.0);
  vWorld = wp.xyz;
  vec4 mvPosition = viewMatrix * wp;
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}
`;

// no backticks in the GLSL below (they would end the JS template, docs/maps/GUIDE.md ch. 7)
const FRAGMENT = /* glsl */ `
uniform vec3 cSand;
uniform vec3 cWet;
uniform vec3 cShallow;
uniform vec3 cDeep;
uniform vec3 cFar;
uniform vec3 cFoam;
uniform vec3 cGlint;
uniform float wTime;
uniform float wInner;
uniform float wShore;
uniform float wDeep;
uniform float wBeachFade;
uniform float wDeepBlend;
uniform float wFarBlend;
uniform float wOpaque;
uniform vec4 wAlpha;
uniform vec4 wFoam;
uniform float wFoamPulseSpeed;
uniform vec3 wRipple;
uniform vec3 wNormal;
uniform vec2 wGlint;
uniform vec3 wFoamNoise;
uniform vec3 wSunDir;
uniform vec4 wWaves[W_WAVE_COUNT];   // dir.x, dir.z, scale x, speed x (MAP_WATER.waves)
uniform float wWaveAmp[W_WAVE_COUNT];
uniform vec2 wDetailFade;            // near, far (m from the camera)
varying vec3 vWorld;
#include <fog_pars_fragment>
float band(float r, float c, float w) { return 1.0 - smoothstep(0.0, w, abs(r - c)); }
// sum of directional waves at p (base wave number k, phase time tt): x = height (-1..1), yz = slope / k
vec3 waves(vec2 p, float k, float tt) {
  vec3 s = vec3(0.0);
  for (int i = 0; i < W_WAVE_COUNT; i++) {
    vec4 w = wWaves[i];
    float ph = dot(w.xy, p) * k * w.z + tt * w.w;
    s.x += wWaveAmp[i] * sin(ph);
    s.yz += wWaveAmp[i] * w.z * cos(ph) * w.xy;
  }
  return s;
}
void main() {
  // small detail fades out with the camera distance (no tiling from high up, no glint aliasing)
  float detail = 1.0 - smoothstep(wDetailFade.x, wDetailFade.y, distance(cameraPosition, vWorld));
  float r = length(vWorld.xz);
  // wet sand slope of the beach (fades in from the ring's inner edge into the island's ground)
  vec3 col = mix(cSand, cWet, smoothstep(wInner, wShore, r));
  float a = wAlpha.x * smoothstep(wInner, wInner + wBeachFade, r);
  // water: shallow -> deep across the deep edge, darker far out, opaque beyond the ground's end
  float deepT = smoothstep(wDeep - wDeepBlend * 0.5, wDeep + wDeepBlend * 0.5, r);
  vec3 wc = mix(cShallow, cDeep, deepT);
  wc = mix(wc, cFar, clamp((r - wDeep) / wFarBlend, 0.0, 1.0));
  float wa = mix(wAlpha.y, wAlpha.z, deepT);
  wa = mix(wa, wAlpha.w, smoothstep(wDeep, wDeep + wOpaque, r));
  float rip = waves(vWorld.xz, wRipple.x, wTime * wRipple.y).x;
  wc *= 1.0 + wRipple.z * rip * detail;
#ifdef W_NORMALS
  // (the offset only shifts the normals' phases against the tone ripple's; any value)
  vec2 g = waves(vWorld.xz + vec2(31.0, -17.0), wNormal.x, wTime * wNormal.y).yz * (wNormal.z * detail);
  vec3 n = normalize(vec3(-g.x, 1.0, -g.y));
  vec3 h = normalize(normalize(cameraPosition - vWorld) + wSunDir);
  float spec = pow(max(dot(n, h), 0.0), wGlint.x) * wGlint.y;
  wc += cGlint * spec;
  wa = min(1.0, wa + spec);
#endif
  // foam lines: the shore (pulsing); the deep edge only with W_DEEP_FOAM ([C134]: none - the deep water is not marked)
  float pulse = 1.0 + wFoam.w * sin(wTime * wFoamPulseSpeed);
  float foam = band(r, wShore, wFoam.x * pulse);
#ifdef W_DEEP_FOAM
  foam = max(foam, band(r, wDeep, wFoam.y));
#endif
#ifdef W_FOAM_NOISE
  float fn = waves(vWorld.xz, wFoamNoise.x, wTime * wFoamNoise.y).x * detail;
  foam *= smoothstep(wFoamNoise.z - 0.3, wFoamNoise.z + 0.3, fn * 0.5 + 0.8);
#endif
  foam *= wFoam.z;
  wc = mix(wc, cFoam, foam);
  wa = max(wa, foam);
  float water = step(wShore, r);
  gl_FragColor = vec4(mix(col, wc, water), mix(a, wa, water));
  #include <colorspace_fragment>
  #include <fog_fragment>
}
`;

/** Sorted, de-duplicated vertex circle radii of the ring (m), clamped into [inner, outer] */
function ringRadii(water, cfg) {
  const inner = water.shoreRadius - cfg.beach;
  const list = [inner];
  for (const d of cfg.shoreRings) list.push(water.shoreRadius + d);
  for (const d of cfg.deepRings) list.push(water.deepRadius + d);
  for (const r of cfg.farRings) list.push(r);
  list.push(cfg.outerRadius);
  return [...new Set(list.filter((r) => r >= inner && r <= cfg.outerRadius))].sort((p, q) => p - q);
}

/** Ring geometry: circles of `radii` x `segments`; y rises from beachLift (inner circle) to level at the shore */
function ringGeometry(radii, segments, water, cfg) {
  const inner = radii[0];
  const pos = new Float32Array(radii.length * segments * 3);
  let k = 0;
  for (const r of radii) {
    const u = water.shoreRadius > inner ? Math.min(1, (r - inner) / (water.shoreRadius - inner)) : 1;
    const y = cfg.beachLift + (cfg.level - cfg.beachLift) * u;
    for (let s = 0; s < segments; s++) {
      const a = (s / segments) * Math.PI * 2;
      pos[k++] = Math.cos(a) * r; pos[k++] = y; pos[k++] = Math.sin(a) * r;
    }
  }
  const index = [];
  for (let i = 0; i + 1 < radii.length; i++) {
    for (let s = 0; s < segments; s++) {
      const a = i * segments + s, b = i * segments + ((s + 1) % segments);
      const c = a + segments, d = b + segments;
      // counter-clockwise seen from above (+y): with x = cos, z = sin the angle grows clockwise on screen from above,
      // so inner a -> next b -> outer c (QA C106: a, c, b faced down and FrontSide culled the whole ring)
      index.push(a, b, c, b, d, c);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setIndex(index);
  g.computeBoundingSphere();
  return g;
}

export class WaterView {
  /**
   * @param {object} opts
   * @param {{ shoreRadius: number, deepRadius: number }} opts.water  arena data `water` (m)
   * @param {{ x: number, y: number, z: number }} opts.sunDir  direction towards the sun (map look)
   * @param {number} opts.tier  detail tier 0..2 (GRAPHICS.map.water)
   * @param {object} [opts.cfg]  MAP_WATER
   */
  constructor({ water, sunDir, tier, cfg = MAP_WATER }) {
    const t = Math.max(0, Math.min(cfg.angularSegments.length - 1, Math.round(Number.isFinite(tier) ? tier : 0)));
    this.tier = t;
    this.radii = ringRadii(water, cfg);
    this.geometry = ringGeometry(this.radii, cfg.angularSegments[t], water, cfg);
    const C = cfg.colors, A = cfg.alpha, F = cfg.foam;
    const defines = { W_WAVE_COUNT: cfg.waves.length };
    if (F.deepWidth > 0) defines.W_DEEP_FOAM = '';   // [C134] 0 = no foam line at the deep edge
    if (t >= 1) defines.W_NORMALS = '';
    if (t >= 2) { defines.W_SWELL = ''; defines.W_FOAM_NOISE = ''; }
    this.material = new THREE.ShaderMaterial({
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      defines,
      transparent: true,
      depthWrite: false,
      fog: true,
      uniforms: {
        ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog),
        cSand: { value: new THREE.Color(C.sand) },
        cWet: { value: new THREE.Color(C.wetSand) },
        cShallow: { value: new THREE.Color(C.shallow) },
        cDeep: { value: new THREE.Color(C.deep) },
        cFar: { value: new THREE.Color(C.far) },
        cFoam: { value: new THREE.Color(C.foam) },
        cGlint: { value: new THREE.Color(C.glint) },
        wTime: { value: 0 },
        wInner: { value: this.radii[0] },
        wShore: { value: water.shoreRadius },
        // [C134] the colour change centred on the middle of the irregular edge's band (deepRadius .. + deepShape.extra) and
        // spread over MAP_WATER.deepBlend: the look no longer shows where the mechs must stop
        wDeep: { value: water.deepRadius + (Number.isFinite(water.deepShape?.extra) ? water.deepShape.extra : 0) / 2 },
        wBeachFade: { value: cfg.beachFade },
        wDeepBlend: { value: cfg.deepBlend },
        wFarBlend: { value: cfg.farBlend },
        wOpaque: { value: cfg.opaqueFrom },
        wAlpha: { value: new THREE.Vector4(A.beach, A.shallow, A.deep, A.far) },
        wFoam: { value: new THREE.Vector4(F.shoreWidth, F.deepWidth, F.strength, F.pulse) },
        wFoamPulseSpeed: { value: F.pulseSpeed },
        wRipple: { value: new THREE.Vector3(cfg.ripple.scale, cfg.ripple.speed, cfg.ripple.tone) },
        wNormal: { value: new THREE.Vector3(cfg.normal.scale, cfg.normal.speed, cfg.normal.strength) },
        wGlint: { value: new THREE.Vector2(cfg.glint.power, cfg.glint.strength) },
        wFoamNoise: { value: new THREE.Vector3(cfg.foamNoise.scale, cfg.foamNoise.speed, cfg.foamNoise.cut) },
        wSunDir: { value: new THREE.Vector3(sunDir?.x ?? 0, sunDir?.y ?? 1, sunDir?.z ?? 0).normalize() },
        wWaves: { value: cfg.waves.map((w) => {
          const rad = THREE.MathUtils.degToRad(w.angle);
          return new THREE.Vector4(Math.cos(rad), Math.sin(rad), w.scale, w.speed);
        }) },
        wWaveAmp: { value: cfg.waves.map((w) => w.amp) },
        wDetailFade: { value: new THREE.Vector2(cfg.detailFade.near, cfg.detailFade.far) },
        wSwellH: { value: cfg.swell.height },
        wSwellK: { value: (Math.PI * 2) / cfg.swell.length },
        wSwellSpeed: { value: cfg.swell.speed },
      },
    });
    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.name = 'water';
    this.mesh.renderOrder = cfg.renderOrder;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.updateMatrix();
    const time = this.material.uniforms.wTime;
    this.mesh.onBeforeRender = () => { time.value = performance.now() / MS_PER_S; };
  }

  /** Triangles of the ring (performance notes) */
  get triangles() { return this.geometry.index ? this.geometry.index.count / 3 : 0; }

  dispose() {
    this.mesh.onBeforeRender = () => {};
    this.mesh.removeFromParent();
    this.geometry.dispose();
    this.material.dispose();
  }
}
