// Steel Men – scenario entities (DESIGN 2.1 / 2.2): objective, gate, terminal, tank, landmark, mirror, ark … from
// data/campaign/entities.json ({ hp, armor, blocking, visual: { color, height }, explosion? }), outside stats.json.
//   entityJob(world, entityId, rect, team, tag, data) → { load, add } for loadThenAdd / spawnDeferred (add returns it)
//   isEntity(u), entityId(u), disposeEntities(world)
// An entity is a finished, unarmed "building" in world.structures: a Combat target (takeDamage / destroy), part of
// world.allUnits (state hash), a pathfinding obstacle (its footprint = the marker rect, unless `blocking: false`).
// It never produces, never counts as a side's building (Scenario.isEliminated / structureCount skip isEntity).
// Drawn as one block: shared unit-box geometry, one shared material per colour (reference counted, dispose()).
// On a wall marker (substrate `B`) the wall cells stay blocked for pathfinding, the walls under the entity stop no shots
// and are not drawn (GameMap.setWallOverride los + visual), the block is raised over the wall top.
// [K3b] entities.json also: `nav` (open / close / keep – what its destruction does to passability, k3b/nav.js, with
// `navGrow`, `navRift`, `debris`), `chainDelay` / `chain` (k3b/chain.js). Gates: setGateOpen (action `gate`, k3b/gate.js).
import * as THREE from 'three';
import { SCENARIO, MAPS, VFX, STRUCTURE } from '../../config.js';
import { applyArmor } from '../../data/Stats.js';
import { dealDamage, isTargetable } from '../Combat.js';
import { CELL } from '../AsciiMap.js';
import { t } from '../../i18n/i18n.js';
import { applyEntityNav, entityPlacedOnWall, markerIdOf } from './k3b/nav.js';
import { isChainable, primeChain } from './k3b/chain.js';

const DEFAULT_COLOR = SCENARIO.entityColor;     // block colour without visual.color
const VISUAL_GROW = SCENARIO.entityVisualGrow;  // block on wall cells this much wider (no z-fighting with the walls)
const AIM_FACTOR = SCENARIO.entityAimFactor;    // aim point at this share of the block height
const OPEN_SCALE = SCENARIO.gateOpenScale ?? 0.12; // SCENARIO.gateOpenScale – open gate block height share
const MIN_SIZE = 0.5;           // numeric guard: smallest half size / height of a block (degenerate rect or data)

// ---------- shared visual assets ----------

let boxGeometry = null;         // 1×1×1, bottom at y = 0
let geometryUsers = 0;
const materials = new Map();    // colour → { material, users }
// Entities holding a block (from creation to dispose) – released by disposeEntities even when one left world.structures
// without destroy() (side surrender, K3 removals). Visual bookkeeping only: never read by the simulation.
const liveEntities = new Set();

function acquireVisual(color) {
  if (!boxGeometry) {
    boxGeometry = new THREE.BoxGeometry(1, 1, 1);
    boxGeometry.translate(0, 0.5, 0);
  }
  geometryUsers++;
  let entry = materials.get(color);
  if (!entry) {
    entry = { material: new THREE.MeshStandardMaterial({ color, roughness: 0.8, metalness: 0.2 }), users: 0 };
    materials.set(color, entry);
  }
  entry.users++;
  return { geometry: boxGeometry, material: entry.material };
}

function releaseVisual(color) {
  const entry = materials.get(color);
  if (entry && --entry.users <= 0) { entry.material.dispose(); materials.delete(color); }
  if (--geometryUsers <= 0) { boxGeometry?.dispose(); boxGeometry = null; geometryUsers = 0; }
}

// ---------- helpers ----------

export const isEntity = (u) => Boolean(u?.isEntity);
export const entityId = (u) => (u?.isEntity ? u.entityId : null);

const NO_SHAPES = Object.freeze([]);
const NO_LIST = Object.freeze([]);

// [K3b] #blast scratch (hit units / edge distances / primed entities), reused by every explosion. A blast inside a blast
// (an explosive entity with `chain: false` killed by it, or primeChain without a scenario) uses fresh arrays instead.
const BLAST_UNITS = [];
const BLAST_DIST = [];
const BLAST_PRIMED = [];
let blastBusy = false;

/** Highest wall block of the map (walls jitter around MAPS.ascii.wallHeight) */
const wallTop = () => (MAPS.ascii?.wallHeight ?? 0) * (1 + (MAPS.ascii?.wallHeightJitter ?? 0));

/** Does the rect lie on wall cells (marker on substrate `B`)? Checks the centre cell. */
function onWall(world, rect) {
  const map = world?.map;
  if (!map?.cellAt) return false;
  return map.cellAt((rect.x0 + rect.x1) / 2, (rect.z0 + rect.z1) / 2) === CELL.wall;
}

/**
 * [K11] True when the map-object renderer drew a model on exactly this marker rect (world.mapObjects.tracked, built by
 * the map load before the scenario places entities). Visual only: reads renderer state, changes no simulation state.
 */
function mapObjectCovers(world, rect) {
  const tracked = world?.mapObjects?.tracked;
  if (!tracked || !Number.isFinite(rect?.c0)) return false;
  for (let i = 0; i < tracked.length; i++) {
    const tr = tracked[i];
    const r = tr.rect;
    if (tr.placements.length && r.c0 === rect.c0 && r.r0 === rect.r0 && r.c1 === rect.c1 && r.r1 === rect.r1) return true;
  }
  return false;
}

export class ScenarioEntity extends THREE.Group {
  /**
   * @param {string} id   entities.json key
   * @param {object} def  entities.json entry
   * @param {{x0:number, z0:number, x1:number, z1:number}} rect  footprint (world box)
   * @param {number} team
   * @param {{wall?: boolean}} [opts]
   */
  constructor(id, def, rect, team, { wall = false } = {}) {
    super();
    this.isEntity = true;
    this.entityId = id;
    this.unitId = `entity:${id}`;  // never a stats.json id (no stats lookups by unitId succeed by accident)
    this.race = null;
    this.team = team;
    const key = `entity.${id}`;
    const text = t(key);
    this.name = text === key ? id : text;
    this.def = def;
    this.onWall = wall;
    // [K3b] footprint as placed (world box + cells when from a marker) and the marker it stands on (entityJob.add)
    this.scnRect = { x0: rect.x0, z0: rect.z0, x1: rect.x1, z1: rect.z1, c0: rect.c0, r0: rect.r0, c1: rect.c1, r1: rect.r1 };
    this.markerId = null;
    this.gateOpen = false;     // [K3b] opened by the action `gate`: no obstacle, block lowered (setGateOpen)
    this.chainPrimed = false;  // [K3b] hit by a blast, goes off after its chainDelay (k3b/chain.js)
    this.complete = true;
    this.progress = 1;
    this.dead = false;
    this.removed = false;
    this.speed = 0;
    this.powered = true;
    this.world = null;
    this.spawnCount = 0;
    this.rally = [];
    this.spawnBehaviour = null;
    this.weapons = NO_LIST;
    this.maxHp = Math.max(1, Number(def.hp) || 1);
    this.hp = this.maxHp;
    // minimal stats: what generic structure code reads (armor for Combat, no income / energy / production / sight)
    this.stats = Object.freeze({
      hp: this.maxHp,
      armor: Object.freeze({ physical: def.armor?.physical ?? 0, energy: def.armor?.energy ?? 0 }),
      produces: NO_LIST, weapons: NO_LIST, energyUse: 0, sightRange: 0, entity: true,
    });
    const halfX = Math.max(MIN_SIZE, (rect.x1 - rect.x0) / 2);
    const halfZ = Math.max(MIN_SIZE, (rect.z1 - rect.z0) / 2);
    this.fp = { halfX, halfZ, bodyHeight: 0, offsetX: 0, offsetZ: 0 };
    this.footprint = { halfX, halfZ };
    this.radius = (halfX + halfZ) / 2;
    this.blocking = def.blocking !== false;
    const ownHeight = Math.max(MIN_SIZE, Number(def.visual?.height) || SCENARIO.entityDefaultHeight);
    this.visualHeight = wall ? Math.max(ownHeight, wallTop() + SCENARIO.entityWallLift) : ownHeight;
    this.bodyHeight = ownHeight;   // simulation height (aim, splash): from data, not from the raised visual
    this.fp.bodyHeight = ownHeight;
    this.aimHeight = ownHeight * AIM_FACTOR;
    this.color = typeof def.visual?.color === 'string' ? def.visual.color : DEFAULT_COLOR;
    this.mesh = null;
    this.#buildVisual(wall);
  }

  #buildVisual(wall) {
    const { geometry, material } = acquireVisual(this.color);
    const grow = wall ? VISUAL_GROW : 0;
    const mesh = new THREE.Mesh(geometry, material);
    mesh.scale.set(this.fp.halfX * 2 + grow, this.visualHeight, this.fp.halfZ * 2 + grow);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.userData.unit = this;
    this.add(mesh);
    this.mesh = mesh;
    liveEntities.add(this);
  }

  /**
   * [K11] A map object draws this entity: the block is not rendered (no shadow either). The mesh stays as the
   * click / pick target, so HP, collision (obstacle) and targeting work unchanged.
   */
  hideBlock() { if (this.mesh) this.mesh.visible = false; }

  /** Same shape as Structure.load (spawnDeferred / loadThenAdd); the block is built synchronously */
  async load() { return this; }

  setup() {}
  applyResearch() {}
  refreshTeamColor() {}
  setSelected() {}
  addBuilder() {}
  finish() {}
  update() {}

  get isMech() { return false; }
  get isStructure() { return true; }
  get alive() { return !this.dead; }
  get destroyed() { return this.dead; }
  get inside() { return false; }
  get underConstruction() { return false; }
  get produces() { return NO_LIST; }
  get canAttack() { return false; }
  get pickables() { return this.dead || !this.mesh ? NO_LIST : [this.mesh]; }

  /** Pathfinding / placement box (walls under a `B` marker block on their own) */
  get obstacle() {
    return { x: this.position.x, z: this.position.z, halfX: this.footprint.halfX, halfZ: this.footprint.halfZ, owner: this };
  }

  /** World registers structures as obstacles via navShapes ?? obstacle: none for `blocking: false` / an open gate */
  get navShapes() { return this.blocking ? undefined : NO_SHAPES; }

  /**
   * [K3b] Gate opened / closed (k3b/nav.js setGate): an open gate is no obstacle and its block sinks to OPEN_SCALE of
   * its height; it stays a target (destroying it keeps the passage open).
   */
  setGateOpen(open) {
    if (this.dead) return;
    this.gateOpen = Boolean(open);
    this.blocking = !this.gateOpen && this.def.blocking !== false;
    if (this.mesh) this.mesh.scale.y = this.visualHeight * (this.gateOpen ? OPEN_SCALE : 1);
  }

  takeDamage(damage) {
    if (this.dead) return 0;
    const dealt = Math.min(applyArmor(damage, this.stats.armor).total, this.hp);
    this.hp -= dealt;
    if (this.hp <= 0) this.destroy();
    return dealt;
  }

  /**
   * Destroyed: explosion effect, optional blast (entities.json explosion { radius, damage }), [K3b] passability change
   * (`nav`, k3b/nav.js), visual released
   */
  destroy({ explode = true } = {}) {
    if (this.dead) return;
    this.dead = true;
    this.hp = 0;
    this.removed = true; // World removes it from structures (and its pathfinding box) after this tick
    const world = this.world;
    if (explode && world) {
      world.effects?.burst(VFX.mechExplosion, this.position.clone(), { size: STRUCTURE.explosionSize, sound: 'explosionBuilding' });
      const ex = this.def.explosion;
      if (ex?.radius > 0 && ex.damage) this.#blast(world, ex);
    }
    if (world) applyEntityNav(this);
    this.dispose();
  }

  /**
   * Damage to every unit within the radius (edge distance), linear falloff to SCENARIO.entityBlastFalloff.
   * [K3b] Explosive entities in the radius take no damage: they are primed and go off after their chainDelay (chain.js).
   */
  #blast(world, ex) {
    const origin = new THREE.Vector3(this.position.x, this.position.y + this.aimHeight, this.position.z);
    const falloff = SCENARIO.entityBlastFalloff;
    const nested = blastBusy;
    blastBusy = true;
    const units = nested ? [] : BLAST_UNITS;
    const dist = nested ? [] : BLAST_DIST;
    const primed = nested ? [] : BLAST_PRIMED;
    units.length = 0; dist.length = 0; primed.length = 0;
    try {
      this.#collectHits(world.mechs, origin, ex.radius, units, dist);
      this.#collectHits(world.crews, origin, ex.radius, units, dist);
      this.#collectHits(world.vehicles, origin, ex.radius, units, dist);
      this.#collectHits(world.structures, origin, ex.radius, units, dist);
      for (let i = 0; i < units.length; i++) { // collected first: chained blasts do not change who this one hits
        const u = units[i];
        if (isChainable(u)) { primed.push(u); continue; }
        const k = 1 + (falloff - 1) * (dist[i] / ex.radius);
        const dmg = {}; // handed to dealDamage (may be kept): one per hit
        for (const type in ex.damage) if (ex.damage[type] > 0) dmg[type] = ex.damage[type] * k;
        dealDamage(null, u, dmg, origin);
      }
      if (primed.length) primeChain(world, primed);
    } finally {
      units.length = 0; dist.length = 0; primed.length = 0; // no references kept to dead units
      if (!nested) blastBusy = false;
    }
  }

  // Targetable units of `list` within `radius` (edge distance) of `origin`, appended to units / dist
  #collectHits(list, origin, radius, units, dist) {
    for (let i = 0; i < list.length; i++) {
      const u = list[i];
      if (u === this || !isTargetable(u)) continue;
      const d = Math.max(0, Math.hypot(u.position.x - origin.x, u.position.z - origin.z) - (u.radius ?? 0));
      if (d <= radius) { units.push(u); dist.push(d); }
    }
  }

  /** Releases the block (shared geometry / material by reference count); the group stays until World removes it */
  dispose() {
    if (!this.mesh) return;
    this.remove(this.mesh);
    this.mesh = null;
    liveEntities.delete(this);
    releaseVisual(this.color);
  }
}

/**
 * Placement job of a scenario entity.
 * @param {import('../World.js').World} world
 * @param {string} id     entities.json key
 * @param {{x0:number, z0:number, x1:number, z1:number}} rect  footprint (MissionSetup.markerBox), or a point { x, z }
 * @param {number} team
 * @param {string|null} tag
 * @param {{entities?: object}} data  loadCampaignData() result
 * @returns {{load: () => Promise<ScenarioEntity>, add: (e: ScenarioEntity) => ScenarioEntity}}
 */
export function entityJob(world, id, rect, team, tag, data) {
  const def = data?.entities?.[id];
  if (!def) throw new Error(`entity "${id}" not in entities.json`);
  let box = rect;
  if (!box || !Number.isFinite(box.x0)) { // a point: default square around it
    const half = SCENARIO.entityDefaultHalf;
    const x = rect?.x ?? 0;
    const z = rect?.z ?? 0;
    box = { x0: x - half, z0: z - half, x1: x + half, z1: z + half };
  }
  const wall = onWall(world, box);
  const cx = (box.x0 + box.x1) / 2;
  const cz = (box.z0 + box.z1) / 2;
  return {
    load: () => Promise.resolve(new ScenarioEntity(id, def, box, team, { wall })),
    add: (entity) => {
      world.addStructure(entity, cx, cz);
      entity.markerId = markerIdOf(world.map, box); // [K3b] gate flag `gate:<id>` when it opens
      if (wall) entityPlacedOnWall(world.map, box);  // walls under it: no LOS block (the entity is the target), not drawn
      if (mapObjectCovers(world, box)) { // [K11] a map object (GLB) stands there: it is the look, no block
        entity.hideBlock();
        world.mapObjects?.bindEntity?.(box, entity); // [UPR2c] the model goes / turns to ruin when the entity dies (visual only)
      }
      if (tag) {
        entity.scnTags ??= [];
        if (!entity.scnTags.includes(tag)) entity.scnTags.push(tag);
      }
      return entity;
    },
  };
}

/**
 * Releases the blocks of the world's entities (Forces.dispose / end of a mission), also those already gone from
 * world.structures without destroy(), and of entities created but never added (failed spawn). Without `world`: all.
 */
export function disposeEntities(world = null) {
  for (const e of [...liveEntities]) if (!world || !e.world || e.world === world) e.dispose();
}
