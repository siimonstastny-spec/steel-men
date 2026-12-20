// Steel Men – scenario zones (DESIGN 3.1 "Náklady"): every marker instance ('m:t1') and every marker letter ('m:w' = all
// its instances) is a zone. One grid cell → zone list (CSR, Uint16 zone indices) is built once from markers.rect; unit
// counts per zone × team × kind are recounted once per evaluation in one pass over the unit lists (no allocation).
// Markers on wall substrate (`B`: objective, gate, tank) get a margin of SCENARIO.zoneWallMargin cells, so units standing
// next to the walled block count as "in the zone" (capture, DESIGN MECHANICS CAPT); zoneWallMarginByType: other margin per type.
// zoneHeld: hold trackers registered at load (zone, group) are updated on every recount, independent of which
// conditions happen to be evaluated – held time is the same on every client.
import { SCENARIO } from '../../config.js';
import { areHostile } from '../Alliances.js';

export const ZONE_KIND = { mech: 0, vehicle: 1, crew: 2, structure: 3 };
const KINDS = 4;
// world lists and the kind their units count as (crews inside a mech / bay are skipped)
const LISTS = ['mechs', 'vehicles', 'crews', 'structures'];
const LIST_KIND = [ZONE_KIND.mech, ZONE_KIND.vehicle, ZONE_KIND.crew, ZONE_KIND.structure];

export const isLive = (u) => !!u && !u.destroyed && !u.dead && !u.removed;

/**
 * [capture] A group member (tag / wave) the group lost without it dying: it now belongs to another team than `team`, the one
 * it had when it joined – enemy, ally or neutral alike (a crew captured the crewless mech). An owner change made by the
 * scenario itself (Scenario.setOwner: action, defectHalf, clanJoins) is no loss: setOwner moves the join team along.
 * A lost member counts as destroyed for that group (`destroyed`, `alive`, `waveAlive`); `captured` still sees it.
 */
export const lostFrom = (u, team) => u.team !== team;

export class Zones {
  /** @param {import('./Scenario.js').Scenario} sc */
  constructor(sc) {
    this.sc = sc;
    const map = sc.world.map;
    const a = map?.ascii ?? null;
    this.cols = a ? a.cols : 0;
    this.cellSize = a ? a.cellSize : 1;
    this.half = a ? a.half : 0;
    this.teamCount = sc.teamCount;
    this.index = new Map(); // 'm:t1' / 'm:w' -> zone index (lookup only, never iterated)
    this.zoneRects = [];    // zone index -> [rect…] (Map.markerRect boxes)
    this.zoneRefs = [];     // zone index -> ref
    const marginOf = (m) => (m.substrate === 'B' ? SCENARIO.zoneWallMarginByType[m.type] ?? SCENARIO.zoneWallMargin : 0);
    const markers = map?.markers ?? [];
    const keys = [];
    for (const m of markers) {
      const rect = map.markerRect(m, marginOf(m));
      if (!rect) continue;
      this.#add(`m:${m.id}`, [rect]);
      if (m.key && !keys.includes(m.key)) keys.push(m.key);
    }
    for (const key of keys) {
      if (this.index.has(`m:${key}`)) continue;
      const rects = [];
      for (const m of map.markersOfKey(key)) {
        const r = map.markerRect(m, marginOf(m));
        if (r) rects.push(r);
      }
      if (rects.length) this.#add(`m:${key}`, rects);
    }
    this.#buildGrid();
    this.counts = new Int32Array(Math.max(1, this.zoneRefs.length * this.teamCount * KINDS));
    this.holds = [];        // { zone, ref, since } – zoneHeld trackers
    this.recountTick = -1;
  }

  #add(ref, rects) {
    this.index.set(ref, this.zoneRefs.length);
    this.zoneRefs.push(ref);
    this.zoneRects.push(rects);
  }

  #buildGrid() {
    const n = this.cols;
    const cells = n * n;
    this.cellStart = new Uint32Array(cells + 1);
    const perCell = new Uint32Array(cells);
    const visit = (fn) => this.zoneRects.forEach((rects, z) => {
      for (const r of rects) for (let row = r.r0; row <= r.r1; row++) for (let c = r.c0; c <= r.c1; c++) fn(row * n + c, z);
    });
    // a cell covered twice by the same zone (letter zone over overlapping rects) is listed once
    const last = new Int32Array(cells).fill(-1);
    visit((cell, z) => { if (last[cell] !== z) { last[cell] = z; perCell[cell]++; } });
    for (let i = 0; i < cells; i++) this.cellStart[i + 1] = this.cellStart[i] + perCell[i];
    this.cellZones = new Uint16Array(this.cellStart[cells]);
    const fill = new Uint32Array(cells);
    last.fill(-1);
    visit((cell, z) => {
      if (last[cell] === z) return;
      last[cell] = z;
      this.cellZones[this.cellStart[cell] + fill[cell]++] = z;
    });
  }

  /** Zone index of a reference ('m:t1', 'm:w'), -1 when the map has no such marker */
  zoneOf(ref) { return this.index.get(ref) ?? -1; }

  /** Cell index of a world point, -1 outside the grid */
  cellOf(x, z) {
    const c = Math.floor((x + this.half) / this.cellSize);
    const r = Math.floor((z + this.half) / this.cellSize);
    if (c < 0 || r < 0 || c >= this.cols || r >= this.cols) return -1;
    return r * this.cols + c;
  }

  /** Is the world point inside the zone? */
  contains(zone, x, z) {
    const cell = this.cellOf(x, z);
    if (cell < 0 || zone < 0) return false;
    for (let i = this.cellStart[cell], e = this.cellStart[cell + 1]; i < e; i++) if (this.cellZones[i] === zone) return true;
    return false;
  }

  /** Registers a zoneHeld tracker (load time); returns its id */
  registerHold(zone, ref) {
    const found = this.holds.findIndex((h) => h.zone === zone && h.ref === ref);
    if (found >= 0) return found;
    this.holds.push({ zone, ref, since: -1 });
    return this.holds.length - 1;
  }

  /** Recounts every zone (one pass over the unit lists) and advances the hold trackers. Called once per evaluation. */
  recount() {
    const world = this.sc.world;
    const tick = world.tick;
    if (this.recountTick === tick) return;
    this.recountTick = tick;
    const counts = this.counts;
    counts.fill(0);
    if (!this.cellZones.length) { this.#updateHolds(tick); return; }
    const T = this.teamCount;
    for (let l = 0; l < LISTS.length; l++) {
      const list = world[LISTS[l]];
      const kind = LIST_KIND[l];
      for (let i = 0; i < list.length; i++) {
        const u = list[i];
        if (!isLive(u) || u.inside) continue;
        const team = u.team;
        if (!(team >= 0 && team < T)) continue;
        const cell = this.cellOf(u.position.x, u.position.z);
        if (cell < 0) continue;
        for (let k = this.cellStart[cell], e = this.cellStart[cell + 1]; k < e; k++) {
          counts[(this.cellZones[k] * T + team) * KINDS + kind]++;
        }
      }
    }
    this.#updateHolds(tick);
  }

  /**
   * Units of these teams in the zone (after recount). kind: 'mech' | 'vehicle' | 'crew' | 'structure' | 'any'
   * ('any' = mobile units: mechs, vehicles, crews outside).
   */
  count(zone, teams, kind = 'any') {
    if (zone < 0) return 0;
    const T = this.teamCount;
    const k = ZONE_KIND[kind];
    let sum = 0;
    for (let i = 0; i < teams.length; i++) {
      const team = teams[i];
      if (!(team >= 0 && team < T)) continue;
      const base = (zone * T + team) * KINDS;
      if (k === undefined) sum += this.counts[base] + this.counts[base + 1] + this.counts[base + 2];
      else sum += this.counts[base + k];
    }
    return sum;
  }

  /** Mobile units of one team in the zone */
  #teamCount(zone, team) {
    const base = (zone * this.teamCount + team) * KINDS;
    return this.counts[base] + this.counts[base + 1] + this.counts[base + 2];
  }

  /** Is a team hostile to the group present in the zone? */
  contested(zone, group) {
    for (let t = 0; t < this.teamCount; t++) {
      if (group.includes(t) || this.#teamCount(zone, t) === 0) continue;
      for (let i = 0; i < group.length; i++) if (areHostile(t, group[i])) return true;
    }
    return false;
  }

  #updateHolds(tick) {
    for (const h of this.holds) {
      const group = this.sc.teams(h.ref);
      const held = h.zone >= 0 && this.count(h.zone, group) > 0 && !this.contested(h.zone, group);
      if (!held) h.since = -1;
      else if (h.since < 0) h.since = tick;
    }
  }

  /** Ticks the zone has been held by the tracker's group without an enemy (0 = not held) */
  heldTicks(holdId) {
    const h = this.holds[holdId];
    return !h || h.since < 0 ? 0 : this.sc.world.tick - h.since + 1;
  }

  hashInto(mix) {
    mix(this.holds.length);
    for (const h of this.holds) mix(h.since);
  }
}
