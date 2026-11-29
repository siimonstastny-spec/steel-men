// Steel Men – [K11-terrain] natural rock material for walls / rocks / rubble (visual only).
// MeshStandardMaterial + shader patch: triplanar detail (the terrain's procedural detail textures), rock layers (strata
// tone + grooves warped by noise), cracks, blotches, macro variation; up-facing surfaces and the foot (rockFoot attribute
// of RockGeometry) take the ground colour, so the rock grows out of the terrain; bump from the composed height (HQ only).
// Colour = planet ridge colour (MAP_PLANETS[p].ridge / MAP.ridge.color). Use: createRockMaterial(map), then
// applyMapEdgeFade, then patchRockMaterial (outermost wrapper, the fog of war assignment is forwarded – see ShaderChain).
import * as THREE from 'three';
import { ROCK_LOOK, TERRAIN_LOOK, MAP, MAPS } from '../../config.js';
import { getDetailTextures } from './TerrainTextures.js';
import { wrapShaderPatch, watchQuality, isHighQuality, GLSL_PERTURB } from './ShaderChain.js';

const VERT_PARS = '\nattribute float rockFoot;\nvarying vec3 vRockW;\nvarying vec3 vRockN;\nvarying float vRockFoot;';
const VERT_MAIN = '\nvRockW = (modelMatrix * vec4(transformed, 1.0)).xyz;\nvRockN = normalize(mat3(modelMatrix) * objectNormal);\nvRockFoot = rockFoot;';

const FRAG_PARS = /* glsl */`
uniform sampler2D rkD1;
uniform sampler2D rkD2;
uniform vec3 rkScales;        // fine tile, coarse tile, macro tile (units)
uniform vec4 rkP1;            // grain, blotch, cracks, strata contrast
uniform vec4 rkP2;            // strata line, strata warp, top dust, foot blend
uniform vec3 rkColA;
uniform vec3 rkColB;
uniform vec3 rkGround;
uniform float rkStrata;       // layer height (units)
uniform vec2 rkBump;          // relief depth (units), global strength
uniform vec2 rkBumpFade;
uniform float rkRough;
varying vec3 vRockW;
varying vec3 vRockN;
varying float vRockFoot;
vec4 rkTri(sampler2D t, vec3 p, vec3 w, float s) {
  return texture2D(t, p.zy / s) * w.x + texture2D(t, p.xz / s) * w.y + texture2D(t, p.xy / s) * w.z;
}
${GLSL_PERTURB}
`;

const FRAG_COLOR = /* glsl */`
vec3 rkN = normalize(vRockN);
vec3 rkW = pow(abs(rkN), vec3(4.0));
rkW /= (rkW.x + rkW.y + rkW.z);
vec4 rkC = rkTri(rkD2, vRockW, rkW, rkScales.y);
#ifdef ROCK_HQ
vec4 rkF = rkTri(rkD1, vRockW, rkW, rkScales.x);
float rkMacro = texture2D(rkD1, vRockW.xz / rkScales.z + 0.53).b;
#else
vec4 rkF = vec4(0.5, 0.0, 0.5, 0.0);
float rkMacro = 0.5;
#endif
// (detail2.g is a per-slab tone: never used on rock, it shows the slab grid on flat tops)
float rkSf = vRockW.y / rkStrata + (rkMacro - 0.5) * rkP2.y * 2.0 + (rkF.b - 0.5) * 0.35;
float rkFlat = smoothstep(0.6, 0.9, rkN.y); // pebbles only on up-facing surfaces (not as "pimples" on faces)
float rkBand = floor(rkSf);
float rkFr = rkSf - rkBand;
float rkTone = fract(sin(rkBand * 78.233 + 12.9898) * 43758.5453);
float rkLine = (1.0 - smoothstep(0.0, 0.12, rkFr)) * rkP2.x;
float rkCrack = rkC.b * rkP1.z;
vec3 rkCol = mix(rkColA, rkColB, clamp(mix(rkF.b, rkMacro, 0.5) * rkP1.y * 1.6, 0.0, 1.0));
rkCol *= 1.0 + (rkTone - 0.5) * rkP1.w * 2.0 + (rkF.r - 0.5) * rkP1.x + (rkMacro - 0.5) * 0.3;
float rkTop = smoothstep(0.55, 0.9, rkN.y) * rkP2.z * (0.6 + 0.8 * rkF.b);
rkCol = mix(rkCol, rkGround, clamp(rkTop, 0.0, 1.0));
rkCol = mix(rkCol, rkGround * (0.85 + 0.3 * rkF.b), clamp(vRockFoot * rkP2.w * (0.7 + 0.6 * rkF.b), 0.0, 1.0));
float rkAO = 1.0 - rkCrack * 0.6 - rkLine * 0.45;
diffuseColor.rgb *= rkCol * rkAO;
float rkBumpH = ((rkF.r - 0.5) * mix(0.2, 0.45, rkFlat) + rkF.g * 0.25 * rkFlat - rkCrack - rkLine * 0.8) * rkBump.x * rkBump.y;
`;

const FRAG_ROUGH = '\nroughnessFactor = rkRough;';
const FRAG_NORMAL = /* glsl */`
#ifdef ROCK_HQ
{
  vec2 rkDH = vec2(dFdx(rkBumpH), dFdy(rkBumpH));
  float rkFade = 1.0 - smoothstep(rkBumpFade.x, rkBumpFade.y, length(vViewPosition));
  normal = normalize(mix(normal, k11Perturb(-vViewPosition, normal, rkDH, faceDirection), rkFade));
}
#endif
`;

function patchShader(shader, state) {
  Object.assign(shader.uniforms, state.uniforms);
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', `#include <common>${VERT_PARS}`)
    .replace('#include <project_vertex>', `#include <project_vertex>${VERT_MAIN}`);
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', `#include <common>\n${state.hq ? '#define ROCK_HQ\n' : ''}${FRAG_PARS}`)
    .replace('#include <color_fragment>', `#include <color_fragment>${FRAG_COLOR}`)
    .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>${FRAG_ROUGH}`)
    .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>${FRAG_NORMAL}`);
}

/** Plain rock material of a map (patch it with patchRockMaterial after applyMapEdgeFade) */
export function createRockMaterial(map) {
  const C = ROCK_LOOK.material;
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: C.roughness, metalness: 0 });
  mat.name = 'rock';
  const rock = new THREE.Color(map.planet?.ridge ?? MAP.ridge.color).multiplyScalar(C.colorBoost);
  const palette = map.planet?.colors ?? MAPS.ascii.colors;
  const ground = new THREE.Color(map.ascii ? palette[TERRAIN_LOOK.baseLayer] : ({ ...MAP.terrain, ...(map.terrain ?? {}) }).color);
  const style = TERRAIN_LOOK.styles[TERRAIN_LOOK.planetStyle[map.planetId] ?? TERRAIN_LOOK.defaultStyle];
  const styledGround = style?.[TERRAIN_LOOK.baseLayer]?.color;
  if (styledGround != null) ground.set(styledGround);
  const detail = getDetailTextures(TERRAIN_LOOK.detail);
  mat.userData.rockUniforms = {
    rkD1: { value: detail.d1 }, rkD2: { value: detail.d2 },
    rkScales: { value: new THREE.Vector3(C.fineScale, C.coarseScale, C.macroScale) },
    rkP1: { value: new THREE.Vector4(C.grain, C.blotch, C.cracks, C.strataContrast) },
    rkP2: { value: new THREE.Vector4(C.strataLine, C.strataWarp, C.topDust, C.footBlend) },
    rkColA: { value: new THREE.Vector3(rock.r, rock.g, rock.b) },
    rkColB: { value: new THREE.Vector3(rock.r * C.shadeB, rock.g * C.shadeB, rock.b * C.shadeB) },
    rkGround: { value: new THREE.Vector3(ground.r, ground.g, ground.b) },
    rkStrata: { value: ROCK_LOOK.strataSpacing },
    rkBump: { value: new THREE.Vector2(C.bump, TERRAIN_LOOK.bump.strength) },
    rkBumpFade: { value: new THREE.Vector2(TERRAIN_LOOK.bump.fadeNear, TERRAIN_LOOK.bump.fadeFar) },
    rkRough: { value: C.roughness },
  };
  return mat;
}

/**
 * Installs the rock shader on a material from createRockMaterial (call after applyMapEdgeFade). The quality listener is
 * removed when the material is disposed (Map.dispose disposes map.materials). The detail textures are shared with the
 * terrain (TerrainTextures cache) and are not freed here.
 */
export function patchRockMaterial(material) {
  const state = { uniforms: material.userData.rockUniforms, hq: isHighQuality() };
  wrapShaderPatch(material, (shader) => patchShader(shader, state), () => `rock${state.hq ? 'HQ' : 'LQ'}`);
  const unsub = watchQuality(state.hq, (hq) => { state.hq = hq; material.needsUpdate = true; });
  material.addEventListener('dispose', unsub);
}
