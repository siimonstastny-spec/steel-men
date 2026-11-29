// Steel Men – [K11-terrain] terrain shader: smooth painted type transitions + procedural detail (visual only).
// Extends the shared terrain MeshStandardMaterial ('ground', SceneSetup) through onBeforeCompile:
//  - albedo from 12 layers (base ground, 4 ASCII cell types, 4 A8 terrain types, 3 extra types) instead of vertex colours;
//    the masks (TerrainMasks) are blurred → rounded corners, the edge is moved by noise and the base group is
//    height-blended (ground grows into concrete joints / cracks), types are overlaid (dust settles in low spots);
//  - detail (TerrainTextures): grain, pebbles, blotches, scratches, slabs, cracks, tufts; macro variation against tiling;
//  - fake depth: bump from the composed height (screen-space derivatives), AO in cracks / joints / along walls,
//    per-layer roughness, optional crack glow (lava edge). Low graphics quality = no fine detail, no bump, no edge noise.
// Composes with MapEdgeFade and FogOfWar.patchMaterial (both assign onBeforeCompile): this patch wraps them from the
// outside and forwards their assignments, so all three run (this one first) and keep their shader tokens intact.
// Vertex colours of the terrain are left as Map.paintGround writes them (OreMineVisual collars read them).
import * as THREE from 'three';
import { TERRAIN_LOOK, MAPS, MAP, MAP_TERRAIN } from '../../config.js';
import { wrapShaderPatch, watchQuality, isHighQuality, GLSL_PERTURB, logTerrainTiming } from './ShaderChain.js';
import { getDetailTextures, disposeDetailTextures } from './TerrainTextures.js';
import { buildTerrainMasks, MASK_CHANNELS } from './TerrainMasks.js';

const STATE = 'terrainLook'; // material.userData key
const GROUND = 1 + MASK_CHANNELS.ascii;                    // height-blended group: base + ASCII cell layers
const LAYERS = GROUND + MASK_CHANNELS.types + MASK_CHANNELS.extra; // + overlay group

// ---------------------------------------------------------------- GLSL

const VERT_PARS = '\nvarying vec2 vTerrainXZ;';
const VERT_MAIN = '\nvTerrainXZ = (modelMatrix * vec4(transformed, 1.0)).xz;';

const FRAG_PARS = /* glsl */`
#define TRN_LAYERS ${LAYERS}
#define TRN_GROUND ${GROUND}
uniform sampler2D trnMaskA;
uniform sampler2D trnMaskB;
uniform sampler2D trnMaskC;
uniform sampler2D trnDetail1;
uniform sampler2D trnDetail2;
uniform vec2 trnMap;          // x = map size, y = half size
uniform vec4 trnScales;       // fine tile, coarse tile, edge noise tile, macro tile (units)
uniform vec4 trnEdge;         // noise, softness, height blend, blend depth
uniform vec4 trnMisc;         // macro strength, macro share of blotches, wall AO, bump strength
uniform vec2 trnBumpFade;     // view distance where the bump starts / ends fading
uniform vec4 trnScree;        // rgb = rock colour, a = strength of the scree at wall feet
uniform vec3 trnScreeRange;   // wall-proximity range of the scree (from, to), z = its bump depth
uniform vec3 trnColA[TRN_LAYERS];
uniform vec3 trnColB[TRN_LAYERS];
uniform vec3 trnColC[TRN_LAYERS];
uniform vec4 trnP1[TRN_LAYERS]; // blotch, grain, pebbles, scratches
uniform vec4 trnP2[TRN_LAYERS]; // slabs, slab tone, cracks, tufts
uniform vec4 trnP3[TRN_LAYERS]; // height, bump, roughness, settle
uniform vec4 trnGlow[TRN_LAYERS]; // rgb = crack glow, a = overlay opacity
varying vec2 vTerrainXZ;

float trnEdgeW(float w, float n) {
  float s = w + (n - 0.5) * trnEdge.x * 4.0 * w * (1.0 - w);
  return smoothstep(0.5 - trnEdge.y, 0.5 + trnEdge.y, s) * step(0.002, w);
}

void trnLayer(int i, vec4 d1, vec4 d2, float blot, out vec3 col, out float h, out float ao, out float crack) {
  vec4 p1 = trnP1[i];
  vec4 p2 = trnP2[i];
  float peb = d1.g * p1.z;
  float scr = d1.a * p1.w;
  float joint = d2.r * p2.x;
  float tuft = d2.a * p2.w;
  crack = d2.b * p2.z;
  h = trnP3[i].x + (d1.r - 0.5) * p1.y * 0.5 + peb * 0.5 + tuft * 0.7 - crack * 0.8 - joint * 0.7 - scr * 0.15;
  col = mix(trnColA[i], trnColB[i], clamp(blot * p1.x, 0.0, 1.0));
  col *= 1.0 + (d1.r - 0.5) * p1.y + (d2.g - 0.5) * p2.y + peb * 0.12;
  col = mix(col, trnColC[i], clamp(tuft * 1.4, 0.0, 1.0));
  col = mix(col, col * 1.35 + 0.02, scr);
  col *= 1.0 + peb * 0.22;
  // dark gaps between pebbles / tufts read as depth even without the bump
  ao = 1.0 - crack * 0.6 - joint * 0.5 - p1.z * 0.3 * (1.0 - d1.g) - p2.w * 0.18 * (1.0 - d2.a);
}
${GLSL_PERTURB}
`;

const FRAG_COLOR = /* glsl */`
vec2 trnUv = (vTerrainXZ + trnMap.y) / trnMap.x;
vec4 trnMA = texture2D(trnMaskA, trnUv);
vec4 trnMB = texture2D(trnMaskB, trnUv);
vec4 trnMC = texture2D(trnMaskC, trnUv);
vec4 trnD2 = texture2D(trnDetail2, (vTerrainXZ + trnMap.y) / trnScales.y);
#ifdef TERRAIN_HQ
vec4 trnD1 = texture2D(trnDetail1, vTerrainXZ / trnScales.x);
float trnEdgeN = texture2D(trnDetail1, vTerrainXZ / trnScales.z + 0.21).b;
float trnMacro = texture2D(trnDetail1, vTerrainXZ / trnScales.w + 0.37).b;
#else
vec4 trnD1 = vec4(0.5, 0.0, 0.5, 0.0);
float trnEdgeN = 0.5;
float trnMacro = 0.5;
#endif
float trnBlot = mix(trnD1.b, trnMacro, trnMisc.y);
// ground group (base + ASCII cell layers): height blend
float trnW[TRN_GROUND];
trnW[1] = trnEdgeW(trnMA.r, trnEdgeN);
trnW[2] = trnEdgeW(trnMA.g, trnEdgeN);
trnW[3] = trnEdgeW(trnMA.b, trnEdgeN);
trnW[4] = trnEdgeW(trnMA.a, trnEdgeN);
trnW[0] = max(0.0, 1.0 - trnW[1] - trnW[2] - trnW[3] - trnW[4]);
vec3 trnLc[TRN_GROUND];
float trnLh[TRN_GROUND];
float trnLao[TRN_GROUND];
float trnLcr[TRN_GROUND];
float trnScore[TRN_GROUND];
float trnMax = -10.0;
for (int i = 0; i < TRN_GROUND; i++) {
  trnScore[i] = -10.0;
  trnLc[i] = vec3(0.0); trnLh[i] = 0.0; trnLao[i] = 1.0; trnLcr[i] = 0.0;
  if (trnW[i] > 0.001) {
    vec3 lc; float lh; float lao; float lcr;
    trnLayer(i, trnD1, trnD2, trnBlot, lc, lh, lao, lcr);
    trnLc[i] = lc; trnLh[i] = lh; trnLao[i] = lao; trnLcr[i] = lcr;
    trnScore[i] = trnW[i] + trnLh[i] * trnEdge.z;
    trnMax = max(trnMax, trnScore[i]);
  }
}
vec3 trnCol = vec3(0.0);
float trnH = 0.0, trnAO = 0.0, trnRough = 0.0, trnBump = 0.0, trnSum = 0.0;
vec3 trnGlowOut = vec3(0.0);
for (int i = 0; i < TRN_GROUND; i++) {
  float b = trnW[i] > 0.001 ? max(trnScore[i] - trnMax + trnEdge.w, 0.0) : 0.0;
  if (b > 0.0) {
    trnCol += trnLc[i] * b; trnH += trnLh[i] * b; trnAO += trnLao[i] * b;
    trnRough += trnP3[i].z * b; trnBump += trnP3[i].y * b; trnGlowOut += trnGlow[i].rgb * trnLcr[i] * b;
    trnSum += b;
  }
}
trnSum = max(trnSum, 1e-4);
trnCol /= trnSum; trnH /= trnSum; trnAO /= trnSum; trnRough /= trnSum; trnBump /= trnSum; trnGlowOut /= trnSum;
// overlay group (terrain types): painted over, settling into low spots
float trnRaw[${MASK_CHANNELS.types + MASK_CHANNELS.extra}];
trnRaw[0] = trnMB.r; trnRaw[1] = trnMB.g; trnRaw[2] = trnMB.b; trnRaw[3] = trnMB.a;
trnRaw[4] = trnMC.r; trnRaw[5] = trnMC.g; trnRaw[6] = trnMC.b;
for (int k = 0; k < ${MASK_CHANNELS.types + MASK_CHANNELS.extra}; k++) {
  if (trnRaw[k] > 0.002) {
    int i = TRN_GROUND + k;
    vec3 lc; float lh; float lao; float lcr;
    trnLayer(i, trnD1, trnD2, trnBlot, lc, lh, lao, lcr);
    float o = trnEdgeW(trnRaw[k], trnEdgeN);
    o = clamp(o * (1.0 + trnP3[i].w * (0.5 - trnH) * 2.0), 0.0, 1.0) * trnGlow[i].a;
    trnCol = mix(trnCol, lc, o); trnH = mix(trnH, lh, o); trnAO = mix(trnAO, lao, o);
    trnRough = mix(trnRough, trnP3[i].z, o); trnBump = mix(trnBump, trnP3[i].y, o);
    trnGlowOut = mix(trnGlowOut, trnGlow[i].rgb * lcr, o);
  }
}
// scree at the foot of walls / rocks: rock-coloured gravel fading out from the wall
float trnSc = smoothstep(trnScreeRange.x, trnScreeRange.y, trnMC.a) * trnScree.a;
trnSc = clamp(trnSc * (0.45 + 0.9 * trnD1.g + (trnEdgeN - 0.5)), 0.0, 1.0);
trnCol = mix(trnCol, trnScree.rgb * (0.7 + 0.6 * trnD1.g), trnSc);
trnH = mix(trnH, 0.45 + trnD1.g * 0.5, trnSc);
trnRough = mix(trnRough, 1.0, trnSc);
trnBump = mix(trnBump, trnScreeRange.z, trnSc);
trnCol *= 1.0 + (trnMacro - 0.5) * trnMisc.x * 2.0;
trnAO *= 1.0 - trnMisc.z * smoothstep(0.0, 1.0, trnMC.a);
diffuseColor.rgb *= trnCol * trnAO;
float trnBumpH = trnH * trnBump * trnMisc.w;
`;

const FRAG_ROUGH = '\nroughnessFactor = trnRough;';
const FRAG_NORMAL = /* glsl */`
#ifdef TERRAIN_HQ
{
  vec2 trnDH = vec2(dFdx(trnBumpH), dFdy(trnBumpH));
  float trnFade = 1.0 - smoothstep(trnBumpFade.x, trnBumpFade.y, length(vViewPosition));
  normal = normalize(mix(normal, k11Perturb(-vViewPosition, normal, trnDH, faceDirection), trnFade));
}
#endif
`;
const FRAG_EMISSIVE = '\ntotalEmissiveRadiance += trnGlowOut;';

function patchShader(shader, state) {
  Object.assign(shader.uniforms, state.uniforms);
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', `#include <common>${VERT_PARS}`)
    .replace('#include <project_vertex>', `#include <project_vertex>${VERT_MAIN}`);
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', `#include <common>\n${state.hq ? '#define TERRAIN_HQ\n' : ''}${FRAG_PARS}`)
    .replace('#include <color_fragment>', FRAG_COLOR)
    .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>${FRAG_ROUGH}`)
    .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>${FRAG_NORMAL}`)
    .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>${FRAG_EMISSIVE}`);
}

// ---------------------------------------------------------------- state

function neutralTexture() {
  const tex = new THREE.DataTexture(new Uint8Array(4), 1, 1, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.needsUpdate = true;
  return tex;
}

function createUniforms() {
  const vec3s = () => Array.from({ length: LAYERS }, () => new THREE.Vector3());
  const vec4s = () => Array.from({ length: LAYERS }, () => new THREE.Vector4());
  return {
    trnMaskA: { value: null }, trnMaskB: { value: null }, trnMaskC: { value: null },
    trnDetail1: { value: null }, trnDetail2: { value: null },
    trnMap: { value: new THREE.Vector2(1, 0.5) },
    trnScales: { value: new THREE.Vector4(1, 1, 1, 1) },
    trnEdge: { value: new THREE.Vector4() },
    trnMisc: { value: new THREE.Vector4() },
    trnBumpFade: { value: new THREE.Vector2() },
    trnScree: { value: new THREE.Vector4() },
    trnScreeRange: { value: new THREE.Vector3() },
    trnColA: { value: vec3s() }, trnColB: { value: vec3s() }, trnColC: { value: vec3s() },
    trnP1: { value: vec4s() }, trnP2: { value: vec4s() }, trnP3: { value: vec4s() }, trnGlow: { value: vec4s() },
  };
}

/** Installs the outermost onBeforeCompile / customProgramCacheKey wrapper (once per material) */
function install(material) {
  const neutral = neutralTexture();
  const state = { uniforms: createUniforms(), hq: isHighQuality(), neutral, unsub: null, restore: null };
  state.uniforms.trnMaskA.value = state.uniforms.trnMaskB.value = state.uniforms.trnMaskC.value = neutral;
  state.restore = wrapShaderPatch(material, (shader) => patchShader(shader, state), () => `terrain${state.hq ? 'HQ' : 'LQ'}`);
  state.unsub = watchQuality(state.hq, (hq) => { state.hq = hq; material.needsUpdate = true; });
  material.userData[STATE] = state;
  return state;
}

// ---------------------------------------------------------------- layer data

const asColor = (hex, out) => out.set(hex);

/** Layer recipe: TERRAIN_LOOK.layers[name] with the planet style's overrides */
function recipe(name, style) {
  return { ...TERRAIN_LOOK.layerDefaults, ...(TERRAIN_LOOK.layers[name] ?? {}), ...(style?.[name] ?? {}) };
}

function setLayer(u, i, r, baseHex) {
  const a = new THREE.Color(r.color ?? baseHex);
  const b = a.clone().multiplyScalar(r.shadeB);
  if (r.tintB != null) b.lerp(asColor(r.tintB, new THREE.Color()), r.tintBMix);
  const c = a.clone().multiplyScalar(r.shadeC);
  if (r.tintC != null) c.lerp(asColor(r.tintC, new THREE.Color()), r.tintCMix);
  u.trnColA.value[i].set(a.r, a.g, a.b);
  u.trnColB.value[i].set(b.r, b.g, b.b);
  u.trnColC.value[i].set(c.r, c.g, c.b);
  u.trnP1.value[i].set(r.blotch, r.grain, r.pebbles, r.scratches);
  u.trnP2.value[i].set(r.slabs, r.slabTone, r.cracks, r.tufts);
  u.trnP3.value[i].set(r.height, r.bump, r.rough, r.settle);
  const g = new THREE.Color(r.glow ?? 0x000000).multiplyScalar(r.glowIntensity);
  u.trnGlow.value[i].set(g.r, g.g, g.b, r.opacity);
}

function clearLayer(u, i) {
  u.trnP1.value[i].set(0, 0, 0, 0);
  u.trnP2.value[i].set(0, 0, 0, 0);
  u.trnP3.value[i].set(0, 0, 1, 0);
  u.trnGlow.value[i].set(0, 0, 0, 0);
}

function applyLayers(u, map) {
  const ch = TERRAIN_LOOK.channels;
  const style = TERRAIN_LOOK.styles[TERRAIN_LOOK.planetStyle[map.planetId] ?? TERRAIN_LOOK.defaultStyle] ?? null;
  const palette = map.planet?.colors ?? MAPS.ascii.colors;
  const baseHex = map.ascii ? palette[TERRAIN_LOOK.baseLayer] : ({ ...MAP.terrain, ...(map.terrain ?? {}) }).color;
  const base = new THREE.Color(baseHex);
  setLayer(u, 0, recipe(TERRAIN_LOOK.baseLayer, style), baseHex);
  for (let k = 0; k < MASK_CHANNELS.ascii; k++) {
    const name = ch.ascii[k];
    if (name) setLayer(u, 1 + k, recipe(name, style), palette[name] ?? baseHex); else clearLayer(u, 1 + k);
  }
  const typeHex = (name) => {
    const hex = MAP_TERRAIN.colors[name];
    return hex == null ? baseHex : base.clone().lerp(new THREE.Color(hex), TERRAIN_LOOK.typeTint).getHex();
  };
  const overlay = [...Array.from({ length: MASK_CHANNELS.types }, (_, k) => ch.types[k]),
    ...Array.from({ length: MASK_CHANNELS.extra }, (_, k) => ch.extra[k])];
  overlay.forEach((name, k) => {
    if (name) setLayer(u, GROUND + k, recipe(name, style), typeHex(name)); else clearLayer(u, GROUND + k);
  });
}

// ---------------------------------------------------------------- API

/**
 * Applies the terrain look of `map` to the shared terrain material (call on every map build, after applyMapEdgeFade):
 * builds the map's masks, sets the layer uniforms from the planet palette + style, and patches the shader once.
 * Load-time work only (no per-frame cost on the CPU).
 * @param {THREE.MeshStandardMaterial} material  the 'ground' material
 * @param {import('../../game/Map.js').GameMap} map
 * @returns {{ dispose(): void } | null}  handle that frees this map's masks (Map.dispose); null when disabled
 */
export function applyTerrainLook(material, map) {
  if (!material || !TERRAIN_LOOK.enabled) return null;
  const state = material.userData[STATE] ?? install(material);
  const u = state.uniforms;
  const look = TERRAIN_LOOK;
  const cellSize = map.ascii ? map.ascii.cellSize : map.terrainTypes?.cellSize ?? look.detail.coarseScaleFallback;
  const t0 = logTerrainTiming();
  const detail = getDetailTextures(look.detail);
  logTerrainTiming('detail textures (cached after the first map)', t0);
  u.trnDetail1.value = detail.d1;
  u.trnDetail2.value = detail.d2;
  u.trnMap.value.set(map.size, map.half);
  u.trnScales.value.set(look.detail.fineScale, cellSize * look.detail.coarseCells, look.edge.scale, look.detail.macroScale);
  u.trnEdge.value.set(look.edge.noise, look.edge.softness, look.edge.heightBlend, look.edge.depth);
  u.trnMisc.value.set(look.detail.macroStrength, look.detail.macroBlotch, look.wallAo, look.bump.strength);
  u.trnBumpFade.value.set(look.bump.fadeNear, look.bump.fadeFar);
  const rock = new THREE.Color(map.planet?.ridge ?? MAP.ridge.color);
  u.trnScree.value.set(rock.r, rock.g, rock.b, look.scree.strength);
  u.trnScreeRange.value.set(look.scree.from, look.scree.to, look.scree.bump);
  applyLayers(u, map);
  const t2 = logTerrainTiming();
  const masks = buildTerrainMasks(map, look);
  logTerrainTiming('terrain masks', t2);
  u.trnMaskA.value = masks.a ?? state.neutral;
  u.trnMaskB.value = masks.b ?? state.neutral;
  u.trnMaskC.value = masks.c ?? state.neutral;
  return {
    dispose() {
      for (const key of ['a', 'b', 'c']) {
        const tex = masks[key];
        if (!tex) continue;
        const uni = u[`trnMask${key.toUpperCase()}`];
        if (uni.value === tex) uni.value = state.neutral;
        tex.dispose();
      }
    },
  };
}

/**
 * Removes the terrain look from the material completely (shader patch, quality listener, detail + neutral textures).
 * Not needed during a session (the terrain material lives as long as the page); for tests / teardown.
 */
export function disposeTerrainLook(material) {
  const state = material?.userData[STATE];
  if (!state) return;
  state.unsub?.();
  state.restore();
  state.neutral.dispose();
  disposeDetailTextures();
  delete material.userData[STATE];
  material.needsUpdate = true;
}
