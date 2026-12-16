// STEEL MEN: Crew - [C110] AI of an allied bot in Monster Hunter (docs/monster-hunter/GUIDE.md "Boti", docs/blocks/C110.md):
// a source of commands inside the simulation, made by createBrain (MechBrain.js) when match.hunter. Deterministic (the
// brain's own Rng of DefenseBrain: round seed x mech index), no DOM / three.js, allocation-free per tick.
//
// Why a subclass of DefenseBrain (not a branch in it): Defense must stay bit for bit the same (its hashes are references)
// and the Hunter rules read on their own. HunterBrain reuses what both modes share - perception (perceive), the aim error,
// the legs (move with no threat: the legs walk the way, the torso aims on its own within ±twistMax), energy, lock-on,
// the guns / melee trigger rules (fire), the shield timing (shieldTactics.js), the knock-down target (pinned) - and
// replaces think, decide, aim and the dodges. DefenseBrain keeps its C107 / C109 minimum (leapDodge, pinned) for a
// Defense brain put on a Monster Hunter match (dev/hunter-checks.js compares both: "before" / "after").
//
// Tuning: rules.defense.ai with rules.defense.hunter.ai on top (ARENA_DEFENSE.hunter.ai, src/config/arena.js), shared
// walking keys rules.ai (ARENA_AI), the difficulty from balance.ai.difficulty.
//
// A. Hunting (decide, every thinkSeconds). The bot walks a ring round the monster's centre, always orbitLead m ahead on
//    it (it never stands), all bots the same way round (by the wave: no crossing), turned apart from every other mech
//    by the landing circle's diameter + spreadMargin (never in a heap, never in a line behind each other: one leap would
//    hit them all). Ring edge: ranged bots the monster's bite reach (x its size) + biteKeepMargin, within gunRangeShare of
//    their longest gun; the bot the monster hunts, while its leap is about ready (cooldown < kiteCooldownSeconds), keeps
//    kiteMargin beyond the leap's reach and sprints (kite); melee bots close in to meleeApproachShare of their reach only
//    while the monster is busy with another mech (wind-up / strike / hold) or holds an ally they rescue (or they have no
//    gun). Goals stay on land (shoreMargin inside the shore: the shallows slow), never in the deep water, out of the
//    obstacles (buildings and covers are walked round, used only as cover from a ranged wind-up).
//    Aim: a share of the aim periods (weakSpotShare by difficulty) at the weak spot nearest to the eye, else the centre.
// B. Dodges (react, every tick after the decision; they override its goal and sprint):
//    - a landing circle (any monster in flight, LEAP) round the bot: the heading whose run ends farthest from the landing
//      point (a mech that can strafe: all round, throttle + side step speeding up apart, dodgeStep; legs only: within
//      ±dodgeSteps x dodgeStepDeg of the legs, the turn costs); cannot get out -> torso to the landing point, shield
//      raised leapShieldSeconds before it, a flight ability jumps jumpLeadSeconds before it;
//    - a leap's wind-up (noticed after reactionTime x leapReactShare = at once) at the bot: the heading whose run ends
//      farthest from the landing it leads to (sideways, or out of the leap's reach), and - as it rarely gets out
//      itself - dragging that landing away from the others (allyRoom); at another mech: away from where it will land
//      (it leads the target, clipped as takeOff) when the bot stands within that circle;
//    - a bite's wind-up at it: shield (shieldTactics) or a melee blow timed into the hook window (meleeHookShare x
//      meleeHookSeconds before the bite: no knock-down), else the heading out of the bite's reach;
//    - a ranged wind-up at it: cover within coverReach (findCover from the monster's muzzle height), else a side step.
// C. Knock-down (C109): a downed bot strikes in melee as soon as the monster is in reach, else aims into the jaws (the
//    weak spot nearest to the cockpit), leading the head twitch (pinJitter) by the shot's flight x leadTarget. The others
//    rescue: the downed ally (players first, then the lowest HP) is the rescue; melee bots within rescueMeleeRadius go
//    strike the monster holding it (they reach the monster, not the ally), the others close in to rescueRangeShare of
//    their ring and fire at it (5 % of its HP frees the ally).
// D. Navigation: freeDistance (navigation.js) knows the deep water boundary; goals are clamped as above.

import { approach, approachAngle, clamp, clampAngleAround, wrapAngle, yawOf, DEG_TO_RAD } from '../sim/math.js';
import { weakSpotCenter } from '../sim/raycast.js';
import { lieOf, twistLimit } from '../sim/mech.js';
import { WEAPON_KIND } from '../sim/world.js';
import { auxBotCommand } from '../sim/auxWeapons.js';
import { activeBotCommand } from '../sim/activeAbilities.js';
import { clearShieldTriggers, shieldBotCommand, inShieldFront } from './shieldTactics.js';
import { MONSTER_STATE, pinJitter } from '../sim/monsters.js';
import { SIG, hiddenForTargets } from '../sim/monsterSig.js';   // [C112] signature phases (import-free module)
import { RSIG, RZONE, huntAtk } from '../sim/monsterSig.js';     // [C113] ranged signatures (import-free module)
import { HUNT_ATTACK, SIG_KIND } from '../sim/defenseWorld.js';
import { pushOutOfObstacles } from '../sim/obstacleGrid.js';   // [C138 QA] goal out of the obstacles through the grid
import { clampToIsland, clampToRadius } from '../sim/barriers.js';
import { findCover, freeDistance } from './navigation.js';
import { UPGRADE_REPAIR_OP, fullRepairNeeded, fullRepairCost } from '../sim/upgrades.js';   // [C134] the full repair
import { DefenseBrain } from './DefenseBrain.js';

const EPS = 1e-6;
const TWO_PI = Math.PI * 2;

/** What the bot dodges right now (overrides decide's goal) */
export const HUNT_DODGE = Object.freeze({ NONE: 0, ESCAPE: 1, JUKE: 2, SPREAD: 3, BACK: 4, SIDESTEP: 5, COVER: 6 });

const spot = { x: 0, y: 0, z: 0, r: 0 };   // weak spot scratch (weakSpotCenter)
const jit = { yaw: 0, pitch: 0 };          // pinJitter scratch
const pt = { x: 0, z: 0 };                 // heading run end scratch
const land = { x: 0, z: 0 };               // predicted landing scratch (bestHeading with a leap, spreadFrom)
const run = { fwd: 0, side: 0, vf: 0, vs: 0 };   // strafeRun result scratch
const zoneMon = { slot: -1, timer: 0, radius: 0, scale: 1, leapScale: 1 };   // [C113] a zone's stand-in monster (bestHeading / setDodge)

export class HunterBrain extends DefenseBrain {
  // no class fields: DefenseBrain's constructor calls reset() before they would be set

  reset(sim) {
    super.reset(sim);
    const m = this.mech;
    this.dodge = HUNT_DODGE.NONE;
    this.dodgeT = 0;            // s a cover / side step goal is kept after its wind-up
    this.dodgeX = 0; this.dodgeZ = 0;
    this.dodgeMon = -1;         // monster slot of the dodge
    this.flee = false;          // a flight ability jumps this tick (activeBotCommand fleeing)
    this.leapShield = false;    // raise the shield this tick (landing it cannot leave)
    this.faceLand = false;      // torso to the landing point this tick
    this.faceX = 0; this.faceZ = 0;
    this.rescue = -1;           // mech index of the downed ally being rescued, -1 none
    this.kite = false;          // hunted with the leap about ready: kiting beyond its reach
    this.spotAim = false;       // this aim period aims at a weak spot
    this.spotShare = this.dcfg.weakSpotShare?.[this.diff?.id] ?? 0;
    if (!this.coverOpts) {
      this.coverOpts = { radius: sim.rules.mech.radius, eyeHeight: 0, aimY: 0, minHeight: this.cfg.coverMinHeight,
        margin: this.cfg.coverMargin, retreatWeight: this.cfg.retreatWeight };
      this.coverPt = { x: 0, z: 0 };
    }
    this.coverOpts.aimY = m.def.aimY;
    this.sprintStrafe = Math.tan(this.k.sprintAlign);   // |side step| up to the sprint alignment (strafeTowards mix)
    this.runV = 0;                                       // runAlong scratch: speed at the end of the run
  }

  hash(add) {
    super.hash(add);
    add(this.dodge); add(this.dodgeT); add(this.dodgeX); add(this.dodgeZ); add(this.dodgeMon);
    add(this.flee ? 1 : 0); add(this.leapShield ? 1 : 0); add(this.faceLand ? 1 : 0); add(this.faceX); add(this.faceZ);
    add(this.rescue); add(this.kite ? 1 : 0); add(this.spotAim ? 1 : 0);
  }

  // ------------------------------------------------------------------ per tick
  think(sim, cmd, dt) {
    const m = this.mech;
    cmd.centerTorso = false;
    cmd.legsAlign = false;
    for (let i = 0; i < m.arms.length; i++) cmd[m.arms[i].mount.trigger] = false;
    clearShieldTriggers(m, cmd);
    cmd.lockTarget = false;
    cmd.lockIndex = -1;
    cmd.service = false;
    cmd.ability1 = false; cmd.ability2 = false;
    cmd.upgrade = this.wantsRepair(sim) ? UPGRADE_REPAIR_OP : 0;   // [C134] the full repair (an edge: once per need)
    this.flee = false; this.leapShield = false; this.faceLand = false;
    if (!m.alive || !sim.monsters) {
      cmd.throttle = 0; cmd.turn = 0; cmd.strafe = 0; cmd.sprint = false;
      this.dodge = HUNT_DODGE.NONE; this.dodgeT = 0; this.rescue = -1; this.kite = false;
      return;
    }
    this.thinkTimer -= dt;
    if (this.target >= 0) {
      const o = sim.monsters.list[this.target];
      if (!o.alive || o.id !== this.targetId) { this.target = -1; this.visible = false; this.thinkTimer = 0; }
    }
    const downed = m.downed > 0 && m.pinnedBy >= 0;
    if (this.thinkTimer <= 0) {
      this.thinkTimer += this.cfg.thinkSeconds;
      if (!downed) {
        this.perceive(sim);
        this.decide(sim);
      }
    }
    if (downed) {
      this.pinned(sim, dt);
      this.dodge = HUNT_DODGE.NONE; this.dodgeT = 0; this.kite = false;
    } else this.react(sim, dt);
    const t0 = this.target >= 0 ? sim.monsters.list[this.target] : null;
    // [C112] under the ground / sea (signatures in use only): no aim, lock or fire at it (it cannot be hit)
    const t = t0 && hiddenForTargets(sim, t0) ? null : t0;
    this.updateTimers(dt);
    this.move(sim, cmd, null);   // the legs walk the way (no strafing at the monster): the torso aims on its own
    if (!downed) this.dodgeStep(cmd);
    this.run(sim, cmd);
    this.aim(sim, cmd, t, dt);
    // [C113] ranged signatures (in use only): torso away from a flash, a flyer at the bot shot first, blind / ink aim error
    const flyer = sim.world.defense.sigOn && !downed ? this.rangedAim(sim, cmd, dt) : -1;
    this.energy(sim, cmd);
    if (flyer < 0) this.lockOn(sim, cmd, t);
    this.fire(sim, cmd, t);
    if (flyer >= 0) this.fireAtFlyer(sim, cmd, flyer);
    const seen = t && this.visible && this.seeTime >= this.diff.reactionTime ? t : null;
    auxBotCommand(sim, m, cmd, seen);
    activeBotCommand(sim, m, cmd, seen, this.flee);   // flee: a flight ability jumps out of a landing it cannot leave
    if (m.def.hasShieldRaise) shieldBotCommand(sim, m, cmd, this.shield, this.windupAtMe(sim) || this.leapShield, dt);
  }

  /**
   * [C134] The bot buys the Monster Hunter full repair now: the match has it, the bot lives, its armour is below
   * ai.repairBelow of the max or an arm is broken, something needs repair and it has the points (the price never changes)
   */
  wantsRepair(sim) {
    const m = this.mech;
    if (!m.alive || !sim.upgrades?.def.repair || !(sim.defense?.points?.[m.index] >= fullRepairCost(sim))) return false;
    let low = m.maxHp > 0 && m.hp < this.dcfg.repairBelow * m.maxHp;
    for (let i = 0; !low && i < m.arms.length; i++) if (!m.arms[i].alive) low = true;
    return low && fullRepairNeeded(sim, m.index);
  }

  /**
   * [C110 review 3] Dodging with a mech that can strafe: the legs turn to the dodge heading while throttle + side step
   * move the mech that way at once (strafeTowards; the legs alone turn 55°/s and the velocity follows them)
   */
  dodgeStep(cmd) {
    const m = this.mech;
    if (this.dodge === HUNT_DODGE.NONE || !(m.def.strafeSpeed > 0)) return;
    const dx = this.goalX - m.x, dz = this.goalZ - m.z;
    if (dx * dx + dz * dz <= EPS) return;
    const hd = yawOf(dx, dz);
    this.strafeTowards(cmd, hd, hd);
  }

  /** Sprint while dodging (dodgeSprintHeatShare) or kiting (kiteSprintHeatShare), walking forward (little side step) */
  run(sim, cmd) {
    const m = this.mech;
    const H = this.dcfg;
    const share = this.dodge !== HUNT_DODGE.NONE ? H.dodgeSprintHeatShare : this.kite ? H.kiteSprintHeatShare : 0;
    if (share > 0 && cmd.throttle > 0 && Math.abs(cmd.strafe) <= this.sprintStrafe && !m.overheated
      && m.heat < sim.world.heat.max * share) cmd.sprint = true;
  }

  /** Aim period re-rolls (DefenseBrain.updateTimers) also roll whether it aims at a weak spot (weakSpotShare) */
  updateTimers(dt) {
    const reroll = this.wanderTimer - dt <= 0;
    super.updateTimers(dt);
    if (reroll) this.spotAim = this.rng.chance(this.spotShare);
  }

  /** Reactor: speed while dodging (as evading a boss), else as DefenseBrain */
  energy(sim, cmd) {
    if (this.dodge === HUNT_DODGE.NONE) { super.energy(sim, cmd); return; }
    const ev = this.evade;
    this.evade = true;
    super.energy(sim, cmd);
    this.evade = ev;
  }

  // ------------------------------------------------------------------ helpers
  /** The monster of the wave this bot deals with: the target in sight, else the one it hunts, else null */
  monster(sim) {
    const list = sim.monsters.list;
    if (this.target >= 0) return list[this.target];
    if (this.hunt >= 0) {
      const h = list[this.hunt];
      if (h.alive && h.id === this.huntId) return h;
    }
    return null;
  }

  /** Longest reach (m) of a working melee arm, 0 none */
  meleeReach() {
    const arms = this.mech.arms;
    let r = 0;
    for (let i = 0; i < arms.length; i++) {
      const w = arms[i].weapon;
      if (arms[i].alive && w.kind === WEAPON_KIND.melee && w.reach > r) r = w.reach;
    }
    return r;
  }

  /** Longest range (m) of a working shooting arm (not a shield arm), 0 none */
  gunRange() {
    const arms = this.mech.arms;
    let r = 0;
    for (let i = 0; i < arms.length; i++) {
      const a = arms[i];
      if (!a.alive || a.mount.shieldRaise || a.weapon.kind === WEAPON_KIND.melee) continue;
      if (a.weapon.range > r) r = a.weapon.range;
    }
    return r;
  }

  /** Bite reach of monster o (edge to edge, x its size, + the strike's slack), 0 without a bite */
  biteReach(sim, o) {
    const list = sim.world.defense.types[o.type].attacks;
    let r = 0;
    for (let k = 0; k < list.length; k++) {
      const a = list[k];
      if (a.hunt === HUNT_ATTACK.BITE && a.maxRange * (o.scale ?? 1) > r) r = a.maxRange * (o.scale ?? 1);
    }
    return r > 0 ? r + sim.rules.defense.hunter.attacks.biteReachSlack : 0;
  }

  /** Landing circle radius of monster o's (first) leap incl. the mech radius, 0 without a leap */
  leapCircle(sim, o) {
    const t = sim.world.defense.types[o.type];
    if (!(t.leap >= 0)) return 0;
    return t.attacks[t.leap].radius * (o.scale ?? 1) + sim.rules.mech.radius;
  }

  /**
   * May a melee bot close in on monster o now? (coordinator 2026-12-13, C110 Q1 "nekouše jiného"): while it holds
   * another mech knocked down, or recovers after an attack (on anyone); never during a wind-up or a strike
   */
  busyElsewhere(o) {
    if (o.state === MONSTER_STATE.RECOVER) return true;
    return o.state === MONSTER_STATE.BITE_HOLD && o.strikeTarget >= 0 && o.strikeTarget !== this.mech.index;
  }

  /** The downed ally to rescue: players first, then the lowest HP (mech index order on ties); -1 none */
  pickRescue(sim) {
    const mechs = sim.mechs;
    const me = this.mech.index;
    let best = -1, bestPlayer = false, bestHp = Infinity;
    for (let j = 0; j < mechs.length; j++) {
      const p = mechs[j];
      if (j === me || !p.alive || !(p.downed > 0) || p.pinnedBy < 0) continue;
      const player = !p.spawn.ai;
      if (best >= 0 && bestPlayer && !player) continue;
      if (best >= 0 && player === bestPlayer && p.hp >= bestHp - EPS) continue;
      best = j; bestPlayer = player; bestHp = p.hp;
    }
    return best;
  }

  /** Keeps a goal p on the island: on land unless `dodge`, never in the deep water, out of the obstacles, in the square */
  finishGoal(sim, p, dodge) {
    const H = this.dcfg;
    const arena = sim.world.arena;
    const r = sim.rules.mech.radius;
    const w = arena.water;
    if (w && !dodge) clampToRadius(p, w.shoreRadius - r - H.shoreMargin);
    const fit = r + H.detourMargin;
    pushOutOfObstacles(arena, p, fit, sim.rules.sim.gridCollideMargin);   // [C138 QA] grid; as the loop over obstacles
    if (w && !dodge) clampToRadius(p, w.shoreRadius - r - H.shoreMargin);   // [C110 review 6] pushed back into the shallows
    if (w) clampToIsland(arena, p, r + H.deepMargin);
    const lim = arena.half - r;
    p.x = clamp(p.x, -lim, lim);
    p.z = clamp(p.z, -lim, lim);
  }

  // ------------------------------------------------------------------ A. hunting (every thinkSeconds)
  decide(sim) {
    const p = this.way;
    const o = this.monster(sim);
    this.kite = false;
    if (!o) {   // between the waves: back to its start point
      this.rescue = -1;
      p.x = this.postX; p.z = this.postZ;
    } else {
      this.rescue = this.pickRescue(sim);
      const R = this.ringRadius(sim, o);
      this.ringGoal(sim, o, R, p);
    }
    this.finishGoal(sim, p, false);
    this.goalX = p.x; this.goalZ = p.z;
  }

  /** Centre distance (m) of this bot's ring round monster o (see the header, A) */
  ringRadius(sim, o) {
    const H = this.dcfg;
    const m = this.mech;
    const body = o.radius + sim.rules.mech.radius;
    const melee = this.meleeReach();
    const gun = this.gunRange();
    const held = this.rescue >= 0 && sim.mechs[this.rescue].pinnedBy === o.slot;
    if (melee > 0) {
      const dx = o.x - m.x, dz = o.z - m.z;
      const edge = Math.sqrt(dx * dx + dz * dz) - body;
      if (gun <= 0 || this.busyElsewhere(o) || (held && edge <= H.rescueMeleeRadius)) {
        if (!this.headsClear(sim, o)) {   // [C112] the second head is about ready: wait just outside its reach
          const g = sim.world.defense.types[o.type].sig;
          return body + g.atk.maxRange * (o.scale ?? 1) + sim.rules.defense.hunter.attacks.biteReachSlack + H.headsKeepMargin;
        }
        return body + melee * H.meleeApproachShare;
      }
    }
    let R = Math.max(H.preferredRange, body + this.biteReach(sim, o) + H.biteKeepMargin);
    const t = sim.world.defense.types[o.type];
    if (o.target === m.index && t.leap >= 0 && o.cool[t.leap] <= H.kiteCooldownSeconds && o.state !== MONSTER_STATE.BITE_HOLD) {
      // [C110 review 1] beyond the landing circle round the farthest landing point, not just beyond that point
      const kite = body + t.attacks[t.leap].maxRange * (o.leapScale ?? 1) + this.leapCircle(sim, o) + H.kiteMargin;
      if (kite > R) { R = kite; this.kite = true; }
    }
    if (held) R *= H.rescueRangeShare;
    if (gun > 0) R = Math.min(R, gun * H.gunRangeShare);
    return Math.max(R, body + H.minGap);
  }

  /**
   * Goal on the ring of radius R round monster o: orbitLead ahead of the bot's bearing (the same way round for every bot,
   * by the wave), turned away from every other living mech closer than the spread distance (spreadPasses passes)
   */
  ringGoal(sim, o, R, p) {
    const H = this.dcfg;
    const m = this.mech;
    const mechs = sim.mechs;
    const ux = m.x - o.x, uz = m.z - o.z;
    let a = ux * ux + uz * uz > EPS ? Math.atan2(uz, ux) : (TWO_PI * m.index) / mechs.length;
    const dir = (sim.defense.wave & 1) === 0 ? 1 : -1;
    a += dir * Math.min(H.orbitLead / Math.max(R, EPS), H.orbitMaxStep);
    // spread: the landing circle's diameter + margin, at most what the living mechs leave each other round the ring
    let alive = 0;
    for (let j = 0; j < mechs.length; j++) if (mechs[j].alive) alive++;
    const circle = this.leapCircle(sim, o);
    let spread = circle > 0 ? 2 * circle + H.spreadMargin : H.spreadMin;
    if (alive > 1) spread = Math.min(spread, 2 * R * Math.sin(Math.PI / alive) * H.spreadFitShare);
    for (let pass = 0; pass < H.spreadPasses; pass++) {
      for (let j = 0; j < mechs.length; j++) {
        const q = mechs[j];
        if (j === m.index || !q.alive) continue;
        const gx = o.x + Math.cos(a) * R - q.x, gz = o.z + Math.sin(a) * R - q.z;
        const d = Math.sqrt(gx * gx + gz * gz);
        if (d >= spread) continue;
        const qx = q.x - o.x, qz = q.z - o.z;
        const aq = qx * qx + qz * qz > EPS ? Math.atan2(qz, qx) : a;
        const off = wrapAngle(a - aq);
        const side = off > EPS ? 1 : off < -EPS ? -1 : (m.index < j ? 1 : -1);
        a += side * ((spread - d) / Math.max(R, EPS)) * H.spreadGain;
      }
    }
    p.x = o.x + Math.cos(a) * R;
    p.z = o.z + Math.sin(a) * R;
  }

  // ------------------------------------------------------------------ B. dodges (every tick)
  react(sim, dt) {
    const m = this.mech;
    const list = sim.monsters.list;
    const types = sim.world.defense.types;
    if (this.dodgeT > 0) { this.dodgeT -= dt; if (this.dodgeT < 0) this.dodgeT = 0; }
    // a landing circle round the bot (any monster in flight)
    for (let i = 0; i < list.length; i++) {
      const o = list[i];
      if (o.alive && o.state === MONSTER_STATE.LEAP && o.atk >= 0 && this.escape(sim, o)) return;
    }
    // [C112] signature moves (only while signatures are in use: m.sig stays 0 otherwise - the bots as before C112)
    if (sim.world.defense.sigOn && this.sigReact(sim)) return;
    // [C113] ranged signatures' zones, beams (only while signatures are in use: the bots as before C113)
    if (sim.world.defense.sigOn && this.rangedReact(sim)) return;
    // wind-ups, noticed after the reaction
    const react = this.diff.reactionTime * this.dcfg.dodgeReactShare;
    const def = sim.world.defense;
    for (let i = 0; i < list.length; i++) {
      const o = list[i];
      if (!o.alive || o.state !== MONSTER_STATE.WINDUP || o.atk < 0) continue;
      const at0 = types[o.type].attacks?.[o.atk];
      const at = at0 && def.sigOn ? huntAtk(def, at0) : at0;   // [C113] a ranged signature's own wind-up
      const leap = at && at.hunt === HUNT_ATTACK.LEAP;
      if (!at || !at.hunt || at.windup - o.timer < (leap ? this.diff.reactionTime * this.dcfg.leapReactShare : react)) continue;
      if (o.strikeTarget === m.index) {
        if (at !== at0) {   // [C113] roar: out of its cone; lobbed / from below / flash / beam: rangedReact, the torso, the shield
          const k = at.rsig.kind;
          if (k === RSIG.ROAR) { this.bestHeading(sim, HUNT_DODGE.ESCAPE, o, o.x, o.z, o.timer > 0 ? o.timer : 0); return; }
          if (k === RSIG.LOB || k === RSIG.LAVA || k === RSIG.GEYSER || k === RSIG.FLASH || k === RSIG.BEAM) continue;
        }
        if (at.hunt === HUNT_ATTACK.LEAP) { this.juke(sim, o, at); return; }
        if (at.hunt === HUNT_ATTACK.BITE && this.biteDodge(sim, o)) return;
        if (at.ranged) { this.rangedDodge(sim, o); return; }
      } else if (at.hunt === HUNT_ATTACK.LEAP && o.strikeTarget >= 0 && this.spreadFrom(sim, o, at)) return;
    }
    // a cover / side step holds its goal a little longer (the shot flies)
    if (this.dodgeT > 0 && (this.dodge === HUNT_DODGE.COVER || this.dodge === HUNT_DODGE.SIDESTEP)) {
      this.goalX = this.dodgeX; this.goalZ = this.dodgeZ;
      return;
    }
    if (this.dodge !== HUNT_DODGE.NONE) {   // over: decide again at once
      this.dodge = HUNT_DODGE.NONE;
      this.dodgeT = 0;
      this.dodgeMon = -1;
      this.thinkTimer = 0;
    }
  }

  /**
   * [C112] Dodges of the signature moves (monsters.js "Signature moves"; no rng): true = a dodge set this tick.
   *   roll      - curling at the bot / rolling with the bot near its lane (ball + mech radius + rollDodgeMargin, ahead of
   *               the ball): a side step off the lane (the side it already stands on)
   *   burrow    - inside the warn circle (+ burrowEscapeMargin): the heading out of it over the warning left (bestHeading)
   *   dive      - inside the surfacing circle (its radius + mech radius + burrowEscapeMargin): out of it the same way
   *   pull      - aimed at the bot (after the reaction): a raisable shield in front stays (windupAtMe raises it), else a
   *               side step of pullSidestep m off the aim line; tentacles flying at it: the same side step
   *   twin head - the second head winding up at the bot: out of its reach (as a bite); a melee rescuer keeps
   *               headsKeepMargin outside the second head's reach until the head bit (ringGoal reads it: rescueOk)
   */
  sigReact(sim) {
    const m = this.mech;
    const H = this.dcfg;
    const list = sim.monsters.list;
    const types = sim.world.defense.types;
    const mechR = sim.rules.mech.radius;
    const react = this.diff.reactionTime * H.dodgeReactShare;
    for (let i = 0; i < list.length; i++) {
      const o = list[i];
      if (!o.alive || o.sig === SIG.NONE) continue;
      const g = types[o.type].sig;
      if (!g) continue;
      const s = o.sig;
      if (s === SIG.ROLL_CURL || s === SIG.ROLL) {
        // the lane: rolling = to its end; curling at the bot = through the bot (it leads the bot: a side step beats it)
        let ex, ez;
        if (s === SIG.ROLL) { ex = o.sigX; ez = o.sigZ; } else if (o.sigTarget === m.index) { ex = m.x; ez = m.z; } else continue;
        if (s === SIG.ROLL_CURL && g.curlSeconds - o.sigT < react) continue;
        const lx = ex - o.x, lz = ez - o.z;
        const ll = Math.sqrt(lx * lx + lz * lz);
        if (ll < EPS) continue;
        const ux = lx / ll, uz = lz / ll;
        const ax = m.x - o.x, az = m.z - o.z;
        const along = ax * ux + az * uz;
        if (along < -mechR || along > ll + o.radius + mechR) continue;   // behind the ball / past the lane's end
        const side = ax * -uz + az * ux;   // signed distance off the lane (+ = its left)
        const need = o.radius + mechR + H.rollDodgeMargin;
        if (Math.abs(side) >= need) continue;
        const sg = side >= 0 ? 1 : -1;
        const go = need - Math.abs(side) + H.rollDodgeMargin;
        this.setDodge(sim, HUNT_DODGE.SIDESTEP, o, m.x - uz * sg * go, m.z + ux * sg * go);
        this.dodgeT = s === SIG.ROLL ? o.sigT : o.sigT + ll / (g.speed > EPS ? g.speed : 1);
        return true;
      }
      if (s === SIG.BURROW_WARN || s === SIG.DIVE_WARN) {
        const r = (s === SIG.BURROW_WARN ? g.atk.radius * (o.scale ?? 1) : o.radius) + mechR + H.burrowEscapeMargin;
        const dx = m.x - o.x, dz = m.z - o.z;
        if (dx * dx + dz * dz >= r * r) continue;
        this.bestHeading(sim, HUNT_DODGE.ESCAPE, o, o.x, o.z, o.sigT > 0 ? o.sigT : 0);
        return true;
      }
      if ((s === SIG.PULL_AIM || s === SIG.PULL_SHOT) && o.sigTarget === m.index) {
        if (s === SIG.PULL_AIM && g.windup - o.sigT < react) continue;
        if (m.def.hasShieldRaise && inShieldFront(sim, m, o.x, o.z)) continue;   // windupAtMe raises it
        if (this.dodgeMon === o.slot && this.dodge === HUNT_DODGE.SIDESTEP && this.dodgeT > 0) {
          this.goalX = this.dodgeX; this.goalZ = this.dodgeZ;
          return true;
        }
        let px = -(o.z - m.z), pz = o.x - m.x;   // perpendicular to the aim line
        const pl = Math.sqrt(px * px + pz * pz);
        if (pl > EPS) { px /= pl; pz /= pl; } else { px = 1; pz = 0; }
        if (-Math.sin(m.legYaw) * px - Math.cos(m.legYaw) * pz < 0) { px = -px; pz = -pz; }   // the legs' side
        this.setDodge(sim, HUNT_DODGE.SIDESTEP, o, m.x + px * H.pullSidestep, m.z + pz * H.pullSidestep);
        this.dodgeT = (o.sigT > 0 ? o.sigT : 0) + H.coverHoldSeconds;
        return true;
      }
      if (s === SIG.HEADS_WIND && o.sigTarget === m.index) {
        if (g.windup - o.sigT < react) continue;
        if (m.def.hasShieldRaise && inShieldFront(sim, m, o.x, o.z)) continue;
        if (this.meleeArmInReach(sim)) continue;
        this.bestHeading(sim, HUNT_DODGE.BACK, o, o.x, o.z, o.sigT > 0 ? o.sigT : 0);
        return true;
      }
    }
    return false;
  }

  /**
   * [C112] Twin heads: may a melee bot step in to monster o now? Its second head bites whoever stands in reach besides
   * the held mech: a rescuer waits headsKeepMargin outside that reach until the head is cooling down / winding up at
   * someone else. True without a twin head (or signatures off).
   */
  headsClear(sim, o) {
    const g = sim.world.defense.types[o.type].sig;
    if (!sim.world.defense.sigOn || !g || g.kind !== SIG_KIND.TWIN_HEADS) return true;
    if (!(g.enabled || sim.world.defense.sigForce)) return true;
    if (o.sig === SIG.HEADS_WIND || o.sig === SIG.HEADS_BITE) return o.sigTarget !== this.mech.index;
    if (o.sigCool > this.dcfg.headsReadySeconds) return true;
    // [C112 review] ready but nobody in its reach besides the held mech (and this bot waiting outside): it bites nobody,
    // its cooldown stays 0 - waiting would never end, so step in
    const reach = g.atk.maxRange * (o.scale ?? 1) + sim.rules.defense.hunter.attacks.biteReachSlack + sim.rules.mech.radius + o.radius;
    const mechs = sim.mechs;
    for (let i = 0; i < mechs.length; i++) {
      const p = mechs[i];
      if (p === this.mech || !p.alive || p.pinnedBy === o.slot || p.protect > 0) continue;   // as headTarget (monsters.js)
      const dx = p.x - o.x, dz = p.z - o.z;
      if (dx * dx + dz * dz <= reach * reach) return false;
    }
    return true;
  }

  /** Sets the dodge goal (kind, monster) at (x, z) on the island (the shallows allowed) */
  setDodge(sim, kind, o, x, z) {
    pt.x = x; pt.z = z;
    this.finishGoal(sim, pt, true);
    this.dodge = kind;
    this.dodgeMon = o.slot;
    this.dodgeX = pt.x; this.dodgeZ = pt.z;
    this.goalX = pt.x; this.goalZ = pt.z;
  }

  /**
   * Distance (m) covered in T s along a heading, from the speed v0 along it towards vt (accel speeding up, brake slowing
   * down); this.runV = the speed at the end. T <= 0: 0 (runV = v0).
   */
  runAlong(v0, vt, T) {
    if (!(T > 0)) { this.runV = v0; return 0; }
    const def = this.mech.def;
    const up = vt >= v0;
    const a = up ? def.accel : def.brake;
    if (!(a > 0)) { this.runV = v0; return v0 * T; }
    const tA = (up ? vt - v0 : v0 - vt) / a;
    if (T <= tA) {
      const v = v0 + (up ? a : -a) * T;
      this.runV = v;
      return (v0 + v) * 0.5 * T;
    }
    this.runV = vt;
    return (v0 + vt) * 0.5 * tA + vt * (T - tA);
  }

  /**
   * [C110 C111] One velocity component (the legs' speed or the side step: each its own accel / brake, mech.js
   * nextLegSpeed / nextStrafeSpeed) from v0 towards vt over T s: brake (to a stop first when vt lies the other way), then
   * speed up. Returns the signed distance; this.runV = the speed at the end.
   */
  compRun(v0, vt, T) {
    const def = this.mech.def;
    let v = v0, t = T > 0 ? T : 0, d = 0;
    const up = (vt > 0 && vt > v && v >= 0) || (vt < 0 && vt < v && v <= 0);
    if (!up && v !== vt && t > 0) {
      const to = v > 0 ? (vt >= 0 ? vt : 0) : (vt <= 0 ? vt : 0);
      const b = def.brake > EPS ? def.brake : EPS;
      const tb = Math.min(t, Math.abs(v - to) / b);
      const v1 = v + Math.sign(to - v) * b * tb;
      d += (v + v1) * 0.5 * tb; t -= tb; v = v1;
    }
    if (t > 0 && v !== vt) {
      const a = def.accel > EPS ? def.accel : EPS;
      const ta = Math.min(t, Math.abs(vt - v) / a);
      const v1 = v + Math.sign(vt - v) * a * ta;
      d += (v + v1) * 0.5 * ta; t -= ta; v = v1;
    }
    this.runV = v;
    return d + v * t;
  }

  /**
   * [C110 C111] Run of T s of a mech that can strafe with the throttle / side step mix strafeTowards commands for the
   * heading `rel` rad off the legs (the larger = 1; sprint when the side step is small, as run()): the legs' speed and
   * the side step speed up apart (a diagonal ~1.4 x the accel of one). Sets run.fwd / run.side (m, along the legs /
   * to their right) and run.vf / run.vs (m/s at the end).
   */
  strafeRun(rel, T) {
    const m = this.mech;
    const def = m.def;
    const c = Math.cos(rel), s = Math.sin(rel);
    const k = 1 / Math.max(Math.abs(c), Math.abs(s));
    const thr = c * k, side = -s * k;
    const fwdTop = thr >= 0 ? (Math.abs(side) <= this.sprintStrafe ? def.sprintSpeed : def.walkSpeed) : def.reverseSpeed;
    run.fwd = this.compRun(m.speed, thr * fwdTop, T); run.vf = this.runV;
    run.side = this.compRun(m.strafeSpeed, side * def.strafeSpeed, T); run.vs = this.runV;
  }

  /**
   * [C110 C111] The leap's target, which cannot run out of its own landing (note c110 physics): how far the landing
   * (lx, lz) ends from the other living mechs, each capped at `cap` (out of the circle counts in full)
   */
  allyRoom(sim, lx, lz, cap) {
    const mechs = sim.mechs;
    let sum = 0;
    for (let i = 0; i < mechs.length; i++) {
      const q = mechs[i];
      if (i === this.mech.index || !q.alive) continue;
      const d = Math.hypot(q.x - lx, q.z - lz);
      sum += d < cap ? d : cap;
    }
    return sum;
  }

  /**
   * The heading whose run of T s ends farthest from (cx, cz) - or, with a leap `at` winding up at this bot, from where
   * that leap will land after this run (the position and velocity at the take-off, led, clipped to its reach and the
   * island as monsters.js takeOff). A mech that can strafe: all round, its velocity mix at once (no turn); legs only:
   * within ±dodgeSteps x dodgeStepDeg of the legs (all round when slower than turnFreeSpeed), the turn's time taken off
   * the run and penalised. The run stops at obstacles and the deep water (freeDistance). Sets the dodge goal (kind)
   * along it (at least dodgeGoalMin ahead); returns the end's distance (m) from the danger.
   */
  bestHeading(sim, kind, o, cx, cz, T, at = null) {
    const H = this.dcfg;
    const m = this.mech;
    const def = m.def;
    const r = sim.rules.mech.radius;
    const arena = sim.world.arena;
    const strafe = def.strafeSpeed > 0;
    const sp = m.speed > 0 ? m.speed : 0;
    const all = strafe || sp < H.turnFreeSpeed;
    const n = all ? H.dodgeAllSteps : H.dodgeSteps;
    const step = all ? TWO_PI / Math.max(1, H.dodgeAllSteps) : H.dodgeStepDeg * DEG_TO_RAD;
    const turnRate = def.legTurnRate > EPS ? def.legTurnRate : EPS;
    const wind = at ? (o.timer > 0 ? o.timer : 0) : 0;
    const maxD = at ? o.radius + r + at.maxRange * (o.leapScale ?? 1) : 0;
    const cap = at ? at.radius * (o.scale ?? 1) + r + H.leapDodgeMargin : 0;   // out of the landing (+ margin)
    const lfx = -Math.sin(m.legYaw), lfz = -Math.cos(m.legYaw);   // the legs' forward / right (mech.js)
    const lrx = Math.cos(m.legYaw), lrz = -Math.sin(m.legYaw);
    let best = -Infinity, bestEnd = 0, bx = 0, bz = 0, bLen = 0;
    for (let k = all ? 0 : -n; k < (all ? n : n + 1); k++) {
      const rel = wrapAngle(k * step);
      const yaw = m.legYaw + rel;
      const hx = -Math.sin(yaw), hz = -Math.cos(yaw);   // the commanded heading (the dodge goal lies along it)
      let turn = 0, t0 = 0, len = 0, fx = hx, fz = hz;
      if (strafe) {   // [C111] the legs' speed and the side step apart: the real displacement (with the drift of v0)
        this.strafeRun(rel, T);
        const dx = lfx * run.fwd + lrx * run.side, dz = lfz * run.fwd + lrz * run.side;
        len = Math.sqrt(dx * dx + dz * dz);
        if (len > EPS) { fx = dx / len; fz = dz / len; }
      } else {        // [C110 review 4] the legs turn first (also all round): the velocity follows them
        turn = Math.abs(rel);
        t0 = (turn / turnRate) * H.turnCostShare;
        len = this.runAlong(sp, def.sprintSpeed, T - t0);
      }
      const free = len > EPS ? freeDistance(sim, m.x, m.z, fx, fz, len, r, this.cfg.feelerRadiusShare) : 0;
      pt.x = m.x + fx * free; pt.z = m.z + fz * free;
      clampToIsland(arena, pt, r);
      let lx = cx, lz = cz;
      if (at) {   // [C110 review 2] the landing this run leads to (takeOff: position + velocity x flight x lead)
        let sx, sz, vx, vz;
        if (strafe) {
          this.strafeRun(rel, wind);
          sx = lfx * run.fwd + lrx * run.side; sz = lfz * run.fwd + lrz * run.side;
          vx = lfx * run.vf + lrx * run.vs; vz = lfz * run.vf + lrz * run.vs;
        } else {
          const dT = this.runAlong(sp, def.sprintSpeed, wind - t0);
          sx = fx * dT; sz = fz * dT; vx = fx * this.runV; vz = fz * this.runV;
        }
        const sT = Math.sqrt(sx * sx + sz * sz);
        if (sT > free + EPS) { sx *= free / sT; sz *= free / sT; vx = 0; vz = 0; }   // stopped by a wall before the take-off
        const ahead = at.flight * at.lead;
        land.x = m.x + sx + vx * ahead;
        land.z = m.z + sz + vz * ahead;
        const ux = land.x - o.x, uz = land.z - o.z;
        const ul = Math.sqrt(ux * ux + uz * uz);
        if (ul > maxD) { land.x = o.x + (ux / ul) * maxD; land.z = o.z + (uz / ul) * maxD; }
        if (arena.water) clampToIsland(arena, land, o.radius);
        lx = land.x; lz = land.z;
      }
      const ex = pt.x - lx, ez = pt.z - lz;
      const end = Math.sqrt(ex * ex + ez * ez);
      // [C111] the leap's target: out of its own landing, else the landing away from the others (allyRoom)
      const score = at
        ? (end < cap ? end : cap) + this.allyRoom(sim, lx, lz, cap) * H.leapAllyShare + end * H.leapEndTieShare
          - turn * H.turnPenalty
        : end - turn * H.turnPenalty;
      if (score > best) { best = score; bestEnd = end; bx = hx; bz = hz; bLen = len; }
    }
    const ahead = bLen > H.dodgeGoalMin ? bLen : H.dodgeGoalMin;
    this.setDodge(sim, kind, o, m.x + bx * ahead, m.z + bz * ahead);
    return bestEnd;
  }

  /**
   * Inside the landing circle of monster o (in flight): the best way out (bestHeading from the landing point over the
   * flight left); when it cannot get out, the torso turns to the landing point and the shield / a jump wait for it.
   * False = the bot is outside the circle (+ leapDodgeMargin).
   */
  escape(sim, o) {
    const at = sim.world.defense.types[o.type].attacks?.[o.atk];
    if (!at) return false;
    const m = this.mech;
    const H = this.dcfg;
    const edge = at.radius * (o.scale ?? 1) + sim.rules.mech.radius;   // monsters.js land: hit within this
    const dx = m.x - o.leapEX, dz = m.z - o.leapEZ;
    if (dx * dx + dz * dz >= (edge + H.leapDodgeMargin) * (edge + H.leapDodgeMargin)) return false;
    const left = o.timer > 0 ? o.timer : 0;
    const end = this.bestHeading(sim, HUNT_DODGE.ESCAPE, o, o.leapEX, o.leapEZ, left);
    if (end < edge) {   // cannot get out: shield (torso to the landing) / jump just before it
      if (left <= H.leapShieldSeconds && m.def.hasShieldRaise) {
        this.leapShield = true;
        this.faceLand = true; this.faceX = o.leapEX; this.faceZ = o.leapEZ;
      }
      if (left <= H.jumpLeadSeconds) this.flee = true;
    }
    return true;
  }

  /**
   * A leap's wind-up at this bot: the run whose end lies farthest from the landing it leads to (sideways, or away when
   * the leap's reach clips the landing - bestHeading with `at`)
   */
  juke(sim, o, at) {
    this.bestHeading(sim, HUNT_DODGE.JUKE, o, o.x, o.z, (o.timer > 0 ? o.timer : 0) + at.flight, at);
  }

  /**
   * A leap's wind-up at another mech q: where it will land (q's motion led as monsters.js takeOff), the bot within that
   * circle (+ leapDodgeMargin) runs out of it. False = outside.
   */
  spreadFrom(sim, o, at) {
    const q = sim.mechs[o.strikeTarget];
    if (!q || !q.alive) return false;
    const m = this.mech;
    const H = this.dcfg;
    const mechR = sim.rules.mech.radius;
    const lead = sim.dt > 0 ? (at.flight * at.lead) / sim.dt : 0;
    land.x = q.x + (q.x - q.prevX) * lead; land.z = q.z + (q.z - q.prevZ) * lead;
    // [C110 review 5] clipped to the leap's reach and the island as monsters.js takeOff
    const ux = land.x - o.x, uz = land.z - o.z;
    const ul = Math.sqrt(ux * ux + uz * uz);
    const maxD = o.radius + mechR + at.maxRange * (o.leapScale ?? 1);
    if (ul > maxD) { land.x = o.x + (ux / ul) * maxD; land.z = o.z + (uz / ul) * maxD; }
    if (sim.world.arena.water) clampToIsland(sim.world.arena, land, o.radius);
    const lx = land.x, lz = land.z;
    const r = at.radius * (o.scale ?? 1) + mechR + H.leapDodgeMargin;
    const dx = m.x - lx, dz = m.z - lz;
    if (dx * dx + dz * dz >= r * r) return false;
    this.bestHeading(sim, HUNT_DODGE.SPREAD, o, lx, lz, (o.timer > 0 ? o.timer : 0) + at.flight);
    return true;
  }

  /**
   * A bite's wind-up at this bot: a raisable shield (shieldTactics raises it: windupAtMe) or a melee arm in reach (fire
   * times the blow) stay; else out of the bite's reach (bestHeading from the monster over the wind-up left). False =
   * nothing to do here.
   */
  biteDodge(sim, o) {
    const m = this.mech;
    if (m.def.hasShieldRaise && inShieldFront(sim, m, o.x, o.z)) return false;
    if (this.meleeArmInReach(sim)) return false;
    this.bestHeading(sim, HUNT_DODGE.BACK, o, o.x, o.z, o.timer > 0 ? o.timer : 0);
    return true;
  }

  /** A working melee arm has a monster in reach in front (meleeInReach) */
  meleeArmInReach(sim) {
    const arms = this.mech.arms;
    for (let i = 0; i < arms.length; i++) {
      const a = arms[i];
      if (a.alive && a.weapon.kind === WEAPON_KIND.melee && this.meleeInReach(sim, a.weapon)) return true;
    }
    return false;
  }

  /** A ranged wind-up at this bot: cover within coverReach, else a side step (the side the legs already lean to) */
  rangedDodge(sim, o) {
    const H = this.dcfg;
    const m = this.mech;
    if (this.dodgeMon === o.slot && (this.dodge === HUNT_DODGE.COVER || this.dodge === HUNT_DODGE.SIDESTEP)) {
      this.goalX = this.dodgeX; this.goalZ = this.dodgeZ;   // chosen at the start of this wind-up
      this.dodgeT = (o.timer > 0 ? o.timer : 0) + H.coverHoldSeconds;
      return;
    }
    const opts = this.coverOpts;
    opts.eyeHeight = o.height * sim.rules.defense.muzzleHeightShare;   // the shot leaves high up its body
    const c = this.coverPt;
    if (findCover(sim, m.x, m.z, o.x, o.z, false, opts, this.hit, c)
      && (c.x - m.x) * (c.x - m.x) + (c.z - m.z) * (c.z - m.z) <= H.coverReach * H.coverReach) {
      this.setDodge(sim, HUNT_DODGE.COVER, o, c.x, c.z);
    } else {
      let px = -(o.z - m.z), pz = o.x - m.x;   // perpendicular to the line monster -> bot
      const pl = Math.sqrt(px * px + pz * pz);
      if (pl > EPS) { px /= pl; pz /= pl; } else { px = 1; pz = 0; }
      if (-Math.sin(m.legYaw) * px - Math.cos(m.legYaw) * pz < 0) { px = -px; pz = -pz; }   // the legs' side
      this.setDodge(sim, HUNT_DODGE.SIDESTEP, o, m.x + px * H.sidestepDistance, m.z + pz * H.sidestepDistance);
    }
    this.dodgeT = (o.timer > 0 ? o.timer : 0) + H.coverHoldSeconds;
  }

  /**
   * Shield on a monster's wind-up at this bot from in front (DefenseBrain), but not on a leap's: that one is met at the
   * landing (escape: leapShield), else the hold / rest timing could leave the shield down when it lands
   */
  windupAtMe(sim) {
    const m = this.mech;
    const list = sim.monsters.list;
    const types = sim.world.defense.types;
    for (let i = 0; i < list.length; i++) {
      const o = list[i];
      if (!o.alive) continue;
      // [C112] the tentacles' aim / flight, the second head's wind-up at this bot: the shield too (0 while signatures off)
      if ((o.sig === SIG.PULL_AIM || o.sig === SIG.PULL_SHOT || o.sig === SIG.HEADS_WIND) && o.sigTarget === m.index
        && inShieldFront(sim, m, o.x, o.z)) return true;
      // [C113] a beam firing along the bot with its shield in front (the shield takes it)
      if (o.state === MONSTER_STATE.ATTACK && o.atk >= 0 && sim.world.defense.sigOn && this.inBeam(sim, o, 0) >= 0
        && inShieldFront(sim, m, o.x, o.z)) return true;
      if (o.state !== MONSTER_STATE.WINDUP || o.strikeTarget !== m.index) continue;
      if (types[o.type].attacks?.[o.atk]?.hunt === HUNT_ATTACK.LEAP) continue;
      if (sim.world.defense.sigOn && o.atk >= 0) {   // [C113] no shield against a discharge (it locks it) or what flies over it
        const k = huntAtk(sim.world.defense, types[o.type].attacks[o.atk]).rsig?.kind;
        const on = huntAtk(sim.world.defense, types[o.type].attacks[o.atk]) !== types[o.type].attacks[o.atk];
        if (on && (k === RSIG.DISCHARGE || k === RSIG.LOB || k === RSIG.LAVA || k === RSIG.GEYSER)) continue;
      }
      if (inShieldFront(sim, m, o.x, o.z)) return true;
    }
    return false;
  }

  // ------------------------------------------------------------------ [C113] ranged signatures
  /**
   * [C113] Dodges of the ranged signatures (only while signatures are in use; no rng): true = a dodge set this tick.
   *   zones - inside a warn circle (lob, lava ball, geyser) or a pool (slime, lava) + zoneEscapeMargin: out of it over the
   *           warning left (bestHeading; a pool: over one think), the most urgent warning first
   *   beam  - a charging (after the reaction) or firing beam's line over the bot (width + mech radius + beamDodgeMargin): a
   *           raisable shield in front stays (windupAtMe raises it), else beamSidestep m off the line
   */
  rangedReact(sim) {
    const m = this.mech;
    const H = this.dcfg;
    const mechR = sim.rules.mech.radius;
    const fx = sim.monsters.fx;
    if (fx && fx.zoneCount > 0) {
      const zs = fx.zones;
      let best = -1, bestT = Infinity;
      for (let k = 0; k < zs.length; k++) {
        const z = zs[k];
        if (!z.active || z.kind === RZONE.COLUMN) continue;
        const r = z.r + mechR + H.zoneEscapeMargin;
        const dx = m.x - z.x, dz = m.z - z.z;
        if (dx * dx + dz * dz >= r * r) continue;
        const pool = z.kind === RZONE.SLIME || z.kind === RZONE.LAVA;
        const T = pool ? this.cfg.thinkSeconds + z.t : z.t;   // pools after every warning
        if (T < bestT) { bestT = T; best = k; }
      }
      if (best >= 0) {
        const z = zs[best];
        const pool = z.kind === RZONE.SLIME || z.kind === RZONE.LAVA;
        this.bestHeading(sim, HUNT_DODGE.ESCAPE, zoneMon, z.x, z.z, pool ? this.cfg.thinkSeconds : z.t);
        return true;
      }
    }
    const react = this.diff.reactionTime * H.dodgeReactShare;
    const list = sim.monsters.list;
    for (let i = 0; i < list.length; i++) {
      const o = list[i];
      if (!o.alive || o.atk < 0 || (o.state !== MONSTER_STATE.WINDUP && o.state !== MONSTER_STATE.ATTACK)) continue;
      const sd = this.inBeam(sim, o, react);
      if (sd < 0) continue;
      if (m.def.hasShieldRaise && !(m.lockT > 0) && inShieldFront(sim, m, o.x, o.z)) continue;   // windupAtMe raises it
      if (this.dodgeMon === o.slot && this.dodge === HUNT_DODGE.SIDESTEP && this.dodgeT > 0) {
        this.goalX = this.dodgeX; this.goalZ = this.dodgeZ;   // chosen at the start of this beam
        return true;
      }
      let lx = -(m.z - o.z), lz = m.x - o.x;   // left of the line monster -> bot (about the beam's)
      const ll = Math.sqrt(lx * lx + lz * lz);
      if (ll > EPS) { lx /= ll; lz /= ll; } else { lx = 1; lz = 0; }
      const sg = sd > 0 ? 1 : -1;
      this.setDodge(sim, HUNT_DODGE.SIDESTEP, o, m.x + lx * sg * H.beamSidestep, m.z + lz * sg * H.beamSidestep);
      this.dodgeT = (o.timer > 0 ? o.timer : 0) + H.coverHoldSeconds;
      return true;
    }
    return false;
  }

  /**
   * [C113] Monster o charges (WINDUP, its wind-up older than react s: it faces its strike mech) or fires (ATTACK: its
   * facing) a beam whose line (range + its radius, width x size / 2 + mech radius + beamDodgeMargin) covers this bot:
   * 1 = the bot stands left of it, 0 = right; -1 = not in a beam
   */
  inBeam(sim, o, react) {
    const def = sim.world.defense;
    const at0 = def.types[o.type].attacks?.[o.atk];
    if (!at0) return -1;
    const at = huntAtk(def, at0);
    if (at === at0 || at.rsig.kind !== RSIG.BEAM) return -1;
    let yaw = o.yaw;
    if (o.state === MONSTER_STATE.WINDUP) {
      if (at.windup - o.timer < react) return -1;
      const s = o.strikeTarget >= 0 ? sim.mechs[o.strikeTarget] : null;   // it turns to its mech while charging
      if (s) yaw = yawOf(s.x - o.x, s.z - o.z);
    } else if (o.state !== MONSTER_STATE.ATTACK) return -1;
    const m = this.mech;
    const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
    const ax = m.x - o.x, az = m.z - o.z;
    const along = ax * fx + az * fz;
    if (along < 0 || along > at.rsig.reach + o.radius) return -1;
    const side = ax * -fz + az * fx;
    const half = (at.rsig.width * (o.scale ?? 1)) / 2 + sim.rules.mech.radius + this.dcfg.beamDodgeMargin;
    if (Math.abs(side) > half) return -1;
    return side >= 0 ? 1 : 0;
  }

  /**
   * [C113] The torso for the ranged signatures (after aim, only while they are in use): a flash winding up within its
   * range (after the reaction) turns the torso flashTurnDeg away from the lure; else the nearest flyer homing on this bot
   * within flyerShootRange is aimed at (led by flyerAimSeconds) - its pool index is returned (fireAtFlyer), else -1.
   * Blinded / inked: the aim swings blindSpreadDeg x the strength (a deterministic sine of the match time).
   */
  rangedAim(sim, cmd, dt) {
    const m = this.mech;
    const H = this.dcfg;
    const def = sim.world.defense;
    const list = sim.monsters.list;
    const types = def.types;
    const react = this.diff.reactionTime * H.dodgeReactShare;
    let turned = false, fi = -1;
    for (let i = 0; i < list.length && !turned; i++) {
      const o = list[i];
      if (!o.alive || o.state !== MONSTER_STATE.WINDUP || o.atk < 0) continue;
      const at0 = types[o.type].attacks?.[o.atk];
      const at = at0 ? huntAtk(def, at0) : null;
      if (!at || at === at0 || at.rsig.kind !== RSIG.FLASH || at.windup - o.timer < react) continue;
      const dx = o.x - m.x, dz = o.z - m.z;
      if (dx * dx + dz * dz > at.rsig.reach * at.rsig.reach) continue;
      const toLure = yawOf(dx, dz);
      const off = wrapAngle(m.legYaw + m.twist - toLure);
      this.wantYaw = wrapAngle(toLure + (off >= 0 ? 1 : -1) * H.flashTurnDeg * DEG_TO_RAD);
      this.wantPitch = 0;
      turned = true;
    }
    const fx = sim.monsters.fx;
    if (!turned && fx && fx.flyerCount > 0) {
      let bestD = H.flyerShootRange * H.flyerShootRange;
      for (let k = 0; k < fx.flyers.length; k++) {
        const f = fx.flyers[k];
        if (!f.active || f.target !== m.index) continue;
        const dx = f.x - m.x, dz = f.z - m.z;
        const d = dx * dx + dz * dz;
        if (d < bestD) { bestD = d; fi = k; }
      }
      if (fi >= 0) {
        const f = fx.flyers[fi];
        const px = f.x + f.vx * H.flyerAimSeconds, py = f.y + f.vy * H.flyerAimSeconds, pz = f.z + f.vz * H.flyerAimSeconds;
        const dx = px - m.x, dz = pz - m.z;
        this.wantYaw = yawOf(dx, dz);
        this.wantPitch = Math.atan2(py - sim.rules.mech.eyeHeight - m.alt, Math.max(Math.sqrt(dx * dx + dz * dz), EPS));
      }
    }
    if (turned || fi >= 0) {   // as aim(): the torso follows at the difficulty's rate
      const md = m.def;
      const rate = this.diff.aimRateShare * dt;
      this.aimYaw = approachAngle(this.aimYaw, this.wantYaw, md.twistRate * rate);
      this.aimYaw = clampAngleAround(this.aimYaw, m.legYaw, twistLimit(sim, m));
      this.aimPitch = approach(this.aimPitch, clamp(this.wantPitch, -md.pitchDown, md.pitchUp), md.pitchRate * rate);
      cmd.aimYaw = this.aimYaw;
      cmd.aimPitch = this.aimPitch;
    }
    const b = m.blind > m.ink ? m.blind : m.ink;
    if (b > 0) {   // the error only in the command (the brain's own aim state stays)
      const e = H.blindSpreadDeg * DEG_TO_RAD * b;
      const ph = TWO_PI * H.blindSpreadHz * sim.tick * sim.dt + m.index;
      cmd.aimYaw = wrapAngle(cmd.aimYaw + e * Math.sin(ph));
      cmd.aimPitch = clamp(cmd.aimPitch + e * Math.cos(ph), -m.def.pitchDown, m.def.pitchUp);
    }
    return fi;
  }

  /** [C113] Guns (not melee, not lock-on, not the shield arm) at flyer k when the torso is on it and it is within range */
  fireAtFlyer(sim, cmd, k) {
    const m = this.mech;
    if (m.overheated || !this.aimed(sim)) return;
    const f = sim.monsters.fx.flyers[k];
    const dx = f.x - m.x, dz = f.z - m.z;
    const d = Math.sqrt(dx * dx + dz * dz);
    const heatCap = sim.world.heat.max * this.diff.heatStopShare;
    for (let i = 0; i < m.arms.length; i++) {
      const arm = m.arms[i];
      const w = arm.weapon;
      if (!arm.alive || arm.reloadTimer > 0 || arm.mount.shieldRaise || w.kind === WEAPON_KIND.melee || w.lockTime > 0) continue;
      if (d > w.range || m.heat + w.heatPerShot + w.heatPerSec * this.cfg.laserHeatLookahead > heatCap) continue;
      cmd[arm.mount.trigger] = true;
    }
  }

  /** A bite wind-up at this bot that still lasts longer than the melee hook window: its time left, else -1 */
  biteSoon(sim) {
    const m = this.mech;
    const list = sim.monsters.list;
    const types = sim.world.defense.types;
    for (let i = 0; i < list.length; i++) {
      const o = list[i];
      if (!o.alive || o.state !== MONSTER_STATE.WINDUP || o.strikeTarget !== m.index) continue;
      if (types[o.type].attacks?.[o.atk]?.hunt === HUNT_ATTACK.BITE) return o.timer;
    }
    return -1;
  }

  /**
   * Guns and melee as DefenseBrain; a bite wind-up at this bot holds the melee blow back until the hook window
   * (meleeHookShare x meleeHookSeconds before the bite), so the blow counts as MELEE then (no knock-down)
   */
  fire(sim, cmd, t) {
    super.fire(sim, cmd, t);
    const m = this.mech;
    if (m.downed > 0) return;   // knocked down: every blow throws the monster off
    const left = this.biteSoon(sim);
    if (left < 0 || left <= sim.rules.defense.hunter.attacks.meleeHookSeconds * this.dcfg.meleeHookShare) return;
    for (let i = 0; i < m.arms.length; i++) {
      const arm = m.arms[i];
      if (arm.weapon.kind === WEAPON_KIND.melee && !arm.mount.shieldRaise) cmd[arm.mount.trigger] = false;
    }
  }

  // ------------------------------------------------------------------ torso
  /** The weak spot of monster t nearest to the bot's eye, into `spot`; false = its type has none */
  nearSpot(sim, t) {
    const def = sim.world.defense;
    const type = def.types[t.type];
    const spots = type?.weakSpots;
    if (!spots || spots.length === 0) return false;
    const m = this.mech;
    const tier = def.tiers[t.tier];
    const ey = sim.rules.mech.eyeHeight + m.alt;
    let best = 0, bestD = Infinity;
    for (let k = 0; k < spots.length; k++) {
      weakSpotCenter(t, type, tier, k, spot);
      const dx = spot.x - m.x, dy = spot.y - ey, dz = spot.z - m.z;
      const d = dx * dx + dy * dy + dz * dz;
      if (d < bestD) { bestD = d; best = k; }
    }
    weakSpotCenter(t, type, tier, best, spot);
    return true;
  }

  aim(sim, cmd, t, dt) {
    const m = this.mech;
    const lie = lieOf(sim, m);
    if (this.faceLand) {   // shield towards a landing it cannot leave
      this.wantYaw = yawOf(this.faceX - m.x, this.faceZ - m.z);
      this.wantPitch = 0;
    } else if (t && this.visible && lie > 0 && this.nearSpot(sim, t)) {
      this.leadTwitch(sim, t);   // knocked down: into the jaws, the head twitch led
      const dx = spot.x - m.x, dz = spot.z - m.z;
      this.wantYaw = wrapAngle(yawOf(dx, dz) + this.errYaw);
      this.wantPitch = Math.atan2(spot.y - sim.rules.mech.eyeHeight - m.alt, Math.max(Math.sqrt(dx * dx + dz * dz), EPS))
        + this.errPitch - lie;
    } else if (t && this.visible && this.spotAim && this.nearSpot(sim, t)) {
      let px = spot.x, pz = spot.z;
      const speed = this.shotSpeed();
      if (speed > 0 && this.diff.leadTarget > 0) {
        const lead = ((this.targetDist / speed) * this.diff.leadTarget) / dt;
        px += (t.x - t.prevX) * lead;
        pz += (t.z - t.prevZ) * lead;
      }
      const dx = px - m.x, dz = pz - m.z;
      this.wantYaw = wrapAngle(yawOf(dx, dz) + this.errYaw);
      this.wantPitch = Math.atan2(spot.y - sim.rules.mech.eyeHeight - m.alt, Math.max(Math.sqrt(dx * dx + dz * dz),
        this.cfg.aimMinDistance)) + this.errPitch;
    } else {
      super.aim(sim, cmd, t, dt);
      return;
    }
    const def = m.def;
    const rate = this.diff.aimRateShare * dt;
    this.aimYaw = approachAngle(this.aimYaw, this.wantYaw, def.twistRate * rate);
    this.aimYaw = clampAngleAround(this.aimYaw, m.legYaw, twistLimit(sim, m));
    this.aimPitch = approach(this.aimPitch, clamp(this.wantPitch, -def.pitchDown, def.pitchUp), def.pitchRate * rate);
    cmd.aimYaw = this.aimYaw;
    cmd.aimPitch = this.aimPitch;
  }

  /**
   * Knocked down: moves `spot` round the holder's centre to where the head twitch (pinJitter, the same pure function as
   * the simulation) will have turned it after the shot's flight + pinLeadSeconds, x the difficulty's leadTarget
   */
  leadTwitch(sim, t) {
    const P = sim.world.defense.pin;
    const share = this.diff.leadTarget;
    if (!P || !(share > 0) || t.state !== MONSTER_STATE.BITE_HOLD) return;
    const m = this.mech;
    const speed = this.shotSpeed();
    const dx = spot.x - m.x, dz = spot.z - m.z;
    const ahead = this.dcfg.pinLeadSeconds + (speed > 0 ? Math.sqrt(dx * dx + dz * dz) / speed : 0);
    pinJitter(P.jitter, t.id, sim.tick * sim.dt + ahead, t.holdT + ahead, jit);
    const d = wrapAngle(t.holdYaw + jit.yaw - t.yaw) * share;
    const c = Math.cos(d), s = Math.sin(d);
    const ox = spot.x - t.x, oz = spot.z - t.z;   // turned as weakSpotCenter turns by the yaw
    spot.x = t.x + ox * c + oz * s;
    spot.z = t.z - ox * s + oz * c;
  }
}
