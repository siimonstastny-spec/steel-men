// Steel Men – game map loaded from data/maps/<name>.json: size, start positions, super node, obstacles.
//
// File format (see data/maps/basic.json, described in data/README.md):
//   size             – width = depth of the square map (units), centred on 0,0
//   startPositions   – [{ x, z, yaw? }] one per player; yaw defaults to facing the map centre
//   superNode        – { x, z, radius, coreRadius } central resource node (radius = gravel apron, core = obstacle + mine pit)
//   symmetry         – 'rotate4': every obstacle is copied 3× rotated by 90° around the centre
//                      (an obstacle with "mirror": false is placed once)
//   obstacles        – { type: 'rock', x, z, radius, height } | { type: 'ridge', x, z, halfX, halfZ, height }
//   terrain          – overrides of MAP.terrain (flatRadius, hill amplitude…)
// Obstacles are registered as pathfinding obstacles by World.loadMap (NavGrid shapes, GameMap.navShapes).
// [K3b] Campaign mechanics may open / close walls in a rect (setWallOverride: nav / LOS / look) and block a rect
// (blockArea) during a mission – see docs/notes/k3b-w1.md. Without a scenario nothing of it is ever called.
//
// [MAPS] ASCII maps: a file with "rows" (see src/game/AsciiMap.js, docs/notes/maps.md) – size, starts, walls,
// rifts, ore fields and the super node come from the grid. Map ids go through MAPS.list / MAPS.aliases
// (old id 'basic' = 'gen_01AI').
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { MAP, MAPS, MAP_PLANETS, MAP_TERRAIN, MAP_STYLE, ROCK_LOOK, I18N, C8_TERRAIN } from '../config.js';
import { getLanguage } from '../i18n/i18n.js';
import { applyPlanetLook } from '../core/SceneSetup.js';
import { parseAsciiMap, cellAt, CELL, hashSeed } from './AsciiMap.js';
import { applyMapEdgeFade } from './MapEdgeFade.js'; // [W9]
import { terrainGridForMap, lavaCracksForMap } from './TerrainTypes.js'; // [A8-terrain]
import { MapFx, createWallGeometry, createLavaRibbonGeometry } from '../procedural/maps/MapMaterials.js'; // [A8-style]
import { OreMineVisual, MineBatch, createMineMaterials, createApronGeometry, createApronMaterial, createDrapedRingGeometry } from './OreMineVisual.js'; // [ore-mine-visual]
import { applyTerrainLook } from '../render/terrain/TerrainMaterial.js'; // [K11-terrain]
import { logTerrainTiming } from '../render/terrain/ShaderChain.js';
import { buildRockField, createRockGeometry, finishRockGeometry } from '../render/terrain/RockGeometry.js';
import { createRockMaterial, patchRockMaterial } from '../render/terrain/RockMaterial.js';

/** Text in the UI language from a plain string or a { lang: text } object (UI language → fallback language → first entry) */
export function localizedMapText(value) {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  return value[getLanguage()] ?? value[I18N.fallback] ?? Object.values(value)[0] ?? '';
}

/** Canonical map id for an id or alias (unknown ids are returned unchanged and loaded as data/maps/<id>.json) */
export function resolveMapId(name) {
  const id = MAPS.aliases[name] ?? name ?? MAPS.defaultMap;
  return MAPS.list.some((m) => m.id === id) ? id : (name ?? MAPS.defaultMap);
}

/** File name (without .json) of a map id or alias */
export function mapFile(name) {
  const id = resolveMapId(name);
  return MAPS.list.find((m) => m.id === id)?.file ?? id;
}

/** Small deterministic random generator (same rocks every game) */
function seededRandom(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Rotates a map element k × 90° around the centre ((x, z) -> (-z, x)); boxes swap their half sizes */
function rotate(o, k) {
  let r = { ...o };
  for (let i = 0; i < k; i++) {
    r = { ...r, x: -r.z, z: r.x };
    if (r.halfX !== undefined) r = { ...r, halfX: r.halfZ, halfZ: r.halfX };
  }
  return r;
}

const ROTATIONS = 4;
const CUT_EPS = 1e-6; // [K3b] numeric guard: overlaps / wall pieces thinner than this are ignored (not tuning)
const HEIGHT_CLAMP_SHARE = 1e-6; // [K11-terrain] numeric guard: rock height samples stay this share of half inside the map

/** [K3b] Key of a world rect (same rect = same wall override / nav block) */
const rectKey = (r) => `${r.x0},${r.z0},${r.x1},${r.z1}`;

/** [K3b] Does obstacle o ({ x, z, radius } | { x, z, halfX, halfZ }) reach into the world rect r? */
function overlapsRect(o, r) {
  const ex = o.radius ?? o.halfX;
  const ez = o.radius ?? o.halfZ;
  return o.x + ex > r.x0 + CUT_EPS && o.x - ex < r.x1 - CUT_EPS && o.z + ez > r.z0 + CUT_EPS && o.z - ez < r.z1 - CUT_EPS;
}

/** [K3b] Copy of box o (all its keys) reduced to [x0, x1] × [z0, z1], pushed to out unless degenerate */
function pushPiece(o, x0, z0, x1, z1, out) {
  if (x1 - x0 > CUT_EPS && z1 - z0 > CUT_EPS) out.push({ ...o, x: (x0 + x1) / 2, z: (z0 + z1) / 2, halfX: (x1 - x0) / 2, halfZ: (z1 - z0) / 2 });
}

/**
 * [K3b] Pushes the parts of box o lying outside every rect of `rects` into `out` (per rect at most 4 pieces: left, right,
 * front, back – fixed order, deterministic). A box no rect touches is pushed as the same object.
 */
function cutBox(o, rects, out) {
  let pieces = [o];
  for (let k = 0; k < rects.length; k++) {
    const r = rects[k];
    const next = [];
    for (const p of pieces) {
      const px0 = p.x - p.halfX, px1 = p.x + p.halfX, pz0 = p.z - p.halfZ, pz1 = p.z + p.halfZ;
      const ix0 = Math.max(px0, r.x0), ix1 = Math.min(px1, r.x1);
      const iz0 = Math.max(pz0, r.z0), iz1 = Math.min(pz1, r.z1);
      if (ix1 - ix0 <= CUT_EPS || iz1 - iz0 <= CUT_EPS) { next.push(p); continue; }
      pushPiece(p, px0, pz0, ix0, pz1, next); // left
      pushPiece(p, ix1, pz0, px1, pz1, next); // right
      pushPiece(p, ix0, pz0, ix1, iz0, next); // front (between left and right)
      pushPiece(p, ix0, iz1, ix1, pz1, next); // back
    }
    pieces = next;
  }
  for (const p of pieces) out.push(p);
}

export class GameMap {
  /** Loads data/maps/<name>.json */
  static async load(name = MAP.defaultMap) {
    const id = resolveMapId(name);
    const res = await fetch(`${MAP.path}${mapFile(id)}.json`);
    if (!res.ok) throw new Error(`Map ${name}: HTTP ${res.status}`);
    return new GameMap(await res.json(), id);
  }

  /** Map description in the UI language (object form: UI language, then the fallback language, then any entry; string = as is) */
  get description() { return localizedMapText(this.descriptions); }

  constructor(def, id = def.name) {
    this.id = id;
    this.def = def;
    this.name = def.name ?? id;
    // [MAPS] description: a plain string (any language) or { cs, en, ... }; see the `description` getter
    this.descriptions = def.description ?? '';
    // [MAPS] planet look (MAP_PLANETS key in the file's "planet"); null = default look
    this.planetId = MAP_PLANETS[def.planet] ? def.planet : null;
    this.planet = this.planetId ? MAP_PLANETS[this.planetId] : null;
    // [MAPS] ore richness of this map (file key "oreMultiplier", clamped to MAPS.oreMultiplier range); Economy.setupDeposits applies it
    const om = Number(def.oreMultiplier);
    this.oreMultiplier = Number.isFinite(om) && om > 0
      ? Math.min(MAPS.oreMultiplier.max, Math.max(MAPS.oreMultiplier.min, om)) : MAPS.oreMultiplier.default;
    // [MAPS] how seats without a picked start are placed: 'fixed' = Alliances.startOrder as before (gen_01AI,
    // keeps old games identical), 'random' = from the match seed (src/game/MapStarts.js)
    this.startAssignment = def.startAssignment ?? 'random';
    this.ascii = Array.isArray(def.rows) ? parseAsciiMap(def, id) : null;
    const a = this.ascii;
    this.size = a ? a.size : def.size;
    this.half = this.size / 2;
    this.symmetry = a ? null : (def.symmetry ?? null);
    this.terrain = a ? { ...MAPS.ascii.terrain, ...(def.terrain ?? {}) } : (def.terrain ?? {});
    this.superNode = a ? (a.superNode ? { ...a.superNode } : null) : (def.superNode ? { ...def.superNode } : null);
    // Start positions face the centre unless the file says otherwise
    this.startPositions = (a ? a.startPositions : def.startPositions).map((p) => ({
      x: p.x, z: p.z, yaw: p.yaw ?? Math.atan2(-p.x, -p.z),
    }));
    const mirrored = (o) => (this.symmetry !== 'rotate4' || o.mirror === false
      ? [o] : Array.from({ length: ROTATIONS }, (_, k) => rotate(o, k)));
    this.obstacles = a ? a.obstacles : (def.obstacles ?? []).flatMap(mirrored);
    this.rifts = a ? a.rifts : []; // [MAPS] boxes only hover / air units may cross (NavGrid shape flag `rift`)
    // Ore deposits (src/game/OreDeposit.js): listed ones (mirrored like obstacles) + the super node's ore
    this.#listedDeposits = a ? a.deposits(def.seed ?? 0) : (def.oreDeposits ?? []).flatMap(mirrored);
    this.#collectDeposits();
    // [A8-terrain] terrain type layer + flat lava cracks (data only; the visuals are built in build / paintGround)
    this.terrainTypes = terrainGridForMap(this);
    this.lavaCracks = lavaCracksForMap(this);
    this.group = null;
    this.fx = null; // [A8-style] MapFx (stone / lava materials), created by build, freed by dispose
    this.materials = []; // map materials the fog of war darkens (FogOfWar.patchMaterial)
    // [K1a] scenario markers of campaign maps ({ key, index, id, type, substrate, rect: [c0, r0, c1, r1] } in file grid
    // cells, inclusive) and map-object zones (built / liquid …) as in the file; [] / null on other maps
    this.markers = Array.isArray(def.markers) ? def.markers : [];
    this.zones = def.zones ?? null;
    // [C8-terrain] hand-placed height zones (plateau, crater, val, ramp …) in world units; [] = hills only
    this.heightZones = this.#parseHeightZones(def.heightZones);
  }

  /**
   * [C8-terrain] File "heightZones" (ASCII maps: grid cells of the file rows like marker rects; other maps: world units with
   * "units": true) → world-unit zones for SceneSetup.terrainHeight. Entry: { kind, shape?, rect: [c0, r0, c1, r1] (inclusive
   * cells) | center: [col, row] (cell centre = i + 0.5) + radius (+ width for 'ring'), height (units), falloff (cells),
   * dir ('n'|'s'|'w'|'e', ramps: side of the high end), from? (ramps: height of the low end, default the ground), mode? }.
   * The falloff is widened until the smoothstep edge stays under C8_TERRAIN.maxSlopeDeg.
   */
  #parseHeightZones(list) {
    if (!Array.isArray(list) || !list.length) return [];
    const a = this.ascii;
    const n = a?.cols ?? 0;
    const rows = this.def.rows ?? [];
    const padTop = a ? Math.floor((n - rows.length) / 2) : 0;
    // parseAsciiMap centres each short row on its own: take the row the zone starts on (like markerRect); generated maps are square
    const padLeftAt = (r) => (a ? Math.floor((n - String(rows[Math.max(0, Math.min(rows.length - 1, Math.floor(r)))] ?? '').length) / 2) : 0);
    const cfg = C8_TERRAIN;
    const tan = cfg.maxSlopeTan; // constant, not Math.tan (lockstep between engines)
    const out = [];
    for (const e of list) {
      const units = !a || e.units === true;
      const s = units ? 1 : a.cellSize;
      const ox = units ? 0 : padLeftAt(Array.isArray(e.center) ? e.center[1] : Math.min(e.rect?.[1] ?? 0, e.rect?.[3] ?? 0)) * s - a.half;
      const oz = units ? 0 : padTop * s - a.half;
      const height = Number(e.height) || 0;
      const kind = e.kind ?? 'plateau';
      const shape = e.shape ?? (kind === 'ramp' ? 'ramp' : Array.isArray(e.center) ? 'circle' : 'rect');
      const from = Number.isFinite(e.from) ? e.from : null; // ramps: absolute height of the low end (null = the ground)
      const z = { kind, shape, mode: e.mode ?? cfg.kinds[kind] ?? 'set', height, dir: e.dir ?? 'n', from };
      if (shape === 'circle' || shape === 'ring') {
        if (!Array.isArray(e.center)) continue;
        z.cx = e.center[0] * s + ox; z.cz = e.center[1] * s + oz;
        z.r = (Number(e.radius) || 0) * s;
        z.width = (Number(e.width) || cfg.zone.ringWidth) * s;
      } else {
        const r = e.rect;
        if (!Array.isArray(r) || r.length < 4) continue;
        const far = units ? 0 : s; // inclusive cells: the far edge is one cell further
        z.x0 = Math.min(r[0], r[2]) * s + ox; z.x1 = Math.max(r[0], r[2]) * s + far + ox;
        z.z0 = Math.min(r[1], r[3]) * s + oz; z.z1 = Math.max(r[1], r[3]) * s + far + oz;
      }
      if (shape === 'ramp' && (z.x1 <= z.x0 || z.z1 <= z.z0)) continue; // zero-length ramp (t would divide by 0)
      // smoothstep's steepest point: 1.5 × rise / falloff; rise = biggest step the zone makes against the ground / its low end
      const rise = Math.max(Math.abs(height), Math.abs(from ?? 0), Math.abs(height - (from ?? 0)));
      const minFalloff = 1.5 * rise / tan;
      z.falloff = Math.max((Number(e.falloff ?? cfg.zone.falloff) || 0) * s, minFalloff);
      out.push(z);
    }
    return out;
  }

  /** [K1a] Marker instance by id ('t1'), or null */
  marker(id) { return this.markers.find((m) => m.id === id) ?? null; }

  /** [K1a] Every instance of a marker letter ('w' → w1, w2 …), ascending index */
  markersOfKey(key) {
    return this.markers.filter((m) => m.key === key).sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  }

  /**
   * [K1a] Rectangle of a marker: padded-grid cells (inclusive, clamped to the grid) grown by `margin` cells, and its
   * world box { c0, r0, c1, r1, x0, z0, x1, z1 } (x1 / z1 = far edge). Rows padded like parseAsciiMap pads them.
   * null on a map without an ASCII grid or for a marker without rect.
   */
  markerRect(marker, margin = 0) {
    const a = this.ascii;
    const rect = marker?.rect;
    if (!a || !Array.isArray(rect) || rect.length < 4) return null;
    const rows = this.def.rows;
    const n = a.cols;
    const padTop = Math.floor((n - rows.length) / 2);
    const padLeft = Math.floor((n - (rows[rect[1]]?.length ?? n)) / 2);
    const clamp = (v) => Math.max(0, Math.min(n - 1, v));
    const c0 = clamp(Math.min(rect[0], rect[2]) + padLeft - margin);
    const c1 = clamp(Math.max(rect[0], rect[2]) + padLeft + margin);
    const r0 = clamp(Math.min(rect[1], rect[3]) + padTop - margin);
    const r1 = clamp(Math.max(rect[1], rect[3]) + padTop + margin);
    const s = a.cellSize;
    return { c0, r0, c1, r1, x0: c0 * s - a.half, z0: r0 * s - a.half, x1: (c1 + 1) * s - a.half, z1: (r1 + 1) * s - a.half };
  }

  /** [A8-style] Advances the animated lava / rim (visual time, call once per rendered frame; no allocations) */
  update(dt) { this.fx?.update(dt); }

  #listedDeposits = [];

  #collectDeposits() {
    this.oreDeposits = [...this.#listedDeposits];
    if (this.superNode?.ore) {
      const n = this.superNode;
      this.oreDeposits.push({ ...n.ore, x: n.x, z: n.z, radius: n.coreRadius ?? n.radius, superNode: true });
    }
  }

  /** [MAPS] Number of players the map is made for (= start positions) */
  get players() { return this.startPositions.length; }

  /**
   * [MAPS] ASCII maps: places the ore deposits of the fields for this match seed (same seed = same deposits on every
   * client). Call before Economy.setupDeposits(map). Other maps: nothing changes.
   */
  placeDeposits(seed) {
    if (!this.ascii) return this.oreDeposits;
    this.#listedDeposits = this.ascii.deposits(seed);
    this.#collectDeposits();
    return this.oreDeposits;
  }

  /** [MAPS] Cell type (AsciiMap CELL) at a world point; non-ASCII maps: null */
  cellAt(x, z) { return this.ascii ? cellAt(this.ascii, x, z) : null; }

  /** Flat spots of the terrain: starts and the super node */
  get flats() {
    return [...this.startPositions, ...(this.superNode ? [this.superNode] : [])];
  }

  /** Options for SceneSetup.buildTerrainGeometry */
  get terrainOptions() {
    // [C8-terrain] zones + rift dip (ASCII '-' cells) go into the generated heights, which are then smoothed
    return {
      size: this.size, flats: this.flats, terrain: this.terrain, symmetry: this.symmetry, zones: this.heightZones,
      riftAt: this.ascii ? this.#riftAt : null, riftDepth: MAPS.ascii.riftDepth,
    };
  }

  #riftAt = (x, z) => cellAt(this.ascii, x, z) === CELL.rift;

  /** Index of the start position farthest from start i (the "opposite" base) */
  opposite(i) {
    const a = this.startPositions[i];
    let best = i;
    let bestDist = -1;
    this.startPositions.forEach((b, j) => {
      const d = Math.hypot(a.x - b.x, a.z - b.z);
      if (d > bestDist) { best = j; bestDist = d; }
    });
    return best;
  }

  /** Pathfinding shapes (NavGrid format): obstacles + the super node core */
  obstacleShapes() {
    const shapes = this.obstacles.map((o) => (o.radius !== undefined
      ? { x: o.x, z: o.z, radius: o.radius, owner: this }
      : { x: o.x, z: o.z, halfX: o.halfX, halfZ: o.halfZ, owner: this }));
    if (this.superNode?.coreRadius) {
      shapes.push({ x: this.superNode.x, z: this.superNode.z, radius: this.superNode.coreRadius, owner: this });
    }
    for (const r of this.rifts) shapes.push({ x: r.x, z: r.z, halfX: r.halfX, halfZ: r.halfZ, rift: true, owner: this });
    return shapes;
  }

  /**
   * [N7-los] Tall obstacles for line of sight: { x, z, radius | halfX+halfZ, top } with top = absolute height of the
   * upper edge (terrain at the obstacle + its height). Only obstacles >= minHeight; rifts are not included (open
   * air above them). Cached per map (heights are fixed once the map is built); the first call must come after build.
   * @param {{ heightAt: (x:number, z:number) => number }} world  the World (heightAt)
   */
  losBlockers(world, minHeight) {
    if (this.#blockers && this.#blockersMin === minHeight) return this.#blockers;
    this.#blockersMin = minHeight;
    this.#blockers = this.obstacles.filter((o) => (o.height ?? 0) >= minHeight)
      .map((o) => ({ x: o.x, z: o.z, radius: o.radius, halfX: o.halfX, halfZ: o.halfZ, top: world.heightAt(o.x, o.z) + o.height }));
    return this.#blockers;
  }

  /** [N7-walls] Shapes a wall line stops at: tall obstacles (>= minHeight) and rifts, as { x, z, radius | halfX+halfZ } */
  wallStops(minHeight) {
    if (this.#stops && this.#stopsMin === minHeight) return this.#stops;
    this.#stopsMin = minHeight;
    const tall = this.obstacles.filter((o) => (o.height ?? 0) >= minHeight);
    this.#stops = [...tall, ...this.rifts].map((o) => ({ x: o.x, z: o.z, radius: o.radius, halfX: o.halfX, halfZ: o.halfZ }));
    return this.#stops;
  }

  #stops = null;
  #stopsMin = -1;
  #blockers = null;
  #blockersMin = -1;

  // ---------- [K3b] wall overrides (scenario NAV / GATE, docs/notes/k3b-w1.md) ----------
  // Rects where the map's walls are open, per layer: nav (pathfinding + collisions = navShapes), los (line of sight and
  // wall lines = this.obstacles / losBlockers / wallStops), visual (wall blocks drawn). Plus nav blocks (blockArea: a
  // fallen crane, a destroyed bridge). Changed only by scenario mechanics at fixed points of a tick (entity placed /
  // destroyed, action `gate`) – never without a scenario, so other games keep the untouched lists.
  #overrides = [];        // { key, x0, z0, x1, z1, nav, los, visual } (insertion order: deterministic)
  #blocks = [];           // { key, x0, z0, x1, z1, rift, height, clearHeight? }
  overrideVersion = 0;    // [K11-mapObjects] bumped by setWallOverride / blockArea changes (cheap state check)
  #baseObstacles = null;  // this.obstacles before the first los change (this.obstacles = base cut by the los rects)
  #navBase = null;        // obstacleShapes() of the untouched map (first navShapes call = World.#createNav)
  #nav = null;            // current pathfinding shapes (cached until an override / block changes them)
  #stone = null;          // { list, material, heightAt, chunks: Map key → { indices, mesh } } – rebuild of hidden walls

  /** [K3b] Open rects of one layer ('nav' | 'los' | 'visual'), insertion order (allocates: change time only) */
  #openRects(layer) { return this.#overrides.filter((o) => o[layer]); }

  /**
   * [K3b] Pathfinding shapes of the map (NavGrid format): obstacleShapes() of the untouched map, its wall boxes cut by
   * the nav-open rects, plus the nav blocks. Cached – the same array until a change (World registers it as an obstacle
   * source, read by every query: no allocation here). Without overrides it is exactly obstacleShapes().
   */
  navShapes() {
    if (!this.#navBase) this.#navBase = this.obstacleShapes();
    if (!this.#nav) this.#nav = this.#buildNav();
    return this.#nav;
  }

  #buildNav() {
    const open = this.#openRects('nav');
    if (!open.length && !this.#blocks.length) return this.#navBase;
    const out = [];
    for (const s of this.#navBase) {
      if (s.rift || s.radius !== undefined || !open.length) out.push(s);
      else cutBox(s, open, out);
    }
    for (const b of this.#blocks) {
      const shape = { x: (b.x0 + b.x1) / 2, z: (b.z0 + b.z1) / 2, halfX: (b.x1 - b.x0) / 2, halfZ: (b.z1 - b.z0) / 2, owner: this };
      if (b.rift) shape.rift = true;
      if (b.clearHeight !== undefined) shape.clearHeight = b.clearHeight; // [C7-gate]
      out.push(shape);
    }
    return out;
  }

  /**
   * [K3b] Opens (true) / closes (false) the map's walls inside a world rect { x0, z0, x1, z1 } per layer; a layer left
   * undefined stays as it is. nav = pathfinding and collisions, los = line of sight + wall lines, visual = wall blocks.
   * The same rect is one entry (opening twice is harmless). NavGrid sees the new shapes at its next refresh()
   * (World.update) and units re-plan; LOS caches are dropped; only the wall chunks under the rect are rebuilt.
   */
  setWallOverride(rect, { nav, los, visual } = {}) {
    if (!rect || !Number.isFinite(rect.x0)) return;
    this.navShapes(); // the untouched nav base exists before anything changes
    const key = rectKey(rect);
    let e = this.#overrides.find((o) => o.key === key);
    if (!e) {
      e = { key, x0: rect.x0, z0: rect.z0, x1: rect.x1, z1: rect.z1, nav: false, los: false, visual: false };
      this.#overrides.push(e);
    }
    if (nav !== undefined && e.nav !== Boolean(nav)) { e.nav = Boolean(nav); this.#nav = null; this.overrideVersion++; }
    if (los !== undefined && e.los !== Boolean(los)) { e.los = Boolean(los); this.#applyLos(); this.overrideVersion++; }
    if (visual !== undefined && e.visual !== Boolean(visual)) { e.visual = Boolean(visual); this.#refreshStone(e); this.overrideVersion++; }
  }

  /** [K3b] Current override of a rect: { nav, los, visual } (all false when none) */
  wallOverride(rect) {
    const e = rect ? this.#overrides.find((o) => o.key === rectKey(rect)) : null;
    return { nav: Boolean(e?.nav), los: Boolean(e?.los), visual: Boolean(e?.visual) };
  }

  /** [K1c/K3b] Hides the wall blocks under a rect (a scenario entity stands there instead) – visual only */
  hideWallsIn(rect) { this.setWallOverride(rect, { visual: true }); }

  /**
   * [K3b] Blocks a world rect for pathfinding / collisions (fallen crane, destroyed bridge). rift = only hover / air units
   * cross it (NavGrid `rift`); height > 0 = a low rubble block of that height is drawn (visual only). Same rect twice = once.
   */
  blockArea(rect, { rift = false, height = 0, clearHeight } = {}) {
    if (!rect || !Number.isFinite(rect.x0)) return;
    this.navShapes();
    const key = rectKey(rect);
    if (this.#blocks.some((b) => b.key === key)) return;
    const b = { key, x0: rect.x0, z0: rect.z0, x1: rect.x1, z1: rect.z1, rift: Boolean(rift), height: Number(height) || 0 };
    // [C7-gate] a passage under a lintel: blocks only mechs taller than clearHeight (Pathfinding.tallerThan)
    if (Number.isFinite(clearHeight)) b.clearHeight = clearHeight;
    this.#blocks.push(b);
    this.#nav = null;
    this.#addRubble(b);
    this.overrideVersion++; // [K11-mapObjects] renderers re-check map state only when this changes
  }

  // this.obstacles (same array: Minimap / LOS read it) = untouched walls cut by the los-open rects; LOS caches dropped
  #applyLos() {
    this.#baseObstacles ??= this.obstacles.slice();
    const open = this.#openRects('los');
    const list = this.obstacles;
    list.length = 0;
    for (const o of this.#baseObstacles) {
      if (o.radius !== undefined || !open.length) list.push(o);
      else cutBox(o, open, list);
    }
    this.#blockers = null;
    this.#stops = null;
  }

  // Rebuilds the wall chunks with an obstacle under the rect (visual layer changed)
  #refreshStone(rect) {
    const st = this.#stone;
    if (!st || !this.group) return;
    st.field = this.#rockField(); // [K11-terrain] the rock field follows the hidden walls (null = old look)
    this.#rebuildStoneNear([rect]);
  }

  // [K11-terrain] Rebuilds every wall chunk with an obstacle under one of the rects (grown by the rock field's reach:
  // the faces next to a hidden part change too); each chunk once
  #rebuildStoneNear(rects) {
    const st = this.#stone;
    if (!st || !this.group || !rects.length) return;
    // reach of a change: side relief + crest + 2 height-blur passes + one lattice cell (deep crest from the nodes)
    const m = ROCK_LOOK.enabled
      ? ROCK_LOOK.edgeBand + ROCK_LOOK.crestWidth + 2 * ROCK_LOOK.heightBlur + (this.ascii?.cellSize ?? MAPS.ascii.cellSize) : 0;
    const grown = rects.map((r) => ({ x0: r.x0 - m, z0: r.z0 - m, x1: r.x1 + m, z1: r.z1 + m }));
    for (const chunk of st.chunks.values()) {
      if (!chunk.indices.some((i) => grown.some((r) => overlapsRect(st.list[i], r)))) continue;
      if (chunk.mesh) { this.group.remove(chunk.mesh); chunk.mesh.geometry.dispose(); }
      chunk.mesh = this.#stoneMesh(chunk.indices);
      if (chunk.mesh) this.group.add(chunk.mesh);
    }
  }

  // Low stone block over a nav block (height > 0); freed with the map group (dispose traverses its geometries)
  #addRubble(b) {
    const st = this.#stone;
    if (!(b.height > 0) || !st || !this.group) return;
    const x = (b.x0 + b.x1) / 2, z = (b.z0 + b.z1) / 2, hx = (b.x1 - b.x0) / 2, hz = (b.z1 - b.z0) / 2;
    let geo;
    if (ROCK_LOOK.enabled) geo = finishRockGeometry([this.#rockGeometry({ x, z, halfX: hx, halfZ: hz }, b.height, null, st.heightAt, 'rubble')]); // [K11-terrain] heap
    else {
      geo = createWallGeometry({ length: hx * 2, thickness: hz * 2, height: b.height, seed: MAP_STYLE.wallSeed });
      geo.translate(x, this.#baseHeight(x, z, hx, hz, st.heightAt) - MAP_STYLE.wallSink, z);
    }
    const mesh = new THREE.Mesh(geo, st.material);
    mesh.name = 'rubble';
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    this.group.add(mesh);
  }

  /** True when a point is inside the map square */
  contains(x, z) { return Math.abs(x) <= this.half && Math.abs(z) <= this.half; }

  /**
   * Creates the visuals (rocks, ridges, super node, start markers) and adds them to the scene.
   * @param {THREE.Scene} scene
   * @param {(x:number, z:number) => number} heightAt
   */
  build(scene, heightAt) {
    this.dispose();
    applyPlanetLook(scene, this.planet); // [MAPS] light / fog / background (null = default look)
    const ground = scene.getObjectByName('ground');
    if (this.ascii) this.paintGround(ground?.geometry); // before walls: rifts change heights
    this.#paintTerrainTypes(ground?.geometry);          // [A8-terrain] type tint (maps without a layer: unchanged)
    applyMapEdgeFade(ground?.material, this.half);      // [W9] per-pixel shader fade at the border (before the fog patch)
    this.terrainLook = applyTerrainLook(ground?.material, this); // [K11-terrain] smooth type masks + detail shader (after the fade)
    const group = new THREE.Group();
    group.name = 'map';
    this.fx = new MapFx();
    // [A8-style] one shared stone material (UV in world units) for walls and rock blocks. The edge fade patches it first,
    // the fog of war (World.loadMap → patchMaterial on map.materials) is assigned later and chains behind it.
    // [K11-terrain] natural rock (ROCK_LOOK.enabled) instead of the masonry stone; its shader wraps the edge fade
    const stoneMat = this.#material(ROCK_LOOK.enabled ? createRockMaterial(this) : this.fx.getStoneMaterial());
    applyMapEdgeFade(stoneMat, this.half);
    if (ROCK_LOOK.enabled) patchRockMaterial(stoneMat);
    this.#buildStone(group, stoneMat, heightAt);
    this.#buildLava(group, heightAt);
    if (this.superNode) group.add(this.#superNode(this.superNode, heightAt, ground?.geometry ?? null));
    for (const p of this.startPositions) group.add(this.#startMarker(p, heightAt));

    scene.add(group);
    this.group = group;
    for (const b of this.#blocks) this.#addRubble(b); // [K3b] rebuilt map keeps its rubble
    return group;
  }

  dispose() {
    this.terrainLook?.dispose(); // [K11-terrain] this map's mask textures
    this.terrainLook = null;
    if (!this.group) return;
    this.group.parent?.remove(this.group);
    this.group.traverse((o) => o.geometry?.dispose());
    for (const m of this.materials) m.dispose();
    this.materials = [];
    this.fx?.dispose(); // [A8-style] textures + stone / lava / rim materials
    this.fx = null;
    this.group = null;
    this.#stone = null; // [K3b] chunk meshes went with the group
  }

  /**
   * [A8-terrain] Mixes MAP_TERRAIN.colors[type] into the terrain vertex colours (strength MAP_TERRAIN.tintStrength).
   * Each vertex averages 5 samples (centre + 4 offsets of a quarter cell), so the 7-unit cells blend over the 5-unit
   * vertex grid instead of showing hard steps. `solid` / colourless types leave the colour as it is.
   */
  #paintTerrainTypes(geometry) {
    const grid = this.terrainTypes;
    const col = geometry?.attributes.color;
    if (!grid || !col) return;
    const def = MAP_TERRAIN.types.indexOf(MAP_TERRAIN.defaultType);
    if (!grid.data.some((v) => v !== def)) return; // no layer: look as before
    const tints = MAP_TERRAIN.types.map((n) => (MAP_TERRAIN.colors[n] == null ? null : new THREE.Color(MAP_TERRAIN.colors[n])));
    const pos = geometry.attributes.position;
    const base = new THREE.Color();
    const sum = new THREE.Color();
    const s = grid.cellSize * 0.25;
    const idx = (t) => (typeof t === 'number' ? t : MAP_TERRAIN.types.indexOf(t));
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), z = pos.getZ(i);
      base.fromBufferAttribute(col, i);
      sum.setRGB(0, 0, 0);
      for (let k = 0; k < 5; k++) {
        const tint = tints[idx(grid.typeAt(k === 1 ? x - s : k === 2 ? x + s : x, k === 3 ? z - s : k === 4 ? z + s : z))];
        const c = tint ?? base;
        sum.r += c.r; sum.g += c.g; sum.b += c.b;
      }
      sum.multiplyScalar(1 / 5);
      base.lerp(sum, MAP_TERRAIN.tintStrength);
      col.setXYZ(i, base.r, base.g, base.b);
    }
    col.needsUpdate = true;
  }

  /** [A8-style] Lowest terrain point under a footprint (walls stand on it, so no gap shows on a slope) */
  #baseHeight(x, z, hx, hz, heightAt) {
    return Math.min(heightAt(x, z), heightAt(x - hx, z - hz), heightAt(x + hx, z - hz), heightAt(x - hx, z + hz), heightAt(x + hx, z + hz));
  }

  /**
   * [A8-style] Walls (ridge boxes) and rocks (stone blocks) as merged geometry: one mesh per MAP_STYLE.wallChunk square.
   * Heights are the obstacle's `height` from the data (the simulation's LOS uses it); nothing here feeds back into it.
   */
  #buildStone(group, material, heightAt) {
    // [K3b] drawn from the untouched walls (LOS cuts never change the look); the chunks remember their obstacles so a
    // hidden rect (setWallOverride visual) rebuilds only its own chunks. Without overrides the meshes are as before.
    // (a copy: #applyLos later rewrites this.obstacles in place, the chunk indices must keep pointing at the same walls)
    const list = (this.#baseObstacles ??= this.obstacles.slice());
    const chunks = new Map(); // key -> { indices, mesh } (insertion order = obstacle order: deterministic)
    list.forEach((o, i) => {
      const key = `${Math.floor((o.x + this.half) / MAP_STYLE.wallChunk)},${Math.floor((o.z + this.half) / MAP_STYLE.wallChunk)}`;
      let chunk = chunks.get(key);
      if (!chunk) chunks.set(key, chunk = { indices: [], mesh: null });
      chunk.indices.push(i);
    });
    this.#stone = { list, material, heightAt, chunks, field: null };
    const t0 = logTerrainTiming(); // [K11-terrain] debug timing (TERRAIN_LOOK.debugTiming)
    this.#rockStats = t0 ? { modes: {}, finishMs: 0, finishVerts: 0, heightCalls: 0 } : null;
    this.#stone.field = this.#rockField(); // [K11-terrain] distance / height field of the visible walls (null = old look)
    const t1 = logTerrainTiming('rock field', t0);
    for (const chunk of chunks.values()) {
      chunk.mesh = this.#stoneMesh(chunk.indices);
      if (chunk.mesh) group.add(chunk.mesh);
    }
    logTerrainTiming(`rock meshes (${chunks.size} chunks)`, t1);
    this.#logRockStats('rock build');
    this.#rockStats = null;
  }

  // [K3b] One merged mesh of the obstacles `indices` of #stone.list without the visual-open rects (null = nothing left)
  #stoneMesh(indices) {
    const { list, material, heightAt } = this.#stone;
    const hidden = this.#hiddenStone();
    const geos = [];
    for (const i of indices) this.#stoneGeometries(list[i], i, hidden, heightAt, geos);
    if (!geos.length) return null;
    let merged;
    if (ROCK_LOOK.enabled) { // [K11-terrain] welded pieces, smooth normals across them
      const t0 = logTerrainTiming();
      merged = finishRockGeometry(geos);
      const s = this.#rockStats;
      if (s) { s.finishMs += logTerrainTiming() - t0; s.finishVerts += merged.attributes.position.count; }
    }
    else {
      merged = geos.length === 1 ? geos[0] : mergeGeometries(geos, false);
      if (geos.length > 1) for (const g of geos) g.dispose();
    }
    const mesh = new THREE.Mesh(merged, material);
    mesh.name = 'stone';
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    return mesh;
  }

  // Geometry of obstacle i (a ridge: its parts outside the hidden rects; a rock: whole, unless its centre is hidden)
  #stoneGeometries(o, i, hidden, heightAt, out) {
    const isRidge = o.type === 'ridge' || o.radius === undefined;
    if (isRidge) {
      const parts = [];
      if (hidden.length) cutBox(o, hidden, parts); else parts.push(o);
      for (const p of parts) {
        if (ROCK_LOOK.enabled) { out.push(this.#rockGeometry(p, o.height, null, heightAt, 'wall')); continue; } // [K11-terrain]
        const geo = createWallGeometry({ length: p.halfX * 2, thickness: p.halfZ * 2, height: o.height, seed: MAP_STYLE.wallSeed + i });
        geo.translate(p.x, this.#baseHeight(p.x, p.z, p.halfX, p.halfZ, heightAt) - MAP_STYLE.wallSink, p.z);
        out.push(geo);
      }
      return;
    }
    for (const r of hidden) if (o.x > r.x0 && o.x < r.x1 && o.z > r.z0 && o.z < r.z1) return;
    const rand = seededRandom(i + 1);
    const w = o.radius * MAP_STYLE.rockWidthFactor * (1 + (rand() * 2 - 1) * MAP.rock.jitter);
    const d = o.radius * MAP_STYLE.rockWidthFactor * (1 + (rand() * 2 - 1) * MAP.rock.jitter);
    if (ROCK_LOOK.enabled) { // [K11-terrain] boulder: rounded, displaced, buried like the block before
      const box = { x: o.x, z: o.z, halfX: w / 2, halfZ: d / 2, rotation: rand() * Math.PI * 2 };
      out.push(this.#rockGeometry(box, o.height, this.#baseHeight(o.x, o.z, w / 2, d / 2, heightAt) - o.height * MAP.rock.sink, heightAt, 'boulder'));
      return;
    }
    const geo = createWallGeometry({ length: w, thickness: d, height: o.height, seed: MAP_STYLE.wallSeed + i });
    geo.rotateY(rand() * Math.PI * 2);
    geo.translate(o.x, this.#baseHeight(o.x, o.z, w / 2, d / 2, heightAt) - o.height * MAP.rock.sink, o.z);
    out.push(geo);
  }

  // ---------- [K11-terrain] natural rock (src/render/terrain/RockGeometry.js) ----------
  #stoneExclusions = []; // world rects without rock (map objects stand there): setStoneExclusions
  #clampSource = null;   // heightAt the clamped wrapper was made for
  #clampedHeightAt = null;
  #rockStats = null;     // debug timing of the rock build (TERRAIN_LOOK.debugTiming), null otherwise

  /** [K11-terrain] Rects where no rock is drawn: visual wall overrides (K3b) + stone exclusions (allocates: change time only) */
  #hiddenStone() {
    const open = this.#openRects('visual');
    return this.#stoneExclusions.length ? [...open, ...this.#stoneExclusions] : open;
  }

  /** [K11-terrain] Field of the visible wall pieces (walls meet without seams, only outside faces get relief) */
  #rockField() {
    const st = this.#stone;
    if (!ROCK_LOOK.enabled || !st) return null;
    const hidden = this.#hiddenStone();
    const boxes = [];
    for (const o of st.list) {
      if (!(o.type === 'ridge' || o.radius === undefined)) continue;
      if (hidden.length) cutBox(o, hidden, boxes); else boxes.push(o);
    }
    return buildRockField(boxes, this.size, ROCK_LOOK);
  }

  /** [K11-terrain] Rock geometry of a box; base = bottom y (walls: lowest terrain under the piece minus the sink) */
  #rockGeometry(box, height, base, rawHeightAt, mode) {
    const cfg = mode === 'wall' ? ROCK_LOOK : { ...ROCK_LOOK, ...(ROCK_LOOK[mode] ?? {}) };
    // displaced border vertices leave the map: World.heightAt falls back to a ray cast there (ms per call) – clamp inside.
    // Not to ±half exactly: with a non-integer size × MAP.segmentsPerUnit (e.g. 924 units → 185 segments) x = +half
    // gives fx = 185.00000000000003 > segments in sampleHeightField → null → ray cast for every border vertex.
    if (rawHeightAt !== this.#clampSource) {
      const h = this.half - this.half * HEIGHT_CLAMP_SHARE;
      this.#clampSource = rawHeightAt;
      this.#clampedHeightAt = (x, z) => {
        if (this.#rockStats) this.#rockStats.heightCalls++;
        return rawHeightAt(x < -h ? -h : x > h ? h : x, z < -h ? -h : z > h ? h : z);
      };
    }
    const heightAt = this.#clampedHeightAt;
    const t0 = logTerrainTiming();
    const geo = createRockGeometry({
      x: box.x, z: box.z, halfX: box.halfX, halfZ: box.halfZ, rotation: box.rotation ?? 0, height,
      base: base ?? this.#baseHeight(box.x, box.z, box.halfX, box.halfZ, heightAt) - MAP_STYLE.wallSink,
      heightAt, field: mode === 'wall' ? this.#stone?.field ?? null : null, cfg,
      cellSize: this.ascii?.cellSize ?? MAPS.ascii.cellSize, origin: -this.half,
      seed: (ROCK_LOOK.noiseSeed + MAP_STYLE.wallSeed + hashSeed('rock', this.id)) | 0,
    });
    const s = this.#rockStats;
    if (s) {
      const m = (s.modes[mode] ??= { pieces: 0, verts: 0, ms: 0 });
      m.pieces++; m.verts += geo.attributes.position.count; m.ms += logTerrainTiming() - t0;
    }
    return geo;
  }

  // [K11-terrain] debug timing summary of the rock build (one console line per piece type + weld + height samples)
  #logRockStats(label) {
    const s = this.#rockStats;
    if (!s) return;
    for (const [mode, m] of Object.entries(s.modes)) {
      console.info(`[K11-terrain] ${label} ${mode}: ${m.pieces} pieces, ${m.verts} verts, ${m.ms.toFixed(1)} ms`);
    }
    console.info(`[K11-terrain] ${label} weld (finishRockGeometry): ${s.finishMs.toFixed(1)} ms, ${s.finishVerts} verts out; heightAt calls: ${s.heightCalls}`);
  }

  /**
   * [K11-terrain] Leaves the rock (walls, rock blocks) out of world rects [{ x0, z0, x1, z1 }] – visual only (nav, LOS
   * and wall lines keep the cells). For map objects standing on '#' cells (K11-R). Replaces the previous list; when the
   * map is built, the field and the affected wall chunks are rebuilt at once. Call before build to avoid a rebuild.
   */
  setStoneExclusions(rects) {
    const old = this.#stoneExclusions;
    this.#stoneExclusions = (rects ?? []).filter((r) => r && Number.isFinite(r.x0)).map((r) => ({ x0: r.x0, z0: r.z0, x1: r.x1, z1: r.z1 }));
    const st = this.#stone;
    if (!st || !this.group) return;
    st.field = this.#rockField();
    this.#rebuildStoneNear([...old, ...this.#stoneExclusions]);
  }

  /**
   * [A8-style] Flat lava in the cracks (no digging): all cracks in one lava + one rim geometry. The ribbons are resampled
   * to MAP_STYLE.lavaStep and every vertex gets y = terrain + lift, so they follow the ground.
   */
  #buildLava(group, heightAt) {
    if (!this.lavaCracks?.length) return;
    const lava = [], rim = [];
    for (const crack of this.lavaCracks) {
      const pts = this.#resample(crack.points, MAP_STYLE.lavaStep);
      if (pts.length < 2) continue;
      lava.push(this.#ribbon(pts, crack.width, MAP_STYLE.lavaLift, heightAt));
      rim.push(this.#ribbon(pts, crack.width * MAP_STYLE.rimWidthFactor, MAP_STYLE.rimLift, heightAt));
    }
    if (!lava.length) return;
    const add = (geos, material, order, name) => {
      const merged = geos.length === 1 ? geos[0] : mergeGeometries(geos, false);
      if (geos.length > 1) for (const g of geos) g.dispose();
      const mesh = new THREE.Mesh(merged, material);
      mesh.name = name;
      mesh.renderOrder = order;
      group.add(mesh);
    };
    const lavaMat = this.#fogAware(this.fx.getLavaMaterial());
    const rimMat = this.#fogAware(this.fx.getRimMaterial());
    add(lava, lavaMat, MAP_STYLE.lavaRenderOrder, 'lava');
    add(rim, rimMat, MAP_STYLE.rimRenderOrder, 'lavaRim');
  }

  /** Polyline resampled to (about) equal steps */
  #resample(points, step) {
    const out = [];
    for (let i = 0; i < points.length - 1; i++) {
      const a = points[i], b = points[i + 1];
      const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / step));
      for (let k = 0; k < n; k++) out.push({ x: a.x + (b.x - a.x) * k / n, z: a.z + (b.z - a.z) * k / n });
    }
    if (points.length) out.push({ x: points[points.length - 1].x, z: points[points.length - 1].z });
    return out;
  }

  #ribbon(points, width, lift, heightAt) {
    const geo = createLavaRibbonGeometry(points, width, 0);
    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) pos.setY(i, heightAt(pos.getX(i), pos.getZ(i)) + lift);
    pos.needsUpdate = true;
    geo.computeVertexNormals();
    geo.computeBoundingBox();
    geo.computeBoundingSphere();
    return geo;
  }

  /**
   * [A8-style] The fog of war (FogOfWar.patchMaterial) patches stock-material shader chunks, which the lava / rim shaders do
   * not have. This registers the material in `materials` (World patches those) and applies the same darkening in a hook:
   * the fog's own function is only called on a probe to take its uniforms (fogMap, fogMapSize).
   */
  #fogAware(material) {
    let fogFn = null;
    const patch = (shader) => {
      if (!fogFn) return;
      const probe = { uniforms: {}, vertexShader: '', fragmentShader: '' };
      fogFn(probe);
      shader.uniforms.fogMap = probe.uniforms.fogMap;
      shader.uniforms.fogMapSize = probe.uniforms.fogMapSize;
      shader.vertexShader = shader.vertexShader
        .replace('varying vec2 vXZ;', 'varying vec2 vXZ;\nuniform float fogMapSize;\nvarying vec2 vFogMapUv;')
        .replace('vXZ = wp.xz;', 'vXZ = wp.xz;\nvFogMapUv = wp.xz / fogMapSize + 0.5;');
      shader.fragmentShader = shader.fragmentShader
        .replace('varying vec2 vXZ;', 'varying vec2 vXZ;\nuniform sampler2D fogMap;\nvarying vec2 vFogMapUv;')
        .replace('#include <fog_fragment>', '#include <fog_fragment>\ngl_FragColor.rgb *= texture2D(fogMap, vFogMapUv).r;');
    };
    Object.defineProperty(material, 'onBeforeCompile', { configurable: true, get: () => patch, set: (fn) => { fogFn = fn; } });
    Object.defineProperty(material, 'customProgramCacheKey', { configurable: true, get: () => () => 'mapFxFog', set: () => {} });
    this.materials.push(material);
    return material;
  }

  /**
   * [MAPS] ASCII maps: tints the terrain vertex colours by cell type (grass / concrete / field / rift) and sinks the
   * terrain under rift cells (also in the height field, so World.heightAt follows). Deterministic (map data only).
   * @param {THREE.BufferGeometry} geometry  terrain from SceneSetup.buildTerrainGeometry (World.loadMap)
   */
  paintGround(geometry) {
    if (!this.ascii || !geometry) return;
    const cfg = MAPS.ascii;
    const pos = geometry.attributes.position;
    const col = geometry.attributes.color;
    const heights = geometry.userData.heightField?.heights;
    const names = Object.keys(CELL);
    const palette = this.planet?.colors ?? cfg.colors;
    const tints = names.map((k) => new THREE.Color(palette[k] ?? palette.grass));
    const c = new THREE.Color();
    for (let i = 0; i < pos.count; i++) {
      const type = cellAt(this.ascii, pos.getX(i), pos.getZ(i));
      if (col) {
        c.fromBufferAttribute(col, i).lerp(tints[type], cfg.tintStrength);
        col.setXYZ(i, c.r, c.g, c.b);
      }
      if (type === CELL.rift && !C8_TERRAIN.riftInHeights) { // [C8-terrain] else already in the generated (smoothed) heights
        const h = pos.getY(i) - cfg.riftDepth;
        pos.setY(i, h);
        if (heights) heights[i] = h;
      }
    }
    if (col) col.needsUpdate = true;
    pos.needsUpdate = true;
    geometry.computeVertexNormals();
    geometry.computeBoundingBox();
  }

  // ---------- visuals ----------

  #material(mat) { this.materials.push(mat); return mat; }

  #superNode(node, heightAt, terrain) {
    // [ore-mine-visual] worked gravel apron + edge glow; the pit itself belongs to the super node's OreDeposit
    // (OreMineVisual, depletes like any deposit). A super node without ore gets a static pit here.
    const cfg = MAP.superNode;
    const group = new THREE.Group();
    group.name = 'superNode';
    group.position.set(node.x, heightAt(node.x, node.z), node.z);
    const core = node.coreRadius ?? node.radius;

    const apron = new THREE.Mesh(
      createApronGeometry({ x: node.x, z: node.z, radius: node.radius, coreRadius: core, heightAt, planet: this.planet }),
      this.#material(createApronMaterial()),
    );
    apron.name = 'superNodeApron';
    apron.receiveShadow = true;
    group.add(apron);

    if (!node.ore) {
      const mats = createMineMaterials();
      mats.ore.dispose(); // regular ore material not needed here
      const superOre = this.#material(mats.superOre);
      // own batch in the super node group's space (origin = group position); geometries freed by Map.dispose
      const batch = new MineBatch({ stone: this.#material(mats.stone), ore: superOre, superOre }, group.position);
      const pit = new OreMineVisual({
        x: node.x, z: node.z, radius: core, superNode: true, heightAt, planet: this.planet, terrain, batch,
      });
      batch.flush();
      pit.group.position.set(0, 0, 0); // pick proxy, local to the super node group
      group.add(pit.group, batch.group);
    }

    const glow = new THREE.Mesh(
      createDrapedRingGeometry({
        x: node.x, z: node.z, inner: node.radius - cfg.glowWidth, outer: node.radius, segments: cfg.glowSegments,
        lift: cfg.apron.lift + MAP.startMarker.height, heightAt,
      }),
      this.#material(new THREE.MeshBasicMaterial({ color: cfg.glowColor, transparent: true, opacity: cfg.glowOpacity, side: THREE.DoubleSide, depthWrite: false })),
    );
    glow.name = 'superNodeGlow';
    group.add(glow);
    return group;
  }

  #startMarker(p, heightAt) {
    const cfg = MAP.startMarker;
    const mesh = new THREE.Mesh(
      new THREE.RingGeometry(cfg.radius - cfg.width, cfg.radius, cfg.segments),
      this.#material(new THREE.MeshBasicMaterial({ color: cfg.color, transparent: true, opacity: cfg.opacity, side: THREE.DoubleSide, depthWrite: false })),
    );
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(p.x, heightAt(p.x, p.z) + cfg.height, p.z);
    mesh.name = 'startMarker';
    return mesh;
  }
}
