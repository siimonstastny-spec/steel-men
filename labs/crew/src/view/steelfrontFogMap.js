// STEEL MEN: Crew - [C151] Steelfront mist: the own team's sight as a small map, and the minimap's death flares.
// View side only (it reads the simulation or a network mirror, never changes it); no DOM, no three.js, no Math.random -
// dev/steelfront-ui-test.js runs it headless. src/view/SteelfrontMist.js uploads the map as a texture and draws the mist.
//
// The sight is the rule's circles (STEELFRONT_MINIMAP.sight by observer kind: every own living mech that is on the map,
// own wave tank, own standing structure - the same observers as steelfrontVision.js sees(), without the line of sight:
// the user's "od těch hodnot, kdy se teď věci zobrazují", the coordinator's "dohled = kruhy"). Who is DRAWN stays the
// vision's answer (an enemy behind a wall inside the circle stays hidden in clear air, as before C151).
//
// The map (RGBA bytes, size x size over the arena square -half..half, texel (i, j) = x (i + 0.5) x cell - half, z the same
// with j; row 0 = z -half, so a texture without flip reads it at uv = xz / (2 half) + 0.5):
//   R = the distance past the nearest sight edge as a share of fog.fadeMeters: 0 inside a circle .. 255 at sight + fade
//       and beyond (min over the observers) - written by update();
//   G = orientation (the own lanes' edges, own structures' footprints; 0..255) - painted once;
//   B = static value noise (mist patches) - painted once;   A = 255.
// No allocation per update (typed arrays made in the constructor).
//
//   const map = new SteelfrontFogMap(sim, team, size, laneWidth?);   map.update(fadeMeters);   map.data (Uint8Array);
//   map.paintStatic(laneWidth) (the outlines again: the width came later);   map.at(x, z) (R, tests)
//   const fl = new DeathFlares(sim, team);   per frame: fl.step(dt, vision, seconds);   fl.left[i] > 0 = a flare at
//   fl.x[i], fl.z[i] (team fl.team[i]), fl.share(i, seconds) = 0 (new) .. 1 (gone);   fl.reset()
//   steelfrontViewData() -> Promise of data/steelfront.json (one fetch per page; null when it cannot be read)

import { STEELFRONT_MINIMAP, STEELFRONT_MIST, STEELFRONT_MODEL_VIEW, MODEL_ROOT_URL } from '../config.js';
import { groundAt } from '../sim/barriers.js';

const FULL = 255;
const HASH_A = 374761393, HASH_B = 668265263, HASH_C = 1274126177, HASH_SEED = 144665;   // integer hash (noise)
const UINT = 4294967296;

let viewData = null;

/**
 * data/steelfront.json for the view (SteelfrontView models, the mist's `fog`, the minimap's flares): one fetch per page,
 * shared; null when it cannot be read (the callers keep their fallbacks: temporary shapes, no mist).
 */
export function steelfrontViewData() {
  if (!viewData) {
    viewData = (async () => {
      try {
        const res = await fetch(new URL(STEELFRONT_MODEL_VIEW.dataPath, MODEL_ROOT_URL));
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return await res.json();
      } catch (err) {
        console.warn(`[steelfront] ${STEELFRONT_MODEL_VIEW.dataPath} not read (view)`, err?.message ?? err);
        viewData = null;   // a later match tries again
        return null;
      }
    })();
  }
  return viewData;
}

export class SteelfrontFogMap {
  /**
   * @param {object} sim    ArenaSim or a network mirror with sim.steelfront
   * @param {number} team   the viewing team
   * @param {number} size   texels per side
   * @param {number} [laneWidth] m (the arena data's steelfront.laneWidth): G = the lanes' edges; 0 / unknown = the lane
   *   axes (sim.world.steelfront.lanes) - paintStatic(laneWidth) again when it is known later
   */
  constructor(sim, team, size, laneWidth = 0) {
    this.sim = sim;
    this.team = team;
    this.size = size;
    this.half = sim.world.arena.half;
    this.cell = (2 * this.half) / size;
    this.data = new Uint8Array(size * size * 4);
    this.centre = new Float32Array(size);   // world x (= z) of a texel column (row) centre
    for (let i = 0; i < size; i++) this.centre[i] = (i + 0.5) * this.cell - this.half;
    this.dz2 = new Float32Array(size);      // scratch: per row (dz)^2 of the observer being stamped
    this.observers = 0;                     // observers stamped by the last update (tests / performance readout)
    this.paintStatic(laneWidth);
  }

  /** The sight now into R (fade = fog.fadeMeters, > 0) */
  update(fade) {
    const d = this.data, n = this.size * this.size, sim = this.sim, team = this.team, S = STEELFRONT_MINIMAP.sight;
    const f = fade > 0 ? fade : 1;
    for (let k = 0; k < n; k++) d[k * 4] = FULL;
    this.observers = 0;
    const mechs = sim.mechs;
    for (let i = 0; i < mechs.length; i++) {
      const m = mechs[i];
      if (m.team !== team || !m.alive || m.offstage || m.arriving > 0) continue;
      this.#stamp(m.x, m.z, S.mech, f);
    }
    const vs = sim.vehicles?.waves ? sim.vehicles.list : null;
    if (vs) {
      for (let i = 0; i < vs.length; i++) {
        const v = vs[i];
        if (v.team !== team || !v.alive || v.offstage) continue;
        this.#stamp(v.x, v.z, S.unit, f);
      }
    }
    const list = sim.steelfront?.list;
    if (list) {
      for (let i = 0; i < list.length; i++) {
        const s = list[i];
        if (s.team !== team || !s.alive) continue;
        this.#stamp(s.x, s.z, S.structure, f);
      }
    }
  }

  /** R at world (x, z) (nearest texel; tests) */
  at(x, z) {
    const i = Math.min(this.size - 1, Math.max(0, Math.floor((x + this.half) / this.cell)));
    const j = Math.min(this.size - 1, Math.max(0, Math.floor((z + this.half) / this.cell)));
    return this.data[(j * this.size + i) * 4];
  }

  /** One observer: R = min(R, past-the-edge share) within sight + fade */
  #stamp(x, z, sight, fade) {
    const reach = sight + fade, reach2 = reach * reach, sight2 = sight * sight;
    const N = this.size, c = this.centre, h = this.half, cell = this.cell, d = this.data, dz2 = this.dz2;
    const i0 = Math.max(0, Math.floor((x - reach + h) / cell)), i1 = Math.min(N - 1, Math.floor((x + reach + h) / cell));
    const j0 = Math.max(0, Math.floor((z - reach + h) / cell)), j1 = Math.min(N - 1, Math.floor((z + reach + h) / cell));
    if (i0 > i1 || j0 > j1) return;
    this.observers++;
    const scale = FULL / fade;
    for (let j = j0; j <= j1; j++) { const dz = c[j] - z; dz2[j] = dz * dz; }
    for (let j = j0; j <= j1; j++) {
      const rz = dz2[j];
      if (rz >= reach2) continue;
      let k = (j * N + i0) * 4;
      for (let i = i0; i <= i1; i++, k += 4) {
        const dx = c[i] - x;
        const r2 = dx * dx + rz;
        if (r2 >= reach2) continue;
        const v = r2 <= sight2 ? 0 : Math.round((Math.sqrt(r2) - sight) * scale);
        if (v < d[k]) d[k] = v;
      }
    }
  }

  // ------------------------------------------------------------------------------------------------ static channels

  /** G (lane edges - or axes without a width - + own structures) and B (noise); A = 255. Once (again with a width) */
  paintStatic(laneWidth) {
    const d = this.data, N = this.size, c = this.centre, M = STEELFRONT_MIST;
    const lanes = this.sim.world.steelfront?.lanes ?? [];
    const halfW = (Number.isFinite(laneWidth) && laneWidth > 0 ? laneWidth : 0) / 2;
    const line = Math.max(M.laneOutlineMeters / 2, this.cell);   // at least a texel each side: no gaps along a line
    for (let j = 0; j < N; j++) {
      for (let i = 0; i < N; i++) {
        const k = (j * N + i) * 4;
        let g = 0;
        if (lanes.length > 0) {
          const off = Math.abs(laneDistance(lanes, c[i], c[j]) - halfW);
          if (off < line) g = Math.round(FULL * (1 - off / line));
        }
        d[k + 1] = g;
        d[k + 2] = Math.round(FULL * this.#noise(i, j));
        d[k + 3] = FULL;
      }
    }
    const list = this.sim.steelfront?.list ?? [];
    for (const s of list) {
      if (s.team !== this.team) continue;
      const r = Math.sqrt(s.hw * s.hw + s.hd * s.hd) + M.structureOutlineMargin;
      for (let j = 0; j < N; j++) {
        const dz = c[j] - s.z;
        if (Math.abs(dz) > r) continue;
        for (let i = 0; i < N; i++) {
          const dx = c[i] - s.x;
          if (dx * dx + dz * dz <= r * r) d[(j * N + i) * 4 + 1] = FULL;
        }
      }
    }
  }

  /** Value noise 0..1 at texel (i, j): noiseCells cells across, bilinear between hashed corners (smoothstep) */
  #noise(i, j) {
    const cells = STEELFRONT_MIST.noiseCells;
    const u = ((i + 0.5) / this.size) * cells, v = ((j + 0.5) / this.size) * cells;
    const x0 = Math.floor(u), y0 = Math.floor(v);
    const fx = smooth(u - x0), fy = smooth(v - y0);
    const a = hash01(x0, y0), b = hash01(x0 + 1, y0), e = hash01(x0, y0 + 1), g = hash01(x0 + 1, y0 + 1);
    return (a + (b - a) * fx) * (1 - fy) + (e + (g - e) * fx) * fy;
  }
}

const smooth = (t) => t * t * (3 - 2 * t);

/** Integer hash of a noise corner -> 0..1 (seeded by STEELFRONT_MIST.noiseSeed) */
function hash01(x, y) {
  let h = (Math.imul(x, HASH_A) + Math.imul(y, HASH_B) + Math.imul(STEELFRONT_MIST.noiseSeed, HASH_SEED)) | 0;
  h = Math.imul(h ^ (h >>> 13), HASH_C);
  h ^= h >>> 16;
  return (h >>> 0) / UINT;
}

/** Flat distance from (x, z) to the nearest lane polyline (Infinity without lanes) */
function laneDistance(lanes, x, z) {
  let best = Infinity;
  for (const l of lanes) {
    const p = l?.points;
    if (!Array.isArray(p)) continue;
    for (let k = 0; k + 1 < p.length; k++) {
      const ax = p[k].x, az = p[k].z, bx = p[k + 1].x, bz = p[k + 1].z;
      const ex = bx - ax, ez = bz - az, len2 = ex * ex + ez * ez;
      const t = len2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * ex + (z - az) * ez) / len2)) : 0;
      const dx = x - (ax + ex * t), dz = z - (az + ez * t);
      const dd = dx * dx + dz * dz;
      if (dd < best) best = dd;
    }
  }
  return Math.sqrt(best);
}

/**
 * [C151] Death flares of the minimap: a mech that was alive and is not any more leaves a flare at its place for
 * `seconds` - an own team's always, an enemy's only when the team saw it at that moment (the vision's last answer or a
 * look now at its aim point: the flare never tells what the mist hides). Detected from the mirrored mech state (alive),
 * nothing on the wire. No allocation per step.
 */
export class DeathFlares {
  constructor(sim, team) {
    const n = sim.mechs.length;
    this.sim = sim;
    this.ownTeam = team;
    this.left = new Float32Array(n);
    this.x = new Float32Array(n);
    this.z = new Float32Array(n);
    this.team = new Int8Array(n);
    this.alive = new Uint8Array(n);
    this.reset();
  }

  /** New round: no flares, the alive state read again (a mech dead at the start leaves none) */
  reset() {
    const mechs = this.sim.mechs;
    this.left.fill(0);
    for (let i = 0; i < this.alive.length; i++) this.alive[i] = mechs[i].alive ? 1 : 0;
  }

  /**
   * Per frame: the flares age by dt; a new death starts one (seconds = fog.deathFlareSeconds; 0 = none).
   * @param {object} vision the team's SteelfrontVision (mechVisible, seesPoint)
   */
  step(dt, vision, seconds) {
    const sim = this.sim, mechs = sim.mechs, step = dt > 0 ? dt : 0;
    for (let i = 0; i < this.left.length; i++) {
      if (this.left[i] > 0) this.left[i] = Math.max(0, this.left[i] - step);
      const m = mechs[i];
      const now = m.alive ? 1 : 0;
      const was = this.alive[i];
      this.alive[i] = now;
      if (!was || now || !(seconds > 0)) continue;
      let seen = m.team === this.ownTeam;
      if (!seen && vision) {
        seen = vision.mechVisible(i)
          || vision.seesPoint(m.x, groundAt(sim.world.arena, m.x, m.z) + (m.alt ?? 0) + m.def.aimY, m.z);
      }
      if (!seen) continue;
      this.left[i] = seconds;
      this.x[i] = m.x;
      this.z[i] = m.z;
      this.team[i] = m.team;
    }
  }

  /** Age of flare i: 0 = just started .. 1 = gone */
  share(i, seconds) { return seconds > 0 ? 1 - this.left[i] / seconds : 1; }
}
