// Steel Men – armed vehicle (stats.json → vehicles entry with weapons): a Vehicle that fights like a mech –
// attack, attack-move, guard, patrol and the aggressive / defensive / passive behaviours (shared logic in
// UnitCombat.js), weapons fired through Combat.releaseAttack, experience of its own (vehicles have no crew).
//
// Data (stats.json → vehicles[id]):
//   turret { turnSpeed, yawLimit? } – the turret turns towards the target on its own (turnSpeed °/s). [VZ1-W3]
//     turret.yawLimit (°): the turret turns at most this far from the hull axis, the hull turns towards the target for
//     the rest (TankStealthVenus: gun in the bow; the GLB view reads it too).
//   simBody.muzzle / simBody.sockets[launch socket] (Vehicle #applySimBody): where shots leave, see #muzzle.
//   weapons[].mount – 'turret' (aims with the turret, fireArc measured from the turret) or 'hull' (default:
//     fires forward within fireArc, the vehicle turns towards its target).
// Shown model (GLB or procedural stats.procModel, ProcVehicle.js): the turret is its 'turret' bone, shots leave from model
//   sockets – weapons[].launchSockets[] (burst shot i uses socket i % n) / launchSocket, else vehicle.procLaunch, else 'muzzle'.
import * as THREE from 'three';
import { loadStats, getStats, unitStats, rankFor, applyExperience } from '../data/Stats.js';
import { VEHICLE, TARGET_SCAN } from '../config.js';
import { Vehicle } from './Vehicle.js';
import { isTargetable, areEnemies, angleTo, inWeaponRange, inFireArc, releaseAttack, pickTarget, clearShot, scanDue } from '../game/Combat.js';
import * as UnitCombat from './UnitCombat.js';
import { advanceQueue, clearQueue } from './OrderQueue.js';
import { PROC_VEHICLE } from './ProcVehicle.js';

const DEG = Math.PI / 180;
const wrapAngle = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const COMBAT_PROFILE = { yawOffset: 0, chaseLeash: VEHICLE.combat.autoChaseLeash };

/** Creates and loads the right vehicle class for a stats.json vehicle id (armed vehicles fight) */
export async function loadVehicle(id, race, opts) {
  await loadStats();
  const armed = (getStats().vehicles?.[id]?.weapons?.length ?? 0) > 0;
  return (armed ? new CombatVehicle(id, race, opts) : new Vehicle(id, race, opts)).load();
}

export class CombatVehicle extends Vehicle {
  #weaponIndex = 0;
  #aimTarget = null;
  #aimTimer = 0;
  #artillery = null; // first artillery-class weapon (barrel elevation of a procedural model follows the distance)
  #yawLimit = null;  // [VZ1-W3] rad – stats.turret.yawLimit (gun in the bow: the turret turns only this far, the hull the rest)
  #hullTurns = false; // [VZ1-W3] turnsHullToTarget, set with the weapons (no closure per call)

  constructor(id, race, opts) {
    super(id, race, opts);
    this.behaviour = null;   // 'aggressive' | 'defensive' | 'passive' (BEHAVIOUR.mechModes)
    this.stance = 'ranged';  // engagement range = longest weapon range (UnitCombat / Combat.engagementRange)
    this.weapons = [];       // runtime weapons { part: muzzle holder, stats, def, mount, cooldown }
    this.attackLock = 0;     // s until the current attack ends – one attack at a time
    this.holdTimer = 0;      // s the vehicle must stand still (weapon with stopsToFire)
    this.lastAttacker = null;
    this.xp = 0;
    this.rank = null;        // Stats.rankFor(xp)
    this.turret = null;      // pivot group of the turret model / turret bone (display only, follows turretYaw)
    this.hasTurret = false;  // [A1] simulation: a weapon has mount 'turret' (data) – never depends on the model shown
    this.turretYaw = 0;      // rad, relative to the hull
    this.launch = null;      // launch socket of the turret (muzzle)
  }

  async load() {
    await super.load();
    this.behaviour = getStats().rules.combat.defaultBehaviour;
    this.rank = rankFor(this.xp);
    this.stats = this.#resolveStats();
    this.#attachProcTurret();
    this.#buildWeapons();
    this.refreshTeamColor();
    return this;
  }

  get canAttack() { return this.weapons.length > 0; }
  get combatProfile() { return COMBAT_PROFILE; }
  /** Hull weapons need the vehicle to face the target; turret weapons do not – unless the turret has a yaw limit */
  get turnsHullToTarget() { return this.#hullTurns; }
  get evasion() { return this.rank?.bonuses?.evasion ?? 0; }

  // ---------- experience / research ----------

  /** Experience from damage dealt and kills (Combat.awardXp); a new rank improves the weapons and mobility */
  addXp(amount) {
    if (this.dead || !(amount > 0)) return;
    this.xp += amount;
    const rank = rankFor(this.xp);
    const changed = rank.index !== this.rank?.index;
    this.rank = rank;
    if (changed) { this.stats = this.#resolveStats(); this.#buildWeapons(); }
  }

  applyResearch() {
    if (!this.stats || this.dead) return;
    const ratio = this.maxHp > 0 ? this.hp / this.maxHp : 1;
    this.stats = this.#resolveStats();
    this.maxHp = this.stats.hp;
    this.hp = ratio * this.maxHp;
    this.#buildWeapons();
  }

  // Race + research (Stats.unitStats) + rank bonuses (experience never changes HP or armour)
  #resolveStats() {
    const s = unitStats('vehicles', this.unitId, this.race, this.team);
    applyExperience({ mobility: s.mobility, weapons: s.weapons }, this.rank?.bonuses ?? {});
    return s;
  }

  // Runtime weapons from the current stats; running cooldowns are kept
  #buildWeapons() {
    const old = this.weapons;
    this.hasTurret = this.stats.weapons.some((s) => s.mount === 'turret');
    this.weapons = this.stats.weapons.map((stats, i) => {
      const mount = stats.mount === 'turret' ? 'turret' : 'hull';
      const w = { stats, def: stats, mount, cooldown: old[i]?.cooldown ?? 0, sockets: this.#procSockets(stats), part: null,
        simMuzzles: this.#simMuzzles(stats) };
      w.part = { muzzlePoint: (k = 0) => this.#muzzle(w, k) };
      return w;
    });
    this.#artillery = this.weapons.find((w) => w.stats.class === 'artillery') ?? null;
    const limit = this.stats.turret?.yawLimit;
    this.#yawLimit = limit > 0 ? limit * DEG : null;
    this.#hullTurns = this.weapons.some((w) => w.mount !== 'turret') || (this.hasTurret && this.#yawLimit !== null);
  }

  /**
   * [VZ1-W3] Simulation shot points of a weapon, one per launch socket (burst shot k uses entry k % n): simBody.sockets
   * [name] when the data names the socket and has an entry for it, else simBody.muzzle (null = defaults in #muzzle).
   * Data only (never the model), so every client fires from the same point.
   */
  #simMuzzles(stats) {
    const body = this.simBody;
    const main = body?.muzzle ?? null;
    const names = stats.launchSockets ?? (stats.launchSocket ? [stats.launchSocket] : null);
    if (!names?.length) return [main];
    return names.map((n) => body?.sockets?.[n] ?? main);
  }

  // Model sockets a procedural weapon fires from (names → Object3D); null for GLB vehicles / unknown names
  #procSockets(stats) {
    const m = this.procModel;
    if (!m) return null;
    const names = stats.launchSockets ?? [stats.launchSocket ?? this.stats.procLaunch ?? PROC_VEHICLE.defaultSocket];
    const out = names.map((n) => m.getSocket(n)).filter(Boolean);
    return out.length ? out : null;
  }

  /**
   * [A1] Where shots leave (simulation: line of sight, miss interception, pellets, projectile flight time) – from the data
   * only, never from model sockets, so procedural / GLB models fire from the same point: simBody.muzzle
   * { height, forward, pivotZ } = hull-local turret pivot (0, height, pivotZ) + `forward` along the barrel, which turns
   * with turretYaw for turret weapons; defaults aimHeight / radius / 0 (the front of the hull at aim height).
   * Computed from position + rotation.y (no matrixWorld, which is refreshed only at render time). The procedural model
   * still flashes / recoils / drops a bomb at its own socket (display only).
   */
  #muzzle(w, k = 0) {
    const m = this.procModel;
    if (w.sockets && m) {
      const i = k % w.sockets.length;
      m.fire(w.sockets[i].name);
      m.dropBomb?.(i);
    }
    const mz = w.simMuzzles[k % w.simMuzzles.length]; // [VZ1-W3] per launch socket (simBody.sockets), else simBody.muzzle
    const height = mz?.height ?? this.aimHeight;
    const forward = mz?.forward ?? this.radius;
    const pivotZ = mz?.pivotZ ?? 0;
    const side = mz?.x ?? 0; // [VZ1-W3] sideways offset (+X), turns with the turret like forward
    const yaw = w.mount === 'turret' ? this.turretYaw : 0;
    const sin = Math.sin(yaw);
    const cos = Math.cos(yaw);
    const lx = side * cos + sin * forward;
    const lz = pivotZ - side * sin + cos * forward;
    const c = Math.cos(this.rotation.y);
    const s = Math.sin(this.rotation.y);
    return new THREE.Vector3(this.position.x + lx * c + lz * s, this.position.y + height, this.position.z - lx * s + lz * c);
  }

  // ---------- orders ----------

  /** Attack order: drive into range, then fight until the target is gone (never gives up) */
  attackUnit(target) {
    if (this.dead || !isTargetable(target) || !areEnemies(this, target) || !this.weapons.length) return false;
    clearQueue(this);
    this.order = { type: 'attack', target, lastKnown: target.position.clone() };
    return true;
  }

  /** Attack-move: drive to a point and fight every enemy met on the way, then carry on */
  attackMoveTo(point) {
    if (this.dead) return false;
    clearQueue(this);
    this.order = { type: 'attackMove', target: point.clone() };
    return true;
  }

  /** Guard an own unit (follow it, fight enemies near it) or a point */
  guard(target) {
    if (this.dead || !target || target === this) return false;
    clearQueue(this);
    this.order = target.isVector3 ? { type: 'guard', point: target.clone() } : { type: 'guard', unit: target };
    return true;
  }

  /** Patrol between the current position and a point, fighting enemies met on the way */
  patrol(point) {
    if (this.dead) return false;
    clearQueue(this);
    this.order = { type: 'patrol', points: [this.position.clone(), point.clone()], index: 1 };
    return true;
  }

  setBehaviour(mode) { return UnitCombat.setBehaviour(this, mode); }

  // ---------- update ----------

  update(dt) {
    if (this.dead) return;
    this.attackLock = Math.max(0, this.attackLock - dt);
    this.holdTimer = Math.max(0, this.holdTimer - dt);
    for (const w of this.weapons) w.cooldown = Math.max(0, w.cooldown - dt);
    if (this.status?.disabled || this.status?.knockedBack) { this.speed = 0; this.activity = null; this.tickProc(dt); return; }
    advanceQueue(this);
    UnitCombat.updateTarget(this);
    let moving;
    if (!this.order || UnitCombat.COMBAT_ORDERS.includes(this.order.type)) {
      this.activity = null;
      moving = UnitCombat.moveByOrder(this, dt);
      if (!moving) this.speed = 0;
    } else {
      super.stepOrders(dt); // other orders of the base vehicle (e.g. being sent to a repair)
      moving = this.speed > 0;
    }
    this.#aimTurret(dt);
    this.#fire(moving);
    this.tickProc(dt); // shown model (procedural / GLB driver), visual only
  }

  // ---------- procedural model ----------

  // The turret is the model's 'turret' bone (rotation.y = yaw, the aiming code stays the same); no bone → hull weapons
  #attachProcTurret() {
    const bone = this.procModel.getBone('turret');
    if (!bone) return;
    this.turret = bone;
    this.launch = this.procModel.getSocket(this.stats.procLaunch ?? PROC_VEHICLE.defaultSocket);
  }

  // Barrel elevation towards the target (artillery: by distance); the model clamps it to its own limits
  #pitchBarrel(target) {
    const m = this.procModel;
    if (!m?.barrelBone) return;
    let pitch = 0;
    if (target) {
      const dx = target.position.x - this.position.x;
      const dz = target.position.z - this.position.z;
      const dist = Math.hypot(dx, dz);
      const arty = this.#artillery;
      if (arty) pitch = (m.pitchLimits?.[1] ?? 0) * Math.min(1, dist / (arty.stats.range || 1)) * PROC_VEHICLE.artilleryPitchRange;
      else pitch = Math.atan2(target.position.y + (target.aimHeight ?? 0) - this.position.y - this.aimHeight, dist);
    }
    m.setBarrelPitch(pitch);
  }

  // ---------- turret ----------

  // The turret follows the attack target, else a target of opportunity in range, else turns back forward
  #aimTurret(dt) {
    if (!this.hasTurret) return;
    const target = this.#turretTarget(dt);
    let want = target ? angleTo(this, target.position) : 0;
    const limit = this.#yawLimit; // [VZ1-W3] the turret stops at its limit, the hull turns the rest (turnsHullToTarget)
    if (limit !== null) want = THREE.MathUtils.clamp(want, -limit, limit);
    const diff = wrapAngle(want - this.turretYaw);
    const max = (this.stats.turret?.turnSpeed ?? this.stats.procTurretTurnSpeed ?? PROC_VEHICLE.turretTurnSpeed) * DEG * dt;
    this.turretYaw = wrapAngle(this.turretYaw + THREE.MathUtils.clamp(diff, -max, max));
    if (this.turret) this.turret.rotation.y = this.turretYaw; // display (GLB pivot / procedural bone; none = static model)
    if (this.procModel) { this.procModel.turretYaw = this.turretYaw; this.#pitchBarrel(target); }
  }

  #turretTarget(dt) {
    const o = this.order;
    if (o?.type === 'attack' && isTargetable(o.target)) return o.target;
    this.#aimTimer -= dt;
    const list = this.#fillTurretList();
    const valid = isTargetable(this.#aimTarget) && this.#anyCanFireAt(list, this.#aimTarget, false);
    if (!valid && this.#aimTimer > 0 && !scanDue(this)) this.#aimTarget = null; // [PERF1] look again on a scan tick
    else if (!valid || this.#aimTimer <= 0) {
      this.#aimTimer = VEHICLE.combat.turretRetargetInterval;
      this.#aimTarget = UnitCombat.firesAtWill(this) ? this.#nearestFor(list, false) : null;
    }
    return this.#aimTarget;
  }

  // Turret weapons into the recycled list (no array per tick)
  #fillTurretList() {
    const list = this.#turretList;
    list.length = 0;
    for (let i = 0; i < this.weapons.length; i++) if (this.weapons[i].mount === 'turret') list.push(this.weapons[i]);
    return list;
  }

  #anyCanFireAt(weapons, target, arc) {
    for (let i = 0; i < weapons.length; i++) if (this.#canFireAt(weapons[i], target, arc)) return true;
    return false;
  }

  // Nearest enemy any of the weapons could shoot at (arc ignored when the turret can still turn to it)
  #nearestFor(weapons, arc) {
    let range = 0;
    for (let i = 0; i < weapons.length; i++) range = Math.max(range, weapons[i].stats.range);
    if (!range) return null;
    this.#pickWeapons = weapons;
    this.#pickArc = arc;
    return pickTarget(this, range, this.#pickAny);
  }

  // Predicates created once (pickTarget takes a callback; their inputs are the #pick* fields)
  #pickWeapons = null;
  #pickArc = false;
  #pickWeapon = null;
  #pickAny = (u) => this.#anyCanFireAt(this.#pickWeapons, u, this.#pickArc);
  #pickOne = (u) => this.#canFireAt(this.#pickWeapon, u);
  #ready = [];
  #turretList = [];

  // ---------- firing ----------

  #inArc(w, target) {
    if (w.mount !== 'turret') return inFireArc(this, w.stats, target);
    return Math.abs(wrapAngle(angleTo(this, target.position) - this.turretYaw)) <= (w.stats.fireArc * DEG) / 2;
  }

  #canFireAt(w, target, arc = true) {
    return isTargetable(target) && areEnemies(this, target) && inWeaponRange(this, w.stats, target)
      && (!arc || this.#inArc(w, target))
      && (w.stats.class === 'artillery' || clearShot(this.world, this, target)); // [C7-shot] no direct fire through walls
  }

  /**
   * Fires one ready weapon (round robin), like ModularMech: the attack target first, else (when the behaviour
   * allows) a target of opportunity; stopsToFire weapons halt the vehicle and never interrupt a move order.
   */
  #fire() {
    if (this.attackLock > 0) return;
    const ready = this.#ready;
    ready.length = 0;
    for (let i = 0; i < this.weapons.length; i++) if (this.weapons[i].cooldown <= 0) ready.push(this.weapons[i]);
    if (!ready.length) return;
    const primary = this.order?.type === 'attack' ? this.order.target : null;
    const moveOrder = this.order?.type === 'move';
    for (let k = 0; k < ready.length; k++) {
      const w = ready[(this.#weaponIndex + k) % ready.length];
      const s = w.stats;
      if (moveOrder && s.stopsToFire) continue;
      let target = primary && this.#canFireAt(w, primary) ? primary : null;
      // [PERF1] the opportunity scan every TARGET_SCAN.opportunityEveryTicks (a ready weapon used to scan every tick)
      if (!target && !s.stopsToFire && UnitCombat.firesAtWill(this) && scanDue(this, TARGET_SCAN.opportunityEveryTicks)) {
        this.#pickWeapon = w;
        target = pickTarget(this, s.range, this.#pickOne);
      }
      if (!target) continue;
      this.#weaponIndex += k + 1;
      this.#fireWeapon(w, target);
      return;
    }
  }

  #fireWeapon(w, target) {
    const s = w.stats;
    this.attackLock = s.attackTime;
    w.cooldown = s.attackTime + s.cooldown;
    if (s.stopsToFire) { this.holdTimer = s.attackTime; this.speed = 0; }
    this.world.schedule(s.attackTime * s.hitAt, () => {
      if (this.dead) return;
      releaseAttack(this.world, this, w, target);
    });
  }
}
