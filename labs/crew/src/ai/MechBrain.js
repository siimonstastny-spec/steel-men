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
//
// Factory for ArenaSim: createBrain(sim, mech) -> { reset(sim), think(sim, cmd, dt), hash(add) }

import { Rng, seedFrom } from '../sim/Rng.js';
import { angleDiff, approach, approachAngle, clamp, clampAngleAround, lerp, wrapAngle, yawOf, DEG_TO_RAD } from '../sim/math.js';
import { createHit } from '../sim/raycast.js';
import { WEAPON_KIND } from '../sim/world.js';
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

export const AI_STATE = Object.freeze({ IDLE: 0, SEARCH: 1, ENGAGE: 2, COVER: 3, RETREAT: 4 });
const EVEN = 1 / 3;   // even reactor split (energy.js)


/**
 * Factory passed to ArenaSim ({ createBrain }); block C24: the Defense mode (match.coop) gets allied bots (DefenseBrain);
 * [C110] Monster Hunter (match.hunter) its own subclass (HunterBrain: Defense unchanged)
 */
export function createBrain(sim, mech) {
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
    this.reset(sim);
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
    this.lockTimer = 0;         // s until the next lock press may come (difficulty lockRetrySeconds, C8)
    this.missileTimer = 0;      // s until missiles may fire again (difficulty missilePause, C8)
    this.missileFiredTick = -1; // firedTick of the missile arm last seen (a change = a missile left)
    resetShieldState(this.shield);   // [C108]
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
    add(this.bursting ? 1 : 0); add(this.retreatTime); add(this.retreatCooldown);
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
    const cur = targetBody(sim, this.target);   // [C95] a mech or a campaign vehicle
    if (cur && (!cur.alive || this.sheltered(cur) || this.lostCloaked(sim, cur)) && this.thinkTimer > 0) {
      this.visible = false;
      this.thinkTimer = 0;
    }
    if (this.thinkTimer <= 0) {
      this.thinkTimer += this.cfg.thinkSeconds;
      this.perceive(sim);
      this.decide(sim);
    }
    const t = targetBody(sim, this.target);
    this.updateTimers(dt);
    this.forced = false;
    if (this.nav) this.bunkerWays(sim, dt);   // [C69] out of the own bunker, away from other teams' doorways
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
      const share2 = vs.rules.mechTargetDistanceShare * vs.rules.mechTargetDistanceShare;
      for (let i = 0; i < vs.list.length; i++) {
        const o = vs.list[i];
        if (!o.alive || o.team === m.team || !mayTarget(m, o) || this.sheltered(o)) continue;
        const dx = o.x - ex, dz = o.z - ez;
        const d = dx * dx + dz * dz;
        const score = d * share2;
        if (score < anyD) { anyD = score; any = VEHICLE_REF + i; }
        if (d > range2 || score >= seenScore) continue;
        if (lineOfSight(sim, ex, ey, ez, o.x, o.y + o.def.aimY, o.z, this.hit)) {
          seen = VEHICLE_REF + i; seenD = d; seenScore = score;
        }
      }
    }
    if (seen >= 0) {
      if (seen !== this.target) this.seeTime = 0;
      this.target = seen;
      this.visible = true;
      this.seeTime += step;
      this.lostTime = 0;
      const t = targetBody(sim, seen);
      this.hasLastSeen = true;
      this.lastSeenX = t.x; this.lastSeenZ = t.z;
      this.targetDist = Math.sqrt(seenD);
    } else {
      this.visible = false;
      this.seeTime = 0;
      this.lostTime += step;
      const cur = targetBody(sim, this.target);
      // [C100] cur.team === m.team: a campaign side action made the old target a team mate
      if (!cur || !cur.alive || cur.team === m.team || this.sheltered(cur) || !mayTarget(m, cur)) { this.target = any; this.hasLastSeen = false; }
      if (this.target >= 0) {
        const t = targetBody(sim, this.target);
        this.targetDist = Math.hypot(t.x - m.x, t.z - m.z);
      }
    }
  }

  decide(sim) {
    const m = this.mech;
    const def = m.def;
    const c = this.cfg;
    const d = this.diff;
    this.preferred = this.preferredRange();
    this.coverTimer -= c.thinkSeconds;
    const coreShare = m.partHp[def.corePart] / def.parts[def.corePart].hp;
    const heatShare = m.heat / sim.world.heat.max;
    const t = targetBody(sim, this.target);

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
      } else {
        this.goalX = t.x; this.goalZ = t.z;   // hunt: it knows roughly where the enemy is
      }
      this.hasGoal = true;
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
        this.strafeTowards(cmd, threat, heading);
        return this.checkStuck(dt);
      }
      reverse = !Number.isNaN(threat) && Math.abs(angleDiff(threat, heading)) > k.reverse;
    }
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
    if (remembered) {
      let px, pz;
      if (this.visible) {
        px = t.x; pz = t.z;
        const speed = this.shotSpeed();
        if (speed > 0 && this.diff.leadTarget > 0) {
          const lead = (this.targetDist / speed) * this.diff.leadTarget / dt;   // target displacement per tick x ticks
          px += (t.x - t.prevX) * lead;
          pz += (t.z - t.prevZ) * lead;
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
    const dist = Math.sqrt(dx * dx + dz * dz);
    const front = dist > 0 ? (-Math.sin(torsoYaw) * dx - Math.cos(torsoYaw) * dz) / dist : 1;   // cos of the bearing off the torso
    const heatCap = sim.world.heat.max * d.heatStopShare;
    for (let i = 0; i < m.arms.length; i++) {
      const arm = m.arms[i];
      const w = arm.weapon;
      if (!arm.alive || arm.reloadTimer > 0 || arm.mount.shieldRaise) continue;   // [C108] its trigger raises the shield
      if (w.kind === WEAPON_KIND.melee) {
        // a fresh press per swing, the target in reach (+ body radius, as stepMelee) and in the cone
        if (arm.swingHeld || arm.cooldown > 0 || dist > w.reach + sim.rules.mech.radius || front < w.meleeCos) continue;
      } else if (!aimed || this.targetDist > w.range) continue;
      // running at a far target: keeps its heat for the fight (no long shots that would send it to cover)
      else if (this.closingIn && this.targetDist > w.optimalRange) continue;
      if (m.heat + w.heatPerShot + w.heatPerSec * this.cfg.laserHeatLookahead > heatCap) continue;
      if (w.kind === WEAPON_KIND.rapid && d.burstSeconds > 0 && !this.bursting) continue;
      // missiles only on a lock of this target, and not during the difficulty's pause after a missile (C8)
      if (w.lockTime > 0 && (this.missileTimer > 0 || !(m.lockState === LOCK.LOCKED && m.lockTarget === this.target))) continue;
      cmd[arm.mount.trigger] = true;
    }
  }
}
