// Steel Men – [K11-terrain] smooth type masks of a map for the terrain shader (visual only; reads map data, never writes).
// The ASCII cell grid and the A8 terrain type grid are rasterised at TERRAIN_LOOK.mask.texelsPerCell texels per cell and
// box-blurred (several passes ≈ Gaussian), so the 0.5 contour keeps the cell border but gets rounded corners; the shader
// sharpens the soft ramp again and moves it with noise (irregular edge). Three RGBA textures:
//   A: TERRAIN_LOOK.channels.ascii   (cell types, e.g. concrete / field / fieldCore / rift)
//   B: TERRAIN_LOOK.channels.types   (A8 types, e.g. dust / rubble / mud / ice)
//   C: RGB TERRAIN_LOOK.channels.extra (e.g. lavaEdge), A = wall proximity (contact shadow along walls)
import * as THREE from 'three';
import { MAP_TERRAIN } from '../../config.js';
import { CELL, cellAt } from '../../game/AsciiMap.js';

export const MASK_CHANNELS = { ascii: 4, types: 4, extra: 3 }; // shader slots per group (texture channels)

/** Separable box blur with clamped edges, radius r texels (in place, tmp = scratch of the same size) */
export function boxBlur(src, tmp, n, r) {
  if (r < 1) return;
  const inv = 1 / (2 * r + 1);
  for (let y = 0; y < n; y++) {
    const row = y * n;
    let sum = 0;
    for (let k = -r; k <= r; k++) sum += src[row + Math.min(n - 1, Math.max(0, k))];
    for (let x = 0; x < n; x++) {
      tmp[row + x] = sum * inv;
      sum += src[row + Math.min(n - 1, x + r + 1)] - src[row + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < n; x++) {
    let sum = 0;
    for (let k = -r; k <= r; k++) sum += tmp[Math.min(n - 1, Math.max(0, k)) * n + x];
    for (let y = 0; y < n; y++) {
      src[y * n + x] = sum * inv;
      sum += tmp[Math.min(n - 1, y + r + 1) * n + x] - tmp[Math.max(0, y - r) * n + x];
    }
  }
}

function makeTexture(channels, n) {
  if (channels.every((c) => !c)) return null; // empty: the caller uses its neutral texture
  const data = new Uint8Array(n * n * 4);
  for (let c = 0; c < 4; c++) {
    const ch = channels[c];
    if (!ch) continue;
    for (let i = 0; i < n * n; i++) data[i * 4 + c] = Math.round(Math.min(1, Math.max(0, ch[i])) * 255);
  }
  const tex = new THREE.DataTexture(data, n, n, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Builds the mask textures of a map.
 * @param {import('../../game/Map.js').GameMap} map
 * @param {object} look  TERRAIN_LOOK
 * @returns {{ a: THREE.DataTexture|null, b: THREE.DataTexture|null, c: THREE.DataTexture|null }}  null = all zero
 */
export function buildTerrainMasks(map, look) {
  const ascii = map.ascii;
  const types = map.terrainTypes;
  const cfg = look.mask;
  const cols = ascii ? ascii.cols : types?.cols ?? 0;
  if (!cols) return { a: null, b: null, c: null };
  let sub = cfg.texelsPerCell;
  while (sub > 1 && cols * sub > cfg.maxSize) sub--;
  const n = Math.min(cols * sub, cfg.maxSize);
  const size = map.size;
  const half = map.half;
  const texel = size / n;

  // channel index of every cell / type value (-1 = none); slot layout: ascii 0..3, types 4..7, extra 8..10, wall 11
  const names = Object.keys(CELL);
  const cellSlot = names.map((k) => look.channels.ascii.indexOf(k));
  const wallCell = CELL[look.channels.wallCell] ?? -1;
  const typeSlot = MAP_TERRAIN.types.map((t) => {
    const i = look.channels.types.indexOf(t);
    if (i >= 0) return MASK_CHANNELS.ascii + i;
    const e = look.channels.extra.indexOf(t);
    return e >= 0 ? MASK_CHANNELS.ascii + MASK_CHANNELS.types + e : -1;
  });
  const WALL = MASK_CHANNELS.ascii + MASK_CHANNELS.types + MASK_CHANNELS.extra;
  const slots = new Array(WALL + 1).fill(null);
  const slot = (k) => (slots[k] ??= new Float32Array(n * n));
  const defType = MAP_TERRAIN.types.indexOf(MAP_TERRAIN.defaultType);
  const hasTypes = !!types && types.data.some((v) => v !== defType);

  for (let ty = 0; ty < n; ty++) {
    const z = (ty + 0.5) * texel - half;
    for (let tx = 0; tx < n; tx++) {
      const x = (tx + 0.5) * texel - half;
      const i = ty * n + tx;
      if (ascii) {
        const c = cellAt(ascii, x, z);
        if (c === wallCell) slot(WALL)[i] = 1;
        else if (cellSlot[c] >= 0) slot(cellSlot[c])[i] = 1;
      }
      if (hasTypes) {
        const k = typeSlot[types.typeAt(x, z)];
        if (k >= 0) slot(k)[i] = 1;
      }
    }
  }

  const tmp = new Float32Array(n * n);
  const r = Math.round(cfg.blendWidth / texel);
  const rw = Math.round(cfg.wallAoWidth / texel);
  slots.forEach((ch, k) => {
    if (!ch) return;
    for (let p = 0; p < cfg.blurPasses; p++) boxBlur(ch, tmp, n, k === WALL ? rw : r);
  });

  const A = MASK_CHANNELS.ascii, B = A + MASK_CHANNELS.types;
  return {
    a: makeTexture(slots.slice(0, A), n),
    b: makeTexture(slots.slice(A, B), n),
    c: makeTexture([slots[B], slots[B + 1], slots[B + 2], slots[WALL]], n),
  };
}
