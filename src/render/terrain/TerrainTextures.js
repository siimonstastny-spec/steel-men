// Steel Men – [K11-terrain] procedural detail textures of the terrain (visual only, never read by the simulation).
// Two seamless RGBA DataTextures generated once (seeded, cached until the config changes), shared by every planet –
// the colours come from the layer uniforms (TerrainMaterial), these hold only "shape" values 0..1:
//   detail1 (fine tile, TERRAIN_LOOK.detail.fineScale units): R grain fbm, G pebble domes, B blotch fbm, A scratches
//   detail2 (coarse tile = TERRAIN_LOOK.detail.coarseCells map cells): R slab joints, G slab tone, B cracks, A tufts
import * as THREE from 'three';

// ---------------------------------------------------------------- seeded helpers (no Math.random)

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

function toTexture(channels, s, anisotropy) {
  const data = new Uint8Array(s * s * 4);
  for (let i = 0; i < s * s; i++) {
    for (let c = 0; c < 4; c++) data[i * 4 + c] = Math.round(Math.min(1, Math.max(0, channels[c][i])) * 255);
  }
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
      const fade = Math.sin(Math.PI * t / steps); // thin at both ends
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

/** Soft round blobs with inner grain (grass tufts / clumps) */
function drawTufts(out, s, cfg, rand, seed) {
  for (let k = 0; k < cfg.count; k++) {
    const cx = rand() * s, cy = rand() * s;
    const r = (cfg.radius[0] + rand() * (cfg.radius[1] - cfg.radius[0])) * s;
    const str = 0.55 + rand() * 0.45;
    const ri = Math.ceil(r);
    for (let oy = -ri; oy <= ri; oy++) {
      for (let ox = -ri; ox <= ri; ox++) {
        const d = Math.hypot(ox, oy) / r;
        if (d >= 1) continue;
        const ix = wrap(Math.floor(cx) + ox, s), iy = wrap(Math.floor(cy) + oy, s);
        const blades = 0.55 + 0.45 * hash(ix, iy, seed); // per-texel speckle = blades
        const w = Math.pow(1 - d, cfg.power) * str * blades;
        const i = iy * s + ix;
        if (w > out[i]) out[i] = w;
      }
    }
  }
}

function generateDetail1(cfg) {
  const s = cfg.size, seed = cfg.seed;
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
  drawScratches(scratches, s, cfg.scratches, rng(seed + 5));
  return [grain, pebbles, blotch, scratches];
}

function generateDetail2(cfg) {
  const s = cfg.size, seed = cfg.seed + 50;
  const joints = new Float32Array(s * s), tone = new Float32Array(s * s);
  const cracks = new Float32Array(s * s), tufts = new Float32Array(s * s);
  const sl = cfg.slabs, ck = cfg.cracks;
  const slabs = cfg.coarseCells;
  const slabPx = s / slabs;
  const w = [0, 0, 0];
  for (let y = 0; y < s; y++) {
    const v = (y + 0.5) / s;
    for (let x = 0; x < s; x++) {
      const u = (x + 0.5) / s;
      const i = y * s + x;
      // slabs: one per map cell, some split in half; joint width chipped by noise
      const sx = Math.floor((x + 0.5) / slabPx), sy = Math.floor((y + 0.5) / slabPx);
      let lx = x + 0.5 - sx * slabPx, ly = y + 0.5 - sy * slabPx;
      let wX = slabPx, wY = slabPx, sub = 0;
      if (hash(sx, sy, seed) < sl.splitChance) {
        if (hash(sx, sy, seed + 1) < 0.5) { wX = slabPx / 2; if (lx >= wX) { lx -= wX; sub = 1; } } else { wY = slabPx / 2; if (ly >= wY) { ly -= wY; sub = 2; } }
      }
      const edge = Math.min(lx, wX - lx, ly, wY - ly);
      const jw = sl.jointWidth * (1 + (fbm(u, v, sl.chipPeriod, 3, seed + 2) - 0.5) * sl.chip * 2);
      joints[i] = 1 - smoothstep(jw * 0.5, jw + 1, edge);
      tone[i] = hash(sx * 4 + sub, sy, seed + 3);
      // cracks: Worley cell borders on warped coordinates, only where a presence noise allows them
      const wu = u + (fbm(u, v, ck.warpPeriod, 3, seed + 4) - 0.5) * ck.warp;
      const wv = v + (fbm(u, v, ck.warpPeriod, 3, seed + 5) - 0.5) * ck.warp;
      worley(wu, wv, ck.cells, seed + 6, w);
      const widthCells = ck.width / (s / ck.cells);
      let line = 1 - smoothstep(0, widthCells, w[1] - w[0]);
      line *= smoothstep(ck.presence, ck.presence + 0.15, fbm(u, v, ck.presencePeriod, 3, seed + 7));
      worley(wu, wv, ck.cells * 2, seed + 8, w);
      let fine = 1 - smoothstep(0, widthCells * 1.2, w[1] - w[0]);
      fine *= smoothstep(ck.presence + 0.1, ck.presence + 0.25, fbm(u, v, ck.presencePeriod * 2, 3, seed + 9)) * ck.fineStrength;
      cracks[i] = Math.max(line, fine);
    }
  }
  drawTufts(tufts, s, cfg.tufts, rng(seed + 10), seed + 11);
  return [joints, tone, cracks, tufts];
}

// ---------------------------------------------------------------- cache

let cache = null; // { key, d1, d2 }

/**
 * The two detail textures for the TERRAIN_LOOK.detail config (generated on the first call, then cached; a changed config
 * rebuilds them and frees the old ones). Load-time work only.
 * @param {object} cfg  TERRAIN_LOOK.detail
 * @returns {{ d1: THREE.DataTexture, d2: THREE.DataTexture }}
 */
export function getDetailTextures(cfg) {
  const key = JSON.stringify(cfg);
  if (cache?.key === key) return cache;
  disposeDetailTextures();
  cache = {
    key,
    d1: toTexture(generateDetail1(cfg), cfg.size, cfg.anisotropy),
    d2: toTexture(generateDetail2(cfg), cfg.size, cfg.anisotropy),
  };
  return cache;
}

/** Frees the cached detail textures (the next getDetailTextures generates them again) */
export function disposeDetailTextures() {
  if (!cache) return;
  cache.d1.dispose();
  cache.d2.dispose();
  cache = null;
}
