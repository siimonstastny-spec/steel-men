// Steel Men – vehicle (stats.json → vehicles): moves along world.nav paths, collides with other units, has HP,
// can be selected and ordered (CommandInput). Abilities from the data decide what else it does:
//   { type: 'harvest', resource, ratePerSecond, range } – mines an ore deposit directly into the team account
//   { type: 'construct' }                                – builds structures (Construction.js / Structure.js)
// Armed vehicles (stats.json entries with weapons) are CombatVehicle (src/units/CombatVehicle.js, created by loadVehicle).
import * as THREE from 'three';
import { loadStats, getStats, unitStats, applyArmor } from '../data/Stats.js';
import { drapeRing } from './TerrainRing.js'; // [C6-ring]
import { TEAMS, PLAYER_TEAM, MOVEMENT, RINGS, ARRIVE_DISTANCE, VEHICLE, VFX, MISC, SALVAGE_DROP, AUTO_ASSIST, MINOR_FIXES, N2_UI, N1B, ALLY_REPAIR, MECH_BODY } from '../config.js';
import { isLocal } from '../core/LocalPlayer.js';
import { blockedOnTheWay, followPath } from '../game/Movement.js';
import { applyTeamColor } from '../core/TeamColor.js';
import { canRepairTarget, vehicleRepairStep, isAllyTeam } from '../game/Repair.js';
import { issueOrder, advanceQueue, clearQueue } from './OrderQueue.js';
import { statusOf } from '../game/StatusEffects.js'; // [A9-F3] crewless vehicle
import { continuesAlone } from '../game/Construction.js';
import { createVehicleProc, socketHeight, ProcDriver, PROC_VEHICLE } from './ProcVehicle.js';
import { createGlbVehicle } from './glb/GlbModels.js'; // [glb-deploy] approved GLB models (visual only)
import { startGlbWreck } from './glb/GlbWreck.js';
import { RepairBeams } from './glb/RepairBeams.js'; // [NM3-W2] repair beams of the shield truck (display only)
import { discardPart, tipLook } from './ArmWreck.js'; // [UPR2-W4]
import { restMatrix } from './MechPart.js'; // [AN1-F1] cargo placement from the part's rest pose
import { initVehicleShield } from '../game/Shields.js'; // [NM2] area shield of a vehicle (deploying shield truck)
import { refreshNm2Abilities } from '../game/Nm2Abilities.js'; // [NM2] command aura / harpoon / reactor fields
import { NM2 } from '../config.js';
import { createLooseView } from './v2/MechV2LoosePartView.js'; // [OL1-W4] carried part drawn as its V2 model

const DEG = Math.PI / 180;

/** Distance from a point to the edge of an axis-aligned box { x, z, halfX, halfZ } (0 inside) */
export function distanceToBox(p, box) {
  const dx = Math.max(Math.abs(p.x - box.x) - box.halfX, 0);
  const dz = Math.max(Math.abs(p.z - box.z) - box.halfZ, 0);
  return Math.hypot(dx, dz);
}

/**
 * [pathfinding-v2] order.reach read by followPath (Pathfinding.findPath opts.reach): when the target lies in an obstacle,
 * the unit stands anywhere within `dist` of the raw target shape (circle: radius; box: halfX / halfZ) on the side with
 * the shortest path. One object per order, rewritten on every call (no allocation after the first).
 */
function setReach(order, x, z, radius, halfX, halfZ, dist) {
  const r = (order.reach ??= { x: 0, z: 0, radius: undefined, halfX: undefined, halfZ: undefined, dist: 0 });
  r.x = x; r.z = z; r.radius = radius; r.halfX = halfX; r.halfZ = halfZ; r.dist = dist;
}

/**
 * [A1] Race whose model a unit of `race` shows – the same choice as Stats.resolveUnit makes for the {race} model path
 * (the unit's own race when listed, else the race's modelRace stand-in, else the first listed one).
 */
function modelRaceOf(stats, race) {
  const own = getStats().races?.[race]?.modelRace;
  const list = stats.races;
  if (!list) return own ?? race;
  return list.includes(race) ? race : (list.includes(own) ? own : list[0]);
}

const cargoBox = new THREE.Box3(); // [N2] scratch box for placing a carried part
const cargoCenter = new THREE.Vector3();        // [H4] scratch: bbox centre of the carried part in vehicle space
const cargoQuat = new THREE.Quaternion();       // [W8] ground orientation of the part being loaded
const cargoParentQuat = new THREE.Quaternion(); // [W8] inverse world orientation of the vehicle
const cargoMatrix = new THREE.Matrix4();        // [AN1-F1] scratch: rest-pose world transform of the carried part
// Building ids that take salvage, cached per rules.salvageResearch object (Vehicle.#dropOffIds)
const NO_RULE = Symbol('noRule'); // [B6 QA] never equal to a rules object (or its absence), so the first call fills the cache
const dropOffCache = { rule: NO_RULE, analysis: [], stock: [] };
const DROP_OFF_ORDER = [true, false]; // [B6] research facility (analysis) first, then part stock – no array per call

export class Vehicle extends THREE.Group {
  #auraBeams = null; // [NM3-W2] RepairBeams of a vehicle with a repair aura (created on first use, display only)

  /**
   * @param {string} id     stats.json → vehicles key, e.g. 'truckDrill'
   * @param {string} race   owner faction (stats.json race key)
   */
  constructor(id, race, { name = id, team = PLAYER_TEAM } = {}) {
    super();
    this.unitId = id;
    this.race = race;
    this.name = name;
    this.team = team;
    this.stats = null;
    this.hp = 0;
    this.maxHp = 0;
    this.radius = 4;
    this.aimHeight = 2;
    this.bodyHeight = 4;
    this.cargoY = null;   // [proc-trucks] local height of the model's cargo bed (procedural 'cargo' socket), else bodyHeight is used
    this.simBody = null;  // [A1] resolved stats.simBody (race applied): radius / bodyHeight / aimHeight / muzzle of the simulation
    this.order = null;   // { type: 'move', target } | { type: 'harvest', deposit } | { type: 'build', structure }
    this.speed = 0;
    this.dead = false;
    this.removed = false;
    this.world = null;
    this.model = null;
    this.procModel = null; // shown model (approved GLB or procedural stats.procModel) – also `model`; World disposes it on removal
    this.procDriver = null;
    this.selectionRing = null;
    this.teamRing = null;
    this.activity = null; // 'harvesting' | 'building' | 'waiting' – what the vehicle does at its target (HUD)
    this.cargo = [];      // carried salvage wrecks: { part (MechPart), info (World.takeSalvage), scale }
    this.orderQueue = []; // orders given with Shift, carried out after the current one (OrderQueue.js)
    // [NM2] deploying vehicles (stats.deploy, M15): 0 = packed … 1 = deployed (simulation state, hashed; visual reads it)
    this.deployT = 0;
    this.deployIdle = 0;    // s standing without an order
    this.repairAuraAcc = 0; // s gathered towards the next repair aura step (Repair.updateRepairAuras)
    this.repairAuraTargets = 0; // units healed in the last step (visual)
    this.auraAccuracy = 0;  // [NM2] command aura of allies (Auras.recompute)
    this.auraAttackSpeed = 0;
    this.moveSlow = 1;      // [NM2] speed factor while held by a harpoon (valid with harpoonHeldTick)
    this.harpoonHeldTick = -1;
    this.harpoonedBy = null;
  }

  async load() {
    await loadStats();
    this.stats = unitStats('vehicles', this.unitId, this.race, this.team);
    this.maxHp = this.hp = this.stats.hp;
    this.refreshAbilities(); // [NM2]
    // [glb-deploy] approved GLB (blender/units/final, footprint-matched scale) first, then the procedural model
    // (stats.procModel). Same API for both models (procModel); the simulation body stays from data.
    // [OL4-W1] there is no third fallback any more (the old concept GLBs are gone)
    const glb = await createGlbVehicle(this.unitId, this.stats, this.race, TEAMS[this.team].color, { air: this.airborne });
    const proc = glb ?? await createVehicleProc(this.stats, this.race, TEAMS[this.team].color);
    if (!proc) throw new Error(`[Vehicle] ${this.unitId}: no model (GLB or procedural)`);
    const model = proc;
    // VEHICLE.modelScale for all vehicles × the vehicle's own stats.procScale ?? stats.modelScale (data, default 1);
    // GLB: its own footprint scale
    const scale = glb ? glb.glbScale : VEHICLE.modelScale * (this.stats.procScale ?? this.stats.modelScale ?? 1);
    model.scale.setScalar(scale);
    // Built around the footprint centre on the ground (+Z forward); the model casts shadows by itself
    const d = proc.dims;
    const sizeXZ = Math.max(d.length, d.width) * scale;
    const height = (d.minY + d.height) * scale;
    model.userData.unit = this;
    this.model = model;
    this.procModel = proc;
    this.add(model);
    this.#applySimBody(sizeXZ, height);
    // [proc-trucks] any model with a 'cargo' socket (deck / HoverTruck bed) carries salvage there, not at
    // bodyHeight – display only (where the carried wreck is drawn), never read by the simulation
    const cargoY = socketHeight(this, proc, PROC_VEHICLE.cargoSocket);
    if (cargoY != null && cargoY > 0) this.cargoY = cargoY;
    this.#createRings();
    this.refreshTeamColor();
    this.procDriver = new ProcDriver(this);
    if (glb && this.airborne) glb.playTakeoff(); // [VZ1-W2] display only: a new aircraft climbs from its hangar (gear up)
    return this;
  }

  /**
   * [A1] Simulation body (collision circle, 3D hit cylinder, aim point, muzzle) from stats.simBody, never from the model
   * shown – procedural model, GLB fallback or a missing style must give every client the same simulation.
   * simBody { radius, bodyHeight, aimHeight, muzzle { height, forward, pivotZ, x? }, sockets? { <launch socket>: same as
   * muzzle }, byRace { race: same keys } } – byRace entries (the unit's race, else the race whose model it shows) override
   * the base values ([VZ1-W3] sockets / x: CombatVehicle #muzzle).
   * Without simBody (new vehicle, data not filled in yet) the shown model is measured – NOT lockstep safe, warned.
   */
  #applySimBody(sizeXZ, height) {
    const base = this.stats.simBody;
    if (!base) {
      console.warn(`[Vehicle] ${this.unitId}: no stats.simBody – simulation size measured from the shown model (not lockstep safe)`);
      this.simBody = null;
      this.radius = sizeXZ * VEHICLE.radiusFactor;
      this.bodyHeight = height;
      this.aimHeight = height * VEHICLE.aimHeightFactor;
      return;
    }
    const race = base.byRace?.[this.race] ?? base.byRace?.[modelRaceOf(this.stats, this.race)] ?? null;
    // [VZ1-W3] sockets (per launch socket muzzles) belong to the muzzle: a race entry with its own muzzle never inherits them
    const body = race
      ? { ...base, ...race, muzzle: race.muzzle ?? base.muzzle, sockets: race.sockets ?? (race.muzzle ? undefined : base.sockets) }
      : base;
    this.simBody = body;
    this.radius = body.radius;
    this.bodyHeight = body.bodyHeight;
    this.aimHeight = body.aimHeight ?? body.bodyHeight * VEHICLE.aimHeightFactor;
  }

  // ---------- state ----------

  /** The team's research changed: stats are resolved again, HP keep their share of max HP */
  applyResearch() {
    if (!this.stats || this.dead) return;
    const ratio = this.maxHp > 0 ? this.hp / this.maxHp : 1;
    this.stats = unitStats('vehicles', this.unitId, this.race, this.team);
    this.maxHp = this.stats.hp;
    this.hp = ratio * this.maxHp;
    this.refreshAbilities(); // [NM2]
  }

  /** [NM2] Derived ability fields after the stats changed (area shield pool, command aura, harpoon …; none = neutral) */
  refreshAbilities() {
    initVehicleShield(this);
    refreshNm2Abilities(this);
    this.repairAura = this.stats?.abilities?.find((a) => a.type === 'repairAura') ?? null;
  }

  /**
   * [NM2] M15 deploying vehicle (stats.deploy { time, idleDelay }): standing idleDelay s without an order it unfolds
   * (deployT 0 → 1 in `time` s); an order folds it first (deployT → 0) and only then the vehicle obeys. Stunned: frozen.
   * @returns {boolean} true when the vehicle must stand still this tick (folding up)
   */
  stepDeploy(dt) {
    const d = this.stats?.deploy;
    if (!d || this.dead) return false;
    if (this.status?.disabled) { this.speed = 0; return true; }
    const time = d.time ?? NM2.deploy.defaultTime;
    if (this.order || this.orderQueue.length) {
      this.deployIdle = 0;
      if (this.deployT <= 0) return false;
      this.deployT = Math.max(0, this.deployT - dt / time);
      this.speed = 0;
      return true;
    }
    this.deployIdle += dt;
    if (this.deployIdle >= (d.idleDelay ?? NM2.deploy.defaultIdleDelay) && this.deployT < 1) this.deployT = Math.min(1, this.deployT + dt / time);
    return false;
  }

  /** [NM2] Is an ability `whenDeployed` working now (always for vehicles without deploy data)? */
  abilityUp(a) {
    return !this.dead && !this.crewless && (!a?.whenDeployed || !this.stats?.deploy || this.deployT >= 1);
  }

  get isMech() { return false; }
  get isVehicle() { return true; }
  get alive() { return !this.dead; }
  get destroyed() { return this.dead; }
  get inside() { return false; }
  get supply() { return this.stats?.supply ?? 0; }
  get hover() { return this.stats?.mobility?.movementType === 'hover'; }
  /** Harvest ability from the data, or null */
  get harvester() { return this.stats?.abilities.find((a) => a.type === 'harvest') ?? null; }
  /** Salvage ability { capacity, pickupRange, unloadRange } (carries legs / torso wrecks), or null */
  get salvager() { return this.stats?.abilities.find((a) => a.type === 'salvage') ?? null; }
  /** Repair ability { rate, range, costPerHp } (repairs own mechs, vehicles, buildings – Repair.js), or null */
  get repairer() { return this.stats?.abilities.find((a) => a.type === 'repair') ?? null; }
  get cargoFull() { return this.cargo.length >= (this.salvager?.capacity ?? 0); }
  /** Can this vehicle build structures? */
  get canConstruct() { return Boolean(this.stats?.abilities.some((a) => a.type === 'construct')); }
  get pickables() { return this.dead ? [] : meshesOf(this.model); }

  setSelected(on) { if (this.selectionRing) this.selectionRing.visible = on && !this.dead; }

  refreshTeamColor() {
    const color = TEAMS[this.team].color;
    if (this.procModel) this.procModel.setTeamColor(color); // (applyTeamColor would clone the emblem materials)
    else if (this.model) applyTeamColor(this.model, color);
    this.teamRing?.material.color.set(color);
  }

  // ---------- damage ----------

  takeDamage(damage) {
    if (this.dead) return 0;
    const dealt = Math.min(applyArmor(damage, this.stats.armor).total, this.hp);
    this.hp -= dealt;
    if (this.hp <= 0) this.destroy();
    return dealt;
  }

  // ---------- [A9-F3] crew killed by a neutron bomb ----------

  /** The crew is dead: the vehicle stands idle (status.disabled) until an own crew boards it */
  get crewless() { return this.status?.crewless === true; }

  /** An own crew squad may board it (Crew.board / Crew movement call canBoard and boardCrew like on a mech) */
  get canBoard() { return !this.dead && this.crewless; }

  /** Neutron bomb: the crew dies, orders end; the vehicle keeps its team and HP. @returns {boolean} */
  loseCrew() {
    if (this.dead || !this.world) return false;
    clearQueue(this);
    this.order = null;
    this.speed = 0;
    this.activity = null;
    statusOf(this, this.world).crewless = true;
    return true;
  }

  /** A crew squad becomes the new crew: it leaves the world (its population is the vehicle's now). @returns {boolean} */
  boardCrew(crew) {
    if (!this.canBoard || !crew || crew.team !== this.team) return false;
    crew.enter(this);
    crew.removed = true; // World drops it from world.crews
    this.status.crewless = false;
    return true;
  }

  /** [NM3] Repair beams of the aura (display only); also for a vehicle removed without destroy() (World) */
  disposeFx() {
    this.#auraBeams?.dispose();
    this.#auraBeams = null;
  }

  /** Explodes and disappears (also the "delete unit" command) */
  destroy() {
    if (this.dead) return;
    this.dead = true;
    this.order = null;
    this.#dropCargo();
    this.setSelected(false);
    this.disposeFx(); // [NM3-W2]
    this.world?.effects.explodeUnit(this, { fallbackSize: VEHICLE.explosionSize }); // [R9] style by kind x race
    // [glb-deploy] a GLB model stays as a wreck playing its destroy clip (visual only); World must not dispose it then
    if (this.procModel?.isGlbModel && startGlbWreck(this.world, this, this.procModel)) {
      this.procDriver?.dispose();
      this.procDriver = null;
      this.procModel = null;
    }
    this.removed = true; // World removes the unit
  }

  // ---------- orders ----------

  // Every order method is a new order from the player: it drops the queued orders (orderQueue). Orders given
  // with Shift go through issueOrder (OrderQueue.js), which keeps the rest of the queue while running them.
  moveTo(point) {
    if (this.dead) return false;
    clearQueue(this);
    this.order = { type: 'move', target: point.clone() };
    return true;
  }

  /** Go to an ore deposit and mine it (vehicles with a harvest ability) */
  harvest(deposit) {
    if (this.dead || !this.harvester || !deposit || deposit.depleted) return false;
    clearQueue(this);
    this.order = { type: 'harvest', deposit };
    return true;
  }

  /** Go to an own unfinished structure and build it (vehicles with the construct ability); a new order */
  build(structure) {
    if (!this.canBuild(structure)) return false;
    clearQueue(this);
    this.order = { type: 'build', structure };
    return true;
  }

  /**
   * Adds a building to the order queue (Shift placement): built after the orders before it, in placement
   * order. Starts at once when the vehicle has nothing to do.
   */
  queueBuild(structure) {
    if (!this.canBuild(structure)) return false;
    return issueOrder(this, { type: 'build', ref: { structure }, run: () => this.build(structure) }, true);
  }

  /** Can this vehicle build that structure (own or – ALLY_REPAIR.unfinished – an ally's, unfinished, construct ability)? */
  canBuild(s) {
    return !this.dead && this.canConstruct && Boolean(s) && !s.complete && !s.destroyed && !s.removed
      && (s.team === this.team || (ALLY_REPAIR.unfinished && isAllyTeam(this.team, s.team))) // [UPR2-W4]
      && !s.stats?.selfBuild; // [H1] self-building structures (wall gate) take no builders
  }

  /** Drive to an own damaged mech, vehicle or finished building and repair it (vehicles with the repair ability) */
  repairUnit(target) {
    if (this.dead || !this.repairer || !canRepairTarget(this, target)) return false;
    clearQueue(this);
    this.order = { type: 'repair', target };
    return true;
  }

  /** Drive to a legs / torso wreck and load it (vehicles with the salvage ability, while there is room) */
  collectSalvage(wreck) {
    if (this.dead || !this.salvager || this.cargoFull || !wreck?.available) return false;
    clearQueue(this);
    this.order = { type: 'salvage', wreck };
    return true;
  }

  /** Drive to an own finished building that takes salvage (rules.salvageResearch.deliverTo) and unload there */
  deliverSalvage(structure) {
    if (!this.#canDeliver(structure)) return false;
    clearQueue(this);
    this.order = { type: 'deliver', structure };
    return true;
  }

  #canDeliver(structure) { return !this.dead && this.cargo.length > 0 && this.#takesSalvage(structure); }

  /** Does that building take salvage from this vehicle (cargo not checked – for orders queued before loading)? */
  canDeliverTo(structure) { return !this.dead && Boolean(this.salvager) && this.#takesSalvage(structure); }

  /** Building ids that take salvage: deliverTo (stock + analysis), then stockOnlyTo (part stock only) */
  #dropOffIds(analysis) {
    const rule = getStats().rules.salvageResearch;
    if (rule !== dropOffCache.rule) { // recomputed only when the rules object changes (no allocation per tick)
      dropOffCache.rule = rule;
      dropOffCache.analysis = rule?.deliverTo ?? [];
      // [R3] the assembly bay shares the part stock with the part factory, so it takes carried parts too
      dropOffCache.stock = [...new Set([...(rule?.stockOnlyTo ?? []), ...SALVAGE_DROP.stockBuildings])];
    }
    return analysis ? dropOffCache.analysis : dropOffCache.stock;
  }

  #takesSalvage(s) {
    return Boolean(s) && s.team === this.team && s.complete && !s.destroyed
      && (this.#dropOffIds(true).includes(s.unitId) || this.#dropOffIds(false).includes(s.unitId));
  }

  /** Nearest own building that takes salvage – a research facility first, else a part factory – or null */
  #nearestDropOff() {
    for (const analysis of DROP_OFF_ORDER) {
      const ids = this.#dropOffIds(analysis) ?? [];
      let best = null;
      let bestDist = Infinity;
      for (const s of this.world?.structures ?? []) {
        if (!ids.includes(s.unitId) || !this.#takesSalvage(s)) continue;
        const d = distanceToBox(this.position, s.obstacle);
        if (d < bestDist) { best = s; bestDist = d; }
      }
      if (best) return best;
    }
    return null;
  }

  // Loads a wreck: it rides on the truck (scaled down), its part stays the same object (HP kept)
  #load(wreck) {
    const part = wreck.part;
    let info;
    // [W8] the pose the part had on the ground (a one-off snapshot at pick-up, not per frame): the world
    // orientation of its object ([OL1-W4] no clip pose any more: an arm lies tipped by its own look node, see below)
    part.object.getWorldQuaternion(cargoQuat);
    if (part.isArm) { // [R3] torn-off arm (ArmWreck): same cargo; [OL1-W2] an arm key has no side (one stock entry)
      if (!wreck.available) return false;
      this.world.takeWreck(wreck);
      info = { partKey: part.stats.key, set: part.set, kind: part.stats.kind, race: part.stats.race, hp: part.hp, maxHp: part.maxHp, team: this.team };
    } else {
      info = this.world.takeSalvage(wreck);
    }
    if (!info) return false;
    const obj = part.object;
    const scale = obj.scale.clone();
    obj.removeFromParent();
    obj.position.set(0, 0, 0);
    // Keep the lying pose: the ground orientation expressed relative to the vehicle (stays flat on the roof)
    this.getWorldQuaternion(cargoParentQuat).invert();
    obj.quaternion.copy(cargoParentQuat).multiply(cargoQuat);
    obj.scale.copy(scale).multiplyScalar(MISC.cargoScale);
    this.add(obj);
    // [N2] the part's own lowest point rests on top of the vehicle (its origin may be mid-part), whatever the model.
    // [AN1-F1] measured on the part's rest-pose box (MechPart.restBox × restMatrix), not on the drawn (clip) pose: the
    // cargo transform is simulation state (a dropped cargo falls from there as a new wreck). The drawn pose keeps the
    // wreck's ground fit (ArmWreck / SalvageWreck #fitLook), so it lies on the bed like on the ground.
    this.updateWorldMatrix(true, false); // own transform only (worldToLocal below)
    cargoBox.copy(part.restBox).applyMatrix4(restMatrix(obj, null, cargoMatrix));
    const lowest = cargoBox.isEmpty() ? 0 : cargoBox.min.y - this.position.y;
    obj.position.y = (this.cargoY ?? this.bodyHeight * N2_UI.cargoRestFactor) - lowest;
    // [H4] the lying part is centred over the bed horizontally (its origin may lie far from its middle once it lies down)
    if (!cargoBox.isEmpty()) {
      cargoBox.getCenter(cargoCenter);
      this.worldToLocal(cargoCenter);
      obj.position.x -= cargoCenter.x;
      obj.position.z -= cargoCenter.z;
    }
    // [OL1-W4] drawn as the part's V2 model in its rest pose (the simulation body has no mesh). An arm lies tipped over
    // sideways like on the ground (display node `cargoLook`, the simulation never reads it); legs / torso keep their tilt.
    let look = null;
    if (part.isArm) {
      look = new THREE.Object3D();
      look.name = 'cargoLook';
      obj.add(look);
      tipLook(look, part.restBox, MECH_BODY.wreckLook.lieAngleDeg * DEG);
    }
    let view = null;
    try {
      view = createLooseView(part, look ?? obj, this.world.scene, this.team);
    } catch (err) { // display only: the part rides undrawn rather than interrupt the step
      console.warn('[Vehicle] cargo view', err);
    }
    if (view) part.procView = view;
    this.cargo.push({ part, info, scale, view, look });
    this.procModel?.playCargo?.('pickup'); // [VZ1-W2] display only: GLB pickup clip (crane / front arms)
    return true;
  }

  // The carried part leaves the truck's display: its V2 view and tip node go (the part itself is handled by the caller)
  #releaseCargoView({ part, view, look }) {
    view?.dispose();
    if (part.procView === view) part.procView = null;
    look?.removeFromParent();
  }

  /** [OL1-W5] The cargo leaves with the truck (Surrender): V2 views and tip nodes are released, nothing becomes stock / loot */
  clearCargo() {
    for (const entry of this.cargo) {
      this.#releaseCargoView(entry);
      entry.part.object.removeFromParent();
    }
    this.cargo = [];
  }

  // Unloads everything: each part goes to the team's part stock and, wherever it was dropped (research
  // facility, part factory, assembly bay), to the team's loot for salvage analysis (Research.addLoot, which
  // keeps only parts the team cannot make). Analysing itself only needs a research facility (Production).
  #unload(structure) {
    if (this.cargo.length) this.procModel?.playCargo?.('unload'); // [VZ1-W2] display only: GLB drop / unload clips
    for (const entry of this.cargo) {
      const { part, info } = entry;
      this.#releaseCargoView(entry);
      part.object.removeFromParent();
      // [OL1-W2] the part key names the faction that made the part (a captured part stays foreign)
      this.world.economy?.parts?.add(this.team, info.partKey);
      this.world.research?.addLoot(this.team, info);
    }
    this.cargo = [];
  }

  // Destroyed with cargo: the wrecks fall down again where the truck was
  #dropCargo() {
    if (!this.world) { this.cargo = []; return; }
    for (const entry of this.cargo) {
      const { part, scale } = entry;
      this.#releaseCargoView(entry);
      part.object.scale.copy(scale);
      part.wreck = null;
      if (!this.world.rollWreck(1)) { discardPart(part); continue; } // [UPR2-W4] too many wrecks on the map: the cargo is lost
      if (part.isArm) this.world.spawnWreck(part, this); // [R3] an arm falls as a collectable arm wreck again
      else this.world.spawnSalvage(part, this);
    }
    this.cargo = [];
  }

  update(dt) {
    if (!this.stepDeploy(dt)) this.stepOrders(dt); // [NM2] a deploying vehicle folds up before it obeys
    this.tickProc(dt);
  }

  /** Orders / movement of one simulation step (CombatVehicle reuses it for the base orders without the model tick) */
  stepOrders(dt) {
    if (this.dead) return;
    this.activity = null;
    if (this.status?.disabled || this.status?.knockedBack) { this.speed = 0; return; }
    advanceQueue(this);
    if (!this.order) this.#autoAssist(dt);
    const moving = this.#act(dt);
    if (!moving) this.speed = 0;
  }

  /** Visual state of a procedural model (motion, lamp, cloak, anchoring); no-op for GLB vehicles */
  tickProc(dt) {
    if (this.dead) return;
    const m = this.procModel;
    // [NM3-W2] display only: the model unfolds with the simulation's deployT (shield truck: stats.deploy, not the old `deploys`
    // flag the ProcDriver follows) and shows the repair look while the aura healed in its last step
    if (m?.setDeployed && this.stats?.deploy) m.setDeployed(this.deployT);
    const aura = this.repairAura !== null && this.repairAura !== undefined && m?.setAuraWork;
    if (aura) m.setAuraWork(this.repairAuraTargets > 0 && this.abilityUp(this.repairAura));
    this.procDriver?.update(dt);
    if (aura) (this.#auraBeams ??= new RepairBeams(this)).update(dt);
    drapeRing(this.selectionRing, this); // [C6-ring] rings follow the terrain
    drapeRing(this.teamRing, this);
  }

  // ---------- auto assist ([R6], reminder 19) ----------

  // An idle builder truck of a team with world.autoAssist[team] (setAutoAssist command) looks every
  // AUTO_ASSIST.scanInterval s for work within AUTO_ASSIST.radius: first the nearest own unfinished building, else the nearest
  // damaged own vehicle / finished building (mechs only with AUTO_ASSIST.repairMechs). Deterministic: fixed sim step,
  // entity arrays in a fixed order, ties go to the first one. Gives a normal order, so the player's next order replaces it.
  #autoAssist(dt) {
    if (!this.canConstruct || !this.world?.autoAssist?.[this.team]) return;
    this.assistTimer = (this.assistTimer ?? 0) - dt;
    if (this.assistTimer > 0) return;
    this.assistTimer = AUTO_ASSIST.scanInterval;
    const world = this.world;
    let best = null;
    let bestDist = AUTO_ASSIST.radius;
    for (const s of world.structures) {
      if (!this.canBuild(s) || s.removed) continue;
      const d = distanceToBox(this.position, s.obstacle);
      if (d < bestDist) { best = s; bestDist = d; }
    }
    if (best) { this.build(best); return; }
    const ability = this.repairer;
    if (!ability || !world.economy?.canAfford(this.team, ability.costPerHp ?? {})) return;
    const dist = (t) => (t.isStructure ? distanceToBox(this.position, t.obstacle) : Math.hypot(t.position.x - this.position.x, t.position.z - this.position.z));
    const candidates = [...world.structures, ...world.vehicles, ...(AUTO_ASSIST.repairMechs ? world.mechs : [])];
    for (const t of candidates) {
      if (!canRepairTarget(this, t)) continue;
      const d = dist(t);
      if (d < bestDist) { best = t; bestDist = d; }
    }
    if (best) this.repairUnit(best);
  }

  // ---------- internal ----------

  // Handles the current order; returns true while the vehicle moves
  #act(dt) {
    const o = this.order;
    if (!o) return false;
    if (o.type === 'harvest') {
      const d = o.deposit;
      if (d.depleted) { this.order = null; return false; }
      const range = this.harvester.range ?? 0;
      // The deposit core is an inflated pathfinding obstacle, so the path can end farther than the range: a truck
      // that stands at the end of its path reaches further (like salvage), and gives up when even that is not enough
      const slack = o.atGoal ? N1B.harvestReachSlack : 0;
      setReach(o, d.position.x, d.position.z, d.radius, undefined, undefined, range + this.radius); // [pathfinding-v2]
      if (this.#edgeTo(d.position, d.radius) <= range + slack) {
        const want = (this.harvester.ratePerSecond ?? 0) * d.rateFactor * dt;
        const ore = d.mine(this, want);
        if (ore > 0) this.world.economy?.add(this.team, this.harvester.resource, ore);
        this.activity = ore > 0 ? 'harvesting' : 'waiting'; // all slots taken: waits for one
        return false;
      }
      const moving = this.#moveTowards(d.position, dt, false);
      if (moving) { o.atGoal = false; o.atGoalTime = 0; return true; }
      o.atGoal = true;
      o.atGoalTime = (o.atGoalTime ?? 0) + dt;
      if (o.atGoalTime > N1B.harvestGiveUpTime) this.order = null;
      return false;
    }
    if (o.type === 'build') {
      const s = o.structure;
      if (s.complete || s.destroyed || s.removed) { this.order = null; advanceQueue(this); return false; }
      const box = s.obstacle;
      const range = getStats().rules.construction.builderRange;
      // [pathfinding-v2] stand on whichever side of the building (or of the wall under a tower) the path is shortest
      setReach(o, box.x, box.z, undefined, box.halfX, box.halfZ, range + this.radius);
      if (distanceToBox(this.position, box) - this.radius <= range) {
        s.addBuilder(this);
        this.activity = 'building';
        // Races whose buildings go on alone (continuesWithoutBuilder) only start one and are free for the next task
        if (continuesAlone(s.race)) {
          this.order = null;
          advanceQueue(this);
        }
        return false;
      }
      return this.#moveTowards(s.position, dt, false);
    }
    if (o.type === 'repair') {
      const goal = vehicleRepairStep(this, dt); // null = repairing (activity) or the order ended
      if (!goal) return false;
      // [pathfinding-v2] a building / a powered-down mech is an obstacle: stand where the path to the repair range is shortest
      const t = o.target;
      const range = this.repairer.range + this.radius;
      if (t.isStructure) { const box = t.obstacle; setReach(o, box.x, box.z, undefined, box.halfX, box.halfZ, range); }
      else setReach(o, t.position.x, t.position.z, t.radius, undefined, undefined, range);
      return this.#moveTowards(goal, dt, false);
    }
    if (o.type === 'salvage') {
      const w = o.wreck;
      if (!w.available || this.cargoFull) { this.order = null; return false; }
      // A wreck beside a wall / building lies inside the inflated obstacle, so the path ends at the nearest free spot
      // (a grid cell centre), which can be farther than pickupRange: once the truck stands there it reaches further
      const slack = o.atGoal ? MINOR_FIXES.salvageReachSlack : 0;
      if (this.#edgeTo(w.object.position, 0) <= this.salvager.pickupRange + slack) {
        if (w.landed === false) return false; // [R3] an arm wreck still falling: wait for it
        this.order = null;
        // Full: carry it straight to the nearest research facility (stays loaded when there is none); the queued
        // orders wait until it is unloaded
        const dropOff = this.#load(w) && this.cargoFull ? this.#nearestDropOff() : null;
        if (this.#canDeliver(dropOff)) this.order = { type: 'deliver', structure: dropOff };
        return false;
      }
      const moving = this.#moveTowards(w.object.position, dt, false);
      if (moving) { o.atGoal = false; o.atGoalTime = 0; return true; }
      // Standing at the end of the path and still out of reach: give up instead of hanging forever
      o.atGoal = true;
      o.atGoalTime = (o.atGoalTime ?? 0) + dt;
      if (o.atGoalTime > MINOR_FIXES.salvageGiveUpTime) this.order = null;
      return false;
    }
    if (o.type === 'deliver') {
      const s = o.structure;
      if (!this.#takesSalvage(s) || !this.cargo.length) { this.order = null; return false; }
      // A big building (assembly bay) has a wide inflated obstacle: the path ends at the nearest free spot, which can be
      // farther than unloadRange. A truck standing at the end of its path reaches further (same slack as for loading).
      const slack = o.atGoal ? MINOR_FIXES.salvageReachSlack : 0;
      const box = s.obstacle;
      setReach(o, box.x, box.z, undefined, box.halfX, box.halfZ, this.salvager.unloadRange + this.radius); // [pathfinding-v2]
      if (distanceToBox(this.position, box) - this.radius <= this.salvager.unloadRange + slack) {
        this.order = null;
        this.#unload(s);
        return false;
      }
      const moving = this.#moveTowards(s.position, dt, false);
      if (moving) { o.atGoal = false; o.atGoalTime = 0; return true; }
      o.atGoal = true;
      o.atGoalTime = (o.atGoalTime ?? 0) + dt;
      if (o.atGoalTime > MINOR_FIXES.salvageGiveUpTime) this.order = null; // cannot get closer: the cargo stays loaded
      return false;
    }
    return this.#moveTowards(o.target, dt, true);
  }

  #edgeTo(point, radius) {
    return Math.hypot(point.x - this.position.x, point.z - this.position.z) - radius - this.radius;
  }

  // Steers along the planned path (see Crew.#move); brake = slow down to stop exactly at the goal
  #moveTowards(target, dt, brake) {
    const o = this.order;
    const path = followPath(this, o, target, [], dt);
    const dist = path.remaining;
    if (brake && dist <= ARRIVE_DISTANCE) { this.order = null; return false; }
    const dx = path.point.x - this.position.x;
    const dz = path.point.z - this.position.z;
    const legDist = Math.hypot(dx, dz);
    if (legDist < MOVEMENT.overlapEpsilon) return false;

    const m = this.stats.mobility;
    let diff = Math.atan2(dx, dz) - this.rotation.y;
    diff = Math.atan2(Math.sin(diff), Math.cos(diff));
    if (o.type === 'move' && blockedOnTheWay(o, dist, diff, dt)) { this.order = null; return false; }
    const maxTurn = m.turnSpeed * DEG * dt;
    this.rotation.y += THREE.MathUtils.clamp(diff, -maxTurn, maxTurn);

    const brakeSpeed = brake ? Math.sqrt(2 * m.deceleration * dist) : Infinity;
    const wantSpeed = Math.min(m.moveSpeed, brakeSpeed) * Math.max(0, Math.cos(diff));
    this.speed = this.speed < wantSpeed
      ? Math.min(wantSpeed, this.speed + m.acceleration * dt)
      : Math.max(wantSpeed, this.speed - m.deceleration * dt);

    const step = Math.min(path.final ? legDist : dist, this.speed * dt);
    this.position.x += (dx / legDist) * step;
    this.position.z += (dz / legDist) * step;
    this.snapToGround();
    return true;
  }

  /** Puts the vehicle on the terrain (hover vehicles float a bit above it) */
  snapToGround() {
    if (!this.world) return;
    this.position.y = this.world.heightAt(this.position.x, this.position.z) + (this.hover ? VEHICLE.hoverHeight : 0);
  }

  #createRings() {
    const r = this.radius + VEHICLE.ringMargin;
    const make = (inner, outer, color, opacity) => {
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(inner, outer, VEHICLE.ringSegments),
        new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false }),
      );
      ring.rotation.x = -Math.PI / 2;
      ring.position.y = RINGS.height - (this.hover ? VEHICLE.hoverHeight : 0); // [C6-ring] drapeRing() then sets the height per vertex
      this.add(ring);
      return ring;
    };
    this.selectionRing = make(r - RINGS.selectionWidth, r, RINGS.activeColor, RINGS.selectionOpacity);
    this.selectionRing.visible = false;
    const t = RINGS.mechTeamRing;
    if (!isLocal(this)) this.teamRing = make(r - t.inset - t.width, r - t.inset, TEAMS[this.team].color, t.opacity);
  }
}

function meshesOf(object) {
  const out = [];
  object?.traverse((o) => { if (o.isMesh) out.push(o); });
  return out;
}
