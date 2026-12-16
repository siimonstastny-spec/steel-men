// STEEL MEN: Crew - the arena simulation (future host / server module). Fixed step (rules.sim.hz), deterministic
// (own seeded Rng, no Math.random, no clock), no three.js, DOM or input devices: it imports nothing outside src/sim
// and gets its data (balance.json, the arena layout, the resolved match), rules (ARENA_SIM, MECH_SHAPE, TARGET_SHAPES,
// ARENA_AI) and the AI brain factory (src/ai) from the caller.
// State changes only through commands: one per mech per tick (sim.commands[i]); the local player's comes with
// step(cmd), AI mechs get theirs from their brain inside the tick. The view reads the state (and prev* fields for
// interpolation) and the per-tick events (sim.events) right after each step.
//
//   const match = resolveMatch(balance, 'duel', { enemies: 2, difficulty: 'medium' });
//   const sim = new ArenaSim({ balance, arena, match, rules, seed, createBrain });
//   sim.step(command);          // one tick (see mech.js for the command shape); null = mech 0 uses its brain, if any
//   sim.reset(seed);            // new round
//   sim.stateHash();            // uint32 over the whole state (determinism checks)
//
// Mechs: sim.mechs[] in match.mechs order (0 = the local player / host view, also sim.player); targets: sim.targets[]
// (test arena). Teams (block C4b): mech.team 0 / 1; sim.winnerTeam = the team left standing (-1 = undecided),
// sim.result = the round from mech 0's side (RESULT). Free for all (block C20, match.ffa): mech.team = mech index,
// the last mech standing wins (sim.winnerTeam = sim.winnerMech = its index). Stats: mech.stats per mech; sim.stats = mech 0's (+ ticks).
// Defense (block C24, match.coop): every mech team 0, sim.monsters / sim.core / sim.defense (defense.js, monsters.js,
// core.js), the data comes as balance.defense (data/defense.json); the round ends only when the building falls
// (sim.result = LOSE for all, sim.winnerTeam = TEAM.MONSTERS), destroyed mechs respawn.
// Steelfront (block C123, match.steelfront): the team deathmatch core with unlimited reinforcements + sim.steelfront
// (steelfront.js: structures as obstacle boxes, towers, money); the round ends only when a main building falls.
// Brains: createBrain(sim, mech) -> { reset(sim), think(sim, cmd, dt), hash(add) } for every AI mech (and for mech 0
// too with autoPlayer: true - AI vs. AI tests). Brains think in mech order before any body moves (fixed order).

import { Rng, seedFrom } from './Rng.js';
import { buildWorld, WEAPON_KIND } from './world.js';
import { createSpawnRoll, rollSpawns } from './spawnZones.js';   // block C27
import { EventBuffer, EV, EV_FLAG, SURFACE } from './events.js';
import { ProjectilePool } from './projectiles.js';
import { createHit } from './raycast.js';
import { createCommand, clearCommand, createMech, resetMech, stepMechBody, stepMechWeapons, stopBeams } from './mech.js';
import { createTargets, resetTarget, stepTargets, damageTarget } from './targets.js';
import { damageMech } from './damage.js';
import { stepAbilities, hashAbilities, avoidHit, reflectProjectile, reflectBeam, AVOID, AVOID_SRC } from './abilities.js';   // C83
import { resolveMatch, MODE, RESULT } from './match.js';
import { resetEnergy } from './energy.js';
import { TEAM } from './world.js';
import { createDefense, resetDefense, stepWaves, stepRespawn, hashDefense, stepReady } from './defense.js';   // C79 stepReady
import { stepMonsters, damageMonster, monsterProjectileHit } from './monsters.js';
import { serviceCommand, stepService } from './service.js';   // block C60
import { resetStructures, buildCommand, stepStructures, stepWork } from './structures.js';   // block C74
import { stepCrystals } from './crystals.js';                                                // block C74
import { createUpgrades, resetUpgrades, upgradeCommand, stepUpgrades, hashUpgrades } from './upgrades.js';   // block C78
import { createReinforce, resetReinforce, stepReinforce, tdmTimeWinner, hashReinforce } from './reinforce.js';   // block C67
import { prepareAuxWorld, stepAux, auxSplash, hashAux } from './auxWeapons.js';   // block C85: torso / legs slot weapons
import { prepareActiveWorld, stepActive, hashActive } from './activeAbilities.js';   // block C86: active abilities
import { createCampaign, resetCampaign, stepCampaign, hashCampaign, raidHit } from './campaign.js';   // block C92: campaign missions; [C97] raidHit
import { stepOnFoot } from './onFoot.js';   // [C94] the player on foot (campaign)
import { outroBoard } from './onFootScript.js';   // [C94 review] the outro's board command (cmd.board)
import { createVehicles, resetVehicles, stepVehicles, damageVehicle, vehicleSplash, hashVehicles } from './vehicles.js';   // [C95]
import { createWaveVehicles } from './vehicles.js';   // [C124] Steelfront tank waves (the vehicle pool)
import { createSteelfront, resetSteelfront, stepSteelfront, hitStructure, structureOfBox, hashSteelfront } from './steelfront.js';   // [C123]
import { unitHitStructure } from './steelfront.js';   // [C124] a wave unit's shot on a structure
import { createShop, resetShop, stepShop } from './steelfrontShop.js';   // [C126] Steelfront assembly (parts during the match)
import { createJungle, resetJungle, stepJungle, hashJungle } from './steelfrontJungle.js';   // [C125] jungle camps, bosses
import { createPractice, resetPractice, stepPractice, hashPractice } from './practice.js';   // [C135] Practice (range, room)

export const PHASE = Object.freeze({ PLAYING: 'playing', OVER: 'over' });
export { MODE, RESULT };

const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;
const HASH_SCALE = 1000;   // state hash quantisation (mm, mrad)
const NO_TEAM = -1;        // sim.winnerTeam while the round is undecided

export class ArenaSim {
  /**
   * @param {{ balance: object, arena: object, match?: object, rules: { sim, mech, targets, ai },
   *           seed?: number|string, createBrain?: (sim: ArenaSim, mech: object) => object, autoPlayer?: boolean }} opts
   *   arena = parsed data/arenas/<id>.json; match = resolveMatch(...) (default: the balance's default mode)
   */
  // [C85 fix] matchSeed = the seed the bots' slot sets are rolled with (auxWeapons.js prepareAuxWorld; default = seed):
  // fixed for the whole match, later rounds reset() with other seeds; replays pass the recorded one (TM2 replay v2).
  // auxBots = false: no bot slot sets (replays of logs recorded before them, replay v1)
  // [C86] activeBots = false: no bot active-ability sets (replays recorded before C86; default = auxBots)
  constructor({ balance, arena, match = null, rules, seed = 0, createBrain = null, autoPlayer = false, matchSeed = seed,
    auxBots = true, activeBots = auxBots }) {
    this.rules = rules;
    this.hz = rules.sim.hz;
    this.dt = 1 / rules.sim.hz;
    this.match = match ?? resolveMatch(balance);
    this.autoPlayer = autoPlayer === true;   // C74: mech 0 driven by the AI is no human (crystals.js)
    this.world = buildWorld(balance, arena, this.match, rules);
    // block C85: world.aux rules, def.aux slot weapons (before the mechs are made); matchSeed: the bots' slot sets (own rng)
    prepareAuxWorld(this.world, balance, matchSeed, auxBots);
    // block C86: world.act rules (balance.activeAbilities), def.act active abilities, the bots' ability sets (own rng)
    prepareActiveWorld(this.world, balance, matchSeed, activeBots);
    this.matchSeed = matchSeed;   // [C85 fix] recorded by the tester (Recorder replay.matchSeed)
    this.rng = new Rng(seed);
    this.events = new EventBuffer(rules.sim.maxEvents);
    this.projectiles = new ProjectilePool(rules.sim.maxProjectiles);
    this.scratchHit = createHit();
    this.mechs = this.world.arena.mechSpawns.map((spawn, i) => createMech(spawn, i));
    this.playerIndex = 0;
    this.player = this.mechs[0];
    this.commands = this.mechs.map(() => createCommand());
    this.targets = createTargets(this.world);
    // block C24, Defense (match.coop): monsters (sim.monsters), the building (sim.core), waves / respawn (sim.defense)
    this.monsters = null;
    this.core = null;
    this.defense = null;
    this.crystals = null;     // block C74: points / crystals (crystals.js), structures (structures.js) - set by createDefense
    this.structures = null;
    this.upgrades = null;     // block C78: mech upgrades for points (upgrades.js) - only with points and data upgrades
    if (this.world.defense) {
      createDefense(this, balance.defense);   // [C109] the raw data too (Monster Hunter pin section)
      createUpgrades(this, balance.defense?.upgrades);
    }
    // block C60: the world's rule "arms break instead of falling off" (Defense data damage.armBreaks; damage.js partPresent)
    // [C123] the same rule from the Steelfront data (data/steelfront.json damage.armBreaks: arms are deactivated, not lost)
    if (this.world.defense?.armBreaks || this.world.steelfront?.armBreaks) for (let i = 0; i < this.mechs.length; i++) this.mechs[i].armsBreak = true;
    this.service = !!this.world.defense?.service;   // block C60: service at the building (service.js)
    // block C67, team deathmatch (match.tdm): reinforcements, respawn queue, lifts, loadout choices (reinforce.js)
    this.reinforce = null;
    if (this.match.tdm) createReinforce(this);
    // [C123] Steelfront (match.steelfront): structures, towers, money, the match end (steelfront.js); after the reinforcements
    // (it sets their delay / protection from the mode's data), before the brains (they read the structures)
    this.steelfront = null;
    if (this.match.steelfront && this.world.steelfront) createSteelfront(this);
    // [C126] the assembly (balance.steelfront.shop + arena steelfront.assemblies; null without them): after the
    // reinforcements (it keeps the bought definition as their only loadout choice) and the money
    this.shop = null;
    if (this.steelfront) createShop(this, balance, arena);
    // [C125] the jungle (arena steelfront.jungle + data jungle + balance.steelfrontMonsters; null without them): sets
    // world.defense (its monster types) and sim.monsters (the pool); sim.defense stays null (no waves, no building)
    this.jungle = null;
    if (this.steelfront) createJungle(this, balance);
    // block C92, campaign mission (match.campaign): objectives, triggers, groups, start conditions (campaign.js); before the
    // brains (a night / storm variant shortens world.difficulty.sightRange, which the brains keep)
    this.campaign = null;
    this.onFoot = null;   // [C94] the player on foot (onFoot.js; made by createCampaign)
    // [C95] campaign vehicles (vehicles.js; null = the mission has none) - before createCampaign, which maps its groups
    this.vehicles = null;
    if (this.match.campaign) createVehicles(this, balance);
    // [C124] Steelfront: the tank waves' vehicle pool (vehicles.js createWaveVehicles; null without a waves section)
    else if (this.steelfront) createWaveVehicles(this, balance);
    if (this.match.campaign) createCampaign(this);
    // [C135] Practice (match.practice): roles, the room and the respawns (practice.js); before the brains (they read them)
    this.practice = null;
    if (this.match.practice) createPractice(this, arena);
    // mech 0's own stats object (HUD, round-over screen, single player) plus the round's tick count
    this.stats = this.player.stats;
    this.stats.ticks = 0;
    this.tick = 0;
    this.phase = PHASE.PLAYING;
    this.result = RESULT.NONE;
    this.winnerTeam = NO_TEAM;
    this.endTimer = 0;
    // C20: round time limit (team / free-for-all rounds, match.roundTimeLimit s): decided on points at this tick
    this.limitTicks = Math.round((this.match.roundTimeLimit ?? 0) * this.hz);
    this.timedOut = false;   // the round was decided by the time limit
    this.seed = seed;
    // block C27: arena with spawn zones - the start points are drawn at every reset from an own generator (round seed ^
    // rules.spawn.salt), so the main sim.rng sequence stays as without zones. sim.spawnRoll = the last roll (tests, debug).
    this.spawnRng = this.world.arena.spawnZones ? new Rng(0) : null;
    this.spawnRoll = this.spawnRng ? createSpawnRoll(this.mechs.length) : null;
    // brains need a difficulty level (world.difficulty null = balance without ai levels: AI mechs stand still)
    this.brains = this.mechs.map((m) => ((m.spawn.ai || (autoPlayer && m === this.player)) && createBrain
      && this.world.difficulty ? createBrain(this, m) : null));
    this.reset(seed);
  }

  /** Starts a new round (same arena) with a seed */
  reset(seed = this.seed) {
    this.seed = seed;
    this.rng.seed(seed);
    this.tick = 0;
    this.phase = PHASE.PLAYING;
    this.result = RESULT.NONE;
    this.winnerTeam = NO_TEAM;
    this.endTimer = 0;
    this.timedOut = false;
    this.events.clear();
    this.projectiles.clear();
    if (this.structures) resetStructures(this);   // C74: the structure boxes leave the obstacles before the spawn roll
    if (this.spawnRng) this.rollSpawnZones(seed);   // block C27: new start points before the mechs go back to them
    // C78: no levels, nothing unlocked (every mech back to its pilot bonus) - before resetEnergy, which reads the factors
    if (this.upgrades) resetUpgrades(this);
    for (let i = 0; i < this.mechs.length; i++) {
      resetMech(this.mechs[i]);
      resetEnergy(this, this.mechs[i]);
      clearCommand(this.commands[i]);
    }
    for (let i = 0; i < this.targets.length; i++) resetTarget(this.targets[i]);
    if (this.defense) resetDefense(this);
    if (this.reinforce) resetReinforce(this);   // C67: every mech waits in its bunker for the first ride
    if (this.steelfront) resetSteelfront(this);   // C123: structures whole, money = start (before the brains: they read them)
    if (this.shop) resetShop(this);   // C126: start kits, nothing owned, zones free (after resetReinforce's choice 0)
    if (this.jungle) resetJungle(this);   // C125: every camp and boss on its place
    if (this.practice) resetPractice(this);   // C135: the room ready, nobody waiting (before the brains: they read the room)
    for (let i = 0; i < this.brains.length; i++) this.brains[i]?.reset(this);
    this.stats.ticks = 0;   // the mechs' stats were zeroed by resetMech
    if (this.vehicles) resetVehicles(this);   // C95: before resetCampaign, which hides the vehicles of trigger groups
    if (this.campaign) resetCampaign(this);   // C92: hidden groups, start conditions, first objectives (after the brains)
  }

  /**
   * Block C27: draws every mech's start into the arena's spawn zones (spawnZones.js) and writes it into its spawn
   * (mech.spawn = world.arena.mechSpawns[i], read by resetMech and the client's prediction)
   */
  rollSpawnZones(seed) {
    this.spawnRng.seed((seedFrom(seed) ^ this.rules.spawn.salt) >>> 0);
    const roll = this.spawnRoll;
    rollSpawns(this, this.match, this.spawnRng, roll);
    for (let i = 0; i < this.mechs.length; i++) {
      const s = this.mechs[i].spawn;
      s.x = roll.x[i]; s.z = roll.z[i]; s.yaw = roll.yaw[i];
    }
  }

  /**
   * One fixed tick. playerCmd drives mech 0 (null = its brain or the command already in sim.commands[0]); AI mechs
   * get their commands from their brains, other mechs use sim.commands[i] as set by the caller (network later).
   */
  step(playerCmd = null) {
    this.events.clear();
    if (this.campaign) this.campaign.outCount = 0;   // C92: the mission's notices of the last tick are read
    if (this.phase !== PHASE.PLAYING) {
      // [C94 review 3.1] the won mission's outro boarding (script outroBoot, P1): the one command an over round takes
      if (this.campaign && this.phase === PHASE.OVER && playerCmd?.board === true) outroBoard(this);
      return;
    }
    const dt = this.dt;
    this.tick++;
    this.stats.ticks++;
    const mechs = this.mechs;
    // 1. decisions on last tick's state (fixed order)
    for (let i = 0; i < mechs.length; i++) {
      const brain = this.brains[i];
      if (brain && !(i === this.playerIndex && playerCmd)) brain.think(this, this.commands[i], dt);
    }
    // 1b. block C60: service presses (start / end) before any body moves (a servicing mech stands this tick)
    if (this.service) for (let i = 0; i < mechs.length; i++) serviceCommand(this, mechs[i], this.commandFor(i, playerCmd));
    // 1c. block C74: build ops (build / cancel / demolish / repair); moving interrupts a build before the body moves
    if (this.structures) for (let i = 0; i < mechs.length; i++) buildCommand(this, mechs[i], this.commandFor(i, playerCmd));
    // 1d. block C78: upgrade purchases (the bodies and weapons of this tick already use the new level)
    if (this.upgrades) for (let i = 0; i < mechs.length; i++) upgradeCommand(this, mechs[i], this.commandFor(i, playerCmd));
    // 1e. block C79: 'ready' presses of the first countdown (everyone ready -> waves.readyBreak); hash in hashDefense
    if (this.defense) stepReady(this, playerCmd);
    // 1f. block C126: Steelfront assembly - zones, purchases, mounting (a mounting mech stands this tick)
    if (this.shop) stepShop(this, playerCmd);
    // 2. bodies, 3. targets (Defense: waves, monsters, C74 turrets), 4. weapons, 5. projectiles (Defense: 5b. crystals,
    // 6. respawn, 7. service, 7b. build progress / repairs)
    for (let i = 0; i < mechs.length; i++) stepMechBody(this, mechs[i], this.commandFor(i, playerCmd), dt);
    stepTargets(this, dt);
    if (this.vehicles) stepVehicles(this, dt);   // C95: campaign vehicles (drive, turret, fire) after the mech bodies
    if (this.defense) { stepWaves(this, dt); stepMonsters(this, dt); }
    else if (this.jungle) stepMonsters(this, dt);   // C125: the jungle's monsters (camp mode; no waves)
    if (this.structures) stepStructures(this, dt);   // C74: turrets, the monster flow field rebuild
    for (let i = 0; i < mechs.length; i++) stepMechWeapons(this, mechs[i], this.commandFor(i, playerCmd), dt);
    // 4b. block C85: torso / legs slot weapons (after the arms: the lock of this tick is known)
    if (this.world.aux) for (let i = 0; i < mechs.length; i++) stepAux(this, mechs[i], this.commandFor(i, playerCmd), dt);
    // 4c. block C86: charge hits of this tick, cloak broken by this tick's shots, who is cloaked / revealed
    if (this.world.act) stepActive(this, dt);
    this.projectiles.step(this, dt);
    stepAbilities(this, dt);   // C83: part / area shield recharge, self-repair (after this tick's shots and hits)
    if (this.crystals) stepCrystals(this, dt);       // C74: pick-up after this tick's moves and kills
    if (this.upgrades) stepUpgrades(this);           // C78: levels unlocked by a boss killed this tick
    if (this.defense) stepRespawn(this, dt);
    if (this.service) stepService(this, dt);   // C60: repair, end (done / destroyed / round decided)
    if (this.structures) stepWork(this, dt);   // C74: build progress, repairs (end: work interrupted this tick)
    if (this.jungle) stepJungle(this, dt);   // C125: jungle kills -> money / events, respawn countdowns (before the match end)
    if (this.steelfront) stepSteelfront(this, dt);   // C123: money for this tick's kills, towers fire
    if (this.reinforce) stepReinforce(this, dt, playerCmd);   // C67: deaths, lifts, queue, round end
    if (this.campaign) stepCampaign(this, dt);   // C92: objectives, triggers, spawns, the mission's end
    if (this.practice) stepPractice(this, dt);   // C135: comebacks, the room's trigger / reset
    // [C94] the player on foot walks with the player's command (its mech, if any, got the parked command: commandFor)
    if (this.onFoot?.active) stepOnFoot(this, playerCmd ?? this.commands[this.playerIndex], dt);
    // C20: time limit reached without a decision -> decided on points
    if (this.result === RESULT.NONE && this.limitTicks > 0 && this.tick >= this.limitTicks) this.decideByTime();
    // round end: the decided round runs on for the mode's delay (wrecks fall), then the phase turns over
    if (this.result !== RESULT.NONE) {
      this.endTimer -= dt;
      if (this.endTimer <= 0) {
        this.phase = PHASE.OVER;
        for (let i = 0; i < mechs.length; i++) stopBeams(this, mechs[i]);   // no beam stays on in the frozen state
      }
    }
  }

  commandFor(i, playerCmd) {
    if (i === this.playerIndex && this.onFoot?.active) return this.onFoot.idle;   // [C94] its pilot is out: it stands
    return i === this.playerIndex && playerCmd ? playerCmd : this.commands[i];
  }

  /**
   * Decides the round once (called when a mech or a target is destroyed). Team match: a team with no mech standing
   * loses (the round goes on while mech 0 is a wreck). Single player: mech 0 destroyed = lose; duel with no enemy
   * standing = win; mission goal match.goalKills reached by mech 0 = win (block C8; free targets play has none).
   * sim.result is always from mech 0's side, sim.winnerTeam the team that won.
   */
  checkRoundEnd() {
    if (this.result !== RESULT.NONE) return;
    if (this.match.coop) return;   // block C24, Defense: only the building decides (core.js damageCore)
    if (this.match.tdm) return;    // block C67: reinforce.js decides at the end of the tick (reinforcements, queue)
    if (this.match.campaign) return;   // block C92: campaign.js decides at the end of the tick (objectives, player down)
    if (this.match.practice) return;   // block C135: Practice never ends by itself (pause -> Exit; practice.js respawns)
    const p = this.player;
    const other = p.team === 0 ? 1 : 0;
    let winner = NO_TEAM;
    if (this.match.teamMatch) winner = this.lastTeamStanding();   // two teams or a free-for-all (C20): one team left
    else if (!p.alive) winner = other;
    else if (this.match.winOnNoEnemies && this.enemiesAlive() === 0) winner = p.team;
    else if (this.match.goalKills > 0 && this.goalCount(p.stats) >= this.match.goalKills) winner = p.team;   // mission goal (C8)
    if (winner === NO_TEAM) return;
    this.decide(winner);
  }

  /** The round is decided for `winner` (team; FFA = mech index): result from mech 0's side, ROUND_END (c = 1: on time) */
  decide(winner) {
    const result = winner === this.player.team ? RESULT.WIN : RESULT.LOSE;
    this.winnerTeam = winner;
    this.result = result;
    this.endTimer = this.match.roundEndDelay;
    const e = this.events.push(EV.ROUND_END, result);
    if (e) { e.b = winner; e.c = this.timedOut ? 1 : 0; }
  }

  /**
   * C20: the time limit ran out (match.roundTimeLimit). Free for all: the standing mech with the most kills, then more
   * damage dealt, then the lower index. Team match: the team with more mechs standing, then more HP left (core and parts
   * of its standing mechs), then more damage dealt, then team 0.
   */
  decideByTime() {
    const mechs = this.mechs;
    let winner = NO_TEAM;
    if (this.reinforce) {   // C67: more reinforcements, then more mechs in play, more HP, more damage
      winner = tdmTimeWinner(this);
    } else if (this.match.ffa) {
      let best = -1;
      for (let i = 0; i < mechs.length; i++) {
        const m = mechs[i];
        if (!m.alive) continue;
        if (best < 0) { best = i; continue; }
        const b = mechs[best].stats, s = m.stats;
        if (s.kills > b.kills || (s.kills === b.kills && s.damageDealt > b.damageDealt)) best = i;
      }
      winner = best >= 0 ? mechs[best].team : this.lastTeamStanding();
    } else {
      let alive0 = 0, alive1 = 0, hp0 = 0, hp1 = 0, dmg0 = 0, dmg1 = 0;
      for (let i = 0; i < mechs.length; i++) {
        const m = mechs[i];
        const first = m.team === 0;
        if (first) dmg0 += m.stats.damageDealt; else dmg1 += m.stats.damageDealt;
        if (!m.alive) continue;
        if (first) { alive0++; hp0 += m.hp; } else { alive1++; hp1 += m.hp; }
      }
      if (alive0 !== alive1) winner = alive0 > alive1 ? 0 : 1;
      else if (hp0 !== hp1) winner = hp0 > hp1 ? 0 : 1;
      else winner = dmg1 > dmg0 ? 1 : 0;
    }
    this.timedOut = true;
    this.decide(winner);
  }

  /** C20: seconds left of the round's time limit, -1 = no limit (HUD) */
  timeLeft() {
    if (this.limitTicks <= 0) return -1;
    return this.limitTicks > this.tick ? (this.limitTicks - this.tick) * this.dt : 0;
  }

  /**
   * What the mission goal (match.goalKills) counts for a mech's stats: destroyed targets in a targets mode, enemy mechs
   * otherwise (block C15 split them; before, stats.kills counted both - the goal behaves as it did)
   */
  goalCount(stats) {
    return this.match.targets ? stats.targetsDestroyed : stats.kills;
  }

  /**
   * The only team with living mechs, NO_TEAM while two or more teams stand. Nobody standing (cannot happen through
   * damage - the round is decided at the first deciding wreck - but kept total): the team of the mech destroyed last
   * (lowest index on the same tick).
   */
  lastTeamStanding() {
    let team = NO_TEAM;
    let last = -1;
    for (let i = 0; i < this.mechs.length; i++) {
      const m = this.mechs[i];
      if (!m.alive) {
        if (last < 0 || m.deathTick > this.mechs[last].deathTick) last = i;
        continue;
      }
      if (team === NO_TEAM) team = m.team;
      else if (m.team !== team) return NO_TEAM;
    }
    return team !== NO_TEAM ? team : (last >= 0 ? this.mechs[last].team : NO_TEAM);
  }

  /** Block C20: the mech that won a free-for-all round (its team = its index), -1 = undecided or a team match */
  get winnerMech() {
    return this.match.ffa && this.winnerTeam >= 0 ? this.winnerTeam : -1;
  }

  /** Living mechs of a team */
  teamAlive(team) {
    let n = 0;
    for (let i = 0; i < this.mechs.length; i++) {
      const m = this.mechs[i];
      if (m.alive && m.team === team) n++;
    }
    return n;
  }

  /** Living mechs hostile to the player */
  enemiesAlive() {
    let n = 0;
    const team = this.player.team;
    for (let i = 0; i < this.mechs.length; i++) {
      const m = this.mechs[i];
      if (m.alive && m.team !== team) n++;
    }
    return n;
  }

  /** Mechs hostile to the player at the start of the round */
  enemiesTotal() {
    let n = 0;
    for (let i = 0; i < this.mechs.length; i++) if (this.mechs[i].team !== this.player.team) n++;
    return n;
  }

  /** Triangular roll in (-1, 1) from rules.sim.spreadSigmas uniform rolls */
  spreadRoll() {
    const n = this.rules.sim.spreadSigmas;
    let sum = 0;
    for (let i = 0; i < n; i++) sum += this.rng.next();
    return (sum - n / 2) / (n / 2);
  }

  /**
   * Spawns a weapon's projectile from (x, y, z) towards direction (dx, dy, dz) (any length), with the weapon's spread.
   * team = shooter's team, owner = shooter mech index (-1 = a target / turret).
   */
  fireProjectile(x, y, z, dx, dy, dz, weapon, team, owner) {
    let yaw = Math.atan2(-dx, -dz);
    let pitch = Math.atan2(dy, Math.sqrt(dx * dx + dz * dz));
    if (weapon.spread > 0) {
      yaw += this.spreadRoll() * weapon.spread;
      pitch += this.spreadRoll() * weapon.spread;
    }
    const cp = Math.cos(pitch);
    const v = weapon.projectileSpeed;
    const p = this.projectiles.spawn(x, y, z, -Math.sin(yaw) * cp * v, Math.sin(pitch) * v, -Math.cos(yaw) * cp * v,
      weapon.life, team, owner, weapon.damage, weapon.kind);
    if (p) {
      p.dmgKind = weapon.damageKind;   // [C83] mechs and targets / turrets alike (world.js prepareWeapon)
      p.fx = weapon; p.fxId = p.id;    // [C88] visual only: which weapon's effect models the view draws
    }
    return p;
  }

  /**
   * Called by the projectile pool when a projectile hits something. Returns true when the projectile goes on (block C83:
   * a deflector sent it back), else the pool removes it. C83: a mech hit first rolls the mech's evasion (the shot is
   * gone, no damage) and deflection (abilities.js avoidHit).
   */
  onProjectileHit(p, hit) {
    if (hit.surface === SURFACE.MECH) {   // C83: evasion / deflection before anything (mech or monster projectile)
      const target = this.mechs[hit.index];
      const av = avoidHit(this, target, p.owner, AVOID_SRC.PROJECTILE, p, hit.x, hit.y, hit.z, p.sx, p.sz);
      if (av === AVOID.EVADED) return false;
      if (av === AVOID.DEFLECTED) return reflectProjectile(this, target, p, hit.x, hit.y, hit.z);
    }
    if (p.team === TEAM.MONSTERS) { monsterProjectileHit(this, p, hit); return false; }   // block C24: acid / plasma
    // [C124] Steelfront: a wave unit's shot (its weapon is marked sfUnit) on a structure box - x unitDamageShare; the hit
    // below then only plays the impact (owner -1 does nothing to a structure)
    if (hit.surface === SURFACE.OBSTACLE && this.steelfront && p.fx?.sfUnit === true) {
      unitHitStructure(this, hit.index, p.damage, p.team, hit.x, hit.y, hit.z);
    }
    if (p.air && this.campaign) raidHit(this, p, hit);   // [C97] an aircraft's shot / bomb / crash in a raid objective's zone
    if (p.kind === WEAPON_KIND.missile) {
      // a missile explodes: MISSILE_HIT instead of the plain impact (the hit body still gets HIT_MECH / HIT_TARGET)
      const e = this.events.push(EV.MISSILE_HIT, hit.surface, 0, p.damage, hit.x, hit.y, hit.z);
      if (e) e.d = p.owner;
      this.applyHit(p.owner, p.damage, p.sx, p.sz, hit, !p.reflected, false, false, p.dmgKind, true);
      if (p.splash > 0) auxSplash(this, p, hit);   // block C85: slot weapons' splash around the hit
      if (p.splash > 0 && this.vehicles) vehicleSplash(this, p, hit);   // C95: and on the campaign vehicles
      return false;
    }
    this.applyHit(p.owner, p.damage, p.sx, p.sz, hit, !p.reflected, true, false, p.dmgKind, true);
    if (p.splash > 0) auxSplash(this, p, hit);   // block C85
    if (p.splash > 0 && this.vehicles) vehicleSplash(this, p, hit);   // C95
    return false;
  }

  /**
   * Damage of a shot / strike / beam tick at a hit (raycast result). owner = shooter mech index (-1 = turret),
   * (sx, sz) = where it came from; countHit = counts for the player's accuracy; impact = IMPACT event on the world;
   * beam = a laser beam tick (its hit events carry EV_FLAG.BEAM in ev.f). Block C83: kind = DAMAGE_KIND (abilities.js);
   * avoided = evasion / deflection already rolled (projectiles: onProjectileHit), else a mech hit rolls them here.
   * Returns false when a mech hit did not land (evaded, deflected, or the mech is protected after a respawn, C24): the
   * melee step then sends no MELEE_HIT (review C83 / C84).
   */
  applyHit(owner, damage, sx, sz, hit, countHit, impact, beam = false, kind = 0, avoided = false) {
    const ev = this.events;
    ev.flags = beam ? EV_FLAG.BEAM : 0;
    const landed = this.resolveHit(owner, damage, sx, sz, hit, countHit, impact, beam, kind, avoided);
    ev.flags = 0;
    return landed;
  }

  resolveHit(owner, damage, sx, sz, hit, countHit, impact, beam = false, kind = 0, avoided = false) {
    const ev = this.events;
    const stats = owner >= 0 ? this.mechs[owner].stats : null;   // null = a turret's shot
    if (hit.surface === SURFACE.TARGET) {
      const t = this.targets[hit.index];
      const killed = damageTarget(this, t, hit.zone, damage, owner);
      if (stats) {
        if (countHit) stats.hits++;
        if (killed && this.winnerTeam < 0) {   // a decided round keeps its score
          stats.targetsDestroyed++;            // block C15: targets apart from mech kills
          this.checkRoundEnd();                // mission goal reached? (match.goalKills, block C8)
        }
      }
      const e = ev.push(EV.HIT_TARGET, hit.index, hit.zone, damage, hit.x, hit.y, hit.z);
      if (e) e.d = owner;
      return true;
    }
    if (hit.surface === SURFACE.MECH) {
      const target = this.mechs[hit.index];
      if (!avoided) {   // C83: a blow / beam tick - evasion, a beam also a deflector with `beams`
        const av = avoidHit(this, target, owner, beam ? AVOID_SRC.BEAM : AVOID_SRC.STRIKE, null, hit.x, hit.y, hit.z, sx, sz);
        if (av === AVOID.EVADED) return false;
        if (av === AVOID.DEFLECTED) {
          reflectBeam(this, target, owner, damage, kind, WEAPON_KIND.laser, hit.x, hit.y, hit.z);
          return false;
        }
      }
      if (stats && countHit) stats.hits++;
      damageMech(this, target, hit.zone, damage, owner, sx, sz, hit.x, hit.y, hit.z, kind);
      return !(target.protect > 0);   // C24: a protected mech takes nothing (damageMech)
    }
    if (hit.surface === SURFACE.MONSTER) {   // block C24 (HIT_MONSTER; hits count for accuracy like any body)
      if (stats && countHit) stats.hits++;
      if (hit.zone >= 1) {   // C61: weak spot (raycast zone 1 + spot index): x its multiplier, HIT_MONSTER gets WEAK
        const m = this.monsters.list[hit.index];
        const spot = this.world.defense.types[m.type].weakSpots[hit.zone - 1];
        damageMonster(this, hit.index, damage * (spot ? spot.mul : 1), owner, hit.x, hit.y, hit.z, spot ? EV_FLAG.WEAK : 0);
      } else damageMonster(this, hit.index, damage, owner, hit.x, hit.y, hit.z);
      return true;
    }
    if (hit.surface === SURFACE.VEHICLE) {   // C95: a campaign vehicle (vehicles.js: EV.VEHICLE_HIT / DESTROYED)
      if (stats && countHit) stats.hits++;
      const v = this.vehicles.list[hit.index];
      damageVehicle(this, v, hit.zone, damage, owner, kind, hit.x, hit.y, hit.z);
      return !v.invulnerable;
    }
    // [C123] Steelfront: an obstacle box that is a structure (box.sf) takes the hit (steelfront.js: full damage, own team /
    // turrets / rubble / a protected main building nothing); the impact effect below shows on it either way
    if (hit.surface === SURFACE.OBSTACLE && this.steelfront) {
      const si = structureOfBox(this, hit.index);
      if (si >= 0 && hitStructure(this, si, damage, owner, hit.x, hit.y, hit.z) && stats && countHit) stats.hits++;
    }
    if (impact) ev.push(EV.IMPACT, hit.surface, 0, 0, hit.x, hit.y, hit.z);
    return true;
  }

  /** Accuracy 0..1 of the round so far */
  accuracy() { return this.stats.shots > 0 ? this.stats.hits / this.stats.shots : 0; }

  /** Seconds played this round */
  roundSeconds() { return this.stats.ticks * this.dt; }

  /** Number of targets currently standing */
  targetsAlive() {
    let n = 0;
    for (let i = 0; i < this.targets.length; i++) if (this.targets[i].alive) n++;
    return n;
  }

  /** uint32 hash over the simulation state (quantised): two runs with the same seed and commands must match */
  stateHash() {
    let h = FNV_OFFSET;
    const add = (v) => { h = Math.imul(h ^ (Math.round(v * HASH_SCALE) | 0), FNV_PRIME); };
    add(this.tick);
    h = Math.imul(h ^ (this.rng.state | 0), FNV_PRIME);
    for (const p of this.mechs) {
      add(p.x); add(p.z); add(p.legYaw); add(p.twist); add(p.pitch); add(p.speed); add(p.strafeSpeed); add(p.heat);
      add(p.alive ? 1 : 0); add(p.overheated ? 1 : 0); add(p.mobility); add(p.turnShare);
      add(p.energy.shield); add(p.energy.weapons); add(p.energy.move); add(p.shield); add(p.shieldDelay); add(p.overload);
      add(p.lockState); add(p.lockTarget); add(p.lockProgress); add(p.lockLostTimer); add(p.lockHeld ? 1 : 0);
      add(p.lastHitBy);   // block C20: read by the AI (threat in a free-for-all)
      add(p.servicing ? 1 : 0); add(p.serviceHeld ? 1 : 0);   // block C60: service at the building
      if (this.structures) { add(p.work); add(p.workSlot); add(p.buildOpHeld); }   // block C74: building / repairing
      for (let i = 0; i < p.partHp.length; i++) add(p.partHp[i]);
      for (let i = 0; i < p.armShieldHp.length; i++) add(p.armShieldHp[i]);   // arm shields (block C8)
      if (p.def.hasShieldRaise) {   // block C108: raised shields (only mechs with a raisable shield: others hash as before)
        for (let i = 0; i < p.shieldUp.length; i++) add(p.shieldUp[i]);
        add(p.shieldRaise); add(p.shieldMove);
      }
      hashAbilities(p, add);   // block C83: part / area shield, self-repair (only mechs with abilities: others as before)
      for (const a of p.arms) {
        add(a.cooldown); add(a.ammo); add(a.reloadTimer); add(a.alive ? 1 : 0); add(a.trigger ? 1 : 0); add(a.dryLatched ? 1 : 0);
        add(a.swingHeld ? 1 : 0); add(a.beamOn ? 1 : 0); add(a.beamHit);
        add(a.raise); add(a.raiseIdle); add(a.swingTimer); add(a.raiseShot ? 1 : 0);   // [C13] arm raise / wind-up
        add(a.meleeVariant);   // [C121] melee attack variant (hit type, animation)
        add(a.refillWait); add(a.refillTimer);   // [C54] magazine refill
      }
    }
    hashAux(this, add);   // block C85: slot weapons, stunned mechs / monsters (none: the hash as before)
    hashActive(this, add);   // block C86: active abilities, mechs off the ground (none: the hash as before)
    for (const b of this.brains) if (b) b.hash(add);
    add(this.result); add(this.winnerTeam); add(this.endTimer); add(this.timedOut ? 1 : 0);
    for (const t of this.targets) {
      add(t.x); add(t.z); add(t.yaw); add(t.aimYaw); add(t.alive ? 1 : 0); add(t.respawnTimer); add(t.fireCooldown);
      for (let i = 0; i < t.zoneHp.length; i++) add(t.zoneHp[i]);
    }
    const pr = this.projectiles;
    add(pr.count);
    for (let i = 0; i < pr.count; i++) {
      const q = pr.list[i];
      add(q.x); add(q.y); add(q.z); add(q.vx); add(q.vy); add(q.vz); add(q.life); add(q.target);
      // [C83] a reflected projectile changed team / owner / damage (rng): only then, matches without a reflection hash as before
      if (q.reflected) { add(1); add(q.team); add(q.owner); add(q.damage); }
    }
    for (const p of this.mechs) {
      const s = p.stats;
      add(s.shots); add(s.hits); add(s.kills); add(s.damageTaken); add(s.damageDealt); add(s.partsDestroyed);
      add(s.targetsDestroyed); add(s.partsLegs); add(s.partsTorso); add(s.partsArm);   // block C15
      add(s.monsterKills); add(s.bossKills); add(s.monsterDamage); add(s.monsterXp); add(s.deaths); add(p.protect);   // C24
    }
    if (this.defense) hashDefense(this, add);   // block C24: waves, building, monsters, respawn
    if (this.upgrades) hashUpgrades(this, add);   // block C78: levels, unlocked, presses (none: the hash as before)
    if (this.reinforce) hashReinforce(this, add);   // block C67: reinforcements, queue, bays, rides, loadout choices
    if (this.campaign) hashCampaign(this, add);   // block C92: objectives, triggers, spawned groups (none: the hash as before)
    if (this.vehicles) hashVehicles(this, add);   // C95: campaign vehicles (none: the hash as before)
    if (this.steelfront) hashSteelfront(this, add);   // C123: structures, money (other modes: the hash as before)
    if (this.jungle) hashJungle(this, add);   // C125: camps, bosses, their monsters (no jungle: the hash as before)
    if (this.practice) hashPractice(this, add);   // C135: room, comebacks (other modes: the hash as before)
    return h >>> 0;
  }
}
