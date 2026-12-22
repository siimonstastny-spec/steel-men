// Steel Men – modulární bojový robot ze 4 dílů – SIT
// [OL1-W3] The simulation body comes from data (data/mechSim.json via Stats.mechBody / MechPart): no GLB is loaded for the
// simulation, a mech can be assembled and simulated headless (assemble()). The V2 visual and the MechRig animator are
// display only and load asynchronously in load().
import * as THREE from 'three';
import { MechAnimatorV2 } from '../anim/v2/MechAnimatorV2.js'; // [AN1-F7]
import { loadRigLibrary } from '../anim/v2/RigLibrary.js';
import { MechPart, restMatrix } from './MechPart.js';
import { ProcMechVisual } from './ProcMechVisual.js'; // V2 display wrapper
import { MechV2MuzzleFx } from './v2/MechV2MuzzleFx.js'; // [OL1-W4] muzzle flashes (display only)
import { syncPickProxy } from './PickProxy.js'; // [OL1-W4] invisible pick boxes of the parts
import { mechV2Candidate, prepareMechV2 } from './v2/MechV2Assets.js'; // [V2R-W1] V2 parts (display only)
import { drapeRing } from './TerrainRing.js'; // [C6-ring]
import {
  MECH, MOVEMENT, TEAMS, PLAYER_TEAM, VFX, ORDERS, RINGS, ARRIVE_DISTANCE, BEHAVIOUR, basicLoadout, PING,
  JUMP_JET, MECH_COLLISION, A16, TARGET_SCAN, ABILITIES, ANIM_V2, MECH_BODY, ARMS,
} from '../config.js';
import { loadStats, getStats, partStats, composeMech, teamRule } from '../data/Stats.js';
import {
  isTargetable, areEnemies, edgeDistance, angleTo, canFireAt, engagementRange, releaseAttack, pickTarget,
  dealDamage, clearShot, ignoredAutoTarget, scanDue,
} from '../game/Combat.js';
import { blockingWall } from '../game/ShotLine.js'; // [C7-shot] breach a hostile wall when no way around it
import { fogReaction, retargetAuto, lostTargetOrder, orderExpired, acquireRange } from './UnitCombat.js'; // [K5] acquireRange
import { blockedOnTheWay, followPath, contactDistance, canCrossRift } from '../game/Movement.js';
import { unitTerrainFactor } from '../game/TerrainTypes.js';
import { attacksAllowed } from '../game/PreBuild.js';
import { applyTeamColor } from '../core/TeamColor.js';
import { play } from '../audio/Sound.js';
import { approachBay, updateService, activeRepairers, isServiceBay } from '../game/Repair.js';
import { advanceQueue, clearQueue } from './OrderQueue.js';
import { isLocal } from '../core/LocalPlayer.js';
import { mayCapture } from './Crew.js'; // [P2711-W1] capture of an enemy crewless mech
import { discardPart } from './ArmWreck.js'; // [UPR2-W4] a detached arm without a wreck
import { refreshMechAbilities } from '../game/Shields.js'; // [AB1-W1] shield / area shield / guard / evasion / regen
import { refreshNm2Abilities, attackSpeedMul, tickReactor } from '../game/Nm2Abilities.js'; // [NM2]
import { NM2 } from '../config.js';

const DEG = Math.PI / 180;
const EPS_TIME = 1e-3; // s – numeric guard of a zero cast time (not a tuning value)

/**
 * [OL1-W3] Arm slots are the robot's own sides (ARMS.sides): a mech faces +Z, 'leftArm' = the robot's (pilot's) left hand
 * at +X, 'rightArm' = its right hand at −X. UI, animation and data all use the same names – no remapping anywhere.
 */
export const ARM_SLOTS = ['leftArm', 'rightArm'];
const WEAPON_SLOTS = [...ARM_SLOTS, 'torso', 'legs']; // order of ModularMech.weapons (arms first)
const NO_WEAPONS = Object.freeze([]);
const CHARGE_IGNORE = [null, null]; // [A16] scratch: [mech, target] of the charge line test (cleared after each use)
const CHARGE_NEXT = { x: 0, z: 0 };  // [A16] scratch: end of one charge step
const ANY_TARGET = () => true;       // [AB1-W3] pickTarget filter of the strafe facing scan (no closure per call)
// [OL1-W3] scratch of the body measurement (assemble / part swap)
const _mechM = new THREE.Matrix4();
const _bodyBox = new THREE.Box3();
const _partBox = new THREE.Box3();
const _sockL = new THREE.Vector3();
const _sockR = new THREE.Vector3();

/**
 * [AB1-W3] Speed factor of strafing legs by the angle between the front and the move direction (rad):
 * forward 1 → sideways mobility.strafeSpeedFactor → backward mobility.reverseSpeedFactor, blended by cos.
 */
function strafeFactor(m, angle) {
  const side = m.strafeSpeedFactor ?? ABILITIES.strafe.defaultSideFactor;
  const c = Math.cos(angle);
  if (c >= 0) return side + (1 - side) * c;
  return side + ((m.reverseSpeedFactor ?? ABILITIES.strafe.defaultReverseFactor) - side) * -c;
}

const distXZ = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

export class ModularMech extends THREE.Group {
  /**
   * @param {object} loadout  { legs, torso, leftArm, rightArm } – [OL1-W2] part keys (src/data/PartKeys.js), arm null = none
   * @param {object} [opts]   { name, team, race, hp } – hp optionally overrides part HP from stats.json, e.g. { torso: 500 };
   *                           race = owner's stats.json race key, used for parts without a race in the model name (Chassis)
   */
  constructor(loadout = basicLoadout(), { name = 'Robot', team = PLAYER_TEAM, race = null, hp = {} } = {}) {
    super();
    this.name = name;
    this.team = team;
    this.colorTeam = null; // [P2711-W1] team whose colours the mech wears after a capture (null = its owner's, this.team)
    this.race = race;
    this.loadout = loadout;
    this.hpOverride = hp;
    this.stats = null;    // combined stats of the current parts (Stats.composeMech), refreshed on part changes
    this.stance = null;   // 'ranged' | 'melee' – preferred fighting distance (default rules.combat.defaultStance)
    this.behaviour = null; // 'aggressive' | 'defensive' | 'passive' – what an idle mech does (BEHAVIOUR, setBehaviour)
    this.repairing = false; // field repair running (startRepair / stopRepair) – the mech is inactive meanwhile
    this.repairFactor = 1;  // repair speed multiplier of the current repair (a repair building passes its factor)
    this.repairExternal = false; // the running repair is done by vehicles (Repair.js), the mech only stays powered down
    this.bay = null;        // assembly bay the mech is serviced in (Repair.js) – hidden, `inside`, not targetable
    this.speed = 0;       // current move speed (units/s), changes with acceleration/deceleration
    this.attackLock = 0;  // seconds until the current attack ends – one attack at a time
    this.holdTimer = 0;   // seconds the mech must stand still (weapon with stopsToFire)
    this.hitReactTimer = 0;
    this.crew = null;     // Crew operating the mech; without crew the mech is inactive
    this.boardTimer = 0;  // seconds until a boarding crew takes control
    this.reboardBlock = 0; // seconds a crew bailed out of this mech: nobody may board yet (canBoard)
    this.bailFloor = 0;   // torso / legs HP share below which the current crew bails out (0 = never), set on boarding
    this.parts = {};     // slot -> MechPart (chybějící ruka = slot není)
    this.sockets = {};    // slot ruky -> Object3D kotevního bodu ([OL1-W3] torso point MECH_BODY.nodes.shoulder[side])
    this.world = null;    // nastaví World.addMech
    this.order = null;    // { type: 'move', target } | { type: 'collect', wreck } | { type: 'attack', target, auto? }
    this.destroyed = false;
    this.removed = false; // trosky zapadly, World robota odebere
    this.sinkTimer = 0;
    this.radius = 6;      // footprint for ranges and selection; [W7] = shoulder circle (vs mechs and tall things)
    this.footRadius = undefined; // [W7] foot circle (vs crews, vehicles, low buildings) – set in #createRings
    this.shoulderHeight = Infinity; // [W7] units above the feet; lower obstacles / units touch only the foot circle
    this.aimHeight = 14;  // where shots aim at
    this.selectionRing = null;
    this.teamRing = null;
    this.animator = null; // [AN1-F7] MechAnimatorV2 (display only); [OL1-W3] none when the MechRig fails (no old fallback)
    this.assembled = false; // [OL1-W3] simulation body built (assemble)
    // [R2] jet movement (docs/notes/n6-jumpjet.md)
    this.flightAbility = null; // best 'flight' ability of the mounted parts (Jetpack torso), crew bonuses applied
    this.flightCooldown = 0;   // s until the next flight is possible
    this.inFlight = false;     // in the air: cannot be stopped, no collisions, no orders / attacks until it lands
    this.hopAbility = null;    // best 'hopRun' ability ([A15] speed legs Speed / Sprint): runs and hops over rifts, never walls / cliffs
    this.moveAnimRef = MECH.walkAnimRefSpeed; // speed at which the move loop plays at normal rate (legs anim.moveRefSpeed)
    this.hopping = false;      // over a rift in a running hop (y follows the hop arc, not the terrain)
    // [A16] attack charge (legs ability 'charge', docs/notes/a16-a2-mechanics.md)
    this.chargeAbility = null; // best 'charge' ability of the mounted parts (longest range), crew bonuses applied
    this.chargeCooldown = 0;   // s until the next charge is possible
    this.charging = false;     // dashing straight at the attack target (display may read it: boosters on)
    // [AB1-W3] strafing legs (mobility.strafe): the enemy the front stays on while moving (set by a shot, held faceTimer s)
    this.faceTarget = null;
    this.faceTimer = 0;
    // [AB1-W1] part abilities (src/game/Shields.js, contract docs/notes/ab1-api.md). Derived fields are recomputed by
    // Shields.refreshMechAbilities on part changes; shieldHp / areaShieldHp are simulation state (World.stateHash).
    this.shieldHp = 0;         // personal shield left (sum of live 'shield' parts); 0 = none / empty
    this.shieldMax = 0;
    this.shieldRegen = 0;      // personal shield recharge per s (sum)
    this.shieldTypeCap = { physical: 0, energy: 0 }; // capacity of the shield parts absorbing each damage type
    this.areaShieldHp = 0;     // area shield pool on this bearer ('areaShield' torso), protects allies in radius
    this.areaShieldMax = 0;
    this.areaShieldRegen = 0;
    this.areaShieldRadius = 0;
    this.areaShieldTypeCap = { physical: 0, energy: 0 };
    this.guardTaken = { physical: 1, energy: 1 }; // × damage after armour from 'guard' abilities (1 = none)
    this.evasionBonus = 0;     // sum of 'evasion' abilities of live parts (in this.evasion)
    this.regenAbility = null;  // { hpPerSecond, outOfCombatDelay } of 'regen' parts (this.regenBuf) or null
    this.regenBuf = { hpPerSecond: 0, outOfCombatDelay: 0 };
    this.regenActive = false;  // self-repair is healing right now (display)
    this.lastHitTick = -Infinity;    // tick of the last hit taken (absorbed too) – self-repair delay
    this.lastAttackTick = -Infinity; // tick of the last own attack released – self-repair delay
    this.abilityAliveMask = 0; // live parts when the fields were derived (Shields.updateShields re-derives on change)
    this.abilityInit = false;  // first derivation done (shields start full)
    // display only (ShieldFx), never read by the simulation, not hashed: tick + world point of the last absorbed hit / break
    this.shieldFxHitTick = -1; this.shieldFxHitX = 0; this.shieldFxHitY = 0; this.shieldFxHitZ = 0; this.shieldFxBreakTick = -1;
    this.areaShieldFxHitTick = -1; this.areaShieldFxHitX = 0; this.areaShieldFxHitY = 0; this.areaShieldFxHitZ = 0;
    this.areaShieldFxBreakTick = -1;
    // [NM2] abilities of the NM1 parts (src/game/Nm2Abilities.js, Harpoon.js; docs/notes/nm2-sim.md). Derived by
    // refreshNm2Abilities on part changes; harpoon / reactorHeat are simulation state (World.stateHash).
    this.commandAura = null;     // best 'commandAura' ability (allies in radius: accuracy, attack speed)
    this.harpoonAbility = null;  // best 'harpoon' ability, or null
    this.harpoon = null;         // { target, t, cooldown, acc } while it has a harpoon (Harpoon.js; visual: chain to target)
    this.reactorAbility = null;  // best 'reactor' ability, or null
    this.reactorHeat = 0;        // attack speed bonus of the reactor now (0 … max)
    this.reactorStage = 0;       // glow stage 0 … stages (visual)
    this.blinkAbility = null;    // best 'blink' ability; used as flightAbility (instant jump) when there is no jet
    this.blinkT = -1;            // 0..1 while a blink is being cast, −1 = none (visual)
    this.stabilityAccuracy = 0;  // + accuracy of own weapons ('stability' legs)
    this.auraAccuracy = 0;       // + accuracy from the strongest allied command aura in range (Auras.recompute)
    this.auraAttackSpeed = 0;    // attack speed bonus from that aura
    this.blastTick = -1;         // tick of the last self-centred blast (stomp) – visual event
    this.moveSlow = 1;           // speed factor while held by a harpoon (valid with harpoonHeldTick)
    this.harpoonHeldTick = -1;   // tick a harpoon last held this mech (−1 = never)
    this.harpoonedBy = null;     // the carrier holding it (visual)
    // display only (ProcMechVisual.js): the wrapper of the V2 visual drawing the mech, or null (headless)
    this.procVisual = null;
    this.procModel = null;     // current MechV2Visual (Highlight.js, World disposes it with procVisual)
    this.attackFx = null;      // [OL1-W4] MechV2MuzzleFx (display only, set by load()); World disposes it when the mech is removed
  }

  /** [R2] Current jet flight (reused, no allocation per flight) */
  #flight = { fromX: 0, fromZ: 0, fromY: 0, toX: 0, toZ: 0, toY: 0, t: 0, duration: 1, height: 0, phase: null, blink: false };
  /** [R2] Current rift hop: the takeoff → landing line, the mech's y follows the arc over its projection on it */
  #hop = { fromX: 0, fromZ: 0, fromY: 0, toX: 0, toZ: 0, toY: 0, height: 0 };
  /** [A16] Seconds left of the current charge */
  #chargeTimer = 0;
  /** [A16] The current charge made its first step (its cooldown is running) */
  #chargeStarted = false;

  get isMech() { return true; }
  /** [R2] Has a flight ability and it is recharged */
  get flightReady() { return this.flightAbility !== null && this.flightCooldown <= 0; }

  /**
   * Builds the simulation body (assemble, from data) and resolves. [OL1-W6] The display (V2 models + MechRig animator)
   * starts loading here but is NOT awaited: a spawn (World.spawnDeferred, start jobs, scenarios) never waits for display
   * content, so the mech enters the world in its due tick however fast the models load; the visual joins when loaded.
   * An arm slot without a part key in the loadout (e.g. a mech assembled without arms) stays empty, the same state as
   * after losing that arm.
   */
  async load() {
    await loadStats(); // [OL1-W3] stats.json + data/mechSim.json (simulation bodies)
    this.assemble();
    this.attackFx ??= new MechV2MuzzleFx(this); // [OL1-W4] no assets (pool built on the first shot)
    this.#updateCrewLook(); // ring colour now; the animator gets the crew state when it is created
    this.#displayJob ??= this.#loadDisplay().catch((err) => console.error('[OL1-W6] mech display:', err));
    return this;
  }

  /** [OL1-W6] Promise of the display load (started once by load(); display only, nothing in the simulation awaits it) */
  #displayJob = null;

  /**
   * [OL1-W6] Resolves when the display has loaded (never rejects; resolved at once before load()). For UI / loading
   * screens only (e.g. hide the scene until the start units are drawn) – never await it in simulation code.
   * @returns {Promise<void>}
   */
  get displayReady() { return this.#displayJob ?? Promise.resolve(); }

  /**
   * [OL1-W6] Display only: V2 models (LOD0 of the current parts) + MechRig, then the animator and the V2 visual. The mech
   * may already be in the world, have changed parts, have been destroyed or removed meanwhile: a removed mech gets nothing,
   * the rest is built for the state of this moment (part changes before were no-ops on the missing display).
   */
  async #loadDisplay() {
    if (this.removed || !mechV2Candidate()) return;
    // [AN1-F7] V2 robots animate the MechRig. [OL1-W3] Without the rig (failed to load / ANIM_V2 off) the mech has no
    // animator: the old GLB animator fallback is gone (nothing of the simulation depends on an animator).
    const [, rigLib] = await Promise.all([
      prepareMechV2(this), // [V2R-W1] catalog + LOD0 of the mounted parts' V2 models (never rejects)
      ANIM_V2.enabled ? loadRigLibrary().catch((err) => { console.warn('[AN1-F7] MechRig:', err); return null; }) : null,
    ]);
    if (this.removed) return; // left the world (or the spawn was dropped) while loading
    // the animator first: the V2 visual binds its joints to the animator's rig when it is built
    this.animator = rigLib ? new MechAnimatorV2(this, rigLib) : null;
    if (this.destroyed) this.animator?.die();
    this.procVisual = new ProcMechVisual(this); // [V2R-W1] sync() loads whatever the current parts still miss itself
    this.procVisual.sync();
    if (this.destroyed) this.procVisual.setCharred(true);
    this.#updateCrewLook();
  }

  /**
   * [OL1-W3] Simulation body from data, synchronous (needs loadStats() resolved): parts (MechPart, data/mechSim.json),
   * mount chain legs → waist → torso → shoulders → arms, radius / aim height / collision circles, stats. No GLB, no
   * display – the headless path (load() calls it first). Idempotent.
   * @returns {this}
   */
  assemble() {
    if (this.assembled) return this;
    this.assembled = true;
    this.stance ??= getStats().rules.combat.defaultStance;
    this.behaviour ??= getStats().rules.combat.defaultBehaviour;
    const created = {};
    for (const key of ['legs', 'torso', ...ARM_SLOTS.filter((s) => this.loadout[s])]) {
      const stats = partStats(this.loadout[key], key, this.race, this.team);
      created[key] = new MechPart(key, stats, this.hpOverride[key] ?? stats.hp);
      syncPickProxy(created[key]); // [OL1-W4]
      this.#paint(created[key]);
    }
    const { legs, torso } = created;
    for (const part of [legs, torso]) { part.mech = this; this.parts[part.key] = part; }
    this.add(legs.object);
    this.#mountTorso(torso);
    for (const slot of ARM_SLOTS) if (created[slot]) this.#mountToSlot(created[slot], slot);
    this.#placeOnGround();
    this.#createRings();
    this.#refreshStats();
    return this;
  }

  // ---------- stav ----------

  get alive() { return !this.destroyed; }
  get armCount() { return ARM_SLOTS.filter((s) => this.parts[s]).length; }
  /** Arm slots a picked-up arm can go to: empty ones and ones with a broken (0 HP) arm, which it replaces */
  get freeArmSlots() { return ARM_SLOTS.filter((s) => !this.parts[s]?.alive); }
  /** Arm slots with a broken arm still mounted (0 HP: no weapons, may fall off when hit again) */
  get brokenArmSlots() { return ARM_SLOTS.filter((s) => this.parts[s] && !this.parts[s].alive); }
  /** Crew evasion bonus + [AB1-W1] 'evasion' abilities of live parts (Lightbending) – always, attacking or moving */
  get evasion() { return (this.stats?.evasion ?? 0) + this.evasionBonus; }

  /**
   * [A16] Chance that a shot hitting this mech is sent back (Combat.deflectShot): every live part with a 'deflect'
   * ability adds its `chance` as 1 − Π(1 − chance), capped at rules.combat.deflect.maxChance. Only while the mech is
   * powered (active crew, not stunned). `beam` = instant energy hit (laser, [AB1-W1] Combat.isBeam – bullets are not
   * beams): only abilities with `beams: true` count.
   * Reads the parts' own stats (research applied), so a broken arm deflects nothing. No allocation.
   */
  deflectChance(beam = false) {
    if (!this.active || this.status?.disabled) return 0;
    let pass = 1;
    for (let i = 0; i < WEAPON_SLOTS.length; i++) {
      const part = this.parts[WEAPON_SLOTS[i]];
      if (!part?.alive) continue;
      const list = part.stats.abilities;
      for (let k = 0; k < list.length; k++) {
        const a = list[k];
        if (a.type === 'deflect' && (!beam || a.beams) && a.chance > 0) pass *= 1 - a.chance;
      }
    }
    if (pass >= 1) return 0;
    return Math.min(1 - pass, getStats().rules.combat.deflect?.maxChance ?? 1);
  }

  /** Mech obeys orders only with a crew on board (after the boarding delay) and not while being repaired */
  get active() { return !this.destroyed && this.crew !== null && this.boardTimer <= 0 && !this.repairing; }
  /** Some mounted part can be repaired (below max HP, or a broken arm) – missing parts do not count */
  get damaged() { return Object.values(this.parts).some((p) => p.repairable); }
  /** Field repair can start: crewed, active and damaged */
  get canRepair() { return this.active && this.damaged; }
  /**
   * Repair speed as a share of each part's max HP per second:
   * rules.repair.fieldRate × (1 + crew repairSpeed bonus) × repairFactor
   */
  get repairRate() {
    return teamRule(this.team, 'repair.fieldRate') * (1 + (this.crew?.bonuses.repairSpeed ?? 0)) * this.repairFactor;
  }
  /** A crew may board; not for reboardDelay seconds after a crew bailed out (it must not run straight back in) */
  get canBoard() { return !this.destroyed && this.crew === null && !this.bay && this.reboardBlock <= 0; }

  /**
   * [P2711-W1] This crew may board now: the seat is free, the crew is own or captures (Crew.mayCapture: an enemy, rule
   * rules.crew.capture.enabled). explicit = a command (player's order) – the reboardDelay after a bail-out is ignored.
   */
  canBoardBy(crew, explicit = false) {
    if (this.destroyed || this.crew !== null || this.bay || (!explicit && this.reboardBlock > 0)) return false;
    return crew.team === this.team || mayCapture(crew, this, explicit);
  }

  /** [P2711-W1] Team whose colours the mech wears (the owner's, or the original owner's after a capture) */
  get paintTeam() { return this.colorTeam ?? this.team; }

  /** HP share of the part closest to destroying the mech (torso or legs at 0 HP = destroyed; arms do not count) */
  get criticalHpFraction() {
    const torso = this.parts.torso;
    const legs = this.parts.legs;
    const a = torso && torso.maxHp > 0 ? torso.hp / torso.maxHp : 1;
    const b = legs && legs.maxHp > 0 ? legs.hp / legs.maxHp : 1;
    return Math.min(a, b);
  }

  /**
   * Morale: HP share of torso / legs below which this crew bails out (rules.crew.morale): bailHpFraction lowered by
   * the rank's `morale` bonus × moraleScale; 0 = this crew stays until the mech is destroyed.
   */
  #bailThreshold(crew) {
    const m = getStats().rules.crew.morale;
    return m ? Math.max(0, m.bailHpFraction - (crew.bonuses.morale ?? 0) * m.moraleScale) : 0;
  }
  /** Serviced in an assembly bay: hidden, cannot be selected, targeted or collided with */
  get inside() { return this.bay !== null; }

  /** Všechny meshe robota – pro Raycaster */
  get pickables() {
    return this.destroyed || this.bay ? [] : Object.values(this.parts).flatMap((p) => p.meshes);
  }

  /**
   * Weapons of all mounted parts (arms first), each { def, stats, part, cooldown }
   * def = part data, stats = def with crew experience applied. A broken arm (0 HP, still mounted) has none.
   */
  get weapons() {
    // [PERF1] cached: rebuilt (a new array – callers may still loop over the old one) only when a slot's part, its
    // `alive` or its weapon list changed. Read-only for callers.
    const sig = this.#weaponSig;
    let same = this.#weaponList !== null;
    for (let i = 0; i < WEAPON_SLOTS.length; i++) {
      const p = this.parts[WEAPON_SLOTS[i]] ?? null;
      const ws = p?.alive ? p.weapons : NO_WEAPONS;
      if (sig[i * 2] !== p || sig[i * 2 + 1] !== ws) { same = false; sig[i * 2] = p; sig[i * 2 + 1] = ws; }
    }
    if (!same) this.#weaponList = WEAPON_SLOTS.flatMap((s) => (this.parts[s]?.alive ? this.parts[s].weapons : NO_WEAPONS));
    return this.#weaponList;
  }

  #weaponList = null; // [PERF1] cache of the weapons getter
  #weaponSig = new Array(WEAPON_SLOTS.length * 2).fill(undefined);

  /** Has both melee and ranged weapons – only then the stance choice matters */
  get hasMixedWeapons() {
    const ws = this.weapons;
    return ws.some((w) => w.def.class === 'melee') && ws.some((w) => w.def.class !== 'melee');
  }

  setSelected(on) {
    if (this.selectionRing) this.selectionRing.visible = on && !this.destroyed;
  }

  // ---------- crew ----------

  /**
   * Crew gets in; the mech becomes active after rules.crew.boardTime (shorter for experienced crews).
   * [P2711-W1] explicit = the crew boards on a command (canBoardBy); an enemy crew captures the mech first.
   */
  boardCrew(crew, explicit = false) {
    if (!this.canBoardBy(crew, explicit)) return false;
    if (crew.team !== this.team) this.#capture(crew.team);
    this.crew = crew;
    this.boardTimer = teamRule(this.team, 'crew.boardTime') / (1 + (crew.bonuses.boardSpeed ?? 0));
    // A crew boarding an already damaged mech tolerates only further damage: it does not bail out at once
    const threshold = this.#bailThreshold(crew);
    this.bailFloor = threshold > 0
      ? Math.max(0, Math.min(threshold, this.criticalHpFraction - getStats().rules.crew.morale.rearmMargin)) : 0;
    crew.enter(this);
    this.#refreshStats();
    this.#updateCrewLook();
    return true;
  }

  /**
   * [P2711-W1] An enemy crew takes the crewless mech over: from now on it belongs to `team` (selection, fog, AI, statistics
   * and victory read mech.team), with that team's research on its parts – but it keeps the colours it had (colorTeam).
   * Orders and queue are dropped; attack orders of the new side on it end (it is theirs now).
   */
  #capture(team) {
    this.colorTeam ??= this.team;
    this.team = team;
    this.order = null;
    clearQueue(this);
    this.reboardBlock = 0;
    for (const part of Object.values(this.parts)) part.setStats(partStats(part.stats.key, part.key, this.race, team));
    for (const u of this.world?.units ?? []) {
      // [P2711][UPR2-W4] attacks that are no longer against an enemy end (new side, and allies of the new owner); guard /
      // repair / other orders of any team except the new owner on this mech end too (old owner, now enemy or ally)
      const o = u !== this ? u.order : null;
      if (o?.target !== this) continue;
      if (o.type === 'attack' ? !areEnemies(u, this) : u.team !== team) u.order = null;
    }
    this.#refreshTeamRing();
  }

  /** [P2711-W1] Team ring (display only) after the owner changed: shown for teams other than the local one */
  #refreshTeamRing() {
    if (this.teamRing) {
      this.teamRing.removeFromParent();
      this.teamRing.geometry.dispose();
      this.teamRing.material.dispose();
      this.teamRing = null;
    }
    if (isLocal(this.team) || !this.selectionRing) return;
    const r = this.selectionRing.geometry.parameters.outerRadius;
    const t = RINGS.mechTeamRing;
    this.teamRing = this.#ring(r - t.inset - t.width, r - t.inset, TEAMS[this.team].color, t.opacity);
  }

  /** Crew gets out next to the mech; the mech stops and becomes inactive */
  ejectCrew() {
    const crew = this.crew;
    if (!crew) return null;
    this.stopRepair(); // repair needs the crew
    this.crew = null;
    this.boardTimer = 0;
    this.order = null;
    this.speed = 0;
    // Step out to the mech's left side
    const side = new THREE.Vector3(1, 0, 0).applyAxisAngle(THREE.Object3D.DEFAULT_UP, this.rotation.y);
    const pos = this.position.clone().addScaledVector(side, getStats().rules.crew.ejectDistance);
    crew.exit(pos, this.rotation.y);
    this.#refreshStats();
    this.#updateCrewLook();
    return crew;
  }

  /** Per tick: a repair raises the floor back up (never lowers it); below the floor the crew bails out */
  #checkMorale() {
    const threshold = this.#bailThreshold(this.crew);
    if (threshold <= 0) return; // brave enough to stay until the mech is destroyed
    const critical = this.criticalHpFraction;
    const margin = getStats().rules.crew.morale.rearmMargin;
    this.bailFloor = Math.min(threshold, Math.max(this.bailFloor, critical - margin)); // a rank-up lowers the threshold
    if (critical < this.bailFloor) this.#bailOut();
  }

  /** Morale broke: the crew leaves the heavily damaged mech and runs like after a destruction; the mech stays empty */
  #bailOut() {
    const killer = this.lastAttacker;
    const crew = this.ejectCrew();
    this.reboardBlock = getStats().rules.crew.morale.reboardDelay;
    crew?.flee(isTargetable(killer) ? [killer] : [], this.position, { evacuate: true });
  }

  /** Drops a mounted arm on the ground as a wreck (it keeps its HP and can be picked up again) */
  dropArm(slot) {
    if (!this.active || !this.parts[slot]) return null;
    return this.detachArm(slot, false, null); // the player's own choice: no "part lost" alert, always leaves a wreck
  }

  /** Called by Crew when its rank changes – experience bonuses apply immediately */
  onCrewRankChanged() { this.#refreshStats(); }

  // ---------- poškození ----------

  /** Volá MechPart po každém zásahu */
  onPartDamaged(part, source, dealt = 0) {
    if (this.destroyed) return;
    if (dealt > 0) this.crew?.markCombat(); // [P2711-W1] a crew in a mech under fire is in combat (no healing right after)
    // An arm at 0 HP stays mounted, broken (no weapons – see weapons); only later hits may tear it off (Combat)
    if (!part.alive && !part.isArm) { this.destroy(); return; } // trup nebo nohy na 0 HP
    // Hit reaction (the mech staggers) only for heavy hits, now and then, and never while walking, attacking
    // or from damage without a direction (burning) – frequent reactions made the mech look stuck
    const heavy = dealt >= part.maxHp * MECH.hitReactMinDamage;
    if (source && heavy && this.hitReactTimer <= 0 && this.attackLock <= 0 && this.speed <= 0
      && this.world && this.world.rng.next() < MECH.hitReactChance) { // seeded: the stagger delays the mech's next moves
      this.hitReactTimer = MECH.hitReactCooldown;
      this.animator?.hit(this.#hitDirection(source));
    }
  }

  /**
   * Odpojí ruku ze slotu a pustí ji na zem jako vrak.
   * [UPR2-W4] wreckChance = chance that the arm leaves a wreck (World.rollWreck: damped by the number of wrecks on the map);
   * without a wreck the arm still comes off the mech and simply disappears. null = no roll (the player's own drop).
   */
  detachArm(slot, alert = true, wreckChance = 1) {
    const part = this.parts[slot];
    if (!part) return null;
    delete this.parts[slot];
    play('armDropped', { position: this.position });
    let wreck = null;
    if (this.world && (wreckChance === null || this.world.rollWreck(wreckChance))) wreck = this.world.spawnWreck(part, this);
    else discardPart(part); // [UPR2-W4] no wreck: the part's own materials are released
    this.#refreshStats(); // lighter mech = faster, one weapon less
    if (!this.destroyed) this.#rebuildAnimation();
    // [N7] UI notice only (HUD alert, badge, minimap marker): reads nothing back, changes nothing in the simulation.
    // Not for the player's own drop (dropArm) and not when the whole mech blows up (destroy).
    if (alert && !this.destroyed && typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(PING.partLostEvent, { detail: { mech: this, slot, wreck } }));
    }
    return wreck;
  }

  /** Zničení robota: ruce s HP odpadnou jako vraky, zbytek zčerná, padne a zapadne */
  destroy() {
    if (this.destroyed) return;
    this.stopRepair();
    this.destroyed = true;
    this.hopping = false; // [R2] the wreck sinks from where it is
    this.charging = false; // [A16]
    play('mechDestroyed', { position: this.position });
    this.order = null;
    this.setSelected(false);
    // [R9] burns first, explodes after the fall (data/explosions.json). [AB1-W3] a hover mech falls with its own clip
    // (hover_death): the animator starts the burning when the clip lands (MechAnimatorV2.scheduleDeathFx below); without an
    // animator (headless) or a delay it starts now. Effects.unitDeath is visual only – the simulation does not depend on it.
    const deathAnim = this.animator;
    const landDelay = deathAnim?.scheduleDeathFx ? deathAnim.deathLandTime ?? 0 : 0;
    if (!(landDelay > 0)) this.world?.effects.unitDeath(this);
    if (this.teamRing) this.teamRing.visible = false;
    if (getStats().rules.crew.ejectOnDestroy) {
      // Survivors jump out and run from the enemies their team knows about (and the killer), then walk to their HQ
      // ([N8] evacuate; any player order takes over). Without an HQ they run from the wreck as before.
      const killer = this.lastAttacker;
      this.ejectCrew()?.flee(isTargetable(killer) ? [killer] : [], this.position, { evacuate: true });
    } else {
      this.crew = null; // crew dies with the mech
    }
    // [UPR2-W4] an arm that still has HP flies off only with a chance (rules.combat.armDetachOnDeathChance, seeded) and
    // leaves a wreck only if the wreck damping lets it; a broken arm (0 HP) stays on the hulk
    const armChance = getStats().rules.combat.armDetachOnDeathChance ?? 1;
    for (const slot of ARM_SLOTS) {
      const arm = this.parts[slot];
      if (arm?.alive && (!this.world || this.world.rng.next() < armChance)) this.detachArm(slot);
    }
    this.#throwOffSalvage();
    for (const part of Object.values(this.parts)) part.setCharred(true);
    this.procVisual?.setCharred(true); // [proc-robot] hides the slots that flew off, darkens the whole robot
    if (!Object.keys(this.parts).length) { // everything flew off
      if (landDelay > 0) this.world?.effects.unitDeath(this); // [AB1-W3] nothing left to fall: burn / explode now
      this.removed = true;
      this.animator?.dispose(); // [AN1-F7] V2 animator: rig clone out of the mech
      return;
    }
    this.animator?.rebuild();
    this.animator?.die();
    if (landDelay > 0) deathAnim.scheduleDeathFx(landDelay); // [AB1-W3]
    this.sinkTimer = MECH.hulkSinkDelay;
  }

  /**
   * Destroyed mech: each intact legs / torso may be thrown off as loot (rules.salvageDrop chance).
   * The part that was shot to 0 HP never drops. If the legs fly off but the torso stays, the torso
   * cannot hang in the air – it falls down as charred, non-salvageable debris.
   */
  #throwOffSalvage() {
    if (!this.world) return;
    const chance = getStats().rules.salvageDrop ?? {};
    // The killer's research (e.g. better salvage) decides how often parts survive
    const killerTeam = this.lastAttacker?.team ?? null;
    const dropChance = (k) => (killerTeam === null ? chance[k] : teamRule(killerTeam, `salvageDrop.${k}`)) ?? 0;
    const rng = this.world.rng; // seeded – which loot survives is simulation state
    // [UPR2-W4] the loot chance is damped by the number of wrecks on the map (World.rollWreck)
    const drop = ['torso', 'legs'].filter((k) => this.parts[k]?.alive && this.world.rollWreck(dropChance(k)));
    if (drop.includes('legs') && this.parts.torso && !drop.includes('torso')) {
      const torso = this.parts.torso;
      delete this.parts.torso;
      this.world.spawnSalvage(torso, this, { salvageable: false });
    }
    const left = chance.remainingHp ?? { min: 1, max: 1 };
    for (const key of drop) {
      const part = this.parts[key];
      delete this.parts[key];
      // The explosion leaves the thrown-off part badly damaged – on the edge of breaking
      const fraction = rng.range(left.min, left.max);
      part.hp = Math.max(1, Math.min(part.hp, Math.round(part.maxHp * fraction)));
      this.world.spawnSalvage(part, this);
    }
  }

  // ---------- rozkazy ----------

  moveTo(point) {
    if (!this.active) return false;
    this.order = { type: 'move', target: point.clone() };
    return true;
  }

  /** Attack order: walk into range (per stance), then fight until the target is gone */
  attackUnit(target) {
    if (!this.active || !isTargetable(target) || !areEnemies(this, target) || this.weapons.length === 0) return false;
    this.order = { type: 'attack', target, lastKnown: target.position.clone() };
    return true;
  }

  /** Can this mech's side see the unit (fog of war)? */
  #canSee(unit) { return this.world.canSee(this, unit); }

  /** Attack-move: walk to a point and fight every enemy met on the way, then carry on */
  attackMoveTo(point) {
    if (!this.active) return false;
    this.order = { type: 'attackMove', target: point.clone() };
    return true;
  }

  /**
   * Guard a friendly unit (follow it, fight enemies that come near it) or a point (hold it).
   * @param {THREE.Vector3|object} target  point, or an own mech / crew
   */
  guard(target) {
    if (!this.active || !target || target === this) return false;
    this.order = target.isVector3 ? { type: 'guard', point: target.clone() } : { type: 'guard', unit: target };
    return true;
  }

  /** Patrol between the current position and a point, fighting enemies met on the way */
  patrol(point) {
    if (!this.active) return false;
    this.order = { type: 'patrol', points: [this.position.clone(), point.clone()], index: 1 };
    return true;
  }

  /** Rozkaz dojít k vraku ruky a namontovat ho */
  collect(wreck) {
    // Only arms can be mounted in the field (legs / torso salvage goes to the assembly building later)
    if (!this.active || !wreck.part?.isArm || !wreck.available || this.freeArmSlots.length === 0) return false;
    this.order = { type: 'collect', wreck };
    return true;
  }

  /** Drive into an own assembly bay for service (Repair.js): the crew steps out at the gate, the mech goes in */
  enterBay(bay) {
    if (!this.active || !isServiceBay(bay, this.team)) return false;
    this.order = { type: 'enterBay', bay };
    return true;
  }

  setStance(stance) { this.stance = stance; }

  /**
   * Behaviour of the mech when it has no explicit order (BEHAVIOUR.mechModes). An automatic fight the old
   * mode started (not one inside attack-move / patrol / guard) is dropped, so the new mode applies at once.
   * @returns {boolean} false for an unknown mode
   */
  setBehaviour(mode) {
    if (!BEHAVIOUR.mechModes.includes(mode)) return false;
    this.behaviour = mode;
    const o = this.order;
    if (o?.type === 'attack' && o.auto && !o.resume) this.order = o.home ? this.#returnHome(o.home) : null;
    return true;
  }

  // ---------- field repair ----------

  /**
   * Starts a field repair: the mech stops, powers down (inactive, ignores orders) and slowly restores the HP
   * of its mounted parts; missing parts are not replaced. Ends by itself when fully repaired, or by
   * stopRepair() / ejecting the crew.
   * @param {object} [opts] { factor } – speed multiplier (a repair building passes rules.repair.buildingFactor)
   *                        { external } – repaired by vehicles (Repair.js heals it, also without a crew); replaces
   *                        a running crew repair, ends when no vehicle repairs the mech any more
   * @returns {boolean} false when the mech cannot be repaired now (no crew, boarding, undamaged…)
   */
  startRepair({ factor = 1, external = false } = {}) {
    if (external) {
      if (this.destroyed || this.bay || !this.damaged || (this.repairing && this.repairExternal)) return false;
      this.stopRepair();
    } else if (!this.canRepair) {
      return false;
    }
    this.repairing = true;
    this.repairExternal = external;
    this.repairFactor = factor;
    this.order = null;
    this.speed = 0;
    this.#repairFx = this.world?.effects.attach(VFX.repairIndicator, this) ?? null;
    this.#updateCrewLook();
    return true;
  }

  /** Interrupts a running repair (HP restored so far stay); returns false when no repair was running */
  stopRepair() {
    if (!this.repairing) return false;
    this.repairing = false;
    this.repairExternal = false;
    this.repairFactor = 1;
    this.#repairFx?.dispose();
    this.#repairFx = null;
    this.#updateCrewLook();
    return true;
  }

  #repairFx = null;

  #repair(dt) {
    if (this.repairExternal) { // healed by the repairing vehicles
      if (!this.damaged || !activeRepairers(this).length) this.stopRepair();
      return;
    }
    const amount = this.repairRate * dt;
    for (const part of Object.values(this.parts)) part.heal(part.maxHp * amount); // heal() checks repairable (broken arm too)
    if (!this.damaged) this.stopRepair();
  }

  /**
   * Replaces the part in a slot with a new one from a part key (full HP), or with nothing (key null, arms only) – service
   * in an assembly bay (Repair.js). Legs / torso keep everything mounted on them.
   * [OL1-W3] Synchronous from data (no model load, no World.deferLoad): the swap and `onDone` happen right now, inside the
   * calling simulation step – the same tick on every client. The promise only reports the result (and an error).
   * @param {(old: MechPart|null) => void} [onDone]  called synchronously right after the swap
   * @returns {Promise<MechPart|null>} the removed part (detached, not a wreck), or null when the slot was empty
   *   or held a broken (0 HP) arm, which is scrapped
   */
  replacePart(slot, key, onDone = null) {
    try {
      const old = this.#swapPart(slot, key);
      onDone?.(old);
      return Promise.resolve(old);
    } catch (err) {
      return Promise.reject(err);
    }
  }

  #swapPart(slot, key) {
    if (this.destroyed) return null;
    const old = this.parts[slot] ?? null;
    // A broken arm (0 HP) is scrap: it is removed but not handed back (Repair would return it to the part stock)
    const returned = old?.alive ? old : null;
    const part = key ? new MechPart(slot, partStats(key, slot, this.race, this.team)) : null;
    if (part) { syncPickProxy(part); this.#paint(part); } // [OL1-W4]
    if (old) { old.object.removeFromParent(); old.mech = null; delete this.parts[slot]; }
    if (ARM_SLOTS.includes(slot)) {
      if (part) this.#mountToSlot(part, slot);
    } else if (slot === 'torso') {
      const arms = ARM_SLOTS.map((s) => this.parts[s]).filter(Boolean);
      for (const arm of arms) arm.object.removeFromParent();
      part.mech = this;
      this.parts.torso = part;
      this.#mountTorso(part);
      for (const arm of arms) this.#mountToSlot(arm, arm.slot);
    } else { // legs: the torso moves onto the new legs' waist
      const torso = this.parts.torso;
      torso.object.removeFromParent();
      part.mech = this;
      this.parts.legs = part;
      this.add(part.object);
      this.#mountTorso(torso);
      this.#placeOnGround();
    }
    if (!ARM_SLOTS.includes(slot)) { // body size changed: new footprint, aim height and rings
      for (const ring of [this.selectionRing, this.teamRing]) {
        if (!ring) continue;
        ring.removeFromParent();
        ring.geometry.dispose(); // [OL1-W3] the old rings were left undisposed
        ring.material.dispose();
      }
      this.teamRing = null;
      this.#createRings();
    }
    this.#refreshStats();
    this.#rebuildAnimation();
    this.#updateCrewLook();
    return returned;
  }

  /**
   * Re-applies the current team colours (after a team's colour changed). A captured part (picked up in the field)
   * keeps the colour of the team that painted it until the mech uses an assembly bay (#paintInBay).
   */
  refreshTeamColor() {
    for (const part of Object.values(this.parts)) this.#paint(part, part.paintTeam ?? this.paintTeam);
    this.procModel?.setTeamColor(TEAMS[this.paintTeam].color); // [proc-robot] whole robot in the owner's colour ([P2711-W1] the original owner's after a capture)
    this.teamRing?.material.color.set(TEAMS[this.team].color); // the ring always shows who owns it now
  }

  // Paints a part in a team's colour (default this mech's paintTeam; no-op when it already has it). The model never changes.
  #paint(part, team = this.paintTeam) {
    const color = TEAMS[team]?.color ?? TEAMS[this.paintTeam].color;
    part.paintTeam = team;
    if (part.teamColor === color) return;
    applyTeamColor(part.object, color);
    part.teamColor = color;
  }

  #bayPainted = false;

  // [N1] Using an assembly bay (service, repair, swap) repaints every mounted part in the owner's colour – once per visit
  #paintInBay() {
    if (this.#bayPainted) return;
    this.#bayPainted = true;
    for (const slot of WEAPON_SLOTS) if (this.parts[slot]) this.#paint(this.parts[slot]);
  }

  update(dt) {
    drapeRing(this.selectionRing, this); // [C6-ring] rings follow the terrain
    drapeRing(this.teamRing, this);
    this.animator?.update(dt);
    // [OL1-W3] display (was ProcRobotAnimator.update): console switch steelMen.mechV2, V2 visual tick (batcher, shield)
    this.procVisual?.pollSwitch();
    this.procVisual?.tick(dt);
    this.attackFx?.update(dt); // [OL1-W4] muzzle flashes
    this.procModel?.setCloaked?.(this.cloaked && !this.destroyed ? 1 : 0); // [A9] Camo torso look (visual only, idempotent; enemies: FogOfWar hides)
    if (this.inFlight) this.#updateFlight(dt); // [R2] a flight always ends with a landing (even a wreck lands first)
    this.flightCooldown = Math.max(0, this.flightCooldown - dt);
    this.chargeCooldown = Math.max(0, this.chargeCooldown - dt); // [A16]
    this.faceTimer = Math.max(0, this.faceTimer - dt); // [AB1-W3]
    if (this.faceTarget !== null && (this.destroyed || !isTargetable(this.faceTarget))) this.faceTarget = null; // do not keep the dead
    this.reboardBlock = Math.max(0, this.reboardBlock - dt);
    if (this.destroyed) { if (!this.inFlight) this.#sink(dt); return; }
    if (this.bay) { this.#paintInBay(); this.speed = 0; this.animator?.setMoving(false); updateService(this, dt); return; } // in an assembly bay (Repair.js)
    this.#bayPainted = false;
    if (this.boardTimer > 0) this.boardTimer -= dt;
    // [P2711-W1] the look follows `active` whoever changed it (a bay crew boards instantly: Production zeroes boardTimer)
    if (this.#crewLook !== this.active) this.#updateCrewLook();
    this.attackLock = Math.max(0, this.attackLock - dt);
    this.holdTimer = Math.max(0, this.holdTimer - dt);
    this.hitReactTimer = Math.max(0, this.hitReactTimer - dt);
    if (this.reactorAbility) tickReactor(this, dt); // [NM2] heat while fighting
    // [NM2] command aura / reactor: weapons recharge faster (× 1 without them: the same dt as before)
    const weaponDt = dt * attackSpeedMul(this);
    for (const part of Object.values(this.parts)) part.updateWeapons(weaponDt);
    if (this.repairing) this.#repair(dt);
    else if (this.crew) this.#checkMorale();
    if (this.inFlight) return; // [R2] in the air: new orders wait for the landing
    if (!this.active) { this.speed = 0; this.#endHop(); this.charging = false; this.animator?.setMoving(false); return; }
    // Stunned or being thrown back (StatusEffects): no moving, turning or new attacks
    if (this.status?.disabled || this.status?.knockedBack) { this.speed = 0; this.#endHop(); this.charging = false; this.animator?.setMoving(false); return; }

    advanceQueue(this); // orders given with Shift (OrderQueue.js)
    this.#updateTarget();
    const moving = this.#move(dt);
    if (!moving) { this.speed = 0; this.#endHop(); this.charging = false; } // [R2] a stopped hop lands at once (no hanging in the air)
    this.#fire(moving);
    this.animator?.setMoving(moving && this.holdTimer <= 0);
    // Minimum rate keeps the legs moving while the mech turns on the spot
    if (moving) this.animator?.setWalkRate(Math.max(MECH.minWalkAnimRate, this.speed / this.moveAnimRef));
  }

  // ---------- combat ----------

  /**
   * Drops lost targets; attack-move / patrol / guard engage enemies they meet and resume afterwards
   * (whatever the behaviour – explicit orders win); idle mechs react by their behaviour (#idleReaction).
   */
  #updateTarget() {
    if (orderExpired(this)) this.order = null;
    const o = this.order;
    if (o?.type === 'attack' && isTargetable(o.target)) {
      if (this.#canSee(o.target)) o.lastKnown = (o.lastKnown ?? new THREE.Vector3()).copy(o.target.position);
      else {
        // The target vanished into the fog: walk to where it was last seen (attack-move carries on to its goal),
        // then the behaviour / stance applies as for any idle mech
        this.order = lostTargetOrder(this, o);
      }
    } else if (o?.type === 'attack' && this.#targetLost(o)) {
      this.order = o.resume ? this.#resume(o.resume) : o.home ? this.#returnHome(o.home) : null;
    }
    if (this.order?.type === 'guard' && !this.#guardValid(this.order)) this.order = null;
    retargetAuto(this);
    // [P2711-W1] an automatic attack on a mech whose crew left ends when the team ignores crewless mechs (player option)
    const a = this.order;
    if (a?.type === 'attack' && a.auto && ignoredAutoTarget(this.world, this.team, a.target)) {
      this.order = a.resume ? this.#resume(a.resume) : a.home ? this.#returnHome(a.home) : null;
    }
    const cur = this.order;
    if (cur && ORDERS.engaging.includes(cur.type)) {
      const enemy = this.weapons.length ? this.#scan(cur) : null;
      if (enemy) this.order = { type: 'attack', target: enemy, auto: true, resume: cur, guard: cur.type === 'guard' ? cur : null };
    } else if (this.weapons.length && (!cur || (cur.type === 'move' && cur.home))) {
      this.#idleReaction(cur);
    }
    this.lastAttacker = null;
  }

  /**
   * What a mech without an explicit order does (behaviour):
   *  aggressive – attacks the nearest enemy in sight (rules.combat.autoAcquire), or whoever shot at it;
   *  defensive  – attacks only whoever shot at it, remembering where it stood (home) to walk back there;
   *               while walking back it turns on a new attacker again;
   *  passive    – nothing.
   * @param {object|null} cur  null, or the walk back home of a defensive fight
   */
  #idleReaction(cur) {
    const attacker = isTargetable(this.lastAttacker) && areEnemies(this, this.lastAttacker) && this.#canSee(this.lastAttacker)
      ? this.lastAttacker : null;
    if (this.behaviour === 'aggressive') {
      if (!cur && getStats().rules.combat.autoAcquire && (attacker || scanDue(this))) { // [PERF1] look around every few ticks
        const enemy = pickTarget(this, acquireRange(this)); // [K5] STORM
        if (enemy) this.order = { type: 'attack', target: enemy, auto: true };
        // Fight back against whoever shot at us, even from beyond sight range
        else if (attacker) this.order = { type: 'attack', target: attacker };
      }
    } else if (this.behaviour === 'defensive' && attacker) {
      this.order = { type: 'attack', target: attacker, auto: true, home: cur?.home ?? this.position.clone() };
    }
    fogReaction(this); // [R1] hit from the fog (docs/notes/r1-combat.md)
  }

  // Plain move to the last seen position of a target lost in the fog (null when it is never known)
  #walkToLastKnown(o) {
    return o.lastKnown ? { type: 'move', target: o.lastKnown.clone() } : null;
  }

  // Defensive fight over: walk back to the spot where the mech was attacked
  #returnHome(home) { return { type: 'move', target: home, home }; }

  /**
   * Targets of opportunity (weapons that fire on the move at whatever is in range): an aggressive mech
   * always; otherwise only while carrying out an explicit fight or defending itself.
   */
  #firesAtWill() {
    if (this.behaviour === 'aggressive') return true;
    const o = this.order;
    if (!o) return false;
    if (ORDERS.engaging.includes(o.type)) return true;
    return o.type === 'attack' && (!o.auto || !!o.resume || !!o.home);
  }

  // Target dead / hidden, or chased too far (from the guarded spot while guarding, from home while
  // defending, from us otherwise)
  #targetLost(o) {
    if (!isTargetable(o.target)) return true;
    if (o.guard) return distXZ(this.#guardAnchor(o.guard), o.target.position) > ORDERS.guardChaseRadius;
    if (o.home) return distXZ(o.home, o.target.position) > BEHAVIOUR.defensiveChaseRadius;
    return o.auto && edgeDistance(this, o.target) > this.stats.sightRange * MECH.autoChaseLeash;
  }

  // Enemy to engage during attack-move / patrol (in sight) or guard (near the guarded unit / point)
  #scan(o) {
    // [PERF1] look around every few ticks (TARGET_SCAN); a hit on us / the guarded unit is answered at once
    if (!scanDue(this) && !this.lastAttacker && !o.unit?.lastAttacker) return null;
    if (o.type === 'guard') {
      const anchor = this.#guardAnchor(o);
      const near = pickTarget({ position: anchor, team: this.team }, ORDERS.guardRadius, undefined, this.world);
      if (near) return near;
      // Whoever shoots at us or at the guarded unit, as long as they are not too far from it
      return [this.lastAttacker, o.unit?.lastAttacker]
        .find((u) => isTargetable(u) && this.#canSee(u) && distXZ(anchor, u.position) <= ORDERS.guardChaseRadius) ?? null;
    }
    const attacker = isTargetable(this.lastAttacker) && this.#canSee(this.lastAttacker) ? this.lastAttacker : null;
    return pickTarget(this, acquireRange(this)) ?? attacker; // [K5] STORM
  }

  #guardAnchor(o) { return o.unit ? o.unit.position : o.point; }

  // Guarded crew got into a mech -> guard the mech; guarded unit gone -> order ends
  #guardValid(o) {
    if (o.point) return true;
    if (o.unit.inside && o.unit.mech) o.unit = o.unit.mech; // crew boarded (a mech in a bay stays guarded)
    return !o.unit.destroyed && !o.unit.removed;
  }

  // An interrupted order continues: plan the path again from where the fight left us
  #resume(order) {
    order.nav = null;
    order.best = undefined;
    order.stuck = 0;
    return order;
  }

  /**
   * Fires one ready weapon (round robin). Weapons shoot only forward (fireArc).
   * stopsToFire weapons halt the mech for the attack and never interrupt a move order;
   * other weapons fire on the move (e.g. a gun while charging into melee).
   */
  #fire(moving) {
    if (this.attackLock > 0) return;
    const ready = this.weapons.filter((w) => w.cooldown <= 0 && w.stats);
    if (!ready.length) return;
    const primary = this.order?.type === 'attack' ? this.order.target : null;
    const moveOrder = ['move', 'collect', 'enterBay'].includes(this.order?.type);

    for (let k = 0; k < ready.length; k++) {
      const w = ready[(this.#weaponIndex + k) % ready.length];
      const s = w.stats;
      if (moveOrder && s.stopsToFire) continue;
      let target = primary && canFireAt(this, s, primary) ? primary : null;
      // Targets of opportunity only for weapons that do not stop the mech
      // [PERF1] the opportunity scan every TARGET_SCAN.opportunityEveryTicks (a ready weapon used to scan every tick)
      if (!target && !s.stopsToFire && this.#firesAtWill() && scanDue(this, TARGET_SCAN.opportunityEveryTicks)) {
        target = pickTarget(this, s.range, (u) => canFireAt(this, s, u));
      }
      if (!target) continue;
      this.#weaponIndex += k + 1;
      this.#fireWeapon(w, target, moving);
      return;
    }
  }

  #fireWeapon(weapon, target, moving) {
    const s = weapon.stats;
    this.attackLock = s.attackTime;
    weapon.cooldown = s.attackTime + s.cooldown;
    if (this.stats.mobility.strafe) { this.faceTarget = target; this.faceTimer = ABILITIES.strafe.faceHoldTime; } // [AB1-W3]
    if (s.stopsToFire) { this.holdTimer = s.attackTime; this.speed = 0; }
    // Body attack animation only when standing – shooting on the move keeps the walk cycle.
    // [AN1-F1] display only: the returned clip name goes to the visual attack FX, never into the simulation
    // [AN1-HT] melee attack variant: deterministic per-weapon counter (runtime weapon state next to cooldown), advances
    // on every melee blow; the animator plays exactly this variant. Not saved / hashed: saves are replays, the
    // stateHash keeps no weapon state (its effect shows in HP).
    const variant = weapon.meleeVariant ?? 0;
    if (s.class === 'melee') weapon.meleeVariant = variant + 1;
    if (s.stopsToFire || !moving) {
      // The arm that holds the weapon ([OL1-W3] slot = the robot's own side, ARMS.sides); display only, no animator headless
      const side = ARMS.sides[weapon.part.slot]?.robot ?? null;
      this.animator?.attack(weapon.part.set, side, s.attackTime, variant);
    }
    this.attackFx?.attack(weapon.part, s, s.attackTime, s.burst); // [OL1-W4] display only: muzzle flashes (minimal effect density)
    // [AN1-HT] how a melee blow lands = hit type of this variant (rules.anim.meleeHitTypes, Stats variantHitTypes),
    // else weapon data hitType [AN1-F1]; also when fired on the move
    const vh = s.variantHitTypes;
    const hit = vh?.length ? vh[variant % vh.length] : s.hitType;
    this.world.schedule(s.attackTime * s.hitAt, () => {
      if (weapon.part.mech === this) releaseAttack(this.world, this, weapon, target, { hit }); // arm may be gone by now
    });
  }

  // ---------- interní ----------

  // Vrací true, pokud se robot v tomto snímku pohnul
  #move(dt) {
    const o = this.order;
    if (this.charging && (o?.type !== 'attack' || this.holdTimer > 0)) { // [A16] order changed / firing
      const arrived = o?.type === 'attack' && isTargetable(o.target) && edgeDistance(this, o.target) <= engagementRange(this, this.stance);
      this.#endCharge(arrived ? o.target : null);
    }
    if (!o) return false;
    if (this.holdTimer > 0) { // firing a heavy / melee weapon – stand, keep facing the target
      if (o.type === 'attack') this.#turnTo(o.target.position, dt);
      return false;
    }

    let target;
    let ignore = [];
    if (o.type === 'collect') {
      const wreck = o.wreck;
      if (!wreck.available || this.freeArmSlots.length === 0) { this.order = null; return false; }
      target = wreck.object.position;
      if (this.#distanceXZ(target) <= MECH.pickupRange) {
        if (wreck.landed) { this.#mountWreck(wreck); this.order = null; }
        return false; // vrak ještě padá – počkat na místě
      }
    } else if (o.type === 'attack') {
      const range = engagementRange(this, this.stance);
      if (range === null) { this.order = null; return false; }
      // In range – or already touching the target (collision radii keep us from getting closer)
      const edge = edgeDistance(this, o.target);
      const touching = edge <= this.radius + MOVEMENT.contactSlack;
      // [C7-shot] in range only counts with a free direct line (walls); artillery lobs over
      const lineClear = clearShot(this.world, this, o.target, this.#firesIndirect());
      if ((edge <= range || touching) && lineClear) {
        if (this.charging) this.#endCharge(o.target); // [A16] the charge arrived: impact, then the melee blow (#fire)
        o.approachBest = undefined; // made it – the next approach starts its progress check afresh
        this.#turnTo(o.target.position, dt);
        return false;
      }
      // [A16] attack charge: a straight dash at a ground target in charge range (legs 'charge' ability)
      if (this.charging || this.#canCharge(o.target, edge, range)) return this.#chargeStep(o.target, edge, range, dt);
      // An attack never gives up: when other units block the way, walk to a free spot around the target
      if (this.#approachStuck(o, edgeDistance(this, o.target), dt)) {
        // [C7-shot] no way around the wall: breach it (attack the hostile wall piece in the way, then resume the attack)
        const wall = lineClear ? null : blockingWall(this.world, this, o.target);
        if (wall && areEnemies(this, wall) && isTargetable(wall)) {
          o.approachBest = undefined; // the resumed attack starts its progress check afresh
          this.order = { type: 'attack', target: wall, auto: true, resume: o };
          return false;
        }
        this.#pickApproachSlot(o);
      }
      target = this.#approachPoint(o);
      ignore = [o.target]; // the target itself is never an obstacle on the way to it
    } else if (o.type === 'enterBay') {
      target = approachBay(this, o); // null = got in, waits at the gate, or the bay is gone
      if (!target) return false;
    } else if (o.type === 'guard') {
      const anchor = this.#guardAnchor(o);
      // Stay near the guarded unit (within a tolerance, no need to walk right up to it) / on the guarded spot
      const hold = o.unit ? this.radius + o.unit.radius + ORDERS.guardFollowTolerance : ORDERS.guardHoldDistance;
      if (this.#distanceXZ(anchor) <= hold) { o.nav = null; return false; }
      target = anchor;
      if (o.unit) ignore = [o.unit];
    } else if (o.detour) {
      target = o.detour; // attack-move / patrol stepping aside around units blocking the way
    } else if (o.type === 'patrol') {
      target = o.points[o.index];
    } else {
      target = o.target; // move, attackMove
    }

    // Head for the next waypoint around static obstacles; dist = path length left
    const path = followPath(this, o, target, ignore, dt);
    const dist = path.remaining;
    if (o.detour) {
      if (dist <= ORDERS.detourReach || (o.detourTimer -= dt) <= 0) { o.detour = null; this.#resume(o); return false; }
    } else {
      const arrive = o.arriveDistance ?? (o.home ? BEHAVIOUR.homeArriveDistance : ARRIVE_DISTANCE);
      if (dist <= arrive && (o.type === 'move' || o.type === 'attackMove')) { this.order = null; return false; }
      if (o.type === 'patrol' && dist <= ORDERS.patrolArriveDistance) { this.#nextPatrolPoint(o); return false; }
    }
    const dx = path.point.x - this.position.x;
    const dz = path.point.z - this.position.z;
    const legDist = Math.hypot(dx, dz);
    if (legDist < MOVEMENT.overlapEpsilon) return false;
    // [R2] the path crosses an obstacle here: turn to the landing point, wait for the recharge, fly
    if (path.fly && this.flightAbility) return this.#prepareFlight(o, path.point, legDist, dt);
    // [R2] a rift ahead: hop over it on the run (no stop, no recharge)
    if (path.hop && this.hopAbility && !this.hopping) this.#startHop(path.point);

    const m = this.stats.mobility;
    // [AB1-W3] strafing legs face the fight (attack target / last shot target / an enemy in weapon range), else the way;
    // they move along the path whatever the facing, so turning never holds them up (facing diff 0 for blockedOnTheWay)
    const face = m.strafe ? this.#strafeFacePoint(o) : null;
    const diff = this.#turnTo(face ?? path.point, dt);
    const moveDiff = m.strafe ? angleTo(this, path.point) + MECH.modelYawOffset : diff;
    // Spot taken by another unit (or later a building): a plain move / collect gives up after a while;
    // attack-move and patrol never give up – near the goal it counts as reached, further away they step aside
    if (!o.detour && blockedOnTheWay(o, dist, m.strafe ? 0 : diff, dt)) {
      if (ORDERS.giveUpWhenBlocked.includes(o.type)) { this.order = null; return false; }
      if (ORDERS.detourWhenBlocked.includes(o.type)) {
        if (dist < MOVEMENT.nearTargetDistance) {
          if (o.type === 'patrol') this.#nextPatrolPoint(o);
          else this.order = null; // attack-move: the area is reached
        } else {
          this.#startDetour(o, path.point);
        }
        return false;
      }
    }

    // Speed: accelerate to moveSpeed, brake in time to stop at the target,
    // and slow down while facing away from it (mechs do not strafe; [AB1-W3] strafing legs: speed by direction)
    const brakeSpeed = ORDERS.brakeAtGoal.includes(o.type) ? Math.sqrt(2 * m.deceleration * dist) : Infinity;
    const facing = m.strafe ? strafeFactor(m, moveDiff) : Math.max(0, Math.cos(diff));
    const wantSpeed = Math.min(m.moveSpeed, brakeSpeed) * facing;
    this.speed = this.speed < wantSpeed
      ? Math.min(wantSpeed, this.speed + m.acceleration * dt)
      : Math.max(wantSpeed, this.speed - m.deceleration * dt);

    // Posun
    const step = Math.min(path.final ? legDist : dist, this.speed * dt);
    this.position.x += (dx / legDist) * step;
    this.position.z += (dz / legDist) * step;
    this.position.y = this.world.heightAt(this.position.x, this.position.z);
    if (this.hopping) this.#updateHop();
    return true;
  }

  // ---------- [R2] jet movement: Jetpack flight, rift hops ([A15] speed legs 'hopRun') ----------

  // At the takeoff of a planned flight: stand, face the landing point, take off once recharged. Returns true when it
  // took off. Waiting does not count as being blocked (blockedOnTheWay is not called).
  #prepareFlight(o, point, legDist, dt) {
    this.speed = 0;
    const a = this.flightAbility;
    const F = JUMP_JET.flight;
    // Farther than planned: plan again from here, but only once per flight (otherwise it would loop every tick);
    // the second time the mech flies anyway (duration scales with the distance)
    if (legDist > a.range + F.rangeSlack && !o.flightReplanned) { o.flightReplanned = true; o.nav = null; return false; }
    const diff = this.#turnTo(point, dt);
    // [NM2] a blink needs no facing (it turns while casting), only the recharge
    if ((a.type !== 'blink' && Math.abs(diff) > F.takeoffFacing * DEG) || this.flightCooldown > 0) return false;
    o.flightReplanned = false;
    this.#startFlight(point, legDist);
    return true;
  }

  #startFlight(point, dist) {
    const a = this.flightAbility;
    const F = JUMP_JET.flight;
    const f = this.#flight;
    f.fromX = this.position.x;
    f.fromZ = this.position.z;
    f.fromY = this.position.y;
    f.toX = point.x;
    f.toZ = point.z;
    f.toY = this.world.heightAt(point.x, point.z);
    f.t = 0;
    f.blink = a.type === 'blink'; // [NM2] stands castTime s, then is at the landing point at once
    f.duration = f.blink ? Math.max(EPS_TIME, a.castTime ?? NM2.blink.defaultCastTime)
      : Math.max(F.minDuration, dist / (a.speed ?? F.defaultSpeed));
    f.height = f.blink ? 0 : a.height ?? F.defaultHeight;
    f.phase = null;
    if (f.blink) this.blinkT = 0;
    this.inFlight = true;
    this.hopping = false;
    this.flightCooldown = a.cooldown ?? 0;
    this.speed = 0;
    this.animator?.setMoving(false);
  }

  // Climb (climbShare of the time) → level cruise at `height` over the takeoff → landing line → descent; never below
  // the terrain. The phase picks the ability's clips (display only).
  #updateFlight(dt) {
    const f = this.#flight;
    if (f.blink) { this.#updateBlink(f, dt); return; }
    const share = JUMP_JET.flight.climbShare;
    f.t = Math.min(1, f.t + dt / f.duration);
    const t = f.t;
    const x = f.fromX + (f.toX - f.fromX) * t;
    const z = f.fromZ + (f.toZ - f.fromZ) * t;
    const ground = this.world.heightAt(x, z);
    const up = THREE.MathUtils.smoothstep(Math.min(t, 1 - t), 0, share); // climb, cruise at 1, descent
    this.position.x = x;
    this.position.z = z;
    this.position.y = Math.max(ground, f.fromY + (f.toY - f.fromY) * t + f.height * up);
    const phase = t >= 1 ? null : t < share ? 'takeOff' : t > 1 - share ? 'land' : 'fly';
    if (phase !== f.phase) {
      f.phase = phase;
      // [OL1-W3] the animator picks its jet clip by the phase name (ANIM_V2.clips.air); display only
      this.animator?.setAirClip(phase, { loop: phase === 'fly', duration: f.duration * share });
    }
    if (t >= 1) {
      this.inFlight = false;
      this.position.y = ground;
      if (this.order) this.order.nav = null; // plan again from where it really landed
    }
  }

  // [NM2] M13 blink: the mech stands (inFlight: no collisions, no orders) for the cast, then appears at the landing point
  // (an obstacle in between does not matter, the path planned the landing on free ground). blinkT = cast progress (visual).
  #updateBlink(f, dt) {
    f.t = Math.min(1, f.t + dt / f.duration);
    this.blinkT = f.t;
    if (f.t < 1) return;
    this.position.x = f.toX;
    this.position.z = f.toZ;
    this.position.y = this.world.heightAt(f.toX, f.toZ);
    this.inFlight = false;
    f.blink = false;
    this.blinkT = -1;
    if (this.order) this.order.nav = null; // plan again from the landing point
  }

  // Start of a running hop over a rift towards the landing point (the leg the path marks `hop`)
  #startHop(point) {
    const h = this.#hop;
    h.fromX = this.position.x;
    h.fromZ = this.position.z;
    h.fromY = this.position.y;
    h.toX = point.x;
    h.toZ = point.z;
    h.toY = this.world.heightAt(point.x, point.z);
    h.height = this.hopAbility.height ?? JUMP_JET.hop.defaultHeight;
    this.hopping = true;
  }

  // Ends a running hop (if any): back on the terrain
  #endHop() {
    if (!this.hopping) return;
    this.hopping = false;
    this.position.y = this.world.heightAt(this.position.x, this.position.z);
  }

  // y over the hop line: the position projected on takeoff → landing, arc above the straight rim-to-rim line, never
  // below the terrain. Ends at the landing, or when the mech left the line (pushed / re-routed).
  #updateHop() {
    const h = this.#hop;
    const lx = h.toX - h.fromX;
    const lz = h.toZ - h.fromZ;
    const len2 = lx * lx + lz * lz;
    const px = this.position.x - h.fromX;
    const pz = this.position.z - h.fromZ;
    const t = len2 > 0 ? THREE.MathUtils.clamp((px * lx + pz * lz) / len2, 0, 1) : 1;
    const off = Math.hypot(px - lx * t, pz - lz * t);
    const ground = this.world.heightAt(this.position.x, this.position.z);
    if (t >= 1 || off > JUMP_JET.hop.leaveDistance) { this.#endHop(); return; }
    this.position.y = Math.max(ground, h.fromY + (h.toY - h.fromY) * t + 4 * h.height * t * (1 - t));
  }

  // ---------- [A16] attack charge (legs ability 'charge') ----------

  /**
   * May the mech start a charge at its attack target now? Recharged, not hopping, attacks allowed, a ground target
   * (no aircraft) beyond the engagement range but within the ability's range, the mech fights it in melee (has a melee
   * weapon and its engagement range is the melee one: melee stance, or no other weapons), the target roughly ahead
   * (A16.charge.startFacing) and a clear straight line: no static obstacle (walls, cliffs, buildings, rifts unless the
   * mech crosses them) and no tall map obstacle between them. Decision: the charge never jumps over anything – it only
   * starts on a free straight line and stops at the first obstacle (#chargeStep), so it cannot skip a wall or a cliff.
   */
  #canCharge(target, edge, range) {
    const a = this.chargeAbility;
    if (!a || this.chargeCooldown > 0 || this.hopping || target.airborne || edge > a.range) return false;
    if (!attacksAllowed(this.world)) return false;
    if (Math.abs(angleTo(this, target.position) + MECH.modelYawOffset) > A16.charge.startFacing * DEG) return false;
    if (!this.#chargesInMelee(range)) return false;
    if (!clearShot(this.world, this, target)) return false;
    return this.world.nav.segmentClear(this.position, target.position, this.#chargeShapes(target));
  }

  // [C7-shot] Any live artillery weapon (indirect fire over walls)? Walks the parts directly (the `weapons` getter allocates)
  #firesIndirect() {
    for (let i = 0; i < WEAPON_SLOTS.length; i++) {
      const part = this.parts[WEAPON_SLOTS[i]];
      if (!part?.alive) continue;
      const ws = part.weapons;
      for (let k = 0; k < ws.length; k++) if (ws[k].stats?.class === 'artillery') return true;
    }
    return false;
  }

  // The engagement range is the melee one (engagementRange picked a melee weapon for this stance)
  // (walks the live parts' weapons directly – the `weapons` getter would allocate a list every tick)
  #chargesInMelee(range) {
    const factor = getStats().rules.combat.approachRangeFactor;
    for (let i = 0; i < WEAPON_SLOTS.length; i++) {
      const part = this.parts[WEAPON_SLOTS[i]];
      if (!part?.alive) continue;
      const ws = part.weapons;
      for (let k = 0; k < ws.length; k++) {
        const s = ws[k].stats;
        if (s?.class === 'melee' && s.range * factor >= range) return true;
      }
    }
    return false;
  }

  // Static obstacles for the straight charge line (recycled list of NavGrid.shapesFor; the target is not an obstacle)
  #chargeShapes(target) {
    CHARGE_IGNORE[0] = this;
    CHARGE_IGNORE[1] = target;
    const shapes = this.world.nav.shapesFor(this.radius, CHARGE_IGNORE, canCrossRift(this), this);
    CHARGE_IGNORE[0] = CHARGE_IGNORE[1] = null; // do not keep the units alive
    return shapes;
  }

  /**
   * One tick of the charge: faces the target and dashes straight at it at moveSpeed × speedFactor (× the terrain factor
   * of its chassis), accelerating hard. Ends without impact at the first static obstacle on the step, when the time
   * runs out (maxDuration) – the normal approach then carries on; the impact comes when it reaches the engagement range.
   * @returns {boolean} true when the mech moved
   */
  #chargeStep(target, edge, range, dt) {
    const a = this.chargeAbility;
    const C = A16.charge;
    if (!this.charging) {
      this.charging = true;
      this.#chargeTimer = a.maxDuration ?? C.defaultMaxDuration;
      this.#chargeStarted = false; // the cooldown starts with the first real step (a charge blocked at once costs nothing)
    }
    this.#chargeTimer -= dt;
    const m = this.stats.mobility;
    this.#turnTo(target.position, dt);
    const terrain = unitTerrainFactor(this);
    const top = m.moveSpeed * (a.speedFactor ?? C.defaultSpeedFactor) * (terrain > 0 ? terrain : 1);
    this.speed = Math.min(top, this.speed + m.acceleration * C.accelerationFactor * dt);
    const dx = target.position.x - this.position.x;
    const dz = target.position.z - this.position.z;
    const len = Math.hypot(dx, dz);
    const step = Math.min(this.speed * dt, Math.max(0, edge - range));
    if (len < MOVEMENT.overlapEpsilon || step <= 0) { this.#endCharge(null); return false; }
    const nx = this.position.x + (dx / len) * step;
    const nz = this.position.z + (dz / len) * step;
    CHARGE_NEXT.x = nx;
    CHARGE_NEXT.z = nz;
    if (!this.world.nav.segmentClear(this.position, CHARGE_NEXT, this.#chargeShapes(target))) { this.#endCharge(null); return false; }
    this.position.x = nx;
    this.position.z = nz;
    this.position.y = this.world.heightAt(nx, nz);
    if (!this.#chargeStarted) { this.#chargeStarted = true; this.chargeCooldown = a.cooldown ?? 0; }
    // Arrived this tick: impact now, so the melee blow (#fire right after #move) follows in the same tick. (Before, the
    // blow set holdTimer first and the next tick ended the charge without its impact.)
    if (edgeDistance(this, target) <= range) this.#endCharge(target);
    else if (this.#chargeTimer <= 0) this.#endCharge(null);
    return true;
  }

  /**
   * Ends a running charge; with `target` (it arrived) the impact deals the ability's hitDamage to it (Combat.dealDamage:
   * armour, XP). The speed falls back to the normal move speed.
   */
  #endCharge(target) {
    if (!this.charging) return;
    this.charging = false;
    this.speed = Math.min(this.speed, this.stats.mobility.moveSpeed);
    if (this.order) this.order.nav = null; // the dash left the planned path: plan again from here
    const hit = this.chargeAbility?.hitDamage;
    if (target && hit && isTargetable(target) && areEnemies(this, target)) dealDamage(this, target, hit, this.position);
  }

  /**
   * Turns towards a point at turnSpeed; returns the remaining angle (rad).
   * [AB1-W3] legs with mobility.pivotTurnFactor turn that many times faster while standing (speed ≤ strafe.pivotMaxSpeed).
   */
  #turnTo(point, dt) {
    const m = this.stats.mobility;
    const diff = angleTo(this, point) + MECH.modelYawOffset;
    const pivot = m.pivotTurnFactor > 0 && this.speed <= ABILITIES.strafe.pivotMaxSpeed ? m.pivotTurnFactor : 1;
    const maxTurn = m.turnSpeed * pivot * DEG * dt;
    this.rotation.y += THREE.MathUtils.clamp(diff, -maxTurn, maxTurn);
    return diff;
  }

  /**
   * [AB1-W3] Point a strafing mech keeps its front on while it moves (null = face the way, as other legs):
   * 1. the target of an attack order; 2. the target of its last shot for strafe.faceHoldTime s; 3. when it fires at
   * will, the best enemy within its longest ranged weapon's range (looked for on the target-scan ticks only).
   * The enemy must stay targetable; reads only simulation state (deterministic).
   */
  #strafeFacePoint(o) {
    if (o.type === 'attack' && isTargetable(o.target)) return o.target.position;
    const ft = this.faceTarget;
    const live = ft !== null && isTargetable(ft) && areEnemies(this, ft);
    if (live && this.faceTimer > 0) return ft.position;
    if (!this.#firesAtWill()) { this.faceTarget = null; return null; }
    // Hold time over: keep facing it until the next scan tick looks around again (no flicker back to the way)
    if (!scanDue(this, TARGET_SCAN.opportunityEveryTicks)) return live ? ft.position : null;
    const range = this.#rangedReach();
    const enemy = range > 0 ? pickTarget(this, range, ANY_TARGET) : null;
    this.faceTarget = enemy;
    if (!enemy) return null;
    this.faceTimer = ABILITIES.strafe.faceHoldTime;
    return enemy.position;
  }

  // [AB1-W3] Longest range of the live ranged (non-melee) weapons; 0 = none (walks the parts – the getter allocates)
  #rangedReach() {
    let best = 0;
    for (let i = 0; i < WEAPON_SLOTS.length; i++) {
      const part = this.parts[WEAPON_SLOTS[i]];
      if (!part?.alive) continue;
      const ws = part.weapons;
      for (let k = 0; k < ws.length; k++) {
        const s = ws[k].stats;
        if (s && s.class !== 'melee' && s.range > best) best = s.range;
      }
    }
    return best;
  }

  #nextPatrolPoint(o) {
    o.index = (o.index + 1) % o.points.length;
    this.#resume(o);
  }

  // Attack approach: no progress towards the target (edge distance) for ORDERS.attackRepositionTime.
  // Kept apart from blockedOnTheWay, whose progress is reset by every re-plan towards a moving target.
  #approachStuck(o, edge, dt) {
    if (this.flightAbility && this.flightCooldown > 0) return false; // waiting for the flight recharge is not being stuck
    if (o.approachBest === undefined || edge < o.approachBest - MOVEMENT.progressStep) {
      o.approachBest = edge;
      o.approachStuck = 0;
      return false;
    }
    o.approachStuck += dt;
    return o.approachStuck > ORDERS.attackRepositionTime;
  }

  // Where to walk during an attack: straight at the target, or the chosen free spot around it
  #approachPoint(o) {
    if (o.slot === undefined) return o.target.position;
    const r = o.target.radius + this.radius + ORDERS.approachGap;
    const t = o.target.position;
    o.slotPoint ??= new THREE.Vector3();
    return o.slotPoint.set(t.x + Math.sin(o.slot) * r, 0, t.z + Math.cos(o.slot) * r);
  }

  /**
   * Picks a free spot next to the target (ORDERS.approachSlots directions around it, nearest to our
   * side first, never the direction that just failed). A spot is free when no other unit and no static
   * obstacle stands there. When every spot is taken the direction keeps rotating – the mech never gives up.
   */
  #pickApproachSlot(o) {
    const t = o.target.position;
    const step = (Math.PI * 2) / ORDERS.approachSlots;
    const current = o.slot ?? Math.atan2(this.position.x - t.x, this.position.z - t.z);
    const r = o.target.radius + this.radius + ORDERS.approachGap;
    // [N7-5] aircraft never take a ground spot (and the other way round)
    const others = this.world.units.filter((u) => u !== this && u !== o.target && Boolean(u.airborne) === Boolean(this.airborne));
    const shapes = this.world.nav.shapesFor(this.radius, [this, o.target], canCrossRift(this), this); // [W7] per-obstacle circle; [A16] hover legs: rifts are free
    let chosen = current + step;
    for (let k = 1; k < ORDERS.approachSlots; k++) {
      const a = current + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * step; // +1, −1, +2, −2… steps from ours
      const p = { x: t.x + Math.sin(a) * r, z: t.z + Math.cos(a) * r };
      if (others.some((u) => distXZ(p, u.position) < contactDistance(this, u))) continue;
      if (shapes.some((s) => (s.radius !== undefined
        ? distXZ(p, s) < s.radius
        : Math.abs(p.x - s.x) < s.halfX && Math.abs(p.z - s.z) < s.halfZ))) continue;
      chosen = a;
      break;
    }
    o.slot = chosen;
    o.approachBest = undefined;
    o.nav = null;
  }

  // Attack-move / patrol blocked far from the goal: step aside (alternating sides) and try again
  #startDetour(o, towards) {
    o.detourSide = -(o.detourSide ?? -1);
    const dx = towards.x - this.position.x;
    const dz = towards.z - this.position.z;
    const len = Math.hypot(dx, dz) || 1;
    const d = ORDERS.detourDistance * o.detourSide;
    o.detour = new THREE.Vector3(this.position.x - (dz / len) * d, 0, this.position.z + (dx / len) * d);
    o.detourTimer = ORDERS.detourTimeout;
    this.#resume(o);
  }

  #mountWreck(wreck) {
    const part = wreck.part;
    // Empty slots first; otherwise the arm replaces a broken one, which drops to the ground as a wreck
    const empty = ARM_SLOTS.filter((s) => !this.parts[s]);
    const free = empty.length ? empty : this.freeArmSlots;
    const slot = free.includes(part.key) ? part.key : free[0];
    if (this.parts[slot]) this.detachArm(slot, false);
    this.world.takeWreck(wreck);
    this.#mountToSlot(part, slot);
    // the new owner's research applies; [OL1-W2] a captured arm keeps the faction that made it (its key names the race)
    part.setStats(partStats(part.stats.key, part.key, this.race, this.team));
    part.restore(MECH.pickupHpRatio);
    this.#refreshStats();
    this.#rebuildAnimation();
  }

  #weaponIndex = 0;

  /** The team's research changed: every mounted part re-reads its stats (HP keep their share of max HP) */
  applyResearch() {
    for (const part of Object.values(this.parts)) part.setStats(partStats(part.stats.key, part.key, this.race, this.team));
    this.#refreshStats();
  }

  #refreshStats() {
    const parts = Object.values(this.parts);
    // [R2] the owner's race sets the speed modifier (captured legs move with this mech's race, not the one that made them)
    this.stats = composeMech(Object.fromEntries(Object.entries(this.parts).map(([slot, p]) => [slot, p.stats])), this.crew?.bonuses, this.race);
    // composeMech lists weapons in part order -> link each runtime weapon to its final (crew-boosted) stats
    let i = 0;
    for (const p of parts) for (const w of p.weapons) w.stats = this.stats.weapons[i++];
    // [R2] jet abilities: the longest range of each kind wins (data stay per part)
    this.flightAbility = null;
    this.hopAbility = null;
    this.chargeAbility = null;
    for (const a of this.stats.abilities ?? []) {
      if (a.type === 'flight' && (!this.flightAbility || a.range > this.flightAbility.range)) this.flightAbility = a;
      if (a.type === 'hopRun' && (!this.hopAbility || a.range > this.hopAbility.range)) this.hopAbility = a;
      if (a.type === 'charge' && (!this.chargeAbility || a.range > this.chargeAbility.range)) this.chargeAbility = a; // [A16]
    }
    refreshNm2Abilities(this); // [NM2] command aura, harpoon, reactor, blink, stability accuracy
    // [NM2] M13 blink legs plan and use the flight legs of the path (Pathfinding flyRange, Formation: a member that can
    // fly does not lead a mixed group) – a short range and an instant jump after castTime; a jet flight wins
    if (!this.flightAbility && this.blinkAbility) this.flightAbility = this.blinkAbility;
    if (!this.hopAbility) this.hopping = false;
    if (!this.chargeAbility) this.charging = false;
    refreshMechAbilities(this); // [AB1-W1] shields / guard / evasion / regen of the live parts
    // Move speed at which the legs' loop plays at normal rate (anim.moveRefSpeed – a run stride differs from the walk)
    this.moveAnimRef = this.parts.legs?.stats.anim?.moveRefSpeed ?? MECH.walkAnimRefSpeed;
  }

  /**
   * Rebuilds the display after the parts changed (V2 slots, animator bindings). Display only – nothing in the simulation
   * depends on it ([AN1-F1]: shot origins come from the parts' bodies (MechPart.muzzlePoint, [OL1-W3] data), the melee hit
   * type from weapon data, the arm wreck lands without a clip, so neither this re-binding nor the order of world.mechs
   * changes the world state).
   */
  #rebuildAnimation() {
    this.procVisual?.sync(); // [proc-robot] part combination changed: new V2 slots / hidden slot
    this.animator?.rebuild(); // [OL1-W3] MechAnimatorV2 only (the old clip-keeping of MechAnimator is gone)
  }

  /** [P2711-W1] `active` the crew look was last set for (display only; null = never set) */
  #crewLook = null;

  // Crewless mechs power down and show a grey selection ring
  #updateCrewLook() {
    this.#crewLook = this.assembled ? this.active : null; // not assembled yet: load() calls this again ([OL1-W3] headless: no animator)
    this.animator?.setCrewed(this.active);
    this.selectionRing?.material.color.setHex(this.active ? RINGS.activeColor : RINGS.noCrewColor);
  }

  // Připojí ruku na kotevní bod. [OL1-W3] The arm takes the body of that side (MechPart.useSlot) – nothing is mirrored.
  #mountToSlot(part, slot) {
    const obj = part.object;
    part.useSlot(slot);
    syncPickProxy(part); // [OL1-W4] the arm's pick box follows the body of the side it is mounted on
    obj.position.set(0, 0, 0);
    obj.quaternion.identity();
    obj.scale.set(1, 1, 1);
    this.sockets[slot].add(obj);
    // [N1] no repaint here: an arm picked up in the field keeps its model and colour until an assembly bay (#paintInBay)
    part.mech = this;
    part.wreck = null;
    part.slot = slot;
    this.parts[slot] = part;
  }

  // Ze které strany přišel zásah (model se dívá po +Z). [OL1-W3] +X = the robot's left: a blow from there is 'left'
  // (clip hit_left = blow from the robot's left, blender/anim/v2/clips_misc.py); display only
  #hitDirection(source) {
    if (!source) return 'front';
    const local = this.worldToLocal(source.clone());
    const angle = Math.atan2(local.x, local.z);
    const a = Math.abs(angle);
    if (a < Math.PI / 4) return 'front';
    if (a > (3 * Math.PI) / 4) return 'back';
    return angle > 0 ? 'left' : 'right';
  }

  /** [OL1-W3] Mounts the torso on the legs' waist point and takes its shoulder points as the arm sockets */
  #mountTorso(torso) {
    const legs = this.parts.legs;
    const obj = torso.object;
    obj.position.set(0, 0, 0);
    obj.quaternion.identity();
    obj.scale.set(1, 1, 1);
    (legs.point(MECH_BODY.nodes.waist) ?? legs.object).add(obj);
    for (const slot of ARM_SLOTS) this.sockets[slot] = torso.point(MECH_BODY.nodes.shoulder[ARMS.sides[slot].data]) ?? obj;
  }

  // [OL1-W3] The legs' frame is the mech root with the feet on y 0 (data/mechSim.json): the legs sit at the mech's origin
  #placeOnGround() {
    this.parts.legs.object.position.set(0, 0, 0);
  }

  /** [OL1-W3] Box of a mounted part in mech space (data box × mount chain; the mech's own transform left out) */
  #partBox(part, out) {
    return out.copy(part.restBox).applyMatrix4(restMatrix(part.object, this, _mechM));
  }

  /** [OL1-W3] Position of a mounted node in mech space */
  #nodePos(node, out) {
    return out.setFromMatrixPosition(restMatrix(node, this, _mechM));
  }

  // Selection ring (own units) + always visible team ring for other teams (than the local player's – display
  // only, the simulation never reads it); also sets radius / aim height
  #createRings() {
    // Body = legs + torso only; long weapons (katana…) must not inflate the footprint. [OL1-W3] data boxes in mech space
    const box = this.#partBox(this.parts.legs, _bodyBox).union(this.#partBox(this.parts.torso, _partBox));
    const bodyRadius = Math.max(box.max.x - box.min.x, box.max.z - box.min.z) * MOVEMENT.bodyRadiusFactor;
    // Arms stick out sideways – without them neighbouring mechs would walk through each other's arms
    // [H2] the body is capped too (wide Jetpack torso): a mech never exceeds MOVEMENT.maxMechRadius
    this.radius = Math.min(Math.max(bodyRadius, this.#armRadius()), MOVEMENT.maxMechRadius);
    // Ring a bit outside the footprint
    const r = Math.max(this.radius * MOVEMENT.ringRadiusFactor, this.radius + MOVEMENT.ringMinMargin);
    this.bodyHeight = box.max.y - box.min.y; // body = cylinder of radius × bodyHeight for 3D splash / pellets
    this.aimHeight = this.bodyHeight * MECH.aimHeightFactor;
    this.#measureCollision(box.min.y); // [W7] foot circle + shoulder height
    this.selectionRing = this.#ring(r - RINGS.selectionWidth, r, RINGS.activeColor, RINGS.selectionOpacity);
    this.selectionRing.visible = false;
    const t = RINGS.mechTeamRing;
    if (!isLocal(this.team)) this.teamRing = this.#ring(r - t.inset - t.width, r - t.inset, TEAMS[this.team].color, t.opacity);
  }

  // Flat ring on the ground under the mech (selection / team ring)
  #ring(inner, outer, color, opacity) {
    const m = new THREE.Mesh(
      new THREE.RingGeometry(inner, outer, RINGS.mechSegments),
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false }),
    );
    m.rotation.x = -Math.PI / 2;
    m.position.y = RINGS.height;
    this.add(m);
    return m;
  }

  /**
   * [W7] Second collision circle (docs/notes/w7-crew-collision.md): `footRadius` = the legs alone (larger side of
   * their bounding box × MECH_COLLISION.footRadiusFactor), touching everything lower than the shoulders (crews,
   * vehicles, low buildings / walls, rifts); `shoulderHeight` = arm-socket height above the feet. `radius` (shoulders)
   * stays for mechs and tall things. Data overrides: legs `collision.footRadius`, torso `collision.shoulderHeight`.
   * Measured from the data bodies ([OL1-W3] data/mechSim.json) like `radius`, so it is the same on every client.
   * @param {number} feetY  lowest point of the legs + torso box relative to the mech's position
   */
  #measureCollision(feetY) {
    const box = this.#partBox(this.parts.legs, _partBox);
    const measured = Math.max(box.max.x - box.min.x, box.max.z - box.min.z) * MECH_COLLISION.footRadiusFactor;
    const foot = this.parts.legs.stats.collision?.footRadius ?? Math.max(measured, MECH_COLLISION.minFootRadius);
    this.footRadius = Math.min(foot, this.radius); // the legs never reach further than the shoulders
    const socket = this.sockets.leftArm ?? this.sockets.rightArm;
    const socketY = socket ? this.#nodePos(socket, _sockL).y - feetY : this.bodyHeight;
    this.shoulderHeight = this.parts.torso.stats.collision?.shoulderHeight
      ?? socketY * MECH_COLLISION.shoulderHeightFactor;
  }

  /**
   * Footprint of the arms: (half the distance between the arm sockets + arm thickness) × MOVEMENT.armRadiusFactor.
   * Thickness = how far the arm box reaches sideways past its socket (capped, so a blade held sideways does not blow up
   * the footprint). Uses the sockets even when an arm is missing. [OL1-W3] Data boxes / shoulder points in mech space.
   */
  #armRadius() {
    const l = this.#nodePos(this.sockets.leftArm, _sockL);
    const rt = this.#nodePos(this.sockets.rightArm, _sockR);
    const halfSockets = Math.hypot(l.x - rt.x, l.z - rt.z) / 2;
    let thickness = 0;
    for (const slot of ARM_SLOTS) {
      const part = this.parts[slot];
      if (!part) continue;
      const socketX = Math.abs((slot === 'leftArm' ? l : rt).x);
      const b = this.#partBox(part, _partBox);
      thickness = Math.max(thickness, Math.max(Math.abs(b.min.x), Math.abs(b.max.x)) - socketX);
    }
    thickness = THREE.MathUtils.clamp(thickness, 0, MOVEMENT.maxArmThickness);
    return (halfSockets + thickness) * MOVEMENT.armRadiusFactor;
  }

  #sink(dt) {
    if (this.removed) return;
    this.sinkTimer -= dt;
    if (this.sinkTimer > 0) return;
    this.position.y -= MECH.sinkSpeed * dt;
    if (this.position.y < this.world.heightAt(this.position.x, this.position.z) - MECH.sinkDepth) {
      this.removed = true;
      this.animator?.dispose(); // [AN1-F7] V2 animator: rig clone out of the mech
    }
  }

  #distanceXZ(p) { return Math.hypot(p.x - this.position.x, p.z - this.position.z); }
}
