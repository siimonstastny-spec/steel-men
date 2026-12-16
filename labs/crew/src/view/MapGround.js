// STEEL MEN: Crew - procedural ground of a big map (block C28): one ground plane whose Lambert material mixes up to four
// surfaces of the planet (base + three mask channels) with the shared procedural detail textures (groundTextures.js),
// plus the painted road markings as one merged mesh. Visual only: the simulation knows no ground.
//
//   const ground = new MapGround({ ground: arena.ground, half, planet: MAP_PLANETS.earth, graphics: mapGraphics(),
//     cfg: MAP_GROUND });
//   scene.add(ground.group);
//   ... ground.setShadows(true);   // receive the static sun shadows
//   ground.dispose();
//
// arena.ground = { base: surface, margin?, rects: [{ surface, x, z, w, d }] (painted in order, the later wins),
//   markings: [{ x1, z1, x2, z2, width, dash, gap, color, on? }] (dashes only where the ground is `on`, default asphalt) }
// [C129] faction sides (mapSides.js resolves the arena's roles into these): split = { a, b, c, soft, surface } = the
//   surface on the side a x + b z + c > 0 of a line (metres; blended over `soft` m, no mask texels: shader layer 1);
//   strokes = [{ surface, alt?, width, points }] = thick polylines painted into the mask after the rects (alt = the
//   surface on the split's side, so a lane changes its look where it crosses the divider)
import * as THREE from 'three';
import { getCrackTexture, getGroundTextures, getSoilTexture, releaseGroundTextures } from './assets/groundTextures.js';
import { groundDrop } from './assets/mapLayout.js';

const LAYERS = 4;

const VERT_PARS = '#include <common>\nvarying vec2 vGroundXZ;';
const VERT_MAIN = '#include <begin_vertex>\nvGroundXZ = (modelMatrix * vec4(transformed, 1.0)).xz;';

const FRAG_PARS = /* glsl */`
#include <common>
uniform sampler2D gDetail1;
uniform sampler2D gDetail2;
uniform sampler2D gMask;
uniform vec3 gMaskRect;       // x, z of the mask's corner, 1 / mask size (m)
uniform vec4 gScales;         // fine tile, coarse tile, macro tile (m), macro strength
uniform vec2 gEdge;           // edge noise, edge softness
uniform vec3 gColA[${LAYERS}];
uniform vec3 gColB[${LAYERS}];
uniform vec4 gP1[${LAYERS}];  // blotch, grain, pebbles, scratches
uniform vec4 gP2[${LAYERS}];  // slabs, slab tone, cracks, stains
varying vec2 vGroundXZ;
// [C28b] soil look (surfaces with a soil recipe)
uniform sampler2D gSoil;
uniform vec4 gSoilTiles;      // tile A (m), tile B (m), cos / sin of tile B's rotation
uniform vec4 gSoilPatch;      // patch tile (m), -, relief gain, rim gain
uniform vec4 gSoilRange;      // wet from, wet to, dust from, dust to
uniform vec4 gSoilFade;       // fade near (m), fade far (m), far detail share, 1 / texture size
uniform vec4 gS1[${LAYERS}];  // amount, stones, grain, relief
uniform vec4 gS2[${LAYERS}];  // wet, dust, clods, rim
uniform vec3 gColStone[${LAYERS}];
uniform vec3 gColWet[${LAYERS}];
uniform vec3 gColDust[${LAYERS}];
uniform vec4 gS3[${LAYERS}];  // wear, cracks, share of sample B (larger stones), -
uniform vec3 gColWear[${LAYERS}];
uniform sampler2D gCrack;     // random wandering cracks (R), no cell network
uniform vec4 gCrackTile;      // tile (m), cos / sin of its rotation, strength on this texture size
uniform vec4 gCrackWear;      // crack presence from, to (macro noise); wear from, to
uniform vec2 gWearTile;       // worn stripes: long, short tile (m) of the stretched blotch noise
uniform vec4 gSplit;          // [C129] line a, b, c (a x + b z + c = metres to the divider), blend width (m)

vec3 gLayer(int i, vec4 d1, vec4 d2) {
  vec4 p1 = gP1[i];
  vec4 p2 = gP2[i];
  vec3 c = mix(gColA[i], gColB[i], d1.b * p1.x);
  c *= 1.0 + (d1.r - 0.5) * p1.y;
  c = mix(c, c * 1.25, d1.g * p1.z);
  c = mix(c, c * 1.3, d1.a * p1.w);
  c *= 1.0 - d2.r * p2.x * 0.6;
  c *= 1.0 + (d2.g - 0.5) * p2.y;
  c *= 1.0 - d2.b * p2.z * 0.55;
  c *= 1.0 - d2.a * p2.w * 0.6;
  return c;
}

// soil colour: clods / blotches mix the two base colours, fine grain, stones (two sizes) with a light rim, worn stripes,
// cracks, wet and dusty patches; detail = 1 near the camera, gSoilFade.z far away (calm, no shimmer)
vec3 gSoilColor(int i, vec4 d1, vec4 sa, vec4 sb, vec4 fx, float rim, float detail) {
  vec4 a = gS1[i];
  vec4 b = gS2[i];
  vec4 e = gS3[i];
  float clod = (sa.b + sb.b) * 0.5;
  vec3 c = mix(gColA[i], gColB[i], clamp(d1.b * 0.7 + (clod - 0.5) * b.z * 2.0, 0.0, 1.0));
  c *= 1.0 + (sa.a - 0.5) * a.z * detail;
  float tone = max(sa.g, sb.g * e.z);
  float stone = smoothstep(0.02, 0.12, tone);
  vec3 sc = gColStone[i] * (0.65 + 0.55 * tone);
  c = mix(c, sc, stone * a.y * detail);
  c += vec3(rim * b.w * stone);
  c = mix(c, gColWear[i], fx.z * e.x);
  c *= 1.0 - fx.w * e.y * 0.65;
  c = mix(c, gColWet[i], fx.x * b.x);
  c = mix(c, gColDust[i], fx.y * b.y);
  return c;
}

// fx = wet, dust, wear, crack
vec3 gLayerSoil(int i, vec4 d1, vec4 d2, vec4 sa, vec4 sb, vec4 fx, float rim, float detail) {
  vec3 c = gLayer(i, d1, d2);
  float amount = gS1[i].x;
  if (amount > 0.0) c = mix(c, gSoilColor(i, d1, sa, sb, fx, rim, detail), amount);
  return c;
}

float gEdgeW(float w, float n) {
  float s = w + (n - 0.5) * gEdge.x * 4.0 * w * (1.0 - w);
  return smoothstep(0.5 - gEdge.y, 0.5 + gEdge.y, s) * step(0.002, w);
}
`;

const FRAG_MAIN = /* glsl */`
#include <map_fragment>
vec3 gNrmW = vec3(0.0, 1.0, 0.0);   // [C28b] world normal of the soil relief (used after normal_fragment_maps)
{
  vec4 d1 = texture2D(gDetail1, vGroundXZ / gScales.x);
  vec4 d2 = texture2D(gDetail2, vGroundXZ / gScales.y);
  float macro = texture2D(gDetail1, vGroundXZ / gScales.z).b;
  vec3 m = texture2D(gMask, (vGroundXZ - gMaskRect.xy) * gMaskRect.z).rgb;
  float n = d1.b;
  float w1 = gEdgeW(m.r, n), w2 = gEdgeW(m.g, n), w3 = gEdgeW(m.b, n);
#ifdef G_SPLIT
  // [C129] layer 1 = the other half of the map (faction sides), a noisy blend along the divider
  float gSide = dot(gSplit.xy, vGroundXZ) + gSplit.z + (n - 0.5) * gSplit.w;
  w1 = max(w1, smoothstep(-gSplit.w, gSplit.w, gSide));
#endif
  // soil: two samples (B turned and larger), wet / dust patches, calm with distance
  mat2 rotB = mat2(gSoilTiles.z, gSoilTiles.w, -gSoilTiles.w, gSoilTiles.z);
  vec2 uvA = vGroundXZ / gSoilTiles.x;
  vec2 uvB = rotB * vGroundXZ / gSoilTiles.y;
  vec4 sa = texture2D(gSoil, uvA);
  vec4 sb = texture2D(gSoil, uvB);
  vec4 patchN = texture2D(gDetail1, vGroundXZ / gSoilPatch.x + 0.37);
  float wet = smoothstep(gSoilRange.x, gSoilRange.y, patchN.b);
  float dust = smoothstep(gSoilRange.z, gSoilRange.w, patchN.r) * (1.0 - wet);
  float fade = smoothstep(gSoilFade.x, gSoilFade.y, length(vViewPosition));
  float detail = mix(1.0, gSoilFade.z, fade);
  // worn lighter stripes: blotch noise stretched along x or z (the direction changes with the macro noise)
  float wearX = texture2D(gDetail1, vec2(vGroundXZ.x / gWearTile.x, vGroundXZ.y / gWearTile.y)).b;
  float wearZ = texture2D(gDetail1, vec2(vGroundXZ.y / gWearTile.x, vGroundXZ.x / gWearTile.y) + 0.29).b;
  float wear = smoothstep(gCrackWear.z, gCrackWear.w, mix(wearX, wearZ, smoothstep(0.42, 0.58, macro)));
  // sparse wandering cracks, only in some areas (macro noise)
  mat2 rotC = mat2(gCrackTile.y, gCrackTile.z, -gCrackTile.z, gCrackTile.y);
  float crack = texture2D(gCrack, rotC * vGroundXZ / gCrackTile.x).r * smoothstep(gCrackWear.x, gCrackWear.y, macro)
    * detail * gCrackTile.w;
  vec4 fx = vec4(wet, dust, wear * (1.0 - wet), crack);
  // share of sample B (larger stones) of the surface under the pixel
  float shareB = gS3[0].z;
  shareB = mix(shareB, gS3[1].z, w1);
  shareB = mix(shareB, gS3[2].z, w2);
  shareB = mix(shareB, gS3[3].z, w3);
  vec2 grad = vec2(0.0);
#ifdef G_RELIEF
  float t = gSoilFade.w;
  vec2 gA = vec2(texture2D(gSoil, uvA + vec2(t, 0.0)).r - sa.r, texture2D(gSoil, uvA + vec2(0.0, t)).r - sa.r);
  vec2 gB = vec2(texture2D(gSoil, uvB + vec2(t, 0.0)).r - sb.r, texture2D(gSoil, uvB + vec2(0.0, t)).r - sb.r);
  // gB is along B's turned axes: back to world x / z; slopes per metre scale with 1 / tile
  grad = gA + (gB * rotB) * shareB * (gSoilTiles.x / gSoilTiles.y);
  grad *= 1.0 - fade;
#endif
  float rim = clamp(length(grad) * gSoilPatch.w, 0.0, 1.0);
  vec3 col = gLayerSoil(0, d1, d2, sa, sb, fx, rim, detail);
  col = mix(col, gLayerSoil(1, d1, d2, sa, sb, fx, rim, detail), w1);
  col = mix(col, gLayerSoil(2, d1, d2, sa, sb, fx, rim, detail), w2);
  col = mix(col, gLayerSoil(3, d1, d2, sa, sb, fx, rim, detail), w3);
  col *= 1.0 + (macro - 0.5) * gScales.w;
  diffuseColor.rgb *= col;
#ifdef G_RELIEF
  // relief strength of the surface under the pixel (soil amount x relief), wet patches flatter
  float rw = gS1[0].x * gS1[0].w;
  rw = mix(rw, gS1[1].x * gS1[1].w, w1);
  rw = mix(rw, gS1[2].x * gS1[2].w, w2);
  rw = mix(rw, gS1[3].x * gS1[3].w, w3);
  grad *= rw * gSoilPatch.z * (1.0 - 0.5 * wet);
  gNrmW = normalize(vec3(-grad.x, 1.0, -grad.y));
#endif
}
`;

const FRAG_NORMAL = /* glsl */`
#include <normal_fragment_maps>
#ifdef G_RELIEF
#ifdef G_CURVED
// [C52] curved ground: the relief tilts the bent plane's own normal (world = view normal x view rotation), not the up axis
normal = normalize(mat3(viewMatrix) * normalize(gNrmW + normal * mat3(viewMatrix) - vec3(0.0, 1.0, 0.0)));
#else
normal = normalize(mat3(viewMatrix) * gNrmW);
#endif
#endif
`;

/** Surface at (x, z): the last rect containing the point, else the base */
function surfaceAt(ground, x, z) {
  const rects = ground.rects ?? [];
  for (let i = rects.length - 1; i >= 0; i--) {
    const r = rects[i];
    if (Math.abs(x - r.x) <= r.w / 2 && Math.abs(z - r.z) <= r.d / 2) return r.surface;
  }
  return ground.base;
}

/**
 * [C52] Ground plane (local x / y, turned flat by the mesh: world z = -local y) of segments x segments quads, its local
 * z lowered by groundDrop at every vertex (the flat middle stays flat), normals from the bent shape
 */
function curvedPlane(size, segments, curve) {
  const geometry = new THREE.PlaneGeometry(size, size, segments, segments);
  const pos = geometry.attributes.position;
  for (let i = 0; i < pos.count; i++) pos.setZ(i, -groundDrop(pos.getX(i), -pos.getY(i), curve));
  pos.needsUpdate = true;
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  return geometry;
}

export class MapGround {
  /**
   * @param {object} opts
   * @param {object} opts.ground    arena.ground
   * @param {number} opts.half      half size of the arena (m)
   * @param {object} opts.planet    map environment: MAP_PLANETS[arena.planet] or resolveMapEnvironment() (C52: setting
   *   over the planet; uses ground.surfaces, ground.markings and the optional ground.curve)
   * @param {object} opts.graphics  GRAPHICS.map[effectDensity] (mapGraphics())
   * @param {object} opts.cfg       MAP_GROUND
   */
  constructor({ ground, half, planet, graphics, cfg }) {
    this.group = new THREE.Group();
    this.group.name = 'mapGround';
    const palette = planet.ground.surfaces;
    // layer 0 = base, 1..3 = the other surfaces in order of first use ([C129] the split's surface is layer 1)
    const names = [ground.base];
    const split = ground.split ?? null;
    if (split) names.push(split.surface);
    const used = [...(ground.rects ?? []).map((r) => r.surface),
      ...(ground.strokes ?? []).flatMap((s) => (s.alt ? [s.surface, s.alt] : [s.surface]))];
    for (const surface of used) {
      if (names.includes(surface)) continue;
      if (names.length > cfg.maxOverlaySurfaces) { console.error(`[map] ground: more than ${cfg.maxOverlaySurfaces} surfaces besides the base, "${surface}" ignored`); continue; }
      names.push(surface);
    }
    const recipe = (name) => {
      const s = palette[name];
      if (!s) console.error(`[map] ground: surface "${name}" is not in the planet palette`);
      return s ?? Object.values(palette)[0];
    };
    const colA = [], colB = [], p1 = [], p2 = [];
    const s1 = [], s2 = [], s3 = [], colStone = [], colWet = [], colDust = [], colWear = [];   // [C28b] soil recipes
    for (let i = 0; i < LAYERS; i++) {
      const s = recipe(names[Math.min(i, names.length - 1)]);
      colA.push(new THREE.Color(s.colorA));
      colB.push(new THREE.Color(s.colorB));
      p1.push(new THREE.Vector4(s.blotch, s.grain, s.pebbles, s.scratches));
      p2.push(new THREE.Vector4(s.slabs, s.slabTone, s.cracks, s.stains));
      const so = s.soil;
      s1.push(so ? new THREE.Vector4(so.amount, so.stones, so.grain, so.relief) : new THREE.Vector4());
      s2.push(so ? new THREE.Vector4(so.wet, so.dust, so.clods, so.rim) : new THREE.Vector4());
      colStone.push(new THREE.Color(so ? so.stone : s.colorA));
      colWet.push(new THREE.Color(so ? so.wetColor : s.colorB));
      colDust.push(new THREE.Color(so ? so.dustColor : s.colorA));
      s3.push(so ? new THREE.Vector4(so.wear, so.cracks, so.stonesB ?? cfg.soil.weightB, 0) : new THREE.Vector4());
      colWear.push(new THREE.Color(so?.wearColor ?? (so ? so.dustColor : s.colorA)));
    }

    this.mask = this.#buildMask(ground, names, half, graphics.maskTexelsPerM, cfg.mask, split);
    const tex = getGroundTextures(cfg, graphics.groundTexture, graphics.anisotropy);
    const d = cfg.detail;
    const uniforms = {
      gDetail1: { value: tex.d1 },
      gDetail2: { value: tex.d2 },
      gMask: { value: this.mask.texture },
      gMaskRect: { value: new THREE.Vector3(this.mask.x0, this.mask.z0, 1 / this.mask.size) },
      gScales: { value: new THREE.Vector4(d.fineScale, d.coarseScale, d.macroScale, d.macroStrength) },
      gEdge: { value: new THREE.Vector2(cfg.mask.edgeNoise, cfg.mask.edgeSoftness) },
      gColA: { value: colA },
      gColB: { value: colB },
      gP1: { value: p1 },
      gP2: { value: p2 },
    };
    // [C28b] soil: relief / rim gains are per texel of the texture: scaled with its size so the look does not change
    const so = cfg.soil;
    const soilSize = graphics.groundTexture;
    const texelK = soilSize / cfg.referenceSize;
    const rot = so.rotationDeg * Math.PI / 180;
    const crackRot = so.crackRotationDeg * Math.PI / 180;
    Object.assign(uniforms, {
      gSoil: { value: getSoilTexture(cfg, soilSize, graphics.anisotropy) },
      gSoilTiles: { value: new THREE.Vector4(so.tileA, so.tileB, Math.cos(rot), Math.sin(rot)) },
      gSoilPatch: { value: new THREE.Vector4(so.patchTile, 0, so.relief * texelK, so.rimGain * texelK) },
      gSoilRange: { value: new THREE.Vector4(so.wet[0], so.wet[1], so.dust[0], so.dust[1]) },
      gSoilFade: { value: new THREE.Vector4(so.fade[0], so.fade[1], so.farDetail, 1 / soilSize) },
      gS1: { value: s1 },
      gS2: { value: s2 },
      gColStone: { value: colStone },
      gColWet: { value: colWet },
      gColDust: { value: colDust },
      gS3: { value: s3 },
      gColWear: { value: colWear },
      gCrack: { value: getCrackTexture(cfg, soilSize, graphics.anisotropy) },
      gCrackTile: { value: new THREE.Vector4(so.crackTile, Math.cos(crackRot), Math.sin(crackRot),
        Math.min(1, texelK * so.crackLowResFade)) },
      gCrackWear: { value: new THREE.Vector4(so.crackPresence[0], so.crackPresence[1], so.wear.range[0], so.wear.range[1]) },
      gWearTile: { value: new THREE.Vector2(so.wear.long, so.wear.short) },
      gSplit: { value: split ? new THREE.Vector4(split.a, split.b, split.c, Math.max(split.soft ?? 0, 0.01)) : new THREE.Vector4() },
    });
    this.material = new THREE.MeshLambertMaterial({ color: 0xffffff });
    this.material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, uniforms);
      shader.vertexShader = shader.vertexShader.replace('#include <common>', VERT_PARS).replace('#include <begin_vertex>', VERT_MAIN);
      shader.fragmentShader = shader.fragmentShader.replace('#include <common>', FRAG_PARS).replace('#include <map_fragment>', FRAG_MAIN)
        .replace('#include <normal_fragment_maps>', FRAG_NORMAL);
    };
    this.material.customProgramCacheKey = () => 'crewMapGround';
    this.material.defines = {};
    if (planet.ground.curve) this.material.defines.G_CURVED = '';   // [C52]
    if (split) this.material.defines.G_SPLIT = '';                  // [C129] faction sides
    this.setRelief(graphics.relief);

    const margin = ground.margin ?? cfg.defaultMargin;
    const size = half * 2 + margin * 2;
    const curve = planet.ground.curve ?? null;
    // [C52] curved horizon (MAP_SETTINGS ground.curve): segmented plane bent once on the CPU (groundDrop)
    this.geometry = curve ? curvedPlane(size, cfg.curveSegments, curve) : new THREE.PlaneGeometry(size, size);
    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.rotation.x = -Math.PI / 2;
    this.mesh.name = 'mapGroundPlane';
    this.group.add(this.mesh);

    this.markings = [];
    this.#buildMarkings(ground, planet.ground.markings, cfg);
  }

  /** Surface mask: RGBA (R, G, B = layers 1..3), texels over the rects' bounding square + padding, blurred */
  #buildMask(ground, names, half, perM, m, split = null) {
    let x0 = -half, x1 = half, z0 = -half, z1 = half;
    for (const r of ground.rects ?? []) {
      x0 = Math.min(x0, r.x - r.w / 2); x1 = Math.max(x1, r.x + r.w / 2);
      z0 = Math.min(z0, r.z - r.d / 2); z1 = Math.max(z1, r.z + r.d / 2);
    }
    for (const s of ground.strokes ?? []) {   // [C129]
      for (const p of s.points) {
        x0 = Math.min(x0, p.x - s.width / 2); x1 = Math.max(x1, p.x + s.width / 2);
        z0 = Math.min(z0, p.z - s.width / 2); z1 = Math.max(z1, p.z + s.width / 2);
      }
    }
    x0 -= m.padding; z0 -= m.padding;
    const size = Math.max(x1 - x0, z1 - z0) + m.padding;
    const n = Math.max(16, Math.ceil(size * perM));
    const k = n / size;
    // one-hot layer per texel (0 = base), painted rect by rect
    const layer = new Uint8Array(n * n);
    for (const r of ground.rects ?? []) {
      const li = names.indexOf(r.surface);
      if (li < 0) continue;
      const ia = Math.max(0, Math.round((r.x - r.w / 2 - x0) * k)), ib = Math.min(n, Math.round((r.x + r.w / 2 - x0) * k));
      const ja = Math.max(0, Math.round((r.z - r.d / 2 - z0) * k)), jb = Math.min(n, Math.round((r.z + r.d / 2 - z0) * k));
      for (let j = ja; j < jb; j++) layer.fill(li, j * n + ia, j * n + ib);
    }
    // [C129] strokes: texels whose centre lies within width / 2 of a segment; `alt` on the split's side
    for (const s of ground.strokes ?? []) {
      const la = names.indexOf(s.surface), lb = s.alt ? names.indexOf(s.alt) : la;
      if (la < 0 && lb < 0) continue;
      const hw = s.width / 2, hw2 = hw * hw;
      for (let p = 0; p + 1 < s.points.length; p++) {
        const a = s.points[p], b = s.points[p + 1];
        const dx = b.x - a.x, dz = b.z - a.z, len2 = dx * dx + dz * dz;
        const ia = Math.max(0, Math.floor((Math.min(a.x, b.x) - hw - x0) * k)), ib = Math.min(n, Math.ceil((Math.max(a.x, b.x) + hw - x0) * k));
        const ja = Math.max(0, Math.floor((Math.min(a.z, b.z) - hw - z0) * k)), jb = Math.min(n, Math.ceil((Math.max(a.z, b.z) + hw - z0) * k));
        for (let j = ja; j < jb; j++) {
          const z = z0 + (j + 0.5) / k;
          for (let i = ia; i < ib; i++) {
            const x = x0 + (i + 0.5) / k;
            const t = len2 > 0 ? Math.min(1, Math.max(0, ((x - a.x) * dx + (z - a.z) * dz) / len2)) : 0;
            const ex = x - a.x - dx * t, ez = z - a.z - dz * t;
            if (ex * ex + ez * ez > hw2) continue;
            const li = split && split.a * x + split.b * z + split.c > 0 ? lb : la;
            if (li >= 0) layer[j * n + i] = li;
          }
        }
      }
    }
    let a = new Float32Array(n * n * 3), b = new Float32Array(n * n * 3);
    for (let i = 0; i < n * n; i++) if (layer[i] > 0) a[i * 3 + layer[i] - 1] = 1;
    for (let p = 0; p < m.blurPasses; p++) {   // 3 x 3 box blur, edges clamped
      for (let j = 0; j < n; j++) {
        for (let i = 0; i < n; i++) {
          for (let c = 0; c < 3; c++) {
            let s = 0;
            for (let dj = -1; dj <= 1; dj++) {
              const jj = Math.min(n - 1, Math.max(0, j + dj));
              for (let di = -1; di <= 1; di++) s += a[(jj * n + Math.min(n - 1, Math.max(0, i + di))) * 3 + c];
            }
            b[(j * n + i) * 3 + c] = s / 9;
          }
        }
      }
      const t = a; a = b; b = t;
    }
    const data = new Uint8Array(n * n * 4);
    for (let i = 0; i < n * n; i++) {
      data[i * 4] = Math.round(a[i * 3] * 255);
      data[i * 4 + 1] = Math.round(a[i * 3 + 1] * 255);
      data[i * 4 + 2] = Math.round(a[i * 3 + 2] * 255);
      data[i * 4 + 3] = 255;
    }
    // row j = z (texture v = (z - z0) / size, matching the shader's uv)
    const texture = new THREE.DataTexture(data, n, n, THREE.RGBAFormat, THREE.UnsignedByteType);
    texture.magFilter = THREE.LinearFilter;
    texture.minFilter = THREE.LinearFilter;
    texture.wrapS = texture.wrapT = THREE.ClampToEdgeWrapping;
    texture.needsUpdate = true;
    return { texture, x0, z0, size };
  }

  /** Dashed lines as flat quads, one merged mesh per colour, dashes only on their `on` surface */
  #buildMarkings(ground, colors, cfg) {
    const byColor = new Map();
    const mk = cfg.markings;
    for (const line of ground.markings ?? []) {
      const on = line.on ?? cfg.defaultMarkingSurface;
      const len = Math.hypot(line.x2 - line.x1, line.z2 - line.z1);
      if (len <= 0) continue;
      const ux = (line.x2 - line.x1) / len, uz = (line.z2 - line.z1) / len;
      const hw = line.width / 2;
      const step = line.dash + line.gap;
      let list = byColor.get(line.color);
      if (!list) byColor.set(line.color, list = []);
      for (let s = 0; s + line.dash <= len + 1e-6; s += step) {
        const cx = line.x1 + ux * (s + line.dash / 2), cz = line.z1 + uz * (s + line.dash / 2);
        if (surfaceAt(ground, cx, cz) !== on) continue;
        const ax = line.x1 + ux * s, az = line.z1 + uz * s;
        const bx = ax + ux * line.dash, bz = az + uz * line.dash;
        // corners (left / right of the dash), counter-clockwise seen from above
        list.push(ax + uz * hw, az - ux * hw, bx + uz * hw, bz - ux * hw, bx - uz * hw, bz + ux * hw, ax - uz * hw, az + ux * hw);
      }
    }
    for (const [color, quads] of byColor) {
      const count = quads.length / 8;
      if (!count) continue;
      const pos = new Float32Array(count * 4 * 3);
      const nor = new Float32Array(count * 4 * 3);
      const idx = new Uint32Array(count * 6);
      for (let q = 0; q < count; q++) {
        for (let c = 0; c < 4; c++) {
          pos[(q * 4 + c) * 3] = quads[q * 8 + c * 2];
          pos[(q * 4 + c) * 3 + 1] = mk.lift;
          pos[(q * 4 + c) * 3 + 2] = quads[q * 8 + c * 2 + 1];
          nor[(q * 4 + c) * 3 + 1] = 1;
        }
        const v = q * 4;
        idx.set([v, v + 2, v + 1, v, v + 3, v + 2], q * 6);
      }
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      geometry.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
      geometry.setIndex(new THREE.BufferAttribute(idx, 1));
      geometry.computeBoundingSphere();
      const material = new THREE.MeshLambertMaterial({
        color: colors[color] ?? colors.line, side: THREE.DoubleSide,
        polygonOffset: true, polygonOffsetFactor: mk.polygonOffsetFactor, polygonOffsetUnits: mk.polygonOffsetUnits,
      });
      const mesh = new THREE.Mesh(geometry, material);
      mesh.name = `mapMarkings:${color}`;
      this.markings.push(mesh);
      this.group.add(mesh);
    }
  }

  /** [C28b] Fake relief of the soil surfaces on / off (GRAPHICS.map.relief; recompiles once) */
  setRelief(on) {
    const defines = this.material.defines;
    if (!!on === ('G_RELIEF' in defines)) return;
    if (on) defines.G_RELIEF = '';
    else delete defines.G_RELIEF;
    this.material.needsUpdate = true;
  }

  /** Receive the sun's shadows (the materials recompile once) */
  setShadows(on) {
    this.mesh.receiveShadow = on;
    for (const m of this.markings) m.receiveShadow = on;
  }

  /** Materials of the ground (recompile after a shadow change) */
  materials() {
    return [this.material, ...this.markings.map((m) => m.material)];
  }

  dispose() {
    this.group.removeFromParent();
    this.geometry.dispose();
    this.material.dispose();
    this.mask.texture.dispose();
    for (const m of this.markings) { m.geometry.dispose(); m.material.dispose(); }
    this.markings.length = 0;
    releaseGroundTextures();   // GPU copies only; the pixel data stays cached for the next map
  }
}
