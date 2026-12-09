// STEEL MEN: Crew - the shell of a bunker map (block C53, Shaft 9): rock walls of the arena's `grid` and the ceiling at
// arena.ceiling. Visual only - the collision is the arena's `obstacles` (grid rock, mapLayout.js gridRockBoxes) and the
// simulation's ceiling slab (src/sim/world.js).
//
//   const shell = new BunkerShell({ arena, textureSize, anisotropy });   // GRAPHICS.map groundTexture / anisotropy
//   scene.add(shell.group);  shell.stats -> { meshes, triangles }
//   shell.dispose();
//
// Rock: only the faces of rock cells (and of the arena border) that look into a free cell, merged along each grid line
// into long quads -> ONE mesh. Ceiling: ONE plane facing down. Both use seeded procedural DataTextures (colour + emissive
// light strips baked in, MAP_BUNKER) instead of point lights: the bunker is meant to be the cheapest map (no sky, no sun,
// no shadows). Built once at load; nothing per frame.
import * as THREE from 'three';
import { MAP_BUNKER } from '../../config.js';

const ROCK = '#';

// ---------------------------------------------------------------- seeded texture helpers (load time only)

function hash(ix, iy, seed) {
  let h = (Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed, 0x27d4eb2d)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

const wrap = (i, p) => ((i % p) + p) % p;
const smooth = (t) => t * t * (3 - 2 * t);

/** Periodic value noise over the unit tile (u, v in 0..1), period p cells */
function vnoise(u, v, p, seed) {
  const x = u * p, y = v * p;
  const xi = Math.floor(x), yi = Math.floor(y);
  const fx = smooth(x - xi), fy = smooth(y - yi);
  const x0 = wrap(xi, p), y0 = wrap(yi, p), x1 = (x0 + 1) % p, y1 = (y0 + 1) % p;
  const a = hash(x0, y0, seed), b = hash(x1, y0, seed), c = hash(x0, y1, seed), d = hash(x1, y1, seed);
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
}

/** Octaves of periodic noise (MAP_BUNKER.octaves weights; octave k: frequency p * 2^k, seed + k), 0..1 */
function fbm(u, v, p, seed) {
  const w = MAP_BUNKER.octaves;
  let sum = 0;
  for (let k = 0; k < w.length; k++) sum += vnoise(u, v, p * (1 << k), seed + k) * w[k];
  return sum;
}

const clamp01 = (t) => Math.min(1, Math.max(0, t));

/** Base tone mix of a noise value (MAP_BUNKER.contrast / contrastShift; put() clamps) */
const tone = (n) => n * MAP_BUNKER.contrast - MAP_BUNKER.contrastShift;

/** Writes colour hex a mixed towards hex b by t (0..1) into the RGBA array at i (sRGB bytes, as the texture is tagged) */
function put(data, i, a, b, t) {
  const k = clamp01(t);
  for (let c = 0; c < 3; c++) {
    const sh = 16 - c * 8, ca = (a >> sh) & 255, cb = (b >> sh) & 255;
    data[i + c] = Math.round(ca + (cb - ca) * k);
  }
  data[i + 3] = 255;
}

/** Mixes the pixel at i towards hex b by t */
function tint(data, i, b, t) {
  const k = clamp01(t);
  for (let c = 0; c < 3; c++) data[i + c] = Math.round(data[i + c] + (((b >> (16 - c * 8)) & 255) - data[i + c]) * k);
}

/** Distance (in tile shares) of t to the nearest multiple of 1 / n */
const lineDist = (t, n) => { const k = t * n; return Math.abs(k - Math.round(k)) / n; };

function makeTexture(data, size, anisotropy, repeatV) {
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = repeatV ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = anisotropy;
  tex.needsUpdate = true;
  return tex;
}

/** Rock wall tile (u = one grid cell along the wall, v = floor .. ceiling): colour map and emissive (strip) map */
function rockTextures(size, anisotropy) {
  const r = MAP_BUNKER.rock, s = r.strip, seed = MAP_BUNKER.seed;
  const col = new Uint8Array(size * size * 4), emi = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    const v = (y + 0.5) / size;
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size, i = (y * size + x) * 4;
      const n = fbm(u, v, r.noiseScale, seed);
      put(col, i, r.dark, r.light, tone(n));
      // formwork joints, pilaster with rebar ends at the cell edge, rust streaks below the rebar, grime at the foot
      if (lineDist(v, r.joints) < r.jointWidth / 2) put(col, i, r.joint, r.joint, 0);
      const edge = Math.min(u, 1 - u);
      if (edge < r.ribWidth / 2) {
        put(col, i, r.rib, r.dark, n * r.ribNoise);
        if (lineDist(v, r.joints * 2) < r.rebarHeight && edge < r.rebarWidth) put(col, i, r.rust, r.rust, 0);
      } else if (edge < r.ribWidth && vnoise(u * r.rustStretch, v, r.rustCells, seed + r.rustSeedOffset) > r.rustThreshold) {
        tint(col, i, r.rust, r.rustTint);
      }
      if (v < r.grimeHeight) tint(col, i, r.grime, (1 - v / r.grimeHeight) * (r.grimeBase + n * (1 - r.grimeBase)));
      // light strip in its housing
      const inBand = v >= s.from && v <= s.to;
      const housing = v >= s.from - s.housingPadV && v <= s.to + s.housingPadV
        && u >= s.start - s.housingPadU && u <= s.end + s.housingPadU;
      if (housing) put(col, i, s.housing, s.housing, 0);
      const lit = inBand && u >= s.start && u <= s.end;
      if (lit) put(col, i, 0xffffff, 0xffffff, 0);
      const e = lit ? 255 : 0;
      emi[i] = e; emi[i + 1] = e; emi[i + 2] = e; emi[i + 3] = 255;
    }
  }
  return { map: makeTexture(col, size, anisotropy, false), emissiveMap: makeTexture(emi, size, anisotropy, false) };
}

/** Ceiling tile (MAP_BUNKER.ceilingTile square): slab panels, beams along the edges, light strips */
function ceilingTextures(size, anisotropy) {
  const c = MAP_BUNKER.ceiling, seed = MAP_BUNKER.seed + MAP_BUNKER.ceilingSeedOffset;
  const col = new Uint8Array(size * size * 4), emi = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    const v = (y + 0.5) / size;
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size, i = (y * size + x) * 4;
      const n = fbm(u, v, c.noiseScale, seed);
      put(col, i, c.dark, c.panel, tone(n));
      if (lineDist(u, c.seams) < c.seamWidth / 2 || lineDist(v, c.seams) < c.seamWidth / 2) put(col, i, c.seam, c.seam, 0);
      if (Math.min(u, 1 - u) < c.ribWidth / 2 || Math.min(v, 1 - v) < c.ribWidth / 2) put(col, i, c.rib, c.dark, n * c.ribNoise);
      let lit = false;
      for (const sv of c.strips) {
        const d = Math.abs(v - sv);
        if (u < c.stripStart - c.housingPadU || u > c.stripEnd + c.housingPadU) continue;
        if (d < c.stripWidth / 2 + c.housingPadV) put(col, i, c.housing, c.housing, 0);
        if (d < c.stripWidth / 2 && u >= c.stripStart && u <= c.stripEnd) lit = true;
      }
      if (lit) put(col, i, 0xffffff, 0xffffff, 0);
      const e = lit ? 255 : 0;
      emi[i] = e; emi[i + 1] = e; emi[i + 2] = e; emi[i + 3] = 255;
    }
  }
  return { map: makeTexture(col, size, anisotropy, true), emissiveMap: makeTexture(emi, size, anisotropy, true) };
}

// ---------------------------------------------------------------- geometry

/**
 * Wall quads of the grid: [x0, z0, x1, z1] (bottom edge, its front faces the free side: direction (x1-x0, z1-z0) x up =
 * the normal) for every run of free cells along a grid line whose neighbour across that line is rock or outside the grid.
 */
export function bunkerWallQuads(arena) {
  const g = arena.grid, rows = g.rows, n = rows.length, cs = g.cell, o = -arena.size / 2;
  const rockAt = (r, c) => r < 0 || r >= n || c < 0 || c >= rows[r].length || rows[r][c] === ROCK;
  const quads = [];
  // faces along rows (normal +z: rock to the north; -z: rock to the south) and along columns (+x / -x)
  for (const dr of [-1, 1]) {
    for (let r = 0; r < n; r++) {
      let c0 = -1;
      for (let c = 0; c <= rows[r].length; c++) {
        const face = c < rows[r].length && !rockAt(r, c) && rockAt(r + dr, c);
        if (face && c0 < 0) c0 = c;
        if (!face && c0 >= 0) {
          const z = o + (dr < 0 ? r : r + 1) * cs, xa = o + c0 * cs, xb = o + c * cs;
          quads.push(dr < 0 ? [xa, z, xb, z] : [xb, z, xa, z]);   // north wall faces +z: left to right along +x
          c0 = -1;
        }
      }
    }
  }
  const cols = rows[0]?.length ?? 0;
  for (const dc of [-1, 1]) {
    for (let c = 0; c < cols; c++) {
      let r0 = -1;
      for (let r = 0; r <= n; r++) {
        const face = r < n && !rockAt(r, c) && rockAt(r, c + dc);
        if (face && r0 < 0) r0 = r;
        if (!face && r0 >= 0) {
          const x = o + (dc < 0 ? c : c + 1) * cs, za = o + r0 * cs, zb = o + r * cs;
          quads.push(dc < 0 ? [x, zb, x, za] : [x, za, x, zb]);   // west wall faces +x: runs along -z
          r0 = -1;
        }
      }
    }
  }
  return quads;
}

function wallGeometry(quads, top) {
  const n = quads.length;
  const pos = new Float32Array(n * 12), nor = new Float32Array(n * 12), uv = new Float32Array(n * 8);
  const idx = new Uint16Array(n * 6);
  const tile = MAP_BUNKER.wallTile;
  quads.forEach(([x0, z0, x1, z1], q) => {
    const len = Math.hypot(x1 - x0, z1 - z0), dx = (x1 - x0) / len, dz = (z1 - z0) / len;
    const nx = -dz, nz = dx;   // (dx, 0, dz) x (0, 1, 0)
    const u0 = (x0 * dx + z0 * dz) / tile, u1 = u0 + len / tile, vt = top / (top - MAP_BUNKER.seamLift);
    const p = q * 12, t = q * 8, b = q * 4;
    pos.set([x0, 0, z0, x1, 0, z1, x1, top, z1, x0, top, z0], p);
    for (let k = 0; k < 4; k++) nor.set([nx, 0, nz], p + k * 3);
    uv.set([u0, 0, u1, 0, u1, vt, u0, vt], t);
    idx.set([b, b + 1, b + 2, b, b + 2, b + 3], q * 6);
  });
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  geo.computeBoundingSphere();
  return geo;
}

function ceilingGeometry(size, height) {
  const span = size + MAP_BUNKER.ceilingOverhang * 2;
  const geo = new THREE.PlaneGeometry(span, span);
  geo.rotateX(Math.PI / 2);                 // the plane's +z front turns to face down
  geo.translate(0, height, 0);
  const uv = geo.attributes.uv, k = span / MAP_BUNKER.ceilingTile;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * k, uv.getY(i) * k);
  return geo;
}

export class BunkerShell {
  /**
   * @param {object} opts
   * @param {object} opts.arena        arena data with `grid` (rock) and `ceiling` (m): rock walls up to `ceiling`, else
   *                                   grid.height; the ceiling plane only for a valid `ceiling` (= the simulation's slab)
   * @param {number} opts.textureSize  texture size (GRAPHICS.map.groundTexture)
   * @param {number} opts.anisotropy   GRAPHICS.map.anisotropy
   */
  constructor({ arena, textureSize, anisotropy }) {
    this.group = new THREE.Group();
    this.group.name = 'bunkerShell';
    this.group.matrixAutoUpdate = false;
    this.meshes = [];
    this.geometries = [];
    this.textures = [];
    this.materials = [];
    this.stats = { meshes: 0, triangles: 0 };
    const ceiling = Number.isFinite(arena.ceiling) && arena.ceiling > 0 ? arena.ceiling : null;
    const height = ceiling ?? arena.grid?.height;
    if (!(height > 0)) return;
    // whatever was made before an error is freed (the caller never gets the shell), then the error goes on
    try {
      if (arena.grid) {
        const quads = bunkerWallQuads(arena);
        if (quads.length) this.#add('bunkerRock', rockTextures(textureSize, anisotropy), () => wallGeometry(quads, height + MAP_BUNKER.seamLift));
      }
      // only a real ceiling (the simulation's slab, src/sim/world.js): never a visible ceiling the shots fly through
      if (ceiling !== null) this.#add('bunkerCeiling', ceilingTextures(textureSize, anisotropy), () => ceilingGeometry(arena.size, ceiling));
    } catch (err) {
      this.dispose();
      throw err;
    }
  }

  /** Textures are kept for dispose() first, then the geometry is built (makeGeometry) and the mesh added */
  #add(name, textures, makeGeometry) {
    this.textures.push(textures.map, textures.emissiveMap);
    const geometry = makeGeometry();
    this.geometries.push(geometry);
    const material = new THREE.MeshLambertMaterial({
      map: textures.map, emissiveMap: textures.emissiveMap,
      emissive: MAP_BUNKER.stripColor, emissiveIntensity: MAP_BUNKER.stripIntensity,
      // [C53 review] drawn over the coplanar grey boxes (rock / walls / ceiling slab) until they are hidden
      polygonOffset: true, polygonOffsetFactor: MAP_BUNKER.polygonOffsetFactor, polygonOffsetUnits: MAP_BUNKER.polygonOffsetUnits,
    });
    material.name = name;
    this.materials.push(material);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = name;
    mesh.matrixAutoUpdate = false;
    this.meshes.push(mesh);
    this.group.add(mesh);
    this.stats.meshes++;
    this.stats.triangles += geometry.index.count / 3;
  }

  dispose() {
    this.group.removeFromParent();
    for (const g of this.geometries) g.dispose();
    for (const m of this.materials) m.dispose();
    for (const t of this.textures) t.dispose();
    this.meshes.length = 0;
    this.geometries.length = 0;
    this.materials.length = 0;
    this.textures.length = 0;
  }
}
