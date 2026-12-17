// STEEL MEN: Crew - AI of an enemy mech: a source of commands inside the simulation (same command shape as the
// player's). Deterministic (own Rng seeded from the round seed and the mech index, no Math.random / clock), no DOM,
// no three.js; allocation-free per tick. Reads the simulation state, writes only its own fields and the command.
//
// States:  SEARCH  - no line of sight: walks to where the target was last seen, later hunts its real position
//          ENGAGE  - target visible: keeps the preferred distance (weapons' optimal range x difficulty), circles it
//                    (walks backwards when backing off, legs keep facing the threat), fires with an aim error
//          COVER   - too hot: walks behind an obstacle that hides it from the target until the heat drops
//          RETREAT - core badly damaged: falls back to cover far from the target, still fires when it can
// Difficulty (balance.ai.difficulty.<id>, prepared in world.js): reaction time, aim error, target leading, fire cone,
// heat discipline, cover / retreat thresholds, sight range, torso turn share, bursts; block C8: lock delay / retry and
// the share of the reactor presets used (energyUse) - easy / medium are softer, hard unchanged.
// Tuning that is not balance: rules.ai (ARENA_AI).
// Block C69, team deathmatch (match.tdm, bunkers): after every lift ride the bot first walks out of its bunker through a
// doorway (bunkerNav.js: data-derived exits, the best or a random one, another when stuck - also under fire), enemies
// inside their own bunker (behind their barrier) are ignored, another team's barrier is a wall for the feelers, a bot
// leaves another team's doorway zone after campMaxSeconds (rules.ai.tdm) and keeps out of it for a while, cover is never
// on a bunker floor. Heights: eye, target and cover over the bunker ground (groundAt, C68). Loadout for the next ride:
// counter pick by the killers' roles (botLoadout.js) sent as command loadoutChoice while the mech is down.
// Block C123, Steelfront (sim.steelfront; minimum, full bots = C130): every bot gets a lane (STEELFRONT_AI.laneOrder by its
// place in the team), walks its points from its own end towards the enemy (after the last point: the enemy main building)
// whenever it has no fresh trace of an enemy, and fights the nearest enemy mech OR structure it sees (a main building only
// once it can be damaged). Structures are bodies like mechs (steelfront.js: x, z, alive, team, def.aimY, radius); its
// distance to them is to their surface; missiles fire at them without a lock (a structure cannot be locked).
// Block C124: the wave tanks are targets like mechs (the nearest, STEELFRONT_AI.vehicleDistanceShare); with no fresh trace
// a bot waits at its lane start for the first wave of the round and then keeps with its own wave on the lane (never more
// than STEELFRONT_AI.waveLead m ahead of its foremost tank).
// Block C130: the full Steelfront bots - this.moba = MobaPlan (src/ai/MobaBrain.js, data/steelfront.json `bots`): role (lane
// / jungle), modes (lane, jungle camp, boss, defence of an own generator / main building, recall to the assembly), the
// purchases by role (botShopPlan), tower safety (never the nearest body of an enemy tower without own tanks in its range),
// last hits (low HP tanks count nearer), jungle monsters as targets (MON_REF + pool slot, this.bodyOf), grid ways to fixed
// places behind walls (routeHeading, src/ai/mobaNav.js). Without bots data (or outside Steelfront) this.moba is null and
// nothing of it runs - other modes are unchanged.
//
// Factory for ArenaSim: createBrain(sim, mech) -> { reset(sim), think(sim, cmd, dt), hash(add) }

import { Rng, seedFrom } from '../sim/Rng.js';
import { angleDiff, approach, approachAngle, clamp, clampAngleAround, lerp, wrapAngle, yawOf, DEG_TO_RAD } from '../sim/math.js';
import { createHit } from '../sim/raycast.js';
import { WEAPON_KIND } from '../sim/world.js';
import { meleeGap } from '../sim/weapons.js';   // [C150] swing by the blow's own reach / cone rule
import { MELEE_ASSIST } from '../config/melee.js';   // [C150 round 3] the blow's height cap on vehicles (maxAbove)
import { isShotRay } from '../sim/shotRay.js';   // [C149 round 2] a sniper arm is not fired while the torso leads for a cannon
import { LOCK, lockWeapon } from '../sim/lock.js';
import { auxBotCommand } from '../sim/auxWeapons.js';   // [C85] torso / legs slot weapons
import { activeBotCommand, botSees } from '../sim/activeAbilities.js';   // [C86] active abilities, cloaked enemies
import { lineOfSight, steer, findCover } from './navigation.js';
import { DefenseBrain } from './DefenseBrain.js';
import { HunterBrain } from './HunterBrain.js';   // [C110] Monster Hunter bots
import { groundAt } from '../sim/barriers.js';
import { playerX, playerZ, playerDown } from '../sim/onFoot.js';   // [C94 review] allies follow the player on foot too
import { prepareBunkerNav, bunkerOf, interiorAt, foreignZoneAt, inZone, exitAlong, exitAcross, pickExit, patrolPoint }
  from './bunkerNav.js';
import { counterChoice, counterMemory, defRoleIds } from './botLoadout.js';
import { createShieldState, resetShieldState, hashShieldState, clearShieldTriggers, shieldBotCommand, inShieldFront, threatens }
  from './shieldTactics.js';   // [C108] raised arm shield
import { mayTarget } from '../sim/sides.js';   // [C92] campaign sides (protected, neutral, offstage units)
// [C95] campaign vehicles as targets: this.target >= VEHICLE_REF = vehicle (this.target - VEHICLE_REF), else a mech index
import { targetBody, VEHICLE_REF } from '../sim/vehicles.js';
// [C124] Steelfront tank waves: bots keep with their own wave (waveFront / laneProgress), wait for the first one
import { waveFront, laneProgress, wavesStarted } from '../sim/vehicles.js';
// [C123] Steelfront: lanes, enemy structures as targets (this.target >= SF_REF = structure this.target - SF_REF)
import { SF_REF, SF_KIND, structureBody, coreExposed, coreOf } from '../sim/steelfront.js';
import { castSegment } from '../sim/raycast.js';
import { SURFACE } from '../sim/events.js';
import { TEAM } from '../sim/world.js';
import { STEELFRONT_AI } from '../config/steelfront.js';
import { botShopPick, botShopPlan, pickSlot, pickItem, zoneOf, freeZoneFor, fitLeft, loadoutStamp } from '../sim/steelfrontShop.js';   // [C126]
import { createPracticeBrain } from './PracticeBrain.js';   // [C135] Practice bots (no import back: no cycle)
// [C130] full Steelfront bots: the strategy layer (role, mode, purchases, grid ways; no import back: no cycle)
import { MobaPlan, MON_REF } from './MobaBrain.js';
import { monsterAimY } from '../sim/monsterRef.js';

/** [C123] Target body of a reference: a Steelfront structure (>= SF_REF), else targetBody (vehicle / mech) */
const bodyOf = (sim, ref) => (ref >= SF_REF ? structureBody(sim, ref - SF_REF) : targetBody(sim, ref));

const CORE_LAST = 1e12;   // [C123 round 2] sort key offset: the own main building only after every lane structure

/**
 * [C123] Steelfront lane of a mech: the k-th mech of its team (roster order) takes STEELFRONT_AI.laneOrder[k] (cycled),
 * clamped to the map's lanes - 4 mechs on 3 lanes = mid, top, bot, mid
 */
function laneOf(sim, mech) {
  const lanes = sim.world.steelfront.lanes.length;
  if (lanes === 0) return 0;
  let k = 0;
  for (let i = 0; i < sim.mechs.length && sim.mechs[i] !== mech; i++) if (sim.mechs[i].team === mech.team) k++;
  const order = STEELFRONT_AI.laneOrder;
  return (order[k % order.length] | 0) % lanes;
}

export const AI_STATE = Object.freeze({ IDLE: 0, SEARCH: 1, ENGAGE: 2, COVER: 3, RETREAT: 4 });
const EVEN = 1 / 3;   // even reactor split (energy.js)


/**
 * Factory passed to ArenaSim ({ createBrain }); block C24: the Defense mode (match.coop) gets allied bots (DefenseBrain);
 * [C110] Monster Hunter (match.hunter) its own subclass (HunterBrain: Defense unchanged); [C135] Practice (sim.practice):
 * PracticeBrain by the mech's role (range mechs never attack, the room bot = a MechBrain that waits for the room)
 */
export function createBrain(sim, mech) {
  if (sim.practice) return createPracticeBrain(sim, mech, () => new MechBrain(sim, mech));
  if (!sim.match.coop) return new MechBrain(sim, mech);
  return sim.match.hunter === true ? new HunterBrain(sim, mech) : new DefenseBrain(sim, mech);
}

export class MechBrain {
  constructor(sim, mech) {
    this.mech = mech;
    this.cfg = sim.rules.ai;
    this.diff = sim.world.difficulty;
    const c = this.cfg;
    this.k = {
      orbit: c.orbitAngleDeg * DEG_TO_RAD,
      approach: c.approachAngleDeg * DEG_TO_RAD,
      backOff: c.backOffAngleDeg * DEG_TO_RAD,
      reverse: c.reverseBeyondDeg * DEG_TO_RAD,
      reverseBand: (c.reverseHysteresisDeg ?? 0) * DEG_TO_RAD,   // [C126 round 3]
      turnInPlace: c.turnInPlaceDeg * DEG_TO_RAD,
      feelerStep: c.feelerStepDeg * DEG_TO_RAD,
      sprintAlign: c.sprintAlignDeg * DEG_TO_RAD,
    };
    this.rng = new Rng(0);
    this.hit = createHit();
    this.cover = { x: 0, z: 0 };
    this.coverOpts = {
      radius: sim.rules.mech.radius,
      eyeHeight: sim.rules.mech.eyeHeight,
      aimY: mech.def.aimY,
      minHeight: c.coverMinHeight,
      margin: c.coverMargin,
      retreatWeight: c.retreatWeight,
    };
    // [C69] team deathmatch: bunker exits / doorway zones / interiors (null outside a bunker match: nothing changes)
    this.tk = c.tdm ?? null;
    this.nav = this.tk ? prepareBunkerNav(sim, this.tk) : null;
    this.home = bunkerOf(this.nav, mech.team);
    this.killers = new Array(this.nav ? Math.max(0, this.tk.counterMemoryMax | 0) : 0).fill(null);   // role lists, ring
    this.killerCount = 0;
    this.killerHash = 0;        // running hash of the remembered killer roles (state hash)
    this.deathSeen = -1;
    this.patrol = { x: 0, z: 0 };
    this.shield = createShieldState();   // [C108] raised shield timing (shieldTactics.js)
    // [C123] Steelfront: the bot's lane (fixed for the match) and its next waypoint (reset at every arrival); null elsewhere
    // [C126] shop* = the assembly visit after a lift ride (shopping, zone it walks to, s spent, purchase commands sent)
    this.sf = sim.steelfront ? { lane: laneOf(sim, mech), wp: 0, shopping: false, shopZone: -1, shopTime: 0, shopTries: 0,
      shopLoadout: 0 } : null;
    // [C130] the full bots' strategy (data/steelfront.json `bots`; null = no Steelfront or no bots data: the C126 bots)
    this.moba = MobaPlan.create(sim, mech);
    this.goalStatic = false;   // [C130] this.goal is a fixed place (lane point, structure, camp): a grid way is allowed
    this.reset(sim);
  }

  /** [C123] / [C130] Target body of a reference: a jungle monster (>= MON_REF, the plan's stand-in), else bodyOf */
  bodyOf(sim, ref) {
    return ref >= MON_REF && this.moba ? this.moba.monsterBody(sim, ref - MON_REF) : bodyOf(sim, ref);
  }

  reset(sim) {
    const m = this.mech;
    const c = this.cfg;
    // [C69] a lift arrival mixes its tick in (another exit / choices after each respawn); round start (tick 0) unchanged
    const tickMix = this.nav && sim.tick > 0 ? Math.imul(sim.tick, c.seedTickMix) : 0;
    this.rng.seed((seedFrom(sim.seed) ^ Math.imul(m.index + 1, c.seedMix) ^ tickMix) >>> 0);
    this.coverOpts.aimY = m.def.aimY;   // [review S2] the team deathmatch changes m.def at every lift arrival
    // [C69] bunker exit, doorway camping, loadout counter pick (the killers are remembered over the respawns of a round)
    this.exiting = this.home !== null;   // after the lift ride: out through a doorway first
    this.exitIdx = -1;
    this.exitTime = 0;
    this.exitStuckTime = 0;
    this.exitX = m.x; this.exitZ = m.z;
    this.campTime = 0;
    this.avoidZone = -1;
    this.avoidTimer = 0;
    this.forced = false;        // this tick the legs walk to (forcedX, forcedZ) whatever the state (exit, leave a doorway)
    this.forcedX = m.x; this.forcedZ = m.z;
    this.nextChoice = -1;
    this.hasPatrol = false;     // [C69] no target: patrol point (bunkerNav.js patrolPoint)
    this.patrol.x = m.x; this.patrol.z = m.z;
    this.patrolTimer = 0;
    if (sim.tick === 0) { this.killers.fill(null); this.killerCount = 0; this.killerHash = 0; this.deathSeen = -1; }
    this.state = AI_STATE.SEARCH;
    this.target = -1;
    this.visible = false;
    this.seeTime = 0;          // s of continuous line of sight (reaction)
    this.lostTime = 0;         // s since the target was last seen
    this.hasLastSeen = false;
    this.lastSeenX = m.x; this.lastSeenZ = m.z;
    this.thinkTimer = (c.thinkSeconds * (m.index % 4)) / 4;   // staggered decisions
    this.orbitDir = this.rng.chance(0.5) ? 1 : -1;
    this.orbitTimer = this.rng.range(c.orbitFlipSeconds[0], c.orbitFlipSeconds[1]);
    this.hasCover = false;
    this.coverTimer = 0;
    this.cover.x = 0; this.cover.z = 0;   // [C45] hash() reads it: a new round = a fresh brain (as the constructor)
    this.goalX = m.x; this.goalZ = m.z;
    this.hasGoal = false;
    this.errYaw = 0; this.errPitch = 0;
    this.leadDist = 0;   // [C149 round 2] m the torso aims ahead of the target this tick (aim(): lead for the projectile arm)
    this.errTargetYaw = 0; this.errTargetPitch = 0;
    this.wanderTimer = 0;
    this.aimYaw = wrapAngle(m.legYaw + m.twist);
    this.aimPitch = m.pitch;
    this.wantYaw = this.aimYaw;    // where it means to point (incl. aim error)
    this.wantPitch = 0;
    this.targetDist = 0;
    this.stuckTimer = 0;
    this.stuckX = m.x; this.stuckZ = m.z;
    this.retreatTime = 0;       // s in the current retreat
    this.retreatCooldown = 0;   // s until a new retreat may start
    this.burstTimer = this.diff.burstSeconds;
    this.bursting = true;
    this.preferred = this.preferredRange();
    this.closingIn = false;     // ENGAGE far past the preferred distance this tick (move -> energy)
    this.reversing = false;     // [C126 round 3] walked backwards last tick (hysteresis of the reverse decision)
    this.lockTimer = 0;         // s until the next lock press may come (difficulty lockRetrySeconds, C8)
    this.missileTimer = 0;      // s until missiles may fire again (difficulty missilePause, C8)
    this.missileFiredTick = -1; // firedTick of the missile arm last seen (a change = a missile left)
    resetShieldState(this.shield);   // [C108]
    if (this.sf) {
      this.sf.wp = 0;     // [C123] from the lane's own end again (after every lift ride)
      // [C126] after every lift ride (round start included): to the assembly first, when the match has one
      this.sf.shopping = sim.shop !== null && sim.shop !== undefined;
      this.sf.shopZone = -1; this.sf.shopTime = 0; this.sf.shopTries = 0; this.sf.shopLoadout = 0;
      if (this.moba) { this.moba.reset(sim); this.sf.lane = this.moba.lane; }   // [C130] back to its role after a ride
    }
    this.goalStatic = false;
  }

  /** Shortest optimal range of the weapons still attached (a fist pulls it in), x the difficulty's share */
  preferredRange() {
    const arms = this.mech.arms;
    let best = Infinity;
    for (let i = 0; i < arms.length; i++) if (arms[i].alive) best = Math.min(best, arms[i].weapon.optimalRange);
    return best < Infinity ? best * this.diff.preferredRangeShare : this.cfg.arriveDistance;
  }

  /** Speed of the first working shooting weapon's shots (target leading; a fist or a laser has none) */
  shotSpeed() {
    const arms = this.mech.arms;
    for (let i = 0; i < arms.length; i++) {
      if (arms[i].alive && arms[i].weapon.projectileSpeed > 0) return arms[i].weapon.projectileSpeed;
    }
    return 0;
  }

  hash(add) {
    add(this.rng.state & 0xffff); add(this.rng.state >>> 16);
    add(this.state); add(this.target); add(this.orbitDir); add(this.seeTime); add(this.lostTime);
    add(this.aimYaw); add(this.aimPitch); add(this.errYaw); add(this.errPitch); add(this.thinkTimer);
    add(this.visible ? 1 : 0); add(this.hasLastSeen ? 1 : 0); add(this.lastSeenX); add(this.lastSeenZ);
    add(this.orbitTimer); add(this.wanderTimer); add(this.coverTimer); add(this.stuckTimer); add(this.burstTimer);
    add(this.bursting ? 1 : 0); add(this.retreatTime); add(this.retreatCooldown); add(this.reversing ? 1 : 0);
    add(this.hasCover ? 1 : 0); add(this.cover.x); add(this.cover.z);
    add(this.hasGoal ? 1 : 0); add(this.goalX); add(this.goalZ);
    add(this.errTargetYaw); add(this.errTargetPitch); add(this.targetDist); add(this.lockTimer);
    add(this.missileTimer); add(this.missileFiredTick);
    hashShieldState(this.shield, this.mech, add);   // [C108] only a mech with a raisable shield
    if (this.nav) {   // [C69]
      add(this.exiting ? 1 : 0); add(this.exitIdx); add(this.exitTime); add(this.exitStuckTime);
      add(this.campTime); add(this.avoidZone); add(this.avoidTimer); add(this.forced ? 1 : 0);
      add(this.forcedX); add(this.forcedZ); add(this.killerCount); add(this.deathSeen); add(this.nextChoice);
      add(this.hasPatrol ? 1 : 0); add(this.patrol.x); add(this.patrol.z); add(this.patrolTimer);
      add(this.exitX); add(this.exitZ); add(this.killerHash);   // [review 6.2]
    }
    if (this.sf) {   // [C123] Steelfront only (other modes hash as before)
      add(this.sf.lane); add(this.sf.wp);
      add(this.sf.shopping ? 1 : 0); add(this.sf.shopZone); add(this.sf.shopTime); add(this.sf.shopTries);   // [C126]
      add(this.sf.shopLoadout);
      if (this.moba) { this.moba.hash(add); add(this.goalStatic ? 1 : 0); }   // [C130]
    }
  }

  // ------------------------------------------------------------------ per tick
  think(sim, cmd, dt) {
    const m = this.mech;
    cmd.centerTorso = false;
    for (let i = 0; i < m.arms.length; i++) cmd[m.arms[i].mount.trigger] = false;
    clearShieldTriggers(m, cmd);   // [C108] shield mounts without an arm too
    cmd.lockTarget = false;
    cmd.lockIndex = -1;
    cmd.loadoutChoice = -1;
    cmd.shopSlot = 0; cmd.shopItem = 0;           // [C126] Steelfront purchase (shopWays below)
    cmd.ability1 = false; cmd.ability2 = false;   // [C85] torso / legs slot (auxBotCommand below)
    if (!m.alive) {
      cmd.throttle = 0; cmd.turn = 0; cmd.strafe = 0; cmd.sprint = false;
      if (this.nav) this.pickLoadout(sim, cmd);   // [C69] down: the loadout for the next lift ride
      return;
    }
    if (m.withdrawing === true) {   // [C98] campaign retreat (campaign.js): sprint to the group's point, never fire
      this.forced = true;
      this.forcedX = m.withdrawX;
      this.forcedZ = m.withdrawZ;
      this.visible = false;
      this.move(sim, cmd, null, dt);
      cmd.centerTorso = true;
      return;
    }
    if (m.parleying === true) {   // [C98 parley] begging to be let go (campaign.js stepParley): stands, never fires
      cmd.throttle = 0; cmd.turn = 0; cmd.strafe = 0; cmd.sprint = false;
      cmd.centerTorso = true;
      return;
    }

    this.thinkTimer -= dt;
    // the target went down since the last decision (or [review 6.1] slipped behind its own barrier): re-think now
    // instead of shooting the wreck / the barrier
    // [C86] ... or it cloaked (activeAbilities.js; a bot sees it only within bots.seeDistance)
    const cur = this.bodyOf(sim, this.target);   // [C95] a mech or a campaign vehicle; [C123] or a Steelfront structure
    if (cur && (!cur.alive || this.sheltered(cur) || this.lostCloaked(sim, cur)) && this.thinkTimer > 0) {
      this.visible = false;
      this.thinkTimer = 0;
    }
    if (this.thinkTimer <= 0) {
      this.thinkTimer += this.cfg.thinkSeconds;
      this.perceive(sim);
      this.decide(sim);
    }
    const t = this.bodyOf(sim, this.target);
    this.updateTimers(dt);
    this.forced = false;
    if (this.nav) this.bunkerWays(sim, dt);   // [C69] out of the own bunker, away from other teams' doorways
    // [C130] the full bots: plan, assembly visit, the mode's way, tower safety (MobaBrain.js); else the C126 visit
    if (this.moba) this.moba.tick(sim, this, cmd, dt);
    else if (this.sf?.shopping && !this.forced) this.shopWays(sim, cmd, dt);   // [C126] assembly visit after a lift ride
    this.move(sim, cmd, t, dt);
    this.aim(sim, cmd, t, dt);
    this.energy(sim, cmd);
    this.lockOn(sim, cmd, t);
    this.fire(sim, cmd, t, dt);
    // [C85] torso / legs slot weapons on the target in sight (stopsToFire: stands for it)
    const seen = t && this.visible && this.seeTime >= this.diff.reactionTime ? t : null;
    // [C108] raise the shield against an enemy in front that aims / fires at it; down when retreating or running at it
    if (m.def.hasShieldRaise) {
      const want = seen !== null && this.state !== AI_STATE.RETREAT && !this.closingIn && !cmd.sprint
        && inShieldFront(sim, m, seen.x, seen.z) && (this.target < VEHICLE_REF ? threatens(sim, seen, m) : true);   // a vehicle: in front is enough
      shieldBotCommand(sim, m, cmd, this.shield, want, dt);
    }
    auxBotCommand(sim, m, cmd, seen);
    // [C86] active abilities: charge / hop / jetpack at the target, jetpack away / cloak when retreating
    activeBotCommand(sim, m, cmd, seen, this.state === AI_STATE.RETREAT);
    // [C99] campaign group speedShare (campaignPlan.js): the unit drives at most that share of its speed (R5 hunters)
    if (m.speedShare < 1) { cmd.throttle *= m.speedShare; cmd.strafe *= m.speedShare; }
  }

  /** [C86] The target is cloaked and farther than bots.seeDistance (activeAbilities.js botSees) */
  lostCloaked(sim, o) {
    const m = this.mech;
    const dx = o.x - m.x, dz = o.z - m.z;
    return !botSees(sim.world.act, o, m.team, dx * dx + dz * dz);
  }

  // ------------------------------------------------------------------ [C69] team deathmatch
  /**
   * Down (destroyed, waiting for the lift): once per death the killer's roles (C66) go into the memory and the loadout
   * for the next ride is picked (Easy / no data: -1 = the simulation's random pick); sent every tick as loadoutChoice.
   */
  pickLoadout(sim, cmd) {
    const m = this.mech;
    if (sim.reinforce && m.deathTick >= 0 && m.deathTick !== this.deathSeen) {
      this.deathSeen = m.deathTick;
      const k = m.lastHitBy;
      if (k >= 0 && k < sim.mechs.length && sim.mechs[k].team !== m.team && this.killers.length > 0) {
        const roles = defRoleIds(sim.mechs[k].def);
        this.killers[this.killerCount % this.killers.length] = roles;
        this.killerCount++;
        // [review 6.2] the remembered roles in the state hash (char codes, no allocation)
        for (let r = 0; r < roles.length; r++) {
          const id = roles[r];
          for (let q = 0; q < id.length; q++) this.killerHash = (Math.imul(this.killerHash, 31) + id.charCodeAt(q)) | 0;
        }
        this.killerHash = (Math.imul(this.killerHash, 31) + roles.length + 1) | 0;
      }
      this.nextChoice = counterChoice(sim, m.index, this.killers, this.killerCount, counterMemory(this.diff.id), this.rng);
    }
    cmd.loadoutChoice = this.nextChoice;
  }

  /**
   * Every tick while alive: (1) after a lift ride walk out of the own bunker - to the exit's inside waypoint until in line
   * with the doorway, then to its outside point (terrain past the ramp); another exit when stuck; (2) time in another
   * team's doorway zone counts up (down outside); past campMaxSeconds the bot leaves it and keeps out campAvoidSeconds.
   * Sets this.forced / forcedX / forcedZ for move().
   */
  bunkerWays(sim, dt) {
    const m = this.mech;
    const k = this.tk;
    this.forced = false;
    if (this.exiting) {
      const exits = this.home.exits;
      if (this.exitIdx < 0) {
        this.exitIdx = pickExit(this.home, sim, m.x, m.z, this.rng, k);
        this.exitStuckTime = 0; this.exitX = m.x; this.exitZ = m.z;
      }
      const e = this.exitIdx >= 0 ? exits[this.exitIdx] : null;
      this.exitTime += dt;
      const along = e ? exitAlong(e, m.x, m.z) : 0;
      if (!e || along >= e.out - k.exitDoneSlack || this.exitTime >= k.exitMaxSeconds) {
        this.exiting = false;
      } else {
        this.forced = true;
        if (!e.open && along < 0 && Math.abs(exitAcross(e, m.x, m.z)) > e.half * k.exitAlignShare) {
          this.forcedX = e.ix; this.forcedZ = e.iz;
        } else {
          this.forcedX = e.ox; this.forcedZ = e.oz;
        }
        this.exitStuckTime += dt;
        if (this.exitStuckTime >= k.exitStuckSeconds) {
          if (Math.hypot(m.x - this.exitX, m.z - this.exitZ) < this.cfg.stuckDistance) {
            this.orbitDir = -this.orbitDir;
            if (exits.length > 1) this.exitIdx = pickExit(this.home, sim, m.x, m.z, this.rng, k, this.exitIdx);
          }
          this.exitStuckTime = 0; this.exitX = m.x; this.exitZ = m.z;
        }
        return;
      }
    }
    const z = foreignZoneAt(this.nav, m.team, m.x, m.z);
    // [review S1] the time runs in any other doorway zone, also while it keeps out of the one it was sent away from
    if (z >= 0 && (this.avoidTimer <= 0 || z !== this.avoidZone)) this.campTime += dt;
    else this.campTime = Math.max(0, this.campTime - dt * k.campDecay);
    if (z >= 0 && this.campTime >= k.campMaxSeconds) {
      this.avoidZone = z;
      this.avoidTimer = k.campAvoidSeconds;
      this.campTime = 0;
    }
    if (this.avoidTimer > 0) {
      this.avoidTimer -= dt;
      const e = this.nav.exits[this.avoidZone];
      if (inZone(e, m.x, m.z, k.campAvoidMargin)) {
        // [review 6.5] away: straight out of the zone from its centre through the bot (the shortest way out, never
        // through the zone to a far goal); on the centre itself along the doorway's outward axis
        const dx = m.x - e.cx, dz = m.z - e.cz;
        const d = Math.hypot(dx, dz);
        const ux = d > k.groundEps ? dx / d : e.dx, uz = d > k.groundEps ? dz / d : e.dz;
        const reach = e.zoneR + k.campAvoidMargin + k.campLeaveExtra;
        const lim = sim.world.arena.half - sim.rules.mech.radius;
        this.forced = true;
        this.forcedX = clamp(e.cx + ux * reach, -lim, lim);
        this.forcedZ = clamp(e.cz + uz * reach, -lim, lim);
      }
    }
  }

  /**
   * [C126] Assembly visit (simple bots; full shopping = C130): walk into the nearest free zone of the own team, then send one
   * purchase per finished mounting (steelfrontShop.js botShopPick: the order of data shop.botOrder) until nothing better is
   * affordable, shopMaxSeconds passed or shopMaxTries commands brought no change (refused). Sets this.forced / forcedX /
   * forcedZ (to the zone's centre) and cmd.shopSlot / shopItem. No allocation.
   */
  shopWays(sim, cmd, dt) {
    const m = this.mech;
    const L = this.sf;
    const S = sim.shop;
    L.shopTime += dt;
    if (L.shopTime > STEELFRONT_AI.shopMaxSeconds || L.shopTries > STEELFRONT_AI.shopMaxTries) { L.shopping = false; return; }
    const mounting = fitLeft(sim, m.index) > 0;
    // [C130] the full bots buy by their role's plan (order, tiers, saving up)
    const pick = mounting ? -1 : (this.moba ? botShopPlan(sim, m.index, this.moba.buy) : botShopPick(sim, m.index));
    if (pick === 0) { L.shopping = false; return; }   // nothing better affordable: off to the lane
    const zone = zoneOf(sim, m.index);
    if (zone >= 0) {
      L.shopZone = zone;
      this.forced = true;   // stay inside while buying / mounting
      this.forcedX = S.zones[zone].x; this.forcedZ = S.zones[zone].z;
      if (mounting) return;
      // a command that changed nothing (no purchase answered it) counts as a try
      const now = loadoutStamp(sim, m.index);
      if (now === L.shopLoadout) L.shopTries++;
      else {
        L.shopLoadout = now; L.shopTries = 0;
        this.preferred = this.preferredRange();   // new arms: their ranges (like reset after a ride)
        this.coverOpts.aimY = m.def.aimY;
      }
      cmd.shopSlot = pickSlot(pick) + 1;
      cmd.shopItem = pickItem(pick);
      return;
    }
    const z = freeZoneFor(sim, m.index, m.x, m.z);
    if (z < 0) { L.shopping = false; return; }   // every zone of the team is taken: no waiting in line
    L.shopZone = z;
    this.forced = true;
    this.forcedX = S.zones[z].x; this.forcedZ = S.zones[z].z;
  }

  /** [C69] Is mech o behind its own light barrier (inside its bunker: cannot be reached or shot from outside)? */
  sheltered(o) {
    return this.nav !== null && interiorAt(this.nav, o.x, o.z) >= 0;
  }

  /** Reactor split by state (balance.energy.presets): engage = attack (balanced when hot), hide = shield, search = move */
  energy(sim, cmd) {
    const presets = sim.world.energy.presets;
    const m = this.mech;
    let p = presets.balanced;
    if (this.state === AI_STATE.COVER || this.state === AI_STATE.RETREAT) p = presets.defense;
    else if (this.state === AI_STATE.SEARCH) p = presets.speed;
    else if (this.state === AI_STATE.ENGAGE) {
      if (this.closingIn) p = presets.speed;   // running at a far target
      else p = m.heat < sim.world.heat.max * this.cfg.energyAttackBelowHeat ? presets.attack : presets.balanced;
    }
    // difficulty energyUse (C8): only that share of the preset's shift away from the even split (easy barely uses it)
    // (presets are weights: normalised to shares first)
    const u = this.diff.energyUse;
    const e = cmd.energy;
    if (u >= 1) { e.shield = p.shield; e.weapons = p.weapons; e.move = p.move; return; }
    const sum = p.shield + p.weapons + p.move;
    const n = sum > 0 ? 1 / sum : 0;
    e.shield = EVEN + (p.shield * n - EVEN) * u;
    e.weapons = EVEN + (p.weapons * n - EVEN) * u;
    e.move = EVEN + (p.move * n - EVEN) * u;
  }

  /** Lock-on weapons: press the lock button on the visible target (a press while locked on another one cancels it) */
  lockOn(sim, cmd, t) {
    const m = this.mech;
    if (!t || !this.visible || !lockWeapon(m) || this.target >= VEHICLE_REF) return;   // [C95] no lock on a vehicle
    // difficulty (C8): a longer look before the first press, a pause between presses (easy locks rarely)
    if (this.seeTime < this.diff.reactionTime + this.diff.lockDelay || this.lockTimer > 0) return;
    // only when a press can succeed: in lock range, the torso already on the target (no LOCK_FAILED spam)
    if (this.targetDist > lockWeapon(m).lockRange) return;
    if (Math.abs(angleDiff(m.legYaw + m.twist, this.wantYaw)) > this.diff.fireCone) return;
    if (Math.abs(m.pitch - this.wantPitch) > this.diff.fireCone) return;   // same aim test as fire()
    const right = m.lockState !== LOCK.NONE && m.lockTarget === this.target;
    if (!right && !m.lockHeld) {   // a press needs the button released in the tick before
      cmd.lockTarget = true;
      cmd.lockIndex = this.target;
      this.lockTimer = this.diff.lockRetrySeconds;
    }
  }

  updateTimers(dt) {
    const c = this.cfg;
    if (this.lockTimer > 0) this.lockTimer -= dt;
    if (this.missileTimer > 0) this.missileTimer -= dt;
    this.orbitTimer -= dt;
    if (this.orbitTimer <= 0) {
      this.orbitDir = -this.orbitDir;
      this.orbitTimer = this.rng.range(c.orbitFlipSeconds[0], c.orbitFlipSeconds[1]);
    }
    // aim error: drifts towards a random offset that is re-rolled every aimWanderSeconds
    this.wanderTimer -= dt;
    if (this.wanderTimer <= 0) {
      this.wanderTimer = c.aimWanderSeconds * this.rng.range(1 - c.wanderJitter, 1 + c.wanderJitter);
      const e = this.diff.aimError;
      this.errTargetYaw = this.rng.range(-e, e);
      this.errTargetPitch = this.rng.range(-e, e) * c.errPitchShare;
    }
    const k = Math.min(1, c.aimWanderRate * dt);
    this.errYaw += (this.errTargetYaw - this.errYaw) * k;
    this.errPitch += (this.errTargetPitch - this.errPitch) * k;
    if (this.bursting) {
      this.burstTimer -= dt;
      if (this.burstTimer <= 0 && this.diff.burstPause > 0) { this.bursting = false; this.burstTimer = this.diff.burstPause; }
    } else {
      this.burstTimer -= dt;
      if (this.burstTimer <= 0) { this.bursting = true; this.burstTimer = this.diff.burstSeconds; }
    }
  }

  // ------------------------------------------------------------------ perception / decisions (every thinkSeconds)
  perceive(sim) {
    const m = this.mech;
    const step = this.cfg.thinkSeconds;
    const arena = sim.world.arena;
    const ex = m.x, ey = sim.rules.mech.eyeHeight + groundAt(arena, m.x, m.z) + m.alt, ez = m.z;   // [C69] bunker ground, [C86] + alt
    const range2 = this.diff.sightRange * this.diff.sightRange;
    // block C20, free for all: the mech that hit it lately (threatMemorySeconds) counts as nearer by threatDistanceShare
    // (squared on the squared distances) - the most dangerous foe before a merely closer one. Teams: nearest only.
    const c = this.cfg;
    const threat = sim.match.ffa && c.threatMemorySeconds > 0 && m.lastHitBy >= 0
      && (sim.tick - m.lastHitTick) * sim.dt <= c.threatMemorySeconds ? m.lastHitBy : -1;
    const threatShare2 = threat >= 0 ? c.threatDistanceShare * c.threatDistanceShare : 1;
    let seen = -1, seenD = Infinity, seenScore = Infinity, any = -1, anyD = Infinity;
    for (let i = 0; i < sim.mechs.length; i++) {
      const o = sim.mechs[i];
      if (!o.alive || o.team === m.team || !mayTarget(m, o)) continue;   // [C92] campaign: protected / neutral / offstage
      if (this.sheltered(o)) continue;   // [C69] behind its own barrier: not a target, not hunted
      const dx = o.x - ex, dz = o.z - ez;
      const d = dx * dx + dz * dz;
      if (!botSees(sim.world.act, o, m.team, d)) continue;   // [C86] cloaked and farther than bots.seeDistance: unseen
      const oy = o.def.aimY + groundAt(arena, o.x, o.z) + o.alt;   // [C86] + its height (a jump, a roof)
      if (this.moba && this.moba.skipTarget(sim, o.x, o.z, d)) continue;   // [C130] under an uncovered enemy tower
      if (d < anyD) { anyD = d; any = i; }
      const score = i === threat ? d * threatShare2 : d;
      if (d > range2 || score >= seenScore) continue;
      if (lineOfSight(sim, ex, ey, ez, o.x, oy, o.z, this.hit)) {
        seen = i; seenD = d; seenScore = score;
      }
    }
    // [C95] campaign vehicles of other sides: counted mechTargetDistanceShare farther (mechs are fought first)
    const vs = sim.vehicles;
    if (vs) {
      // [C124] Steelfront: the wave tanks count like mechs (the nearest wins; STEELFRONT_AI.vehicleDistanceShare)
      const share = this.sf ? STEELFRONT_AI.vehicleDistanceShare : vs.rules.mechTargetDistanceShare;
      const share2 = share * share;
      for (let i = 0; i < vs.list.length; i++) {
        const o = vs.list[i];
        if (!o.alive || o.team === m.team || !mayTarget(m, o) || this.sheltered(o)) continue;
        const dx = o.x - ex, dz = o.z - ez;
        const d = dx * dx + dz * dz;
        // [C130] last hits first (low HP tanks count nearer); none under an uncovered enemy tower
        if (this.moba && this.moba.skipTarget(sim, o.x, o.z, d)) continue;
        const score = d * share2 * (this.moba ? this.moba.vehicleShare2(o) : 1);
        if (score < anyD) { anyD = score; any = VEHICLE_REF + i; }
        if (d > range2 || score >= seenScore) continue;
        if (lineOfSight(sim, ex, ey, ez, o.x, o.y + o.def.aimY, o.z, this.hit)) {
          seen = VEHICLE_REF + i; seenD = d; seenScore = score;
        }
      }
    }
    // [C123] Steelfront: enemy structures (a main building only once it can be damaged) - seen when the sight ray from the eye
    // ends on the structure's own box (it is an obstacle); counted structureDistanceShare x their distance
    const sfs = this.sf ? sim.steelfront.list : null;
    if (sfs) {
      const share2 = STEELFRONT_AI.structureDistanceShare * STEELFRONT_AI.structureDistanceShare;
      const obstacles = arena.obstacles;
      for (let i = 0; i < sfs.length; i++) {
        const s = sfs[i];
        if (!s.alive || s.team === m.team || (s.kind === SF_KIND.CORE && !coreExposed(sim, s.team))) continue;
        const dx = s.x - ex, dz = s.z - ez;
        const d = dx * dx + dz * dz;
        if (this.moba && !this.moba.structureAllowed(sim, i, d)) continue;   // [C130] a tower only while own tanks cover it
        const score = d * share2;
        if (score < anyD) { anyD = score; any = SF_REF + i; }
        if (d > range2 || score >= seenScore) continue;
        const struck = castSegment(sim, ex, ey, ez, s.x, s.def.aimY, s.z, TEAM.NONE, this.hit);
        if (!struck || (this.hit.surface === SURFACE.OBSTACLE && obstacles[this.hit.index]?.sf === i)) {
          seen = SF_REF + i; seenD = d; seenScore = score;
        }
      }
    }
    // [C130] jungle monsters (C125 question 4): one that goes for a mech of this team, or one of the camp / boss of the
    // bot's mode; counted bots.jungle.monsterShare x their distance; only when seen (never hunted once out of sight)
    let monId = 0;
    if (this.moba && sim.jungle && sim.monsters) {
      const list = sim.monsters.list;
      const share2 = this.moba.monsterShare2;
      for (let i = 0; i < list.length; i++) {
        const o = list[i];
        if (!o.alive) continue;
        const dx = o.x - ex, dz = o.z - ez;
        const d = dx * dx + dz * dz;
        const score = d * share2;
        if (d > range2 || score >= seenScore || !this.moba.monsterRelevant(sim, i, o)) continue;
        if (lineOfSight(sim, ex, ey, ez, o.x, monsterAimY(sim, o), o.z, this.hit)) {
          seen = MON_REF + i; seenD = d; seenScore = score; monId = o.id;
        }
      }
    }
    if (seen >= 0) {
      if (seen !== this.target || (seen >= MON_REF && monId !== this.moba.monId)) this.seeTime = 0;
      if (seen >= MON_REF) this.moba.monId = monId;   // [C130] the monster's id (a reused pool slot is another target)
      this.target = seen;
      this.visible = true;
      this.seeTime += step;
      this.lostTime = 0;
      const t = this.bodyOf(sim, seen);
      this.hasLastSeen = true;
      this.lastSeenX = t.x; this.lastSeenZ = t.z;
      this.targetDist = this.surfaceDist(Math.sqrt(seenD), t);
    } else {
      this.visible = false;
      this.seeTime = 0;
      this.lostTime += step;
      const cur = this.bodyOf(sim, this.target);
      // [C100] cur.team === m.team: a campaign side action made the old target a team mate
      // [C130] a jungle monster out of sight is never hunted (>= MON_REF: Steelfront bots only)
      if (!cur || !cur.alive || cur.team === m.team || this.sheltered(cur) || !mayTarget(m, cur) || this.target >= MON_REF) { this.target = any; this.hasLastSeen = false; }
      if (this.target >= 0) {
        const t = this.bodyOf(sim, this.target);
        this.targetDist = this.surfaceDist(Math.hypot(t.x - m.x, t.z - m.z), t);
      }
    }
  }

  /** [C123] Distance to a target's surface: a structure's footprint radius off its centre distance (mechs: as it is) */
  surfaceDist(d, t) {
    return this.target >= SF_REF ? Math.max(0, d - t.radius) : d;
  }

  /**
   * [C123] Steelfront lane goal: the next point of the bot's lane from its own end (team 0 from points[0], team 1 from the
   * last point) not reached yet (STEELFRONT_AI.laneArriveDistance), after the last one the enemy main building
   */
  laneGoal(sim) {
    const m = this.mech;
    const L = this.sf;
    // [C123 round 2] outnumbered around it (STEELFRONT_AI.pressRadius): back to the nearest own standing structure of its
    // lane (its towers cover it) - else on along the lane / at the nearest enemy structure
    if (this.outnumbered(sim) && this.goalAtOwn(sim)) return;
    const pts = sim.world.steelfront.lanes[L.lane].points;
    const n = pts.length;
    const r2 = STEELFRONT_AI.laneArriveDistance * STEELFRONT_AI.laneArriveDistance;
    if (sim.vehicles?.waves && this.keepWithWave(sim, pts, r2)) return;   // [C124]
    while (L.wp < n) {
      const p = pts[m.team === 0 ? L.wp : n - 1 - L.wp];
      const dx = p.x - m.x, dz = p.z - m.z;
      if (dx * dx + dz * dz > r2) { this.goalX = p.x; this.goalZ = p.z; this.hasGoal = true; return; }
      L.wp++;
    }
    // past the lane's end: the nearest enemy structure it can damage (its lane first, then any; the main building once exposed)
    const list = sim.steelfront.list;
    let best = -1, bestD = Infinity, bestLane = false;
    for (let i = 0; i < list.length; i++) {
      const s = list[i];
      if (!s.alive || s.team === m.team || (s.kind === SF_KIND.CORE && !coreExposed(sim, s.team))) continue;
      const onLane = s.lane === L.lane;
      const d = (s.x - m.x) * (s.x - m.x) + (s.z - m.z) * (s.z - m.z);
      if ((onLane && !bestLane) || (onLane === bestLane && d < bestD)) { best = i; bestD = d; bestLane = onLane; }
    }
    const s = best >= 0 ? list[best] : structureBody(sim, coreOf(sim, m.team === 0 ? 1 : 0));
    if (s) { this.goalX = s.x; this.goalZ = s.z; this.hasGoal = true; } else this.hasGoal = false;
  }

  /**
   * [C124] Tank waves: before the round's first wave the bot waits at its lane's own end (the wave appears there); later,
   * while a tank of its team drives its lane, it never walks more than STEELFRONT_AI.waveLead m ahead of the foremost one
   * (it stands until the wave catches up). True = the goal is set (or it holds); false = the normal lane walk.
   */
  keepWithWave(sim, pts, r2) {
    const m = this.mech;
    const L = this.sf;
    if (wavesStarted(sim) === 0) {
      const p = pts[m.team === 0 ? 0 : pts.length - 1];
      const dx = p.x - m.x, dz = p.z - m.z;
      if (dx * dx + dz * dz > r2) { this.goalX = p.x; this.goalZ = p.z; this.hasGoal = true; } else this.hasGoal = false;
      return true;
    }
    const front = waveFront(sim, m.team, L.lane);
    if (front < 0) return false;   // no own tank on the lane: on alone (C123)
    const at = laneProgress(sim, m.team, L.lane, m.x, m.z);
    if (this.moba === null) {
      if (at <= front + STEELFRONT_AI.waveLead) return false;
      this.hasGoal = false;        // ahead of its wave: wait for it
      return true;
    }
    // [C130 round 5] a Steelfront bot keeps bots.lane.behindWave m behind its foremost tank (the tanks take the enemy
    // tanks' and towers' fire; QA round 4: lane bots died before their last hit). Ahead of the tank itself (its wave
    // fell back / died): back towards the previous lane point; in between: hold and fight from there.
    const behind = this.moba.P.lane.behindWave;
    if (at <= front - behind) return false;
    if (at > front) {
      const n = pts.length;
      const k = L.wp > 0 ? L.wp - 1 : 0;
      const p = pts[m.team === 0 ? k : n - 1 - k];
      this.goalX = p.x; this.goalZ = p.z; this.hasGoal = true;
      return true;
    }
    this.hasGoal = false;
    return true;
  }

  /** [C123 round 2] More living enemy mechs than own (itself included) within STEELFRONT_AI.pressRadius? */
  outnumbered(sim) {
    const m = this.mech;
    const r2 = STEELFRONT_AI.pressRadius * STEELFRONT_AI.pressRadius;
    let own = 0, foes = 0;
    const mechs = sim.mechs;
    for (let i = 0; i < mechs.length; i++) {
      const o = mechs[i];
      if (!o.alive || o.arriving > 0) continue;
      const dx = o.x - m.x, dz = o.z - m.z;
      if (dx * dx + dz * dz > r2) continue;
      if (o.team === m.team) own++; else foes++;
    }
    return foes > own;
  }

  /**
   * [C123 round 2] Goal = the nearest own standing tower / generator of its lane (none: its main building); false = none
   * at all. Already beside it (laneArriveDistance): no goal (it holds there and fights from cover of the towers).
   */
  goalAtOwn(sim) {
    const m = this.mech;
    const list = sim.steelfront.list;
    let best = -1, bestD = Infinity;
    for (let i = 0; i < list.length; i++) {
      const s = list[i];
      if (!s.alive || s.team !== m.team || (s.lane !== this.sf.lane && s.kind !== SF_KIND.CORE)) continue;
      const d = (s.x - m.x) * (s.x - m.x) + (s.z - m.z) * (s.z - m.z);
      // the main building only when the lane has nothing standing (any lane structure beats it)
      const key = s.kind === SF_KIND.CORE ? d + CORE_LAST : d;
      if (key < bestD) { best = i; bestD = key; }
    }
    if (best < 0) return false;
    const s = list[best];
    const near = STEELFRONT_AI.laneArriveDistance + s.radius;
    if ((s.x - m.x) * (s.x - m.x) + (s.z - m.z) * (s.z - m.z) <= near * near) this.hasGoal = false;
    else { this.goalX = s.x; this.goalZ = s.z; this.hasGoal = true; }
    return true;
  }

  decide(sim) {
    const m = this.mech;
    const def = m.def;
    const c = this.cfg;
    const d = this.diff;
    this.preferred = this.preferredRange();
    this.coverTimer -= c.thinkSeconds;
    this.goalStatic = false;   // [C130] set below by the Steelfront goals of fixed places
    const coreShare = m.partHp[def.corePart] / def.parts[def.corePart].hp;
    const heatShare = m.heat / sim.world.heat.max;
    const t = this.bodyOf(sim, this.target);

    // retreat: limited in time (then back to the fight once cooled down), not again before the cooldown
    if (this.state === AI_STATE.RETREAT) this.retreatTime += c.thinkSeconds;
    if (this.retreatCooldown > 0) this.retreatCooldown -= c.thinkSeconds;
    const retreating = this.state === AI_STATE.RETREAT
      && !(this.retreatTime >= c.retreatMaxSeconds && heatShare <= c.coverExitHeatShare);
    const wantsRetreat = d.retreatBelow > 0 && coreShare < d.retreatBelow && this.retreatCooldown <= 0;

    // [C101] a raging campaign boss (boss.js phase rage): never covers / retreats, closes in to bossRageRangeShare
    const rage = m.bossRage === true;
    if (rage) this.preferred *= sim.campaign?.plan.rules.bossRageRangeShare ?? 1;
    let state;
    if (!t) state = AI_STATE.IDLE;
    else if (!rage && (retreating || (this.state !== AI_STATE.RETREAT && wantsRetreat))) state = AI_STATE.RETREAT;
    else if (!rage && this.state === AI_STATE.COVER && heatShare > c.coverExitHeatShare) state = AI_STATE.COVER;
    else if (!rage && this.visible && heatShare >= d.coverHeatShare) state = AI_STATE.COVER;
    else state = this.visible ? AI_STATE.ENGAGE : AI_STATE.SEARCH;

    if (state !== this.state) {
      this.hasCover = false;
      this.coverTimer = 0;
      if (this.state === AI_STATE.RETREAT) this.retreatCooldown = c.retreatCooldownSeconds;
      this.retreatTime = 0;
    }
    this.state = state;

    if (state === AI_STATE.COVER || state === AI_STATE.RETREAT) {
      if (!this.hasCover || this.coverTimer <= 0) {
        const tx = this.visible ? t.x : this.lastSeenX;
        const tz = this.visible ? t.z : this.lastSeenZ;
        this.hasCover = findCover(sim, m.x, m.z, tx, tz, state === AI_STATE.RETREAT, this.coverOpts, this.hit, this.cover);
        this.coverTimer = c.coverRecheckSeconds;
      }
      if (this.hasCover) { this.goalX = this.cover.x; this.goalZ = this.cover.z; this.hasGoal = true; }
      else this.hasGoal = false;
    } else if (state === AI_STATE.SEARCH) {
      if (this.hasLastSeen && this.lostTime < c.memorySeconds
        && Math.hypot(this.lastSeenX - m.x, this.lastSeenZ - m.z) > c.arriveDistance) {
        this.goalX = this.lastSeenX; this.goalZ = this.lastSeenZ;
        this.hasGoal = true;
      } else if (this.sf) {
        // [C123] Steelfront: no fresh trace - on along the lane (never hunts across the map); [C130] or the mode's place
        if (!this.moba?.searchGoal(sim, this)) this.laneGoal(sim);
        this.goalStatic = this.moba !== null;
      } else {
        this.goalX = t.x; this.goalZ = t.z;   // hunt: it knows roughly where the enemy is
        this.hasGoal = true;
      }
    } else if (state === AI_STATE.IDLE && this.sf) {
      // [C123] Steelfront: nothing known - along the lane to the enemy main building; [C130] or the mode's place
      if (!this.moba?.searchGoal(sim, this)) this.laneGoal(sim);
      this.goalStatic = this.moba !== null;
    } else if (state === AI_STATE.IDLE && this.nav) {
      // [C69] no target (every enemy down, riding or in its bunker): patrol instead of standing
      this.patrolTimer -= c.thinkSeconds;
      const k = this.tk;
      if (!this.hasPatrol || this.patrolTimer <= 0
        || Math.hypot(this.patrol.x - m.x, this.patrol.z - m.z) < k.patrolArrive) {
        patrolPoint(this.nav, sim, m.team, this.rng, k, this.patrol);
        this.hasPatrol = true;
        this.patrolTimer = k.patrolMaxSeconds;
      }
      this.goalX = this.patrol.x; this.goalZ = this.patrol.z;
      this.hasGoal = true;
    } else {
      this.hasGoal = false;
    }
    // [C92 QA] campaign ally (mech.followPlayer): while it sees no enemy it does not hunt / patrol away - it walks back to
    // the player when farther than the mission's allyFollowDistance, else it holds its place
    if (m.followPlayer && !this.visible && (state === AI_STATE.SEARCH || state === AI_STATE.IDLE)) {
      // [C94 review 4.3] the player, not mech 0: on foot the pedestrian (mech 0 is offstage / parked), else mech 0
      const far = sim.campaign?.plan.rules.allyFollowDistance ?? 0;
      if (far > 0 && !playerDown(sim) && (sim.onFoot?.active || !sim.player.offstage)) {
        const px = playerX(sim), pz = playerZ(sim);
        const away = Math.hypot(px - m.x, pz - m.z) > far;
        this.hasGoal = away;
        if (away) { this.goalX = px; this.goalZ = pz; }
        this.hasPatrol = false;
      }
    }
    if (state !== AI_STATE.IDLE) this.hasPatrol = false;
  }

  // ------------------------------------------------------------------ legs
  move(sim, cmd, t, dt) {
    const m = this.mech;
    const c = this.cfg;
    const k = this.k;
    let heading = m.legYaw;
    let walk = false;
    let sprint = false;
    let threat = NaN;    // bearing to the threat (walk backwards when heading away from it)
    this.closingIn = false;

    if (t) threat = yawOf(t.x - m.x, t.z - m.z);
    if (this.forced) {
      // [C69] out of the bunker / away from a doorway: walks (sprints) there in any state, torso stays on the threat
      const dx = this.forcedX - m.x, dz = this.forcedZ - m.z;
      walk = dx * dx + dz * dz > c.coverArriveDistance * c.coverArriveDistance;
      heading = yawOf(dx, dz);
      // [C130] a fixed place behind walls (jungle camp, den, zone): along the grid way
      if (this.moba?.forcedStatic) heading = this.routeHeading(sim, this.forcedX, this.forcedZ, heading);
      sprint = true;
      if (!this.visible) threat = NaN;
    } else switch (this.state) {
      case AI_STATE.ENGAGE: {
        if (this.targetDist - this.preferred > c.closeInBeyond) {
          // far too far (a short-range mech, a target that backs off): run at it instead of circling at walking pace
          this.closingIn = true;
          heading = wrapAngle(threat + this.orbitDir * k.approach);
          walk = true;
          sprint = true;
          break;
        }
        const s = clamp((this.targetDist - this.preferred) / c.rangeBand, -1, 1);
        const off = s >= 0 ? lerp(k.orbit, k.approach, s) : lerp(k.orbit, k.backOff, -s);
        heading = wrapAngle(threat + this.orbitDir * off);
        walk = true;
        break;
      }
      case AI_STATE.IDLE:     // [C69] patrol goal (hasGoal only in a team deathmatch; else it stands as before)
      case AI_STATE.SEARCH:
      case AI_STATE.COVER:
      case AI_STATE.RETREAT: {
        if (this.hasGoal) {
          const dx = this.goalX - m.x, dz = this.goalZ - m.z;
          const dist = Math.sqrt(dx * dx + dz * dz);
          // a cover point must really be reached (it is only coverMargin + radius behind the obstacle)
          walk = dist > (this.state === AI_STATE.SEARCH ? c.arriveDistance : c.coverArriveDistance);
          heading = yawOf(dx, dz);
          if (this.goalStatic && this.moba) heading = this.routeHeading(sim, this.goalX, this.goalZ, heading);   // [C130]
          sprint = dist > c.sprintBeyond || this.state === AI_STATE.RETREAT;
          if (this.state === AI_STATE.SEARCH) threat = NaN;   // searching: legs lead, the torso looks around
        } else if (t && this.state !== AI_STATE.SEARCH) {
          heading = wrapAngle(threat + this.orbitDir * k.backOff);   // no cover: back off while facing it
          walk = true;
        }
        break;
      }
      default: break;
    }
    sprint = sprint && m.heat < sim.world.heat.max * c.sprintHeatShare;

    cmd.legsAlign = false;
    cmd.strafe = 0;
    let reverse = false;
    if (walk) {
      const look = Math.max(c.feelerMin, Math.hypot(m.speed, m.strafeSpeed) * c.feelerSeconds);
      heading = steer(sim, m.x, m.z, heading, look, sim.rules.mech.radius, k.feelerStep, c.feelerSteps,
        this.orbitDir, c.feelerRadiusShare, m.team);   // [C69] other teams' barriers are walls
      if (this.state === AI_STATE.ENGAGE && !this.forced && !this.closingIn && c.engageStrafe && m.def.strafeSpeed > 0 && !Number.isNaN(threat)) {
        this.reversing = false;
        this.strafeTowards(cmd, threat, heading);
        return this.checkStuck(dt);
      }
      // [C126 round 3] hysteresis: a heading hovering at reverseBeyondDeg from the threat (cover / back-off direction, feelers)
      // switched forward / backward every tick - legs turned 180° back and forth and the bot stood (QA: 350 s, 820 s)
      if (!Number.isNaN(threat)) {
        const off = Math.abs(angleDiff(threat, heading));
        reverse = this.reversing ? off > k.reverse - k.reverseBand : off > k.reverse + k.reverseBand;
      }
    }
    this.reversing = reverse;
    // standing: legs face the threat (keeps it in torso reach), else stay
    const standYaw = Number.isNaN(threat) ? m.legYaw : threat;
    const legHeading = reverse ? wrapAngle(heading + Math.PI) : (walk ? heading : standYaw);
    const diff = angleDiff(m.legYaw, legHeading);
    cmd.turn = clamp(-diff * c.turnGain, -1, 1);
    let throttle = 0;
    if (walk) {
      const ad = Math.abs(diff);
      throttle = ad > k.turnInPlace ? c.turnThrottle : Math.max(c.minThrottle, Math.cos(ad));
      if (reverse) throttle = -throttle;
    }
    cmd.throttle = throttle;
    cmd.sprint = sprint && throttle > 0 && Math.abs(diff) < k.sprintAlign;
    this.checkStuck(dt, walk);
  }

  /** [C130] Heading to a fixed place along the Steelfront walking grid (MobaPlan.routeTo; straight when near / free) */
  routeHeading(sim, gx, gz, heading) {
    const m = this.mech;
    this.moba.routeTo(sim, gx, gz);
    const dx = this.moba.carrot.x - m.x, dz = this.moba.carrot.z - m.z;
    return dx * dx + dz * dz > 0 ? yawOf(dx, dz) : heading;
  }

  /**
   * Circling with a side step: the legs face the threat (torso reach and the leg armour towards it) and the walk
   * heading is split into throttle (forward) and strafe (+ = right), scaled so the larger one is 1.
   */
  strafeTowards(cmd, threat, heading) {
    const m = this.mech;
    const diff = angleDiff(m.legYaw, threat);
    cmd.turn = clamp(-diff * this.cfg.turnGain, -1, 1);
    const rel = angleDiff(m.legYaw, heading);   // heading relative to the legs (+ = left)
    const fwd = Math.cos(rel), side = -Math.sin(rel);
    const scale = 1 / Math.max(Math.abs(fwd), Math.abs(side));
    cmd.throttle = fwd * scale;
    cmd.strafe = side * scale;
    cmd.sprint = false;
  }

  /** Stuck: walking but hardly moving -> try the other way round / a new cover point */
  checkStuck(dt, walk = true) {
    const m = this.mech;
    const c = this.cfg;
    this.stuckTimer += dt;
    if (this.stuckTimer >= c.stuckSeconds) {
      const moved = Math.hypot(m.x - this.stuckX, m.z - this.stuckZ);
      if (walk && moved < c.stuckDistance) {
        this.orbitDir = -this.orbitDir; this.hasCover = false; this.coverTimer = 0;
        this.patrolTimer = 0;   // [C69] a blocked patrol point: the next decision draws another
      }
      this.stuckTimer = 0;
      this.stuckX = m.x; this.stuckZ = m.z;
    }
  }

  // ------------------------------------------------------------------ torso
  aim(sim, cmd, t, dt) {
    const m = this.mech;
    const def = m.def;
    const mechShape = sim.rules.mech;
    const remembered = t && (this.visible || (this.hasLastSeen && this.lostTime < this.cfg.memorySeconds));
    this.leadDist = 0;
    if (remembered) {
      let px, pz;
      if (this.visible) {
        px = t.x; pz = t.z;
        const speed = this.shotSpeed();
        if (speed > 0 && this.diff.leadTarget > 0) {
          const lead = (this.targetDist / speed) * this.diff.leadTarget / dt;   // target displacement per tick x ticks
          px += (t.x - t.prevX) * lead;
          pz += (t.z - t.prevZ) * lead;
          this.leadDist = Math.sqrt((px - t.x) * (px - t.x) + (pz - t.z) * (pz - t.z));   // [C149 round 2] fire() holds a hitscan arm
        }
      } else {
        px = this.lastSeenX; pz = this.lastSeenZ;
      }
      const dx = px - m.x, dz = pz - m.z;
      const horiz = Math.sqrt(dx * dx + dz * dz);
      this.wantYaw = wrapAngle(yawOf(dx, dz) + this.errYaw);
      // [C69] both heights over the bunker ground under them (floor -5 / ramp, C68 groundAt; 0 elsewhere)
      const arena = sim.world.arena;
      // [C86 review] + both heights over that ground (a jump, a roof); an unseen target: its height is not known
      const rise = t.def.aimY + groundAt(arena, px, pz) + (this.visible ? t.alt : 0)
        - mechShape.eyeHeight - groundAt(arena, m.x, m.z) - m.alt;
      this.wantPitch = Math.atan2(rise, Math.max(horiz, this.cfg.aimMinDistance)) + this.errPitch;
    } else {
      this.wantYaw = m.legYaw;   // nothing known: look where it walks
      this.wantPitch = 0;
    }
    const rate = this.diff.aimRateShare * dt;
    this.aimYaw = approachAngle(this.aimYaw, this.wantYaw, def.twistRate * rate);
    this.aimYaw = clampAngleAround(this.aimYaw, m.legYaw, def.twistMax);
    this.aimPitch = approach(this.aimPitch, clamp(this.wantPitch, -def.pitchDown, def.pitchUp), def.pitchRate * rate);
    cmd.aimYaw = this.aimYaw;
    cmd.aimPitch = this.aimPitch;
  }

  // ------------------------------------------------------------------ weapons
  /** A missile left since the last tick (lock weapon's firedTick changed): the difficulty's missilePause starts (C8) */
  watchMissiles(sim) {
    const arms = this.mech.arms;
    for (let i = 0; i < arms.length; i++) {
      const arm = arms[i];
      if (arm.weapon.lockTime <= 0 || arm.firedTick === this.missileFiredTick) continue;
      this.missileFiredTick = arm.firedTick;
      if (arm.firedTick >= 0) this.missileTimer = this.diff.missilePause - (sim.tick - arm.firedTick) * sim.dt;
    }
  }

  fire(sim, cmd, t, dt) {
    const m = this.mech;
    const d = this.diff;
    this.watchMissiles(sim);
    if (!t || !this.visible || this.seeTime < d.reactionTime || m.overheated) return;
    const torsoYaw = m.legYaw + m.twist;
    // shooting weapons: the torso on the (error-offset) aim point
    const aimed = Math.abs(angleDiff(torsoYaw, this.wantYaw)) <= d.fireCone && Math.abs(m.pitch - this.wantPitch) <= d.fireCone;
    // melee: the swing aims itself at a foe inside its reach and assist cone (weapons.js stepMelee), so it needs the
    // target there now - not the narrow fire cone, which a circling target at arm's length keeps leaving (torso lag)
    const dx = t.x - m.x, dz = t.z - m.z;
    const centre = Math.sqrt(dx * dx + dz * dz);
    const dist = this.surfaceDist(centre, t);   // [C123] a structure: to its surface (mechs: the centre distance)
    const front = centre > 0 ? (-Math.sin(torsoYaw) * dx - Math.cos(torsoYaw) * dz) / centre : 1;   // cos of the bearing off the torso
    const structure = this.target >= SF_REF;   // [C123] no lock on a structure: missiles fly straight at it
    // [C130] Steelfront bots: no lock on a tank either (lockOn skips vehicles) - missiles fly straight at it. QA C130:
    // earth's lane bots (T1 RocketVolley) never fired at the wave and earned 2-3 money / min. Campaign vehicles unchanged.
    const straight = structure || (this.moba !== null && this.target >= VEHICLE_REF);
    const heatCap = sim.world.heat.max * d.heatStopShare;
    // [C150] melee swings by the rule of stepMelee's assist (weapons.js meleeGap): a vehicle by its envelope (def.radius)
    // whatever its height (a low tank under the bot); a mech by its centre within reach; a jungle monster by its centre
    // within reach + its radius (round 4: as the simulation, centre in the cone). A Steelfront structure keeps C123 below.
    // [C150] refs: < VEHICLE_REF mech, < SF_REF vehicle, < MON_REF structure, else a jungle monster (MobaBrain)
    const sfStructure = structure && !(this.moba !== null && this.target >= MON_REF);
    const isVehicle = this.target >= VEHICLE_REF && this.target < SF_REF;
    const bodyR = isVehicle ? t.def.radius : 0;                                    // envelope: vehicles only
    const reachAdd = !sfStructure && this.target >= SF_REF ? t.radius : 0;          // a monster: reach to its body
    const fx = -Math.sin(torsoYaw), fz = -Math.cos(torsoYaw);
    // [C150 round 3] a vehicle above MELEE_ASSIST.maxAbove over the bot's feet (a campaign aircraft) is out of the blow's
    // reach (stepMelee skips it): no swing into the air
    const tooHigh = isVehicle && t.y > groundAt(sim.world.arena, m.x, m.z) + m.alt + MELEE_ASSIST.maxAbove;
    for (let i = 0; i < m.arms.length; i++) {
      const arm = m.arms[i];
      const w = arm.weapon;
      if (!arm.alive || arm.reloadTimer > 0 || arm.mount.shieldRaise) continue;   // [C108] its trigger raises the shield
      if (w.kind === WEAPON_KIND.melee) {
        // a fresh press per swing, the target in reach (+ body radius, as stepMelee) and in the cone
        // [C123] a structure: no assist (the blow flies w.reach along the aim), so its surface must be within w.reach
        if (arm.swingHeld || arm.cooldown > 0 || tooHigh) continue;
        if (sfStructure ? dist > w.reach || front < w.meleeCos
          : meleeGap(w.reach + sim.rules.mech.radius + reachAdd, dx, dz, bodyR, fx, fz, w.meleeCos) === Infinity) continue;
      } else if (!aimed || this.targetDist > w.range) continue;
      // [C149 round 2] a hitscan arm (sniper) hits where the torso points NOW: while the torso leads a moving target for a
      // projectile arm (aim(): shotSpeed of the first projectile arm) by more than the target's size it would miss - hold it
      else if (this.leadDist > 0 && isShotRay(w) && this.leadDist > (t.def?.bound ?? sim.rules.mech.radius)) continue;
      // running at a far target: keeps its heat for the fight (no long shots that would send it to cover)
      else if (this.closingIn && this.targetDist > w.optimalRange) continue;
      if (m.heat + w.heatPerShot + w.heatPerSec * this.cfg.laserHeatLookahead > heatCap) continue;
      if (w.kind === WEAPON_KIND.rapid && d.burstSeconds > 0 && !this.bursting) continue;
      // missiles only on a lock of this target, and not during the difficulty's pause after a missile (C8)
      // [C130 round 5] Steelfront: the pause only against mechs (tanks / structures / monsters: none - QA round 4: an earth
      // lane bot fired 9 missiles in 6 min and never got a last hit)
      if (w.lockTime > 0 && ((this.missileTimer > 0 && !(this.moba !== null && this.target >= VEHICLE_REF)) || (!straight && !(m.lockState === LOCK.LOCKED && m.lockTarget === this.target)))) continue;
      cmd[arm.mount.trigger] = true;
    }
  }
}
