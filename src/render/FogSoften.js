// Steel Men – soft fog edge (presentation only, never read by the simulation).
// Turns the coarse visible / explored cell grids into a smooth, higher-resolution brightness map:
// blur of the 0/1 coverage fields at cell resolution -> bilinear upsample -> smoothstep -> brightness bytes.
// All buffers are allocated once and recycled; build() runs only when the fog was recomputed.
import { FOG } from '../config.js';

const BYTE = 255;

function smooth(lo, hi, x) {
  if (x <= lo) return 0;
  if (x >= hi) return 1;
  const t = (x - lo) / (hi - lo);
  return t * t * (3 - 2 * t);
}

export class FogSoftener {
  /** @param {number} cols  cells per side of the fog grid */
  constructor(cols) {
    this.cols = cols;
    this.scale = Math.max(1, Math.round(FOG.textureScale));
    this.size = cols * this.scale; // texels per side of the output
    const n = cols * cols;
    this.fieldV = new Float32Array(n);
    this.fieldE = new Float32Array(n);
    this.tmp = new Float32Array(n);
    // per output column / row: lower cell, upper cell, weight of the upper one (bilinear, clamped at the border)
    this.i0 = new Int32Array(this.size);
    this.i1 = new Int32Array(this.size);
    this.w1 = new Float32Array(this.size);
    for (let k = 0; k < this.size; k++) {
      const u = (k + 0.5) / this.scale - 0.5;
      const f = Math.floor(u);
      this.i0[k] = Math.min(cols - 1, Math.max(0, f));
      this.i1[k] = Math.min(cols - 1, Math.max(0, f + 1));
      this.w1[k] = u - f;
    }
  }

  /**
   * @param {Uint8Array} visible  cell grid (1 = in sight)
   * @param {Uint8Array} explored cell grid (1 = seen before)
   * @param {string} mode  'unexplored' | 'explored' ('off' needs no softening)
   * @param {Uint8Array} out  size*size brightness bytes
   */
  build(visible, explored, mode, out) {
    const { cols, size, fieldV, fieldE, tmp, i0, i1, w1 } = this;
    const allExplored = mode === 'explored';
    for (let i = 0; i < fieldV.length; i++) {
      fieldV[i] = visible[i] ? 1 : 0;
      fieldE[i] = allExplored || explored[i] || visible[i] ? 1 : 0;
    }
    for (let p = 0; p < FOG.edgeBlurPasses; p++) {
      this.#blur(fieldV, tmp);
      if (!allExplored) this.#blur(fieldE, tmp);
    }
    const black = FOG.unexploredBrightness;
    const shroud = FOG.exploredBrightness;
    const vis = FOG.visibleBrightness;
    const vLo = FOG.visibleEdge[0], vHi = FOG.visibleEdge[1];
    const eLo = FOG.exploredEdge[0], eHi = FOG.exploredEdge[1];
    let o = 0;
    for (let y = 0; y < size; y++) {
      const ra = i0[y] * cols, rb = i1[y] * cols, wy = w1[y];
      for (let x = 0; x < size; x++) {
        const a = ra + i0[x], b = ra + i1[x], c = rb + i0[x], d = rb + i1[x], wx = w1[x];
        const v = (fieldV[a] * (1 - wx) + fieldV[b] * wx) * (1 - wy) + (fieldV[c] * (1 - wx) + fieldV[d] * wx) * wy;
        let e = 1;
        if (!allExplored) e = (fieldE[a] * (1 - wx) + fieldE[b] * wx) * (1 - wy) + (fieldE[c] * (1 - wx) + fieldE[d] * wx) * wy;
        const base = black + (shroud - black) * smooth(eLo, eHi, e);
        out[o++] = Math.round((base + (vis - base) * smooth(vLo, vHi, v)) * BYTE);
      }
    }
  }

  // [1 2 1]/4 along x then y, edges clamped (the border keeps its value)
  #blur(f, t) {
    const n = this.cols;
    for (let y = 0; y < n; y++) {
      const r = y * n;
      for (let x = 0; x < n; x++) {
        t[r + x] = (f[r + (x > 0 ? x - 1 : 0)] + 2 * f[r + x] + f[r + (x < n - 1 ? x + 1 : x)]) * 0.25;
      }
    }
    for (let y = 0; y < n; y++) {
      const r = y * n, ru = (y > 0 ? y - 1 : 0) * n, rd = (y < n - 1 ? y + 1 : y) * n;
      for (let x = 0; x < n; x++) f[r + x] = (t[ru + x] + 2 * t[r + x] + t[rd + x]) * 0.25;
    }
  }
}
