// STEEL MEN: Crew - procedural ground detail textures of the big maps (block C28). Copied once from the RTS
// (../steel-mans/src/render/terrain/TerrainTextures.js, [K11-terrain]) and cut down / changed for Crew: two seamless RGBA
// DataTextures of "shape" values 0..1 (the colours come from the surface recipes of the planet, MapGround):
//   detail1 (fine tile):   R grain fbm, G pebble domes, B blotch fbm, A scratches
//   detail2 (coarse tile): R slab joints, G slab tone, B cracks, A stains (oil spots)
//   soil (block C28b):     R height, G stone tone, B clods, A grain (surfaces with a soil recipe)
//   cracks (block C28b):   R wandering cracks (soil recipes with cracks, i.e. asphalt)
// Seeded (no Math.random), generated once per texture size and kept: the pixel data stays cached, release() frees only
// the GPU copies (the next arena uploads them again without generating). Load-time work only, never per frame.
import * as THREE from 'three';

// ---------------------------------------------------------------- seeded helpers

function hash(ix, iy, seed) {
  let h = (Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed, 0x27d4eb2d)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const wrap = (i, p) => ((i % p) + p) % p;
const smooth = (t) => t * t * (3 - 2 * t);
const smoothstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/** Periodic value noise; x, y in lattice units, period p lattice cells */
function vnoise(x, y, p, seed) {
  const xi = Math.floor(x), yi = Math.floor(y);
  const u = smooth(x - xi), v = smooth(y - yi);
  const x0 = wrap(xi, p), y0 = wrap(yi, p), x1 = (x0 + 1) % p, y1 = (y0 + 1) % p;
  const a = hash(x0, y0, seed), b = hash(x1, y0, seed), c = hash(x0, y1, seed), d = hash(x1, y1, seed);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

/** Periodic fbm over the unit tile (u, v in 0..1), base period `period` lattice cells */
function fbm(u, v, period, octaves, seed) {
  let sum = 0, amp = 0.5, norm = 0, p = period;
  for (let o = 0; o < octaves; o++) {
    sum += vnoise(u * p, v * p, p, seed + o * 101) * amp;
    norm += amp;
    amp *= 0.5;
    p *= 2;
  }
  return sum / norm;
}

/** Periodic Worley: writes F1, F2 (cell units) and the nearest cell id into out[0..2]; grid g cells per tile */
function worley(u, v, g, seed, out) {
  const x = u * g, y = v * g;
  const xi = Math.floor(x), yi = Math.floor(y);
  let f1 = 9, f2 = 9, id = 0;
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const cx = xi + dx, cy = yi + dy;
      const wx = wrap(cx, g), wy = wrap(cy, g);
      const px = cx + hash(wx, wy, seed), py = cy + hash(wx, wy, seed + 7);
      const ddx = px - x, ddy = py - y;
      const d = Math.sqrt(ddx * ddx + ddy * ddy);
      if (d < f1) { f2 = f1; f1 = d; id = wy * g + wx; } else if (d < f2) f2 = d;
    }
  }
  out[0] = f1; out[1] = f2; out[2] = id;
}

function normalize(arr) {
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < arr.length; i++) { if (arr[i] < lo) lo = arr[i]; if (arr[i] > hi) hi = arr[i]; }
  const k = hi > lo ? 1 / (hi - lo) : 0;
  for (let i = 0; i < arr.length; i++) arr[i] = (arr[i] - lo) * k;
}

function toBytes(channels, s) {
  const data = new Uint8Array(s * s * 4);
  for (let i = 0; i < s * s; i++) {
    for (let c = 0; c < 4; c++) data[i * 4 + c] = Math.round(Math.min(1, Math.max(0, channels[c][i])) * 255);
  }
  return data;
}

function toTexture(data, s, anisotropy) {
  const tex = new THREE.DataTexture(data, s, s, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = anisotropy;
  tex.needsUpdate = true;
  return tex;
}

// ---------------------------------------------------------------- channels

/** Short soft lines (scratches) drawn with wrap-around */
function drawScratches(out, s, cfg, rand) {
  for (let k = 0; k < cfg.count; k++) {
    const x0 = rand() * s, y0 = rand() * s;
    const len = (cfg.length[0] + rand() * (cfg.length[1] - cfg.length[0])) * s;
    const ang = rand() * Math.PI * 2;
    const val = cfg.strength[0] + rand() * (cfg.strength[1] - cfg.strength[0]);
    const steps = Math.ceil(len * 2);
    const dx = Math.cos(ang) * len / steps, dy = Math.sin(ang) * len / steps;
    for (let t = 0; t <= steps; t++) {
      const fade = Math.sin(Math.PI * t / steps);
      const px = x0 + dx * t, py = y0 + dy * t;
      const ix = Math.floor(px), iy = Math.floor(py);
      for (let oy = -1; oy <= 1; oy++) {
        for (let ox = -1; ox <= 1; ox++) {
          const d = Math.hypot(ix + ox + 0.5 - px, iy + oy + 0.5 - py);
          const w = Math.max(0, 1 - d / cfg.width) * val * fade;
          const i = wrap(iy + oy, s) * s + wrap(ix + ox, s);
          if (w > out[i]) out[i] = w;
        }
      }
    }
  }
}

/** Soft round spots with a noisy rim (oil / water stains) */
function drawStains(out, s, cfg, rand, seed) {
  for (let k = 0; k < cfg.count; k++) {
    const cx = rand() * s, cy = rand() * s;
    const r = (cfg.radius[0] + rand() * (cfg.radius[1] - cfg.radius[0])) * s;
    const str = cfg.strength[0] + rand() * (cfg.strength[1] - cfg.strength[0]);
    const ri = Math.ceil(r * 1.3);
    for (let oy = -ri; oy <= ri; oy++) {
      for (let ox = -ri; ox <= ri; ox++) {
        const ix = wrap(Math.floor(cx) + ox, s), iy = wrap(Math.floor(cy) + oy, s);
        const rim = 1 + (fbm(ix / s, iy / s, 16, 2, seed + k) - 0.5) * 0.6;
        const d = Math.hypot(ox, oy) / (r * rim);
        if (d >= 1) continue;
        const w = smoothstep(1, 0.35, d) * str;
        const i = iy * s + ix;
        if (w > out[i]) out[i] = w;
      }
    }
  }
}

function generateDetail1(cfg, s, px) {
  const seed = cfg.seed;
  const grain = new Float32Array(s * s), pebbles = new Float32Array(s * s);
  const blotch = new Float32Array(s * s), scratches = new Float32Array(s * s);
  const w = [0, 0, 0];
  const pb = cfg.pebbles;
  for (let y = 0; y < s; y++) {
    const v = (y + 0.5) / s;
    for (let x = 0; x < s; x++) {
      const u = (x + 0.5) / s;
      const i = y * s + x;
      grain[i] = fbm(u, v, cfg.grain.period, cfg.grain.octaves, seed + 1);
      blotch[i] = fbm(u, v, cfg.blotch.period, cfg.blotch.octaves, seed + 2);
      worley(u, v, pb.cells, seed + 3, w);
      const id = w[2];
      if (hash(id, 0, seed + 4) < pb.chance) {
        const rad = pb.radius[0] + hash(id, 1, seed + 4) * (pb.radius[1] - pb.radius[0]);
        const d = w[0] / rad;
        pebbles[i] = d < 1 ? Math.sqrt(1 - d * d) : 0;
      }
    }
  }
  normalize(grain);
  normalize(blotch);
  for (let i = 0; i < s * s; i++) blotch[i] = smoothstep(cfg.blotch.contrast, 1 - cfg.blotch.contrast, blotch[i]);
  drawScratches(scratches, s, { ...cfg.scratches, width: cfg.scratches.width * Math.max(1, px) }, rng(seed + 5));
  return [grain, pebbles, blotch, scratches];
}

function generateDetail2(cfg, s, px) {
  const seed = cfg.seed + 50;
  const joints = new Float32Array(s * s), tone = new Float32Array(s * s);
  const cracks = new Float32Array(s * s), stains = new Float32Array(s * s);
  const sl = cfg.slabs, ck = cfg.cracks;
  const slabPx = s / sl.cells;
  const jointPx = sl.jointWidth * px;
  const crackPx = ck.width * px;
  const w = [0, 0, 0];
  for (let y = 0; y < s; y++) {
    const v = (y + 0.5) / s;
    for (let x = 0; x < s; x++) {
      const u = (x + 0.5) / s;
      const i = y * s + x;
      // slabs: sl.cells x sl.cells per tile, some split in half; joint width chipped by noise
      const sx = Math.floor((x + 0.5) / slabPx), sy = Math.floor((y + 0.5) / slabPx);
      let lx = x + 0.5 - sx * slabPx, ly = y + 0.5 - sy * slabPx;
      let wX = slabPx, wY = slabPx, sub = 0;
      if (hash(sx, sy, seed) < sl.splitChance) {
        if (hash(sx, sy, seed + 1) < 0.5) { wX = slabPx / 2; if (lx >= wX) { lx -= wX; sub = 1; } } else { wY = slabPx / 2; if (ly >= wY) { ly -= wY; sub = 2; } }
      }
      const edge = Math.min(lx, wX - lx, ly, wY - ly);
      const jw = jointPx * (1 + (fbm(u, v, sl.chipPeriod, 3, seed + 2) - 0.5) * sl.chip * 2);
      joints[i] = 1 - smoothstep(jw * 0.5, jw + px, edge);
      tone[i] = hash(sx * 4 + sub, sy, seed + 3);
      // cracks: Worley cell borders on warped coordinates, only where a presence noise allows them
      const wu = u + (fbm(u, v, ck.warpPeriod, 3, seed + 4) - 0.5) * ck.warp;
      const wv = v + (fbm(u, v, ck.warpPeriod, 3, seed + 5) - 0.5) * ck.warp;
      worley(wu, wv, ck.cells, seed + 6, w);
      const widthCells = crackPx / (s / ck.cells);
      let line = 1 - smoothstep(0, widthCells, w[1] - w[0]);
      line *= smoothstep(ck.presence, ck.presence + 0.15, fbm(u, v, ck.presencePeriod, 3, seed + 7));
      worley(wu, wv, ck.cells * 2, seed + 8, w);
      let fine = 1 - smoothstep(0, widthCells * 1.2, w[1] - w[0]);
      fine *= smoothstep(ck.presence + 0.1, ck.presence + 0.25, fbm(u, v, ck.presencePeriod * 2, 3, seed + 9)) * ck.fineStrength;
      cracks[i] = Math.max(line, fine);
    }
  }
  drawStains(stains, s, cfg.stains, rng(seed + 10), seed + 11);
  return [joints, tone, cracks, stains];
}

/**
 * [C28b] Soil (trodden earth / gravel): R height (clods + grain + stones), G stone tone (0 = no stone, else 0.3..1),
 * B clods, A grain. Stones are discs splatted from the 3 x 3 neighbouring cells of a jittered grid (each disc is whole:
 * no Voronoi borders), with a wobbly outline and a dome profile; two stone sizes.
 */
function generateSoil(cfg, s) {
  const seed = cfg.seed;
  const tile = cfg.tileA;
  const height = new Float32Array(s * s), tone = new Float32Array(s * s);
  const clods = new Float32Array(s * s), grain = new Float32Array(s * s);
  const H = cfg.height;
  for (let y = 0; y < s; y++) {
    const v = (y + 0.5) / s;
    for (let x = 0; x < s; x++) {
      const u = (x + 0.5) / s;
      const i = y * s + x;
      clods[i] = fbm(u, v, cfg.clods.period, cfg.clods.octaves, seed + 1);
      grain[i] = fbm(u, v, cfg.grain.period, cfg.grain.octaves, seed + 2);
    }
  }
  normalize(clods);
  normalize(grain);
  const stoneH = new Float32Array(s * s);
  cfg.stones.forEach((st, k) => {
    const g = st.cells;
    const sd = seed + 10 + k * 20;
    const cellPx = s / g;
    for (let cy = 0; cy < g; cy++) {
      for (let cx = 0; cx < g; cx++) {
        if (hash(cx, cy, sd) >= st.chance) continue;
        const px = (cx + hash(cx, cy, sd + 1)) * cellPx, py = (cy + hash(cx, cy, sd + 2)) * cellPx;
        const r = (st.radius[0] + hash(cx, cy, sd + 3) * (st.radius[1] - st.radius[0])) / tile * s;   // px
        const h = st.height[0] + hash(cx, cy, sd + 4) * (st.height[1] - st.height[0]);
        const t = 0.3 + 0.7 * hash(cx, cy, sd + 5);
        const p1 = hash(cx, cy, sd + 6) * Math.PI * 2, p2 = hash(cx, cy, sd + 7) * Math.PI * 2;
        const reach = Math.ceil(r * (1 + cfg.wobble) + 1);
        for (let oy = -reach; oy <= reach; oy++) {
          for (let ox = -reach; ox <= reach; ox++) {
            const ix = Math.floor(px) + ox, iy = Math.floor(py) + oy;
            const dx = ix + 0.5 - px, dy = iy + 0.5 - py;
            const ang = Math.atan2(dy, dx);
            const re = r * (1 + cfg.wobble * (0.6 * Math.sin(3 * ang + p1) + 0.4 * Math.sin(5 * ang + p2)));
            const d = Math.hypot(dx, dy) / Math.max(re, 0.5);
            if (d >= 1) continue;
            const dome = Math.sqrt(1 - d * d) * h;
            const j = wrap(iy, s) * s + wrap(ix, s);
            if (dome > stoneH[j]) { stoneH[j] = dome; tone[j] = t; }
          }
        }
      }
    }
  });
  for (let i = 0; i < s * s; i++) height[i] = clods[i] * H.clods + grain[i] * H.grain + stoneH[i] * H.stones;
  return [height, tone, clods, grain];
}

/** Soft dot of radius `width` px (max-blended, wrap-around) */
function stamp(out, s, px, py, width, value) {
  const reach = Math.ceil(width) + 1;
  const ix = Math.floor(px), iy = Math.floor(py);
  for (let oy = -reach; oy <= reach; oy++) {
    for (let ox = -reach; ox <= reach; ox++) {
      const d = Math.hypot(ix + ox + 0.5 - px, iy + oy + 0.5 - py);
      const w = Math.max(0, 1 - d / width) * value;
      const i = wrap(iy + oy, s) * s + wrap(ix + ox, s);
      if (w > out[i]) out[i] = w;
    }
  }
}

/** One wandering crack (1 px steps, smoothly changing direction, thinner ends), with short branches */
function drawCrack(out, s, x, y, angle, len, width, value, cfg, rand, depth) {
  const steps = Math.max(2, Math.ceil(len));
  const branchP = depth === 0 ? cfg.branches / steps : 0;
  let px = x, py = y, a = angle, turn = 0;
  for (let t = 0; t <= steps; t++) {
    turn = turn * 0.85 + (rand() - 0.5) * cfg.wander;
    a += turn * 0.3;
    px += Math.cos(a);
    py += Math.sin(a);
    const end = Math.min(1, t / (steps * 0.15 + 1), (steps - t) / (steps * 0.3 + 1));
    stamp(out, s, px, py, width * (0.55 + 0.45 * end), value * (0.4 + 0.6 * end));
    if (rand() < branchP) {
      const side = rand() < 0.5 ? -1 : 1;
      drawCrack(out, s, px, py, a + side * (0.5 + rand() * 0.6), len * (0.2 + rand() * 0.3), width * 0.75, value * 0.8,
        cfg, rand, depth + 1);
    }
  }
}

/** [C28b] Cracks (asphalt): R = sparse wandering cracks with branches; G, B, A unused */
function generateCracks(cfg, s, px) {
  const c = cfg.cracks;
  const out = new Float32Array(s * s);
  const rand = rng(c.seed);
  const width = c.width * Math.max(1, px);
  for (let k = 0; k < c.count; k++) {
    const x = rand() * s, y = rand() * s;
    const len = (c.length[0] + rand() * (c.length[1] - c.length[0])) * s;
    const value = c.strength[0] + rand() * (c.strength[1] - c.strength[0]);
    drawCrack(out, s, x, y, rand() * Math.PI * 2, len, width, value, c, rand, 0);
  }
  const zero = new Float32Array(s * s);
  return [out, zero, zero, zero];
}

// ---------------------------------------------------------------- cache

const cache = new Map();   // `${size}|${config}` -> { d1, d2 } (textures keep their pixel data)

/**
 * The two detail textures for a texture size (px side, GRAPHICS.map.groundTexture) and MAP_GROUND (generated on the
 * first call for that size, then cached).
 * @param {object} ground       MAP_GROUND
 * @param {number} size         px side
 * @param {number} anisotropy
 * @returns {{ d1: THREE.DataTexture, d2: THREE.DataTexture }}
 */
export function getGroundTextures(ground, size, anisotropy) {
  const key = `${size}|${JSON.stringify(ground.detail)}`;
  let entry = cache.get(key);
  if (!entry) {
    const px = size / ground.referenceSize;   // px values of the config are for referenceSize
    entry = {
      d1: toTexture(toBytes(generateDetail1(ground.detail, size, px), size), size, anisotropy),
      d2: toTexture(toBytes(generateDetail2(ground.detail, size, px), size), size, anisotropy),
    };
    cache.set(key, entry);
  }
  entry.d1.anisotropy = entry.d2.anisotropy = anisotropy;
  return entry;
}

const soilCache = new Map();   // `${size}|${config}` -> texture

/**
 * [C28b] The soil texture for a texture size and MAP_GROUND (generated on the first call for that size, then cached)
 * @returns {THREE.DataTexture}
 */
export function getSoilTexture(ground, size, anisotropy) {
  const key = `${size}|${JSON.stringify(ground.soil)}`;
  let tex = soilCache.get(key);
  if (!tex) {
    tex = toTexture(toBytes(generateSoil(ground.soil, size), size), size, anisotropy);
    soilCache.set(key, tex);
  }
  tex.anisotropy = anisotropy;
  return tex;
}

const crackCache = new Map();   // `${size}|${config}` -> texture

/** [C28b] The cracks texture for a texture size and MAP_GROUND (generated once per size, then cached) */
export function getCrackTexture(ground, size, anisotropy) {
  const key = `${size}|${JSON.stringify(ground.soil.cracks)}`;
  let tex = crackCache.get(key);
  if (!tex) {
    tex = toTexture(toBytes(generateCracks(ground.soil, size, size / ground.referenceSize), size), size, anisotropy);
    crackCache.set(key, tex);
  }
  tex.anisotropy = anisotropy;
  return tex;
}

/** Frees the GPU copies of every cached detail texture (the pixel data stays: the next use uploads it again) */
export function releaseGroundTextures() {
  for (const e of cache.values()) { e.d1.dispose(); e.d2.dispose(); }
  for (const t of soilCache.values()) t.dispose();
  for (const t of crackCache.values()) t.dispose();
}
