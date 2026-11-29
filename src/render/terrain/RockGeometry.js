// Steel Men – [K11-terrain] natural rock geometry for walls, rock blocks and rubble (visual only; build / change time).
// Walls ('ridge' boxes, greedy rectangles of '#' cells) are displaced through a field rasterised from ALL visible wall
// pieces: signed distance to the open ground + smoothed wall height. Every vertex is moved by a function of its world
// position only, so adjacent pieces meet without seams or steps and only the real outside faces get relief:
// rounded / broken crest, uneven top, noisy faces leaning in, layered ledges, small overhangs, a spreading foot.
// Standalone rocks and rubble use the same displacement with a rounded-box distance of their own ("local" mode).
// Nav / LOS keep using the obstacle boxes: the crest stays around terrain + obstacle height (topNoise ±, crestDrop at faces).
// Deterministic: own seeded noise (no Math.random).
import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { boxBlur } from './TerrainMasks.js';

// ---------------------------------------------------------------- seeded 3D value noise

function hash3(x, y, z, seed) {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(z, 1440662683) + Math.imul(seed, 0x27d4eb2d)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

function noise3(x, y, z, seed) {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  let u = x - xi, v = y - yi, w = z - zi;
  u = u * u * (3 - 2 * u); v = v * v * (3 - 2 * v); w = w * w * (3 - 2 * w);
  const a0 = hash3(xi, yi, zi, seed), a1 = hash3(xi + 1, yi, zi, seed);
  const b0 = hash3(xi, yi + 1, zi, seed), b1 = hash3(xi + 1, yi + 1, zi, seed);
  const c0 = hash3(xi, yi, zi + 1, seed), c1 = hash3(xi + 1, yi, zi + 1, seed);
  const d0 = hash3(xi, yi + 1, zi + 1, seed), d1 = hash3(xi + 1, yi + 1, zi + 1, seed);
  const ab = a0 + (a1 - a0) * u, bb = b0 + (b1 - b0) * u, cb = c0 + (c1 - c0) * u, db = d0 + (d1 - d0) * u;
  const lo = ab + (bb - ab) * v, hi = cb + (db - cb) * v;
  return lo + (hi - lo) * w;
}

/** 3-octave fbm, 0..1 (≈ 0.5 mean); `scale` = feature size in units */
function fbm3(x, y, z, scale, seed) {
  const f = 1 / scale;
  return (noise3(x * f, y * f, z * f, seed) * 0.57 + noise3(x * f * 2.03, y * f * 2.03, z * f * 2.03, seed + 1) * 0.29
    + noise3(x * f * 4.1, y * f * 4.1, z * f * 4.1, seed + 2) * 0.14);
}

const smoothstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

// ---------------------------------------------------------------- wall field

/**
 * Distance / height field of the visible wall boxes.
 * @param {Array<{x:number,z:number,halfX:number,halfZ:number,height:number}>} boxes  visible wall pieces (world units)
 * @param {number} size  map size (square, centred on 0,0)
 * @param {object} cfg   ROCK_LOOK
 * @returns {object|null}  { n, texel, half, sd, h } (sd: units, + inside a wall; h: smoothed wall height); null without boxes
 */
export function buildRockField(boxes, size, cfg) {
  if (!boxes.length) return null;
  const n = Math.min(cfg.fieldMax, Math.ceil(size / cfg.fieldTexel));
  const texel = size / n;
  const half = size / 2;
  const N = n * n;
  const wall = new Uint8Array(N);
  const hs = new Float32Array(N), ms = new Float32Array(N);
  for (const b of boxes) {
    const x0 = Math.max(0, Math.ceil((b.x - b.halfX + half) / texel - 0.5));
    const x1 = Math.min(n - 1, Math.floor((b.x + b.halfX + half) / texel - 0.5));
    const z0 = Math.max(0, Math.ceil((b.z - b.halfZ + half) / texel - 0.5));
    const z1 = Math.min(n - 1, Math.floor((b.z + b.halfZ + half) / texel - 0.5));
    for (let tz = z0; tz <= z1; tz++) {
      for (let tx = x0; tx <= x1; tx++) {
        const i = tz * n + tx;
        wall[i] = 1; ms[i] = 1;
        if (b.height > hs[i]) hs[i] = b.height;
      }
    }
  }
  // chamfer distance (texels) to the other kind: din inside walls, dout outside
  const INF = 1e9, D = Math.SQRT2;
  const din = new Float32Array(N), dout = new Float32Array(N);
  for (let i = 0; i < N; i++) { din[i] = wall[i] ? INF : 0; dout[i] = wall[i] ? 0 : INF; }
  for (const d of [din, dout]) {
    for (let z = 0; z < n; z++) {
      for (let x = 0; x < n; x++) {
        const i = z * n + x;
        let v = d[i];
        if (v === 0) continue;
        if (x > 0) v = Math.min(v, d[i - 1] + 1);
        if (z > 0) {
          v = Math.min(v, d[i - n] + 1);
          if (x > 0) v = Math.min(v, d[i - n - 1] + D);
          if (x < n - 1) v = Math.min(v, d[i - n + 1] + D);
        }
        d[i] = v;
      }
    }
    for (let z = n - 1; z >= 0; z--) {
      for (let x = n - 1; x >= 0; x--) {
        const i = z * n + x;
        let v = d[i];
        if (v === 0) continue;
        if (x < n - 1) v = Math.min(v, d[i + 1] + 1);
        if (z < n - 1) {
          v = Math.min(v, d[i + n] + 1);
          if (x < n - 1) v = Math.min(v, d[i + n + 1] + D);
          if (x > 0) v = Math.min(v, d[i + n - 1] + D);
        }
        d[i] = v;
      }
    }
  }
  const sd = new Float32Array(N);
  const cap = (cfg.deepTo + cfg.deepMargin) * 2 + size / n * 4; // far values do not matter (beyond the deep threshold)
  for (let i = 0; i < N; i++) sd[i] = Math.max(-cap, Math.min(cap, (wall[i] ? din[i] - 0.5 : 0.5 - dout[i]) * texel));
  const tmp = new Float32Array(N);
  boxBlur(sd, tmp, n, 1); // softer gradient (chamfer steps)
  const r = Math.max(1, Math.round(cfg.heightBlur / texel));
  for (let p = 0; p < 2; p++) { boxBlur(hs, tmp, n, r); boxBlur(ms, tmp, n, r); }
  for (let i = 0; i < N; i++) hs[i] = ms[i] > 0.01 ? hs[i] / ms[i] : 0;
  return { n, texel, half, sd, h: hs };
}

function bilinear(arr, f, x, z) {
  const n = f.n;
  const fx = Math.min(n - 1, Math.max(0, (x + f.half) / f.texel - 0.5));
  const fz = Math.min(n - 1, Math.max(0, (z + f.half) / f.texel - 0.5));
  const x0 = Math.floor(fx), z0 = Math.floor(fz);
  const x1 = Math.min(n - 1, x0 + 1), z1 = Math.min(n - 1, z0 + 1);
  const u = fx - x0, v = fz - z0;
  const a = arr[z0 * n + x0], b = arr[z0 * n + x1], c = arr[z1 * n + x0], d = arr[z1 * n + x1];
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

// ---------------------------------------------------------------- geometry

const S = { sd: 0, dx: 0, dz: 0, h: 0 }; // sample scratch (build time, reused)

function sampleField(f, x, z, fallbackH) {
  const e = f.texel;
  S.sd = bilinear(f.sd, f, x, z);
  const gx = bilinear(f.sd, f, x + e, z) - bilinear(f.sd, f, x - e, z);
  const gz = bilinear(f.sd, f, x, z + e) - bilinear(f.sd, f, x, z - e);
  const l = Math.hypot(gx, gz);
  S.dx = l > 1e-6 ? -gx / l : 0; S.dz = l > 1e-6 ? -gz / l : 0; // outward = towards the open ground
  const h = bilinear(f.h, f, x, z);
  S.h = h > 0.1 ? h : fallbackH;
}

function sampleBox(lx, lz, hx, hz, cos, sin, h, roundShare) {
  const r = Math.min(hx, hz) * roundShare;
  const qx = Math.abs(lx) - hx + r, qz = Math.abs(lz) - hz + r;
  const ox = Math.max(qx, 0), oz = Math.max(qz, 0);
  const out = Math.hypot(ox, oz);
  S.sd = -(out + Math.min(Math.max(qx, qz), 0) - r);
  let dx, dz;
  if (out > 1e-6) { dx = ox / out * Math.sign(lx); dz = oz / out * Math.sign(lz); } else if (qx > qz) { dx = Math.sign(lx) || 1; dz = 0; } else { dx = 0; dz = Math.sign(lz) || 1; }
  S.dx = dx * cos - dz * sin; S.dz = dx * sin + dz * cos; // local → world (rotation about y)
  S.h = h;
}

const WELD_TOLERANCE = 1e-3; // units – shared edge vertices of neighbouring pieces are bit-identical; guards rounding only

// Vertex positions of one axis: the two ends plus every lattice point strictly between them. Walls use a world lattice
// aligned to the map cells (origin = -half, step = cell / latticePerCell), so neighbouring pieces share the vertices
// of their common edges (no T-junction cracks) and can be welded into one smooth surface.
const LATTICE_GAP = 0.25; // share of a step: a lattice point closer than this to an end is dropped (no sliver quads)

function axisList(a0, a1, origin, step) {
  const out = [a0];
  for (let k = Math.floor((a0 - origin) / step) + 1; ; k++) {
    const v = origin + k * step;
    if (v >= a1 - step * LATTICE_GAP) break;
    if (v > a0 + step * LATTICE_GAP) out.push(v);
  }
  out.push(a1);
  return out;
}

function uniformList(a0, a1, n) {
  const out = [];
  for (let i = 0; i <= n; i++) out.push(a0 + (a1 - a0) * i / n);
  return out;
}

const D = { x: 0, y: 0, z: 0, foot: 0 }; // displaced vertex scratch (build time, reused)

/** Displaces the undisplaced local point (lx, t, lz) of a standalone rock / rubble heap `o` into D (world position + foot) */
function displace(o, cfg, lx, t, lz, cos, sin) {
  const sh = cfg.shape;
  const wx = o.x + lx * cos - lz * sin, wz = o.z + lx * sin + lz * cos;
  sampleBox(lx, lz, o.halfX, o.halfZ, cos, sin, o.height, sh.roundShare);
  const ground = o.heightAt(wx, wz);
  const H = S.h;
  const inner = Math.max(S.sd, 0);
  const noiseAmp = cfg.noise ?? 1;
  const crest = 1 - cfg.crestDrop * (1 - smoothstep(0, cfg.crestWidth, inner));
  const plateau = cfg.plateauNoise * smoothstep(cfg.crestWidth, cfg.crestWidth * sh.plateauRamp, inner) * (fbm3(wx, 0, wz, cfg.plateauScale, o.seed + 41) - 0.5) * 2;
  const bumpTop = 1 + cfg.topNoise * noiseAmp * (fbm3(wx, 0, wz, cfg.topScale, o.seed) - 0.5) * 2 + plateau;
  const topY = o.base + H * crest * bumpTop; // above the rock's own (buried) base
  const y = o.base + t * (Math.max(topY, o.base + sh.minHeight) - o.base);
  const ta = Math.min(1, Math.max(0, (y - ground) / Math.max(H, sh.minHeight)));
  const edge = 1 - smoothstep(0, cfg.edgeBand, inner);
  let off = 0;
  if (edge > 0) off = edge * faceRelief(o, cfg, wx, y, wz, ta, noiseAmp);
  off += Math.min(S.sd, 0); // points outside the (rounded) shape are pulled onto it: round corners
  D.x = wx + S.dx * off; D.z = wz + S.dz * off; D.y = y;
  D.foot = 1 - smoothstep(0, cfg.footHeight, y - o.heightAt(D.x, D.z));
}

/** Is the wall face along the segment (ax, az) -> (bx, bz) inside the wall mass (a neighbouring piece covers it)? */
function hiddenFace(f, ax, az, bx, bz, cfg) {
  const len = Math.hypot(bx - ax, bz - az);
  if (len <= cfg.faceInset * 2) return false;
  const n = Math.max(2, Math.ceil(len / f.texel));
  for (let i = 0; i <= n; i++) {
    const k = (cfg.faceInset + (len - cfg.faceInset * 2) * i / n) / len;
    if (bilinear(f.sd, f, ax + (bx - ax) * k, az + (bz - az) * k) < cfg.faceHidden) return false;
  }
  return true;
}

/**
 * One rock piece as an indexed geometry in world coordinates (attributes: position, rockFoot; no normals – weld the
 * pieces of a mesh with finishRockGeometry). No bottom face (always buried); wall faces covered by a neighbouring
 * piece are left out.
 * @param {object} o
 * @param {number} o.x @param {number} o.z           centre
 * @param {number} o.halfX @param {number} o.halfZ   half sizes (before rotation)
 * @param {number} o.height                          obstacle height (above the terrain)
 * @param {number} o.base                            bottom y (buried)
 * @param {number} [o.rotation]                      radians about y (local mode)
 * @param {(x:number, z:number) => number} o.heightAt terrain height
 * @param {object|null} o.field                      buildRockField result (walls) or null (local rounded box)
 * @param {number} [o.cellSize]                      lattice cell of the walls (map grid cell)
 * @param {number} [o.origin]                        lattice origin (-half of the map)
 * @param {object} o.cfg                             ROCK_LOOK merged with the mode's overrides
 * @param {number} o.seed
 */
export function createRockGeometry(o) {
  if (o.field) return createWallRock(o);
  const cfg = o.cfg;
  const hx = o.halfX, hz = o.halfZ;
  const rot = o.rotation ?? 0, cos = Math.cos(rot), sin = Math.sin(rot);
  // local rocks / rubble: uniform grid (walls go through createWallRock)
  const xs = uniformList(-hx, hx, Math.max(2, Math.round(hx * 2 / cfg.localStep)));
  const zs = uniformList(-hz, hz, Math.max(2, Math.round(hz * 2 / cfg.localStep)));
  const ts = uniformList(0, 1, Math.max(cfg.minRows, Math.round(o.height / cfg.verticalStep)));
  const pos = [], foot = [], index = [];
  const P = { x: 0, t: 0, z: 0 };
  // grid of (rows × cols) displaced points; point(i, j) sets P = local (lx, t, lz); flip = winding
  const grid = (rows, cols, point, flip) => {
    const start = pos.length / 3;
    for (let i = 0; i < rows; i++) {
      for (let j = 0; j < cols; j++) {
        point(i, j);
        displace(o, cfg, P.x, P.t, P.z, cos, sin);
        pos.push(D.x, D.y, D.z);
        foot.push(D.foot);
      }
    }
    for (let i = 0; i < rows - 1; i++) {
      for (let j = 0; j < cols - 1; j++) {
        const a = start + i * cols + j, b = a + 1, c = a + cols, d = c + 1;
        if (flip) index.push(a, b, c, b, d, c); else index.push(a, c, b, b, c, d);
      }
    }
  };
  const top = ts.length - 1;
  // top: rows along z, cols along x (normal +y)
  grid(zs.length, xs.length, (i, j) => { P.x = xs[j]; P.z = zs[i]; P.t = 1; }, false);
  const f = o.field;
  const covered = (lxa, lza, lxb, lzb) => (f
    ? hiddenFace(f, o.x + lxa * cos - lza * sin, o.z + lxa * sin + lza * cos, o.x + lxb * cos - lzb * sin, o.z + lxb * sin + lzb * cos, cfg)
    : false);
  // sides: rows = height (t from the top down), cols along the edge; winding so the normal points out of the box
  if (!covered(-hx, hz, hx, hz)) grid(ts.length, xs.length, (i, j) => { P.x = xs[j]; P.z = hz; P.t = ts[top - i]; }, false);   // +z
  if (!covered(-hx, -hz, hx, -hz)) grid(ts.length, xs.length, (i, j) => { P.x = xs[j]; P.z = -hz; P.t = ts[top - i]; }, true); // -z
  if (!covered(hx, -hz, hx, hz)) grid(ts.length, zs.length, (i, j) => { P.x = hx; P.z = zs[j]; P.t = ts[top - i]; }, true);    // +x
  if (!covered(-hx, -hz, -hx, hz)) grid(ts.length, zs.length, (i, j) => { P.x = -hx; P.z = zs[j]; P.t = ts[top - i]; }, false); // -x
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('rockFoot', new THREE.Float32BufferAttribute(foot, 1));
  geo.setIndex(index);
  return geo;
}

// ---------------------------------------------------------------- walls: adaptive top (coarse deep inside)
// The top of a wall piece is a grid of map-lattice cells (cell = map cell, corners on the world lattice). A cell whose
// four corners lie deeper than deepTo + cell/2 + deepMargin inside the wall mass is drawn coarse (one quad), every
// other cell fine (latticePerCell² quads). Deep inside (inner ≥ deepTo) the crest height is the bilinear interpolation
// of the exact height at the lattice nodes and nothing moves sideways, so a fine vertex on the edge of a coarse cell
// lies exactly on that edge: the T-junctions cannot crack (distance fields are 1-Lipschitz → the edge midpoints are
// still ≥ deepTo deep).

/** Exact crest height from the field sample in S at (wx, wz) (S must hold sampleField(wx, wz)) */
function crestFromSample(o, cfg, wx, wz) {
  const sh = cfg.shape;
  const inner = Math.max(S.sd, 0);
  const crest = 1 - cfg.crestDrop * (1 - smoothstep(0, cfg.crestWidth, inner));
  const plateau = cfg.plateauNoise * smoothstep(cfg.crestWidth, cfg.crestWidth * sh.plateauRamp, inner) * (fbm3(wx, 0, wz, cfg.plateauScale, o.seed + 41) - 0.5) * 2;
  const bumpTop = 1 + cfg.topNoise * (fbm3(wx, 0, wz, cfg.topScale, o.seed) - 0.5) * 2 + plateau;
  return o.heightAt(wx, wz) + S.h * crest * bumpTop;
}

/**
 * Exact crest at lattice node (kx, kz), cached on the field (a node is shared by up to 4 cells and by the neighbouring
 * pieces; the field is rebuilt – with an empty cache – whenever the visible walls change). Overwrites S.
 */
function nodeCrest(o, cfg, kx, kz) {
  const f = o.field;
  const c = o.cellSize;
  if (!f.crest || f.crest.cell !== c || f.crest.seed !== o.seed) {
    const n = Math.ceil(f.n * f.texel / c) + 3;
    f.crest = { cell: c, seed: o.seed, n, data: new Float32Array(n * n).fill(NaN) };
  }
  const cache = f.crest;
  const ix = kx + 1, iz = kz + 1;
  const inside = ix >= 0 && iz >= 0 && ix < cache.n && iz < cache.n;
  const i = iz * cache.n + ix;
  if (inside && !Number.isNaN(cache.data[i])) return cache.data[i];
  const x = o.origin + kx * c, z = o.origin + kz * c;
  sampleField(f, x, z, o.height);
  const v = crestFromSample(o, cfg, x, z);
  if (inside) cache.data[i] = v;
  return v;
}

/** Wall vertex (world wx, wz; t = 0 bottom .. 1 top) → D */
function displaceWall(o, cfg, wx, wz, t) {
  const sh = cfg.shape;
  sampleField(o.field, wx, wz, o.height);
  const sd = S.sd, dx = S.dx, dz = S.dz, H = S.h;
  const inner = Math.max(sd, 0);
  const deep = smoothstep(cfg.deepFrom, cfg.deepTo, inner);
  let top = deep < 1 ? crestFromSample(o, cfg, wx, wz) : 0; // fully deep: only the bilinear crest is used
  if (deep > 0) {
    const c = o.cellSize, ox = o.origin;
    const kx = Math.floor((wx - ox) / c), kz = Math.floor((wz - ox) / c);
    const u = (wx - ox - kx * c) / c, v = (wz - ox - kz * c) / c;
    const a = nodeCrest(o, cfg, kx, kz), b = nodeCrest(o, cfg, kx + 1, kz);
    const e = nodeCrest(o, cfg, kx, kz + 1), f = nodeCrest(o, cfg, kx + 1, kz + 1);
    const bil = a + (b - a) * u + (e - a) * v + (a - b - e + f) * u * v;
    top += (bil - top) * deep;
  }
  const ground = o.heightAt(wx, wz);
  const y = o.base + t * (Math.max(top, o.base + sh.minHeight) - o.base);
  const ta = Math.min(1, Math.max(0, (y - ground) / Math.max(H, sh.minHeight)));
  const edge = 1 - smoothstep(0, cfg.edgeBand, inner);
  let off = 0;
  if (edge > 0) off = edge * faceRelief(o, cfg, wx, y, wz, ta, 1);
  off += Math.min(sd, 0);
  D.x = wx + dx * off; D.z = wz + dz * off; D.y = y;
  D.foot = 1 - smoothstep(0, cfg.footHeight, y - o.heightAt(D.x, D.z));
}

/** Sideways relief of a face point (units, + = outwards): noise, overhangs, strata ledges, foot flare, taper */
function faceRelief(o, cfg, wx, y, wz, ta, noiseAmp) {
  const sh = cfg.shape;
  const side = (fbm3(wx, y, wz, cfg.sideScale, o.seed + 11) - 0.5) * 2 * cfg.sideAmp * noiseAmp;
  const over = (fbm3(wx, y, wz, cfg.sideScale * sh.overhangScale, o.seed + 23) - 0.5) * 2 * cfg.overhang
    * smoothstep(sh.overhangFrom, sh.overhangTo, ta);
  const sf = y / cfg.strataSpacing + fbm3(wx, 0, wz, cfg.sideScale * sh.strataNoiseScale, o.seed + 31) * sh.strataWarp;
  const fr = sf - Math.floor(sf);
  const L = sh.ledge;
  const ledge = cfg.strataDepth * (smoothstep(0, L[0], fr) - smoothstep(L[1], L[2], fr) - 0.5);
  return side + over + ledge + cfg.flare * (1 - ta) * (1 - ta) - cfg.taper * ta;
}

function createWallRock(o) {
  const cfg = o.cfg, f = o.field;
  const x0 = o.x - o.halfX, x1 = o.x + o.halfX, z0 = o.z - o.halfZ, z1 = o.z + o.halfZ;
  const cell = o.cellSize, fine = cell / Math.max(1, cfg.latticePerCell);
  const CX = axisList(x0, x1, o.origin, cell), CZ = axisList(z0, z1, o.origin, cell);
  CX[0] = x0; CX[CX.length - 1] = x1; CZ[0] = z0; CZ[CZ.length - 1] = z1;
  const nx = CX.length - 1, nz = CZ.length - 1;
  // coarse flag per lattice cell: all four corners deep enough
  const deepCell = cfg.deepTo + cell / 2 + cfg.deepMargin;
  const corner = new Float32Array((nx + 1) * (nz + 1));
  for (let j = 0; j <= nz; j++) for (let i = 0; i <= nx; i++) corner[j * (nx + 1) + i] = bilinear(f.sd, f, CX[i], CZ[j]);
  const coarse = new Uint8Array(nx * nz);
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      const r = j * (nx + 1) + i;
      coarse[j * nx + i] = Math.min(corner[r], corner[r + 1], corner[r + nx + 1], corner[r + nx + 2]) >= deepCell ? 1 : 0;
    }
  }
  const subX = [], subZ = [];
  for (let i = 0; i < nx; i++) subX.push(axisList(CX[i], CX[i + 1], o.origin, fine));
  for (let j = 0; j < nz; j++) subZ.push(axisList(CZ[j], CZ[j + 1], o.origin, fine));
  const pos = [], foot = [], index = [];
  const vert = (wx, wz, t) => { displaceWall(o, cfg, wx, wz, t); pos.push(D.x, D.y, D.z); foot.push(D.foot); return pos.length / 3 - 1; };
  // top (normal +y: triangles a, c, b with c one row further in +z)
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      const xs = coarse[j * nx + i] ? [CX[i], CX[i + 1]] : subX[i];
      const zs = coarse[j * nx + i] ? [CZ[j], CZ[j + 1]] : subZ[j];
      const start = pos.length / 3, cols = xs.length;
      for (const wz of zs) for (const wx of xs) vert(wx, wz, 1);
      for (let r = 0; r < zs.length - 1; r++) {
        for (let q = 0; q < cols - 1; q++) {
          const a = start + r * cols + q, b = a + 1, c = a + cols, d = c + 1;
          index.push(a, c, b, b, c, d);
        }
      }
    }
  }
  const ts = uniformList(0, 1, Math.max(cfg.minRows, Math.round(o.height / cfg.verticalStep)));
  // boundary vertices of the top along one edge (same positions as the top cells there)
  const edgeList = (cells, coarseAt, C, sub) => {
    const out = [];
    for (let k = 0; k < cells; k++) {
      if (coarseAt(k)) out.push(C[k]); else for (let s = 0; s < sub[k].length - 1; s++) out.push(sub[k][s]);
    }
    out.push(C[cells]);
    return out;
  };
  // side face: columns along the edge (world points from `along`), rows from the top down; flip = winding
  const side = (along, flip) => {
    const start = pos.length / 3, cols = along.length / 2;
    for (let r = ts.length - 1; r >= 0; r--) for (let q = 0; q < cols; q++) vert(along[q * 2], along[q * 2 + 1], ts[r]);
    for (let r = 0; r < ts.length - 1; r++) {
      for (let q = 0; q < cols - 1; q++) {
        const a = start + r * cols + q, b = a + 1, c = a + cols, d = c + 1;
        if (flip) index.push(a, b, c, b, d, c); else index.push(a, c, b, b, c, d);
      }
    }
  };
  const pts = (list, fixed, alongX) => {
    const out = [];
    for (const v of list) out.push(alongX ? v : fixed, alongX ? fixed : v);
    return out;
  };
  if (!hiddenFace(f, x0, z1, x1, z1, cfg)) side(pts(edgeList(nx, (k) => coarse[(nz - 1) * nx + k], CX, subX), z1, true), false); // +z
  if (!hiddenFace(f, x0, z0, x1, z0, cfg)) side(pts(edgeList(nx, (k) => coarse[k], CX, subX), z0, true), true);                  // -z
  if (!hiddenFace(f, x1, z0, x1, z1, cfg)) side(pts(edgeList(nz, (k) => coarse[k * nx + nx - 1], CZ, subZ), x1, false), true);    // +x
  if (!hiddenFace(f, x0, z0, x0, z1, cfg)) side(pts(edgeList(nz, (k) => coarse[k * nx], CZ, subZ), x0, false), false);            // -x
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('rockFoot', new THREE.Float32BufferAttribute(foot, 1));
  geo.setIndex(index);
  return geo;
}

/**
 * Merges rock pieces into one mesh geometry, welds shared vertices (pieces meet without normal seams) and computes
 * smooth normals. The input geometries are disposed.
 * @param {THREE.BufferGeometry[]} geos  from createRockGeometry
 */
export function finishRockGeometry(geos) {
  const merged = geos.length === 1 ? geos[0] : mergeGeometries(geos, false);
  const welded = mergeVertices(merged, WELD_TOLERANCE);
  for (const g of geos) g.dispose();
  if (merged !== geos[0]) merged.dispose();
  welded.computeVertexNormals();
  welded.computeBoundingBox();
  welded.computeBoundingSphere();
  return welded;
}

