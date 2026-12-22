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
//     fires forward within fireArc, the vehicle turns towards its target) or [MD1] 'defense' (bomber guns): not in
//     `weapons` but in `defenseGuns` – orders, engagement range and AI ignore them, every gun picks, aims and fires on its
//     own. aimNode (model node it turns), aimCenter (° from the nose, 0), yawLimit (° to each side of it, none = all
//     round), turnSpeed (°/s).
//   weapons[].launchSocketsAir – [MD1] launch sockets against aircraft (JetFighterEarth: wing guns), else the usual ones.
// Shown model (GLB or procedural stats.procModel, ProcVehicle.js): the turret is its 'turret' bone, shots leave from model
//   sockets – weapons[].launchSockets[] (burst shot i uses socket i % n) / launchSocket, else vehicle.procLaunch, else 'muzzle'.
import * as THREE from 'three';
import { loadStats, getStats, unitStats, rankFor, applyExperience } from '../data/Stats.js';
import { VEHICLE, TARGET_SCAN, PART_FX } from '../config.js';
import { Vehicle } from './Vehicle.js';
import { isTargetable, areEnemies, angleTo, inWeaponRange, inFireArc, releaseAttack, pickTarget, clearShot, scanDue } from '../game/Combat.js';
import * as UnitCombat from './UnitCombat.js';
import { advanceQueue, clearQueue } from './OrderQueue.js';
import { PROC_VEHICLE } from './ProcVehicle.js';
import { attackSpeedMul, tickReactor } from '../game/Nm2Abilities.js'; // [NM2] command aura / reactor attack speed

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
  #shellModel = null; // [NM3-W1b] model whose ejection socket is #shellNode (null = it has none)
  #shellNode = null;
  #rustTime = 0;      // [NM3-W1b] s until the next flake of rust
  #hullTurns = false; // [VZ1-W3] turnsHullToTarget, set with the weapons (no closure per call)

  constructor(id, race, opts) {
    super(id, race, opts);
    this.behaviour = null;   // 'aggressive' | 'defensive' | 'passive' (BEHAVIOUR.mechModes)
    this.stance = 'ranged';  // engagement range = longest weapon range (UnitCombat / Combat.engagementRange)
    this.weapons = [];       // runtime weapons { part: muzzle holder, stats, def, mount, cooldown }
    this.defenseGuns = [];   // [MD1] runtime weapons with mount 'defense' (see #defenseGun)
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
    this.refreshAbilities(); // [NM2] stats replaced: derived ability fields again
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
    if (changed) { this.stats = this.#resolveStats(); this.refreshAbilities(); this.#buildWeapons(); }
  }

  applyResearch() {
    if (!this.stats || this.dead) return;
    const ratio = this.maxHp > 0 ? this.hp / this.maxHp : 1;
    this.stats = this.#resolveStats();
    this.maxHp = this.stats.hp;
    this.hp = ratio * this.maxHp;
    this.refreshAbilities(); // [NM2]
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
    this.weapons = this.stats.weapons.filter((s) => s.mount !== 'defense')
      .map((stats, i) => this.#runtimeWeapon(stats, stats.mount === 'turret' ? 'turret' : 'hull', old[i]));
    const oldGuns = this.defenseGuns; // [MD1]
    this.defenseGuns = this.stats.weapons.filter((s) => s.mount === 'defense').map((stats, i) => this.#defenseGun(stats, oldGuns[i]));
    this.#artillery = this.weapons.find((w) => w.stats.class === 'artillery') ?? null;
    const limit = this.stats.turret?.yawLimit;
    this.#yawLimit = limit > 0 ? limit * DEG : null;
    this.#hullTurns = this.weapons.some((w) => w.mount !== 'turret') || (this.hasTurret && this.#yawLimit !== null);
  }

  #runtimeWeapon(stats, mount, old) {
    const names = stats.launchSockets ?? (stats.launchSocket ? [stats.launchSocket] : null);
    const air = stats.launchSocketsAir ?? null;
    const w = { stats, def: stats, mount, cooldown: old?.cooldown ?? 0, part: null,
      sockets: this.#procSockets(names ?? [this.stats.procLaunch ?? PROC_VEHICLE.defaultSocket]), simMuzzles: this.#simMuzzles(names),
      // [MD1] against aircraft (atAir = layer of the target of the current attack, set when it is released)
      airSockets: air ? this.#procSockets(air) : null, airMuzzles: air ? this.#simMuzzles(air) : null, atAir: false };
    w.part = { muzzlePoint: (k = 0) => this.#muzzle(w, k) };
    return w;
  }

  // [MD1] A defence gun: a weapon with an aim of its own (yaw = rad from its rest direction `center`)
  #defenseGun(stats, old) {
    const gun = this.#runtimeWeapon(stats, 'defense', old);
    gun.center = (stats.aimCenter ?? 0) * DEG;
    gun.yawLimit = stats.yawLimit > 0 ? stats.yawLimit * DEG : null;
    gun.yaw = old?.yaw ?? 0;
    gun.target = old?.target ?? null;
    gun.aimTimer = old?.aimTimer ?? 0;
    gun.node = this.procModel?.getBone?.(stats.aimNode) ?? null; // display only
    gun.pitches = gun.node !== null && stats.aimNode === 'turret'; // the model's barrel sits on this node
    return gun;
  }

  /**
   * [VZ1-W3] Simulation shot points of a weapon, one per launch socket (burst shot k uses entry k % n): simBody.sockets
   * [name] when the data names the socket and has an entry for it, else simBody.muzzle (null = defaults in #muzzle).
   * Data only (never the model), so every client fires from the same point.
   */
  #simMuzzles(names) {
    const body = this.simBody;
    const main = body?.muzzle ?? null;
    if (!names?.length) return [main];
    return names.map((n) => body?.sockets?.[n] ?? main);
  }

  // Model sockets a procedural weapon fires from (names → Object3D); null for GLB vehicles / unknown names
  #procSockets(names) {
    const m = this.procModel;
    if (!m) return null;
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
    const sockets = (w.atAir && w.airSockets) || w.sockets; // [MD1]
    if (sockets && m) {
      const i = k % sockets.length;
      m.fire(sockets[i].name, w.atAir, k > 0 && w.stats.multiTarget !== undefined); // [NM3-W2] aircraft target → fire_aa; later shots of a multi-target burst share the clip
      m.dropBomb?.(i);
      this.#ejectShell(m);
    }
    const muzzles = (w.atAir && w.airMuzzles) || w.simMuzzles; // [MD1]
    const mz = muzzles[k % muzzles.length]; // [VZ1-W3] per launch socket (simBody.sockets), else simBody.muzzle
    const height = mz?.height ?? this.aimHeight;
    const forward = mz?.forward ?? this.radius;
    const pivotZ = mz?.pivotZ ?? 0;
    const side = mz?.x ?? 0; // [VZ1-W3] sideways offset (+X), turns with the turret like forward
    const yaw = w.mount === 'turret' ? this.turretYaw : w.mount === 'defense' ? w.yaw : 0;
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
    if (this.reactorAbility) tickReactor(this, dt); // [NM2]
    const weaponDt = dt * attackSpeedMul(this); // [NM2] command aura / reactor: weapons reload faster (1 = unchanged)
    for (const w of this.weapons) w.cooldown = Math.max(0, w.cooldown - weaponDt);
    for (let i = 0; i < this.defenseGuns.length; i++) this.defenseGuns[i].cooldown = Math.max(0, this.defenseGuns[i].cooldown - dt); // [MD1]
    if (this.status?.disabled || this.status?.knockedBack) { this.speed = 0; this.activity = null; this.tickProc(dt); return; }
    if (this.stepDeploy(dt)) { this.activity = null; this.tickProc(dt); return; } // [NM2] folding up before it obeys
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
    if (this.defenseGuns.length) this.#updateGuns(dt); // [MD1]
    this.tickProc(dt); // shown model (procedural / GLB driver), visual only
  }

  // ---------- procedural model ----------

  // [NM3-W1b] display only: a cartridge per shot out of a model with an ejection socket (PART_FX.shell.node)
  #ejectShell(m) {
    const fx = this.world?.effects;
    if (!fx?.partFx || fx.headless) return;
    if (this.#shellModel !== m) { this.#shellModel = m; this.#shellNode = m.getSocket?.(PART_FX.shell.node) ?? null; }
    if (this.#shellNode) fx.partFx.shell(this.#shellNode, this);
  }

  /** [NM3-W1b] + display only: flakes of rust while the armour is eaten away (as MechV2Visual does for robots) */
  tickProc(dt) {
    super.tickProc(dt);
    if (this.dead || !this.visible || !(this.status?.activeShred > 0)) return;
    this.#rustTime -= dt;
    if (this.#rustTime > 0) return;
    this.#rustTime = PART_FX.shred.every;
    const fx = this.world?.effects;
    if (fx && !fx.headless) fx.partFx?.rust(this);
  }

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
    if (s.chargeTime > 0) this.procModel?.beginCharge?.(s.chargeTime); // [NM3-W2] display only: the charge clip over chargeTime
    this.#release(w, target);
  }

  #release(w, target) {
    this.world.schedule(w.stats.attackTime * w.stats.hitAt, () => {
      if (this.dead) return;
      w.atAir = target.airborne === true; // [MD1] the burst leaves from launchSocketsAir
      releaseAttack(this.world, this, w, target);
    });
  }

  // ---------- [MD1] defence guns (weapons with mount 'defense') ----------

  /**
   * Every gun on its own: target, aim, fire – independent of the orders, of the other gun and of the attack of the main
   * weapon (attackLock). They defend the vehicle in every behaviour but passive (there only under a fighting order).
   */
  #updateGuns(dt) {
    const free = this.scnUnarmed !== true && (this.behaviour !== 'passive' || UnitCombat.firesAtWill(this));
    for (let i = 0; i < this.defenseGuns.length; i++) {
      const g = this.defenseGuns[i];
      const target = free ? this.#gunTarget(g, dt) : (g.target = null);
      this.#aimGun(g, target, dt);
      if (!target || g.cooldown > 0) continue;
      if (Math.abs(wrapAngle(this.#gunAngle(g, target) - g.yaw)) > (g.stats.fireArc * DEG) / 2) continue;
      g.cooldown = g.stats.attackTime + g.stats.cooldown;
      this.#release(g, target);
    }
  }

  // Keeps the target while it can be shot at, looks again every turretRetargetInterval (as #turretTarget)
  #gunTarget(g, dt) {
    g.aimTimer -= dt;
    const valid = g.target !== null && this.#gunReaches(g, g.target) && this.world.canSee(this, g.target);
    if (valid && g.aimTimer > 0) return g.target;
    if (!valid) g.target = null;
    if (!scanDue(this)) return g.target; // [PERF1] look around only on a scan tick
    g.aimTimer = VEHICLE.combat.turretRetargetInterval;
    const viewer = this.#gunViewer;
    viewer.position = this.position;
    viewer.team = this.team;
    this.#pickGun = g;
    g.target = pickTarget(viewer, g.stats.range, this.#pickForGun, this.world);
    return g.target;
  }

  // Angle of a target from the gun's rest direction (rad, −π..π)
  #gunAngle(g, target) { return wrapAngle(angleTo(this, target.position) - g.center); }

  #gunReaches(g, target) {
    return isTargetable(target) && areEnemies(this, target) && inWeaponRange(this, g.stats, target)
      && (g.yawLimit === null || Math.abs(this.#gunAngle(g, target)) <= g.yawLimit);
  }

  #aimGun(g, target, dt) {
    const want = target ? this.#gunAngle(g, target) : 0;
    // a limited gun never swings through its blind side, the others take the shorter way round
    const diff = g.yawLimit === null ? wrapAngle(want - g.yaw) : want - g.yaw;
    const max = (g.stats.turnSpeed ?? PROC_VEHICLE.turretTurnSpeed) * DEG * dt;
    const yaw = g.yaw + THREE.MathUtils.clamp(diff, -max, max);
    g.yaw = g.yawLimit === null ? wrapAngle(yaw) : yaw;
    if (!g.node) return;
    g.node.rotation.y = g.yaw; // display only from here on
    const m = this.procModel;
    if (!g.pitches || !m?.aimBarrel) return;
    if (!target) { m.setBarrelPitch(0); return; }
    const height = g.simMuzzles[0]?.height ?? this.aimHeight;
    const dist = Math.hypot(target.position.x - this.position.x, target.position.z - this.position.z);
    m.aimBarrel(Math.atan2(target.position.y + (target.aimHeight ?? 0) - this.position.y - height, dist));
  }

  // Who looks for the target of a gun: no `weapons`, so pickTarget does not measure aircraft against the bombs
  #gunViewer = { position: null, team: null, airborne: true };
  #pickGun = null;
  #pickForGun = (u) => this.#gunReaches(this.#pickGun, u);
}
