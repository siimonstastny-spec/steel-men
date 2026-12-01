// Steel Men – SOL1 solar interlude: procedural textures painted into canvases (no downloaded images).
// Equirectangular maps are sampled on the unit sphere with seeded 3D value noise, so there is no seam at the poles or at
// the date line. Every function returns plain canvases; SolarScene wraps them in CanvasTextures and disposes them.
// Noise internals (octaves, frequencies) are algorithm constants here; colours and strengths come from SOLAR_INTERLUDE.

const TAU = Math.PI * 2;
const CRATERS_ROCKY = 110;     // crater count on rocky worlds …
const CRATERS_MOON = 70;       // … and on the Moon
const CRATER_MIN = 0.03;       // crater radius range (chord length on the unit sphere)
const CRATER_MAX = 0.16;

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hashString(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

/** Seeded 3D value noise in [0, 1] + fbm. */
export function makeNoise(seed) {
  const rand = mulberry32(seed);
  const perm = new Uint8Array(512);
  const vals = new Float32Array(256);
  for (let i = 0; i < 256; i++) { perm[i] = i; vals[i] = rand(); }
  for (let i = 255; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); const t = perm[i]; perm[i] = perm[j]; perm[j] = t; }
  for (let i = 0; i < 256; i++) perm[i + 256] = perm[i];
  const fade = (t) => t * t * t * (t * (t * 6 - 15) + 10);
  const lerp = (a, b, t) => a + (b - a) * t;
  function n3(x, y, z) {
    const xf = Math.floor(x); const yf = Math.floor(y); const zf = Math.floor(z);
    const xi = xf & 255; const yi = yf & 255; const zi = zf & 255;
    const u = fade(x - xf); const v = fade(y - yf); const w = fade(z - zf);
    const a = perm[xi] + yi; const b = perm[xi + 1] + yi;
    const aa = perm[a] + zi; const ab = perm[a + 1] + zi; const ba = perm[b] + zi; const bb = perm[b + 1] + zi;
    return lerp(
      lerp(lerp(vals[perm[aa]], vals[perm[ba]], u), lerp(vals[perm[ab]], vals[perm[bb]], u), v),
      lerp(lerp(vals[perm[aa + 1]], vals[perm[ba + 1]], u), lerp(vals[perm[ab + 1]], vals[perm[bb + 1]], u), v),
      w);
  }
  function fbm(x, y, z, oct) {
    let s = 0; let a = 0.5; let norm = 0;
    for (let i = 0; i < oct; i++) { s += a * n3(x, y, z); norm += a; x = x * 2.02 + 7.3; y = y * 2.02 + 1.7; z = z * 2.02 + 4.1; a *= 0.5; }
    return s / norm;
  }
  return { n3, fbm };
}

const hexRgb = (hex) => {
  const v = parseInt(String(hex).replace('#', ''), 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
};
const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const smooth = (e0, e1, x) => { const t = clamp01((x - e0) / (e1 - e0)); return t * t * (3 - 2 * t); };
/** Writes the colour of `ramp` (array of rgb) at t ∈ [0,1] into out[o..o+2] multiplied by `k`. */
function rampInto(ramp, t, out, o, k = 1) {
  t = clamp01(t) * (ramp.length - 1);
  const i = Math.min(ramp.length - 2, Math.floor(t)); const f = t - i;
  const a = ramp[i]; const b = ramp[i + 1];
  out[o] = (a[0] + (b[0] - a[0]) * f) * k;
  out[o + 1] = (a[1] + (b[1] - a[1]) * f) * k;
  out[o + 2] = (a[2] + (b[2] - a[2]) * f) * k;
}
function mixInto(out, o, rgb, t) {
  out[o] += (rgb[0] - out[o]) * t; out[o + 1] += (rgb[1] - out[o + 1]) * t; out[o + 2] += (rgb[2] - out[o + 2]) * t;
}

function newCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
}

/**
 * Paints an equirect map: fn(nx, ny, nz, col, emi, o) fills col (rgb 0..255, alpha in col[o+3]) and emi (rgb) at offset o.
 * Returns { map, emissive } canvases (emissive only when wanted).
 */
function paintSphere(w, fn, wantEmissive) {
  const h = w >> 1;
  const map = newCanvas(w, h);
  const ctx = map.getContext('2d');
  const img = ctx.createImageData(w, h);
  const d = img.data;
  let emi = null; let ectx = null; let eimg = null; let ed = null;
  if (wantEmissive) { emi = newCanvas(w, h); ectx = emi.getContext('2d'); eimg = ectx.createImageData(w, h); ed = eimg.data; }
  const col = new Float32Array(4); const e = new Float32Array(3);
  for (let y = 0; y < h; y++) {
    const lat = (0.5 - (y + 0.5) / h) * Math.PI;
    const cl = Math.cos(lat); const ny = Math.sin(lat);
    for (let x = 0; x < w; x++) {
      const lon = ((x + 0.5) / w) * TAU;
      // three's SphereGeometry: u = 0 at -X going towards +Z … keep the same orientation (−cos, sin)
      const nx = -Math.cos(lon) * cl; const nz = Math.sin(lon) * cl;
      col[3] = 255; e[0] = 0; e[1] = 0; e[2] = 0;
      fn(nx, ny, nz, col, e);
      const i = (y * w + x) * 4;
      d[i] = col[0]; d[i + 1] = col[1]; d[i + 2] = col[2]; d[i + 3] = col[3];
      if (ed) { ed[i] = e[0]; ed[i + 1] = e[1]; ed[i + 2] = e[2]; ed[i + 3] = 255; }
    }
  }
  ctx.putImageData(img, 0, 0);
  if (ectx) ectx.putImageData(eimg, 0, 0);
  return { map, emissive: emi };
}

function makeCraters(rand, count) {
  const list = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    const z = rand() * 2 - 1; const a = rand() * TAU; const r = Math.sqrt(1 - z * z);
    const size = CRATER_MIN + (CRATER_MAX - CRATER_MIN) * Math.pow(rand(), 2.2);
    list[i * 4] = r * Math.cos(a); list[i * 4 + 1] = z; list[i * 4 + 2] = r * Math.sin(a); list[i * 4 + 3] = size;
  }
  return list;
}
/** Multiplier from craters at a point: dark bowls, bright rims. */
function craterShade(craters, nx, ny, nz) {
  let k = 1;
  for (let i = 0; i < craters.length; i += 4) {
    const dx = nx - craters[i]; const dy = ny - craters[i + 1]; const dz = nz - craters[i + 2];
    const r = craters[i + 3];
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 > r * r * 1.6) continue;
    const q = Math.sqrt(d2) / r;
    if (q < 0.85) k *= 0.72 + 0.28 * q * q;
    else if (q < 1.22) k *= 1 + 0.22 * (1 - Math.abs(q - 1.0) / 0.22);
  }
  return k;
}

const stateOf = (pal, state) => pal[state] || pal.normal;

/**
 * [SOL1-2] Crack network = iso-line f = 0.5 of an fbm value (value-noise fbm clusters around 0.5, so the old ridged
 * 1 − |2f − 1| threshold covered most of the surface). Returns 0..1 line strength for the half width `w`.
 */
const isoLine = (f, w) => 1 - smooth(0, w, Math.abs(f - 0.5));
/** Crack width + emissive strength of a state (0 = no lava). */
const lavaOf = (lava, state) => (state === 'scorched' ? { k: lava.scorched, w: lava.scorchedWidth }
  : state === 'hot' ? { k: lava.hot, w: lava.hotWidth } : { k: 0, w: 0 });

// ---------------------------------------------------------------------------------------------------------------------
/** Rocky world (Mercury, Moon): craters, mottled regolith, glowing cracks when hot / scorched. */
export function paintRocky(width, seed, palettes, state, lava, isMoon = false) {
  const pal = (isMoon ? palettes.moon : palettes.rocky);
  const ramp = stateOf(pal, state).map(hexRgb);
  const lavaRgb = hexRgb(palettes.rocky.lava);
  const nz = makeNoise(seed);
  const craters = makeCraters(mulberry32(seed ^ 0x9e3779b9), isMoon ? CRATERS_MOON : CRATERS_ROCKY);
  const { k: lavaK, w: lavaW } = isMoon ? { k: 0, w: 0 } : lavaOf(lava, state);
  const scorched = state === 'scorched';
  return paintSphere(width, (x, y, z, col, e) => {
    const base = nz.fbm(x * 2.6, y * 2.6, z * 2.6, 5);
    const det = nz.fbm(x * 11 + 3, y * 11, z * 11, 3);
    const maria = smooth(0.42, 0.62, nz.fbm(x * 1.2 + 9, y * 1.2, z * 1.2, 3));
    rampInto(ramp, base * 0.75 + det * 0.25 + (isMoon ? -0.25 * maria : 0), col, 0, craterShade(craters, x, y, z));
    if (lavaK > 0) {
      // hot: a thin network of glowing hairline cracks on intact ground; scorched: wide molten rifts + lava lakes
      const f = nz.fbm(x * 3.4 + 20, y * 3.4, z * 3.4, 4);
      const crack = isoLine(f, lavaW);
      const glow = isoLine(f, lavaW * 3) * (scorched ? 0.45 : 0.18);
      const lakes = scorched ? smooth(0.66, 0.74, nz.fbm(x * 2 + 41, y * 2, z * 2, 3)) : 0;
      const t = Math.min(1, crack + glow + lakes);
      const dark = (scorched ? 0.7 : 0.35) * Math.max(crack, lakes);
      col[0] *= 1 - dark; col[1] *= 1 - dark; col[2] *= 1 - dark;
      e[0] = lavaRgb[0] * t * lavaK; e[1] = lavaRgb[1] * t * lavaK; e[2] = lavaRgb[2] * t * lavaK;
    }
  }, lavaK > 0);
}

/** Cloud world (Venus): swirled bands; scorched = cloud cover burnt to dark haze with glowing lava fields. */
export function paintClouds(width, seed, palettes, state, lava) {
  const pal = palettes.clouds;
  const ramp = stateOf(pal, state).map(hexRgb);
  const lavaRgb = hexRgb(pal.lava);
  const nz = makeNoise(seed);
  // [SOL1-2] hot = only a warmer cloud palette (+ the heat glow shell in SolarScene); lava only when scorched
  const lavaK = state === 'scorched' ? lava.scorched : 0;
  return paintSphere(width, (x, y, z, col, e) => {
    const q = nz.fbm(x * 1.6, y * 1.6, z * 1.6, 4);
    const q2 = nz.fbm(x * 2.2 + 5, y * 2.2, z * 2.2, 3);
    const v = nz.fbm(x * 1.3 + q * 1.8, y * 5.5 + q2 * 1.2, z * 1.3 + q * 1.8, 5);
    rampInto(ramp, v * 1.15 - 0.08, col, 0, 1);
    if (lavaK > 0) {
      const f = nz.fbm(x * 4 + 30, y * 4, z * 4, 4);
      const t = Math.min(1, smooth(0.64, 0.74, f) + isoLine(f, lava.scorchedWidth) * 0.7);
      e[0] = lavaRgb[0] * t * lavaK; e[1] = lavaRgb[1] * t * lavaK; e[2] = lavaRgb[2] * t * lavaK;
    }
  }, lavaK > 0);
}

/** Earth-like world: oceans, continents by latitude, ice caps, city lights; hot = lower seas, deserts, no ice. */
export function paintEarth(width, seed, palettes, state, lava, lightsK) {
  const pal = palettes.earth;
  const s = stateOf(pal, state);
  const deep = hexRgb(s.deep); const shallow = hexRgb(s.shallow);
  const land = s.land.map(hexRgb); const ice = s.ice ? hexRgb(s.ice) : null;
  const lightsRgb = hexRgb(palettes.lights); const lavaRgb = hexRgb(pal.lava);
  const nz = makeNoise(seed);
  const lights = state === 'scorched' ? 0 : state === 'hot' ? lightsK * 0.6 : lightsK;
  const lavaK = state === 'scorched' ? lava.scorched : 0;
  return paintSphere(width, (x, y, z, col, e) => {
    const w = nz.fbm(x * 1.4 + 11, y * 1.4, z * 1.4, 3) - 0.5;
    const hgt = nz.fbm(x * 1.7 + w, y * 1.7 + w, z * 1.7 - w, 6);
    const lat = Math.abs(y);
    if (hgt < s.sea) {
      const t = smooth(s.sea - 0.14, s.sea, hgt);
      col[0] = deep[0] + (shallow[0] - deep[0]) * t; col[1] = deep[1] + (shallow[1] - deep[1]) * t; col[2] = deep[2] + (shallow[2] - deep[2]) * t;
    } else {
      const k = (hgt - s.sea) / (1 - s.sea);
      const dry = smooth(0.15, 0.4, 0.5 - Math.abs(lat - 0.3)) * 0.35;
      rampInto(land, k * 1.8 + dry + (nz.n3(x * 30, y * 30, z * 30) - 0.5) * 0.15, col, 0, 1);
      if (lights > 0) {
        const city = smooth(0.58, 0.7, nz.fbm(x * 9 + 40, y * 9, z * 9, 3)) * smooth(0.62, 0.8, nz.n3(x * 90, y * 90, z * 90));
        const t = city * lights * (1 - smooth(0.7, 0.85, lat));
        e[0] = lightsRgb[0] * t; e[1] = lightsRgb[1] * t; e[2] = lightsRgb[2] * t;
      }
    }
    if (ice) {
      const edge = 0.8 + (nz.n3(x * 8, y * 8, z * 8) - 0.5) * 0.12;
      const t = smooth(edge, edge + 0.04, lat);
      if (t > 0) mixInto(col, 0, ice, t);
    }
    if (lavaK > 0) {
      const t = isoLine(nz.fbm(x * 3 + 60, y * 3, z * 3, 4), lava.scorchedWidth);
      e[0] = lavaRgb[0] * t * lavaK; e[1] = lavaRgb[1] * t * lavaK; e[2] = lavaRgb[2] * t * lavaK;
    }
  }, lights > 0 || lavaK > 0);
}

/** Cloud layer for Earth (RGBA, alpha = cover). */
export function paintEarthClouds(width, seed, palettes, state) {
  const pal = palettes.earth;
  const rgb = hexRgb(state === 'normal' ? pal.clouds : pal.hotClouds);
  const cover = state === 'normal' ? 0.9 : state === 'hot' ? 0.5 : 0.15;
  const nz = makeNoise(seed ^ 0x51ed27);
  return paintSphere(width, (x, y, z, col) => {
    const w = nz.fbm(x * 2 + 3, y * 2, z * 2, 3);
    const v = nz.fbm(x * 2.6 + w * 1.4, y * 4.2 + w, z * 2.6 + w * 1.4, 5);
    const band = 0.85 + 0.15 * Math.cos(y * 9);
    col[0] = rgb[0]; col[1] = rgb[1]; col[2] = rgb[2];
    col[3] = 255 * smooth(0.5, 0.74, v * band) * cover;
  }, false).map;
}

/** Mars-like world: rust plains, dark regions, a canyon belt, polar ice; colony lights grow with ark traffic. */
export function paintMars(width, seed, palettes, state, lava, lightsK) {
  const pal = palettes.mars;
  const ramp = stateOf(pal, state).map(hexRgb);
  const ice = hexRgb(pal.ice); const lightsRgb = hexRgb(palettes.lights); const lavaRgb = hexRgb(pal.lava);
  const nz = makeNoise(seed);
  const lavaK = state === 'scorched' ? lava.scorched : 0;
  return paintSphere(width, (x, y, z, col, e) => {
    const base = nz.fbm(x * 2.2, y * 2.2, z * 2.2, 5);
    const dark = smooth(0.45, 0.6, nz.fbm(x * 1.3 + 8, y * 1.3, z * 1.3, 4));
    rampInto(ramp, base * 0.9 + 0.25 - dark * 0.35, col, 0, 1);
    const lat = Math.abs(y);
    const canyon = isoLine(nz.fbm(x * 3 + 2, y * 9, z * 3, 3), 0.012) * (1 - smooth(0.12, 0.3, lat));
    col[0] *= 1 - 0.45 * canyon; col[1] *= 1 - 0.5 * canyon; col[2] *= 1 - 0.5 * canyon;
    if (state !== 'scorched') {
      const edge = 0.86 + (nz.n3(x * 7, y * 7, z * 7) - 0.5) * 0.1;
      const t = smooth(edge, edge + 0.035, lat);
      if (t > 0) mixInto(col, 0, ice, t * (state === 'hot' ? 0.5 : 1));
    }
    if (lightsK > 0) {
      const city = smooth(0.6, 0.72, nz.fbm(x * 8 + 50, y * 8, z * 8, 3)) * smooth(0.6, 0.78, nz.n3(x * 85, y * 85, z * 85));
      const t = city * lightsK * (1 - smooth(0.55, 0.7, lat));
      e[0] = lightsRgb[0] * t; e[1] = lightsRgb[1] * t; e[2] = lightsRgb[2] * t;
    }
    if (lavaK > 0) {
      const t = isoLine(nz.fbm(x * 3 + 70, y * 3, z * 3, 4), lava.scorchedWidth);
      e[0] += lavaRgb[0] * t * lavaK; e[1] += lavaRgb[1] * t * lavaK; e[2] += lavaRgb[2] * t * lavaK;
    }
  }, lightsK > 0 || lavaK > 0);
}

/** Gas giant: turbulent latitude bands and a big storm oval. */
export function paintGas(width, seed, palettes) {
  const ramp = palettes.gas.normal.map(hexRgb);
  const storm = ramp[ramp.length - 1];
  const bands = ramp.slice(0, 3);
  const nz = makeNoise(seed);
  return paintSphere(width, (x, y, z, col) => {
    const turb = nz.fbm(x * 3, y * 3, z * 3, 4) - 0.5;
    const b = y * 8 + turb * 1.3;
    const v = 0.5 + 0.5 * Math.sin(b * 2.4) * (0.7 + 0.3 * Math.sin(b * 0.9 + 1));
    rampInto(bands, v * 0.85 + nz.fbm(x * 6, y * 20, z * 6, 3) * 0.2, col, 0, 1);
    const dx = (x + 0.55) / 0.22; const dy = (y + 0.32) / 0.11; const dz = (z - 0.75) / 0.3;
    const sd = dx * dx + dy * dy + dz * dz * 0.2;
    if (sd < 1.5) mixInto(col, 0, storm, smooth(1.5, 0.6, sd) * 0.85);
  }, false).map;
}

/**
 * [PRO1-4] Planetary ring strip (width × 1 px stored as 4 rows, u = 0 inner edge … 1 outer edge): banded alpha with a gap and soft edges.
 * @param {string} color base colour hex @param {number} [alpha] peak alpha
 */
export function paintRings(width, seed, color, alpha = 0.85) {
  const c = document.createElement('canvas');
  c.width = width; c.height = 4;
  const g = c.getContext('2d');
  const rgb = hexRgb(color);
  const rand = mulberry32(seed);
  const p1 = rand() * 6; const p2 = rand() * 6;
  for (let x = 0; x < width; x++) {
    const u = x / (width - 1);
    const bands = 0.62 + 0.28 * Math.sin(u * 58 + p1) + 0.14 * Math.sin(u * 17 + p2) + (rand() - 0.5) * 0.12;
    const gap = u > 0.6 && u < 0.65 ? 0.08 : 1;
    const edge = Math.min(1, u / 0.06) * Math.min(1, (1 - u) / 0.1);
    const a = Math.max(0, Math.min(1, bands * gap * edge)) * alpha;
    const sh = 0.82 + 0.18 * Math.sin(u * 31 + p2);
    g.fillStyle = `rgba(${Math.round(rgb[0] * sh)},${Math.round(rgb[1] * sh)},${Math.round(rgb[2] * sh)},${a.toFixed(3)})`;
    g.fillRect(x, 0, 1, 4);
  }
  return c;
}

/** Dim background sky: coloured nebula clouds concentrated along a tilted galactic band. */
export function paintNebula(width, seed, colors, band) {
  const ramp = colors.map(hexRgb);
  const nz = makeNoise(seed);
  const bx = band[0]; const by = band[1]; const bz = band[2];
  return paintSphere(width, (x, y, z, col) => {
    const dp = x * bx + y * by + z * bz;
    const bandK = Math.exp(-(dp * dp) / 0.06);
    const n = nz.fbm(x * 2.2, y * 2.2, z * 2.2, 5);
    const n2 = nz.fbm(x * 4 + 9, y * 4, z * 4, 4);
    const dens = smooth(0.35, 0.85, n) * (0.25 + 0.75 * bandK);
    rampInto(ramp, dens * (0.7 + 0.5 * n2), col, 0, 1);
  }, false).map;
}

/** Soft round glow for sprites (white, alpha falloff). */
export function paintGlow(size = 128) {
  const c = newCanvas(size, size);
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.18, 'rgba(255,255,255,0.65)');
  g.addColorStop(0.45, 'rgba(255,255,255,0.16)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  return c;
}
