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
import * as THREE from 'three';
import { getGroundTextures, releaseGroundTextures } from './assets/groundTextures.js';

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

float gEdgeW(float w, float n) {
  float s = w + (n - 0.5) * gEdge.x * 4.0 * w * (1.0 - w);
  return smoothstep(0.5 - gEdge.y, 0.5 + gEdge.y, s) * step(0.002, w);
}
`;

const FRAG_MAIN = /* glsl */`
#include <map_fragment>
{
  vec4 d1 = texture2D(gDetail1, vGroundXZ / gScales.x);
  vec4 d2 = texture2D(gDetail2, vGroundXZ / gScales.y);
  float macro = texture2D(gDetail1, vGroundXZ / gScales.z).b;
  vec3 m = texture2D(gMask, (vGroundXZ - gMaskRect.xy) * gMaskRect.z).rgb;
  float n = d1.b;
  vec3 col = gLayer(0, d1, d2);
  col = mix(col, gLayer(1, d1, d2), gEdgeW(m.r, n));
  col = mix(col, gLayer(2, d1, d2), gEdgeW(m.g, n));
  col = mix(col, gLayer(3, d1, d2), gEdgeW(m.b, n));
  col *= 1.0 + (macro - 0.5) * gScales.w;
  diffuseColor.rgb *= col;
}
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

export class MapGround {
  /**
   * @param {object} opts
   * @param {object} opts.ground    arena.ground
   * @param {number} opts.half      half size of the arena (m)
   * @param {object} opts.planet    MAP_PLANETS[arena.planet]
   * @param {object} opts.graphics  GRAPHICS.map[effectDensity] (mapGraphics())
   * @param {object} opts.cfg       MAP_GROUND
   */
  constructor({ ground, half, planet, graphics, cfg }) {
    this.group = new THREE.Group();
    this.group.name = 'mapGround';
    const palette = planet.ground.surfaces;
    // layer 0 = base, 1..3 = the other surfaces in order of first use
    const names = [ground.base];
    for (const r of ground.rects ?? []) {
      if (names.includes(r.surface)) continue;
      if (names.length > cfg.maxOverlaySurfaces) { console.error(`[map] ground: more than ${cfg.maxOverlaySurfaces} surfaces besides the base, "${r.surface}" ignored`); continue; }
      names.push(r.surface);
    }
    const recipe = (name) => {
      const s = palette[name];
      if (!s) console.error(`[map] ground: surface "${name}" is not in the planet palette`);
      return s ?? Object.values(palette)[0];
    };
    const colA = [], colB = [], p1 = [], p2 = [];
    for (let i = 0; i < LAYERS; i++) {
      const s = recipe(names[Math.min(i, names.length - 1)]);
      colA.push(new THREE.Color(s.colorA));
      colB.push(new THREE.Color(s.colorB));
      p1.push(new THREE.Vector4(s.blotch, s.grain, s.pebbles, s.scratches));
      p2.push(new THREE.Vector4(s.slabs, s.slabTone, s.cracks, s.stains));
    }

    this.mask = this.#buildMask(ground, names, half, graphics.maskTexelsPerM, cfg.mask);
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
    this.material = new THREE.MeshLambertMaterial({ color: 0xffffff });
    this.material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, uniforms);
      shader.vertexShader = shader.vertexShader.replace('#include <common>', VERT_PARS).replace('#include <begin_vertex>', VERT_MAIN);
      shader.fragmentShader = shader.fragmentShader.replace('#include <common>', FRAG_PARS).replace('#include <map_fragment>', FRAG_MAIN);
    };
    this.material.customProgramCacheKey = () => 'crewMapGround';

    const margin = ground.margin ?? cfg.defaultMargin;
    const size = half * 2 + margin * 2;
    this.geometry = new THREE.PlaneGeometry(size, size);
    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.rotation.x = -Math.PI / 2;
    this.mesh.name = 'mapGroundPlane';
    this.group.add(this.mesh);

    this.markings = [];
    this.#buildMarkings(ground, planet.ground.markings, cfg);
  }

  /** Surface mask: RGBA (R, G, B = layers 1..3), texels over the rects' bounding square + padding, blurred */
  #buildMask(ground, names, half, perM, m) {
    let x0 = -half, x1 = half, z0 = -half, z1 = half;
    for (const r of ground.rects ?? []) {
      x0 = Math.min(x0, r.x - r.w / 2); x1 = Math.max(x1, r.x + r.w / 2);
      z0 = Math.min(z0, r.z - r.d / 2); z1 = Math.max(z1, r.z + r.d / 2);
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
