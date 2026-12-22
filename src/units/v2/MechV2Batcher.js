// Steel Men – [V2R-W1] instanced drawing of V2 robots (docs/notes/v2r-w1.md). DISPLAY ONLY, render side only.
//
// Every V2 part level is one merged geometry per material family (MechV2Assets): vertices carry their joint index.
// All robots showing the same part at the same level share ONE draw call: an instanced group (Mesh + InstancedBufferGeometry,
// per-instance attribute aBase = first texel of the instance's block in the joint texture). The joint texture (float RGBA,
// MECH_V2.rowsWidth texels per row) holds per (robot, slot) block: texel 0 = team paint rgb + highlight, texel 1 = darkness
// multiplier + emission keep, then 4 texels per joint (world matrix, column-major; [NM3-W1] element 3, always 0 in an affine
// matrix, holds the joint's emission factor − 1: coils, lenses, ribs). The patched materials read the joint
// matrix in the vertex shader (texelFetch) – the meshes themselves sit at the origin (frustumCulled off).
// One batcher per scene runs in scene.onBeforeRender (after the renderer updated every matrixWorld): it decides the LOD of
// every robot (camera distance, MECH_V2.lod, building quality level of Graphics.js), culls robots outside the view, packs
// the visible blocks and writes the joint matrices (MechV2Visual.pose). No allocation per frame.
import * as THREE from 'three';
import { MECH_V2, HIGHLIGHT } from '../../config.js';
import { getBuildingQuality, onBuildingQualityChange } from '../../core/Graphics.js';
import { requestLevel, mechV2LevelEpoch } from './MechV2Assets.js';

const L = MECH_V2.lod;
const noRaycast = () => {};
const CLOAK = 'cloak'; // [V2R-W2b] material variant of a cloaked robot (transparent, no shadow)
const REVEAL = 'reveal'; // [CHASSIS] material variant of a part cut at a world height (assembly bay: V2Slot.reveal)

// ---------------------------------------------------------------- joint texture (shared by every scene)

const rows = {
  width: MECH_V2.rowsWidth,
  height: 0,
  data: null,
  texture: null,
  uniform: { value: null },
  hover: { value: new THREE.Color(HIGHLIGHT.color).multiplyScalar(HIGHLIGHT.intensity) },
  cloakTint: { value: new THREE.Color(MECH_V2.cloak.tint).multiplyScalar(MECH_V2.cloak.tintStrength) }, // [V2R-W2b]
  revealTint: { value: new THREE.Color(MECH_V2.reveal.edgeColor).multiplyScalar(MECH_V2.reveal.edgeStrength) }, // [CHASSIS]
};
const patched = new Set(); // every patched material (uniform refresh after the texture grew)
const forgetPatched = (e) => patched.delete(e.target); // [V2R-W2b] a disposed material (released asset) leaves the set

/** Texture with room for `texels` texels (grows by powers of two, never shrinks) */
function ensureRows(texels) {
  const need = Math.max(1, Math.ceil(texels / rows.width));
  if (rows.texture && need <= rows.height) return;
  let h = Math.max(rows.height || MECH_V2.rowsInitialHeight, MECH_V2.rowsInitialHeight);
  while (h < need) h *= 2;
  const data = new Float32Array(rows.width * h * 4);
  if (rows.data) data.set(rows.data);
  const tex = new THREE.DataTexture(data, rows.width, h, THREE.RGBAFormat, THREE.FloatType);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  rows.texture?.dispose();
  rows.texture = tex;
  rows.data = data;
  rows.height = h;
  rows.uniform.value = tex;
  for (const m of patched) m.uniformsNeedUpdate = true;
}

// ---------------------------------------------------------------- materials

const VERTEX_HEAD = /* glsl */`
uniform highp sampler2D uV2Rows;
attribute float aJoint;
attribute float aTeam;
attribute float aBase;
#ifdef V2_COLOR
varying vec3 vV2Paint;
varying vec4 vV2State;
varying float vV2Cloak;
varying float vV2Glow;
#endif
#ifdef V2_REVEAL
varying vec2 vV2Reveal;
#endif
vec4 v2Texel(int t) { return texelFetch(uV2Rows, ivec2(t % V2_ROWS_WIDTH, t / V2_ROWS_WIDTH), 0); }
int v2JointTexel() { return int(aBase + 0.5) + 2 + int(aJoint + 0.5) * 4; }
// [NM3-W1] the matrix is affine: the free 4th number of its first column carries the emission of the joint (factor - 1)
mat4 v2Joint() {
  int t = v2JointTexel();
  return mat4(vec4(v2Texel(t).xyz, 0.0), v2Texel(t + 1), v2Texel(t + 2), v2Texel(t + 3));
}
`;
const VERTEX_NORMAL = /* glsl */`
#include <beginnormal_vertex>
objectNormal = mat3(v2Joint()) * objectNormal;
`;
const VERTEX_BEGIN = /* glsl */`
#include <begin_vertex>
transformed = (v2Joint() * vec4(transformed, 1.0)).xyz;
#ifdef V2_COLOR
{
  int b = int(aBase + 0.5);
  vec4 h0 = v2Texel(b);
  vec4 h1 = v2Texel(b + 1);
  vV2Paint = h0.rgb;
  vV2State = vec4(h1.x, h1.y, h0.a, aTeam);
  vV2Cloak = h1.z;
  vV2Glow = max(0.0, 1.0 + v2Texel(v2JointTexel()).w);
}
#endif
#ifdef V2_REVEAL
  vV2Reveal = vec2(transformed.y, v2Texel(int(aBase + 0.5) + 1).w);
#endif
`;
// [CHASSIS] Part cut at a world height: header value > 0 keeps what is below it, < 0 what is above (|value| - bias = height)
const FRAGMENT_REVEAL_HEAD = /* glsl */`
varying vec2 vV2Reveal;
`;
const FRAGMENT_REVEAL = /* glsl */`
#include <clipping_planes_fragment>
float v2Cut = vV2Reveal.y == 0.0 ? 1.0 : sign(vV2Reveal.y) * (abs(vV2Reveal.y) - V2_REVEAL_BIAS - vV2Reveal.x);
if (v2Cut < 0.0) discard;
`;
const FRAGMENT_HEAD = /* glsl */`
varying vec3 vV2Paint;
varying vec4 vV2State;
varying float vV2Cloak;
varying float vV2Glow;
uniform vec3 uV2Hover;
#ifdef V2_ORM
uniform sampler2D uV2Orm;
#endif
#ifdef V2_CLOAK
uniform vec3 uV2CloakTint;
#endif
#ifdef V2_REVEAL
uniform vec3 uV2RevealTint;
#endif
`;
const FRAGMENT_COLOR = /* glsl */`
#include <color_fragment>
{
  float v2Mask = vV2State.w;
#ifdef V2_ORM
  v2Mask *= texture2D(uV2Orm, vMapUv).r;
#endif
  diffuseColor.rgb *= mix(vec3(1.0), vV2Paint, v2Mask) * vV2State.x;
#ifdef V2_CLOAK
  diffuseColor.a *= 1.0 - V2_CLOAK_FADE * vV2Cloak;
#endif
}
`;
const FRAGMENT_EMISSIVE = /* glsl */`
#include <emissivemap_fragment>
totalEmissiveRadiance = mix(totalEmissiveRadiance * vV2State.y * vV2Glow, uV2Hover, vV2State.z);
#ifdef V2_CLOAK
totalEmissiveRadiance += uV2CloakTint * vV2Cloak;
#endif
#ifdef V2_REVEAL
if (vV2Reveal.y > 0.0) totalEmissiveRadiance += uV2RevealTint * (1.0 - smoothstep(0.0, V2_REVEAL_EDGE, v2Cut));
#endif
`;

function patch(material, { color, orm, cloak = false, reveal = false }) {
  // [V2R-W2b] the ORM team mask is sampled with vMapUv, which only exists with a colour map (QA V2R-1 #2)
  const useOrm = !!(color && orm && material.map);
  material.defines = { ...(material.defines ?? {}), V2_ROWS_WIDTH: rows.width };
  if (color) material.defines.V2_COLOR = '';
  if (useOrm) material.defines.V2_ORM = '';
  if (cloak) {
    material.defines.V2_CLOAK = '';
    material.defines.V2_CLOAK_FADE = (1 - MECH_V2.cloak.minOpacity).toFixed(4);
  }
  if (reveal) {
    material.defines.V2_REVEAL = '';
    material.defines.V2_REVEAL_BIAS = MECH_V2.reveal.bias.toFixed(1);
    material.defines.V2_REVEAL_EDGE = MECH_V2.reveal.edge.toFixed(3);
  }
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uV2Rows = rows.uniform;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${VERTEX_HEAD}`)
      .replace('#include <begin_vertex>', VERTEX_BEGIN);
    if (color) {
      shader.uniforms.uV2Hover = rows.hover;
      if (useOrm) shader.uniforms.uV2Orm = { value: orm };
      if (cloak) shader.uniforms.uV2CloakTint = rows.cloakTint;
      if (reveal) shader.uniforms.uV2RevealTint = rows.revealTint;
      shader.vertexShader = shader.vertexShader.replace('#include <beginnormal_vertex>', VERTEX_NORMAL);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>\n${FRAGMENT_HEAD}`)
        .replace('#include <color_fragment>', FRAGMENT_COLOR)
        .replace('#include <emissivemap_fragment>', FRAGMENT_EMISSIVE);
    }
    if (reveal) {
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>\n${FRAGMENT_REVEAL_HEAD}`)
        .replace('#include <clipping_planes_fragment>', FRAGMENT_REVEAL);
    }
  };
  const key = `mechV2|${color ? 1 : 0}|${useOrm ? 1 : 0}|${cloak ? 1 : 0}|${reveal ? 1 : 0}`;
  material.customProgramCacheKey = () => key;
  patched.add(material);
  material.addEventListener('dispose', forgetPatched);
  return material;
}

/** Patched PBR copy of a part's source material (shares its textures) */
function stdMaterial(batch) {
  const m = batch.material.clone();
  if (batch.team) m.color.setRGB(1, 1, 1); // team paint replaces the tag colour factor (GlbSkin)
  return patch(m, { color: true, orm: batch.orm });
}

/** [V2R-W2b] Cloaked look: the PBR copy, transparent (alpha from the joint texture header), no depth write */
function cloakMaterial(batch) {
  const m = batch.material.clone();
  if (batch.team) m.color.setRGB(1, 1, 1);
  m.transparent = true;
  m.depthWrite = false;
  return patch(m, { color: true, orm: batch.orm, cloak: true });
}

/** [CHASSIS] Part growing in / skeleton going away in the assembly bay: the PBR copy cut at a world height, inside visible */
function revealMaterial(batch) {
  const m = batch.material.clone();
  if (batch.team) m.color.setRGB(1, 1, 1);
  m.side = THREE.DoubleSide;
  return patch(m, { color: true, orm: batch.orm, reveal: true });
}

/** Patched Lambert copy (cheaper far levels): map, colour, emission */
function cheapMaterial(batch) {
  const s = batch.material;
  const m = new THREE.MeshLambertMaterial({
    map: s.map ?? null, color: s.color?.clone() ?? new THREE.Color(1, 1, 1),
    emissive: s.emissive?.clone() ?? new THREE.Color(0, 0, 0), emissiveMap: s.emissiveMap ?? null,
    emissiveIntensity: s.emissiveIntensity ?? 1, transparent: s.transparent, opacity: s.opacity, side: s.side,
    alphaTest: s.alphaTest ?? 0,
  });
  if (batch.team) m.color.setRGB(1, 1, 1);
  return patch(m, { color: true, orm: batch.orm });
}

function depthMaterial(reveal = false) {
  return patch(new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking }), { color: false, orm: null, reveal });
}

function materialsOf(batch, variant) {
  const ms = batch.materials;
  if (variant === 'cheap') ms.cheap ??= cheapMaterial(batch);
  else if (variant === CLOAK) ms.cloak ??= cloakMaterial(batch);
  else if (variant === REVEAL) ms.reveal ??= revealMaterial(batch);
  else ms.std ??= stdMaterial(batch);
  if (variant === REVEAL) ms.depthReveal ??= depthMaterial(true);
  else ms.depth ??= depthMaterial();
  return ms;
}

const variantMaterial = (ms, variant) => (variant === 'cheap' ? ms.cheap : variant === CLOAK ? ms.cloak
  : variant === REVEAL ? ms.reveal : ms.std);

// ---------------------------------------------------------------- instanced group

/** One draw call: a part level batch in one material variant, every robot showing it is an instance */
class V2Group {
  constructor(batcher, batch, variant) {
    this.batcher = batcher;
    this.key = `${batch.id}|${variant}`; // mesh name only (created once)
    this.batch = batch;
    this.variant = variant;
    this.items = [];
    this.capacity = 0;
    this.mesh = null;
    this.emptyFrame = batcher.frame;
    this.#alloc(MECH_V2.groupCapacity);
  }

  #alloc(capacity) {
    const src = this.batch.geometry;
    const geometry = new THREE.InstancedBufferGeometry();
    for (const [name, attr] of Object.entries(src.attributes)) geometry.setAttribute(name, attr);
    geometry.setIndex(src.index);
    const bases = new THREE.InstancedBufferAttribute(new Float32Array(capacity), 1).setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('aBase', bases);
    geometry.instanceCount = this.items.length;
    const ms = materialsOf(this.batch, this.variant);
    const old = this.mesh;
    const mesh = new THREE.Mesh(geometry, variantMaterial(ms, this.variant));
    mesh.customDepthMaterial = this.variant === REVEAL ? ms.depthReveal : ms.depth;
    mesh.name = `MechV2:${this.key}`;
    mesh.frustumCulled = false;
    mesh.matrixAutoUpdate = false;
    mesh.raycast = noRaycast;
    mesh.castShadow = this.castsShadow();
    mesh.receiveShadow = true;
    mesh.visible = this.items.length > 0;
    if (old) {
      bases.array.set(old.geometry.attributes.aBase.array.subarray(0, this.items.length));
      this.batcher.scene.remove(old);
      freeGeometry(old.geometry);
    }
    this.batcher.scene.add(mesh);
    this.mesh = mesh;
    this.capacity = capacity;
  }

  /** Shadow of this group: its level casts shadows, opaque, not cloaked */
  castsShadow() {
    return this.batcher.castsShadow(this.batch.lod) && !this.batch.transparent && this.variant !== CLOAK;
  }

  add(item) {
    if (this.items.length === this.capacity) this.#alloc(this.capacity * 2);
    item.group = this;
    item.index = this.items.length;
    this.items.push(item);
    this.setBase(item);
    this.mesh.geometry.instanceCount = this.items.length;
    this.mesh.visible = true;
  }

  remove(item) {
    const last = this.items.length - 1;
    const i = item.index;
    if (i !== last) {
      const moved = this.items[last];
      this.items[i] = moved;
      moved.index = i;
      this.setBase(moved);
    }
    this.items.pop();
    item.group = null;
    item.index = -1;
    this.mesh.geometry.instanceCount = last;
    this.mesh.visible = last > 0;
    if (last === 0) this.emptyFrame = this.batcher.frame;
  }

  setBase(item) {
    const attr = this.mesh.geometry.attributes.aBase;
    attr.array[item.index] = item.slot.base;
    attr.needsUpdate = true;
  }

  dispose() {
    this.batcher.scene.remove(this.mesh);
    freeGeometry(this.mesh.geometry);
    this.mesh = null;
    this.items.length = 0;
  }
}

/** Disposes an instanced geometry without deleting the shared part attributes (they belong to the asset) */
function freeGeometry(geometry) {
  for (const name of Object.keys(geometry.attributes)) if (name !== 'aBase') geometry.deleteAttribute(name);
  geometry.setIndex(null);
  geometry.dispose();
}

// ---------------------------------------------------------------- batcher (one per scene)

const _cam = new THREE.Vector3();
const _pos = new THREE.Vector3();
const _pv = new THREE.Matrix4();
const _frustum = new THREE.Frustum();
const _sphere = new THREE.Sphere();
const byDist2 = (a, b) => a.dist2 - b.dist2;
const sceneHooks = new WeakMap(); // scene -> { batcher, prev, hook }

class MechV2Batcher {
  constructor(scene) {
    this.scene = scene;
    this.visuals = [];
    this.groupList = [];      // every instanced group (a batch keeps its own in batch.groups[variant])
    this.frame = 0;
    this.dirty = true;
    this.epoch = mechV2LevelEpoch(); // [V2R-W2b] loaded-level counter seen last (a new level → decide again)
    this.candidates = [];
    this.lastSweep = 0;
    this.shadows = getBuildingQuality().shadows;
    this.level = getBuildingQuality().level;
    this.drawn = { robots: 0, lods: [0, 0, 0], texels: 0 };
    this.fx = null;           // [NM3-W1] PartFx of the world's effects (MechV2Motion sets it): held effects drawn with the poses
    let entry = sceneHooks.get(scene);
    if (!entry) {
      entry = { batcher: null, prev: scene.onBeforeRender, hook: null };
      entry.hook = (renderer, sc, camera, target) => {
        entry.prev.call(sc, renderer, sc, camera, target);
        if (entry.batcher) entry.batcher.renderFrame(camera);
      };
      scene.onBeforeRender = entry.hook;
      sceneHooks.set(scene, entry);
    }
    entry.batcher = this;
    this.entry = entry;
    this.unsubscribe = onBuildingQualityChange(() => { this.dirty = true; });
  }

  castsShadow(lod) { return this.shadows && !!L.shadows[lod]; }

  add(visual) {
    this.visuals.push(visual);
    visual.batcher = this;
    visual.lod = -1;
    visual.shown = false;
    this.dirty = true;
  }

  remove(visual) {
    this.#unplace(visual);
    const i = this.visuals.indexOf(visual);
    if (i >= 0) { this.visuals[i] = this.visuals[this.visuals.length - 1]; this.visuals.pop(); }
    visual.batcher = null;
    if (!this.visuals.length) this.dispose();
  }

  /** The visual's parts / visibility / LOD changed: its instances are placed again next frame */
  invalidate(visual) {
    visual.layoutDirty = true;
  }

  // [V2R-W2b] no key string per placement (QA V2R-1 #4): the batch holds its group per variant
  #group(batch, variant) {
    let g = batch.groups[variant];
    if (!g || g.batcher !== this || !g.mesh) {
      g = new V2Group(this, batch, variant);
      batch.groups[variant] = g;
      this.groupList.push(g);
    }
    return g;
  }

  #unplace(visual) {
    const slots = visual.slotList;
    for (let i = 0; i < slots.length; i++) {
      const items = slots[i].items;
      for (let k = 0; k < items.length; k++) items[k].group?.remove(items[k]);
    }
    visual.shown = false;
  }

  #place(visual) {
    this.#unplace(visual);
    const cheapFrom = L.cheapFrom[this.level] ?? L.cheapFrom.high;
    const slots = visual.slotList;
    for (let i = 0; i < slots.length; i++) {
      const s = slots[i];
      if (!s.visible) continue;
      const lod = this.#levelOf(s.asset, visual.lod);
      const level = s.asset.levels[lod];
      const variant = visual.cloak > 0 ? CLOAK : s.reveal !== 0 ? REVEAL : lod >= cheapFrom ? 'cheap' : 'std';
      for (let k = 0; k < level.batches.length; k++) this.#group(level.batches[k], variant).add(s.itemFor(k));
      s.drawnLod = lod;
    }
    visual.shown = true;
    visual.layoutDirty = false;
  }

  /**
   * Loaded level closest to the wanted one (LOD0 is always loaded); starts loading the wanted one once. [V2R-W2b] A failed
   * level is never asked for again; a level that loads bumps mechV2LevelEpoch (renderFrame decides again) – no promise /
   * closure per placement and no endless re-placing after a failure (QA V2R-1 #1).
   */
  #levelOf(asset, lod) {
    if (asset.levels[lod]) return lod;
    if (!asset.lodAsked[lod] && !asset.lodFailed[lod]) {
      asset.lodAsked[lod] = true;
      requestLevel(asset.path, lod);
    }
    for (let d = 1; d < asset.levels.length; d++) {
      if (asset.levels[lod - d]) return lod - d;
      if (asset.levels[lod + d]) return lod + d;
    }
    return 0;
  }

  /** Per rendered frame (scene hook, render side only) */
  renderFrame(camera) {
    this.frame++;
    camera.getWorldPosition(_cam);
    _pv.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    _frustum.setFromProjectionMatrix(_pv);
    const epoch = mechV2LevelEpoch();
    if (epoch !== this.epoch) { this.epoch = epoch; this.dirty = true; }
    if (this.dirty || this.frame % L.updateFrames === 0) this.#decide();
    let texels = 0;
    const lods = this.drawn.lods;
    lods[0] = lods[1] = lods[2] = 0;
    let robots = 0;
    const visuals = this.visuals;
    for (let i = 0; i < visuals.length; i++) {
      const v = visuals[i];
      let show = v.drawable();
      if (show) {
        _sphere.center.setFromMatrixPosition(v.mech.matrixWorld);
        // [V2R-W2b] a level that casts shadows keeps its robot a bit beyond the view (QA V2R-1 #5: shadow cut off)
        _sphere.radius = MECH_V2.cullRadius + (v.cloak <= 0 && this.castsShadow(v.lod) ? MECH_V2.shadowCullExtra : 0);
        show = _frustum.intersectsSphere(_sphere);
      }
      if (!show) { if (v.shown) this.#unplace(v); continue; }
      if (!v.shown || v.layoutDirty) this.#place(v);
      texels = v.assignBases(texels);
      robots++;
      lods[v.lod]++;
    }
    ensureRows(texels);
    if (this.fx?.disposed) this.fx = null;
    this.fx?.beginFrame(); // [NM3-W1] harpoon line, held beam, orb between the fingers … follow the joints of this frame
    for (let i = 0; i < visuals.length; i++) if (visuals[i].shown) visuals[i].pose(rows.data);
    this.fx?.endFrame();
    if (texels) rows.texture.needsUpdate = true;
    this.drawn.robots = robots;
    this.drawn.texels = texels;
    if (this.frame - this.lastSweep >= MECH_V2.idleFrames) this.#sweep();
  }

  #decide() {
    const qa = getBuildingQuality();
    const force = this.dirty;
    this.dirty = false;
    if (qa.level !== this.level || qa.shadows !== this.shadows) {
      this.level = qa.level;
      this.shadows = qa.shadows;
      for (let i = 0; i < this.groupList.length; i++) this.groupList[i].mesh.castShadow = this.groupList[i].castsShadow();
    }
    const q = L.quality[qa.level] ?? L.quality.high;
    const hyst = 1 + L.hysteresis;
    const limit2 = (q.full * hyst) ** 2;
    const cand = this.candidates;
    cand.length = 0;
    const visuals = this.visuals;
    const n = visuals.length;
    for (let i = 0; i < n; i++) {
      const v = visuals[i];
      _pos.setFromMatrixPosition(v.mech.matrixWorld);
      v.dist2 = _pos.distanceToSquared(_cam);
      v.rank = n;
      if (v.dist2 <= limit2) { v.rank = 0; cand.push(v); }
    }
    if (cand.length > q.maxFull) {
      cand.sort(byDist2);
      for (let i = 0; i < cand.length; i++) cand[i].rank = i;
    }
    for (let i = 0; i < n; i++) {
      const v = visuals[i];
      const d = Math.sqrt(v.dist2);
      const cur = v.lod;
      let lod;
      if (v.forceLod >= 0) lod = v.forceLod;
      else if (d < q.full * (cur === 0 ? hyst : 1) && v.rank < q.maxFull + (cur === 0 ? L.fullRankSlack : 0)) lod = 0;
      else lod = d < q.mid * (cur <= 1 ? hyst : 1) ? 1 : 2;
      if (v.forceLod < 0 && v.minLod) lod = Math.max(lod, v.minLod[qa.level] ?? 0); // [V2R-W2b] wrecks: nearest level by quality
      if (force || lod !== cur) { v.lod = lod; v.layoutDirty = true; }
    }
  }

  #sweep() {
    this.lastSweep = this.frame;
    for (let i = this.groupList.length - 1; i >= 0; i--) {
      const g = this.groupList[i];
      if (g.items.length || this.frame - g.emptyFrame <= MECH_V2.idleFrames) continue;
      if (g.batch.groups[g.variant] === g) g.batch.groups[g.variant] = null;
      g.dispose();
      this.groupList.splice(i, 1);
    }
  }

  /** { robots, drawn, lods, groups, drawCalls, instances, triangles, texels } (console) */
  stats() {
    let drawCalls = 0;
    let instances = 0;
    let triangles = 0;
    for (const g of this.groupList) {
      if (!g.items.length) continue;
      drawCalls++;
      instances += g.items.length;
      const geo = g.batch.geometry;
      triangles += (geo.index.count / 3) * g.items.length;
    }
    return {
      robots: this.visuals.length, drawn: this.drawn.robots, lods: [...this.drawn.lods], groups: this.groupList.length,
      drawCalls, instances, triangles, texels: this.drawn.texels,
    };
  }

  dispose() {
    if (this.entry.batcher === this) this.entry.batcher = null;
    if (this.scene.onBeforeRender === this.entry.hook) {
      this.scene.onBeforeRender = this.entry.prev;
      sceneHooks.delete(this.scene);
    }
    this.unsubscribe();
    if (this.fx && !this.fx.disposed) { this.fx.beginFrame(); this.fx.endFrame(); } // [NM3-W1] no robot left: nothing held stays drawn, one-off effects live on
    this.fx = null;
    for (const v of this.visuals) { v.batcher = null; v.shown = false; }
    this.visuals.length = 0;
    for (const g of this.groupList) {
      if (g.batch.groups[g.variant] === g) g.batch.groups[g.variant] = null;
      g.dispose();
    }
    this.groupList.length = 0;
  }
}

const batchers = new WeakMap(); // scene -> MechV2Batcher

/** Batcher of a scene (created on first use) */
export function mechV2BatcherFor(scene) {
  let b = batchers.get(scene);
  if (!b || b.entry.batcher !== b) {
    b = new MechV2Batcher(scene);
    batchers.set(scene, b);
  }
  return b;
}

/** Stats of a scene's batcher, or null (console: steelMen.mechV2Stats) */
export function mechV2Stats(scene) {
  const b = batchers.get(scene);
  return b && b.entry.batcher === b ? b.stats() : null;
}
