// Steel Men – [K11-mapObjects] layout: map structures (zones.structures, or the builtKinds fallback) → placements
// { proto, look, x, z, rot, scale } of map object roots. Visual only and deterministic (structure seeds, table order,
// map order): every client builds the same town. Two steps: plan() picks the models from the table (which GLBs to
// load), place() aligns the loaded prototypes to the rects (needs their footprints).
//   object / hall / guard – table entry, fit center | scale | tile | line, rotation dir · 90° (orient 'fit': dir or dir + 1)
//   house  – the lot (one rect) is filled with kit modules (seeded, larger first), facade towards dir, roof props
//   wall   – autotiling on the wall tile grid (MAP_OBJECTS.wallTileUnits) over the union of all wall cells of one culture;
//            gates and other wall-like objects (table wall.neighborKinds) count as neighbours
//   fence  – low fence pieces along the tile lines; bunker / rock – nothing (procedural wall / rock as before)
import { MAP_OBJECTS, MAPS } from '../../config.js';
import { CELL } from '../../game/AsciiMap.js';
import { seededRng, hashInts } from './MapObjectCatalog.js';
import { LOOK_NORMAL, LOOK_DARK } from './MapObjectMaterials.js';

const QUARTER = Math.PI / 2;
const TURNS = 4;     // quarter turns in a full turn (seeded rotations)
const HALF_TURN = 2; // quarter turns to the opposite facade
const COIN = 0.5;    // even odds of a seeded two-way choice
const EPS = 1e-3;
const signed = (rng) => rng() * 2 - 1; // seeded value in [−1, 1)
const N = 1, E = 2, S = 4, W = 8; // neighbour mask bits (N = −Z, E = +X, S = +Z, W = −X)
const SIDE_BITS = { N, E, S, W };

/** Mask turned by +90° about Y (three.js rotation.y): E → N → W → S → E */
function turn(mask) {
  let r = 0;
  if (mask & E) r |= N;
  if (mask & N) r |= W;
  if (mask & W) r |= S;
  if (mask & S) r |= E;
  return r;
}

function parseMask(text) {
  let m = 0;
  for (const ch of String(text ?? '')) m |= SIDE_BITS[ch] ?? 0;
  return m;
}

/** Weighted pick from a list of { weight } (rng () => [0, 1)) */
function weighted(list, rng) {
  let sum = 0;
  for (const m of list) sum += m.weight ?? 1;
  let r = rng() * sum;
  for (const m of list) { r -= m.weight ?? 1; if (r < 0) return m; }
  return list[list.length - 1];
}

export class MapObjectLayout {
  /**
   * @param {import('../../game/Map.js').GameMap} map
   * @param {import('./MapObjectCatalog.js').MapObjectCatalog} catalog
   */
  constructor(map, catalog) {
    this.map = map;
    this.catalog = catalog;
    this.planet = map.def?.planet ?? null;
    this.culture = map.def?.culture || MAP_OBJECTS.cultureByPlanet[this.planet] || MAP_OBJECTS.fallbackCulture;
    this.structures = this.#structures();
    this.cellSize = map.ascii?.cellSize ?? MAPS.ascii.cellSize;
    this.tileCells = Math.max(1, Math.round(MAP_OBJECTS.wallTileUnits / this.cellSize));
    this.tileCols = Math.ceil((map.ascii?.cols ?? 0) / this.tileCells);
    this.warned = new Set();
  }

  /** zones.structures, or (maps before K11-G) zones.builtKinds as role 'object' in the map culture */
  #structures() {
    const z = this.map.zones;
    if (Array.isArray(z?.structures)) return z.structures.map((s) => this.#withVariant(s));
    const kinds = Array.isArray(z?.builtKinds) ? z.builtKinds : [];
    return kinds.map((k, i) => ({
      id: i + 1, role: 'object', kind: k.kind ?? null, culture: '', rects: k.rects ?? [], dir: 0, state: 'intact',
      marker: k.marker ?? null, seed: hashInts(i + 1, ...(k.rects?.[0] ?? [])),
    }));
  }

  /** [MD1] Map kind '<kind>-<variant>' without a table entry of its own (gate-laser) → { kind, variant } when the table has that variant */
  #withVariant(s) {
    const kind = s.kind;
    const objects = this.catalog.objects;
    if (typeof kind !== 'string' || objects[kind]) return s;
    const cut = kind.lastIndexOf('-');
    const variant = kind.slice(cut + 1);
    const base = cut > 0 ? objects[kind.slice(0, cut)] : null;
    return base?.models?.some((m) => m.variant === variant) ? { ...s, kind: kind.slice(0, cut), variant } : s;
  }

  /** World box { c0, r0, c1, r1, x0, z0, x1, z1 } of a structure rect (padded like markers), or null */
  rectOf(rect) { return this.map.markerRect({ rect }); }

  /**
   * [UPR2c] True when no cell of the structure is wall: an `[object]` marker on walkable ground (bridge, landing pad,
   * terminal). Such a structure replaces no rock, so it takes no part in stoneExclusions.
   */
  isPassable(sid) {
    const s = this.structures[sid];
    const cs = this.cellSize;
    for (const r of s?.rects ?? []) {
      const w = this.rectOf(r);
      if (!w) continue;
      for (let z = w.z0 + cs / 2; z < w.z1; z += cs) {
        for (let x = w.x0 + cs / 2; x < w.x1; x += cs) if (this.map.cellAt(x, z) === CELL.wall) return false;
      }
    }
    return true;
  }

  /** Culture of a structure ("" = map culture) */
  cultureOf(s) { return s.culture || this.culture; }

  /**
   * Picks the models: jobs (one per drawn structure) + the GLB files to load.
   * @returns {{ jobs: object[], files: Set<string> }}
   */
  plan() {
    const jobs = [];
    const files = new Set();
    const cat = this.catalog;
    this.structures.forEach((s, sid) => {
      const culture = this.cultureOf(s);
      const rects = (s.rects ?? []).map((r) => this.rectOf(r)).filter(Boolean);
      if (!rects.length) return;
      const base = { sid, s, culture, rects, dir: (Number(s.dir) || 0) & 3, state: s.state || 'intact', seed: Number(s.seed) >>> 0 };
      const entry = cat.entryFor(s);
      if (entry) {
        const cands = cat.candidates(entry, culture, s.variant ?? null, this.planet);
        if (!cands.length) return; // no model for this kind / culture: rock stays
        const job = { ...base, type: 'object', entry, cands, model: cands[Math.floor(seededRng(base.seed)() * cands.length)] };
        if (entry.cultureAtlas || job.model.cultureAtlas) { // textures + colours of the structure's culture instead of the GLB's (colours: its kit)
          job.atlas = culture;
          const kit = cat.kitFile(culture);
          if (kit) files.add(kit);
        }
        for (const c of entry.mix || entry.pick === 'rect' ? cands : [job.model]) files.add(c.file);
        if (entry.underlay?.file) files.add(entry.underlay.file);
        jobs.push(job);
        return;
      }
      if (s.role === 'house' || s.role === 'wall' || s.role === 'fence') {
        const kit = cat.kitFile(culture);
        if (kit) files.add(kit);
        if (s.role === 'fence' && cat.fence?.fallback?.file) files.add(cat.fence.fallback.file);
        if (kit || s.role === 'fence') jobs.push({ ...base, type: s.role, kit });
      }
      // bunker, rock, unknown kinds: nothing (the procedural wall / rock stays)
    });
    return { jobs, files };
  }

  /**
   * Aligns the models to the rects.
   * @param {object[]} jobs  from plan()
   * @param {(file: string, root: string) => object|null} protoOf  loaded prototype or null
   * @returns {{ placements: object[], placed: Set<number> }}  placed = structure indices with at least one model
   */
  place(jobs, protoOf) {
    this.protoOf = protoOf;
    const out = [];
    const placed = new Set();
    const walls = [];
    for (const job of jobs) {
      const before = out.length;
      if (job.type === 'object') for (const r of job.rects) this.#fitObject(job, r, out);
      else if (job.type === 'house') for (const r of job.rects) this.#house(job, r, out);
      else walls.push(job);
      if (out.length > before) placed.add(job.sid);
    }
    this.#wallsAndFences(walls, jobs, out, placed);
    this.protoOf = null;
    return { placements: out, placed };
  }

  #warn(key, text) {
    if (this.warned.has(key)) return;
    this.warned.add(key);
    console.warn(`[mapObjects] ${text}`);
  }

  #proto(file, root) {
    const p = file && root ? this.protoOf(file, root) : null;
    if (!p) this.#warn(`${file}/${root}`, `model ${root} not found in ${file}.glb (structure stays rock)`);
    return p;
  }

  /** State variant of a prototype: _Damaged / _Ruin (or extras.ruin) / _Abandoned when the GLB has it, else dark look */
  #withState(proto, state) {
    if (!state || state === 'intact') return { proto, look: LOOK_NORMAL };
    const suffix = this.catalog.stateSuffix[state];
    let alt = suffix ? this.protoOf(proto.file, proto.name + suffix) : null;
    if (!alt && state === 'ruin' && typeof proto.extras.ruin === 'string') alt = this.protoOf(proto.file, proto.extras.ruin);
    if (alt && state !== 'abandoned') return { proto: alt, look: LOOK_NORMAL };
    return { proto: alt ?? proto, look: LOOK_DARK };
  }

  #push(out, job, proto, look, x, z, rot, scale, hx, hz) {
    // high: the whole structure stands at its highest ground point (flat bridge deck, entry `base: "high"`);
    // persist: stays when the structure is destroyed (landing pad under a ship, entry `underlay`)
    const p = { sid: job.sid, proto, look, x, z, rot, scale, hx, hz, y: 0, topOf: null, atlas: job.atlas ?? null,
      high: job.entry?.base === 'high', persist: false };
    out.push(p);
    return p;
  }

  // ---------- objects ----------

  /**
   * [MD1] Quarter turn of a model in a rect: the structure's dir; with entry orient 'open' the side with the most
   * walkable cells just outside the rect (ties: S, E, N, W). A row (fit line) on an oblong rect faces a long side only.
   */
  #dirOf(job, rect) {
    if (job.entry.orient !== 'open') return job.dir;
    const w = rect.x1 - rect.x0, d = rect.z1 - rect.z0;
    const oblong = job.entry.fit === 'line' && Math.abs(w - d) > EPS;
    let dir = job.dir;
    let best = -1;
    for (let k = 0; k < TURNS; k++) {
      if (oblong && Boolean(k & 1) === w > d) continue;
      const n = this.#openCells(rect, k);
      if (n > best) { best = n; dir = k; }
    }
    return dir;
  }

  /** Walkable cells in the row just outside one side of a rect (k: 0 S, 1 E, 2 N, 3 W) */
  #openCells(rect, k) {
    const cs = this.cellSize, h = cs / 2;
    const side = k & 1; // E / W: the row runs along Z
    const at = k === 0 ? rect.z1 + h : k === 1 ? rect.x1 + h : k === 2 ? rect.z0 - h : rect.x0 - h;
    const to = side ? rect.z1 : rect.x1;
    let n = 0;
    for (let p = (side ? rect.z0 : rect.x0) + h; p < to; p += cs) {
      const c = side ? this.map.cellAt(at, p) : this.map.cellAt(p, at);
      if (c !== CELL.wall && c !== CELL.rift) n++;
    }
    return n;
  }

  #fitObject(job, rect, out) {
    const U = MAP_OBJECTS.footprintUnits;
    const entry = job.entry;
    const first = entry.pick === 'rect' && job.cands.length > 1 ? this.#bestForRect(job, rect)
      : this.#proto(job.model.file, job.model.root);
    if (!first) return;
    const fw = first.footprint[0] * U, fd = first.footprint[1] * U;
    const w = rect.x1 - rect.x0, d = rect.z1 - rect.z0;
    const cx = (rect.x0 + rect.x1) / 2, cz = (rect.z0 + rect.z1) / 2;
    const fit = entry.fit ?? 'center';
    if (fit === 'line') { this.#line(job, rect, first, out); return; }
    let q = this.#dirOf(job, rect);
    const score = (k) => ((k & 1) ? Math.min(w / fd, d / fw) : Math.min(w / fw, d / fd));
    if (entry.orient === 'fit' && score(q + 1) > score(q) + EPS) q = (q + 1) & 3;
    const odd = q & 1;
    const fwR = odd ? fd : fw, fdR = odd ? fw : fd;
    const rot = q * QUARTER;
    if (fit === 'scale') {
      const s = Math.min(MAP_OBJECTS.scale.max, Math.max(MAP_OBJECTS.scale.min, Math.min(w / fwR, d / fdR)));
      const { proto, look } = this.#withState(first, job.state);
      this.#push(out, job, proto, look, cx, cz, rot, s, (fwR * s) / 2, (fdR * s) / 2);
      return;
    }
    if (fit === 'tile') {
      const step = Array.isArray(entry.step) ? [entry.step[0] * U, entry.step[1] * U] : [fw, fd];
      const sx = odd ? step[1] : step[0], sz = odd ? step[0] : step[1];
      const nx = Math.max(1, Math.floor(w / sx + EPS)), nz = Math.max(1, Math.floor(d / sz + EPS));
      for (let j = 0; j < nz; j++) {
        for (let i = 0; i < nx; i++) {
          let model = first;
          if (entry.mix && job.cands.length > 1) {
            const c = job.cands[Math.floor(seededRng(hashInts(job.seed, i, j))() * job.cands.length)];
            model = this.#proto(c.file, c.root) ?? first;
          }
          const { proto, look } = this.#withState(model, job.state);
          this.#push(out, job, proto, look, cx + (i - (nx - 1) / 2) * sx, cz + (j - (nz - 1) / 2) * sz, rot, 1,
            Math.min(fwR, sx) / 2, Math.min(fdR, sz) / 2);
        }
      }
      return;
    }
    // center: a model larger than the rect shrinks to fit (down to scale.min) unless the entry allows overhang
    let s = 1;
    if (!entry.overhang) {
      const sw = odd ? first.size[1] : first.size[0], sd = odd ? first.size[0] : first.size[1];
      if (sw > EPS && sd > EPS) s = Math.max(MAP_OBJECTS.scale.min, Math.min(1, w / sw, d / sd));
    }
    if (entry.underlay) this.#underlay(job, entry.underlay, rect, out);
    const { proto, look } = this.#withState(first, job.state);
    this.#push(out, job, proto, look, cx, cz, rot, s, (fwR * s) / 2, (fdR * s) / 2);
  }

  /** [UPR2c] Flat plate under an object (table entry `underlay`: landing pad under the docked ship): fills the rect, stays after the object goes */
  #underlay(job, ref, rect, out) {
    const U = MAP_OBJECTS.footprintUnits;
    const proto = this.#proto(ref.file, ref.root);
    if (!proto) return;
    const w = rect.x1 - rect.x0, d = rect.z1 - rect.z0;
    const fw = proto.footprint[0] * U, fd = proto.footprint[1] * U;
    const s = Math.min(MAP_OBJECTS.scale.max, Math.max(MAP_OBJECTS.scale.min, Math.min(w / fw, d / fd)));
    const p = this.#push(out, job, proto, LOOK_NORMAL, (rect.x0 + rect.x1) / 2, (rect.z0 + rect.z1) / 2, 0, s, (fw * s) / 2, (fd * s) / 2);
    p.persist = true;
  }

  /**
   * Table entry with pick 'rect': the candidate whose footprint is closest to the rect (sum of |ln| of the side
   * ratios, both rotations when orient 'fit'); ties keep table order. Deterministic (no seed needed).
   */
  #bestForRect(job, rect) {
    const U = MAP_OBJECTS.footprintUnits;
    const w = rect.x1 - rect.x0, d = rect.z1 - rect.z0;
    const turns = job.entry.orient === 'fit' || job.entry.fit === 'line';
    let best = null, bestCost = Infinity;
    for (const c of job.cands) {
      const p = this.#proto(c.file, c.root);
      if (!p) continue;
      const fw = p.footprint[0] * U, fd = p.footprint[1] * U;
      let cost = Math.abs(Math.log(w / fw)) + Math.abs(Math.log(d / fd));
      if (turns) cost = Math.min(cost, Math.abs(Math.log(w / fd)) + Math.abs(Math.log(d / fw)));
      if (cost < bestCost - EPS) { best = p; bestCost = cost; }
    }
    return best;
  }

  /** Row of pieces along the long axis of the rect (square rect: axis from dir), the model's X along the row */
  #line(job, rect, first, out) {
    const U = MAP_OBJECTS.footprintUnits;
    const w = rect.x1 - rect.x0, d = rect.z1 - rect.z0;
    const dir = this.#dirOf(job, rect);
    const alongX = w > d + EPS || (Math.abs(w - d) <= EPS && !(dir & 1));
    const len = alongX ? w : d;
    const pieceLen = first.footprint[0] * U;
    const count = Math.max(1, Math.round(len / pieceLen));
    const step = len / count;
    const rot = alongX ? (dir === 2 ? Math.PI : 0) : (dir === 3 ? 3 * QUARTER : QUARTER);
    const { proto, look } = this.#withState(first, job.state);
    const hl = step / 2, ht = (first.footprint[1] * U) / 2;
    // [UPR2c] entry `lanes` (bridges): a rect wider than one piece = several rows of pieces side by side, no scaling;
    // model `mid` (root in the same file, e.g. the arched Map_Bridge_AsteroidBent) replaces the centre piece of a row of 3+
    const across = alongX ? d : w;
    const lanes = job.entry.lanes ? Math.max(1, Math.round(across / (ht * 2))) : 1;
    const laneStep = across / lanes;
    const midRoot = count >= 3 && typeof job.model?.mid === 'string' ? this.#proto(first.file, job.model.mid) : null;
    const mid = midRoot ? this.#withState(midRoot, job.state) : null;
    for (let j = 0; j < lanes; j++) {
      const off = (j - (lanes - 1) / 2) * laneStep;
      for (let i = 0; i < count; i++) {
        const t = (alongX ? rect.x0 : rect.z0) + (i + 0.5) * step;
        const m = mid && i === Math.floor(count / 2) ? mid : { proto, look };
        if (alongX) this.#push(out, job, m.proto, m.look, t, (rect.z0 + rect.z1) / 2 + off, rot, 1, hl, ht);
        else this.#push(out, job, m.proto, m.look, (rect.x0 + rect.x1) / 2 + off, t, rot, 1, ht, hl);
      }
    }
  }

  // ---------- houses ----------

  #house(job, rect, out) {
    const cfg = this.catalog.house;
    const kit = job.kit;
    if (!cfg || !kit) return;
    const U = MAP_OBJECTS.footprintUnits;
    const set = cfg[job.state === 'ruin' ? 'ruin' : job.state === 'damaged' ? 'damaged' : 'intact'] ?? cfg.intact ?? [];
    if (!set.length) return;
    const look = job.state === 'abandoned' ? LOOK_DARK : LOOK_NORMAL;
    const w = rect.x1 - rect.x0, d = rect.z1 - rect.z0;
    const tw = Math.max(1, Math.round(w / U)), td = Math.max(1, Math.round(d / U));
    const cw = w / tw, cd = d / td;
    const occ = new Uint8Array(tw * td);
    const rng = seededRng(job.seed);
    const free = (i, j, sw, sd) => {
      if (i + sw > tw || j + sd > td) return false;
      for (let b = j; b < j + sd; b++) for (let a = i; a < i + sw; a++) if (occ[b * tw + a]) return false;
      return true;
    };
    const roofOk = !(cfg.roofSkipCultures ?? []).includes(job.culture) && job.state !== 'ruin' && job.state !== 'damaged';
    for (let j = 0; j < td; j++) {
      for (let i = 0; i < tw; i++) {
        if (occ[j * tw + i]) continue;
        const fits = [];
        let bestArea = 0;
        for (const m of set) {
          const [sw, sd] = m.size;
          for (const turned of (sw === sd ? [false] : [false, true])) {
            const a = turned ? sd : sw, b = turned ? sw : sd;
            if (!free(i, j, a, b)) continue;
            fits.push({ m, a, b, turned, weight: m.weight ?? 1 });
            bestArea = Math.max(bestArea, a * b);
          }
        }
        if (!fits.length) continue;
        const pool = rng() < (cfg.preferLargest ?? 0) ? fits.filter((f) => f.a * f.b === bestArea) : fits;
        const f = weighted(pool, rng);
        for (let b = j; b < j + f.b; b++) for (let a = i; a < i + f.a; a++) occ[b * tw + a] = 1;
        const square = f.m.size[0] === f.m.size[1];
        let q = job.dir;
        if (!square) {
          const needOdd = f.turned;
          if (Boolean(q & 1) !== needOdd) q = (needOdd ? 1 : 0) + (rng() < COIN ? 0 : HALF_TURN);
        }
        const proto = this.#proto(kit, `${kit}_${f.m.module}`);
        if (!proto) continue;
        const x = rect.x0 + (i + f.a / 2) * cw, z = rect.z0 + (j + f.b / 2) * cd;
        const house = this.#push(out, job, proto, look, x, z, q * QUARTER, 1, (f.a * cw) / 2, (f.b * cd) / 2);
        if (roofOk && (cfg.roofOn ?? []).includes(f.m.module) && cfg.roofs?.length && rng() < MAP_OBJECTS.roofChance) {
          const roof = this.#proto(kit, `${kit}_${cfg.roofs[Math.floor(rng() * cfg.roofs.length)]}`);
          if (roof) {
            const k = MAP_OBJECTS.roofInset;
            const p = this.#push(out, job, roof, look, x + signed(rng) * k * house.hx, z + signed(rng) * k * house.hz,
              Math.floor(rng() * TURNS) * QUARTER, 1, 0, 0);
            p.topOf = house;
          }
        }
      }
    }
  }

  // ---------- walls and fences (autotiling) ----------

  #tileKeys(rect, outKeys) {
    const t = this.tileCells;
    for (let r = Math.floor(rect.r0 / t); r <= Math.floor(rect.r1 / t); r++) {
      for (let c = Math.floor(rect.c0 / t); c <= Math.floor(rect.c1 / t); c++) outKeys.push(r * this.tileCols + c);
    }
  }

  #tileCentre(key) {
    const t = this.tileCells * this.cellSize;
    const half = this.map.half;
    return { x: ((key % this.tileCols) + 0.5) * t - half, z: (Math.floor(key / this.tileCols) + 0.5) * t - half };
  }

  #wallsAndFences(jobs, allJobs, out, placed) {
    if (!jobs.length) return;
    const wallCfg = this.catalog.wall;
    const neighborKinds = new Set(wallCfg?.neighborKinds ?? []);
    const anyNeighbor = new Set(); // tiles of gates / wall-like objects (every culture)
    const keys = [];
    for (const job of allJobs) {
      if (job.type !== 'object' || !neighborKinds.has(job.s.kind)) continue;
      for (const r of job.rects) { keys.length = 0; this.#tileKeys(r, keys); for (const k of keys) anyNeighbor.add(k); }
    }
    const groups = new Map(); // `${type}|${culture}` → { type, culture, tiles: Map key → job }
    for (const job of jobs) {
      const gk = `${job.type}|${job.culture}`;
      let g = groups.get(gk);
      if (!g) groups.set(gk, g = { type: job.type, culture: job.culture, kit: job.kit, tiles: new Map(), sids: new Set() });
      g.sids.add(job.sid);
      for (const r of job.rects) {
        keys.length = 0;
        this.#tileKeys(r, keys);
        for (const k of keys) if (!g.tiles.has(k)) g.tiles.set(k, { job, rect: r });
      }
    }
    for (const g of groups.values()) {
      const before = out.length;
      if (g.type === 'wall') this.#walls(g, anyNeighbor, out, placed);
      else this.#fences(g, out, placed);
      // a structure whose tiles all went to an earlier one is still drawn (by the shared tiles): no rock under it
      if (out.length > before) for (const sid of g.sids) placed.add(sid);
    }
  }

  #mask(tiles, extra, key) {
    const cols = this.tileCols;
    const has = (k) => tiles.has(k) || (extra ? extra.has(k) : false);
    const c = key % cols;
    let m = 0;
    if (has(key - cols)) m |= N;
    if (c < cols - 1 && has(key + 1)) m |= E;
    if (has(key + cols)) m |= S;
    if (c > 0 && has(key - 1)) m |= W;
    return m;
  }

  #walls(g, anyNeighbor, out, placed) {
    const cfg = this.catalog.wall;
    if (!cfg || !g.kit) return;
    const U = MAP_OBJECTS.wallTileUnits;
    const mods = Object.values(cfg.modules ?? {}).map((m) => ({ module: m.module, mask: parseMask(m.mask) }));
    const cols = this.tileCols;
    for (const [key, { job }] of g.tiles) {
      const mask = this.#mask(g.tiles, anyNeighbor, key);
      let module = null;
      let q = 0;
      if (job.state === 'ruin' && cfg.breach) {
        module = cfg.breach;
        q = (mask & (N | S)) && !(mask & (E | W)) ? 1 : 0;
      } else if (mask === (N | E | S | W) && cfg.interior && g.tiles.has(key - cols - 1) && g.tiles.has(key - cols + 1)
        && g.tiles.has(key + cols - 1) && g.tiles.has(key + cols + 1)) {
        module = cfg.interior;
      } else if (!mask) {
        module = cfg.single;
      } else {
        for (const m of mods) {
          let r = m.mask;
          for (let k = 0; k < 4 && !module; k++) { if (r === mask) { module = m.module; q = k; } r = turn(r); }
          if (module) break;
        }
      }
      const proto = module ? this.#proto(g.kit, `${g.kit}_${module}`) : null;
      if (!proto) continue;
      const { x, z } = this.#tileCentre(key);
      this.#push(out, job, proto, job.state === 'abandoned' ? LOOK_DARK : LOOK_NORMAL, x, z, q * QUARTER, 1, U / 2, U / 2);
      placed.add(job.sid);
    }
  }

  #fences(g, out, placed) {
    const cfg = this.catalog.fence;
    if (!cfg) return;
    const U = MAP_OBJECTS.wallTileUnits;
    let file = g.kit, root = g.kit && cfg.module ? `${g.kit}_${cfg.module}` : null;
    if (!root || !this.protoOf(file, root)) { file = cfg.fallback?.file; root = cfg.fallback?.root; }
    const piece = this.#proto(file, root);
    if (!piece) return;
    for (const [key, { job, rect }] of g.tiles) {
      const mask = this.#mask(g.tiles, null, key);
      let ew = Boolean(mask & (E | W)), ns = Boolean(mask & (N | S));
      if (!ew && !ns) { if (rect.x1 - rect.x0 >= rect.z1 - rect.z0) ew = true; else ns = true; }
      const { x, z } = this.#tileCentre(key);
      const { proto, look } = this.#withState(piece, job.state === 'ruin' ? 'ruin' : job.state);
      if (ew) this.#push(out, job, proto, look, x, z, 0, 1, U / 2, U / 2);
      if (ns) this.#push(out, job, proto, look, x, z, QUARTER, 1, U / 2, U / 2);
      placed.add(job.sid);
    }
  }
}
