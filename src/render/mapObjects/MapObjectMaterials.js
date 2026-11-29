// Steel Men – [K11-mapObjects] shared materials of map objects (visual only).
// One material per glTF material name (map_tint_<culture>_tex … are the same in every GLB of a culture) and look
// (normal / dark = abandoned / shield), so all objects of a culture share them. Culture atlas textures
// (<detailTexture>_detail.png, <detailEmit>_emit.png) are loaded once per renderer and shared.
// Shader patch (TEX-pilot.md + TEX-1a.md): the facade / detail half of the atlas and the dark facade of damaged modules
// are coded in V (offset 100 / 200); the patch samples the right half with textureGrad (derivatives from the unbroken
// UV: no mip seams at fract steps) and dims the windows on dark faces. Every material also gets the instancing fix:
// the instance matrix is applied to `transformed` before project_vertex, so the map edge fade (MapEdgeFade) and the
// fog of war (FogOfWar.patchMaterial), which read modelMatrix * transformed, see the instance's world position.
import * as THREE from 'three';
import { MAP_OBJECTS, MODELS_BASE } from '../../config.js';
import { applyMapEdgeFade } from '../../game/MapEdgeFade.js';
import { wrapShaderPatch } from '../terrain/ShaderChain.js';

export const LOOK_NORMAL = 0;
export const LOOK_DARK = 1;   // abandoned: windows and glow off
export const LOOK_SHIELD = 2; // transparent shield dome (extras shield_node)

const NO_DARK = 1e9;          // dark split of atlases without darkOffset (pilot): never dark

const VERTEX_FIX = [
  '#ifdef USE_INSTANCING',
  '  transformed = (instanceMatrix * vec4(transformed, 1.0)).xyz;',
  '  #undef USE_INSTANCING',
  '#endif',
  '#include <project_vertex>',
].join('\n');

const FRAG_HEAD = '#include <common>\nuniform float moSplit;\nuniform float moOffset;\nuniform float moDarkSplit;\nuniform float moDarkOffset;\nuniform float moGain;';

const FRAG_MAP = [
  '#ifdef USE_MAP',
  '  float moVb = 1.0 - vMapUv.y;',
  '  float moFac = step(moSplit, moVb);',
  '  float moDark = step(moDarkSplit, moVb);',
  '  float moVv = moVb - moFac * moOffset - moDark * (moDarkOffset - moOffset);',
  '  vec2 moA = vec2(vMapUv.x, 1.0 - (fract(moVv) * 0.5 + (1.0 - moFac) * 0.5));',
  '  vec2 moDx = dFdx(vMapUv) * vec2(1.0, 0.5);',
  '  vec2 moDy = dFdy(vMapUv) * vec2(1.0, 0.5);',
  '  diffuseColor.rgb *= textureGrad(map, moA, moDx, moDy).r * moGain;',
  '#endif',
].join('\n');

const FRAG_EMIT = [
  '#ifdef USE_EMISSIVEMAP',
  '  #ifdef USE_MAP',
  '    totalEmissiveRadiance *= textureGrad(emissiveMap, moA, moDx, moDy).rgb * (1.0 - moDark);',
  '  #else',
  '    totalEmissiveRadiance *= texture2D(emissiveMap, vEmissiveMapUv).rgb;',
  '  #endif',
  '#endif',
].join('\n');

export class MapObjectMaterials {
  /** @param {number} half  half size of the map (edge fade) */
  constructor(half) {
    this.half = half;
    this.materials = new Map(); // `${name}|${look}` → material
    this.textures = new Map();  // url → THREE.Texture
    this.palette = new Map();   // glTF material name → source material (not owned: cached glTF)
    this.fogPatch = null;       // FogOfWar.patchMaterial bound to the fog (attachFog)
    this.textureLoader = new THREE.TextureLoader();
  }

  /** Remembers the source materials of a loaded glTF by name (colour source of cultureAtlas swaps) */
  addPalette(gltf) {
    gltf.scene.traverse((o) => {
      if (!o.isMesh) return;
      const name = o.material?.name;
      if (name && !this.palette.has(name)) this.palette.set(name, o.material);
    });
  }

  /** Every material made so far (fog of war / debug) */
  all() { return [...this.materials.values()]; }

  /** Patches every current and future material with the fog of war (fn = (material) => fog.patchMaterial(material)) */
  attachFog(fn) {
    this.fogPatch = fn ?? null;
    if (this.fogPatch) for (const m of this.materials.values()) this.fogPatch(m);
  }

  /**
   * Shared material for a glTF source material and a look.
   * @param {THREE.Material} src  material of the cached glTF (extras in userData)
   * @param {number} look         LOOK_NORMAL | LOOK_DARK | LOOK_SHIELD
   * @param {string|null} atlas   culture whose atlas replaces the GLB's one (table cultureAtlas), null = as exported
   * @param {string|null} from    culture of the model (extras.culture): own culture of materials without an atlas (glow)
   */
  get(src, look = LOOK_NORMAL, atlas = null, from = null) {
    const ex = src.userData ?? {};
    const own = typeof ex.detailTexture === 'string' ? ex.detailTexture : from;
    const swap = atlas && own && own !== atlas ? atlas : null;
    // unnamed glTF materials of different GLBs stay apart
    const key = swap ? `${src.name || src.uuid}|${look}|${swap}` : `${src.name || src.uuid}|${look}`;
    let m = this.materials.get(key);
    if (!m) {
      m = this.#create(src, look, swap, own);
      this.materials.set(key, m);
      if (this.fogPatch) this.fogPatch(m);
    }
    return m;
  }

  #texture(name, suffix, colorSpace) {
    const url = `${MODELS_BASE}${MAP_OBJECTS.textureDir}${name}_${suffix}.png`;
    let tex = this.textures.get(url);
    if (!tex) {
      tex = this.textureLoader.load(url, undefined, undefined, () => console.warn(`[mapObjects] texture ${url} failed`));
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
      tex.flipY = false;
      tex.colorSpace = colorSpace;
      tex.anisotropy = MAP_OBJECTS.atlas.anisotropy;
      this.textures.set(url, tex);
    }
    return tex;
  }

  #create(src, look, swap = null, own = null) {
    const m = src.clone();
    const ex = { ...(src.userData ?? {}) };
    if (swap && typeof ex.detailTexture === 'string') ex.detailTexture = swap; // atlas pair <culture>_detail / _emit
    if (swap && typeof ex.detailEmit === 'string') ex.detailEmit = swap;
    m.userData = { mapObject: true, look, atlas: swap };
    if (swap && src.name) { // colours of the same material in the culture's kit: glow_<own>_tex → glow_<swap>_tex
      const twin = this.palette.get(src.name.replace(`_${own}_`, `_${swap}_`));
      if (twin?.color) m.color.copy(twin.color);
      if (twin?.emissive && m.emissive) m.emissive.copy(twin.emissive);
    }
    const atlas = ex.detailAtlas && typeof ex.detailTexture === 'string';
    const A = MAP_OBJECTS.atlas; // defaults when the extras leave a value out
    const uniforms = {
      moSplit: { value: Number(ex.detailAtlas?.regionSplit ?? A.regionSplit) },
      moOffset: { value: Number(ex.detailAtlas?.regionOffset ?? A.regionOffset) },
      moDarkSplit: { value: Number(ex.detailAtlas?.darkSplit ?? NO_DARK) },
      moDarkOffset: { value: Number(ex.detailAtlas?.darkOffset ?? ex.detailAtlas?.regionOffset ?? A.regionOffset) },
      moGain: { value: MAP_OBJECTS.atlas.detailGain },
    };
    if (atlas) {
      m.map = this.#texture(ex.detailTexture, 'detail', THREE.NoColorSpace);
      if (typeof ex.detailEmit === 'string') {
        m.emissiveMap = this.#texture(ex.detailEmit, 'emit', THREE.SRGBColorSpace);
        m.emissive.setRGB(1, 1, 1);
        m.emissiveIntensity = look === LOOK_DARK ? 0 : MAP_OBJECTS.atlas.emitStrength;
      }
    } else if (look === LOOK_DARK && m.emissive && (m.emissive.r + m.emissive.g + m.emissive.b) > 0) {
      m.emissiveIntensity = 0; // glow off (abandoned)
      m.color.multiplyScalar(MAP_OBJECTS.abandoned.glowDim);
    }
    if (look === LOOK_SHIELD) {
      m.transparent = true;
      m.opacity = MAP_OBJECTS.shieldOpacity;
      m.depthWrite = false;
    }
    applyMapEdgeFade(m, this.half); // inner patch; the fog (assigned later) chains behind it
    wrapShaderPatch(m, (shader) => {
      shader.vertexShader = shader.vertexShader.replace('#include <project_vertex>', VERTEX_FIX);
      if (!atlas) return;
      Object.assign(shader.uniforms, uniforms);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', FRAG_HEAD)
        .replace('#include <map_fragment>', FRAG_MAP)
        .replace('#include <emissivemap_fragment>', FRAG_EMIT);
    }, () => (atlas ? 'mapObjAtlas' : 'mapObjInst'));
    return m;
  }

  dispose() {
    for (const m of this.materials.values()) m.dispose();
    for (const t of this.textures.values()) t.dispose();
    this.materials.clear();
    this.textures.clear();
    this.palette.clear();
    this.fogPatch = null;
  }
}
