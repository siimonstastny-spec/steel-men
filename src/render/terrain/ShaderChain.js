// Steel Men – [K11-terrain] helpers shared by the terrain and rock shaders (visual only).
// wrapShaderPatch: installs an outermost onBeforeCompile / customProgramCacheKey wrapper on a material that MapEdgeFade
// (accessor wrapper) and FogOfWar.patchMaterial (plain assignment) also patch: this patch runs first, later assignments
// are forwarded to the wrapped accessor (or kept as the inner function), so every patch keeps working.
import { TERRAIN_LOOK } from '../../config.js';
import { getBuildingQuality, onBuildingQualityChange } from '../../core/Graphics.js';

/** True when the effective building quality uses the full (HQ) terrain / rock shaders */
export const isHighQuality = (level = getBuildingQuality().level) => !TERRAIN_LOOK.lowQualityLevels.includes(level);

/**
 * @param {THREE.Material} material
 * @param {(shader: object) => void} patch   edits shader.vertexShader / fragmentShader / uniforms (keep the tokens it replaces)
 * @param {() => string} keySuffix          appended to the program cache key (must change whenever patch output changes)
 * @returns {() => void}  restore: puts the previous accessors / values back
 */
export function wrapShaderPatch(material, patch, keySuffix) {
  const compileDesc = Object.getOwnPropertyDescriptor(material, 'onBeforeCompile');
  const keyDesc = Object.getOwnPropertyDescriptor(material, 'customProgramCacheKey');
  let innerCompile = material.onBeforeCompile;
  let innerKey = material.customProgramCacheKey;
  const getCompile = () => (compileDesc?.get ? compileDesc.get.call(material) : innerCompile);
  const getKey = () => (keyDesc?.get ? keyDesc.get.call(material) : innerKey);
  Object.defineProperty(material, 'onBeforeCompile', {
    configurable: true,
    get: () => (shader, renderer) => { patch(shader); getCompile().call(material, shader, renderer); },
    set: (fn) => { if (compileDesc?.set) compileDesc.set.call(material, fn); else innerCompile = fn; },
  });
  Object.defineProperty(material, 'customProgramCacheKey', {
    configurable: true,
    get: () => () => `${getKey().call(material)}|${keySuffix()}`,
    set: (fn) => { if (keyDesc?.set) keyDesc.set.call(material, fn); else innerKey = fn; },
  });
  material.needsUpdate = true;
  return () => {
    if (compileDesc) Object.defineProperty(material, 'onBeforeCompile', compileDesc);
    else { delete material.onBeforeCompile; if (innerCompile !== material.onBeforeCompile) material.onBeforeCompile = innerCompile; }
    if (keyDesc) Object.defineProperty(material, 'customProgramCacheKey', keyDesc);
    else { delete material.customProgramCacheKey; if (innerKey !== material.customProgramCacheKey) material.customProgramCacheKey = innerKey; }
    material.needsUpdate = true;
  };
}

/**
 * Calls onChange(hq) when the effective quality switches between the HQ and the simple path.
 * @returns {() => void} unsubscribe
 */
export function watchQuality(initial, onChange) {
  let hq = initial;
  return onBuildingQualityChange((q) => {
    const now = isHighQuality(q.level);
    if (now === hq) return;
    hq = now;
    onChange(now);
  });
}

/**
 * Debug timing of load-time work (render side only, never the simulation). Off unless TERRAIN_LOOK.debugTiming:
 * logTerrainTiming() → start mark; logTerrainTiming(label, start) → logs "[K11-terrain] label: N ms", returns a new mark.
 */
export function logTerrainTiming(label, start) {
  if (!TERRAIN_LOOK.debugTiming) return 0;
  const now = performance.now();
  if (label) console.info(`[K11-terrain] ${label}: ${(now - start).toFixed(1)} ms`);
  return now;
}

/** GLSL: bump-mapped normal from a height derivative (Mikkelsen, un-normalised screen derivatives = world units) */
export const GLSL_PERTURB = /* glsl */`
vec3 k11Perturb(vec3 surfPos, vec3 surfNorm, vec2 dHdxy, float faceDir) {
  vec3 sx = dFdx(surfPos);
  vec3 sy = dFdy(surfPos);
  vec3 r1 = cross(sy, surfNorm);
  vec3 r2 = cross(surfNorm, sx);
  float det = dot(sx, r1) * faceDir;
  vec3 grad = sign(det) * (dHdxy.x * r1 + dHdxy.y * r2);
  return normalize(abs(det) * surfNorm - grad);
}
`;
