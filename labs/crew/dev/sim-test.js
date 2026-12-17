// STEEL MEN: Crew - headless checks of the arena simulation (no three.js, no rendering): determinism (same seed +
// same commands = same state hash), reset, garbage commands, basic gameplay (hits, overheat, reload), part damage
// (block C2: slower legs, lost arms, destroyed core, round result), duels against the AI (determinism, AI vs. AI
// faster than real time), speed, and a scan of src/sim + src/ai for forbidden APIs. Block C4: lock-on missiles home in,
// laser heats and burns, melee hits in reach only, energy split changes speed / shield, AI vs. AI with the new weapons.
// Open dev/sim-test.html through the local server; results print on the page.
import { ArenaSim, PHASE, RESULT } from '../src/sim/ArenaSim.js';
import { createCommand, createMech, resetMech, stepMechBody, restartRefill, stepMagazineRefill } from '../src/sim/mech.js';
import { LOCK } from '../src/sim/lock.js';
import { energyFactor, resetEnergy } from '../src/sim/energy.js';
import { resolveMatch, modeLimits, modeArenas, hasArenaChoice, keepArenaChoice, arenaChoiceIds, RANDOM_ARENA } from '../src/sim/match.js';
import { canSpectate, firstSpectate, stepSpectate } from '../src/sim/spectate.js';
import { damageMech, damageMechSplit, partPresent } from '../src/sim/damage.js';
import { inServiceZone, needsRepair, SERVICE_END } from '../src/sim/service.js';   // block C60
import { castSegment, createHit, weakSpotCenter } from '../src/sim/raycast.js';
import { EV, EV_FLAG, SURFACE } from '../src/sim/events.js';
import { TEAM, WEAPON_KIND } from '../src/sim/world.js';
import { Rng } from '../src/sim/Rng.js';
import { angleDiff, wrapAngle } from '../src/sim/math.js';
import { createBrain, AI_STATE } from '../src/ai/MechBrain.js';
import { createStepContext } from '../src/sim/predict.js';
import { ARENA_SIM, ARENA_AI, ARENA_RULES, AIM_ASSIST, ARENA_VIEW, COCKPIT_CONSOLE, NET_QUANT, NET_SESSION } from '../src/config.js';
import { AimAssist, KIND as AIM_KIND } from '../src/game/AimAssist.js';   // client-side aim assist (C8): pure, works on a simulation
// block C24: Defense mode
import { spawnMonster, countAlive, damageMonster } from '../src/sim/monsters.js';
import { startWave, waveMonsterCount, waveBossCount, waveEscortCount, portalCount, DEFENSE_PHASE } from '../src/sim/defense.js';
import { flowDirection, distToBox } from '../src/sim/defenseWorld.js';
import { pushCircleOutOfRect } from '../src/sim/collision.js';
import { MONSTER_LOCK } from '../src/sim/monsterRef.js';
import { loadDistrict7 } from './district7-fixture.js';   // block C27: spawn zones
// block C74: building in the Defense mode
import { BUILD_OP, BUILD_DENY, WORK, WORK_END, REMOVE_REASON, checkPlace, createPlace, damageStructure, flowRebuilding,
  structureInWay, createNavField, navDirection } from '../src/sim/structures.js';
import { createMechReach, fillMechReach, mechReached } from '../src/sim/mechFlow.js';   // block C75 (QA C77)
import { dropCrystal } from '../src/sim/crystals.js';
// block C78: upgrades, death wipe, respawn between waves
import { UPGRADE_DENY, upgradeCost, upgradeLevel } from '../src/sim/upgrades.js';
import { pilotOf, upgradeCooling, upgradeShotHeat } from '../src/sim/pilot.js';
import { addShotHeat } from '../src/sim/heat.js';   // [C78] cooling upgrade: heat per shot
import { respawnWaitsForBreak } from '../src/sim/defense.js';
import { eyePosition, muzzlePoint } from '../src/sim/aim.js';
import { firstCountdown, readyCounts } from '../src/sim/defense.js';   // [C79] ready / first countdown
import { buildMapPoints, buildIntroRoute, introBoxes, routeHitsObstacle, routeInViewSeconds, INTRO_KIND } from '../src/view/IntroFlyover.js';   // [C79] (no three.js)
import { ARENA_INTRO, MECH_SHAPE } from '../src/config.js';   // [C79] flyover route checks
import { hunterChecks, hunterAttackChecks, hunterPinChecks, hunterBotChecks, hunterSignatureChecks, hunterRangedSignatureChecks } from './hunter-checks.js';   // [C113] ranged signatures   // [C112] signatures   // [C110] bots   // [C109] knock-down   // [C105] Monster Hunter (own module, loads its data itself); [C107] attacks
import { shieldChecks } from './shield-checks.js';   // [C108] raised arm shield (own module, loads the workshop catalog itself)
import { shieldFirstChecks } from './shield-first-checks.js';   // [C147] the shield covers a hit first (whole), only the rest goes on
// block C106: round island (circle boundary, shallows) - jetpack flight needs a workshop-built mech (as active-abilities-test)
import { prepareWater, clampToIsland, insideWater, inDeepWater, waterSlowAt, deepRadiusAt } from '../src/sim/barriers.js';   // [C134] deepRadiusAt: the irregular deep edge
import { collideBody } from '../src/sim/mech.js';
import { ACT_MOVE, ACT_STATUS, activeStatus } from '../src/sim/activeAbilities.js';
import { LOADOUT_DATA, LOADOUT_ROOT_URL } from '../src/config/loadout.js';
import { buildCatalog } from '../src/loadout/catalog.js';
import { makeLoadout } from '../src/loadout/loadout.js';
import { buildBalancePatch, mergeBalancePatch } from '../src/loadout/convert.js';

const TICKS = 1800;              // 60 s at 30 Hz
const AIM_PHASE_TICKS = 300;     // first 10 s: stand still and fire at the first dummy
const HASH_EVERY = 30;
const DUEL_TICKS = 3600;         // 2 min of AI vs. AI
const SIM_FILES = ['ArenaSim.js', 'collision.js', 'damage.js', 'events.js', 'match.js', 'math.js', 'mech.js',
  'projectiles.js', 'raycast.js', 'Rng.js', 'targets.js', 'weapons.js', 'world.js',
  'aim.js', 'heat.js', 'energy.js', 'lock.js', 'predict.js', 'spectate.js', 'abilities.js', 'auxWeapons.js', 'activeAbilities.js',   // C83, C85, C86
  'defenseWorld.js', 'monsters.js', 'monsterRef.js', 'defense.js', 'core.js', 'mechFlow.js',   // block C24
  'spawnZones.js',    // block C27
  'service.js',       // block C60
  'defenseLift.js',   // block C75
  'reinforce.js', 'barriers.js',    // blocks C67, C68
  'structures.js', 'crystals.js',   // block C74
  'upgrades.js', 'pilot.js',        // block C78
  'campaign.js', 'campaignPlan.js', 'sides.js',   // block C92
  'onFoot.js', 'onFootScript.js',   // block C94
  'vehicles.js',                    // block C95
  'aircraft.js',                    // block C97
  'campaignDifficulty.js', 'boss.js'];   // blocks C96, C101 (coordinator)
const TEAM_TICKS = 2700;         // 90 s of a team match (2 v 2, 4 v 4 bots)
const TEAM_BRAIN_RESET_TICK = 900;   // brains re-initialised mid-round (host take-over, C7 point 6)
const AI_FILES = ['MechBrain.js', 'navigation.js', 'DefenseBrain.js', 'bunkerNav.js', 'botLoadout.js',   // [C69]
  'shieldTactics.js', 'HunterBrain.js'];   // [C108]; [C110]
const FORBIDDEN = /Math\.random|Date\.now|performance\.now|new Date\b|\bdocument\b|\bwindow\b|requestAnimationFrame|from\s+['"]three['"]|\bfetch\s*\(|localStorage|navigator\./;

const out = document.getElementById('out');
const lines = [];
let failures = 0;
const log = (s) => { lines.push(s); out.innerHTML = lines.join('\n'); };
const check = (ok, label, detail = '') => {
  if (!ok) failures++;
  log(`<span class="${ok ? 'ok' : 'bad'}">${ok ? 'OK  ' : 'FAIL'}</span> ${label}${detail ? ` - ${detail}` : ''}`);
};

const rules = ARENA_RULES;   // the same rules object as the game (src/config/arena.js, block C4b)
const data = { balance: null, targets: null, duel: null, defense: null, defenseArena: null, forefield: null };

/**
 * A targets-mode simulation (block C1 tests). The player is the 'gunner' (autocannon + cannon): the scripted fire
 * has no lock, and the overheat / recovery checks need two weapons that fire freely (the C4 'standard' has missiles).
 */
const targetsSim = (seed) => new ArenaSim({
  balance: data.balance, arena: data.targets, match: resolveMatch(data.balance, 'targets', { playerMech: 'gunner' }),
  rules, seed,
});

/**
 * A duel simulation with AI enemies (autoPlayer: mech 0 is driven by an AI brain too; brains = false: the enemies
 * stand idle - for isolated part-damage checks)
 */
// [C85 QA fix] matchSeed: the bots' slot sets (undefined = seed; C45 restart checks pass round 1's)
const duelSim = (seed, options, autoPlayer = false, brains = true, matchSeed = undefined) => new ArenaSim({
  balance: data.balance, arena: data.duel, match: resolveMatch(data.balance, 'duel', options), rules, seed,
  createBrain: brains ? createBrain : null, autoPlayer, matchSeed,
});

const partOf = (mech, id) => mech.def.parts.findIndex((p) => p.id === id);

/** Destroys a part outright (shooter -1 = unknown); the energy shield is emptied first (block C4) */
function destroyPart(sim, mech, id) {
  mech.shield = 0;
  const pi = partOf(mech, id);
  return damageMech(sim, mech, pi, mech.partHp[pi] + 1, -1, mech.x, mech.z, mech.x, mech.def.parts[pi].cy, mech.z);
}

/** Counts events by type during n ticks of a fixed command */
function stepCount(sim, cmd, n, counts = {}) {
  for (let i = 0; i < n; i++) {
    sim.step(cmd);
    for (let e = 0; e < sim.events.count; e++) {
      const ev = sim.events.list[e];
      const key = ev.type === EV.FIRE ? `fire:${ev.b}:${ev.a}` : ev.type;
      counts[key] = (counts[key] || 0) + 1;
    }
  }
  return counts;
}

/** Scripted commands: aim + fire at the first dummy, then a seeded random walk with bursts */
function scriptedCommand(tick, scriptRng, cmd, sim) {
  if (tick < AIM_PHASE_TICKS) {
    const p = sim.player;
    const t = sim.targets[0];
    const yaw = Math.atan2(-(t.x - p.x), -(t.z - p.z));
    cmd.throttle = 0; cmd.turn = 0; cmd.sprint = false;
    cmd.aimYaw = yaw; cmd.aimPitch = -0.05;   // world aim
    cmd.fireLeft = true; cmd.fireRight = true; cmd.centerTorso = false;
    return cmd;
  }
  if (tick % 15 === 0) {
    cmd.throttle = scriptRng.range(-1, 1);
    cmd.turn = scriptRng.range(-1, 1);
    cmd.sprint = scriptRng.chance(0.3);
    cmd.aimYaw = scriptRng.range(-1.6, 1.6);
    cmd.aimPitch = scriptRng.range(-0.3, 0.4);
    cmd.fireLeft = scriptRng.chance(0.5);
    cmd.fireRight = scriptRng.chance(0.3);
    cmd.centerTorso = scriptRng.chance(0.05);
  }
  return cmd;
}

function run(balance, seed, ticks = TICKS) {
  const sim = targetsSim(seed);
  const scriptRng = new Rng('script');
  const cmd = createCommand();
  const hashes = [];
  const counts = {};
  for (let i = 0; i < ticks; i++) {
    sim.step(scriptedCommand(i, scriptRng, cmd, sim));
    for (let e = 0; e < sim.events.count; e++) {
      const type = sim.events.list[e].type;
      counts[type] = (counts[type] || 0) + 1;
    }
    if (sim.phase !== PHASE.PLAYING) sim.reset(seed + i);   // keep going after a death (still deterministic)
    if (i % HASH_EVERY === 0) hashes.push(sim.stateHash());
  }
  hashes.push(sim.stateHash());
  return { sim, hashes, counts };
}

/** AI vs. AI duel for `ticks`; a decided round restarts with a derived seed. Returns hashes and tallies. */
function runDuel(seed, options, ticks = DUEL_TICKS) {
  const sim = duelSim(seed, options, true);
  const hashes = [];
  const tally = { fires: 0, mechHits: 0, parts: 0, kills: 0, rounds: 0, wins: 0, losses: 0, strafeTicks: 0,
    // block C4: shots by weapon type, new weapon events, energy preset changes
    byType: {}, missileHits: 0, meleeHits: 0, laserOn: 0, locks: 0, shieldHits: 0, energyChanges: 0,
    // fist diagnostics: per round the closest a fist mech came to a living foe (m) and the round's length (s)
    fistClosest: [], roundSeconds: [], fistInReach: 0 };
  const fisters = sim.mechs.filter((m) => m.arms.some((a) => a.weapon.type === 'melee'));
  const reachOf = (m) => m.arms.find((a) => a.weapon.type === 'melee').weapon.reach + sim.rules.mech.radius;
  let closest = Infinity, roundStart = 0;
  for (let i = 0; i < ticks; i++) {
    sim.step(null);
    for (const f of fisters) {
      if (!f.alive) continue;
      for (const o of sim.mechs) {
        if (!o.alive || o.team === f.team) continue;
        const d = Math.hypot(o.x - f.x, o.z - f.z);
        if (d < closest) closest = d;
        if (d <= reachOf(f)) tally.fistInReach++;
      }
    }
    for (let m = 0; m < sim.commands.length; m++) {
      if (sim.commands[m].strafe !== 0) tally.strafeTicks++;
      if (Math.abs(sim.mechs[m].energy.weapons - 1 / 3) > 0.01) tally.energyChanges++;   // reactor off the even split
    }
    for (let e = 0; e < sim.events.count; e++) {
      const ev = sim.events.list[e];
      const t = ev.type;
      if (t === EV.FIRE) {
        tally.fires++;
        const type = sim.mechs[ev.b]?.arms[ev.a]?.weapon.type;
        tally.byType[type] = (tally.byType[type] || 0) + 1;
      } else if (t === EV.HIT_MECH) tally.mechHits++;
      else if (t === EV.PART_DESTROYED) tally.parts++;
      else if (t === EV.MECH_DESTROYED) tally.kills++;
      else if (t === EV.MISSILE_HIT) tally.missileHits++;
      else if (t === EV.MELEE_HIT) tally.meleeHits++;
      else if (t === EV.LASER_ON) tally.laserOn++;
      else if (t === EV.LOCK_ACQUIRED) tally.locks++;
      else if (t === EV.SHIELD_HIT) tally.shieldHits++;
    }
    if (sim.phase !== PHASE.PLAYING) {
      tally.rounds++;
      if (sim.result === RESULT.WIN) tally.wins++; else tally.losses++;
      tally.fistClosest.push(closest);
      tally.roundSeconds.push((i + 1 - roundStart) / ARENA_SIM.hz);
      closest = Infinity; roundStart = i + 1;
      sim.reset(seed + i);
    }
    if (i % HASH_EVERY === 0) hashes.push(sim.stateHash());
  }
  hashes.push(sim.stateHash());
  return { sim, hashes, tally };
}

function partDamageChecks() {
  // legs: a damaged leg slows the mech, one destroyed leg slows it a lot, both destroyed = it stands but still turns
  const s = duelSim(3, { enemies: 1 }, false, false);
  const p = s.player;
  const def = p.def;
  const walk = createCommand();
  walk.throttle = 1;
  walk.aimYaw = p.legYaw;
  const ll = partOf(p, 'leftLeg');
  p.shield = 0;
  damageMech(s, p, ll, p.partHp[ll] * 0.5, -1, p.x, p.z, p.x, 2, p.z);
  const half = p.mobility;
  stepCount(s, walk, 3 * ARENA_SIM.hz);
  check(half < 1 && half > 0 && Math.abs(p.speed - def.walkSpeed * half) < 0.05,
    'damaged leg slows the mech', `mobility ${half.toFixed(2)}, speed ${p.speed.toFixed(2)} / ${def.walkSpeed}`);
  destroyPart(s, p, 'leftLeg');
  const one = p.mobility;
  stepCount(s, walk, 3 * ARENA_SIM.hz);
  check(one < half && one > 0 && Math.abs(p.speed - def.walkSpeed * one) < 0.05,
    'one leg destroyed: much slower', `mobility ${one.toFixed(2)}`);
  destroyPart(s, p, 'rightLeg');
  stepCount(s, walk, 2 * ARENA_SIM.hz);
  const x0 = p.x, z0 = p.z, yaw0 = p.legYaw;
  const turnWalk = createCommand();
  turnWalk.throttle = 1; turnWalk.turn = 1; turnWalk.aimYaw = wrapAngle(yaw0 + 0.5);
  stepCount(s, turnWalk, ARENA_SIM.hz);
  check(p.alive && p.mobility === 0 && Math.hypot(p.x - x0, p.z - z0) < 1e-6 && Math.abs(angleDiff(yaw0, p.legYaw)) > 0.05,
    'both legs destroyed: stands still, can still pivot and twist', `turned ${angleDiff(yaw0, p.legYaw).toFixed(3)} rad`);

  // arm: a destroyed arm drops its weapon (no more shots from it, gone from hit tests)
  const a = duelSim(4, { enemies: 1 }, false, false);
  const pa = a.player;
  const fire = createCommand();
  fire.fireLeft = true; fire.fireRight = true; fire.aimYaw = pa.legYaw;
  destroyPart(a, pa, 'leftArm');
  const counts = stepCount(a, fire, ARENA_SIM.hz);
  check(!pa.arms[0].alive && !counts[`fire:0:0`] && (counts[`fire:0:1`] || 0) > 0,
    'destroyed arm: its weapon stops, the other still fires', `left ${counts['fire:0:0'] || 0}, right ${counts['fire:0:1'] || 0}`);

  // hit zones follow the mech's shape and frames: the enemy faces +Z, its left arm is on the world +X side
  const z = duelSim(5, { enemies: 1 }, false, false);
  const en = z.mechs[1];
  const hit = createHit();
  const zx = en.x + 3.05;   // through the arm box x 2.3..3.8 (mirrored by the 180° yaw)
  castSegment(z, zx, 6.5, en.z + 30, zx, 6.5, en.z - 30, TEAM.PLAYER, hit);
  const armOk = hit.surface === SURFACE.MECH && hit.index === 1 && hit.zone === partOf(en, 'leftArm');
  castSegment(z, en.x - 1.2, 2, en.z + 30, en.x - 1.2, 2, en.z - 30, TEAM.PLAYER, hit);
  const legOk = hit.surface === SURFACE.MECH && hit.zone === partOf(en, 'rightLeg');
  castSegment(z, en.x, 7, en.z + 30, en.x, 7, en.z - 30, TEAM.HOSTILE, hit);
  const teamOk = hit.surface !== SURFACE.MECH;
  destroyPart(z, en, 'leftArm');
  castSegment(z, zx, 6.5, en.z + 30, zx, 6.5, en.z - 30, TEAM.PLAYER, hit);
  const goneOk = !(hit.surface === SURFACE.MECH && hit.zone === partOf(en, 'leftArm'));
  check(armOk && legOk && teamOk && goneOk, 'hit zones: arm / leg by shape, no friendly fire, shot-off arm is gone',
    `arm ${armOk}, leg ${legOk}, team ${teamOk}, gone ${goneOk}`);

  // split damage (splash): adds up to the amount while no part breaks
  const sp = duelSim(6, { enemies: 1 }, false, false);
  sp.player.shield = 0;   // the shield would take its share first (block C4)
  const before = sp.player.hp;
  damageMechSplit(sp, sp.player, 50, -1, 0, 0);
  check(Math.abs(before - sp.player.hp - 50) < 1e-6, 'split damage spreads over the parts by hitWeights');

  // core destroyed = mech destroyed; the round result follows after roundEndDelay
  const c = duelSim(7, { enemies: 2 }, false, false);
  destroyPart(c, c.mechs[1], 'torso');
  check(!c.mechs[1].alive && c.result === RESULT.NONE && c.enemiesAlive() === 1, 'core destroyed = mech destroyed (wreck)');
  destroyPart(c, c.mechs[2], 'torso');
  const idle = createCommand();
  const winTicks = Math.ceil(c.match.roundEndDelay * ARENA_SIM.hz) + 1;
  check(c.result === RESULT.WIN && c.phase === PHASE.PLAYING, 'last enemy destroyed -> win decided');
  stepCount(c, idle, winTicks);
  check(c.phase === PHASE.OVER, 'round turns over after roundEndDelay', `${winTicks} ticks`);
  const l = duelSim(8, { enemies: 1 }, false, false);
  destroyPart(l, l.player, 'torso');
  stepCount(l, idle, winTicks);
  check(l.result === RESULT.LOSE && l.phase === PHASE.OVER, 'player core destroyed -> lose');
}

/** C2 addendum: strafe (side step relative to the legs) and legsAlign (legs turn towards the torso) */
function legMovementChecks() {
  const s = duelSim(5, { enemies: 1 }, false, false);
  const p = s.player;
  const def = p.def;
  const yaw0 = p.legYaw;
  const x0 = p.x, z0 = p.z;
  const side = createCommand();
  side.strafe = 1;
  side.aimYaw = yaw0;
  stepCount(s, side, 2 * ARENA_SIM.hz);
  const dx = p.x - x0, dz = p.z - z0;
  const moved = Math.hypot(dx, dz);
  const right = (dx * Math.cos(yaw0) - dz * Math.sin(yaw0)) / Math.max(moved, 1e-9);   // share of the move to the right
  check(moved > 1 && right > 0.99 && Math.abs(angleDiff(yaw0, p.legYaw)) < 1e-9
    && Math.abs(p.strafeSpeed - def.strafeSpeed) < 0.05,
  'strafe +1 steps right, legs keep their yaw', `${moved.toFixed(2)} m, right share ${right.toFixed(3)}, `
    + `speed ${p.strafeSpeed.toFixed(2)} / ${def.strafeSpeed.toFixed(2)}`);

  // twist the torso, then legsAlign turns the legs under it while the torso holds its world yaw
  const torso = wrapAngle(p.legYaw + 0.8);
  const twist = createCommand();
  twist.aimYaw = torso;
  stepCount(s, twist, ARENA_SIM.hz);
  const legsBefore = p.legYaw;
  twist.legsAlign = true;
  stepCount(s, twist, 3 * ARENA_SIM.hz);
  check(Math.abs(angleDiff(legsBefore, yaw0)) < 1e-9 && Math.abs(angleDiff(p.legYaw, torso)) < 0.01
    && Math.abs(angleDiff(wrapAngle(p.legYaw + p.twist), torso)) < 0.01,
  'legsAlign turns the legs to the torso, the torso holds its world yaw',
  `legs off by ${angleDiff(p.legYaw, torso).toFixed(4)} rad, twist ${p.twist.toFixed(4)}`);
}

function duelChecks() {
  // determinism with AI brains (AI vs. AI, 2 min)
  const opts = { enemies: 1, difficulty: 'hard' };
  const t0 = performance.now();
  const a = runDuel(4242, opts);
  const ms = performance.now() - t0;
  const b = runDuel(4242, opts);
  const firstDiff = a.hashes.findIndex((h, i) => h !== b.hashes[i]);
  check(firstDiff === -1, 'duel determinism: AI vs. AI, same seed -> same hashes',
    firstDiff === -1 ? `final ${a.hashes.at(-1).toString(16)}` : `first difference at sample ${firstDiff}`);
  const simSeconds = DUEL_TICKS / ARENA_SIM.hz;
  check(ms < simSeconds * 1000, 'AI vs. AI runs faster than real time',
    `${simSeconds} s simulated in ${ms.toFixed(0)} ms (x${(simSeconds * 1000 / Math.max(ms, 1)).toFixed(0)})`);
  const t = a.tally;
  check(t.fires > 0 && t.mechHits > 0, 'AI mechs find each other, fire and hit',
    `fires ${t.fires}, hits ${t.mechHits}, parts ${t.parts}, kills ${t.kills}, rounds ${t.rounds} (${t.wins}:${t.losses})`);
  check(!ARENA_AI.engageStrafe || t.strafeTicks > 0, 'AI circles with a side step (strafe)',
    `${t.strafeTicks} mech-ticks with strafe`);
  const c = runDuel(4243, { enemies: 3, difficulty: 'medium' }, DUEL_TICKS / 2);
  log(`     1 vs 3 medium, 60 s: fires ${c.tally.fires}, hits ${c.tally.mechHits}, parts ${c.tally.parts}, `
    + `kills ${c.tally.kills}, rounds ${c.tally.rounds}; projectiles dropped ${c.sim.projectiles.dropped}, `
    + `events dropped ${c.sim.events.dropped}`);

  // retreat is not forever: a badly damaged AI retreats, then returns to the fight (C2 review fix)
  {
    const s = duelSim(91, { enemies: 1, difficulty: 'medium' });
    const e = s.mechs[1];
    const core = e.def.corePart;
    e.shield = 0;
    damageMech(s, e, core, e.partHp[core] * 0.8, -1, e.x, e.z, e.x, e.def.parts[core].cy, e.z);
    const idle = createCommand();
    idle.aimYaw = s.player.legYaw;
    let entered = -1, left = -1;
    for (let i = 0; i < 60 * ARENA_SIM.hz && s.phase === PHASE.PLAYING && left < 0; i++) {
      s.step(idle);
      const st = s.brains[1].state;
      if (entered < 0 && st === AI_STATE.RETREAT) entered = i;
      else if (entered >= 0 && st !== AI_STATE.RETREAT) left = i;
    }
    check(entered >= 0 && left > entered, 'AI retreat ends (time limit), the mech returns to the fight',
      `retreat ${entered < 0 ? '-' : (entered / ARENA_SIM.hz).toFixed(1)} s .. ${left < 0 ? '-' : (left / ARENA_SIM.hz).toFixed(1)} s`);
  }

  // the AI hunts a passive player: an idle player takes damage within 60 s on every difficulty
  for (const difficulty of ['easy', 'medium', 'hard']) {
    const s = duelSim(77, { enemies: 2, difficulty });
    const idle = createCommand();
    idle.aimYaw = s.player.legYaw;
    for (let i = 0; i < 60 * ARENA_SIM.hz && s.phase === PHASE.PLAYING; i++) s.step(idle);
    check(s.stats.damageTaken > 0, `AI (${difficulty}) finds and damages an idle player`,
      `damage ${Math.round(s.stats.damageTaken)} in ${s.roundSeconds().toFixed(0)} s, player ${s.player.alive ? 'alive' : 'destroyed'}`);
  }
}

// ------------------------------------------------------------------ block C4
const LANE_X = -50;        // duel arena: open lane x = -50 from z = 90 to z = -10 (no obstacles)
const LANE_Z = 80;

/** Puts a mech at (x, z) facing yaw (legs and torso), as if it had always stood there */
function place(mech, x, z, yaw) {
  mech.x = mech.prevX = x;
  mech.z = mech.prevZ = z;
  mech.legYaw = mech.prevLegYaw = yaw;
  mech.twist = mech.prevTwist = 0;
}

/** Player at the lane start facing -Z, the first enemy `dist` m ahead (idle AI-less duel); returns { s, p, e } */
function laneDuel(seed, dist, options = {}) {
  const s = duelSim(seed, { enemies: 1, ...options }, false, false);
  const p = s.player, e = s.mechs[1];
  place(p, LANE_X, LANE_Z, 0);
  place(e, LANE_X, LANE_Z - dist, Math.PI);
  return { s, p, e };
}

/** World pitch from the player's eye to a mech's core */
function pitchTo(s, p, e) {
  return Math.atan2(e.def.aimY - s.rules.mech.eyeHeight, Math.hypot(e.x - p.x, e.z - p.z));
}

/** Steps n ticks of cmd; per tick calls each(ev) for every event; stops early when until() is true */
function stepEvents(sim, cmd, n, each, until = null) {
  for (let i = 0; i < n; i++) {
    sim.step(cmd);
    for (let k = 0; k < sim.events.count; k++) each(sim.events.list[k]);
    if (until && until()) return i + 1;
  }
  return n;
}

/** [C13] Ticks of cmd until the player's arm `armIndex` fires (FIRE, or LASER_ON for a beam); -1 = not within max */
function ticksToFire(s, cmd, armIndex, max) {
  let fired = false;
  const n = stepEvents(s, cmd, max, (x) => {
    if ((x.type === EV.FIRE || x.type === EV.LASER_ON) && x.b === 0 && x.a === armIndex) fired = true;
  }, () => fired);
  return fired ? n : -1;
}

/**
 * [C13] Arm raise (balance.armRaise, like RTS attackTime x hitAt): a hanging arm fires only after its raiseSeconds,
 * stays up while firing and for holdSeconds after, then lowers; a melee blow lands after its wind-up even when the
 * trigger was released; the laser beam waits for the raise too; AI arms obey the same rule; deterministic.
 */
function armRaiseChecks() {
  const hz = ARENA_SIM.hz;
  const R = data.balance.armRaise;
  const near = (ticks, seconds, extra = 1) => ticks >= seconds * hz - 1e-6 && ticks <= seconds * hz + extra;
  {
    const { s, p, e } = laneDuel(31, 80, { playerWeapons: ['autocannon', 'fist'] });
    const cmd = createCommand();
    cmd.aimYaw = 0; cmd.aimPitch = pitchTo(s, p, e);
    stepEvents(s, cmd, 2, () => {});
    const gun = p.arms[0], fist = p.arms[1];
    const rs = gun.weapon.raiseSeconds;
    const lowered0 = gun.raise === 0 && fist.raise === 0;
    cmd.fireLeft = true;
    const t1 = ticksToFire(s, cmd, 0, hz);
    let burst = 0;
    stepEvents(s, cmd, hz / 2, (x) => { if (x.type === EV.FIRE && x.b === 0 && x.a === 0) burst++; });
    check(lowered0 && rs > 0 && near(t1, rs) && burst >= 3,
      'arm raise: a hanging arm fires only after its raise time, then keeps firing',
      `first shot after ${t1} ticks (raise ${rs} s = ${(rs * hz).toFixed(1)} ticks), then ${burst} shots in 0.5 s`);

    cmd.fireLeft = false;
    stepEvents(s, cmd, Math.floor((R.holdSeconds / 2) * hz), () => {});
    const up = gun.raise;
    cmd.fireLeft = true;
    const t2 = ticksToFire(s, cmd, 0, hz);
    cmd.fireLeft = false;
    stepEvents(s, cmd, Math.ceil((R.holdSeconds + R.lowerSeconds) * hz) + 2, () => {});
    const down = gun.raise;
    cmd.fireLeft = true;
    const t3 = ticksToFire(s, cmd, 0, hz);
    cmd.fireLeft = false;
    check(up === 1 && t2 === 1 && down === 0 && near(t3, rs),
      'arm raise: stays up within the hold time (fires at once), lowered again after hold + lower',
      `raise after a short pause ${up}, shot after ${t2} tick(s); raise after a long pause ${down}, shot after ${t3} ticks`);

    // melee: one press (released at once) - the blow lands after the wind-up
    const ws = fist.weapon.windupSeconds;
    cmd.fireRight = true;
    stepEvents(s, cmd, 1, () => {});
    const pending = fist.swingTimer >= 0;
    cmd.fireRight = false;
    const t4 = ticksToFire(s, cmd, 1, hz);
    check(ws > 0 && pending && t4 > 0 && near(t4 + 1, Math.max(ws, fist.weapon.raiseSeconds), 2),
      'melee: a press winds the blow up, it lands after the wind-up even with the trigger released',
      `wind-up ${ws} s, strike ${t4 + 1} ticks after the press`);
  }
  {
    const { s, p, e } = laneDuel(32, 80, { playerWeapons: ['laser', 'cannon'] });
    const cmd = createCommand();
    cmd.aimYaw = 0; cmd.aimPitch = pitchTo(s, p, e);
    stepEvents(s, cmd, 2, () => {});
    cmd.fireLeft = true;
    const rs = p.arms[0].weapon.raiseSeconds;
    const t = ticksToFire(s, cmd, 0, hz);
    check(near(t, rs), 'laser: the beam comes on once the arm is up', `beam after ${t} ticks (raise ${rs} s)`);
    cmd.fireLeft = false;

    // a short tap on a hanging cannon arm: the press commits one shot, it leaves once the arm is up
    const cannon = p.arms[1];
    const crs = cannon.weapon.raiseSeconds;
    cmd.fireRight = true;
    stepEvents(s, cmd, 1, () => {});
    cmd.fireRight = false;
    let shots = 0, at = -1, n = 2;   // n = ticks since the press, the press tick counted as 1
    stepEvents(s, cmd, ARENA_SIM.hz, (x) => {
      if (x.type === EV.FIRE && x.b === 0 && x.a === 1) { shots++; if (at < 0) at = n; }
    }, () => { n++; return false; });
    check(shots === 1 && near(at, crs, 2), 'arm raise: a tap on a hanging arm fires exactly one shot once it is up',
      `shots ${shots}, after ${at} ticks from the press (raise ${crs} s = ${(crs * ARENA_SIM.hz).toFixed(1)} ticks)`);
  }
  {
    // AI: every shot / blow of an AI arm leaves a fully raised arm; same seed = same state
    const aiRun = () => {
      const s = duelSim(33, { enemies: 2, enemyMechs: ['brawler', 'standard'], difficulty: 'hard' });
      const cmd = createCommand();
      let fires = 0, early = 0;
      for (let i = 0; i < 20 * hz && s.phase === PHASE.PLAYING; i++) {
        s.step(cmd);
        for (let k = 0; k < s.events.count; k++) {
          const x = s.events.list[k];
          if (x.type !== EV.FIRE || x.b === 0) continue;
          fires++;
          if (s.mechs[x.b].arms[x.a].raise < 1) early++;
        }
      }
      return { fires, early, hash: s.stateHash() };
    };
    const a = aiRun(), b = aiRun();
    check(a.fires > 0 && a.early === 0 && a.hash === b.hash, 'arm raise: AI arms fire only when raised; deterministic',
      `AI shots ${a.fires}, before the raise ${a.early}; hashes ${a.hash === b.hash ? 'equal' : 'differ'}`);
  }
}

// ------------------------------------------------------------------ block C54: magazine refill

const REFILL_AIM_PITCH = 0.6;   // rad: shots go up into the sky (the idle enemy survives, the round keeps running)

/** [C54] Holds the trigger of the player's arm ai until it fired k shots, then releases it; returns the shots */
function fireShots(s, cmd, ai, k, max = 10 * ARENA_SIM.hz) {
  const key = s.player.arms[ai].mount.trigger;
  let shots = 0;
  cmd[key] = true;
  stepEvents(s, cmd, max, (x) => { if (x.type === EV.FIRE && x.b === 0 && x.a === ai) shots++; }, () => shots >= k);
  cmd[key] = false;
  return shots;
}

/** [C54] Steps n ticks of cmd; the player's AMMO_REFILL of arm ai as [tick (1 = the first stepped), rounds after] */
function refillLog(s, cmd, ai, n) {
  const got = [];
  let t = 0;
  stepEvents(s, cmd, n, (x) => { if (x.type === EV.AMMO_REFILL && x.b === 0 && x.a === ai) got.push([t + 1, x.c]); },
    () => { t++; return false; });
  return got;
}

/** [C54] Player on the lane with the given weapons, aiming up; arms raised once (2 ticks stepped) */
function refillDuel(seed, weapons) {
  const { s, p } = laneDuel(seed, 80, { playerWeapons: weapons });
  const cmd = createCommand();
  cmd.aimYaw = 0; cmd.aimPitch = REFILL_AIM_PITCH;
  stepEvents(s, cmd, 2, () => {});
  return { s, p, cmd };
}

/**
 * [C149] Sniper shot (balance weapons.sniper: a projectile weapon without projectileSpeed = hitscan, src/sim/shotRay.js):
 * each shot hits the target in its FIRE tick (its HIT_MECH pushed before the FIRE: the view's trace on a client), no
 * projectile, one shot per fireInterval while held (no beam: no LASER_ON), heat per shot, the arm keeps the ray's end
 * for the view (rayTick = firedTick); same seed = same result.
 */
function sniperShotChecks() {
  const hz = ARENA_SIM.hz;
  const run = () => {
    const { s, p, e } = laneDuel(41, 80, { playerWeapons: ['sniper', 'cannon'] });
    const cmd = createCommand();
    cmd.aimYaw = 0; cmd.aimPitch = pitchTo(s, p, e);
    stepEvents(s, cmd, 2, () => {});
    const arm = p.arms[0];
    const w = arm.weapon;
    const r = { fires: [], hitsInFireTick: 0, hitBeforeFire: 0, damage: 0, projectiles: 0, beams: 0, heatJump: 0,
      endOk: 0, rayTickOk: 0, w };
    cmd.fireLeft = true;
    const ticks = Math.ceil((w.raiseSeconds + w.fireInterval * 2.5) * hz);
    for (let i = 0; i < ticks; i++) {
      const heat0 = p.heat;
      s.step(cmd);
      let hitAt = -1, fireAt = -1;
      for (let k = 0; k < s.events.count; k++) {
        const x = s.events.list[k];
        if (x.type === EV.HIT_MECH && x.d === 0 && x.a === 1 && hitAt < 0) { hitAt = k; r.damage += x.c; }
        if (x.type === EV.FIRE && x.b === 0 && x.a === 0) fireAt = k;
        if (x.type === EV.LASER_ON && x.b === 0) r.beams++;
      }
      if (fireAt >= 0) {
        r.fires.push(s.tick);
        if (hitAt >= 0) r.hitsInFireTick++;
        if (hitAt >= 0 && hitAt < fireAt) r.hitBeforeFire++;
        if (p.heat - heat0 > w.heatPerShot * 0.5) r.heatJump++;
        if (arm.rayTick === arm.firedTick) r.rayTickOk++;
        if (Math.hypot(arm.beamX - e.x, arm.beamZ - e.z) < e.def.bound + 1) r.endOk++;
      }
      for (let k = 0; k < s.projectiles.count; k++) if (s.projectiles.list[k].owner === 0) r.projectiles++;
    }
    r.heat = p.heat;
    return r;
  };
  const a = run(), b = run();
  const w = a.w;
  const n = a.fires.length;
  check(w.type === 'projectile' && !(w.projectileSpeed > 0) && w.damage > 0 && w.fireInterval > 0,
    'sniper: the balance weapon is a projectile weapon without projectile speed (hitscan)', `${w.damage} per ${w.fireInterval} s`);
  check(n >= 2 && a.hitsInFireTick === n && a.hitBeforeFire === n && a.projectiles === 0 && a.beams === 0,
    'sniper: every shot hits the target in its FIRE tick (hit event before the FIRE), no projectile, no beam',
    `shots ${n}, hits ${a.hitsInFireTick}, hit before FIRE ${a.hitBeforeFire}, projectiles ${a.projectiles}, LASER_ON ${a.beams}`);
  const gap = n >= 2 ? a.fires[1] - a.fires[0] : -1;
  check(Math.abs(gap - w.fireInterval * hz) <= 1, 'sniper: one shot per fireInterval while held',
    `${gap} ticks between shots (fireInterval ${w.fireInterval} s = ${(w.fireInterval * hz).toFixed(1)} ticks)`);
  check(a.heatJump === n && a.damage > 0 && a.damage <= n * w.damage + 1e-6, 'sniper: heat per shot, the whole damage of a shot lands at once',
    `heat jumps ${a.heatJump}/${n}, damage dealt ${a.damage.toFixed(1)} (<= ${n} x ${w.damage})`);
  check(a.rayTickOk === n && a.endOk === n, "sniper: the arm keeps the shot's ray end at the target (view trace, rayTick = firedTick)",
    `rayTick ok ${a.rayTickOk}/${n}, end at the target ${a.endOk}/${n}`);
  check(JSON.stringify(a.fires) === JSON.stringify(b.fires) && a.damage === b.damage && a.heat === b.heat,
    'sniper: deterministic (same seed = same shots, damage, heat)');
}

/**
 * [C54] Magazine refill (balance.magazineRefill, user 2026-12-09): delaySeconds after the last shot the magazine gains
 * one step per interval (1 round; 10 % above 12 rounds), at half the full reload's speed, scaled by fireRateFactor; a
 * shot restarts the delay; an empty magazine reloads fully as before, with no refill during it; no magazine = no change.
 */
function magazineRefillChecks() {
  const hz = ARENA_SIM.hz;
  const R = data.balance.magazineRefill;
  const W = data.balance.weapons;
  const close = (a, b) => Math.abs(a - b) < 1e-9;
  const D = R.delaySeconds * hz;   // delay in ticks
  {
    const { s } = refillDuel(50, ['missiles', 'cannon']);
    const ws = s.world.weapons;
    const noMag = ['cannon', 'fist', 'laser'].every((id) => ws[id].refillStep === 0);
    check(ws.missiles.refillStep === 1 && close(ws.missiles.refillInterval, W.missiles.reloadTime / W.missiles.magazine / R.rateFactor)
      && ws.autocannon.refillStep === 4 && close(ws.autocannon.refillInterval, W.autocannon.reloadTime * 4 / 40 / R.rateFactor)
      && close(ws.missiles.refillDelay, R.delaySeconds) && noMag,
      'refill: step / interval precomputed (missiles +1 per reload/6/0.5, autocannon +4 = 10 % of 40), none without a magazine',
      `missiles +${ws.missiles.refillStep} / ${ws.missiles.refillInterval.toFixed(3)} s, autocannon +${ws.autocannon.refillStep} / ${ws.autocannon.refillInterval.toFixed(3)} s`);
  }
  // missiles: 3 shots, then nothing for the delay, then +1 every interval up to full
  const rocketRun = () => {
    const { s, p, cmd } = refillDuel(51, ['missiles', 'cannon']);
    const arm = p.arms[0], w = arm.weapon;
    const shots = fireShots(s, cmd, 0, 3);
    const after = arm.ammo;
    const quiet = refillLog(s, cmd, 0, Math.round(D));
    const quietAmmo = arm.ammo;
    const I = (w.refillInterval / p.fireRateFactor) * hz;
    const steps = refillLog(s, cmd, 0, Math.ceil(4 * I) + 4);
    return { s, p, arm, w, shots, after, quiet, quietAmmo, I, steps, hash: s.stateHash() };
  };
  const a = rocketRun(), b = rocketRun();
  {
    const { shots, after, quiet, quietAmmo, I, steps, arm, w } = a;
    const at = steps.map((x) => x[0]);
    const firstOk = at.length > 0 && Math.abs(at[0] - I) <= 2;
    const gapsOk = at.every((t, i) => i === 0 || Math.abs(t - at[i - 1] - I) <= 1);
    check(shots === 3 && after === w.magazine - 3 && quiet.length === 0 && quietAmmo === after,
      'refill (missiles): nothing during the delay after the last shot', `ammo ${after} after 3 shots, ${quiet.length} refills in ${Math.round(D)} ticks`);
    check(steps.length === 3 && steps.map((x) => x[1]).join() === [after + 1, after + 2, after + 3].join() && firstOk && gapsOk
      && arm.ammo === w.magazine,
      'refill (missiles): then +1 every ~1.67 s up to full, nothing after',
      `steps at ${at.join(', ')} ticks after the delay (interval ${I.toFixed(1)} ticks), rounds ${steps.map((x) => x[1]).join(', ')}`);
    check(a.hash === b.hash, 'refill: deterministic (same hash from two runs)', `${a.hash} / ${b.hash}`);
  }
  {
    // autocannon: steps of 4, the last only up to full; a shot restarts the delay (the started step is lost)
    const { s, p, cmd } = refillDuel(52, ['autocannon', 'cannon']);
    const arm = p.arms[0], w = arm.weapon;
    const I = (w.refillInterval / p.fireRateFactor) * hz;
    fireShots(s, cmd, 0, 7);
    const after = arm.ammo;
    const log1 = refillLog(s, cmd, 0, Math.ceil(D + 3 * I) + 4);
    check(after === 33 && log1.map((x) => x[1]).join() === '37,40' && Math.abs(log1[0][0] - (D + I)) <= 2 && arm.ammo === 40,
      'refill (autocannon): +4 per step, the last step only up to full',
      `ammo ${after} -> ${log1.map((x) => `${x[1]} @${x[0]}`).join(', ')} (expected first at ~${(D + I).toFixed(1)} ticks)`);

    fireShots(s, cmd, 0, 7);
    const log2 = refillLog(s, cmd, 0, Math.ceil(D + I) + 2);
    fireShots(s, cmd, 0, 1);
    const mid = arm.ammo;
    const log3 = refillLog(s, cmd, 0, Math.ceil(D + 3 * I) + 4);
    check(log2.length === 1 && log2[0][1] === 37 && mid === 36 && log3.length === 1 && log3[0][1] === 40
      && Math.abs(log3[0][0] - (D + I)) <= 2,
      'refill: a shot restarts the delay (the next step comes delay + interval after it)',
      `before the shot ${log2.map((x) => `${x[1]} @${x[0]}`).join(', ')}; after it ammo ${mid}, ${log3.map((x) => `${x[1]} @${x[0]}`).join(', ')}`);

    // no magazine: the cannon fires, its ammo stays 0, no refill
    const cannon = p.arms[1];
    const cs = fireShots(s, cmd, 1, 2);
    const log4 = refillLog(s, cmd, 1, 5 * hz);
    check(cs === 2 && log4.length === 0 && cannon.ammo === 0 && cannon.weapon.refillStep === 0,
      'refill: a weapon without a magazine is unchanged', `${cs} shots, ${log4.length} refills, ammo ${cannon.ammo}`);
  }
  {
    // empty magazine: the full reload as before, no refill during it
    const { s, p, cmd } = refillDuel(53, ['missiles', 'cannon']);
    const arm = p.arms[0], w = arm.weapon;
    const shots = fireShots(s, cmd, 0, w.magazine);
    const reloading = arm.reloadTimer > 0 && arm.ammo === 0;
    let refills = 0, done = -1, t = 0;
    stepEvents(s, cmd, 10 * hz, (x) => {
      if (x.b !== 0 || x.a !== 0) return;
      if (x.type === EV.AMMO_REFILL) refills++;
      if (x.type === EV.RELOAD_DONE) done = t + 1;
    }, () => { t++; return done > 0; });
    const expect = (w.reloadTime / p.fireRateFactor) * hz;
    const later = refillLog(s, cmd, 0, 3 * hz);
    check(shots === w.magazine && reloading && refills === 0 && Math.abs(done - expect) <= 2 && arm.ammo === w.magazine
      && later.length === 0,
      'refill: an empty magazine reloads fully as before (reloadTime), no refill during it',
      `reload done after ${done} ticks (expected ~${expect.toFixed(1)}), refills during it ${refills}, after it ${later.length}`);
  }
  {
    // fireRateFactor (weapons energy, pilot skill) speeds the steps up like the full reload; the delay is real seconds
    const w = a.w;
    const ticksToStep = (factor) => {
      const arm = { weapon: w, ammo: 3, reloadTimer: 0, refillWait: 0, refillTimer: 0 };
      restartRefill(arm);
      let n = 1;
      while (n < 100 * hz && !stepMagazineRefill(arm, 1 / hz, factor)) n++;
      return n;
    };
    const I = w.refillInterval * hz;
    const t1 = ticksToStep(1), t2 = ticksToStep(2);
    check(Math.abs(t1 - (D + I)) <= 2 && Math.abs(t2 - (D + I / 2)) <= 2 && t2 < t1,
      'refill: fireRateFactor 2 halves the step interval (not the delay)',
      `first step after ${t1} ticks at factor 1, ${t2} at factor 2 (delay ${D} ticks, interval ${I.toFixed(1)})`);
  }
}

/** Missile run on the lane: optional lock first, then the torso turns `offYaw` off the target and one missile fires */
function missileRun(lock, offYaw) {
  const { s, p, e } = laneDuel(21, 80);
  const cmd = createCommand();
  cmd.aimYaw = 0;
  cmd.aimPitch = pitchTo(s, p, e);
  const ev = { start: 0, acquired: 0, hits: 0, missileHits: 0, lockedAt: -1 };
  const count = (x) => {
    if (x.type === EV.LOCK_START && x.b === 0) ev.start++;
    else if (x.type === EV.LOCK_ACQUIRED && x.b === 0) ev.acquired++;
    else if (x.type === EV.HIT_MECH && x.a === 1 && x.d === 0) ev.hits++;
    // [C147 r2] a hit the shield took whole is a hit too (SHIELD_HIT / ARM_SHIELD_HIT: b = the mech)
    else if ((x.type === EV.SHIELD_HIT || x.type === EV.ARM_SHIELD_HIT) && x.b === 1 && x.d === 0) ev.hits++;
    else if (x.type === EV.MISSILE_HIT && x.d === 0) ev.missileHits++;
  };
  stepEvents(s, cmd, ARENA_SIM.hz / 2, count);    // settle the aim
  if (lock) {
    cmd.lockTarget = true;
    ev.lockedAt = stepEvents(s, cmd, 3 * ARENA_SIM.hz, count, () => p.lockState === LOCK.LOCKED);
  }
  cmd.aimYaw = offYaw;
  stepEvents(s, cmd, ARENA_SIM.hz, count);        // torso turns off the target (still in the keep cone)
  const lockedAfterTurn = p.lockState === LOCK.LOCKED && p.lockTarget === 1;
  cmd.fireRight = true;                            // right arm = missiles (standard mech)
  // [C13] held until the (lowered) arm is up and the missile leaves, then released: one missile
  const missileArm = p.arms.findIndex((a) => a.mount.trigger === 'fireRight');
  let launched = false;
  stepEvents(s, cmd, ARENA_SIM.hz, (x) => {
    count(x);
    if (x.type === EV.FIRE && x.b === 0 && x.a === missileArm) launched = true;
  }, () => launched);
  cmd.fireRight = false;
  stepEvents(s, cmd, 4 * ARENA_SIM.hz, count);
  return { ev, lockedAfterTurn, p };
}

/**
 * Fist diagnostics: a hard brawler AI starts `start` m from the player on the open lane; the player stands or walks
 * backwards (away from it, until the arena wall). Per tick: distance, target in fist reach (centre distance <= reach +
 * radius, as stepMelee) and in the swing cone, the brain's fist trigger, swings / fist hits from the events.
 */
function fistRun(seed, backOff, seconds = 20, start = 40) {
  const s = duelSim(seed, { enemies: 1, enemyMechs: ['brawler'], difficulty: 'hard' });
  const p = s.player, e = s.mechs[1];
  place(p, LANE_X, LANE_Z, 0);                 // faces -Z, towards the brawler
  place(e, LANE_X, LANE_Z - start, Math.PI);   // faces +Z, towards the player
  for (const b of s.brains) b?.reset(s);       // the brain starts from the new place
  const fist = e.arms.find((a) => a.weapon.type === 'melee');
  const reach = fist.weapon.reach + s.rules.mech.radius;
  const cmd = createCommand();
  cmd.throttle = backOff ? -1 : 0;
  const r = { reach, minDist: Infinity, firstReach: -1, inReach: 0, inReachCone: 0, fireCmd: 0, swings: 0, hits: 0,
    engage: 0, closing: 0 };
  for (let i = 0; i < seconds * ARENA_SIM.hz && s.phase === PHASE.PLAYING; i++) {
    s.step(cmd);
    for (let k = 0; k < s.events.count; k++) {
      const x = s.events.list[k];
      if (x.type === EV.FIRE && x.b === 1 && x.a === fist.index) r.swings++;
      else if (x.type === EV.MELEE_HIT && x.b === 1) r.hits++;
    }
    const dx = p.x - e.x, dz = p.z - e.z;
    const d = Math.hypot(dx, dz);
    const yaw = e.legYaw + e.twist;
    const front = d > 0 ? (-Math.sin(yaw) * dx - Math.cos(yaw) * dz) / d : 1;
    r.minDist = Math.min(r.minDist, d);
    if (d <= reach) {
      r.inReach++;
      if (front >= fist.weapon.meleeCos) r.inReachCone++;
      if (r.firstReach < 0) r.firstReach = i + 1;
    }
    if (s.commands[1][fist.mount.trigger] === true) r.fireCmd++;
    const b = s.brains[1];
    if (b.state === AI_STATE.ENGAGE) r.engage++;
    if (b.closingIn) r.closing++;
  }
  return r;
}

function c4Checks() {
  const off = 14 * Math.PI / 180;   // inside the 24° keep cone, far outside a straight shot's path at 80 m
  // lock-on and homing
  const locked = missileRun(true, off);
  const L = locked.ev;
  check(L.start === 1 && L.acquired === 1 && L.lockedAt > 0 && locked.lockedAfterTurn,
    'lock: R press starts locking, LOCKED after lockTime, kept inside the keep cone',
    `start ${L.start}, acquired ${L.acquired} after ${(L.lockedAt / ARENA_SIM.hz).toFixed(2)} s, kept ${locked.lockedAfterTurn}`);
  check(L.missileHits > 0 && L.hits > 0, 'locked missile curves onto the target (torso 14° off)',
    `missile hits ${L.missileHits}, mech hits ${L.hits}`);
  const free = missileRun(false, off);
  check(free.ev.hits === 0 && free.ev.start === 0, 'missile without a lock flies straight (misses the same way)',
    `mech hits ${free.ev.hits}, missile hits ${free.ev.missileHits}`);
  // a second press cancels the lock
  {
    const { s, p, e } = laneDuel(22, 80);
    const cmd = createCommand();
    cmd.aimYaw = 0; cmd.aimPitch = pitchTo(s, p, e); cmd.lockTarget = true;
    let lost = 0;
    stepEvents(s, cmd, 2 * ARENA_SIM.hz, () => {});
    cmd.lockTarget = false; stepEvents(s, cmd, 1, () => {});
    cmd.lockTarget = true; stepEvents(s, cmd, 1, (x) => { if (x.type === EV.LOCK_LOST && x.b === 0) lost++; });
    check(lost === 1 && p.lockState === LOCK.NONE, 'second lock press cancels the lock', `lost ${lost}`);
  }

  // laser: heats, burns the target, LASER_ON / OFF, overheats when held
  {
    const { s, p, e } = laneDuel(23, 80, { playerWeapons: ['laser', 'missiles'] });
    const cmd = createCommand();
    cmd.aimYaw = 0; cmd.aimPitch = pitchTo(s, p, e);
    stepEvents(s, cmd, ARENA_SIM.hz / 2, () => {});
    const hp0 = e.hp + e.shield, heat0 = p.heat;
    let on = 0, offEv = 0, over = 0;
    const count = (x) => {
      if (x.b === 0 && x.type === EV.LASER_ON) on++;
      else if (x.b === 0 && x.type === EV.LASER_OFF) offEv++;
      else if (x.type === EV.OVERHEAT && x.b === 0) over++;
    };
    cmd.fireLeft = true;
    stepEvents(s, cmd, ARENA_SIM.hz, count);
    const heat1 = p.heat, hp1 = e.hp + e.shield;
    // about one second of beam (shield + parts), minus the arm raise before the beam comes on (C13)
    const expect = p.arms[0].weapon.dps * (1 - p.arms[0].weapon.raiseSeconds);
    check(on === 1 && heat1 > heat0 + 5 && hp0 - hp1 > expect * 0.8 && hp0 - hp1 < expect * 1.3,
      'laser: beam while held, burns about dps per second, heats',
      `on ${on}, damage ${(hp0 - hp1).toFixed(1)} / dps ${expect}, heat ${heat0.toFixed(1)} -> ${heat1.toFixed(1)}`);
    stepEvents(s, cmd, 12 * ARENA_SIM.hz, count, () => over > 0);
    check(over > 0, 'laser held long enough overheats the mech', `heat ${p.heat.toFixed(1)}`);
    cmd.fireLeft = false;
    stepEvents(s, cmd, 1, count);
    check(offEv >= 1 && !p.arms[0].beamOn, 'laser off: LASER_OFF, beam gone', `off events ${offEv}`);
  }

  // melee: hits a mech in reach, not one out of reach; one strike per press, then the long delay
  {
    const meleeRun = (dist) => {
      const { s, p, e } = laneDuel(24, dist, { playerWeapons: ['fist', 'autocannon'] });
      const cmd = createCommand();
      cmd.aimYaw = 0; cmd.aimPitch = pitchTo(s, p, e);
      stepEvents(s, cmd, 2, () => {});
      const r = { strikes: 0, meleeHits: 0, mechHits: 0, shieldHits: 0, dmg: 0 };
      const count = (x) => {
        if (x.type === EV.FIRE && x.b === 0 && x.a === 0) r.strikes++;
        else if (x.type === EV.MELEE_HIT && x.b === 0) r.meleeHits++;
        else if (x.type === EV.HIT_MECH && x.a === 1 && x.d === 0) { r.mechHits++; r.dmg += x.c; }
        // [C147 r2] the reactor shield takes a 95 blow whole (absorb 1): a hit into the shield only is a hit too
        else if (x.type === EV.SHIELD_HIT && x.b === 1 && x.d === 0) { r.shieldHits++; r.dmg += x.c; }
      };
      cmd.fireLeft = true;
      stepEvents(s, cmd, ARENA_SIM.hz / 2, count);   // held: still one strike
      cmd.fireLeft = false; stepEvents(s, cmd, 1, count);
      cmd.fireLeft = true; stepEvents(s, cmd, 1, count);   // second press inside the delay: nothing
      return r;
    };
    const near = meleeRun(8);
    const far = meleeRun(30);
    check(near.strikes === 1 && near.meleeHits === 1 && near.mechHits <= 1 && near.mechHits + near.shieldHits >= 1 && near.dmg > 90,
      'melee: one strike per press hits a mech in reach (high damage), no second strike inside the delay',
      `strikes ${near.strikes}, hits ${near.meleeHits}, damage ${near.dmg.toFixed(1)}`);
    check(far.strikes === 1 && far.meleeHits === 0 && far.mechHits === 0 && far.shieldHits === 0, 'melee: a mech out of reach is not hit',
      `strikes ${far.strikes}, hits ${far.meleeHits}`);
  }

  // energy: the split changes walking speed and shield size; the shield takes its share of a hit
  {
    const walkWith = (energy) => {
      const { s, p } = laneDuel(25, 150);
      const cmd = createCommand();
      cmd.throttle = 1; cmd.aimYaw = 0;
      Object.assign(cmd.energy, energy);
      stepEvents(s, cmd, 4 * ARENA_SIM.hz, () => {});
      return { speed: p.speed, shieldMax: p.shieldMax, energy: { ...p.energy }, s };
    };
    const even = walkWith({ shield: 1, weapons: 1, move: 1 });
    const fast = walkWith({ shield: 0.2, weapons: 0.2, move: 0.6 });
    const def = walkWith({ shield: 0.6, weapons: 0.2, move: 0.2 });
    const w = even.s.world.energy;
    const want = even.speed * energyFactor(0.6, w.moveSpeed);
    check(Math.abs(fast.energy.move - 0.6) < 1e-6 && Math.abs(fast.speed - want) < 0.05 && def.speed < even.speed,
      'energy: more to move = faster legs, less = slower',
      `speed even ${even.speed.toFixed(2)}, move 60 % ${fast.speed.toFixed(2)} (want ${want.toFixed(2)}), shield 60 % ${def.speed.toFixed(2)}`);
    check(def.shieldMax > even.shieldMax && fast.shieldMax < even.shieldMax, 'energy: the shield share sets the shield size',
      `shield max ${fast.shieldMax.toFixed(0)} / ${even.shieldMax.toFixed(0)} / ${def.shieldMax.toFixed(0)}`);
    // shield absorbs its share; empty shield = full damage to the part
    const { s, p } = laneDuel(26, 80);
    const core = p.def.corePart;
    const hpA = p.partHp[core];
    damageMech(s, p, core, 50, -1, p.x, p.z, p.x, 6, p.z);
    const takenA = hpA - p.partHp[core];
    p.shield = 0;
    const hpB = p.partHp[core];
    damageMech(s, p, core, 50, -1, p.x, p.z, p.x, 6, p.z);
    const takenB = hpB - p.partHp[core];
    const absorb = s.world.shield.absorb;
    check(Math.abs(takenA - 50 * (1 - absorb)) < 1e-6 && Math.abs(takenB - 50) < 1e-6,
      'shield absorbs its share of a hit, an empty shield none', `part damage ${takenA.toFixed(1)} vs. ${takenB.toFixed(1)}`);
  }

  // AI vs. AI with the new weapons: deterministic, every new weapon gets used
  {
    // the player bot fights up close too (a ranged player backs off, so the brawler would never reach fist range)
    const opts = { enemies: 2, difficulty: 'hard', enemyMechs: ['brawler', 'lancer'], playerWeapons: ['fist', 'autocannon'] };
    const a = runDuel(5151, opts);
    const b = runDuel(5151, opts);
    const firstDiff = a.hashes.findIndex((h, i) => h !== b.hashes[i]);
    check(firstDiff === -1, 'C4 duel determinism: fist / laser / missile AI, same seed -> same hashes',
      firstDiff === -1 ? `final ${a.hashes.at(-1).toString(16)}` : `first difference at sample ${firstDiff}`);
    const t = a.tally;
    const by = t.byType;
    check((by.missile || 0) > 0 && (by.laser || 0) > 0 && (by.melee || 0) > 0 && t.locks > 0 && t.energyChanges > 0,
      'AI uses missiles (with a lock), laser, fist and the energy split',
      `missile ${by.missile || 0} (locks ${t.locks}, hits ${t.missileHits}), laser ${by.laser || 0}, `
      + `fist ${by.melee || 0} (hits ${t.meleeHits}), energy ticks ${t.energyChanges}, shield hits ${t.shieldHits}, `
      + `kills ${t.kills}, rounds ${t.rounds}`);
    const f1 = (v) => (Number.isFinite(v) ? v.toFixed(1) : '-');
    log(`     fist diagnostics (duel): closest fist mech to a foe per round [${t.fistClosest.map(f1).join(', ')}] m, `
      + `round length [${t.roundSeconds.map(f1).join(', ')}] s, ticks in fist reach ${t.fistInReach}`);
  }

  // fist diagnostics on the open lane: hard brawler AI 40 m from a player that stands / backs off (C4b follow-up)
  for (const backOff of [false, true]) {
    const r = fistRun(27, backOff);
    log(`     fist diagnostics (${backOff ? 'player backs off' : 'player stands'}): closest ${r.minDist.toFixed(1)} m `
      + `(reach ${r.reach.toFixed(1)} m), first in reach after ${r.firstReach < 0 ? '-' : (r.firstReach / ARENA_SIM.hz).toFixed(1)} s, `
      + `ticks in reach ${r.inReach}, in reach + cone ${r.inReachCone}, fist trigger sent ${r.fireCmd}, `
      + `swings ${r.swings}, fist hits ${r.hits}, engage ticks ${r.engage}, closing-in ticks ${r.closing}`);
    check(r.swings > 0 && r.hits > 0, `AI brawler reaches and punches a player that ${backOff ? 'backs off' : 'stands'}`,
      `swings ${r.swings}, hits ${r.hits}`);
  }

  // AI fist up close: a brawler brain next to an idle player swings (its own reach / cone, not the narrow fire cone)
  {
    const s = duelSim(26, { enemies: 1, enemyMechs: ['brawler'], difficulty: 'hard' });
    const p = s.player, e = s.mechs[1];
    place(p, LANE_X, LANE_Z, 0);
    place(e, LANE_X, LANE_Z - 8, Math.PI);
    for (const b of s.brains) b?.reset(s);   // the brain starts from the new place
    const idle = createCommand();
    let swings = 0, hits = 0;
    stepEvents(s, idle, 4 * ARENA_SIM.hz, (x) => {
      if (x.type === EV.FIRE && x.b === 1 && e.arms[x.a].weapon.type === 'melee') swings++;
      else if (x.type === EV.MELEE_HIT && x.b === 1) hits++;
    });
    check(swings > 0 && hits > 0, 'AI brawler swings its fist at a mech in reach and hits', `swings ${swings}, hits ${hits}`);
  }
}

// ---- block C4b: teams (match.mechs, teamSpawns, winnerTeam, per-mech stats, light step context) ----
const TEAM_MECH_TYPES = ['standard', 'gunner', 'brawler', 'lancer'];

/** match.mechs of a team match, n per team: mech 0 (team 0) is driven by autoPlayer, the others are AI */
function teamRoster(n) {
  const list = [];
  for (let i = 0; i < n * 2; i++) {
    const team = i < n ? 0 : 1;
    list.push({ team, mech: TEAM_MECH_TYPES[(i + team) % TEAM_MECH_TYPES.length], spawn: i % n, ai: i !== 0 });
  }
  return list;
}

/** A team match in the duel arena (brains = false: every mech stands idle) */
const teamSim = (seed, n, brains = true, matchSeed = undefined) => duelSim(seed, { mechs: teamRoster(n) }, brains, brains, matchSeed);

/**
 * Bots only (step(null)); brains re-initialised mid-round like a host take-over. Tallies the events and checks every
 * decided round: the winning team stands, the other is down, sim.result matches mech 0's team; the per-mech stats
 * match the round's events (shots = FIRE events, damageTaken = applied HIT_MECH damage; skipped if events were dropped).
 */
function runTeam(seed, n, ticks = TEAM_TICKS) {
  const sim = teamSim(seed, n);
  const mechs = sim.mechs;
  const hashes = [];
  const t = { fires: 0, hits: 0, friendly: 0, badTarget: 0, rounds: 0, winners: [0, 0], winnerOk: true,
    shotsOk: true, takenOk: true };
  const taken = new Float64Array(mechs.length);
  let fires = 0;
  let dropped0 = sim.events.dropped;
  let decided = false, aliveAtDecision = 0;
  const roundStats = () => {
    if (sim.events.dropped !== dropped0) return;   // an overflowed event buffer lost some events: nothing to compare
    let shots = 0;
    for (let m = 0; m < mechs.length; m++) {
      shots += mechs[m].stats.shots;
      if (Math.abs(mechs[m].stats.damageTaken - taken[m]) > 1e-6) t.takenOk = false;
    }
    if (shots !== fires) t.shotsOk = false;
  };
  for (let i = 0; i < ticks; i++) {
    if (i === TEAM_BRAIN_RESET_TICK) for (const b of sim.brains) b?.reset(sim);
    sim.step(null);
    for (let e = 0; e < sim.events.count; e++) {
      const ev = sim.events.list[e];
      if (ev.type === EV.FIRE) { t.fires++; fires++; }
      else if (ev.type === EV.HIT_MECH) {
        t.hits++;
        taken[ev.a] += ev.c;
        if (ev.d >= 0 && mechs[ev.d].team === mechs[ev.a].team) t.friendly++;
      } else if (ev.type === EV.SHIELD_HIT || ev.type === EV.ARM_SHIELD_HIT) {
        // [C147 r3] a hit a shield took counts in stats.damageTaken since C147 round 2 (b = mech, c = absorbed)
        taken[ev.b] += ev.c;
      }
    }
    for (let m = 0; m < mechs.length; m++) {
      const b = sim.brains[m];
      if (b && b.target >= 0 && mechs[b.target].team === mechs[m].team) t.badTarget++;
    }
    // the deciding tick: the winner stands, the other team is down, result from mech 0's side
    if (sim.winnerTeam >= 0 && !decided) {
      decided = true;
      const w = sim.winnerTeam;
      t.winners[w]++;
      const want = w === sim.player.team ? RESULT.WIN : RESULT.LOSE;
      if (sim.teamAlive(w) === 0 || sim.teamAlive(1 - w) !== 0 || sim.result !== want) t.winnerOk = false;
      aliveAtDecision = sim.teamAlive(w);
    }
    if (sim.phase !== PHASE.PLAYING) {
      roundStats();
      t.rounds++;
      // nothing changes during roundEndDelay: no damage after the decision (shots in flight hurt nobody)
      if (!decided || sim.teamAlive(sim.winnerTeam) !== aliveAtDecision) t.winnerOk = false;
      sim.reset(seed + i);
      fires = 0; taken.fill(0); dropped0 = sim.events.dropped; decided = false;
    }
    if (i % HASH_EVERY === 0) hashes.push(sim.stateHash());
  }
  roundStats();
  hashes.push(sim.stateHash());
  return { sim, hashes, t };
}

function teamChecks() {
  const balance = data.balance;
  // match.mechs: a valid team list is taken, a bad one falls back to single player
  const m4 = resolveMatch(balance, 'duel', { mechs: teamRoster(4) });
  const solo = resolveMatch(balance, 'duel', { mechs: teamRoster(5) });   // 5 per team > maxTeamSize
  const dup = resolveMatch(balance, 'duel', { mechs: [{ team: 0, spawn: 1 }, { team: 0, spawn: 1 }, { team: 1, mech: 'nope' }] });
  check(m4.teamMatch && m4.mechs.length === 8 && m4.enemies === 4 && !solo.teamMatch
    && solo.mechs.length === 1 + solo.enemies && dup.teamMatch && dup.mechs[0].spawn === 1 && dup.mechs[1].spawn === 0
    && balance.mechs[dup.mechs[2].mech] !== undefined,
  'team match: options.mechs taken (4 v 4), over maxTeamSize -> single player, repeated spawn / unknown mech fixed');

  // spawns from arena.teamSpawns in match.mechs order
  const s4 = teamSim(1, 4, false);
  const ts = data.duel.teamSpawns;
  const spawnsOk = s4.mechs.length === 8 && s4.mechs.every((m, i) => {
    const e = s4.match.mechs[i];
    const p = ts[e.team][e.spawn];
    return m.team === e.team && m.x === p.x && m.z === p.z && m.def.id === e.mech;
  });
  check(spawnsOk, '4 v 4: mechs in match.mechs order at arena.teamSpawns[team][spawn]');

  // per-mech stats: a kill by mech 1 counts for mech 1; sim.stats is mech 0's object
  const k = teamSim(2, 2, false);
  const victim = k.mechs[2];
  victim.shield = 0;
  const core = partOf(victim, 'torso');
  damageMech(k, victim, core, victim.partHp[core] + 1, 1, k.mechs[1].x, k.mechs[1].z, victim.x, 5, victim.z);
  const ks = k.mechs[1].stats;
  check(!victim.alive && ks.kills === 1 && ks.damageDealt > 0 && ks.partsDestroyed === 1 && victim.stats.damageTaken > 0
    && k.stats === k.player.stats && k.stats.kills === 0 && k.result === RESULT.NONE,
  'per-mech stats: kill / damage / part go to the shooter, damage taken to the victim, sim.stats = mech 0');
  check(ks.partsTorso === 1 && ks.partsLegs === 0 && ks.partsArm === 0 && ks.targetsDestroyed === 0,
    'C15: the destroyed core counts as partsTorso');

  // block C15: parts by role (legs / arm / torso) for the last hit's shooter, partsDestroyed = their sum; own team = none
  const pr = teamSim(3, 2, false);
  const foe = pr.mechs[2];
  const hitPart = (shooter, id) => {
    foe.shield = 0;
    const pi = partOf(foe, id);
    damageMech(pr, foe, pi, foe.partHp[pi] + 1, shooter, pr.mechs[shooter].x, pr.mechs[shooter].z, foe.x, 3, foe.z);
  };
  hitPart(0, 'leftLeg');
  hitPart(1, 'rightLeg');
  hitPart(0, 'leftArm');
  hitPart(3, 'rightArm');   // mech 3 is on the victim's team: no stats
  const s0 = pr.mechs[0].stats, s1 = pr.mechs[1].stats, s3 = pr.mechs[3].stats;
  hitPart(0, 'torso');
  check(s0.partsLegs === 1 && s0.partsArm === 1 && s0.partsTorso === 1 && s0.partsDestroyed === 3 && s0.kills === 1
    && s1.partsLegs === 1 && s1.partsDestroyed === 1 && s1.kills === 0
    && s3.partsDestroyed === 0 && s3.partsArm === 0 && !foe.alive,
  'C15: parts by role to the last hit\'s shooter (legs / arm / torso), partsDestroyed = sum, teammates get none',
  `mech 0: legs ${s0.partsLegs}, arm ${s0.partsArm}, torso ${s0.partsTorso}, kills ${s0.kills}`);
  pr.reset(3);
  check(s0.partsLegs === 0 && s0.partsArm === 0 && s0.partsTorso === 0 && s0.targetsDestroyed === 0 && s0.kills === 0,
    'C15: reset zeroes the new stats');

  // winnerTeam: mech 0 down with a teammate standing -> the round goes on; other team down -> team 0 wins
  const f = teamSim(4, 2, false);
  destroyPart(f, f.mechs[0], 'torso');
  const goesOn = f.result === RESULT.NONE && f.winnerTeam === -1;
  destroyPart(f, f.mechs[2], 'torso');
  destroyPart(f, f.mechs[3], 'torso');
  check(goesOn && f.winnerTeam === 0 && f.result === RESULT.WIN && f.teamAlive(1) === 0,
    'team match: mech 0 down, teammate up -> goes on; other team down -> winnerTeam 0, result WIN');
  const l = teamSim(5, 2, false);
  destroyPart(l, l.mechs[1], 'torso');
  destroyPart(l, l.mechs[0], 'torso');
  check(l.winnerTeam === 1 && l.result === RESULT.LOSE, 'team match: own team down -> winnerTeam 1, result LOSE');
  const d = duelSim(5, { enemies: 1 }, false, false);
  destroyPart(d, d.mechs[1], 'torso');
  check(d.winnerTeam === 0 && d.result === RESULT.WIN, 'single player: winnerTeam set with the result');
  const hpBefore = d.player.hp + d.player.shield;
  const hurt = damageMech(d, d.player, partOf(d.player, 'torso'), 500, 1, 0, 0, d.player.x, 7, d.player.z);
  check(!hurt && d.player.alive && d.player.hp + d.player.shield === hpBefore && d.result === RESULT.WIN,
    'decided round is final: no damage during roundEndDelay');

  // 2 v 2 and 4 v 4 bots: deterministic, fight the other team only, stats and winners consistent
  for (const n of [2, 4]) {
    const a = runTeam(21, n);
    const b = runTeam(21, n);
    const diff = a.hashes.findIndex((h, i) => h !== b.hashes[i]);
    check(diff === -1, `${n} v ${n} bots: same seed -> same hashes (brains reset mid-round)`,
      diff === -1 ? `final ${a.hashes.at(-1).toString(16)}` : `first difference at sample ${diff}`);
    const t = a.t;
    check(t.fires > 0 && t.hits > 0 && t.friendly === 0 && t.badTarget === 0,
      `${n} v ${n} bots fight the other team only`,
      `fires ${t.fires}, hits ${t.hits}, friendly hits ${t.friendly}, teammate targets ${t.badTarget}`);
    check(t.shotsOk && t.takenOk, `${n} v ${n}: per-mech stats match the events (shots, damage taken)`);
    check(t.winnerOk, `${n} v ${n}: the deciding tick has a winnerTeam with every foe down, final until the round is over`,
      `rounds ${t.rounds}, team A ${t.winners[0]}, team B ${t.winners[1]}`);
  }

  // light step context (client prediction, C7 point 9): stepMechBody on { world, rules, mechs, targets, events }
  // gives the same body state as the full simulation
  const A = duelSim(6, { enemies: 1 }, false, false);
  const ctx = createStepContext({ world: A.world, rules, mechs: A.world.arena.mechSpawns.map((s, i) => createMech(s, i)) });
  for (const m of ctx.mechs) { resetMech(m); resetEnergy(ctx, m); }
  const walk = createCommand();
  walk.throttle = 1; walk.turn = 0.4; walk.strafe = 0.3; walk.sprint = true; walk.aimYaw = 0.8; walk.aimPitch = 0.1;
  walk.energy.move = 2;
  const idle = createCommand();
  for (let i = 0; i < 2 * ARENA_SIM.hz; i++) {
    A.step(walk);
    ctx.events.clear();
    for (let m = 0; m < ctx.mechs.length; m++) stepMechBody(ctx, ctx.mechs[m], m === 0 ? walk : idle, A.dt);
  }
  const pa = A.player, pc = ctx.mechs[0];
  check(pa.x === pc.x && pa.z === pc.z && pa.legYaw === pc.legYaw && pa.twist === pc.twist && pa.pitch === pc.pitch
    && pa.speed === pc.speed && pa.strafeSpeed === pc.strafeSpeed && pa.heat === pc.heat
    && pa.energy.move === pc.energy.move && Math.hypot(pa.x - pa.spawn.x, pa.z - pa.spawn.z) > 5,
  'light context: stepMechBody({ world, rules, mechs, targets, events }) = the full simulation',
  `moved ${Math.hypot(pc.x - pc.spawn.x, pc.z - pc.spawn.z).toFixed(1)} m`);
}

// ---- block C20: free for all (mode 'ffa': one team per mech, last mech standing, ffaSpawns, spectator) ----
const FFA_TICKS = 12000;            // cap of one bots-only free-for-all round (past the 6 min time limit of the data)
const LIMIT_TEST_SECONDS = 2;       // C20: short time limit of the limit checks (patched balance)
const FFA_SPAWN_HALF_FOV_DEG = 44;  // no spawn has another mech in sight within this angle of its view axis ...
const FFA_SPAWN_HALF_FOV_FIRST6_DEG = 50;   // ... the first six spawns (rounds of up to 6) within this one
const FFA_LOS_LATERAL = [-3, 0, 3]; // sight lines to the other mech: across its width (m) ...
const FFA_LOS_HEIGHTS = [1, 5, 9.4];   // ... and up its height (m)

const ffaSim = (seed, options, autoPlayer = true, brains = true, matchSeed = undefined) => new ArenaSim({
  balance: data.balance, arena: data.duel, match: resolveMatch(data.balance, 'ffa', options), rules, seed,
  createBrain: brains ? createBrain : null, autoPlayer, matchSeed,   // [C85 QA fix] matchSeed as duelSim
});

/** Kills mech `victim` by mech `shooter` (core destroyed outright, shield emptied first) */
function killBy(sim, victim, shooter) {
  const v = sim.mechs[victim];
  const s = sim.mechs[shooter];
  v.shield = 0;
  const core = partOf(v, 'torso');
  return damageMech(sim, v, core, v.partHp[core] + 1, shooter, s.x, s.z, v.x, 6, v.z);
}

/** Another mech is visible from spawn a (eye height) within halfFov of its yaw: true = a bad spawn pair */
function spawnSees(sim, a, b, halfFovDeg, hit) {
  const eye = rules.mech.eyeHeight;
  const dx = b.x - a.x, dz = b.z - a.z;
  const dist = Math.hypot(dx, dz);
  const yaw = (a.yawDeg ?? 0) * Math.PI / 180;
  if (Math.abs(angleDiff(yaw, Math.atan2(-dx, -dz))) >= halfFovDeg * Math.PI / 180) return false;
  const px = -dz / dist, pz = dx / dist;
  for (const lat of FFA_LOS_LATERAL) {
    for (const h of FFA_LOS_HEIGHTS) {
      if (!castSegment(sim, a.x, eye, a.z, b.x + px * lat, h, b.z + pz * lat, TEAM.NONE, hit)) return true;
    }
  }
  return false;
}

/**
 * Bots only (autoPlayer): one round until it is over (or the cap). Checks the deciding tick (one mech standing = the
 * winner, every other one down, sim.result from mech 0's side), no friendly fire / self target, the kills add up.
 * spectate = the local spectator view's calls every tick once mech 0 is down (pure reads: must not change anything).
 */
function runFfa(seed, n, spectate = false) {
  const sim = ffaSim(seed, { enemies: n - 1 });
  const mechs = sim.mechs;
  const hashes = [];
  const t = { fires: 0, hits: 0, selfHits: 0, selfTarget: 0, decidedTick: -1, winner: -1, winnerOk: false,
    killsOk: false, over: false, watched: 0, watchOk: true };
  let watch = -1;
  for (let i = 0; i < FFA_TICKS && sim.phase === PHASE.PLAYING; i++) {
    sim.step(null);
    for (let e = 0; e < sim.events.count; e++) {
      const ev = sim.events.list[e];
      if (ev.type === EV.FIRE) t.fires++;
      else if (ev.type === EV.HIT_MECH) { t.hits++; if (ev.d === ev.a) t.selfHits++; }
    }
    for (let m = 0; m < mechs.length; m++) if (sim.brains[m]?.target === m) t.selfTarget++;
    if (spectate && !sim.player.alive) {
      if (watch < 0 || !canSpectate(sim, 0, watch)) watch = firstSpectate(sim, 0);
      if (i % ARENA_SIM.hz === 0) watch = stepSpectate(sim, 0, watch, 1);   // the player flips through the mechs
      if (watch >= 0) { t.watched++; if (!mechs[watch].alive || watch === 0) t.watchOk = false; }
    }
    if (sim.winnerTeam >= 0 && t.decidedTick < 0) {
      t.decidedTick = i;
      const w = sim.winnerMech;
      t.winner = w;
      let standing = 0;
      for (const m of mechs) if (m.alive) standing++;
      // last one standing, or (time limit, C20) a standing mech decided on points
      t.timedOut = sim.timedOut;
      t.winnerOk = w >= 0 && w === sim.winnerTeam && mechs[w].alive && (standing === 1 || sim.timedOut)
        && sim.result === (w === 0 ? RESULT.WIN : RESULT.LOSE);
      let kills = 0;
      for (const m of mechs) kills += m.stats.kills;
      t.killsOk = kills === n - standing;   // every wreck was shot by a mech of another "team"
    }
    if (i % HASH_EVERY === 0) hashes.push(sim.stateHash());
  }
  t.over = sim.phase === PHASE.OVER;
  hashes.push(sim.stateHash());
  return { sim, hashes, t };
}

function ffaChecks() {
  const balance = data.balance;
  const def = resolveMatch(balance, 'ffa');
  const lim = modeLimits(balance, 'ffa');
  const big = resolveMatch(balance, 'ffa', { enemies: 20 });
  const small = resolveMatch(balance, 'ffa', { enemies: 0 });
  check(def.ffa && def.teamMatch && def.format === 'ffa' && def.mechs.length === 1 + balance.modes.ffa.enemies
    && def.mechs.every((e, i) => e.team === i && e.spawn === i && e.ai === (i !== 0))
    && big.mechs.length === lim.maxMechs && lim.maxMechs === 8 && small.mechs.length === lim.minMechs
    && !resolveMatch(balance, 'duel').ffa && modeLimits(balance, 'duel').format === 'teams',
  'FFA match: one team per mech, player + bots, clamped to minMechs..maxMechs (data modes.ffa); duel stays teams',
  `default ${def.mechs.length}, max ${big.mechs.length}, min ${small.mechs.length}`);
  const net3 = resolveMatch(balance, 'ffa', { mechs: [{ mech: 'gunner', spawn: 2 }, { spawn: 2, team: 1 }, { mech: 'nope', ai: true }] });
  const tooMany = resolveMatch(balance, 'ffa', { mechs: Array.from({ length: 9 }, () => ({})) });
  check(net3.mechs.length === 3 && net3.mechs[0].mech === 'gunner' && net3.mechs[0].spawn === 2 && net3.mechs[1].spawn === 0
    && net3.mechs[1].team === 1 && net3.mechs[2].team === 2 && net3.mechs[2].ai && balance.mechs[net3.mechs[2].mech]
    && tooMany.mechs.length === def.mechs.length,
  'FFA options.mechs (network): taken (3 mechs), team = index, repeated spawn / unknown mech fixed, over maxMechs -> default roster');

  // spawns: arena.ffaSpawns in match.mechs order, point-symmetric pairs, nobody in sight of another at the start
  const s8 = ffaSim(1, { enemies: 7 }, false, false);
  const fs = data.duel.ffaSpawns;
  const at = s8.mechs.every((m, i) => m.team === i && m.x === fs[i].x && m.z === fs[i].z);
  const sym = fs.length >= 8 && fs.every((p, i) => {
    const q = fs[i ^ 1];
    return q.x === -p.x && q.z === -p.z && Math.abs(angleDiff((p.yawDeg + 180) * Math.PI / 180, q.yawDeg * Math.PI / 180)) < 1e-9;
  });
  const hit = createHit();
  const bad = [];
  for (let i = 0; i < 8; i++) {
    for (let j = 0; j < 8; j++) {
      if (i === j) continue;
      const fov = i < 6 && j < 6 ? FFA_SPAWN_HALF_FOV_FIRST6_DEG : FFA_SPAWN_HALF_FOV_DEG;
      if (spawnSees(s8, fs[i], fs[j], fov, hit)) bad.push(`${i}->${j}`);
    }
  }
  check(at && sym, '8 FFA mechs at arena.ffaSpawns[spawn], own team each; spawns point-symmetric in pairs');
  check(bad.length === 0, `FFA spawns: no mech in sight of another within ±${FFA_SPAWN_HALF_FOV_DEG}° of its view `
    + `(first six: ±${FFA_SPAWN_HALF_FOV_FIRST6_DEG}°)`, bad.join(', '));

  // last mech standing: mech 0 down -> the round goes on (it watches); the last survivor wins
  const r = ffaSim(2, { enemies: 3 }, false, false);
  killBy(r, 0, 1);
  const goesOn = r.result === RESULT.NONE && r.winnerTeam === -1 && r.mechs[1].stats.kills === 1;
  const first = firstSpectate(r, 0);
  const next = stepSpectate(r, 0, first, 1);
  const prev = stepSpectate(r, 0, next, -1);
  killBy(r, 2, 3);
  const goesOn2 = r.result === RESULT.NONE;
  killBy(r, 1, 3);
  check(goesOn && goesOn2 && r.winnerTeam === 3 && r.winnerMech === 3 && r.result === RESULT.LOSE
    && r.mechs[3].stats.kills === 2 && r.mechs[0].killer === 1,
  'FFA: mech 0 down -> goes on; one mech left -> it wins (winnerTeam = winnerMech = its index), result LOSE for mech 0');
  check(first === 1 && next === 2 && prev === 1 && !canSpectate(r, 0, 0) && !canSpectate(r, 0, 1),
    'spectator: first the killer, then the next living mech (wraps, skips wrecks), never itself or a wreck',
    `first ${first}, next ${next}, back ${prev}`);
  const w = ffaSim(3, { enemies: 2 }, false, false);
  killBy(w, 1, 0);
  killBy(w, 2, 0);
  check(w.winnerMech === 0 && w.result === RESULT.WIN && w.player.stats.kills === 2, 'FFA: mech 0 last standing -> WIN');
  // team match: the spectator sees teammates only
  const tm = teamSim(4, 2, false);
  killBy(tm, 0, 2);
  check(firstSpectate(tm, 0) === 1 && stepSpectate(tm, 0, 1, 1) === 1 && !canSpectate(tm, 0, 2),
    'spectator in a team match: only living teammates (not the killer)');

  // threat (C20): a bot of a free-for-all turns on the mech that hit it before a nearer one (rules.ai.threat*)
  if (ARENA_AI.threatMemorySeconds > 0) {
    // the open line x = -50 of the duel arena: mech 2 is 20 m ahead, mech 0 (the shooter) further behind
    const th = ffaSim(5, { enemies: 2 }, false, true);
    const me = th.mechs[1];
    const near = 20;
    const far = (near / ARENA_AI.threatDistanceShare) * 0.75;   // nearer than `near` once weighted
    place(me, LANE_X, 20, 0);
    place(th.mechs[2], LANE_X, 20 - near, 0);
    place(th.mechs[0], LANE_X, 20 + far, 0);
    me.lastHitBy = 0; me.lastHitTick = th.tick;
    th.brains[1].perceive(th);
    const pickedThreat = th.brains[1].target;
    me.lastHitBy = -1;
    th.brains[1].perceive(th);
    check(far > near && pickedThreat === 0 && th.brains[1].target === 2,
      'FFA bot targets the mech that hit it before a nearer one (else the nearest)',
      `with the hit: ${pickedThreat}, without: ${th.brains[1].target}`);
  } else {
    log('     FFA threat check skipped: ARENA_AI.threatMemorySeconds missing (config, docs/notes/c20-multiplayer.md)');
  }

  // round time limit (C20): from the data for team / FFA rounds, none in single player; decided on points
  check(resolveMatch(balance, 'ffa').roundTimeLimit === balance.modes.ffa.roundTimeLimit
    && resolveMatch(balance, 'duel', { mechs: teamRoster(2) }).roundTimeLimit === balance.modes.duel.roundTimeLimit
    && resolveMatch(balance, 'duel').roundTimeLimit === 0 && duelSim(1, { enemies: 1 }, false, false).timeLeft() === -1,
  'time limit: modes.*.roundTimeLimit for FFA / team rounds, none in single player (missions vs. AI)');
  const lb = JSON.parse(JSON.stringify(balance));
  lb.modes.ffa.roundTimeLimit = LIMIT_TEST_SECONDS;
  lb.modes.duel.roundTimeLimit = LIMIT_TEST_SECONDS;
  const limitTicks = LIMIT_TEST_SECONDS * ARENA_SIM.hz;
  const limitSim = (mode, options) => new ArenaSim({ balance: lb, arena: data.duel, match: resolveMatch(lb, mode, options),
    rules, seed: 9 });
  const idle = createCommand();
  const runOut = (s) => {   // steps to the limit; returns the ROUND_END event's c (1 = on time) or -1
    let c = -1;
    for (let i = 0; i < limitTicks && s.result === RESULT.NONE; i++) {
      s.step(idle);
      for (let e = 0; e < s.events.count; e++) if (s.events.list[e].type === EV.ROUND_END) c = s.events.list[e].c;
    }
    return c;
  };
  const partHit = (s, victim, shooter, amount) => {
    const v = s.mechs[victim];
    v.shield = 0;
    damageMech(s, v, partOf(v, 'leftArm'), amount, shooter, s.mechs[shooter].x, s.mechs[shooter].z, v.x, 6, v.z);
  };
  // FFA: most kills among the standing mechs, then damage dealt
  const fk = limitSim('ffa', { enemies: 3 });
  const leftStart = fk.timeLeft();
  killBy(fk, 3, 2);
  partHit(fk, 0, 1, 20);
  partHit(fk, 0, 1, 20);
  const fkC = runOut(fk);
  const fd = limitSim('ffa', { enemies: 3 });
  partHit(fd, 2, 1, 15);
  partHit(fd, 0, 3, 10);
  const fdC = runOut(fd);
  check(Math.abs(leftStart - LIMIT_TEST_SECONDS) < 1e-9 && fk.winnerMech === 2 && fk.timedOut && fkC === 1 && fk.timeLeft() === 0
    && fd.winnerMech === 1 && fd.result === RESULT.LOSE,
  'time limit FFA: the standing mech with most kills wins (tie: more damage dealt), ROUND_END c = 1',
  `kills winner ${fk.winnerMech}, damage winner ${fd.winnerMech}`);
  // teams: more mechs standing, then more HP left
  const ta = limitSim('duel', { mechs: teamRoster(2) });
  killBy(ta, 0, 2);
  runOut(ta);
  const th = limitSim('duel', { mechs: teamRoster(2) });
  partHit(th, 2, 0, 30);
  runOut(th);
  check(ta.winnerTeam === 1 && ta.timedOut && ta.result === RESULT.LOSE && th.winnerTeam === 0 && th.result === RESULT.WIN,
    'time limit teams: more mechs standing wins, tie: more HP left', `alive winner ${ta.winnerTeam}, HP winner ${th.winnerTeam}`);

  // bots only, 4 and 8 mechs: the round ends with one winner, deterministically; watching does not change the state
  for (const n of [4, 8]) {
    const a = runFfa(31, n);
    const b = runFfa(31, n, true);
    const diff = a.hashes.findIndex((h, i) => h !== b.hashes[i]);
    const t = a.t;
    check(t.over && t.winnerOk && t.killsOk, `FFA ${n} bots: the round ends with one winner, every other mech down, kills add up`,
      `winner mech ${t.winner} after ${(t.decidedTick / ARENA_SIM.hz).toFixed(0)} s${t.timedOut ? ' (time limit)' : ''}`);
    check(diff === -1 && a.hashes.length === b.hashes.length, `FFA ${n} bots: same seed -> same hashes, the spectator view changes nothing`,
      diff === -1 ? `final ${a.hashes.at(-1).toString(16)}, watched ${b.t.watched} ticks` : `first difference at sample ${diff}`);
    check(t.fires > 0 && t.hits > 0 && t.selfHits === 0 && t.selfTarget === 0 && b.t.watchOk,
      `FFA ${n} bots fight each other (no self hits / self targets), the spectator watches living mechs only`,
      `fires ${t.fires}, hits ${t.hits}`);
  }
}

/** A targets-mode simulation with a mission goal (block C8: settings.arenaOptions.goal -> match.goalKills) */
const goalSim = (seed, goal) => new ArenaSim({
  balance: data.balance, arena: data.targets,
  match: resolveMatch(data.balance, 'targets', { playerMech: 'gunner', goal }), rules, seed,
});

/**
 * Mech 0 destroys the first living target through the same path a projectile takes (resolveHit on its critical zone).
 * Returns true when a target was hit.
 */
function killTarget(sim, hit) {
  const t = sim.targets.find((x) => x.alive);
  if (!t) return false;
  const zone = t.kind.shape.zones.findIndex((z) => z.critical);
  hit.surface = SURFACE.TARGET; hit.index = t.index; hit.zone = zone; hit.x = t.x; hit.y = 1; hit.z = t.z;
  sim.resolveHit(0, t.zoneHp[zone] + 1, sim.player.x, sim.player.z, hit, true, false);
  return true;
}

/** Scripted fire at the nearest living target (gunner, both arms) - a real projectile run for the determinism check */
function goalRun(seed, kills, ticks) {
  const sim = goalSim(seed, { kills });
  const cmd = createCommand();
  const hashes = [];
  let decidedAt = -1;
  for (let i = 0; i < ticks; i++) {
    const p = sim.player;
    let best = null, bestD = Infinity;
    for (const t of sim.targets) {
      const d = Math.hypot(t.x - p.x, t.z - p.z);
      if (t.alive && d < bestD) { best = t; bestD = d; }
    }
    if (best) cmd.aimYaw = Math.atan2(-(best.x - p.x), -(best.z - p.z));
    cmd.aimPitch = -0.05;
    cmd.fireLeft = cmd.fireRight = !!best;
    sim.step(cmd);
    if (decidedAt < 0 && sim.result !== RESULT.NONE) decidedAt = i;
    if (i % HASH_EVERY === 0) hashes.push(sim.stateHash());
    if (sim.phase === PHASE.OVER) break;
  }
  hashes.push(sim.stateHash());
  return { sim, hashes, decidedAt };
}

/** Block C8: a mission goal (kills) ends the round with a win; free targets play never ends */
function goalChecks() {
  const b = data.balance;
  const g = (goal) => resolveMatch(b, 'targets', { goal }).goalKills;
  check(g({ kills: 6 }) === 6 && g(undefined) === 0 && g({ kills: 0 }) === 0 && g({ kills: -2 }) === 0
    && g({ kills: 2.5 }) === 0 && g({ kills: '5' }) === 0 && g({ kills: 1e6 }) === 1000,
  'mission goal: options.goal.kills validated (positive integer, capped), none = 0');

  const GOAL = 3;
  const s = goalSim(4, { kills: GOAL });
  const hit = createHit();
  for (let i = 0; i < GOAL - 1; i++) killTarget(s, hit);
  const before = s.result === RESULT.NONE && s.player.stats.targetsDestroyed === GOAL - 1;
  s.step(createCommand());   // a tick between (events cleared)
  killTarget(s, hit);
  let roundEnd = null;
  for (let e = 0; e < s.events.count; e++) if (s.events.list[e].type === EV.ROUND_END) roundEnd = s.events.list[e];
  check(before && s.result === RESULT.WIN && s.winnerTeam === s.player.team && roundEnd
    && roundEnd.a === RESULT.WIN && roundEnd.b === s.player.team && s.phase === PHASE.PLAYING,
  `mission goal: kill ${GOAL} of ${GOAL} -> win decided (ROUND_END, winnerTeam), not before`,
  `targets ${s.player.stats.targetsDestroyed}, result ${s.result}`);
  killTarget(s, hit);   // shots still landing during roundEndDelay keep the score
  const delayTicks = Math.ceil(s.match.roundEndDelay * ARENA_SIM.hz) + 1;
  for (let i = 0; i < delayTicks; i++) s.step(createCommand());
  check(s.player.stats.targetsDestroyed === GOAL && s.phase === PHASE.OVER && s.result === RESULT.WIN,
    'mission goal: kills frozen after the decision, round over after roundEndDelay', `${delayTicks} ticks`);
  // block C15: destroyed targets are not mech kills (stats.kills = enemy mechs only)
  check(s.player.stats.kills === 0 && s.player.stats.partsDestroyed === 0,
    'C15: targets count in targetsDestroyed, not in kills / partsDestroyed',
    `kills ${s.player.stats.kills}, targets ${s.player.stats.targetsDestroyed}`);

  const free = goalSim(4, undefined);
  for (let i = 0; i < 12; i++) {
    killTarget(free, hit);
    free.step(createCommand());
    for (const t of free.targets) t.respawnTimer = Math.min(t.respawnTimer, 0);   // respawn at once
  }
  check(free.match.goalKills === 0 && free.player.stats.targetsDestroyed >= 6 && free.result === RESULT.NONE
    && free.phase === PHASE.PLAYING, 'free targets play (no goal) never ends', `targets ${free.player.stats.targetsDestroyed}`);

  // real fire with a goal: same seed + commands -> same hashes, the goal ends the run
  const GOAL_TICKS = 3600;
  const ra = goalRun(21, 2, GOAL_TICKS);
  const rb = goalRun(21, 2, GOAL_TICKS);
  const diff = ra.hashes.length === rb.hashes.length ? ra.hashes.findIndex((h, i) => h !== rb.hashes[i]) : 0;
  check(diff === -1 && ra.decidedAt === rb.decidedAt, 'mission goal determinism: same seed -> same hashes and decision tick',
    diff === -1 ? `decided at tick ${ra.decidedAt}` : `first difference at sample ${diff}`);
  check(ra.sim.result === RESULT.WIN && ra.sim.phase === PHASE.OVER,
    'mission goal by real fire: gunner destroys 2 targets -> win, round over',
    `result ${ra.sim.result}, targets ${ra.sim.player.stats.targetsDestroyed}, decided at tick ${ra.decidedAt}`);

  // aim assist (client side, C8 addendum) also locks onto targets: the nearest dummies are ~14° / 17° off the crosshair
  const assistOn = (level) => {
    const as = goalSim(4, undefined);
    const aa = new AimAssist(AIM_ASSIST);
    aa.setLevel(level);
    const ctl = { legYaw: as.player.legYaw, torsoYaw: as.player.legYaw, pitch: 0, desiredYaw: as.player.legYaw, desiredPitch: 0 };
    for (let i = 0; i < 10; i++) aa.update(as, ctl, 1 / ARENA_SIM.hz, 0, 0);
    return { aa, ctl, yaw0: as.player.legYaw };
  };
  const hi = assistOn('high'), lo = assistOn('low'), off = assistOn('off');
  check(hi.aa.target >= 0 && !hi.aa.targetIsMech && Math.abs(angleDiff(hi.yaw0, hi.ctl.desiredYaw)) > 0.02 && hi.aa.turn === 0
    && lo.aa.target === -1 && off.aa.target === -1 && off.ctl.desiredYaw === off.yaw0,
  'aim assist: high pulls the aim onto a target in its cone (no leg turn under 45°), low / off do not reach it (~14°)',
  `high: target ${hi.aa.target}, aim moved ${(angleDiff(hi.yaw0, hi.ctl.desiredYaw) * 180 / Math.PI).toFixed(1)}°`);
}

// ------------------------------------------------------------------ block C23: breaking away from the aim assist

// medium level on the open duel lane: one enemy distance m ahead, the crosshair offDeg beside it, the controller
// following the aim target at once
const ASSIST_TEST = Object.freeze({ distance: 60, offDeg: 5, holdFrames: 15, towardFrames: 6, towardDegPerSec: 4,
  awayFrames: 12, awayDegPerSec: 10, coolFrames: 18, returnFrames: 12, marginDeg: 0.5, eps: 1e-9 });

function aimAssistBreakChecks() {
  const T = ASSIST_TEST;
  const { s: sim, p } = laneDuel(23, T.distance);
  const dt = 1 / ARENA_SIM.hz, D = Math.PI / 180;
  const y0 = p.legYaw;
  const target = 1;   // the enemy mech
  const probe = new AimAssist(AIM_ASSIST);
  probe.aim(sim, p, AIM_KIND.MECH, target);   // C25 signature: aim(sim, p, kind, index)
  probe.bearing(sim, p);
  const ty = probe.yaw, tp = probe.pitchTo;
  const awayErr = T.offDeg + T.awayDegPerSec * T.awayFrames * dt;   // where the drag away ends
  const side = 1;     // + = the crosshair left of the enemy; dragging away = further left
  /** Frames with a constant manual aim (deg/s, + = away from the target); continues aa / ctl when given */
  const run = (degPerSec, frames, prev = null) => {
    const aa = prev?.aa ?? new AimAssist(AIM_ASSIST);
    if (!prev) aa.setLevel('medium');
    const yaw = wrapAngle(ty + side * T.offDeg * D);
    const ctl = prev?.ctl ?? { legYaw: y0, torsoYaw: yaw, pitch: tp, desiredYaw: yaw, desiredPitch: tp };
    let pulled = false, held = 0;
    for (let f = 0; f < frames; f++) {
      const m = side * degPerSec * D * dt;
      ctl.desiredYaw = wrapAngle(ctl.desiredYaw + m);
      const before = ctl.desiredYaw;
      aa.update(sim, ctl, dt, m, 0);
      if (Math.abs(angleDiff(before, ctl.desiredYaw)) > T.eps) pulled = true;
      ctl.torsoYaw = ctl.desiredYaw;
      ctl.pitch = ctl.desiredPitch;
      if (aa.target === target && aa.targetIsMech) held++;
    }
    return { aa, ctl, pulled, held, err: Math.abs(angleDiff(ctl.desiredYaw, ty)) / D };
  };
  const hold = run(0, T.holdFrames);
  check(hold.pulled && hold.held === T.holdFrames && hold.err < T.offDeg / 2,
    'aim assist C23: holding near a target - the pull works as before (medium)', `error ${T.offDeg}° -> ${hold.err.toFixed(2)}°`);
  const toward = run(-T.towardDegPerSec, T.towardFrames);
  const manualOnly = T.offDeg - T.towardDegPerSec * T.towardFrames * dt;
  check(toward.pulled && toward.err < manualOnly - T.marginDeg,
    'aim assist C23: aiming towards the target - the pull helps', `error ${toward.err.toFixed(2)}° (own aim alone ${manualOnly.toFixed(2)}°)`);
  const away = run(T.awayDegPerSec, T.awayFrames);
  check(!away.pulled && Math.abs(away.err - awayErr) < 1e-6 && away.aa.target === -1,
    'aim assist C23: dragging away (10°/s, under the 150°/s override) - no pull, the target is let go',
    `error ${away.err.toFixed(3)}° (own aim ${awayErr.toFixed(3)}°), held ${away.held} frames, target ${away.aa.target}`);
  const cool = run(0, T.coolFrames, away);
  check(!cool.pulled && cool.aa.target === -1 && Math.abs(cool.err - awayErr) < 1e-6,
    'aim assist C23: a target let go does not snap back while the player holds still (release time)',
    `after ${(T.coolFrames * dt).toFixed(2)} s: target ${cool.aa.target}, error ${cool.err.toFixed(3)}°`);
  const back = run(0, T.returnFrames, cool);
  check(back.aa.target === target && back.aa.targetIsMech && back.pulled && back.err < awayErr,
    'aim assist C23: after the release time the target inside the cone is taken again', `error ${back.err.toFixed(2)}°`);
}

// ------------------------------------------------------------------ block C8: difficulty and parts

/** A simulation on a balance with extra mech entries (workshop-like data); brains = AI enemies */
function patchedSim(extraMechs, mode, options, seed, brains = false) {
  const balance = { ...data.balance, mechs: { ...data.balance.mechs, ...extraMechs } };
  return new ArenaSim({
    balance, arena: mode === 'duel' ? data.duel : data.targets, match: resolveMatch(balance, mode, options), rules, seed,
    createBrain: brains ? createBrain : null,
  });
}

/** Heat lost by the player in 1 s standing still from 80 heat */
function heatDrop(coolingFactor) {
  const s = patchedSim({ c8cool: { ...data.balance.mechs.standard, coolingFactor } }, 'targets',
    { playerMech: 'c8cool' }, 3);
  const idle = createCommand();
  idle.aimYaw = s.player.legYaw;
  s.player.heat = 80;
  for (let i = 0; i < ARENA_SIM.hz; i++) s.step(idle);
  return 80 - s.player.heat;
}

/**
 * Easy vs. hard AI on the open lane: the enemy mech `dist` m ahead of an idle player for `seconds`, over a few seeds.
 * Returns shots and body hits of the AI (its own stats: shield-absorbed hits count too), missiles fired (lock weapons),
 * ticks locked on the player, the first lock press (s, summed), the mean reactor shift of the AI and the damage per
 * second it dealt. Rates are per second of play: a hard AI ends its runs sooner (the idle player goes down).
 */
function aiSkill(difficulty, enemyMech, seeds = [31, 32, 33], seconds = 25, dist = 70) {
  const r = { shots: 0, hits: 0, missiles: 0, lockedTicks: 0, firstLock: 0, energyShift: 0, ticks: 0, damage: 0, seconds: 0 };
  for (const seed of seeds) {
    const s = duelSim(seed, { enemies: 1, enemyMechs: [enemyMech], difficulty });
    const p = s.player, e = s.mechs[1];
    place(p, LANE_X, LANE_Z, 0);
    place(e, LANE_X, LANE_Z - dist, Math.PI);
    for (const b of s.brains) b?.reset(s);
    const idle = createCommand();
    let first = -1, i = 0;
    for (; i < seconds * ARENA_SIM.hz && s.phase === PHASE.PLAYING && s.result === RESULT.NONE; i++) {
      s.step(idle);
      for (let k = 0; k < s.events.count; k++) {
        const x = s.events.list[k];
        if (x.type === EV.FIRE && x.b === 1 && e.arms[x.a]?.weapon.lockTime > 0) r.missiles++;
      }
      if (first < 0 && s.commands[1].lockTarget === true) first = i;
      if (e.lockState === LOCK.LOCKED && e.lockTarget === 0) r.lockedTicks++;
      r.energyShift += Math.abs(e.energy.weapons - 1 / 3) + Math.abs(e.energy.shield - 1 / 3) + Math.abs(e.energy.move - 1 / 3);
      r.ticks++;
    }
    r.firstLock += (first < 0 ? i : first) / ARENA_SIM.hz;   // never pressed = the whole run
    r.shots += e.stats.shots;
    r.hits += e.stats.hits;
    r.damage += s.stats.damageTaken;
    r.seconds += s.roundSeconds();
  }
  r.accuracy = r.shots > 0 ? r.hits / r.shots : 0;
  r.dps = r.seconds > 0 ? r.damage / r.seconds : 0;
  r.missilesPerMin = r.seconds > 0 ? (r.missiles / r.seconds) * 60 : 0;
  r.lockedShare = r.ticks > 0 ? r.lockedTicks / r.ticks : 0;
  r.energyShift /= Math.max(1, r.ticks);
  return r;
}

function difficultyPartsChecks() {
  // torso cooling (workshop coolingFactor) multiplies the heat dissipation
  const base = heatDrop(1), cool = heatDrop(1.5), hot = heatDrop(0.8), bad = heatDrop(-2);
  check(Math.abs(cool / base - 1.5) < 1e-6 && Math.abs(hot / base - 0.8) < 1e-6 && Math.abs(bad - base) < 1e-9,
    'torso cooling: coolingFactor x heat dissipation (invalid = 1)',
    `1 s from 80 heat: x1 ${base.toFixed(2)}, x1.5 ${cool.toFixed(2)}, x0.8 ${hot.toFixed(2)}`);

  // arm shield: the left shield arm takes its share of frontal hits on the core, nothing from behind / the far side
  const shielded = { ...data.balance.mechs.standard, armShields: [{ hp: 100, absorb: 0.5 }, null] };
  const s = patchedSim({ c8shield: shielded }, 'duel', { enemies: 1, enemyMechs: ['c8shield'] }, 5);
  const p = s.player, e = s.mechs[1];
  place(p, LANE_X, LANE_Z, 0);
  place(e, LANE_X, LANE_Z - 50, Math.PI);   // faces +Z: the player is straight ahead of it
  s.events.clear();   // no step: the brainless enemy would start turning its torso to its default aim
  const core = e.def.corePart, leg = e.def.legParts[0];
  const hitFrom = (sx, sz, part, amount) => {
    e.shield = 0;
    const before = e.partHp[part], shieldBefore = e.armShieldHp[0];
    damageMech(s, e, part, amount, 0, sx, sz, e.x, e.def.parts[part].cy, e.z);
    let ev = 0;
    for (let k = 0; k < s.events.count; k++) if (s.events.list[k].type === EV.ARM_SHIELD_HIT && s.events.list[k].b === 1) ev++;
    return { part: before - e.partHp[part], shield: shieldBefore - e.armShieldHp[0], ev };
  };
  const front = hitFrom(p.x, p.z, core, 40);
  const behind = hitFrom(e.x, e.z - 50, core, 40);   // source behind it (-Z side)
  const farSide = hitFrom(e.x - 50, e.z, core, 40);   // its right side (it faces +Z, so -X is its right)
  const legHit = hitFrom(p.x, p.z, leg, 20);
  const hash0 = s.stateHash();
  check(Math.abs(front.part - 20) < 1e-9 && Math.abs(front.shield - 20) < 1e-9 && front.ev === 1
    && Math.abs(behind.part - 40) < 1e-9 && behind.shield === 0 && Math.abs(farSide.part - 40) < 1e-9 && farSide.shield === 0
    && Math.abs(legHit.part - 20) < 1e-9 && legHit.shield === 0,
  'arm shield: a frontal core hit loses absorb x damage into the shield, none from behind / the far side / on the legs',
  `front ${front.part}/${front.shield}, behind ${behind.part}/${behind.shield}, side ${farSide.part}/${farSide.shield}`);
  let broken = 0;
  e.shield = 0;
  damageMech(s, e, core, 170, 0, p.x, p.z, e.x, e.def.aimY, e.z);   // 80 HP left: takes 80 of 85 and breaks, core 90
  for (let k = 0; k < s.events.count; k++) if (s.events.list[k].type === EV.ARM_SHIELD_BROKEN) broken++;
  const after = hitFrom(p.x, p.z, core, 10);
  check(e.armShieldHp[0] === 0 && broken === 1 && Math.abs(after.part - 10) < 1e-9 && s.stateHash() !== hash0,
    'arm shield: breaks at 0 HP (event), later hits pass in full; its HP is part of stateHash');
  s.reset(5);
  check(e.armShieldHp[0] === 100 && e.armShieldHp[1] === 0, 'arm shield: a new round restores its HP');

  // easy vs. hard AI: worse accuracy and damage, rarer lock presses, less reactor use
  const easy = aiSkill('easy', 'gunner'), hard = aiSkill('hard', 'gunner');
  log(`     AI gunner at 70 m, 3 x 25 s: easy ${easy.hits}/${easy.shots} hits (${(easy.accuracy * 100).toFixed(0)} %, `
    + `${easy.dps.toFixed(1)} dmg/s), hard ${hard.hits}/${hard.shots} (${(hard.accuracy * 100).toFixed(0)} %, ${hard.dps.toFixed(1)} dmg/s)`);
  check(easy.accuracy < hard.accuracy * 0.8 && easy.dps < hard.dps * 0.6,
    'AI easy vs. hard: clearly worse accuracy and damage per second',
    `accuracy ${(easy.accuracy * 100).toFixed(0)} % vs ${(hard.accuracy * 100).toFixed(0)} %, dps ${easy.dps.toFixed(1)} vs ${hard.dps.toFixed(1)}`);
  const easyM = aiSkill('easy', 'standard'), hardM = aiSkill('hard', 'standard');
  // (a held lock is no threat by itself and the hard runs are shorter: compare missiles fired per minute of play)
  log(`     AI standard (missiles) at 70 m, 3 x 25 s: easy ${easyM.missiles} missiles in ${easyM.seconds.toFixed(0)} s, `
    + `locked ${(easyM.lockedShare * 100).toFixed(0)} % of the time; hard ${hardM.missiles} in ${hardM.seconds.toFixed(0)} s, `
    + `locked ${(hardM.lockedShare * 100).toFixed(0)} %`);
  check(easyM.firstLock > hardM.firstLock && easyM.missilesPerMin < hardM.missilesPerMin * 0.5 && easy.energyShift < hard.energyShift,
    'AI easy vs. hard: later first lock, under half the missiles per minute, smaller reactor shifts',
    `first lock press ${easyM.firstLock.toFixed(1)} s vs ${hardM.firstLock.toFixed(1)} s (3 runs), missiles/min `
    + `${easyM.missilesPerMin.toFixed(1)} vs ${hardM.missilesPerMin.toFixed(1)}, reactor shift ${easy.energyShift.toFixed(3)} vs ${hard.energyShift.toFixed(3)}`);
  const hd1 = aiSkill('easy', 'gunner', [31], 10), hd2 = aiSkill('easy', 'gunner', [31], 10);
  check(hd1.shots === hd2.shots && hd1.hits === hd2.hits && hd1.energyShift === hd2.energyShift,
    'AI easy: same seed -> same run');
}

// ------------------------------------------------------------------------------------------------ block C24: Defense

const DEF_HASH_EVERY = 30;
const DEF_DET_MAX_TICKS = 40000;     // determinism run: at most this many ticks to get past wave 12
const DEF_DET_WAVES = 12;
const DEF_DET_PER_MECH = 0.3;        // ... with the wave growth per extra mech of C24 (C36 data: 1 = x defenders)
const DEF_NATURAL_TICKS = ARENA_SIM.hz * 2400;   // real data with 4 bots until the building falls: at most 40 min
const DEF_BOSS_TICKS = ARENA_SIM.hz * 300;   // 4 bots against the wave-10 boss and its x4 escort: at most 5 min (C36 QA: boss HP 2400)
const DEF_SOLO_WAVE = 5;                     // 1 bot on medium must get at least this far ...
const DEF_SOLO_TICKS = ARENA_SIM.hz * 2400;  // ... within 40 min (run until the building falls)
// C36 QA: wave when the building falls on the old arena, x defenders rule (verify-c31: 1 bot 6-8; 4 bots per head alike)
// C117: weak spots on the clean heads (data/defense.json weakSpots) - the solo bot now holds to wave 9 (was 8, at the
// top of the range; docs/notes/verify-c117.md)
const DEF_OLD_WAVE_TARGET = Object.freeze({ 1: [DEF_SOLO_WAVE, 9], 4: [6, 10] });
const DEF_HUGE_HP = 1e9;             // isolated checks: the building never falls ...
const DEF_NEVER = 1e6;               // ... and the first wave never starts by itself

/** balance + data/defense.json (patch(copy) may change the copy and return it) */
function defenseBalance(patch = null, balancePatch = null) {
  const def = JSON.parse(JSON.stringify(data.defense));
  const b = balancePatch ? balancePatch(JSON.parse(JSON.stringify(data.balance))) : data.balance;
  return { ...b, defense: patch ? patch(def) : def };
}

/**
 * A Defense simulation: allies bot allies, auto = mech 0 is a bot too, brains = false: every mech stands idle;
 * arena = layout (default the old ring arena data/arenas/defense.json; C36 forefieldSim passes forefield.json)
 */
function defenseSim(seed, { allies = 3, auto = true, brains = true, patch = null, balancePatch = null, arena = null,
  matchSeed = undefined } = {}) {   // [C85 QA fix] matchSeed as duelSim
  const b = defenseBalance(patch, balancePatch);
  return new ArenaSim({ balance: b, arena: arena ?? data.defenseArena, match: resolveMatch(b, 'defense', { allies }), rules, seed,
    createBrain: brains ? createBrain : null, autoPlayer: auto, matchSeed });
}

/** Patch for isolated checks: the building cannot fall, no wave starts by itself */
const isolated = (d) => { d.core.hp = DEF_HUGE_HP; d.waves.firstBreak = DEF_NEVER; return d; };
/** C104: boss waves checked for the boss rotation and the repeat looks (3 boss types: 10-30 first pass, 40-60 2nd, 70+ 3rd+) */
const C104_BOSS_WAVES = Object.freeze([10, 20, 30, 40, 50, 60, 70, 100]);

/** Follows the flow field from (x, z) in 0.5 m steps with a body of radius r; steps to the building, -1 = never */
function traceFlow(sim, x, z, r) {
  const def = sim.world.defense;
  const obs = sim.world.arena.obstacles;
  const dir = { x: 0, z: 0 };
  const body = { x, z };
  const STEP = 0.5, MAX = 2000, NEAR = 1.5;
  for (let i = 0; i < MAX; i++) {
    if (distToBox(body.x, body.z, def.core) <= r + NEAR) return i;
    flowDirection(def.flow, body.x, body.z, dir);
    body.x += dir.x * STEP; body.z += dir.z * STEP;
    for (let k = 0; k < obs.length; k++) pushCircleOutOfRect(body, r, obs[k].minX, obs[k].minZ, obs[k].maxX, obs[k].maxZ);
  }
  return -1;
}

/** Steps until an event matches (or max ticks); returns { tick, ev copy } or null */
function stepUntilEvent(sim, cmd, max, match) {
  for (let i = 0; i < max; i++) {
    sim.step(cmd);
    for (let k = 0; k < sim.events.count; k++) {
      const e = sim.events.list[k];
      if (match(e)) return { tick: sim.tick, a: e.a, b: e.b, c: e.c, d: e.d, f: e.f, u: e.u, v: e.v };
    }
  }
  return null;
}

/**
 * A monster attack on mech 0 standing at (0, 80) facing -Z from in front (side -1) or behind (side 1), half its attack
 * range inside its reach (the sizes come from the data, block C31): what reached it
 */
function monsterStrike(typeId, side, shield) {
  const s = defenseSim(41, {
    brains: false, auto: false, patch: isolated,
    balancePatch: shield ? (b) => { b.mechs.standard.armShields = [{ hp: 200, absorb: 0.5 }, null]; return b; } : null,
  });
  const p = s.player;
  place(p, 0, 80, 0);
  const def = s.world.defense;
  const type = def.typeIndex[typeId];
  const ty = def.types[type];
  const dz = side * (s.rules.mech.radius + ty.radius + ty.attack.range / 2);
  spawnMonster(s, type, 0, 0, 80 + dz, dz < 0 ? Math.PI : 0, -1);
  const hp0 = p.hp, sh0 = p.shield, arm0 = p.armShieldHp[0];
  let windup = -1, strike = -1, early = 0, blocked = null, hit = false;
  for (let i = 0; i < 150 && strike < 0; i++) {
    s.step(null);
    for (let k = 0; k < s.events.count; k++) {
      const e = s.events.list[k];
      if (e.type === EV.MONSTER_WINDUP && windup < 0) windup = s.tick;
      if (e.type === EV.MONSTER_ATTACK && strike < 0) strike = s.tick;
      if ((e.type === EV.SHIELD_HIT && e.b === 0) || (e.type === EV.HIT_MECH && e.a === 0)) hit = true;
      if (e.type === EV.MONSTER_BLOCKED && e.a === 0) blocked = { mount: e.b, drained: e.c };
    }
    if (strike < 0 && (p.hp !== hp0 || p.shield !== sh0)) early++;
  }
  return { s, p, windup, strike, early, blocked, hit, partsWhole: p.hp === hp0, shieldSame: p.shield === sh0,
    armDrained: arm0 - p.armShieldHp[0], windupTicks: Math.floor(def.types[type].attack.windup * s.hz) };
}

function defenseChecks() {
  const b = defenseBalance();
  // match / limits
  const m4 = resolveMatch(b, 'defense');
  const lim = modeLimits(b, 'defense');
  check(m4.coop && !m4.teamMatch && !m4.ffa && m4.mechs.length === 4 && m4.mechs.every((e) => e.team === 0)
    && m4.roundTimeLimit === 0 && m4.allies === 3 && lim.coop && lim.minMechs === 1 && lim.maxMechs === 4,
  'defense: co-op match (4 mechs, all team 0, no time limit), limits 1..4');
  const m1 = resolveMatch(b, 'defense', { allies: 0 });
  const mo = resolveMatch(b, 'defense', { mechs: [{ mech: 'gunner', spawn: 1 }, { ai: true }] });
  check(m1.mechs.length === 1 && mo.mechs.length === 2 && mo.mechs.every((e) => e.team === 0) && mo.mechs[0].mech === 'gunner',
    'defense: allies 0 = solo; options.mechs (team ignored) works');

  // wave counts follow the data
  const s0 = defenseSim(1, { brains: false, auto: false, patch: isolated });
  const def = s0.world.defense;
  const w = def.waves;
  let countsOk = true, grows = true, prev = 0;
  for (let wave = 1; wave <= 25; wave++) {
    const n = waveMonsterCount(def, wave, 4);
    if (n !== Math.round(Math.round(w.first + w.perWave * (wave - 1)) * (1 + w.perExtraMech * 3))) countsOk = false;   // C36
    if (n < prev) grows = false;
    prev = n;
  }
  check(countsOk && grows && waveMonsterCount(def, 1, 1) === w.first, 'defense: wave sizes follow data/defense.json and grow',
    `wave 1 / 10 / 20 with 4 mechs: ${waveMonsterCount(def, 1, 4)} / ${waveMonsterCount(def, 10, 4)} / ${waveMonsterCount(def, 20, 4)}`);
  check(waveBossCount(def, 10) === def.boss.count && waveBossCount(def, 20) === def.boss.count && waveBossCount(def, 9) === 0
    && waveBossCount(def, 11) === 0, 'defense: bosses in waves 10 and 20 only');
  startWave(s0, 3);
  const ws = stepUntilEvent(s0, null, 1, () => false);
  check(ws === null && s0.defense.waveTotal === waveEscortCount(def, 3, 4) && s0.defense.wave === 3
    && s0.defense.phase === DEFENSE_PHASE.ACTIVE, 'defense: startWave queues the wave in the portals', `${s0.defense.waveTotal} monsters`);

  // the flow field leads from every portal to the building (a common monster and the boss)
  const bossType = def.types[def.boss.types[0]];
  const thrall = def.types[def.typeIndex.thrall];
  const steps = def.portals.map((pt) => [traceFlow(s0, pt.x, pt.z, thrall.radius), traceFlow(s0, pt.x, pt.z, bossType.radius)]);
  check(steps.every(([a, c]) => a >= 0 && c >= 0), 'defense: flow field reaches the building from every portal',
    steps.map(([a, c]) => `${a}/${c}`).join(', ') + ' half-metre steps (thrall / boss)');
  // ... and real monsters walk it: one thrall per portal, the mechs parked in a corner, every one hits the building
  const sw = defenseSim(2, { brains: false, auto: false, patch: isolated });
  const park = [[120, 120], [112, 120], [120, 112], [112, 112]];
  sw.mechs.forEach((mm, i) => place(mm, park[i][0], park[i][1], 0));
  const dw = sw.world.defense;
  dw.portals.forEach((pt, i) => spawnMonster(sw, dw.typeIndex.thrall, 0, pt.x, pt.z, pt.yaw, i));
  const hitters = new Set();
  stepEvents(sw, null, 60 * sw.hz, (e) => { if (e.type === EV.CORE_HIT && e.b >= 0) hitters.add(e.b); }, () => hitters.size === dw.portals.length);
  check(hitters.size === dw.portals.length, 'defense: a monster from each portal reaches and hits the building',
    `${hitters.size}/${dw.portals.length}, building ${sw.core.hp.toFixed(0)} HP`);

  // maxAlive holds (a huge wave, idle mechs)
  const sc = defenseSim(3, { brains: false, auto: false, patch: (d) => { isolated(d); d.waves.first = 200; return d; } });
  startWave(sc, 1);
  let maxActive = 0, maxAlive = 0, waited = false;
  for (let i = 0; i < 40 * sc.hz; i++) {
    sc.step(null);
    maxActive = Math.max(maxActive, sc.monsters.active);
    maxAlive = Math.max(maxAlive, sc.defense.alive);
    if (sc.defense.alive >= sc.world.defense.waves.maxAlive && sc.defense.toSpawn > 0) waited = true;
  }
  const cap = sc.world.defense.waves.maxAlive;
  check(maxActive <= cap && maxAlive === cap && waited && countAlive(sc.monsters) === sc.defense.alive,
    'defense: maxAlive caps the living monsters, the rest waits in the portals', `max ${maxAlive} alive / ${maxActive} slots of ${cap}`);

  // bosses in waves 10 and 20 (the later one stronger)
  const sb = defenseSim(4, { brains: false, auto: false, patch: isolated });
  startWave(sb, 10);
  const b10 = stepUntilEvent(sb, null, 60, (e) => e.type === EV.BOSS_SPAWN);
  const hp10 = b10 ? sb.monsters.list[b10.a].maxHp : 0;
  startWave(sb, 20);
  const b20 = stepUntilEvent(sb, null, 60, (e) => e.type === EV.BOSS_SPAWN);
  const hp20 = b20 ? sb.monsters.list[b20.a].maxHp : 0;
  startWave(sb, 9);
  check(b10 && b20 && sb.monsters.list[b20.a].boss && hp20 > hp10 && b10.c === 10 && b20.c === 20 && sb.defense.waveBosses === 0,
    'defense: a boss comes in waves 10 and 20 (stronger later), none in wave 9', `boss HP ${hp10.toFixed(0)} / ${hp20.toFixed(0)}`);

  // [C104] boss rotation (boss.types): wave 10 Warden, 20 Overseer, 30 Colossus, from wave 40 the same again in a
  // boss-only look (boss.repeatTiers: the 2nd pass the first entry, the 3rd and later passes the last one)
  const bossOf = (wave) => {
    const sv = defenseSim(`c104-boss-${wave}`, { brains: false, auto: false, patch: isolated });
    startWave(sv, wave);
    const e = stepUntilEvent(sv, null, 60, (ev) => ev.type === EV.BOSS_SPAWN);
    const m = e ? sv.monsters.list[e.a] : null;
    const dv = sv.world.defense;
    return m ? { wave, id: dv.types[m.type].id, view: dv.tiers[m.tier].view, bossOnly: dv.tiers[m.tier].bossOnly, hp: m.maxHp }
      : { wave, id: '-', view: '-', bossOnly: false, hp: 0 };
  };
  const rot = C104_BOSS_WAVES.map(bossOf);
  const rotOf = (wave) => rot.find((r) => r.wave === wave);
  const rotText = rot.map((r) => `${r.wave}: ${r.id} ${r.view} ${r.hp.toFixed(0)} HP`).join(', ');
  check(rotOf(10).id === 'tyrant_warden' && rotOf(20).id === 'tyrant_overseer' && rotOf(30).id === 'tyrant_colossus'
    && rotOf(40).id === 'tyrant_warden' && rotOf(50).id === 'tyrant_overseer' && rotOf(60).id === 'tyrant_colossus'
    && rotOf(70).id === 'tyrant_warden',
  'C104: bosses rotate Warden (wave 10) / Overseer (20) / Colossus (30), from wave 40 again', rotText);
  const rv = def.boss.repeatTiers.map((ti) => def.tiers[ti].view);
  check(rv.length >= 2 && rot.every((r) => (r.wave < 40 ? !r.bossOnly : r.bossOnly))
    && rotOf(40).view === rv[0] && rotOf(50).view === rv[0] && rotOf(60).view === rv[0]
    && rotOf(70).view === rv[rv.length - 1] && rotOf(100).view === rv[rv.length - 1]
    && rotOf(40).view !== rotOf(10).view && rotOf(40).hp > rotOf(10).hp && rotOf(30).hp > rotOf(20).hp,
  'C104: a repeated boss has a boss-only look (2nd pass the first repeatTiers entry, later the last), stronger each time',
  `repeatTiers ${rv.join(' / ')}; ${rotText}`);
  // boss-only tiers are never picked for a common monster (wave 80: every tier unlocked by fromWave)
  const sbt = defenseSim('c104-tiers', { brains: false, auto: false, patch: isolated });
  startWave(sbt, 80);
  let normalSpawns = 0, normalBossOnly = 0;
  stepEvents(sbt, null, 30 * sbt.hz, (e) => {
    if (e.type === EV.MONSTER_SPAWN && e.v !== 1) { normalSpawns++; if (sbt.world.defense.tiers[e.c].bossOnly) normalBossOnly++; }
  });
  check(normalSpawns > 0 && normalBossOnly === 0 && def.tiers.some((tr) => tr.bossOnly),
    'C104: common monsters never get a boss-only tier', `wave 80: ${normalSpawns} spawned, ${normalBossOnly} boss-only`);
  check(def.boss.repeatTiers.every((ti) => def.tiers[ti].bossOnly), 'C104: boss.repeatTiers name boss-only tiers',
    def.boss.repeatTiers.map((ti) => def.tiers[ti].view).join(' / '));
  // C104 review: the snapshot carries type + tier in one byte (type low monsterTypeBits bits, tier the rest) and the
  // kill stats per type / tier are capped by NET_SESSION - more types / tiers would be cut without a sign
  const typeCap = Math.min(NET_SESSION.maxMonsterTypes, 1 << NET_QUANT.monsterTypeBits);
  const tierCap = Math.min(NET_SESSION.maxMonsterTiers, 1 << (8 - NET_QUANT.monsterTypeBits));
  check(def.types.length <= typeCap && def.tiers.length <= tierCap, 'defense: monster types / tiers fit the snapshot and the kill stats',
    `${def.types.length} types (max ${typeCap}), ${def.tiers.length} tiers (max ${tierCap})`);

  // damage only after the wind-up
  const st = monsterStrike('thrall', -1, false);
  check(st.windup > 0 && st.strike > 0 && st.strike - st.windup >= st.windupTicks && st.early === 0 && st.hit,
    'defense: a monster strike lands only after its wind-up', `wind-up ${st.windup}, strike ${st.strike} (>= ${st.windupTicks} ticks later)`);
  // arm shield: blocks 100 % from the front (no drain for common monsters), not from behind; a boss drains it
  const sf = monsterStrike('thrall', -1, true);
  check(sf.blocked && sf.blocked.mount === 0 && sf.partsWhole && sf.shieldSame && sf.armDrained === 0 && !sf.hit,
    'defense: arm shield blocks a monster strike from the front completely (shield keeps its HP)');
  const sbk = monsterStrike('thrall', 1, true);
  check(!sbk.blocked && sbk.strike > 0 && (!sbk.partsWhole || !sbk.shieldSame), 'defense: a strike from behind is not blocked');
  const sbo = monsterStrike('tyrant_warden', -1, true);
  check(sbo.blocked && sbo.partsWhole && sbo.shieldSame && sbo.armDrained > 0, 'defense: a boss strike is blocked but drains the arm shield',
    `drained ${sbo.armDrained.toFixed(1)}`);

  // respawn after the delay (+ perDeath), protection, stats kept
  const sr = defenseSim(5, { brains: false, auto: false, patch: isolated });
  const r = sr.world.defense.respawn;
  const pr = sr.player;
  pr.stats.monsterKills = 3;
  destroyPart(sr, pr, 'torso');
  sr.step(null);
  const due1 = sr.defense.respawnTick[0] - sr.tick;
  const ev1 = stepUntilEvent(sr, null, 30 * sr.hz, (e) => e.type === EV.MECH_RESPAWN && e.a === 0);
  const back = ev1 && pr.alive && pr.hp === pr.maxHp && pr.x === pr.spawn.x && pr.z === pr.spawn.z && pr.protect > 0
    && pr.stats.monsterKills === 3 && pr.stats.deaths === 1;
  const hpBefore = pr.hp;
  damageMech(sr, pr, pr.def.corePart, 50, -1, pr.x, pr.z, pr.x, pr.def.aimY, pr.z);
  const protectedOk = pr.hp === hpBefore;
  destroyPart(sr, pr, 'torso');   // protection: no effect yet ...
  const stillAlive = pr.alive;
  for (let i = 0; i < Math.ceil(r.protect * sr.hz) + 1; i++) sr.step(null);
  destroyPart(sr, pr, 'torso');   // ... now it goes down
  sr.step(null);
  const due2 = sr.defense.respawnTick[0] - sr.tick;
  check(due1 === Math.round(r.base * sr.hz) && back && protectedOk && stillAlive && !pr.alive
    && due2 === Math.round(Math.min(r.base + r.perDeath, r.max) * sr.hz),
  'defense: a destroyed mech respawns at the building after the delay (+ per death), protected, stats kept',
  `delays ${due1} / ${due2} ticks`);

  // the building destroyed = the end, with the wave reached
  const se = defenseSim(6, { brains: false, auto: false, patch: (d) => { d.core.hp = 40; d.waves.firstBreak = DEF_NEVER; return d; } });
  se.mechs.forEach((mm, i) => place(mm, park[i][0], park[i][1], 0));
  startWave(se, 2);
  let coreDown = null;
  stepEvents(se, null, 120 * se.hz, (e) => { if (e.type === EV.CORE_DESTROYED) coreDown = e.a; }, () => se.phase === PHASE.OVER);
  check(se.phase === PHASE.OVER && se.result === RESULT.LOSE && se.winnerTeam === TEAM.MONSTERS && coreDown === 2
    && se.defense.wave === 2 && !se.core.alive, 'defense: the building destroyed ends the round (lose, wave reached)',
  `wave ${se.defense.wave}`);

  // missiles lock a monster and home on it
  const sl = defenseSim(7, { brains: false, auto: false, patch: (d) => { isolated(d); d.monsters.thrall.speed = 0; return d; } });
  const pl = sl.player;
  place(pl, 100, 110, 0);
  const dl = sl.world.defense;
  spawnMonster(sl, dl.typeIndex.thrall, 0, 100, 60, 0, -1);
  const lc = createCommand();
  lc.aimYaw = 0;
  lc.aimPitch = Math.atan2(dl.types[dl.typeIndex.thrall].height * rules.defense.aimHeightShare - rules.mech.eyeHeight, 50);
  lc.lockTarget = true;
  sl.step(lc);
  lc.lockTarget = false;
  const acq = stepUntilEvent(sl, lc, 3 * sl.hz, (e) => e.type === EV.LOCK_ACQUIRED && e.b === 0);
  lc.fireRight = true;
  const mh = stepUntilEvent(sl, lc, 6 * sl.hz, (e) => e.type === EV.HIT_MONSTER && e.d === 0);
  check(acq && acq.a >= MONSTER_LOCK && mh, 'defense: missiles lock a monster (MONSTER_LOCK + id) and hit it');

  // the guns (pitchDownDeg down at most) hit every common monster from the bots' minRange, a melee one even from its
  // strike distance (mech radius + its radius + attack range, C31) when that is closer (monster sizes, ARENA_DEFENSE)
  const minR = rules.defense.ai.minRange;
  const gunMiss = [], gunDist = [];
  for (const id of Object.keys(data.defense.monsters)) {
    if (id.startsWith('_') || data.defense.monsters[id].boss) continue;
    const sg = defenseSim(8, { brains: false, auto: false, patch: (d) => { isolated(d); d.monsters[id].speed = 0; return d; } });
    const pg = sg.player;
    place(pg, 100, 110, 0);
    const dg = sg.world.defense;
    const ty = dg.types[dg.typeIndex[id]];
    const dist = ty.attack.ranged ? minR : Math.min(minR, rules.mech.radius + ty.radius + ty.attack.range);
    gunDist.push(`${id} ${dist.toFixed(1)}`);
    spawnMonster(sg, ty.index, 0, 100, 110 - dist, 0, -1);
    const gc = createCommand();
    gc.aimYaw = 0;
    gc.aimPitch = Math.atan2(ty.height * rules.defense.aimHeightShare - rules.mech.eyeHeight, dist);   // clamped by the sim
    gc.fireLeft = true;   // standard mech: autocannon on the left arm
    if (!stepUntilEvent(sg, gc, 3 * sg.hz, (e) => e.type === EV.HIT_MONSTER && e.d === 0)) gunMiss.push(id);
  }
  check(gunMiss.length === 0, `defense: guns hit every common monster from its strike distance / the bots' minRange (${minR} m) despite the pitch limit`,
    gunMiss.length ? `missed: ${gunMiss.join(', ')}` : `pitch down ${data.balance.mechs.standard.pitchDownDeg}°; m: ${gunDist.join(', ')}`);

  // C31: monster sizes - at the moment of a close strike (the monster's reach, the player aiming fully down) the cockpit
  // shows at least the upper half of every melee monster above the side consoles (landscape: u = the screen height, so
  // the console top sits at sideHeight x touchScale of it on 16:9 and 19.5:9 alike; the centre between them is lower)
  {
    const tanHalf = Math.tan((ARENA_VIEW.fovDeg / 2) * Math.PI / 180);
    const pitchDown = data.balance.mechs.standard.pitchDownDeg * Math.PI / 180;
    const consoleTop = (touchScale) => -pitchDown + Math.atan((2 * COCKPIT_CONSOLE.sideHeight * touchScale - 1) * tanHalf);
    const shown = (ty, touchScale) => {   // share of the height above the console top, front face at the strike
      const face = rules.mech.radius + ty.attack.range - rules.mech.eyeForward;
      return Math.min(1, Math.max(0, (ty.height - (rules.mech.eyeHeight + face * Math.tan(consoleTop(touchScale)))) / ty.height));
    };
    const melee = def.types.filter((ty) => !ty.attack.ranged);
    const small = melee.filter((ty) => shown(ty, 1) < 0.5);
    check(melee.length > 0 && small.length === 0, 'defense: a melee monster striking from its reach shows its upper half over the consoles',
      melee.map((ty) => `${ty.id} ${ty.height} m ${Math.round(shown(ty, 1) * 100)} % (touchScale 1.3: ${Math.round(shown(ty, 1.3) * 100)} %)`).join(', '));
  }

  // C31: a mech's melee strike reaches the bigger monsters (fist reach + mech radius + the monster's radius)
  {
    const meleeMiss = [];
    for (const id of ['thrall', 'brute', 'tyrant_warden']) {
      const bb = defenseBalance((d) => { isolated(d); d.monsters[id].speed = 0; return d; });
      const sm = new ArenaSim({ balance: bb, arena: data.defenseArena, rules, seed: 19,
        match: resolveMatch(bb, 'defense', { mechs: [{ weapons: ['fist', 'autocannon'] }] }) });
      const pm = sm.player;
      place(pm, 100, 110, 0);
      const dm = sm.world.defense;
      const ty = dm.types[dm.typeIndex[id]];
      const dist = rules.mech.radius + data.balance.weapons.fist.reach + ty.radius - 0.5;
      spawnMonster(sm, ty.index, 0, 100, 110 - dist, 0, -1);
      const mc = createCommand();
      mc.aimYaw = 0;
      mc.aimPitch = Math.atan2(ty.height * rules.defense.aimHeightShare - rules.mech.eyeHeight, dist);
      mc.fireLeft = true;   // the fist on the left arm
      if (!stepUntilEvent(sm, mc, 2 * sm.hz, (e) => e.type === EV.HIT_MONSTER && e.d === 0)) meleeMiss.push(`${id} at ${dist.toFixed(1)} m`);
    }
    check(meleeMiss.length === 0, 'defense: a mech fist hits a thrall, a brute and the boss at the edge of its reach',
      meleeMiss.length ? `missed: ${meleeMiss.join(', ')}` : `fist reach ${data.balance.weapons.fist.reach} m + radii`);
  }

  // QA fixes (verify-c24): a monster at the building chasing a mech behind it strikes the building (a wave stalled for ever)
  const sk = defenseSim(9, { brains: false, auto: false, patch: isolated });
  place(sk.player, -11.5, 1, 0);
  const dk = sk.world.defense;
  const ks = spawnMonster(sk, dk.typeIndex.thrall, 0, dk.core.maxX + dk.types[dk.typeIndex.thrall].radius + 0.5, 0, Math.PI / 2, -1);
  sk.monsters.list[ks].target = 0;
  const kHit = stepUntilEvent(sk, null, 4 * sk.hz, (e) => e.type === EV.CORE_HIT && e.b === ks);
  check(kHit, 'defense: a monster next to the building with its mech out of reach strikes the building');
  // ... a monster goes round a low wall to the mech behind it (clear-ground rays + the mech's flow field); C31: the mech
  // stands far enough behind the wall (z 50.5-53.5, x -10..10) that the thrall's reach (13.6 m) does not cross it
  const sv = defenseSim(10, { brains: false, auto: false, patch: isolated });
  place(sv.player, 0, 36, Math.PI);
  const dv = sv.world.defense;
  const vs = spawnMonster(sv, dv.typeIndex.thrall, 0, 0, 66, 0, -1);
  const vHit = stepUntilEvent(sv, null, 20 * sv.hz, (e) => e.type === EV.MONSTER_WINDUP && e.a === vs && e.b === 0);
  const vm = sv.monsters.list[vs];
  check(vHit, 'defense: a monster walks round a low wall to the mech behind it',
    vHit ? `wind-up after ${(vHit.tick / sv.hz).toFixed(1)} s` : `stuck at (${vm.x.toFixed(1)}, ${vm.z.toFixed(1)}), target ${vm.target}`);
  // ... a monster that cannot get closer to its mech gives up and goes for the building
  const sg2 = defenseSim(14, { brains: false, auto: false, patch: (d) => { isolated(d); d.monsters.thrall.speed = 0; return d; } });
  place(sg2.player, 0, 36, Math.PI);
  const gs = spawnMonster(sg2, sg2.world.defense.typeIndex.thrall, 0, 0, 66, 0, -1);
  let gaveUp = false;
  for (let i = 0; i < (rules.defense.giveUpSeconds + 2) * sg2.hz && !gaveUp; i++) {
    sg2.step(null);
    const gm = sg2.monsters.list[gs];
    if (i > sg2.hz && gm.target === -1 && gm.calm > 0) gaveUp = true;
  }
  check(gaveUp, 'defense: a monster making no progress to its mech gives up and goes for the building (calm for a while)');
  // C31 QA (verify-c31): monsters behind do not push the front one into a standing mech - every wind-up at >= 90 % of
  // the strike distance (mech at (0, 24), three thralls in a row at (0, 60 / 72 / 84))
  {
    const sq = defenseSim(20, { brains: false, auto: false, patch: isolated });
    const pq = sq.player;
    place(pq, 0, 24, 0);
    const dq = sq.world.defense;
    for (const z of [60, 72, 84]) spawnMonster(sq, dq.typeIndex.thrall, 0, 0, z, 0, -1);
    const WANT = 6, SHARE = 0.9;
    let n = 0, worst = Infinity;
    stepEvents(sq, null, 30 * sq.hz, (e) => {
      if (e.type !== EV.MONSTER_WINDUP || e.b !== 0 || !pq.alive) return;
      const mq = sq.monsters.list[e.a];
      const ty = dq.types[mq.type];
      const share = Math.hypot(e.x - pq.x, e.z - pq.z) / (rules.mech.radius + ty.radius + ty.attack.range);
      worst = Math.min(worst, share);
      n++;
    }, () => n >= WANT || !pq.alive);
    check(n >= 3 && worst >= SHARE, 'defense: monsters pushed from behind keep >= 90 % of their strike distance at every wind-up',
      `${n} wind-ups, closest ${(worst * 100).toFixed(0)} % of the strike distance`);
  }

  // bots: round the building to the guard post; shoot a near monster below the pitch limit
  const sd = defenseSim(11, { allies: 0, patch: isolated });
  const bd = sd.player;
  place(bd, 1, -11.5, 0);
  const post = sd.brains[0];
  stepEvents(sd, null, 20 * sd.hz, () => {}, () => Math.hypot(bd.x - post.postX, bd.z - post.postZ) < rules.defense.ai.arriveDistance + 1);
  const left = Math.hypot(bd.x - post.postX, bd.z - post.postZ);
  check(left < rules.defense.ai.arriveDistance + 1, 'defense: a bot behind the building walks round it to its guard post',
    `${left.toFixed(1)} m from the post at (${post.postX.toFixed(0)}, ${post.postZ.toFixed(0)}) after ${(sd.tick / sd.hz).toFixed(1)} s`);
  const sa = defenseSim(12, { allies: 0, patch: (d) => { isolated(d); d.monsters.thrall.speed = 0; return d; } });
  place(sa.player, 0, 30, Math.PI);
  spawnMonster(sa, sa.world.defense.typeIndex.thrall, 0, 0, 42, 0, -1);
  const near = stepUntilEvent(sa, null, 8 * sa.hz, (e) => e.type === EV.HIT_MONSTER && e.d === 0);
  check(near, 'defense: a bot fires at a monster 12 m away (below its pitch limit: aimed = the reachable pitch)');

  // monster strength by the match difficulty (data difficulty.<id>)
  const strength = (diff) => {
    const bb = defenseBalance(isolated);
    const s = new ArenaSim({ balance: bb, arena: data.defenseArena, match: resolveMatch(bb, 'defense', { allies: 0, difficulty: diff }),
      rules, seed: 13 });
    const k = spawnMonster(s, s.world.defense.typeIndex.thrall, 0, 0, 60, 0, -1);
    return s.monsters.list[k];
  };
  const me = strength('easy'), mm2 = strength('medium'), mh2 = strength('hard');
  const dd = data.defense.difficulty;
  const near1 = (a, b) => Math.abs(a - b) < 1e-6;
  check(near1(me.maxHp, mm2.maxHp * dd.easy.hp) && near1(mh2.maxHp, mm2.maxHp * dd.hard.hp)
    && near1(me.damage, mm2.damage * dd.easy.damage) && near1(mh2.damage, mm2.damage * dd.hard.damage),
  'defense: monster HP / damage follow the match difficulty', `thrall HP ${me.maxHp} / ${mm2.maxHp} / ${mh2.maxHp}`);

  // gradual portals (user decision): 1 mech = 1 portal up to wave 10, 2 from wave 11; 4 mechs = all at once
  const pc = (mechs, wave) => portalCount(def, wave, mechs);
  check(pc(1, 1) === 1 && pc(1, 10) === 1 && pc(1, 11) === 2 && pc(1, 21) === 3 && pc(2, 1) === 2
    && pc(4, 1) === def.portals.length && pc(1, 99) === def.portals.length,
  'defense: open portals = min(portals, base + mechs - 1 + floor((wave - 1) / 10))',
  `1 mech: waves 1/10/11/21 -> ${pc(1, 1)}/${pc(1, 10)}/${pc(1, 11)}/${pc(1, 21)}; 4 mechs: ${pc(4, 1)}`);
  const sp = defenseSim(15, { allies: 0, brains: false, auto: false, patch: isolated });
  const dp = sp.defense;
  const first = dp.portalOrder[0];
  const facing = sp.world.defense.portals.reduce((bi, p, i, all) => {   // the portal the first defender's spawn side faces
    const s = sp.player.spawn, q = all[bi];
    const cos = (o) => (o.x * s.x + o.z * s.z) / (Math.hypot(o.x, o.z) * Math.hypot(s.x, s.z));
    return cos(p) > cos(q) ? i : bi;
  }, 0);
  startWave(sp, 3);
  const spawnedFrom = new Set();
  stepEvents(sp, null, 20 * sp.hz, (e) => { if (e.type === EV.MONSTER_SPAWN) spawnedFrom.add(e.d); });
  const oneOk = dp.openPortals === 1 && dp.openMask === (1 << first) && first === facing
    && spawnedFrom.size === 1 && spawnedFrom.has(first);
  startWave(sp, 11);
  const spawned11 = new Set();
  stepEvents(sp, null, 30 * sp.hz, (e) => { if (e.type === EV.MONSTER_SPAWN) spawned11.add(e.d); });
  check(oneOk && dp.openPortals === 2 && dp.openMask === ((1 << first) | (1 << dp.portalOrder[1]))
    && [...spawned11].every((p) => p === first || p === dp.portalOrder[1]),
  'defense: 1 mech - only the first portal (facing its post) to wave 10, two from wave 11; monsters only from open ones',
  `order ${dp.portalOrder.join(',')}, wave 3 from {${[...spawnedFrom].join(',')}}, wave 11 from {${[...spawned11].join(',')}}`);
  const s4 = defenseSim(16, { brains: false, auto: false, patch: isolated });
  check(s4.defense.openPortals === s4.world.defense.portals.length, 'defense: 4 mechs - every portal open from wave 1');
  // a portal opens with an event when the wave before is cleared (portals per wave patched to 1 for a quick test)
  const so = defenseSim(17, { allies: 0, brains: false, auto: false, patch: (d) => {
    isolated(d); d.waves.portals.perWaves = 1; d.waves.first = 1; d.waves.perWave = 0; return d;
  } });
  startWave(so, 1);
  let opened = null;
  stepEvents(so, null, 10 * so.hz, (e) => {
    if (e.type === EV.MONSTER_SPAWN) damageMonster(so, e.a, DEF_HUGE_HP, -1, e.x, 1, e.z);
    if (e.type === EV.PORTAL_OPEN) opened = { a: e.a, b: e.b, c: e.c };
  }, () => opened !== null);
  check(opened && opened.a === so.defense.portalOrder[1] && opened.b === 2 && opened.c === 2,
    'defense: PORTAL_OPEN (portal, open count, wave) when the wave before is cleared');
  // the bot holds its post towards the open portal
  const sbp = defenseSim(18, { allies: 0, patch: isolated });
  const bp = sbp.brains[0];
  const op = sbp.world.defense.portals[sbp.defense.portalOrder[0]];
  const cosPost = (bp.postX * op.x + bp.postZ * op.z) / (Math.hypot(bp.postX, bp.postZ) * Math.hypot(op.x, op.z));
  check(cosPost > 0.999, 'defense: a lone bot guards the side of the open portal', `post (${bp.postX.toFixed(0)}, ${bp.postZ.toFixed(0)})`);

  // balance: 1 bot on medium (seed 'defense', verify-defense-a) holds the building to wave 5-8 (C36 QA: upper bound too)
  const solo = defenseSim('defense', { allies: 0 });
  while (solo.tick < DEF_SOLO_TICKS && solo.phase === PHASE.PLAYING) solo.step(null);
  const [soloLo, soloHi] = DEF_OLD_WAVE_TARGET[1];
  check(solo.defense.wave >= soloLo && solo.defense.wave <= soloHi,
    `defense: 1 bot (medium, seed "defense") - the building falls in wave ${soloLo}-${soloHi}`,
    `wave ${solo.defense.wave} ${solo.phase === PHASE.OVER ? 'when the building fell' : 'still standing'} after ${(solo.tick / solo.hz).toFixed(0)} s, `
    + `building ${solo.core.hp.toFixed(0)} HP, kills ${solo.player.stats.monsterKills}, deaths ${solo.player.stats.deaths}`);

  // balance info: 4 bots against the wave-10 boss (building cannot fall); target 45-90 s
  const sbk2 = defenseSim('defense-boss', { patch: isolated });
  startWave(sbk2, 10);
  let bossSpawn = -1, bossDead = -1;
  stepEvents(sbk2, null, DEF_BOSS_TICKS, (e) => {
    if (e.type === EV.BOSS_SPAWN && bossSpawn < 0) bossSpawn = sbk2.tick;
    if (e.type === EV.MONSTER_KILLED && e.v === 1) bossDead = sbk2.tick;
  }, () => bossDead >= 0);
  const bossSec = bossDead >= 0 ? (bossDead - bossSpawn) / sbk2.hz : -1;
  check(bossDead >= 0, 'defense: 4 bots kill the wave-10 boss', bossDead >= 0
    ? `in ${bossSec.toFixed(0)} s (target 45-90 s)` : `not within ${(DEF_BOSS_TICKS / sbk2.hz).toFixed(0)} s`);

  // determinism: 2 runs with 4 bots past wave 12 (strong building, short breaks, smaller waves = a faster test)
  const detPatch = (d) => {
    d.core.hp *= 20; d.waves.firstBreak = 3; d.waves.break = 2; d.waves.first = 3; d.waves.perWave = 1;
    d.waves.perExtraMech = DEF_DET_PER_MECH;   // C36: x defenders would make this run twice as long
    return d;
  };
  const runDet = () => {
    const s = defenseSim('defense-det', { patch: detPatch });
    const hashes = [];
    const t0 = performance.now();
    while (s.tick < DEF_DET_MAX_TICKS && !(s.defense.wave >= DEF_DET_WAVES && s.defense.phase === DEFENSE_PHASE.BREAK)
      && s.phase === PHASE.PLAYING) {
      s.step(null);
      if (s.tick % DEF_HASH_EVERY === 0) hashes.push(s.stateHash());
    }
    return { s, hashes, ms: performance.now() - t0 };
  };
  const da = runDet(), db = runDet();
  const diff = da.hashes.findIndex((h, i) => h !== db.hashes[i]);
  const kills = da.s.mechs.reduce((n, mm) => n + mm.stats.monsterKills, 0);
  check(diff === -1 && da.hashes.length === db.hashes.length && da.s.defense.wave >= DEF_DET_WAVES,
    'defense: 2 runs with 4 bots over 12+ waves give the same hashes',
    `wave ${da.s.defense.wave}, ${da.s.tick} ticks, ${diff === -1 ? 'equal' : `first difference at sample ${diff}`}`);
  check(kills > 0 && kills === da.s.defense.killedTotal, 'defense: bots kill monsters, every kill credited to a mech',
    `${kills} kills, ${da.s.mechs.map((mm) => mm.stats.monsterKills).join(' / ')}; bosses ${da.s.mechs.reduce((n, mm) => n + mm.stats.bossKills, 0)}`);
  log(`     defense speed: ${(da.ms / da.s.tick * 1000).toFixed(1)} µs / tick (4 bots, up to ${cap} monsters); `
    + `events dropped ${da.s.events.dropped}, projectiles dropped ${da.s.projectiles.dropped}`);

  // the real data with 4 bots until the building falls (C36 QA: x defenders rule on the old arena, per head about as far as 1 bot)
  const sn = defenseSim('defense-natural');
  const tn = performance.now();
  let peak = 0;
  while (sn.tick < DEF_NATURAL_TICKS && sn.phase === PHASE.PLAYING) { sn.step(null); peak = Math.max(peak, sn.defense.alive); }
  const nms = performance.now() - tn;
  const [natLo, natHi] = DEF_OLD_WAVE_TARGET[4];
  check(sn.defense.wave >= natLo && sn.defense.wave <= natHi,
    `defense: 4 bots (real data, x defenders) - the building falls in wave ${natLo}-${natHi}`,
    `${sn.phase === PHASE.OVER ? 'building fell' : 'still standing'} in wave ${sn.defense.wave} `
    + `after ${(sn.tick / sn.hz).toFixed(0)} s (building ${sn.core.hp.toFixed(0)} HP), peak ${peak} alive, `
    + `${(nms / sn.tick * 1000).toFixed(1)} µs / tick, deaths ${sn.mechs.map((mm) => mm.stats.deaths).join('/')}`);
}

// ---- block C36: Defense map Předpolí (data/arenas/forefield.json), monsters x defenders ----
const FF_GATES = Object.freeze({   // gaps of the city wall between the gate towers (C75 v2: docs/maps/forefield-v2-proposal.html GATES)
  A: Object.freeze({ minX: -70, maxX: -44, minZ: -97, maxZ: -69 }),
  B: Object.freeze({ minX: 44, maxX: 72, minZ: 44, maxZ: 70 }),
});
const FF_PARK = [[195, 195], [187, 195], [195, 187], [187, 187]];   // mechs out of the monsters' way (plain, south-east)
const FF_WALK_TICKS = ARENA_SIM.hz * 200;      // a thrall from every portal to the building (~500 m at 6 m/s)
const FF_POST_TICKS = ARENA_SIM.hz * 90;       // a bot from its start to its gate post (C75 v2: the lift 4 s + ~330 m from the bunker, ~35 s)
const FF_BREACH_TICKS = ARENA_SIM.hz * 3;      // the gate bot notices a monster inside the city (thinkSeconds 0.25 s)
const FF_BALANCE_TICKS = ARENA_SIM.hz * 3600;  // balance runs: at most 60 min of play
const FF_BOSS_TICKS = ARENA_SIM.hz * 480;      // the wave-10 boss walks ~500 m (3.2 m/s) and is fought at the gate
const FF_BOSS_WALK_TICKS = ARENA_SIM.hz * 420; // C104: a boss alone from a portal to the building (Colossus ~700 m at 2.6 m/s)
const FF_WAVE_TARGET = Object.freeze({ 1: [6, 9], 2: [6, 9], 4: [8, 12] });   // wave reached per defenders (C36 point 7; 4: up to 12 since C89 model weak spots, user 2026-12-12: fine to reach the wave-10 boss and beyond)
// wave-10 boss fight (first hit to death) with 1 and 2 defenders; C75 v2, user 2026-12-11: "boss 45–110 s je ok" (the
// longer way keeps the boss alive longer; the boss data stay as they are)
const FF_BOSS_SECONDS = Object.freeze([45, 110]);
// [C147 round 3, coordinator decision 2026-12-17] 1 defender: 45-125 s. Since C147 the shields take the whole covered
// hit (absorb 1), so one bot lasts longer and fights longer; tyrant_warden hp 1300 stays (lower would drop 2 bots < 45 s)
const FF_BOSS_SECONDS_BY = Object.freeze({ 1: Object.freeze([45, 125]), 2: FF_BOSS_SECONDS });
const FF_BOSS_SEEDS = Object.freeze(['', '-b', '-c']);   // C48: seed suffixes of the boss runs (median; '' = the C36 seed)
const FF_TRACE_MAX = 2000;                     // traceFlowVia: half-metre steps

/** A Defense simulation on Předpolí (options as defenseSim) */
const forefieldSim = (seed, opts = {}) => defenseSim(seed, { ...opts, arena: data.forefield });

/** traceFlow with the gates passed on the way: { steps (-1 = never), via ('A', 'B', 'AB'...) } */
function traceFlowVia(sim, x, z, r, gates = FF_GATES) {
  const def = sim.world.defense;
  const obs = sim.world.arena.obstacles;
  const dir = { x: 0, z: 0 };
  const body = { x, z };
  const STEP = 0.5, NEAR = 1.5;
  let via = '';
  for (let i = 0; i < FF_TRACE_MAX; i++) {
    if (distToBox(body.x, body.z, def.core) <= r + NEAR) return { steps: i, via };
    for (const [id, g] of Object.entries(gates)) {
      if (!via.includes(id) && body.x >= g.minX && body.x <= g.maxX && body.z >= g.minZ && body.z <= g.maxZ) via += id;
    }
    flowDirection(def.flow, body.x, body.z, dir);
    body.x += dir.x * STEP; body.z += dir.z * STEP;
    for (let k = 0; k < obs.length; k++) pushCircleOutOfRect(body, r, obs[k].minX, obs[k].minZ, obs[k].maxX, obs[k].maxZ);
  }
  return { steps: -1, via };
}

/** Plays a round with `mechs` bots (medium) until the building falls or `max` ticks: { wave, s } */
function playUntilFall(sim, max) {
  while (sim.tick < max && sim.phase === PHASE.PLAYING) sim.step(null);
  return { wave: sim.defense.wave, s: sim };
}

function forefieldChecks() {
  const ff = data.forefield;
  const b = defenseBalance();

  // default map, the old arena only as a debug map (src/game/Arena.js withDebugArena)
  check(resolveMatch(b, 'defense').arena === 'forefield' && resolveMatch(b, 'defense', { arena: 'defense' }).arena === 'forefield'
    && (b.modes.defense.debugArenas ?? []).includes('defense'),
  'C36: Předpolí is the default Defense map; the old arena "defense" only as a debug map (not via resolveMatch)');

  // the arena's building, portal order, guard posts; flow field size and cost
  const t0 = performance.now();
  const s0 = forefieldSim(1, { brains: false, auto: false, patch: isolated });
  const buildMs = performance.now() - t0;
  const def = s0.world.defense;
  check(def.core.w === ff.core.w && def.core.d === ff.core.d && def.core.h === ff.core.h && def.core.piece === ff.core.piece
    && s0.core.maxHp === DEF_HUGE_HP && def.portalOrderData && s0.defense.portalOrder.join() === '0,1,2,3'
    && def.guardPosts.length === ff.guardPosts.length,
  'C36: Předpolí - building footprint / height / piece from the arena (HP from the defense data, here the isolated patch), portals open in data order',
  `building ${def.core.w} x ${def.core.d} x ${def.core.h} m "${def.core.piece}", order ${s0.defense.portalOrder.join(',')}`);
  const f = def.flow;
  const cells = f.cols * f.cols;
  const bytes = cells * (Uint8Array.BYTES_PER_ELEMENT + 3 * Float32Array.BYTES_PER_ELEMENT);
  log(`     C36 flow field: ${f.cols} x ${f.cols} cells of ${f.cell} m, ${(bytes / 1024).toFixed(0)} KiB, `
    + `simulation built in ${buildMs.toFixed(0)} ms (flow field included)`);

  // flow field from every portal (thrall, brute, boss); portal 1 -> gate B, portal 2 -> gate A
  const radius = (id) => def.types[def.typeIndex[id]].radius;
  const routes = def.portals.map((p) => ({
    thrall: traceFlowVia(s0, p.x, p.z, radius('thrall')),
    brute: traceFlowVia(s0, p.x, p.z, radius('brute')),
    boss: traceFlowVia(s0, p.x, p.z, def.types[def.boss.types[0]].radius),
  }));
  const text = routes.map((r, i) => `${i + 1}: ${r.thrall.steps}/${r.brute.steps}/${r.boss.steps} via ${r.thrall.via}/${r.brute.via}/${r.boss.via}`).join(', ');
  check(routes.every((r) => r.thrall.steps >= 0 && r.brute.steps >= 0 && r.boss.steps >= 0),
    'C36: Předpolí - the flow field reaches the building from every portal (thrall, brute, boss)', `${text} (half-metre steps)`);
  const gateOf = (r) => (r.thrall.via === r.boss.via && r.thrall.via === r.brute.via ? r.thrall.via : '?');
  check(gateOf(routes[0]) === 'B' && gateOf(routes[1]) === 'A', 'C36: Předpolí - portal 1 leads through gate B, portal 2 through gate A',
    `gates of portals 1-4: ${routes.map(gateOf).join(', ')}`);

  // a thrall from each portal walks to the building and hits it (mechs parked in the south-east corner)
  const sw = forefieldSim(2, { brains: false, auto: false, patch: isolated });
  sw.mechs.forEach((mm, i) => place(mm, FF_PARK[i][0], FF_PARK[i][1], 0));
  const dw = sw.world.defense;
  dw.portals.forEach((pt, i) => spawnMonster(sw, dw.typeIndex.thrall, 0, pt.x, pt.z, pt.yaw, i));
  const hitAt = new Map();
  stepEvents(sw, null, FF_WALK_TICKS, (e) => { if (e.type === EV.CORE_HIT && e.b >= 0 && !hitAt.has(e.b)) hitAt.set(e.b, sw.tick); },
    () => hitAt.size === dw.portals.length);
  check(hitAt.size === dw.portals.length, 'C36: Předpolí - a thrall from each portal reaches and hits the building',
    `${hitAt.size}/${dw.portals.length}, first hits after ${[...hitAt.values()].map((tk) => (tk / sw.hz).toFixed(0)).join(' / ')} s`);

  // [C104] every boss type (own radius) has a flow route from every portal, and the new bosses (Overseer, Colossus -
  // the widest body) walk it: one boss alone per run (heavy bodies would push each other), mechs parked
  const bossRoutes = def.boss.types.map((ti) => ({
    id: def.types[ti].id, steps: def.portals.map((p) => traceFlowVia(s0, p.x, p.z, def.types[ti].radius).steps),
  }));
  check(bossRoutes.every((r) => r.steps.every((st) => st >= 0)),
    'C104: Předpolí - the flow field reaches the building from every portal for every boss type',
    bossRoutes.map((r) => `${r.id} ${r.steps.join('/')}`).join(', ') + ' half-metre steps');
  const walkRows = [];
  let walkOk = true;
  // the first boss (Warden) walks in the C36 / C48 boss runs already; every later one of boss.types here
  for (const ti of def.boss.types.slice(1)) {
    const id = def.types[ti].id;
    const times = def.portals.map((pt, i) => {
      const sv = forefieldSim(`c104-walk-${id}-${i}`, { brains: false, auto: false, patch: isolated });
      sv.mechs.forEach((mm, k) => place(mm, FF_PARK[k][0], FF_PARK[k][1], 0));
      const slot = spawnMonster(sv, sv.world.defense.typeIndex[id], 0, pt.x, pt.z, pt.yaw, i);
      const hit = slot >= 0 ? stepUntilEvent(sv, null, FF_BOSS_WALK_TICKS, (e) => e.type === EV.CORE_HIT && e.b === slot) : null;
      if (!hit) walkOk = false;
      return hit ? (hit.tick / sv.hz).toFixed(0) : 'never';
    });
    walkRows.push(`${id} ${times.join(' / ')} s`);
  }
  check(walkOk && walkRows.length === def.boss.types.length - 1,
    'C104: Předpolí - every boss after the first (Overseer, Colossus) from each portal reaches and hits the building', walkRows.join('; '));

  // monsters x defenders (user decision): every defender a whole multiple, the boss escort too
  let mulOk = true;
  for (let wave = 1; wave <= 25; wave++) {
    for (let n = 1; n <= 4; n++) {
      if (waveMonsterCount(def, wave, n) !== n * waveMonsterCount(def, wave, 1)) mulOk = false;
      if (waveEscortCount(def, wave, n) !== n * waveEscortCount(def, wave, 1)) mulOk = false;
    }
  }
  const s2 = forefieldSim(3, { allies: 1, brains: false, auto: false, patch: isolated });
  startWave(s2, 4);
  check(mulOk && def.waves.perExtraMech === 1 && s2.defense.waveTotal === 2 * waveMonsterCount(def, 4, 1),
    'C36: monsters per wave = defenders x the solo count (escort of the boss too)',
    `wave 1 / 5 / 10 (escort) for 1-4 mechs: ${[1, 2, 3, 4].map((n) => `${waveMonsterCount(def, 1, n)}/${waveMonsterCount(def, 5, n)}/${waveEscortCount(def, 10, n)}`).join(', ')}`);

  // bots at the gates: 1 mech - only portal 1 open = gate B; 2 mechs - one at each gate
  const postOf = (portal) => def.guardPosts.findIndex((g) => g.portals.includes(portal));
  const fallback = def.guardPosts.findIndex((g) => g.portals.length === 0);
  const s1 = forefieldSim(4, { allies: 0, patch: isolated });
  const b1 = s1.brains[0];
  const p1 = s1.player;
  stepEvents(s1, null, FF_POST_TICKS, () => {}, () => Math.hypot(p1.x - b1.postX, p1.z - b1.postZ) < rules.defense.ai.arriveDistance + 1);
  const gap1 = Math.hypot(p1.x - b1.postX, p1.z - b1.postZ);
  check(b1.postIndex === postOf(0) && gap1 < rules.defense.ai.arriveDistance + 1,
    'C36 / C75: a lone bot rides up in the bunker and walks to the gate of the open portal (gate B)',
    `post ${b1.postIndex} at (${b1.postX}, ${b1.postZ}), ${gap1.toFixed(1)} m away after ${(s1.tick / s1.hz).toFixed(0)} s`);
  const s2b = forefieldSim(5, { allies: 1, patch: isolated });
  const posts2 = s2b.brains.map((br) => br.postIndex).sort().join();
  check(posts2 === [postOf(0), postOf(1)].sort().join(), 'C36: two mechs (portals 1 and 2 open) take one gate each', `posts ${posts2}`);
  // ... a monster inside the city (C75 v2: in the street behind gate V; v1 (-100, 125) is inside the registry now): the gate bot falls back to the last line, and back to the gate once it is dead
  const slot = spawnMonster(s1, def.typeIndex.thrall, 0, -65, 120, 0, -1);
  s1.monsters.list[slot].speed = 0;
  stepEvents(s1, null, FF_BREACH_TICKS, () => {}, () => b1.postIndex === fallback);
  const fellBack = b1.postIndex === fallback;
  damageMonster(s1, slot, DEF_HUGE_HP, -1, -65, 1, 120);
  const killTick = s1.tick;
  const hold = rules.defense.ai.breachHoldSeconds;
  stepEvents(s1, null, 2 * FF_BREACH_TICKS + Math.ceil(hold * s1.hz), () => {}, () => b1.postIndex === postOf(0));
  const backAfter = (s1.tick - killTick) / s1.hz;
  check(fallback >= 0 && fellBack && b1.postIndex === postOf(0) && backAfter >= hold - rules.ai.thinkSeconds,
    'C36: a monster past the gates sends the gate bot back to the last line (behind gate V); dead, the bot returns to its gate (after the breach hold)',
    `back after ${backAfter.toFixed(1)} s (hold ${hold} s)`);

  // balance (C36 point 7): bots on medium until the building falls
  const reached = {};
  for (const n of [1, 2, 4]) {
    const sim = forefieldSim(`forefield-${n}`, { allies: n - 1 });
    const tb = performance.now();
    const r = playUntilFall(sim, FF_BALANCE_TICKS);
    const usTick = (performance.now() - tb) / Math.max(1, r.s.tick) * 1000;
    reached[n] = r;
    const [lo, hi] = FF_WAVE_TARGET[n];
    check(r.wave >= lo && r.wave <= hi, `C36 balance: ${n} bot(s) on Předpolí - the building falls in wave ${lo}-${hi}`,
      `wave ${r.wave} ${r.s.phase === PHASE.OVER ? 'when the building fell' : 'still standing'} after ${(r.s.tick / r.s.hz / 60).toFixed(1)} min, `
      + `deaths ${r.s.mechs.map((mm) => mm.stats.deaths).join('/')}, ${usTick.toFixed(1)} µs / tick`);
  }
  // ... the wave-10 boss with 1 and 2 defenders (fight = first hit to death; building cannot fall). C48 balance after
  // C54: the median of FF_BOSS_SEEDS runs (one run swung 63 -> 126 s with a small rule change); the first seed is the old one
  for (const n of [1, 2]) {
    const fights = [];
    let hp = 0;
    for (const sfx of FF_BOSS_SEEDS) {
      const sb = forefieldSim(`forefield-boss-${n}${sfx}`, { allies: n - 1, patch: isolated });
      startWave(sb, 10);
      let bossSlot = -1, firstHit = -1, dead = -1;
      stepEvents(sb, null, FF_BOSS_TICKS, (e) => {
        if (e.type === EV.BOSS_SPAWN && bossSlot < 0) bossSlot = e.a;
        if (e.type === EV.HIT_MONSTER && e.a === bossSlot && firstHit < 0) firstHit = sb.tick;
        if (e.type === EV.MONSTER_KILLED && e.v === 1) dead = sb.tick;
      }, () => dead >= 0);
      if (bossSlot >= 0) hp = sb.monsters.list[bossSlot].maxHp;
      fights.push(dead >= 0 && firstHit >= 0 ? (dead - firstHit) / sb.hz : Infinity);   // not killed: counts as endless
    }
    const fight = [...fights].sort((a, b) => a - b)[Math.floor(fights.length / 2)];
    const [bLo, bHi] = FF_BOSS_SECONDS_BY[n] ?? FF_BOSS_SECONDS;   // [C147 r3]
    const each = fights.map((f) => (Number.isFinite(f) ? `${f.toFixed(0)}` : `> ${(FF_BOSS_TICKS / ARENA_SIM.hz).toFixed(0)}`)).join(' / ');
    check(fight >= bLo && fight <= bHi, `C36 balance: ${n} bot(s) kill the wave-10 boss on Předpolí in ${bLo}-${bHi} s (median of ${fights.length} seeds)`,
      `median ${Number.isFinite(fight) ? fight.toFixed(0) : 'not killed'} s (seeds ${each} s), boss HP ${hp.toFixed(0)}`);
  }

  // the old arena "defense" unchanged: building from data/defense.json, order by the first defender, guardDistance posts
  const so = defenseSim(1, { brains: false, auto: false, patch: isolated });
  const od = so.world.defense;
  const oc = data.defense.core;
  check(od.core.w === oc.w && od.core.d === oc.d && od.core.h === oc.h && od.core.piece === null && !od.portalOrderData
    && od.guardPosts.length === 0 && data.defenseArena.portals.length === 4 && !('guardPosts' in data.defenseArena)
    && !('portalOrder' in data.defenseArena) && defenseSim(18, { allies: 0, patch: isolated }).brains[0].postIndex === -1,
  'C36: the old arena "defense" is unchanged (building from data/defense.json, portal order by the first defender, guardDistance)');
}

// ---- block C75: Předpolí v2 - the defenders' bunker (start / respawn by lift), monsters x barriers, the last line ----
const FF_V = Object.freeze({ V: Object.freeze({ minX: -73, maxX: -47, minZ: 56, maxZ: 64 }) });   // inner gate V (v2 proposal GATES)
const FF_NUDGE = 0.3;                          // m per tick the barrier check pushes a monster into the bunker's barrier
const FF_NUDGE_TICKS = ARENA_SIM.hz * 4;       // ... for this long
const FF_ALIVE_TICKS = ARENA_SIM.hz * 10;      // every mech up from the bunker (the ride 4 s + margin)
const FF_HIT_EPS = 0.05;                       // m of collision tolerance

/**
 * C75 QA: steps until every mech rode up from the defenders' bunker (at once without a bunker) and turns its spawn
 * protection off - damage set up before (a broken arm) would be repaired by the ride (restoreMech) or blocked
 */
function upFromBunker(sim) {
  stepEvents(sim, null, FF_ALIVE_TICKS, () => {}, () => sim.mechs.every((m) => m.alive));
  for (const m of sim.mechs) m.protect = 0;
}

/** Destroys mech m now (its spawn protection off): the core part shot off */
function killMech(sim, m) {
  m.protect = 0;
  m.shield = 0;   // the energy shield would absorb part of the blow (as destroyPart)
  const part = m.def.corePart;
  damageMech(sim, m, part, m.partHp[part] + 1, -1, m.x, m.z, m.x, 5, m.z);
}

function forefieldV2Checks() {
  const ff = data.forefield;
  const raw = ff.bunkers[0];

  // round start: every defender rides up its own bay of the bunker (no coopSpawn), then stands on it
  const s = forefieldSim('c75-lift', { allies: 1, brains: false, auto: false, patch: isolated });
  const L = s.defense.lift;
  const bunker = s.world.arena.bunkers?.[0] ?? null;
  const liftTicks = Math.round(raw.liftSeconds * s.hz);
  stepEvents(s, null, 1, () => {});   // the first rides start on the first tick (their LIFT_START reaches the game)
  const riding = L !== null && bunker !== null && s.mechs.every((m, i) => !m.alive && m.arriving > 0 && L.bayOf[i] >= 0)
    && L.bayOf[0] !== L.bayOf[1];
  stepEvents(s, null, liftTicks, () => {});
  const onBay = (m, i) => L.bayOf[i] >= 0
    && Math.hypot(m.x - bunker.bays[L.bayOf[i]].x, m.z - bunker.bays[L.bayOf[i]].z) < bunker.radius;
  check(riding && s.mechs.every((m, i) => m.alive && m.arriving === 0 && onBay(m, i)),
    'C75: Předpolí v2 - the round starts in the bunker: every defender rides up its own bay (liftSeconds), then stands on it',
    `bays ${s.mechs.map((m, i) => (L ? L.bayOf[i] : '-')).join(', ')}, ride ${raw.liftSeconds} s`);

  // two defenders destroyed on one tick: after the respawn delay both ride up at once, each in its own bay
  if (L) {
    const t0 = s.tick;
    s.mechs.forEach((m) => killMech(s, m));
    const r = s.world.defense.respawn;
    const delayTicks = Math.round(Math.min(r.base, r.max) * s.hz);
    const starts = [];
    stepEvents(s, null, delayTicks + liftTicks + FF_ALIVE_TICKS, (e) => {
      if (e.type === EV.LIFT_START) starts.push({ i: e.a, bay: e.c, tick: s.tick });
    }, () => s.mechs.every((m) => m.alive));
    check(starts.length === 2 && starts[0].bay !== starts[1].bay && starts.every((q) => Math.abs(q.tick - t0 - delayTicks) <= 2)
      && s.mechs.every((m, i) => m.alive && m.stats.deaths === 1 && onBay(m, i)),
    'C75: two defenders destroyed on one tick ride up after the respawn delay at once, each in its own bay',
    `${starts.map((q) => `mech ${q.i} bay ${q.bay} after ${((q.tick - t0) / s.hz).toFixed(2)} s`).join(', ')} (delay ${r.base} s)`);
  }

  // a Defense map without a bunker (the old arena) is unchanged: start and respawn at the coopSpawn, no lift
  const so = defenseSim('c75-old', { allies: 0, brains: false, auto: false, patch: isolated });
  const po = so.player;
  const startOk = po.alive && !(po.arriving > 0);
  const sx = po.spawn.x, sz = po.spawn.z;
  killMech(so, po);
  stepEvents(so, null, Math.round(so.world.defense.respawn.max * so.hz) + 2, () => {}, () => po.alive);
  check(so.defense.lift === null && so.world.arena.bunkers === null && startOk && po.alive && !(po.arriving > 0)
    && Math.hypot(po.x - sx, po.z - sz) < FF_HIT_EPS,
  'C75: a Defense map without a bunker is unchanged (old arena: start and respawn at the coopSpawn, no lift)');

  // the monsters of every portal reach the building only through the inner gate V (flow field)
  const sf = forefieldSim('c75-v', { brains: false, auto: false, patch: isolated });
  const df = sf.world.defense;
  const viaV = df.portals.map((p) => traceFlowVia(sf, p.x, p.z, df.types[df.typeIndex.thrall].radius, FF_V));
  check(viaV.every((q) => q.steps >= 0 && q.via === 'V'),
    'C75: Předpolí v2 - the monsters of every portal reach the building through the inner gate V',
    viaV.map((q, i) => `${i + 1}: ${q.steps} via ${q.via || '-'}`).join(', '));

  // the bunker's light barrier is solid for a monster, and a mech in the hangar is no target
  const sb = forefieldSim('c75-barrier', { allies: 0, brains: false, auto: false, patch: isolated });
  stepEvents(sb, null, FF_ALIVE_TICKS, () => {}, () => sb.player.alive);
  const bar = sb.world.arena.barriers.find((q) => q.team === 0);
  const bk = sb.world.arena.bunkers[0];
  const cx = (bar.minX + bar.maxX) / 2, cz = (bar.minZ + bar.maxZ) / 2;
  const thinX = bar.maxX - bar.minX <= bar.maxZ - bar.minZ;
  const ox = thinX ? Math.sign(cx - bk.x) : 0, oz = thinX ? 0 : Math.sign(cz - bk.z);   // outwards
  const halfThick = (thinX ? bar.maxX - bar.minX : bar.maxZ - bar.minZ) / 2;
  const pb = sb.player;
  place(pb, cx - ox * 10, cz - oz * 10, 0);   // in the hangar, 10 m behind the barrier
  const ms = spawnMonster(sb, sb.world.defense.typeIndex.thrall, 0, cx + ox * 12, cz + oz * 12, 0, -1);
  const mon = sb.monsters.list[ms];
  let minOut = Infinity, took = false;
  for (let k = 0; k < FF_NUDGE_TICKS; k++) {
    mon.x -= ox * FF_NUDGE; mon.z -= oz * FF_NUDGE;
    sb.step(null);
    minOut = Math.min(minOut, (mon.x - cx) * ox + (mon.z - cz) * oz);
    if (mon.target === pb.index) took = true;
  }
  check(mon.alive && !took && minOut >= halfThick + mon.radius - FF_HIT_EPS && pb.alive && pb.hp === pb.maxHp,
    'C75: the bunker\'s light barrier stops a monster pushed into it, and it never takes the mech in the hangar as its target',
    `closest ${(minOut - halfThick).toFixed(2)} m from the barrier (radius ${mon.radius} m), target ${mon.target}, mech HP ${pb.hp}/${pb.maxHp}`);

  // gate bots: a monster behind gate V sends them to the fallback post of the data, where they stand side by side
  const sl = forefieldSim('c75-line', { allies: 1, patch: isolated });
  stepEvents(sl, null, FF_ALIVE_TICKS, () => {}, () => sl.mechs.every((m) => m.alive));
  const slot = spawnMonster(sl, sl.world.defense.typeIndex.thrall, 0, -65, 120, 0, -1);
  sl.monsters.list[slot].speed = 0;
  stepEvents(sl, null, FF_BREACH_TICKS, () => {}, () => sl.brains.every((br) => br.postIndex === br.fallbackPost));
  stepEvents(sl, null, Math.ceil(rules.ai.thinkSeconds * sl.hz) + 1, () => {});   // one more think: both placed on the line
  const want = sl.brains.map((br) => ff.guardPosts[br.gatePost]?.fallback);
  const [lb0, lb1] = sl.brains;
  const line = ff.guardPosts[want[0]] ?? { width: NaN };
  const gap = Math.hypot(lb0.postX - lb1.postX, lb0.postZ - lb1.postZ);
  check(want.every((f, i) => Number.isInteger(f) && sl.brains[i].fallbackPost === f && sl.brains[i].postIndex === f)
    && lb0.gatePost !== lb1.gatePost && Math.abs(gap - line.width / 2) < FF_HIT_EPS,
  'C75: gate bots fall back to the post the data names (fallback) and stand side by side there (width: two bots width / 2 apart)',
  `gates ${lb0.gatePost} / ${lb1.gatePost} -> ${lb0.postIndex} / ${lb1.postIndex}, places (${lb0.postX.toFixed(1)}, ${lb0.postZ.toFixed(1)}) `
    + `(${lb1.postX.toFixed(1)}, ${lb1.postZ.toFixed(1)}), ${gap.toFixed(1)} m apart (width ${line.width} m)`);
  forefieldWallChecks();
}

// QA C77: the players close the inner gate V (x -73..-47 between two 28 m tower boxes, z 60) with 4 walls of 6 m (24 m;
// the 2 m left are narrower than a mech: radius 3.2 m); the player builds them from inside the gate's passage
const FF_V_WALLS = Object.freeze([-70, -64, -58, -52]);
const FF_V_WALL_Z = 60;
const FF_V_BUILDER = Object.freeze({ x: -60, z: 70 });
const FF_OUTSIDE = Object.freeze({ x: -20, z: 20 });   // on the belt between the gates and V: outside the closed gate
const FF_RESPAWN_SECONDS = 40;                         // respawn countdown + lift ride (max)
const FF_WALK_SECONDS = 50;                            // bunker -> the last line behind V (~140 m) with room
const FF_POST_NEAR = 10;                              // m: "at the post" (arriveDistance + the line's spread)
const FF_WALL_CLEAR = 63.5;                           // z: south of the walls (z 60.6) + nearly a mech radius

/**
 * C75 (QA C77): a bot whose post is walled off from where it stands (respawned in the bunker, gate V closed) falls back
 * to the post it can reach (its fallback: the last line behind V) instead of standing at the wall; a bot outside whose
 * post it can reach stays out there.
 */
function forefieldWallChecks() {
  const ff = data.forefield;
  const s = buildSim('c75-wall', { arena: ff, brains: true });
  const bot = s.mechs[1], br = s.brains[1];
  const wallT = s.world.defense.build.typeIndex.wall;
  s.defense.openMask = (1 << ff.portals.length) - 1;   // every portal open: the bot's post is a gate outside V
  upFromBunker(s);
  place(bot, FF_OUTSIDE.x, FF_OUTSIDE.z, 0);
  br.reset(s);
  place(s.player, FF_V_BUILDER.x, FF_V_BUILDER.z, 0);
  const walls = FF_V_WALLS.map((x) => buildNow(s, 0, wallT, x, FF_V_WALL_Z));
  const gate = br.gatePost;
  const outsideStays = br.postIndex === gate && gate >= 0 && ff.guardPosts[gate].portals.length > 0;
  // the walls close V for a mech: the gate post cannot be reached from the last line behind V
  const line = ff.guardPosts[gate]?.fallback ?? -1;
  const r = createMechReach(s);
  fillMechReach(s, r, ff.guardPosts[line].x, ff.guardPosts[line].z);
  const closed = r.ok && !mechReached(s, r, ff.guardPosts[gate].x, ff.guardPosts[gate].z);
  // the bot is destroyed, rides up in the bunker (behind the walls) and has to fall back to the line
  killMech(s, bot);
  stepEvents(s, null, FF_RESPAWN_SECONDS * s.hz, () => {}, () => bot.alive);
  const respawned = bot.alive;
  let minZ = Infinity;
  stepEvents(s, null, FF_WALK_SECONDS * s.hz, () => { minZ = Math.min(minZ, bot.z); });
  const atLine = Math.hypot(bot.x - ff.guardPosts[line].x, bot.z - ff.guardPosts[line].z) < FF_POST_NEAR;
  check(walls.every((w) => w >= 0) && closed && outsideStays && respawned && br.gatePost === gate && br.postIndex === line
    && atLine && minZ > FF_WALL_CLEAR,
  'C75 (QA C77): gate V walled off - a bot outside keeps its gate post, one respawned in the bunker falls back to the line behind V (never at the walls)',
  `walls ${walls.join(', ')}, V closed for mechs ${closed}, outside post ${outsideStays ? gate : 'lost'}, respawned ${respawned}, `
    + `post ${br.postIndex} (gate ${br.gatePost}, line ${line}), at (${bot.x.toFixed(1)}, ${bot.z.toFixed(1)}), northmost z ${minZ.toFixed(1)}`);
}

// ---- block C60: Defense - a broken arm stays, service at the building ----
const SVC_BOT_TICKS = ARENA_SIM.hz * 120;   // a bot from the Předpolí square to the service, repaired and back on its way
const SVC_BACK_M = 20;                       // ... after the service it walks this far away from where it stood
const SVC_SHIELD_HP = 200;                   // arm shield of the shielded test mech (as the C8 Defense check)
const SVC_NEAR_TICKS = 10;                   // a wave with a monster right next to the bot: it must not set off in this time
const SVC_WAVE_TICKS = ARENA_SIM.hz * 12;    // a wave with two broken bots: at most one on the way / servicing at a time

/** A press of the service button: one released tick, then held (the edge is what counts) */
function servicePress(sim, cmd) {
  cmd.service = false; sim.step(cmd);
  cmd.service = true; sim.step(cmd);
}

/** A copy of the first event of type for mech 0 (ev.a) in the last step, or null */
const lastEvent = (sim, type) => {
  for (let k = 0; k < sim.events.count; k++) if (sim.events.list[k].type === type && sim.events.list[k].a === 0) return { ...sim.events.list[k] };
  return null;
};

// ------------------------------------------------------------------------------------------------ block C61: weak spots

const WS_X = 0, WS_Z = 75;      // free ground of the old Defense arena (no obstacle within WS_RANGE)
const WS_RANGE = 18;            // shots start / end this far from the aim point
const WS_DAMAGE = 10;           // damage of one test shot (below every type's HP x its multiplier)
const WS_DET_TICKS = ARENA_SIM.hz * 60;
const WS_TICK_SHIFTS = 10;      // per-tick projectile check: start shifted by 0, 1/10 ... 10/10 of a tick segment
const WS_TICK_MAX = 60;         // ... ticks of flight at most (the head is WS_RANGE + 1 segment away)

/** A Defense sim with nobody moving and one monster of `typeId` (tier) at (WS_X, WS_Z) facing yaw; { s, m, type, tier } */
function weakSim(typeId, yaw = 0, tier = 0, patch = null) {
  const s = defenseSim(61, { allies: 0, brains: false, auto: false, patch: (d) => { isolated(d); return patch ? patch(d) : d; } });
  const def = s.world.defense;
  const slot = spawnMonster(s, def.typeIndex[typeId], tier, WS_X, WS_Z, yaw, -1);
  const m = s.monsters.list[slot];
  return { s, m, type: def.types[m.type], tier: def.tiers[m.tier] };
}

/**
 * A level shot of mech 0 through (x, y, z) along (dx, dz) (unit), from WS_RANGE before to WS_RANGE after the point, with
 * WS_DAMAGE applied as a projectile hit: { zone (raycast; -1 = no monster hit), c (HP taken), weak (EV_FLAG.WEAK) }
 */
function weakShot(s, x, y, z, dx, dz) {
  const hit = createHit();
  const sx = x - dx * WS_RANGE, sz = z - dz * WS_RANGE;
  castSegment(s, sx, y, sz, x + dx * WS_RANGE, y, z + dz * WS_RANGE, s.player.team, hit);
  if (hit.surface !== SURFACE.MONSTER) return { zone: -1, c: 0, weak: false };
  const zone = hit.zone;
  s.events.clear();
  s.applyHit(s.playerIndex, WS_DAMAGE, sx, sz, hit, true, true);
  for (let k = 0; k < s.events.count; k++) {
    const e = s.events.list[k];
    if (e.type === EV.HIT_MONSTER) return { zone, c: e.c, weak: (e.f & EV_FLAG.WEAK) !== 0 };
  }
  return { zone, c: 0, weak: false };
}

const spotOf = (w, k = 0) => weakSpotCenter(w.m, w.type, w.tier, k, { x: 0, y: 0, z: 0, r: 0 });
const fmtShot = (r) => `zone ${r.zone}, ${r.c} HP${r.weak ? ', WEAK' : ''}`;

function weakSpotChecks() {
  // data: every type has its spot, the global multiplier comes from data/defense.json
  const w0 = weakSim('thrall');
  const def = w0.s.world.defense;
  const mul = data.defense.weakSpot.damageMul;
  check(def.weakSpotMul === mul && def.types.every((t) => t.weakSpots.length === 1 && t.weakSpots[0].mul === mul && t.weakBound > 0)
    && def.tiers.every((t, i) => t.size === (data.defense.tiers.list[i].size ?? 1)),
  'C61: weak spots prepared from data (one per type, x weakSpot.damageMul, tier sizes)', `damageMul ${mul}`);

  // head shot vs body shot from the front: x damageMul
  const hc = spotOf(w0);
  const head = weakShot(w0.s, hc.x, hc.y, hc.z, 0, 1);
  const body = weakShot(w0.s, w0.m.x, w0.m.height * 0.3, w0.m.z, 0, 1);
  check(head.zone === 1 && head.weak && body.zone === 0 && !body.weak && head.c === body.c * mul && body.c === WS_DAMAGE,
    'C61: thrall - a shot into the head takes damageMul x the body shot (HIT_MONSTER has WEAK)', `head ${fmtShot(head)}; body ${fmtShot(body)}`);
  // from behind the head is hidden by the body (far side of the axis)
  const wb = weakSim('thrall');
  const hb = spotOf(wb);
  const back = weakShot(wb.s, hb.x, hb.y, hb.z, 0, -1);
  check(back.zone === 0 && !back.weak, 'C61: thrall - the same line from behind hits the body (the head is on the far side)', fmtShot(back));
  // heads inside the coarse body box count from the front (brute) and from behind for a head on the axis (caster)
  const wr = weakSim('brute');
  const rc = spotOf(wr);
  const brute = weakShot(wr.s, rc.x, rc.y, rc.z, 0, 1);
  const wc = weakSim('plasma');
  const cc = spotOf(wc);
  const casterBack = weakShot(wc.s, cc.x, cc.y, cc.z, 0, -1);
  check(brute.zone === 1 && brute.weak && casterBack.zone === 1 && casterBack.weak,
    'C61: heads inside the body box count (brute from the front, caster from behind)', `brute ${fmtShot(brute)}; caster ${fmtShot(casterBack)}`);
  // a multiplier changed in the data changes the damage (one value to tune)
  const w3 = weakSim('thrall', 0, 0, (d) => { d.weakSpot.damageMul = 3; return d; });
  const h3c = spotOf(w3);
  const h3 = weakShot(w3.s, h3c.x, h3c.y, h3c.z, 0, 1);
  check(h3.weak && h3.c === WS_DAMAGE * 3, 'C61: weakSpot.damageMul 3 in the data -> head shot x 3', fmtShot(h3));

  // spitter: the green sac is the weak spot, its head is not; a front shot at the body stays a body hit
  const ws = weakSim('spitter');
  const sc = spotOf(ws);
  const sac = weakShot(ws.s, sc.x, sc.y, sc.z, 0, -1);   // from behind (+Z side, the monster faces -Z)
  const st = ws.type;
  const headY = 0.66 * ws.m.height, headZ = ws.m.z - 0.8 * ws.m.radius;   // its head part (monsterShapes spitter)
  const sHead = weakShot(ws.s, ws.m.x, headY, headZ, 1, 0);   // across the head from the side
  const sFront = weakShot(ws.s, ws.m.x, ws.m.height * 0.5, ws.m.z, 0, 1);
  check(sac.zone === 1 && sac.weak && sHead.zone === 0 && !sHead.weak && sFront.zone === 0 && st.weakSpots[0].z > 0,
    'C61: spitter - the sac is weak, the head and a front body shot are not', `sac ${fmtShot(sac)}; head ${fmtShot(sHead)}; front ${fmtShot(sFront)}`);

  // turned monster (yaw 90 deg: faces -X): the head is on the -X side, a shot from -X hits it, the old head line does not
  const wy = weakSim('thrall', Math.PI / 2);
  const yc = spotOf(wy);
  const yHead = weakShot(wy.s, yc.x, yc.y, yc.z, 1, 0);
  const yOld = weakShot(wy.s, wy.m.x + 0.119 * wy.m.radius, yc.y, wy.m.z, 0, 1);   // where the head is at yaw 0, crossing
  // [C80] threshold 0.5 -> 0.4: the model's head is 0.478 radius ahead (was 0.714)
  check(yc.x < wy.m.x - 0.4 * wy.m.radius && Math.abs(yc.z - wy.m.z) < 0.2 * wy.m.radius && yHead.zone === 1 && yOld.zone === 0,
    'C61: yaw turns the weak spot with the monster', `centre ${(yc.x - wy.m.x).toFixed(2)} / ${(yc.z - wy.m.z).toFixed(2)} m; `
    + `front ${fmtShot(yHead)}; old line ${fmtShot(yOld)}`);

  // tier size moves / grows the spot (as the view draws the tier bigger)
  const wt = weakSim('thrall', 0, def.tiers.length - 1);
  const tc = spotOf(wt);
  const size = def.tiers[def.tiers.length - 1].size;
  check(Math.abs(tc.y - hc.y * size) < 1e-9 && Math.abs(tc.r - hc.r * size) < 1e-9, 'C61: the tier size scales the weak spot',
    `y ${hc.y.toFixed(2)} -> ${tc.y.toFixed(2)} m, r ${hc.r.toFixed(2)} -> ${tc.r.toFixed(2)} m (x ${size})`);

  // a type without weakSpots: only the body (no crash), and data without weakSpot.damageMul: x 1
  const wn = weakSim('thrall', 0, 0, (d) => { delete d.monsters.thrall.weakSpots; delete d.weakSpot; return d; });
  const nShot = weakShot(wn.s, hc.x, hc.y, hc.z, 0, 1);
  check(wn.type.weakSpots.length === 0 && wn.s.world.defense.weakSpotMul === 1 && nShot.zone === 0 && !nShot.weak && nShot.c === WS_DAMAGE,
    'C61: a type without weakSpots has only the body', fmtShot(nShot));

  // C61 review: a projectile is cast one tick at a time (projectiles.js, `ahead`); a head inside the body box must count
  // however the short tick segments fall (every weapon's speed, start shifted by 0..1 segment), a beam / strike that
  // ends inside the box before the head stays a body hit (ahead false)
  const speeds = Object.values(data.balance.weapons).map((wp) => wp.projectileSpeed).filter((v) => v > 0);
  const tickRows = [];
  let tickOk = speeds.length > 0;
  for (const id of ['brute', 'tyrant_warden', 'plasma']) {
    const wt2 = weakSim(id);
    const c2 = spotOf(wt2);
    const hit = createHit();
    let zones = '';
    for (const speed of speeds) {
      const len = speed / ARENA_SIM.hz;
      for (let k = 0; k <= WS_TICK_SHIFTS; k++) {
        let z = c2.z - WS_RANGE - (len * k) / WS_TICK_SHIFTS;
        let zone = -1;
        for (let n = 0; n < WS_TICK_MAX && zone < 0; n++, z += len) {
          if (castSegment(wt2.s, c2.x, c2.y, z, c2.x, c2.y, z + len, wt2.s.player.team, hit, true)) {
            zone = hit.surface === SURFACE.MONSTER ? hit.zone : -2;
          }
        }
        if (zone !== 1) { tickOk = false; zones += ` ${speed}m/s+${k}/${WS_TICK_SHIFTS}:zone ${zone}`; }
      }
    }
    // a strike ending 0.1 m inside the box (head farther in): body
    const boxZ = wt2.m.z - wt2.m.radius;
    castSegment(wt2.s, c2.x, c2.y, boxZ - 5, c2.x, c2.y, boxZ + 0.1, wt2.s.player.team, hit);
    const strikeBody = hit.surface === SURFACE.MONSTER && hit.zone === 0;
    if (!strikeBody) tickOk = false;
    tickRows.push(`${id}${zones || ' all zone 1'}; strike ${strikeBody ? 'body' : `zone ${hit.zone}`}`);
  }
  check(tickOk, 'C61: projectiles cast per tick hit heads inside the body box from the front (every speed / shift); strikes ending short hit the body',
    `speeds ${speeds.join(' / ')} m/s; ${tickRows.join('; ')}`);

  // determinism with weak spots in play: 2 runs with 4 bots, same hashes
  const detRun = () => {
    const s = defenseSim('weakspot-det', { patch: (d) => { d.core.hp *= 20; d.waves.firstBreak = 3; return d; } });
    const hashes = [];
    let weak = 0;
    for (let i = 0; i < WS_DET_TICKS && s.phase === PHASE.PLAYING; i++) {
      s.step(null);
      for (let k = 0; k < s.events.count; k++) if (s.events.list[k].type === EV.HIT_MONSTER && (s.events.list[k].f & EV_FLAG.WEAK)) weak++;
      if (s.tick % HASH_EVERY === 0) hashes.push(s.stateHash());
    }
    return { hashes, weak };
  };
  const da = detRun(), db = detRun();
  const diff = da.hashes.findIndex((h, i) => h !== db.hashes[i]);
  check(diff === -1 && da.hashes.length === db.hashes.length && da.weak === db.weak, 'C61: 2 Defense runs with weak spots give the same hashes',
    `${da.hashes.length} samples, ${da.weak} weak spot hits by the bots`);
}

function serviceChecks() {
  // data: arm rule, service, the longer break (map with its own waves too)
  const s = defenseSim(60, { allies: 0, brains: false, auto: false, patch: isolated });
  const def = s.world.defense, svc = def.service, raw = data.defense.service;
  const ffDef = forefieldSim(60, { allies: 0, brains: false, auto: false, patch: isolated }).world.defense;
  check(def.armBreaks && s.player.armsBreak && svc && svc.radius === raw.radius && svc.rate === raw.rate && svc.cap === raw.cap
    && svc.armUsableAt === raw.armUsableAt && def.waves.breakSeconds === 16 && ffDef.waves.breakSeconds === 16 && !!ffDef.service,
  'C60: Defense data - arms break, service section, break between waves 16 s (Předpolí too)',
  `radius ${svc?.radius} m, rate ${svc?.rate} / s, cap ${svc?.cap}, arm usable at ${svc?.armUsableAt}`);

  // Defense: an arm at 0 HP stays (hit tests), its weapon stops, hits on it go to the torso
  const p = s.player;
  const ax = p.arms.findIndex((a) => a.weapon.magazine > 0 && !(a.weapon.lockTime > 0));
  const pi = p.arms[ax].mount.part;
  const torso = p.def.corePart;
  destroyPart(s, p, p.def.parts[pi].id);
  let pe = null;
  for (let k = 0; k < s.events.count; k++) if (s.events.list[k].type === EV.PART_DESTROYED && s.events.list[k].b === pi) pe = { ...s.events.list[k] };
  const fire = createCommand();
  fire.fireLeft = true; fire.fireRight = true; fire.aimYaw = p.legYaw;
  const counts = stepCount(s, fire, ARENA_SIM.hz);
  p.shield = 0;
  const t0 = p.partHp[torso];
  damageMech(s, p, pi, 30, -1, p.x, p.z, p.x, p.def.parts[pi].cy, p.z);
  check(pe && pe.u === 1 && partPresent(p, pi) && p.partHp[pi] === 0 && !p.arms[ax].alive && !counts[`fire:0:${ax}`]
    && Math.abs(t0 - p.partHp[torso] - 30) < 1e-9,
  'C60: Defense - an arm at 0 HP breaks (PART_DESTROYED u = 1), stays in hit tests, its weapon stops, a hit on it takes the torso',
  `torso ${t0.toFixed(0)} -> ${p.partHp[torso].toFixed(0)}, shots of the arm ${counts[`fire:0:${ax}`] || 0}`);
  // Battle: the arm falls off as before
  const bt = duelSim(60, { enemies: 1 }, false, false);
  const bp = bt.player;
  destroyPart(bt, bp, bp.def.parts[pi].id);
  let bpe = null;
  for (let k = 0; k < bt.events.count; k++) if (bt.events.list[k].type === EV.PART_DESTROYED && bt.events.list[k].b === pi) bpe = { ...bt.events.list[k] };
  check(!bp.armsBreak && bpe && bpe.u === 0 && !partPresent(bp, pi), 'C60: Battle - the arm still falls off (gone from hit tests, u = 0)');

  // service only in the zone: the spawn of the old arena is outside, a press there does nothing
  const cmd = createCommand();
  cmd.aimYaw = p.legYaw;
  const outside = !inServiceZone(def, p.x, p.z);
  servicePress(s, cmd);
  const noStart = !p.servicing && !lastEvent(s, EV.SERVICE_START);
  cmd.service = false; s.step(cmd);
  place(p, def.core.x, def.core.maxZ + svc.radius / 2, Math.PI);
  cmd.aimYaw = Math.PI;
  servicePress(s, cmd);
  const startTick = s.tick;
  check(outside && noStart && p.servicing && !!lastEvent(s, EV.SERVICE_START), 'C60: the service starts only in the zone at the building',
    `spawn ${distToBox(p.spawn.x, p.spawn.z, def.core).toFixed(1)} m from the building, zone ${svc.radius} m`);

  // in the service: full forward / side step / sprint / fire held - it stands, turns on the spot, does not fire
  const push = createCommand();
  push.service = true;   // still held: no new press
  push.throttle = 1; push.strafe = 1; push.sprint = true; push.turn = 1; push.fireLeft = true; push.fireRight = true;
  push.aimYaw = wrapAngle(Math.PI + 0.6);
  const x0 = p.x, z0 = p.z, yaw0 = p.legYaw, tw0 = p.twist;
  let restoredAt = -1, restoreEv = null;
  const pc = {};
  stepEvents(s, push, ARENA_SIM.hz, (e) => {
    if (e.type === EV.FIRE && e.b === 0) pc.fire = (pc.fire || 0) + 1;
    if (e.type === EV.ARM_RESTORED && e.a === 0 && restoredAt < 0) { restoredAt = s.tick; restoreEv = { ...e }; }
  });
  check(p.servicing && Math.hypot(p.x - x0, p.z - z0) < 1e-9 && Math.abs(angleDiff(yaw0, p.legYaw)) > 0.1 && p.twist !== tw0 && !pc.fire,
    'C60: in the service the mech stands (full forward, side step, sprint ignored), turns on the spot and does not fire',
    `moved ${Math.hypot(p.x - x0, p.z - z0).toExponential(1)} m, legs turned ${angleDiff(yaw0, p.legYaw).toFixed(2)} rad, shots ${pc.fire || 0}`);
  // a hit does not interrupt it
  p.shield = 0;
  damageMech(s, p, torso, 20, -1, p.x, p.z, p.x, 5, p.z);
  s.step(push);
  const stillOn = p.servicing;
  // the arm comes back at armUsableAt with a full magazine
  const idle = createCommand();
  idle.service = true; idle.aimYaw = p.legYaw + p.twist;
  stepEvents(s, idle, 5 * ARENA_SIM.hz, (e) => {
    if (e.type === EV.ARM_RESTORED && e.a === 0 && restoredAt < 0) { restoredAt = s.tick; restoreEv = { ...e }; }
  }, () => restoredAt >= 0);
  const expect = Math.round((svc.armUsableAt / svc.rate) * s.hz);
  const arm = p.arms[ax];
  check(stillOn && restoredAt >= 0 && Math.abs(restoredAt - startTick - expect) <= 1 && restoreEv.b === pi && arm.alive
    && arm.ammo === arm.weapon.magazine && arm.reloadTimer === 0 && Math.abs(p.partHp[pi] - svc.armUsableAt * p.def.parts[pi].hp) < 1,
  'C60: a hit does not stop the service; the broken arm works again at armUsableAt with a full magazine (ARM_RESTORED)',
  `after ${restoredAt - startTick} ticks (expected ${expect}), arm ${p.partHp[pi].toFixed(1)} HP, ammo ${arm.ammo}/${arm.weapon.magazine}`);
  // ... and the restored arm fires once the service is over: end by the player (a second press)
  idle.service = false; s.step(idle);
  idle.service = true; s.step(idle);
  const endPlayer = lastEvent(s, EV.SERVICE_END);
  const after = stepCount(s, fire, ARENA_SIM.hz);
  check(!p.servicing && endPlayer && endPlayer.b === SERVICE_END.PLAYER && (after[`fire:0:${ax}`] || 0) > 0,
    'C60: a second press ends the service (reason player); the restored arm fires again', `shots ${after[`fire:0:${ax}`] || 0}`);
  // end by itself when everything is repaired up to the cap
  place(p, def.core.x, def.core.maxZ + svc.radius / 2, Math.PI);
  cmd.service = false;
  servicePress(s, cmd);
  const t1 = s.tick;
  const done = stepUntilEvent(s, cmd, 15 * ARENA_SIM.hz, (e) => e.type === EV.SERVICE_END && e.a === 0);
  const whole = p.def.parts.every((q, i) => Math.abs(p.partHp[i] - svc.cap * q.hp) < 1e-6);
  check(done && done.b === SERVICE_END.DONE && whole && !p.servicing && Math.abs(p.hp - p.maxHp) < 1e-6,
    'C60: the service ends by itself once every part is repaired up to the cap', done ? `after ${((done.tick - t1) / s.hz).toFixed(1)} s` : 'never');
  // a press with nothing to repair does nothing
  servicePress(s, cmd);
  check(!p.servicing, 'C60: nothing to repair - a press does not start the service');

  // end by destruction; the respawn clears the state
  cmd.service = false; s.step(cmd);
  destroyPart(s, p, p.def.parts[pi].id);
  servicePress(s, cmd);
  const wasOn = p.servicing;
  p.shield = 0;
  damageMech(s, p, torso, p.partHp[torso] + 1, -1, p.x, p.z, p.x, 5, p.z);
  s.step(cmd);
  const endDeath = lastEvent(s, EV.SERVICE_END);
  cmd.service = true;   // held through the respawn: no service after it, the flag clears
  stepEvents(s, cmd, (def.respawn.max + 2) * s.hz, () => {}, () => p.alive);
  check(wasOn && endDeath && endDeath.b === SERVICE_END.DESTROYED && p.alive && !p.servicing && !p.serviceHeld && p.arms.every((a) => a.alive),
    'C60: destruction ends the service (reason destroyed); the respawn clears the service state');
  log(`     C60 Defense pause between waves: ${def.waves.breakSeconds} s (Předpolí ${ffDef.waves.breakSeconds} s); `
    + `arm ${p.def.parts[pi].hp} HP usable after ${(svc.armUsableAt / svc.rate).toFixed(1)} s, whole after ${(svc.cap / svc.rate).toFixed(1)} s`);

  // a bot with a broken arm in the break walks to the service, gets the arm back and goes back to its post; deterministic
  const botRun = () => {
    const sb = forefieldSim('c60-bot', { allies: 0, patch: isolated });
    const bm = sb.player;
    upFromBunker(sb);   // C75: the arm is broken after the lift ride
    destroyPart(sb, bm, bm.def.parts[pi].id);
    let start = -1, restored = -1, end = null, sx = 0, sz = 0, away = 0;
    stepEvents(sb, null, SVC_BOT_TICKS, (e) => {
      if (e.a !== 0) return;
      if (e.type === EV.SERVICE_START && start < 0) { start = sb.tick; sx = bm.x; sz = bm.z; }
      if (e.type === EV.ARM_RESTORED && restored < 0) restored = sb.tick;
      if (e.type === EV.SERVICE_END && !end) end = { tick: sb.tick, b: e.b };
    }, () => {
      if (end) away = Math.hypot(bm.x - sx, bm.z - sz);
      return away > SVC_BACK_M;
    });
    return { sb, bm, start, restored, end, away, hash: sb.stateHash() };
  };
  const r1 = botRun(), r2 = botRun();
  check(r1.start > 0 && r1.restored > r1.start && r1.end && r1.end.b === SERVICE_END.DONE && r1.away > SVC_BACK_M
    && r1.bm.arms.every((a) => a.alive) && !r1.sb.brains[0].serviceGo,
  'C60: a bot with a broken arm goes to the service in the break, gets the arm back and walks back to its post',
  `service at ${(r1.start / ARENA_SIM.hz).toFixed(1)} s, arm at ${(r1.restored / ARENA_SIM.hz).toFixed(1)} s, done at ${r1.end ? (r1.end.tick / ARENA_SIM.hz).toFixed(1) : '-'} s`);
  check(r1.hash === r2.hash && r1.sb.tick === r2.sb.tick, 'C60: determinism - two runs of the bot service give the same state hash',
    `${r1.hash.toString(16)} / ${r2.hash.toString(16)}`);
  // during a wave (user 2026-12-10): not with a monster near it ...
  const sw = forefieldSim('c60-wave', { allies: 0, patch: isolated });
  upFromBunker(sw);   // C75
  startWave(sw, 1);
  destroyPart(sw, sw.player, sw.player.def.parts[pi].id);
  const swDef = sw.world.defense;
  spawnMonster(sw, swDef.typeIndex.thrall, 0, sw.player.x + 12, sw.player.z, 0, -1, DEF_HUGE_HP);
  stepEvents(sw, null, SVC_NEAR_TICKS, () => {});
  check(!sw.brains[0].serviceGo && !sw.player.servicing,
    'C60: during a wave a bot with a monster near it does not leave for the service');
  // ... and with none near, only one bot at a time (quiet radius 0 = never "near"; two broken bots)
  const ai = rules.defense.ai;
  const quiet = ai.serviceQuietRadius;
  let maxGo = 0, anyGo = 0, activeTicks = 0;
  try {
    ai.serviceQuietRadius = 0;
    const s2 = forefieldSim('c60-wave2', { allies: 1, patch: isolated });
    upFromBunker(s2);   // C75
    startWave(s2, 1);
    for (let k = 0; k < 2; k++) destroyPart(s2, s2.mechs[k], s2.mechs[k].def.parts[pi].id);
    for (let t = 0; t < SVC_WAVE_TICKS && s2.defense.phase === DEFENSE_PHASE.ACTIVE; t++) {
      s2.step(null);
      let go = 0;
      for (const b of s2.brains) if (b && b.serviceGo) go++;
      if (go > maxGo) maxGo = go;
      if (go > 0) anyGo++;
      activeTicks++;
    }
  } finally {
    ai.serviceQuietRadius = quiet;
  }
  check(maxGo === 1 && anyGo > 0, 'C60: during a wave with no monster near, only one bot at a time goes to the service',
    `most at once ${maxGo}, ticks with one on the way ${anyGo} of ${activeTicks} active`);

  // arm shield (user 2026-12-10): repaired too, but only once its arm is usable again (it comes back with the arm)
  const ss = defenseSim('c60-shield', { allies: 0, brains: false, auto: false, patch: isolated,
    balancePatch: (b) => { b.mechs.standard.armShields = [{ hp: SVC_SHIELD_HP, absorb: 0.5 }, null]; return b; } });
  const sp = ss.player;
  const sDef = ss.world.defense;
  const mp = sp.def.mounts[0].part;
  const hasShield = sp.def.mounts[0].shieldHp > 0;
  destroyPart(ss, sp, sp.def.parts[mp].id);
  sp.armShieldHp[0] = 0;
  place(sp, sDef.core.x, sDef.core.maxZ + sDef.service.radius / 2, Math.PI);
  const sc = createCommand();
  sc.aimYaw = Math.PI;
  servicePress(ss, sc);
  let shieldAtRestore = -1;
  const sDone = stepUntilEvent(ss, sc, 20 * ARENA_SIM.hz, (e) => {
    if (e.type === EV.ARM_RESTORED && e.a === 0 && e.b === mp && shieldAtRestore < 0) shieldAtRestore = sp.armShieldHp[0];
    return e.type === EV.SERVICE_END && e.a === 0;
  });
  const shieldStep = sDef.service.rate * SVC_SHIELD_HP / ss.hz;
  check(hasShield && sDone && sDone.b === SERVICE_END.DONE && shieldAtRestore >= 0 && shieldAtRestore <= shieldStep + 1e-9
    && Math.abs(sp.armShieldHp[0] - sDef.service.cap * SVC_SHIELD_HP) < 1e-6 && !needsRepair(sp, sDef.service),
  'C60: the service repairs the arm shield too, starting with the restored arm, up to the cap',
  `shield at the arm's return ${shieldAtRestore.toFixed(2)}, at the end ${sp.armShieldHp[0].toFixed(1)} / ${SVC_SHIELD_HP}`);

  // pushed out of the zone (user 2026-12-10): the service ends (reason zone)
  const sz = defenseSim('c60-zone', { allies: 0, brains: false, auto: false, patch: isolated });
  const zp = sz.player;
  const zDef = sz.world.defense;
  zp.shield = 0;
  damageMech(sz, zp, zp.def.corePart, 40, -1, zp.x, zp.z, zp.x, 5, zp.z);
  place(zp, zDef.core.x, zDef.core.maxZ + zDef.service.radius / 2, Math.PI);
  const zc = createCommand();
  zc.aimYaw = Math.PI;
  servicePress(sz, zc);
  const zOn = zp.servicing;
  place(zp, zDef.core.x, zDef.core.maxZ + zDef.service.radius + 5, Math.PI);   // as if shoved out
  sz.step(zc);   // still held: no new press
  const zEnd = lastEvent(sz, EV.SERVICE_END);
  check(zOn && zEnd && zEnd.b === SERVICE_END.ZONE && !zp.servicing,
    'C60: a mech pushed out of the zone ends its service (reason zone)', zEnd ? `reason ${zEnd.b}` : 'no end');

  // C60 QA: HP threshold = half the snapshot's HP quantum (rules), so the client's prediction on quantised HP decides alike
  const se = defenseSim('c60-eps', { allies: 0, brains: false, auto: false, patch: isolated });
  const ep = se.player;
  const eSvc = se.world.defense.service;
  const eps = rules.defense.serviceHpEps;
  const tp = ep.def.corePart;
  const top = eSvc.cap * ep.def.parts[tp].hp;
  place(ep, se.world.defense.core.x, se.world.defense.core.maxZ + eSvc.radius / 2, Math.PI);
  const ec = createCommand();
  ec.aimYaw = Math.PI;
  ep.partHp[tp] = top - eps * 0.8;   // within the threshold: rounds to the top in a snapshot
  const under = needsRepair(ep, eSvc);
  servicePress(se, ec);
  const startedUnder = ep.servicing || !!lastEvent(se, EV.SERVICE_START);
  ep.partHp[tp] = top - eps * 1.2;   // beyond it: a snapshot shows it damaged too
  const over = needsRepair(ep, eSvc);
  servicePress(se, ec);
  const startedOver = !!lastEvent(se, EV.SERVICE_START);   // 0.06 HP is repaired in one tick: START and END (DONE) together
  check(Math.abs(eSvc.hpEps - eps) < 1e-12 && eps >= 0.5 / NET_QUANT.hpScale - 1e-12 && !under && !startedUnder && over && startedOver,
    'C60 QA: service HP threshold = half the snapshot HP quantum (below it nothing to repair, beyond it the service starts)',
    `threshold ${eps} HP`);
}

// ---- block C27: spawn zones (District 7: data/arenas/district7.json from C28, else the proposal's fixture) ----
const SPAWN_SEEDS = 200;            // rolls per configuration
const SPAWN_PAIR_SEEDS = 20;        // team 1 v 1: seeds 1..this must give at least SPAWN_MIN_PAIRS different zone pairs
const SPAWN_MIN_PAIRS = 3;
const SPAWN_EPS = 1e-6;
const SPAWN_CONFIGS = [
  { label: 'teams 1 v 1', team: 1 }, { label: 'teams 2 v 2', team: 2 }, { label: 'teams 4 v 4', team: 4 },
  { label: 'solo duel 1 + 3 bots', enemies: 3 },
  { label: 'FFA 2', ffa: 2 }, { label: 'FFA 4', ffa: 4 }, { label: 'FFA 6', ffa: 6 }, { label: 'FFA 8', ffa: 8 },
];

function zoneMatch(cfg) {
  if (cfg.team) return resolveMatch(data.balance, 'duel', { mechs: teamRoster(cfg.team) });
  if (cfg.ffa) return resolveMatch(data.balance, 'ffa', { enemies: cfg.ffa - 1 });
  return resolveMatch(data.balance, 'duel', { enemies: cfg.enemies });
}

const zoneSim = (seed, match) => new ArenaSim({ balance: data.balance, arena: data.d7, match, rules, seed });

/** 2D distance from (x, z) to a prepared obstacle box (0 inside) */
function boxGap(x, z, b) {
  const dx = x < b.minX ? b.minX - x : x > b.maxX ? x - b.maxX : 0;
  const dz = z < b.minZ ? b.minZ - z : z > b.maxZ ? z - b.maxZ : 0;
  return Math.hypot(dx, dz);
}

/** One sees the other: eye height -> rules.spawn.targetHeight, static world, either way (the simulation's own test) */
function spawnPairSeen(sim, a, b, hit) {
  const eye = rules.mech.eyeHeight, th = rules.spawn.targetHeight;
  return !castSegment(sim, a.x, eye, a.z, b.x, th, b.z, TEAM.NONE, hit)
    || !castSegment(sim, b.x, eye, b.z, a.x, th, a.z, TEAM.NONE, hit);
}

/** Checks the current start of every mech against the C27 rules; tallies into acc */
// ------------------------------------------------------------------ block C74: building (Defense)
const BUILD_POINTS = 1000;        // enough points for every build check
const FAR_AWAY = { x: -100, z: -100 };   // mechs parked out of every check's way (no obstacle, far from monsters)
// a pocket round mech 0's spawn (0, 24) of data/arenas/defense.json, open to the north (z = 40, 14 m wide): one wall
// in the middle of its mouth cuts the spawn off the building, one at the side does not
const SPAWN_POCKET = [
  { x: -8, z: 28, w: 2, d: 24, h: 10 }, { x: 8, z: 28, w: 2, d: 24, h: 10 }, { x: 0, z: 15, w: 18, d: 2, h: 10 },
];
// a dead-end pocket at (0, 70..96), 16 m wide, open to the south (z = 70): three walls at z = 68.4 (x -9..9) close it
const MONSTER_POCKET = [
  { x: -9, z: 82, w: 2, d: 24, h: 10 }, { x: 9, z: 82, w: 2, d: 24, h: 10 }, { x: 0, z: 95, w: 20, d: 2, h: 10 },
];
const POCKET_WALLS = [-6, 0, 6];   // x of the walls at z = 68.4 (mech 0 builds them from (0, 60))

const withObstacles = (extra) => ({ ...data.defenseArena, obstacles: [...data.defenseArena.obstacles, ...extra] });

/** Defense sim for the build checks: mech 0 human, mech 1 an idle bot (no brain), nothing comes by itself */
function buildSim(seed, { arena = null, patch = null, brains = false } = {}) {
  const s = defenseSim(seed, { allies: 1, brains, auto: false, arena,
    patch: (d) => { isolated(d); return patch ? patch(d) : d; } });
  s.defense.points[0] = BUILD_POINTS;
  s.defense.points[1] = BUILD_POINTS;
  return s;
}

/** A command with a build op */
function opCmd(op, type = 0, x = 0, z = 0, rot = 0, target = -1) {
  const c = createCommand();
  c.buildOp = op; c.buildType = type; c.buildX = x; c.buildZ = z; c.buildRot = rot; c.buildTarget = target;
  return c;
}

/** One tick with command c for mech i (mech 0: the player command; others: sim.commands[i]) */
function stepAs(s, i, c) {
  if (i === 0) { s.step(c); return; }
  Object.assign(s.commands[i], c);
  s.step(createCommand());
}

const evCopies = (s) => { const a = []; for (let k = 0; k < s.events.count; k++) a.push({ ...s.events.list[k] }); return a; };
const evFind = (list, type, pred = () => true) => list.find((e) => e.type === type && pred(e)) ?? null;

/** A press of op by mech i (a tick without op first: the edge); returns that tick's events */
function issue(s, i, c) {
  stepAs(s, i, createCommand());
  stepAs(s, i, c);
  return evCopies(s);
}

/** Steps (mech i idle) until event type for structure / mech matches, max ticks; returns the event copy or null */
function waitEvent(s, i, type, pred, max) {
  for (let k = 0; k < max; k++) {
    stepAs(s, i, createCommand());
    for (let e = 0; e < s.events.count; e++) {
      const ev = s.events.list[e];
      if (ev.type === type && pred(ev)) return { ...ev, tick: s.tick };
    }
  }
  return null;
}

/** Mech i builds type at (x, z) rot from where it stands and waits until it is done; returns the structure slot or -1 */
function buildNow(s, i, type, x, z, rot = 0) {
  const evs = issue(s, i, opCmd(BUILD_OP.BUILD, type, x, z, rot));
  const st = evFind(evs, EV.BUILD_START, (e) => e.a === i);
  if (!st) return -1;
  const T = s.world.defense.build.types[type];
  return waitEvent(s, i, EV.STRUCTURE_DONE, (e) => e.a === st.b, Math.ceil(T.buildSeconds * s.hz) + 5) ? st.b : -1;
}

function waitFlow(s, max = 300) {
  for (let k = 0; k < max && flowRebuilding(s); k++) s.step(createCommand());
  return !flowRebuilding(s);
}

/** A monster of type id at (x, z) that stands still (speed 0) unless walk */
function testMonster(s, id, x, z, walk = false) {
  const slot = spawnMonster(s, s.world.defense.typeIndex[id], 0, x, z, 0, 0);
  if (slot >= 0 && !walk) s.monsters.list[slot].speed = 0;
  return slot;
}

function buildChecks() {
  // data, points at the start, who picks up crystals
  const s = buildSim(74);
  const b = s.world.defense.build;
  const p = s.player, m1 = s.mechs[1];
  const wallT = b.typeIndex.wall, gunT = b.typeIndex.turretGun, laserT = b.typeIndex.turretLaser;
  const fresh = defenseSim(74, { allies: 1, brains: false, auto: false, patch: isolated });
  check(b && s.crystals && s.structures && fresh.defense.points[0] === b.startPoints && fresh.defense.points[1] === b.startPoints
    && s.defense.human[0] === 1 && s.defense.human[1] === 0 && wallT >= 0 && gunT >= 0 && laserT >= 0
    && s.structures.capacity === (b.groups.reduce((a, g) => a + g.max, 0)) * s.mechs.length,
  'C74: build data prepared (3 structure types, limits), every mech starts with build.points.start, mech 0 human, mech 1 a bot',
  `start ${b.startPoints} points, pool ${s.structures.capacity} structures`);

  // building off (match option defenseBuild = false, user 2026-12-11): no points, crystals or structures; a build command
  // does nothing; the round runs like before C74
  const offBal = defenseBalance(isolated);
  const off = new ArenaSim({ balance: offBal, arena: data.defenseArena, rules, seed: 74, createBrain: null, autoPlayer: false,
    match: resolveMatch(offBal, 'defense', { allies: 1, defenseBuild: false }) });
  place(off.player, 0, 80, 0);
  const offEv = issue(off, 0, opCmd(BUILD_OP.BUILD, wallT, 0, 72, 0));
  const ko = testMonster(off, 'thrall', 40, 60);
  damageMonster(off, ko, 1e6, 0, 40, 2, 60);
  const offKill = evCopies(off);
  const buildTypes = new Set([EV.POINTS, EV.CRYSTAL_DROP, EV.BUILD_DENIED, EV.BUILD_START, EV.WORK_START]);
  check(off.match.defenseBuild === false && s.match.defenseBuild === true && off.structures === null && off.crystals === null
    && !off.defense.points && off.world.arena.obstacles.length === s.structures.base
    && ![...offEv, ...offKill].some((e) => buildTypes.has(e.type)) && off.player.work === 0,
  'C74: building off (match.defenseBuild false): no structures, points or crystals, a build command does nothing',
  `obstacles ${off.world.arena.obstacles.length}`);

  // crystals: a human picks one up, a bot does not, it vanishes after its life; a kill drops one (weak spot: more)
  place(p, 0, 80, 0); place(m1, -20, 85, 0);
  const pts0 = s.defense.points[0], pts1 = s.defense.points[1];
  dropCrystal(s, 2, 81, 3);
  dropCrystal(s, -20, 86, 4);
  const pick = waitEvent(s, 0, EV.CRYSTAL_PICK, () => true, 3);
  const exp = waitEvent(s, 0, EV.CRYSTAL_EXPIRE, () => true, Math.ceil(b.crystal.life * s.hz) + 2);
  check(pick && pick.b === 0 && s.defense.points[0] === pts0 + 3 && s.defense.points[1] === pts1 && exp && s.crystals.active === 0,
    'C74: a crystal is picked up by a human mech within pickRadius, not by a bot; an unpicked one vanishes after its life',
    `mech 0 ${pts0} -> ${s.defense.points[0]}, bot ${pts1} -> ${s.defense.points[1]}, expired at ${exp ? ((exp.tick - pick.tick) / s.hz).toFixed(1) : '-'} s`);
  const thrall = s.world.defense.typeIndex.thrall;
  const k1 = testMonster(s, 'thrall', 40, 60);
  damageMonster(s, k1, 1e6, 0, 40, 2, 60);
  const drop1 = evFind(evCopies(s), EV.CRYSTAL_DROP);
  const k2 = testMonster(s, 'thrall', 44, 60);
  damageMonster(s, k2, 1e6, 0, 44, 2, 60, EV_FLAG.WEAK);
  const drop2 = evCopies(s).filter((e) => e.type === EV.CRYSTAL_DROP).pop() ?? null;   // the second drop (no step between)
  check(drop1 && drop1.c === b.typePoints[thrall] && drop2 && drop2.c === b.typePoints[thrall] + b.weakPoints,
    'C74: a killed monster drops a crystal with its type\'s points, + weakSpot points for a weak-spot kill',
    `${drop1?.c} / ${drop2?.c}`);

  // a cleared wave gives every defender (the bot too) build.wavePoints
  const sw = buildSim(75);
  const w0 = [sw.defense.points[0], sw.defense.points[1]];
  startWave(sw, 1);
  let cleared = false;
  for (let i = 0; i < 60 * sw.hz && !cleared; i++) {
    for (const m of sw.monsters.list) if (m.alive) damageMonster(sw, m.slot, 1e9, -1, m.x, 1, m.z);
    sw.step(createCommand());
    for (let k = 0; k < sw.events.count; k++) if (sw.events.list[k].type === EV.WAVE_CLEARED) cleared = true;
  }
  check(cleared && sw.defense.points[0] === w0[0] + b.wavePoints && sw.defense.points[1] === w0[1] + b.wavePoints,
    'C74: a cleared wave gives every defender build.wavePoints (bots too)', `${w0[0]} -> ${sw.defense.points[0]}`);

  // denials (sim checks everything): points, range, obstacle, building, portal, spawn, limit, mech, monster, cut-off
  const sd = buildSim(76);
  const pd = sd.player;
  const core = sd.world.defense.core;
  const denyOf = (evs) => evFind(evs, EV.BUILD_DENIED, (e) => e.a === 0)?.b ?? BUILD_DENY.OK;
  const tryAt = (mx, mz, x, z, type = wallT, rot = 0) => { place(pd, mx, mz, 0); return denyOf(issue(sd, 0, opCmd(BUILD_OP.BUILD, type, x, z, rot))); };
  sd.defense.points[0] = 5;
  const dPoints = tryAt(0, 80, 0, 72);
  sd.defense.points[0] = BUILD_POINTS;
  const dRange = tryAt(0, 80, 0, 40);
  const dBlocked = tryAt(0, 62, 0, 53);
  const dCore = tryAt(0, core.maxZ + 10, 0, core.maxZ + 2);
  const dPortal = tryAt(0, -100, 0, -108);
  const dSpawn = tryAt(0, 38, 0, 28);
  const st = sd.structures;
  st.counts[b.types[wallT].group] = b.groups[b.types[wallT].group].max;   // mech 0's walls at the limit
  const dLimit = tryAt(0, 80, 0, 72);
  st.counts[b.types[wallT].group] = 0;
  place(sd.mechs[1], 0, 72, 0);
  const dMech = tryAt(0, 80, 0, 72);
  place(sd.mechs[1], FAR_AWAY.x, FAR_AWAY.z, 0);
  const km = testMonster(sd, 'runner', 0, 72);
  const dMonster = tryAt(0, 86, 0, 72);   // 14 m: the monster keeps its place (monsters keep their strike gap to a mech)
  damageMonster(sd, km, 1e9, -1, 0, 1, 72);
  const sp = buildSim(76, { arena: withObstacles(SPAWN_POCKET) });
  place(sp.player, 0, 34, Math.PI);
  const out = createPlace();
  const cutMid = checkPlace(sp, 0, wallT, 0, 41, 0, out);
  const cutSide = checkPlace(sp, 0, wallT, -4, 41, 0, out);
  const cutCmd = evFind(issue(sp, 0, opCmd(BUILD_OP.BUILD, wallT, 0, 41, 0)), EV.BUILD_DENIED);
  const codes = { dPoints, dRange, dBlocked, dCore, dPortal, dSpawn, dLimit, dMech, dMonster, cutMid, cutSide };
  check(dPoints === BUILD_DENY.POINTS && dRange === BUILD_DENY.RANGE && dBlocked === BUILD_DENY.BLOCKED && dCore === BUILD_DENY.CORE
    && dPortal === BUILD_DENY.PORTAL && dSpawn === BUILD_DENY.SPAWN && dLimit === BUILD_DENY.LIMIT && dMech === BUILD_DENY.MECH
    && dMonster === BUILD_DENY.MONSTER && st.active === 0 && sd.defense.points[0] === BUILD_POINTS,
  'C74: build denied (BUILD_DENIED code) without points / out of range / on an obstacle / at the building / portal / spawn / over the limit / on a mech / on a monster; nothing spent',
  Object.entries(codes).map(([k, v]) => `${k} ${v}`).join(', '));
  check(cutMid === BUILD_DENY.CUTOFF && cutSide === BUILD_DENY.OK && cutCmd && cutCmd.b === BUILD_DENY.CUTOFF,
    'C74: a wall that cuts a respawn point off the building is denied (CUTOFF); one that leaves a mech-wide gap is fine',
    `middle ${cutMid}, side ${cutSide}`);

  // building takes buildSeconds, costs at once, HP grows; a move interrupts it with a full refund; no shots while building
  const sb = buildSim(77);
  const pb = sb.player;
  place(pb, 0, 80, 0);
  place(sb.mechs[1], FAR_AWAY.x, FAR_AWAY.z, 0);
  const before = sb.defense.points[0];
  const evB = issue(sb, 0, opCmd(BUILD_OP.BUILD, wallT, 0, 72, 0));
  const start = evFind(evB, EV.BUILD_START, (e) => e.a === 0);
  const ws = start ? sb.structures.list[start.b] : null;
  const hp0 = ws ? ws.hp : 0;
  const startTick = sb.tick;
  const spent = before - sb.defense.points[0];
  // fire held + turning while building: stands, no shot
  const hold = createCommand();
  hold.fireLeft = true; hold.fireRight = true; hold.turn = 1; hold.aimYaw = 0.5;
  let shots = 0;
  const x0 = pb.x, z0 = pb.z;
  stepEvents(sb, hold, Math.round(sb.hz), (e) => { if (e.type === EV.FIRE && e.b === 0) shots++; });
  const still = Math.hypot(pb.x - x0, pb.z - z0) < 1e-9 && pb.work === WORK.BUILD;
  const done = waitEvent(sb, 0, EV.STRUCTURE_DONE, (e) => e.a === start?.b, 3 * sb.hz);
  const expectTicks = Math.round(b.types[wallT].buildSeconds * sb.hz);
  // the start tick already grows it by one tick (stepWork runs at the end of the tick of the command)
  const hpStart = b.types[wallT].hp * rules.defense.build.startHpShare;
  const hpTick = b.types[wallT].hp * (1 - rules.defense.build.startHpShare) / expectTicks;
  const okHp0 = Math.abs(hp0 - hpStart - hpTick) < 1e-6, okTicks = !!done && Math.abs(done.tick - startTick - expectTicks) <= 1;
  const okEnd = !!ws && Math.abs(ws.hp - ws.maxHp) < 1e-6 && ws.done && pb.work === WORK.NONE;
  check(start && spent === b.types[wallT].cost && okHp0 && okTicks && okEnd,
  'C74: a build costs at once, stands with startHpShare of its HP (+ one tick) and is done after buildSeconds (full HP)',
  `cost ${spent}, hp at start ${hp0.toFixed(3)} (expected ${(hpStart + hpTick).toFixed(3)}), ${done ? done.tick - startTick : '-'} ticks`
  + ` (expected ${expectTicks}), end hp ${ws?.hp} / ${ws?.maxHp}, done ${ws?.done}, work ${pb.work}`);
  check(still && shots === 0, 'C74: while building the mech stands, turns, and does not fire (fire held)', `shots ${shots}`);
  const wall1 = start?.b ?? -1;
  const before2 = sb.defense.points[0];
  const evI = issue(sb, 0, opCmd(BUILD_OP.BUILD, wallT, 6.5, 72.3, 0));
  const start2 = evFind(evI, EV.BUILD_START, (e) => e.a === 0);
  const snapped = start2 ? sb.structures.list[start2.b] : null;
  const snapOk = snapped && snapped.x === ws.x + 2 * ws.hw && snapped.z === ws.z;
  const go = createCommand();
  go.throttle = 1;
  sb.step(go);
  const evM = evCopies(sb);
  const end = evFind(evM, EV.WORK_END, (e) => e.a === 0);
  const removed = evFind(evM, EV.STRUCTURE_REMOVED, (e) => e.d === 0);
  check(start2 && snapOk && end && end.b === WORK_END.MOVE && removed && removed.b === REMOVE_REASON.INTERRUPTED
    && sb.defense.points[0] === before2 && !snapped.active && pb.z < z0,
  'C74: walls snap end to end; moving interrupts a build: the structure goes, the full cost comes back, the mech moves that tick',
  `snapped to (${snapped?.x}, ${snapped?.z}), points ${before2} -> ${sb.defense.points[0]}`);
  // demolish (own, finished): refundShare of the cost back
  const back = sb.defense.points[0];
  const evD = issue(sb, 0, opCmd(BUILD_OP.DEMOLISH, 0, 0, 0, 0, wall1));
  const dem = evFind(evD, EV.STRUCTURE_REMOVED, (e) => e.a === wall1);
  check(dem && dem.b === REMOVE_REASON.DEMOLISHED && Math.abs(sb.defense.points[0] - back - b.types[wallT].cost * b.refundShare) < 1e-9
    && !sb.structures.list[wall1].active && sb.world.arena.obstacles.length === sb.structures.base,
  'C74: demolishing an own finished structure returns refundShare of its cost (its box leaves the obstacles)',
  `+${(sb.defense.points[0] - back).toFixed(2)} points`);

  // repair: a foreign structure (mech 1's wall) and an own one; costs points per HP; stops without points
  const sr = buildSim(78);
  const pr = sr.player, r1 = sr.mechs[1];
  place(pr, FAR_AWAY.x, FAR_AWAY.z, 0);
  place(r1, 20, 80, 0);
  const rw = buildNow(sr, 1, wallT, 20, 72);
  const rs = rw >= 0 ? sr.structures.list[rw] : null;
  if (rs) damageStructure(sr, rw, rs.maxHp / 2, -1, 20, 1, 72);
  place(pr, 12, 76, 0);
  const rp0 = sr.defense.points[0];
  const hpA = rs ? rs.hp : 0;
  const evR = issue(sr, 0, opCmd(BUILD_OP.REPAIR, 0, 0, 0, 0, rw));
  const rStart = evFind(evR, EV.WORK_START, (e) => e.a === 0 && e.c === WORK.REPAIR);
  stepCount(sr, createCommand(), Math.round(sr.hz) - 1);
  const gained = rs ? rs.hp - hpA : 0;
  const paid = rp0 - sr.defense.points[0];
  const perHp = (b.types[wallT].cost / b.types[wallT].hp) * b.repair.costShare;
  sr.defense.points[0] = 0.3;
  const noPts = waitEvent(sr, 0, EV.WORK_END, (e) => e.a === 0, 3 * sr.hz);
  const ownRep = evFind(issue(sr, 1, opCmd(BUILD_OP.REPAIR, 0, 0, 0, 0, rw)), EV.WORK_START, (e) => e.a === 1);
  check(rStart && Math.abs(gained - b.repair.rate * rs.maxHp) < rs.maxHp * 0.02 && Math.abs(paid - gained * perHp) < 1e-6
    && noPts && noPts.b === WORK_END.NO_POINTS && sr.defense.points[0] < 1e-6 && ownRep,
  'C74: repair of a foreign structure (rate x maxHp per s, cost per HP from cost x costShare) stops without points; own structures too',
  `+${gained.toFixed(0)} HP in 1 s for ${paid.toFixed(2)} points, end ${noPts?.b}`);

  // turrets: fire only with a line of sight; aggro on the turret; the laser prefers a boss
  const sg = buildSim(79);
  place(sg.player, 32, 60, 0);
  place(sg.mechs[1], FAR_AWAY.x, FAR_AWAY.z, 0);
  const gun = buildNow(sg, 0, gunT, 32, 50);
  place(sg.player, FAR_AWAY.x + 10, FAR_AWAY.z, 0);
  const hidden = testMonster(sg, 'thrall', 32, 14);   // behind the pillar at (32, 32)
  let hiddenShots = 0, visibleShots = 0;
  stepEvents(sg, createCommand(), Math.round(1.5 * sg.hz), (e) => { if (e.type === EV.TURRET_FIRE && e.a === gun) hiddenShots++; });
  const visible = testMonster(sg, 'thrall', 45, 50);
  stepEvents(sg, createCommand(), Math.round(1.5 * sg.hz), (e) => { if (e.type === EV.TURRET_FIRE && e.a === gun && e.b === visible) visibleShots++; });
  const vm = sg.monsters.list[visible];
  check(gun >= 0 && hiddenShots === 0 && visibleShots > 0 && (vm.structure === gun || !vm.alive),
    'C74: a gun turret fires only at a monster it sees (not behind a pillar); the monster it hits goes for it',
    `hidden ${hiddenShots} shots, visible ${visibleShots} shots, monster.structure ${vm.structure}`);
  const sl = buildSim(80);
  place(sl.player, -32, 60, 0);
  place(sl.mechs[1], FAR_AWAY.x, FAR_AWAY.z, 0);
  const laser = buildNow(sl, 0, laserT, -32, 50);
  place(sl.player, FAR_AWAY.x + 10, FAR_AWAY.z, 0);
  const near = testMonster(sl, 'thrall', -20, 45);
  const boss = testMonster(sl, 'tyrant_warden', -32, 95);
  let beamOn = false, bossHit = 0;
  // 4 s: the turret starts facing -Z, the boss lies behind it (+Z): 180 deg at 60 deg/s = 3 s before the beam
  stepEvents(sl, createCommand(), Math.round(4 * sl.hz), (e) => {
    if (e.type === EV.TURRET_BEAM && e.a === laser && e.b === 1) beamOn = true;
    if (e.type === EV.HIT_MONSTER && e.a === boss && (e.f & EV_FLAG.BEAM)) bossHit++;
  });
  const ls = sl.structures.list[laser];
  check(laser >= 0 && beamOn && bossHit > 0 && ls.target === boss && sl.monsters.list[near].hp === sl.monsters.list[near].maxHp,
    'C74: the laser turret burns the boss before a nearer common monster', `target ${ls.target} (boss ${boss}), ${bossHit} beam ticks`);

  // a wall that closes the only way: the monster breaks it, then goes on; an open wall: walked round
  const sc = buildSim(81, { arena: withObstacles(MONSTER_POCKET), patch: (d) => { d.build.structures.wall.hp = 60; return d; } });
  place(sc.player, 0, 60, Math.PI);
  place(sc.mechs[1], FAR_AWAY.x, FAR_AWAY.z, 0);
  const cw = POCKET_WALLS.map((x) => buildNow(sc, 0, wallT, x, 68.4));
  place(sc.player, FAR_AWAY.x + 10, FAR_AWAY.z, 0);
  const flowDone = waitFlow(sc);
  const cm = testMonster(sc, 'thrall', 0, 86, true);
  let hitTick = -1, downTick = -1, outTick = -1;
  for (let i = 0; i < 60 * sc.hz && outTick < 0; i++) {
    sc.step(createCommand());
    for (let k = 0; k < sc.events.count; k++) {
      const e = sc.events.list[k];
      if (e.type === EV.STRUCTURE_HIT && e.b === cm && hitTick < 0) hitTick = sc.tick;
      if (e.type === EV.STRUCTURE_DESTROYED && downTick < 0) downTick = sc.tick;
    }
    if (downTick >= 0 && sc.monsters.list[cm].z < 64) outTick = sc.tick;
  }
  check(cw.every((x) => x >= 0) && flowDone && hitTick > 0 && downTick > hitTick && outTick > downTick,
    'C74: walls closing the only way: the monster (flow field through the expensive wall) breaks one, then walks on',
    `hit at ${(hitTick / sc.hz).toFixed(1)} s, down at ${(downTick / sc.hz).toFixed(1)} s, out at ${(outTick / sc.hz).toFixed(1)} s`);
  const so = buildSim(82);
  place(so.player, 75, 12, 0);
  place(so.mechs[1], FAR_AWAY.x, FAR_AWAY.z, 0);
  const ow = buildNow(so, 0, wallT, 75, 0, 1);
  place(so.player, FAR_AWAY.x + 10, FAR_AWAY.z, 0);
  const oFlow = waitFlow(so);
  const om = testMonster(so, 'thrall', 100, 0, true);
  let oHits = 0, passed = false;
  for (let i = 0; i < 20 * so.hz && !passed; i++) {
    so.step(createCommand());
    for (let k = 0; k < so.events.count; k++) if (so.events.list[k].type === EV.STRUCTURE_HIT) oHits++;
    if (so.monsters.list[om].x < 68) passed = true;
  }
  check(ow >= 0 && oFlow && passed && oHits === 0, 'C74: a wall with a free way round it is walked round (no strike at it)',
    `${oHits} hits, passed ${passed}`);

  // shots: a mech's shot passes over a wall, a monster's low shot hits it, a spitter's shot at a mech's centre passes over
  const sh = buildSim(83);
  const ph = sh.player;
  place(ph, 0, 80, 0);
  place(sh.mechs[1], FAR_AWAY.x, FAR_AWAY.z, 0);
  const hw = buildNow(sh, 0, wallT, 0, 72);
  const target = testMonster(sh, 'thrall', 0, 58);
  const eye = { x: 0, y: 0, z: 0 }, muz = { x: 0, y: 0, z: 0 };
  eyePosition(ph.x, ph.z, ph.legYaw + ph.twist, rules.mech, eye, sh.world.arena);
  muzzlePoint(sh, ph, ph.arms[0], eye, muz);
  const tm = sh.monsters.list[target];
  const mh = createHit();
  castSegment(sh, muz.x, muz.y, muz.z, tm.x, tm.height / 2, tm.z, ph.team, mh);
  const hs = sh.structures.list[hw];
  const hpBefore = hs.hp;
  sh.projectiles.spawn(0, 1.5, 60, 0, 0, 38, 2, TEAM.MONSTERS, -1, 18, WEAPON_KIND.acid);
  const low = waitEvent(sh, 0, EV.STRUCTURE_HIT, (e) => e.a === hw, sh.hz);
  const hpLow = hs.hp;
  const dz = ph.z - 60, dy = ph.def.aimY - 5.25;
  const l = Math.hypot(dz, dy);
  sh.projectiles.spawn(0, 5.25, 60, 0, (dy / l) * 38, (dz / l) * 38, 2, TEAM.MONSTERS, -1, 18, WEAPON_KIND.acid);
  const high = waitEvent(sh, 0, EV.STRUCTURE_HIT, (e) => e.a === hw, sh.hz);
  check(hw >= 0 && mh.surface === SURFACE.MONSTER && low && low.b === -1 && Math.abs(hpBefore - hpLow - 18) < 1e-6 && !high && hs.hp === hpLow,
    'C74: the wall (h 3.5 m) lets a mech\'s shot over it, stops a monster\'s low shot (damage), a spitter\'s shot at a mech passes over',
    `muzzle ${muz.y.toFixed(2)} m, mech ray hit surface ${mh.surface}, wall ${hpBefore} -> ${hpLow}`);

  // review V2: a melee monster at a wall with the mech right behind it (in its reach) strikes the wall, never the mech
  const sv = buildSim(87);
  place(sv.player, 0, 80, 0);
  place(sv.mechs[1], FAR_AWAY.x, FAR_AWAY.z, 0);
  const vw = buildNow(sv, 0, wallT, 0, 72);
  place(sv.player, 0, 77, 0);   // 4.4 m behind the wall
  const v2m = testMonster(sv, 'thrall', 0, 60, true);
  let wallHits = 0, mechHits = 0;
  stepEvents(sv, createCommand(), 8 * sv.hz, (e) => {
    if (e.type === EV.STRUCTURE_HIT && e.a === vw && e.b === v2m) wallHits++;
    if (e.type === EV.MONSTER_ATTACK && e.a === v2m && e.b >= 0) mechHits++;
  });
  check(vw >= 0 && wallHits > 0 && mechHits === 0,
    'C74 (review V2): a melee monster at a wall strikes the wall, not the mech right behind it (in its reach)',
    `${wallHits} wall hits, ${mechHits} strikes at the mech, monster at z ${sv.monsters.list[v2m].z.toFixed(1)}`);

  // bots: never build; one behind a wall line finds its way round (nav field), not stuck
  const sbot = buildSim(84, { brains: true });
  const bot = sbot.mechs[1];
  place(sbot.player, 0, 60, Math.PI);
  place(bot, FAR_AWAY.x, FAR_AWAY.z, 0);
  const lw = POCKET_WALLS.map((x) => buildNow(sbot, 0, wallT, x, 68.4));
  place(sbot.player, FAR_AWAY.x + 10, FAR_AWAY.z, 0);
  place(bot, 0, 77, 0);
  sbot.brains[1]?.reset(sbot);
  let crossed = -1, botOps = 0;
  for (let i = 0; i < 25 * sbot.hz && crossed < 0; i++) {
    sbot.step(createCommand());
    if (sbot.commands[1].buildOp !== 0) botOps++;
    if (bot.z < 64) crossed = sbot.tick;
  }
  const f = createNavField(sbot);
  const nd = { x: 0, z: 0 };
  const inWay = structureInWay(sbot, 0, 77, 0, 30, rules.mech.radius);
  const navOk = navDirection(sbot, f, 0, 77, 0, 30, nd);
  check(lw.every((x) => x >= 0) && crossed > 0 && botOps === 0 && inWay >= 0 && navOk,
    'C74: a bot behind a wall line walks round it (nav field over the mech grid) and never builds',
    `crossed after ${crossed > 0 ? ((crossed / sbot.hz) | 0) : '-'} s, way round (${nd.x.toFixed(2)}, ${nd.z.toFixed(2)})`);

  // determinism: two runs with building, a turret, demolish, moving and the flow field rebuild
  const det = (seed) => {
    const sim = defenseSim(seed, { allies: 1, brains: true, auto: false });
    place(sim.player, 0, 24, Math.PI);   // the builds below are within reach from here
    const hashes = [];
    for (let t = 1; t <= 1500; t++) {
      const c = createCommand();
      c.aimYaw = Math.PI;
      if (t >= 30 && t < 32) { c.buildOp = BUILD_OP.BUILD; c.buildType = wallT; c.buildX = 0; c.buildZ = 36; }
      if (t >= 100 && t < 102) { c.buildOp = BUILD_OP.BUILD; c.buildType = gunT; c.buildX = 8; c.buildZ = 34; }
      if (t >= 400 && t < 402) { c.buildOp = BUILD_OP.DEMOLISH; c.buildTarget = 0; }
      if (t >= 500 && t < 560) c.throttle = 1;
      if (t >= 900 && t < 960) c.throttle = -1;
      if (t === 20) sim.defense.points[0] = 200;
      sim.step(c);
      if (t % 30 === 0) hashes.push(sim.stateHash());
    }
    return { hashes, rebuilt: sim.structures.job.lastTicks, structures: sim.structures.nextId - 1 };
  };
  const da = det(85), db = det(85);
  check(da.hashes.join() === db.hashes.join() && da.rebuilt > 0 && da.structures >= 2,
    'C74: determinism - two runs with building, turret, demolish and the flow rebuild give the same state hashes',
    `${da.structures} structures, last flow rebuild ${da.rebuilt} ticks`);

  // time of the flow field rebuild (budget per tick: flowPopsPerTick / flowDirCellsPerTick)
  const tf = buildSim(86);
  place(tf.player, 0, 80, 0);
  const idleMs = [];
  for (let i = 0; i < 30; i++) { const t0 = performance.now(); tf.step(createCommand()); idleMs.push(performance.now() - t0); }
  issue(tf, 0, opCmd(BUILD_OP.BUILD, wallT, 0, 72, 0));
  const busyMs = [];
  for (let i = 0; i < 200 && flowRebuilding(tf); i++) { const t0 = performance.now(); tf.step(createCommand()); busyMs.push(performance.now() - t0); }
  const avg = (a) => a.reduce((x, y) => x + y, 0) / Math.max(1, a.length);
  const flow = tf.world.defense.flow;
  log(`<span class="dim">     C74 flow rebuild (${flow.cols}x${flow.cols} cells): ${tf.structures.job.lastTicks} ticks, step ${avg(busyMs).toFixed(3)} ms`
    + ` (max ${Math.max(0, ...busyMs).toFixed(3)}) vs idle ${avg(idleMs).toFixed(3)} ms</span>`);
  check(!flowRebuilding(tf) && tf.structures.job.lastTicks > 0 && tf.structures.job.lastTicks <= tf.hz,
    'C74: the flow field rebuild after a change is spread over ticks and done within 1 s', `${tf.structures.job.lastTicks} ticks`);
}

// ------------------------------------------------------------------ block C78: upgrades, death wipe, respawn between waves
const UPG_POINTS = 1000;                        // enough points for every purchase of the checks
const UPG_BOSS_TICKS = ARENA_SIM.hz * 60;       // at most this long until a boss wave's bosses left their portals
const UPG_RESPAWN_TICKS = ARENA_SIM.hz * 30;    // longer than the longest respawn delay (data respawn.max 20 s)
const UPG_CLEAR_TICKS = ARENA_SIM.hz * 5;       // a cleared wave turns to the break within this
const UPG_HASH_TICKS = ARENA_SIM.hz * 60;       // hash comparison runs (wave 1 starts after firstBreak, 45 s since C79)
const UPG_DET_TICKS = ARENA_SIM.hz * 40;        // determinism run with purchases, a death wipe and between-wave respawns
const UPG_EPS = 1e-9;
const UPG_SHOT_HEAT = 10;                       // heat of the test shot (below heat.max: no overheat clamp)
const UPG_PROTECT_S = 3600;                    // damage protection of the defender kept alive in the between-waves check
const upgNear = (a, b, eps) => Math.abs(a - b) <= eps;

/** Defense sim with the C78 match options opts; mech 0 human (auto false), bots without brains, nothing comes by itself */
function upgSim(seed, opts = {}, { allies = 1, brains = false, auto = false, patch = isolated } = {}) {
  const b = defenseBalance(patch);
  return new ArenaSim({ balance: b, arena: data.defenseArena, rules, seed, createBrain: brains ? createBrain : null, autoPlayer: auto,
    match: resolveMatch(b, 'defense', { allies, ...opts }) });
}

/** A command pressing upgrade op (branch + 1; 0 = none) */
function upgCmd(op) {
  const c = createCommand();
  c.upgrade = op;
  return c;
}

/** Mech 0 presses branch b (released the tick before); returns that tick's events */
const buyAs0 = (s, b) => issue(s, 0, upgCmd(b + 1));

/** Kills every living monster (owner mech 0) */
function killAllMonsters(s) {
  const list = s.monsters.list;
  for (let k = 0; k < list.length; k++) if (list[k].alive) damageMonster(s, k, 1e9, 0, list[k].x, 2, list[k].z);
}

/**
 * Starts boss wave `wave`, waits until its bosses are out and kills only them; returns the events of the next tick
 * (UPGRADES_UNLOCKED) and whether the wave was still running then (escort alive / waiting). Then clears the wave.
 */
function beatBoss(s, wave) {
  startWave(s, wave);
  for (let k = 0; k < UPG_BOSS_TICKS && s.defense.bossToSpawn > 0; k++) s.step(null);
  const list = s.monsters.list;
  for (let k = 0; k < list.length; k++) if (list[k].alive && list[k].boss) damageMonster(s, k, 1e9, 0, list[k].x, 2, list[k].z);
  s.step(null);
  const evs = evCopies(s);
  const running = s.defense.phase === DEFENSE_PHASE.ACTIVE;
  s.defense.toSpawn = 0;   // the escort: no more, the living ones killed -> the break
  killAllMonsters(s);
  for (let k = 0; k < UPG_CLEAR_TICKS && s.defense.phase !== DEFENSE_PHASE.BREAK; k++) s.step(null);
  return { evs, running };
}

/** Hashes every DEF_HASH_EVERY ticks of a run */
function hashRun(s, ticks, each = null) {
  const out = [];
  for (let t = 1; t <= ticks; t++) {
    s.step(each ? each(s, t) : null);
    if (t % DEF_HASH_EVERY === 0) out.push(s.stateHash());
  }
  return out;
}

function upgradeChecks() {
  // building off (and the C78 options off) = the hash of a world without the build / upgrades data (as before C74 / C78)
  const offRun = (patch) => {
    const b = defenseBalance(patch);
    const s = new ArenaSim({ balance: b, arena: data.defenseArena, rules, seed: 'c78-off', createBrain, autoPlayer: true,
      match: resolveMatch(b, 'defense', { allies: 3, defenseBuild: false }) });
    return { s, h: hashRun(s, UPG_HASH_TICKS) };
  };
  const withData = offRun(null);
  const without = offRun((d) => { delete d.build; delete d.upgrades; return d; });
  const firstDiff = withData.h.findIndex((h, i) => h !== without.h[i]);
  check(firstDiff === -1 && withData.s.upgrades === null && withData.s.crystals === null && withData.s.match.defenseDeathWipe === false
    && withData.s.match.defenseRespawnBetweenWaves === false && withData.s.defense.wave >= 1,
  'C78: building off (+ the C78 options off) = the same state hashes as a world without build / upgrades data',
  firstDiff === -1 ? `${withData.h.length} hashes, wave ${withData.s.defense.wave}` : `first difference at sample ${firstDiff}`);

  // data, locked before the boss of wave 10
  const s = upgSim('c78');
  const U = s.upgrades;
  const p = s.player;
  const def = U?.def;
  const br = (id) => def.branches.findIndex((x) => x.id === id);
  const dmgB = br('damage'), rateB = br('fireRate'), coolB = br('cooling');
  place(s.mechs[1], FAR_AWAY.x, FAR_AWAY.z, 0);
  s.defense.points[0] = UPG_POINTS;
  const locked = buyAs0(s, dmgB);
  check(!!U && U.branches === 3 && dmgB >= 0 && rateB >= 0 && coolB >= 0 && def.firstUnlockWave === 10 && def.unlockEveryBoss === 2
    && U.unlocked === 0 && upgradeLevel(s, 0, dmgB) === 0 && s.defense.points[0] === UPG_POINTS
    && !!evFind(locked, EV.UPGRADE_DENIED, (e) => e.a === 0 && e.b === UPGRADE_DENY.LOCKED && e.c === dmgB),
  'C78: upgrade data (3 branches, first at wave 10, 2 per boss); before the boss of wave 10 a purchase is refused (LOCKED)',
  `branches ${U?.branches}, unlocked ${U?.unlocked}`);

  // the boss of wave 10 beaten -> levels 1-2 open (while its escort still fights), level 3 refused
  const b10 = beatBoss(s, 10);
  const un10 = evFind(b10.evs, EV.UPGRADES_UNLOCKED);
  const pts0 = s.defense.points[0];
  const e1 = buyAs0(s, dmgB), e2 = buyAs0(s, dmgB), e3 = buyAs0(s, dmgB);
  const c1 = upgradeCost(def, 1), c2 = upgradeCost(def, 2);
  check(un10 && un10.a === 2 && un10.b === 0 && un10.c === 10 && b10.running && U.unlocked === 2
    && evFind(e1, EV.UPGRADE, (e) => e.a === 0 && e.b === dmgB && e.c === 1 && e.v === c1)
    && evFind(e2, EV.UPGRADE, (e) => e.c === 2) && evFind(e3, EV.UPGRADE_DENIED, (e) => e.b === UPGRADE_DENY.LOCKED)
    && upgradeLevel(s, 0, dmgB) === 2 && upgNear(s.defense.points[0], pts0 - c1 - c2, UPG_EPS) && c1 === 40 && c2 === 60,
  'C78: the boss of wave 10 opens levels 1-2 (escort still alive), bought for 40 + 60 points, level 3 refused',
  `unlocked ${U.unlocked}, damage level ${upgradeLevel(s, 0, dmgB)}, points ${pts0} -> ${s.defense.points[0]}`);

  // damage factor from the data, x the pilot's own bonus
  const base = p.def.pilot;
  const dmgOk = upgNear(pilotOf(p).damage, base.damage * (1 + def.branches[dmgB].perLevel * 2), UPG_EPS);

  // wave 20's boss -> levels 3-4
  const b20 = beatBoss(s, 20);
  const un20 = evFind(b20.evs, EV.UPGRADES_UNLOCKED);
  const e4 = buyAs0(s, dmgB);
  check(un20 && un20.a === 4 && un20.b === 2 && U.unlocked === 4 && evFind(e4, EV.UPGRADE, (e) => e.c === 3) && dmgOk,
    'C78: the boss of wave 20 opens levels 3-4; damage x (1 + perLevel x level) on top of the pilot',
    `unlocked ${U.unlocked}, damage x ${pilotOf(p).damage.toFixed(3)}`);

  // fire rate (cooldowns / reloads: energy.js fireRateFactor) and cooling (heat dissipation) changed by the data
  s.step(null);
  const fr0 = p.fireRateFactor;
  buyAs0(s, rateB);
  const fr1 = p.fireRateFactor;
  const heatDrop = () => { p.heat = 50; p.overheated = false; s.step(null); return 50 - p.heat; };
  const d0 = heatDrop();
  buyAs0(s, coolB);
  const d1 = heatDrop();
  const per = (b) => 1 + def.branches[b].perLevel;
  check(upgNear(fr1 / fr0, per(rateB), 1e-9) && upgNear(d1 / d0, per(coolB), 1e-9) && upgradeCooling(p) === per(coolB),
    'C78: fire rate (x fireRateFactor: cooldowns, reloads) and cooling (x heat dissipation) change by the data per level',
    `fire rate x ${(fr1 / fr0).toFixed(4)}, heat drop ${d0.toFixed(4)} -> ${d1.toFixed(4)}`);

  // cooling also cuts the heat of a shot (user 2026-12-11): data mods.heatPerShot per level, through heat.js addShotHeat
  // (the one path of mech.js shots, weapons.js melee and beam); a mech without upgrades keeps the full heat
  const shotMod = def.branches[coolB].mods.find((m) => m.mod === 'heatPerShot');
  const coolLv = upgradeLevel(s, 0, coolB);
  const shotHeat = (mech) => { mech.heat = 0; mech.overheated = false; addShotHeat(s, mech, UPG_SHOT_HEAT); return mech.heat; };
  const hUp = shotHeat(p), hPlain = shotHeat(s.mechs[1]);
  check(!!shotMod && shotMod.perLevel < 0 && coolLv === 1 && upgNear(upgradeShotHeat(p), 1 + shotMod.perLevel * coolLv, UPG_EPS)
    && upgNear(hUp, UPG_SHOT_HEAT * (1 + shotMod.perLevel * coolLv), 1e-9) && hPlain === UPG_SHOT_HEAT && upgradeShotHeat(s.mechs[1]) === 1,
  'C78: cooling also lowers the heat per shot (x 1 + data heatPerShot x level), a mech without upgrades keeps the full heat',
  `heat of a ${UPG_SHOT_HEAT} shot: ${hUp.toFixed(4)} (level ${coolLv}) vs ${hPlain}`);

  // death wipe off: the upgrades and points survive a respawn
  const lv = [dmgB, rateB, coolB].map((b) => upgradeLevel(s, 0, b));
  const ptsBefore = s.defense.points[0];
  killMech(s, p);
  const back = stepUntilEvent(s, null, UPG_RESPAWN_TICKS, (e) => e.type === EV.MECH_RESPAWN && e.a === 0);
  check(back && p.alive && [dmgB, rateB, coolB].every((b, k) => upgradeLevel(s, 0, b) === lv[k]) && s.defense.points[0] === ptsBefore
    && upgNear(pilotOf(p).damage, base.damage * (1 + def.branches[dmgB].perLevel * 3), UPG_EPS),
  'C78: "death wipes" off - the levels and points survive the destruction and the respawn', `levels ${lv.join('/')}`);

  // death wipe on: levels and points to 0 at the death, the mech's structures stand
  const w = upgSim('c78-wipe', { defenseDeathWipe: true });
  const wp = w.player;
  place(w.mechs[1], FAR_AWAY.x, FAR_AWAY.z, 0);
  place(wp, 0, 80, 0);
  w.defense.points[0] = UPG_POINTS;
  w.upgrades.unlocked = 2;
  buyAs0(w, dmgB);
  const wall = buildNow(w, 0, w.world.defense.build.typeIndex.wall, 0, 72);
  const lostPts = w.defense.points[0];
  killMech(w, wp);
  const lost = stepUntilEvent(w, null, 5, (e) => e.type === EV.UPGRADES_LOST && e.a === 0);
  check(wall >= 0 && lost && lost.b === 1 && upgNear(lost.c, lostPts, UPG_EPS) && upgradeLevel(w, 0, dmgB) === 0 && w.defense.points[0] === 0
    && pilotOf(wp) === wp.def.pilot && upgradeCooling(wp) === 1 && w.structures.list[wall].active,
  'C78: "death wipes" on - the destroyed mech loses its levels (back to the pilot) and points; its wall stands',
  `lost ${lost?.b} levels, ${lost?.c} points, wall ${wall}`);

  // review V2: death in the middle of an own build - the unfinished structure goes, its full refund is wiped with the
  // points (it used to come from stepWork after the wipe and survive)
  const wb = upgSim('c78-wipe-build', { defenseDeathWipe: true });
  const wbp = wb.player;
  place(wb.mechs[1], FAR_AWAY.x, FAR_AWAY.z, 0);
  place(wbp, 0, 80, 0);
  wb.defense.points[0] = UPG_POINTS;
  const startEvs = issue(wb, 0, opCmd(BUILD_OP.BUILD, wb.world.defense.build.typeIndex.wall, 0, 72));
  const bs = evFind(startEvs, EV.BUILD_START, (e) => e.a === 0);
  const building = !!bs && wbp.work === WORK.BUILD && wb.structures.list[bs.b].active && !wb.structures.list[bs.b].done;
  killMech(wb, wbp);
  const lostB = stepUntilEvent(wb, null, 5, (e) => e.type === EV.UPGRADES_LOST && e.a === 0);
  for (let k = 0; k < UPG_CLEAR_TICKS; k++) wb.step(null);   // no refund may come later
  check(building && lostB && upgNear(lostB.c, UPG_POINTS, UPG_EPS) && wb.defense.points[0] === 0 && wbp.work === WORK.NONE
    && !wb.structures.list[bs.b].active,
  'C78: "death wipes" on - death mid-build: the unfinished structure goes and its refund is wiped too (points stay 0)',
  `building ${building}, lost ${lostB?.c} points (had ${UPG_POINTS} before the build), points now ${wb.defense.points[0]}`);

  // respawn only between waves: a mech (and a bot) destroyed in a wave waits past its delay while a defender (mech 2,
  // protected far away) lives; both come back at the break
  const bw = upgSim('c78-bw', { defenseRespawnBetweenWaves: true }, { allies: 2 });
  place(bw.mechs[2], FAR_AWAY.x, FAR_AWAY.z, 0);
  bw.mechs[2].protect = UPG_PROTECT_S;
  startWave(bw, 1);
  bw.step(null);
  killMech(bw, bw.mechs[0]);
  killMech(bw, bw.mechs[1]);
  let early = false;
  for (let k = 0; k < UPG_RESPAWN_TICKS; k++) {
    bw.step(null);
    for (let e = 0; e < bw.events.count; e++) if (bw.events.list[e].type === EV.MECH_RESPAWN) early = true;
  }
  const waiting = respawnWaitsForBreak(bw, 0) && respawnWaitsForBreak(bw, 1) && bw.defense.phase === DEFENSE_PHASE.ACTIVE;
  bw.defense.toSpawn = 0;
  killAllMonsters(bw);
  const respawned = [-1, -1];
  let breakTick = -1;
  for (let k = 0; k < UPG_CLEAR_TICKS && (respawned[0] < 0 || respawned[1] < 0); k++) {
    bw.step(null);
    if (breakTick < 0 && bw.defense.phase === DEFENSE_PHASE.BREAK) breakTick = bw.tick;
    for (let e = 0; e < bw.events.count; e++) {
      const ev = bw.events.list[e];
      if (ev.type === EV.MECH_RESPAWN) respawned[ev.a] = bw.tick;
    }
  }
  check(!early && waiting && respawned[0] === breakTick && respawned[1] === breakTick && bw.mechs.every((m) => m.alive),
    'C78: "respawn only between waves" - while a defender lives, destroyed mechs (the bot too) wait past their delay, all come back at the start of the break',
    `break @${breakTick}, respawns @${respawned.join(', @')}`);

  // [C78 QA] no defender alive (solo without bots): the normal delay during the wave - the last monster could keep the wave
  // going for ever (coordinator's decision)
  const solo = upgSim('c78-bw-solo', { defenseRespawnBetweenWaves: true }, { allies: 0 });
  startWave(solo, 1);
  solo.step(null);
  killMech(solo, solo.player);
  solo.step(null);
  const soloDue = solo.defense.respawnTick[0];
  const soloWaits = respawnWaitsForBreak(solo, 0);
  const rs = stepUntilEvent(solo, null, UPG_RESPAWN_TICKS, (e) => e.type === EV.MECH_RESPAWN && e.a === 0);
  check(solo.mechs.length === 1 && !soloWaits && rs && rs.tick === soloDue && solo.defense.phase === DEFENSE_PHASE.ACTIVE,
    'C78: "respawn only between waves" with no defender alive (solo, no bots) - back after the normal delay in the running wave',
    `${solo.mechs.length} mech, due @${soloDue}, respawn @${rs?.tick}, phase ${solo.defense.phase}`);

  // off: the delay as before, during the wave (bots too)
  const nb = upgSim('c78-bw-off');
  startWave(nb, 1);
  nb.step(null);
  killMech(nb, nb.mechs[1]);
  nb.step(null);
  const due = nb.defense.respawnTick[1];
  const r1 = stepUntilEvent(nb, null, UPG_RESPAWN_TICKS, (e) => e.type === EV.MECH_RESPAWN && e.a === 1);
  check(r1 && r1.tick === due && nb.defense.phase === DEFENSE_PHASE.ACTIVE && !respawnWaitsForBreak(nb, 0),
    'C78: "respawn only between waves" off - a bot comes back after its delay in the running wave (as before)',
    `due @${due}, respawn @${r1?.tick}`);

  // determinism: purchases, a death wipe, between-wave respawns, bots - same seed + commands = same hashes
  const detRun = () => {
    const d = upgSim('c78-det', { defenseDeathWipe: true, defenseRespawnBetweenWaves: true }, { allies: 2, brains: true, patch: null });
    d.defense.points[0] = UPG_POINTS;
    d.upgrades.unlocked = 4;
    const presses = { 30: dmgB + 1, 60: rateB + 1, 90: coolB + 1, 120: dmgB + 1 };
    const cmd = createCommand();
    return hashRun(d, UPG_DET_TICKS, (sim, t) => {
      cmd.upgrade = presses[t] ?? 0;
      if (t === 300) killMech(sim, sim.player);
      return cmd;
    });
  };
  const ha = detRun(), hb = detRun();
  const dd = ha.findIndex((x, i) => x !== hb[i]);
  check(dd === -1, 'C78: determinism with upgrades, death wipe and respawn between waves', dd === -1 ? `${ha.length} hashes` : `first difference at sample ${dd}`);
}

function checkSpawnRoll(sim, cfg, acc, hit) {
  const arena = sim.world.arena;
  const zones = arena.spawnZones.zones;
  const roll = sim.spawnRoll;
  const sp = rules.spawn;
  const r = rules.mech.radius;
  const lim = arena.half - r + SPAWN_EPS;
  const mechs = sim.mechs;
  const team = !!cfg.team;
  for (let i = 0; i < mechs.length; i++) {
    const m = mechs[i];
    if (Math.abs(m.x) > lim || Math.abs(m.z) > lim) acc.outside++;
    for (const ob of arena.obstacles) if (boxGap(m.x, m.z, ob) < r - SPAWN_EPS) { acc.inObstacle++; break; }
    const z = zones[roll.zone[i]];
    if (!z || Math.abs(m.x - z.x) > z.w / 2 + SPAWN_EPS || Math.abs(m.z - z.z) > z.d / 2 + SPAWN_EPS) acc.outZone++;
    const face = z?.face ? z.faceYaw : Math.atan2(m.x, m.z);
    if (Math.abs(angleDiff(m.legYaw, face)) > sp.jitterDeg * Math.PI / 180 + SPAWN_EPS) acc.badYaw++;
  }
  if (team) {
    const zoneOf = [-1, -1];
    for (let i = 0; i < mechs.length; i++) {
      const t = mechs[i].team;
      if (zoneOf[t] < 0) zoneOf[t] = roll.zone[i];
      else if (zoneOf[t] !== roll.zone[i]) acc.teamSplit++;
    }
    if (zoneOf[0] === zoneOf[1]) acc.teamSplit++;
    acc.pairs.add(roll.pair);
  }
  for (let a = 0; a < mechs.length; a++) {
    for (let b = a + 1; b < mechs.length; b++) {
      const ma = mechs[a], mb = mechs[b];
      const d = Math.hypot(ma.x - mb.x, ma.z - mb.z);
      if (team && ma.team === mb.team) {
        acc.minMate = Math.min(acc.minMate, d);
        if (d < sp.mateGap - SPAWN_EPS) acc.mateClose++;
        continue;
      }
      acc.minFoe = Math.min(acc.minFoe, d);
      if (!team && d < sp.ffaMinDistance - SPAWN_EPS) acc.foeClose++;
      if (spawnPairSeen(sim, ma, mb, hit)) acc.seen++;
    }
  }
  acc.sumTries += roll.tries;
  acc.maxTries = Math.max(acc.maxTries, roll.tries);
}

const startsOf = (sim) => sim.mechs.map((m) => `${m.x.toFixed(4)},${m.z.toFixed(4)},${m.legYaw.toFixed(4)}`).join(' ');

function spawnZoneChecks() {
  const src = data.d7Source === 'data' ? 'data/arenas/district7.json' : 'proposal fixture (no data/arenas/district7.json yet)';
  log(`     C27 spawn zones on District 7: ${src}`);
  const hit = createHit();

  // same seed -> same starts; reset(seed) draws again, the old seed brings the old starts back
  const m4 = zoneMatch({ team: 2 });
  const s1 = zoneSim('c27', m4), s2 = zoneSim('c27', m4);
  const startA = startsOf(s1);
  check(startA === startsOf(s2) && s1.stateHash() === s2.stateHash(), 'C27: same seed -> same zone starts (2 v 2)');
  s1.reset('c27-b');
  const startB = startsOf(s1);
  s1.reset('c27');
  check(startB !== startA && startsOf(s1) === startA, 'C27: reset(seed) draws a new start, the same seed the same one');

  // the main sim.rng is untouched by the roll (own generator from seed ^ salt)
  let rngOk = true;
  for (const cfg of SPAWN_CONFIGS) {
    const sim = zoneSim(4242, zoneMatch(cfg));
    if (sim.rng.state !== new Rng(4242).state || !sim.spawnRoll) rngOk = false;
    sim.reset('another');
    if (sim.rng.state !== new Rng('another').state) rngOk = false;
  }
  check(rngOk, 'C27: the main sim.rng after reset is the same as without zones');

  // different seeds -> different pairs and points
  const pairs = new Set(), starts = new Set();
  const s11 = zoneSim(1, zoneMatch({ team: 1 }));
  for (let seed = 1; seed <= SPAWN_PAIR_SEEDS; seed++) {
    s11.reset(seed);
    pairs.add(s11.spawnRoll.pair);
    starts.add(startsOf(s11));
  }
  check(pairs.size >= SPAWN_MIN_PAIRS && starts.size === SPAWN_PAIR_SEEDS, 'C27: different seeds -> different zone pairs / points',
    `${pairs.size} pairs, ${starts.size} different starts in ${SPAWN_PAIR_SEEDS} seeds`);

  // 200 seeds per configuration: inside the arena and the zone, clear of obstacles, teams together, nobody in sight
  const t0 = performance.now();
  for (const cfg of SPAWN_CONFIGS) {
    const sim = zoneSim(1, zoneMatch(cfg));
    const acc = { outside: 0, inObstacle: 0, outZone: 0, badYaw: 0, teamSplit: 0, mateClose: 0, foeClose: 0, seen: 0,
      minMate: Infinity, minFoe: Infinity, sumTries: 0, maxTries: 0, pairs: new Set() };
    for (let seed = 1; seed <= SPAWN_SEEDS; seed++) {
      sim.reset(seed);
      checkSpawnRoll(sim, cfg, acc, hit);
    }
    const team = !!cfg.team;
    const n = sim.mechs.length;
    const ok = n === (team ? cfg.team * 2 : cfg.ffa ?? cfg.enemies + 1) && acc.outside === 0 && acc.inObstacle === 0
      && acc.outZone === 0 && acc.badYaw === 0 && acc.teamSplit === 0 && acc.mateClose === 0 && acc.foeClose === 0 && acc.seen === 0;
    check(ok, `C27: ${cfg.label}, ${SPAWN_SEEDS} seeds - inside arena / zone, clear of obstacles, `
      + (team ? 'team in one zone, mates >= mateGap, enemies hidden' : `all >= ${rules.spawn.ffaMinDistance} m apart, nobody in sight`),
    `${n} mechs; outside ${acc.outside}, in obstacle ${acc.inObstacle}, out of zone ${acc.outZone}, yaw ${acc.badYaw}, `
      + (team ? `split ${acc.teamSplit}, mates close ${acc.mateClose}, min mate ${acc.minMate.toFixed(1)} m, pairs ${acc.pairs.size}, `
        : `too close ${acc.foeClose}, `)
      + `seen ${acc.seen}, min enemy ${acc.minFoe.toFixed(1)} m, tries avg ${(acc.sumTries / SPAWN_SEEDS).toFixed(1)} max ${acc.maxTries}`);
  }
  log(`     C27: ${SPAWN_CONFIGS.length} x ${SPAWN_SEEDS} rolls in ${(performance.now() - t0).toFixed(0)} ms`);

  // modes that keep their points on a zone arena: targets (and Defense - coopSpawns, not on this arena)
  const tg = new ArenaSim({ balance: data.balance, arena: data.d7, match: resolveMatch(data.balance, 'targets'), rules, seed: 3 });
  const ps = data.d7.playerStart;
  check(tg.world.arena.spawnZones === null && tg.spawnRoll === null && (!ps || (tg.player.x === ps.x && tg.player.z === ps.z)),
    'C27: the targets mode on a zone arena keeps the fixed start');

  // old arenas without zones: starts exactly at the data points
  const deg = Math.PI / 180;
  const at = (m, p) => m.x === p.x && m.z === p.z && Math.abs(m.legYaw - (p.yawDeg ?? 0) * deg) < SPAWN_EPS;
  const d = duelSim(5, { enemies: 3 }, false, false);
  const duelOk = d.spawnRoll === null && d.world.arena.spawnZones === null && at(d.mechs[0], data.duel.playerStart)
    && d.mechs.slice(1).every((m, i) => at(m, data.duel.enemySpawns[i]));
  const tm = teamSim(5, 4, false);
  const teamOk = tm.spawnRoll === null && tm.mechs.every((m, i) => at(m, data.duel.teamSpawns[m.team][i % 4]));
  const ff = ffaSim(5, { enemies: 7 }, false, false);
  const ffaOk = ff.spawnRoll === null && ff.mechs.every((m, i) => at(m, data.duel.ffaSpawns[i]));
  d.reset(6); tm.reset(6); ff.reset(6);
  const againOk = at(d.mechs[0], data.duel.playerStart) && at(tm.mechs[0], data.duel.teamSpawns[0][0]) && at(ff.mechs[7], data.duel.ffaSpawns[7]);
  check(duelOk && teamOk && ffaOk && againOk, 'C27: arenas without zones start at their points as before (duel, 4 v 4, FFA 8, after reset)',
    `duel ${duelOk}, teams ${teamOk}, ffa ${ffaOk}, after reset ${againOk}`);
}

// ---- block C29a: map choice (balance.modes.<id>.arenas; resolveMatch accepts only those) ----

const MAP_CHOICE_TICKS = 300;   // 10 s of AI vs. AI on every map of duel / FFA (it builds and runs)

function mapChoiceChecks() {
  const b = data.balance;
  const duelIds = modeArenas(b, 'duel'), ffaIds = modeArenas(b, 'ffa');
  const fake = { modes: { a: { arena: 'x' }, b: { arena: 'x', arenas: ['y', RANDOM_ARENA, 'y', 'bad id', 'x'] }, c: { arena: 'x', arenas: [] } } };
  check(duelIds.includes('duel') && duelIds.includes('district7') && ffaIds.includes('district7')
    && modeArenas(b, 'targets').join() === b.modes.targets.arena && modeArenas(b, 'nope').length === 0
    && modeArenas(fake, 'a').join() === 'x' && modeArenas(fake, 'b').join() === 'y,x' && modeArenas(fake, 'c').join() === 'x',
  'C29a: modeArenas - the mode\'s arenas list (valid ids, no repeats, no "random"), else [arena]',
  `duel ${duelIds.join(',')}, ffa ${ffaIds.join(',')}`);
  const allowed = resolveMatch(b, 'duel', { arena: 'district7' }).arena === 'district7'
    && resolveMatch(b, 'ffa', { arena: 'district7' }).arena === 'district7'
    && resolveMatch(b, 'duel', { arena: 'duel' }).arena === 'duel'
    && resolveMatch(b, 'targets', { arena: 'targets' }).arena === 'targets';
  const refused = ['targets', 'defense', RANDOM_ARENA, '../balance', 'nope', 42, null].every((a) => resolveMatch(b, 'duel', { arena: a }).arena === b.modes.duel.arena)
    && resolveMatch(b, 'targets', { arena: 'district7' }).arena === b.modes.targets.arena;
  check(allowed && refused, 'C29a: resolveMatch takes an arena of the mode, any other id (foreign map, random, garbage) = the default');
  check(hasArenaChoice(b, 'duel') && hasArenaChoice(b, 'ffa') && !hasArenaChoice(b, 'targets') && !hasArenaChoice(b, 'defense')
    && keepArenaChoice(b, 'ffa', 'district7') === 'district7' && keepArenaChoice(b, 'targets', 'district7') === RANDOM_ARENA
    && keepArenaChoice(b, 'duel', 'nope') === RANDOM_ARENA
    && arenaChoiceIds(b, 'duel', RANDOM_ARENA).join() === duelIds.join() && arenaChoiceIds(b, 'duel', 'district7').join() === 'district7'
    && arenaChoiceIds(b, 'defense', RANDOM_ARENA).join() === b.modes.defense.arena,
  'C29a: map choice offered for duel / FFA (not targets / Defense), kept across modes that have the map, Random = every map');
  // every map of duel (player + 3 bots) and FFA (6 mechs) builds and runs
  const rows = [];
  let built = true;
  for (const [mode, options] of [['duel', { enemies: 3 }], ['ffa', { enemies: 5 }]]) {
    for (const id of modeArenas(b, mode)) {
      try {
        const match = resolveMatch(b, mode, { ...options, arena: id });
        const sim = new ArenaSim({ balance: b, arena: data.maps[id], match, rules, seed: 29, createBrain, autoPlayer: true });
        for (let i = 0; i < MAP_CHOICE_TICKS; i++) sim.step(null);
        const fine = match.arena === id && sim.mechs.length === match.mechs.length
          && sim.mechs.every((m) => Number.isFinite(m.x) && Number.isFinite(m.z));
        built = built && fine;
        rows.push(`${mode}/${id} ${sim.mechs.length} mechs${fine ? '' : ' BAD'}`);
      } catch (err) {
        built = false;
        rows.push(`${mode}/${id}: ${err?.message ?? err}`);
      }
    }
  }
  check(built, 'C29a: every map of duel and FFA builds and runs (AI vs. AI)', rows.join(', '));
}

// ---- block C45: a restarted round = a fresh simulation with the round's seed (replays, a client of round 2) ----
const RESTART_TICKS = 900;          // round 1 played before the restart (30 s: the AI has had targets, cover, goals)
const RESTART_CHECK_TICKS = 600;    // round 2 compared tick by tick with a fresh simulation of the same seed

/** Does a brain hold state that a fresh brain would not have (MechBrain cover point)? */
const brainCoverSet = (sim) => sim.brains.filter((b) => b?.cover && (b.cover.x !== 0 || b.cover.z !== 0)).length;

/**
 * make(seed, matchSeed): matchSeed undefined = seed. [C85 QA fix, verify defect 4] reset() keeps the match's first seed
 * (sim.matchSeed: the bots' slot sets), so the fresh simulation of round 2 gets round 1's matchSeed (as the tester replay
 * and a client of round 2 do).
 */
function restartRun(label, make) {
  const a = make('c45-round-1');
  for (let i = 0; i < RESTART_TICKS && a.phase === PHASE.PLAYING; i++) a.step(null);
  const coverBefore = brainCoverSet(a);
  a.reset('c45-round-2');
  const coverAfter = brainCoverSet(a);
  const b = make('c45-round-2', a.matchSeed);
  let first = a.stateHash() === b.stateHash() ? -1 : 0;
  for (let i = 1; i <= RESTART_CHECK_TICKS && first < 0; i++) {
    a.step(null);
    b.step(null);
    if (a.stateHash() !== b.stateHash()) first = i;
  }
  check(first < 0 && coverAfter === 0,
    `C45: ${label} - round 2 after reset(seed) = a fresh simulation of that seed (hash every tick)`,
    `${first < 0 ? `${RESTART_CHECK_TICKS} ticks equal` : `first mismatch at tick ${first}`}; brains with a cover point: `
    + `${coverBefore} before the reset, ${coverAfter} after`);
}

function restartChecks() {
  restartRun('duel 1 v 1 AI', (seed, ms) => duelSim(seed, {}, true, true, ms));
  restartRun('team 2 v 2 bots', (seed, ms) => teamSim(seed, 2, true, ms));
  restartRun('ffa 4 bots', (seed, ms) => ffaSim(seed, { enemies: 3 }, true, true, ms));
  restartRun('ffa 4 bots, District 7 (spawn zones)', (seed, ms) => new ArenaSim({ balance: data.balance, arena: data.d7,
    match: resolveMatch(data.balance, 'ffa', { enemies: 3 }), rules, seed, createBrain, autoPlayer: true, matchSeed: ms }));
  restartRun('Defense 2 bots', (seed, ms) => defenseSim(seed, { allies: 1, matchSeed: ms }));
  // C75 review D3: the bunker lift moved the mechs' spawns to their bays, so tick 0 after a reset differed
  restartRun('Defense Předpolí 2 bots (bunker lift, tick 0 included)', (seed, ms) => forefieldSim(seed, { allies: 1, matchSeed: ms }));
}

// ------------------------------------------------------------------ block C53: ceiling (bunker Shaft 9)
const CEILING_TEST_HEIGHT = 22;      // m, as data/arenas/vault.json
const CEILING_FLIGHT_SECONDS = 4;    // watch the shot this long after the launch
const CEILING_EPS = 0.01;            // m: impact on the slab's underside

/**
 * [C53] One cannon shot and one unlocked missile from the open duel lane, aimed up at the mech's full pitch (20°), in
 * the duel arena with `ceiling` (or without it): the world impacts { cannon, missile } as [surface, y, ground distance]
 */
function ceilingShots(ceiling) {
  const arena = ceiling ? { ...data.duel, ceiling } : data.duel;
  const s = new ArenaSim({ balance: data.balance, arena, rules, seed: 61,
    match: resolveMatch(data.balance, 'duel', { enemies: 1, playerWeapons: ['cannon', 'missiles'] }) });
  const p = s.player, e = s.mechs[1];
  place(p, LANE_X, LANE_Z, 0);
  place(e, LANE_X, LANE_Z - 80, Math.PI);
  const cmd = createCommand();
  cmd.aimYaw = 0; cmd.aimPitch = p.def.pitchUp;
  stepEvents(s, cmd, ARENA_SIM.hz / 2, () => {});   // settle the pitch
  const out = { cannon: [], missile: [] };
  const shoot = (key, arm, list) => {
    let fired = false;
    cmd[key] = true;
    stepEvents(s, cmd, ARENA_SIM.hz, (x) => { if (x.type === EV.FIRE && x.b === 0 && x.a === arm) fired = true; }, () => fired);
    cmd[key] = false;
    stepEvents(s, cmd, CEILING_FLIGHT_SECONDS * ARENA_SIM.hz, (x) => {
      if (x.type === EV.IMPACT || x.type === EV.MISSILE_HIT) list.push([x.a, x.y, Math.hypot(x.x - p.x, x.z - p.z)]);
    });
    return fired;
  };
  out.firedCannon = shoot('fireLeft', 0, out.cannon);
  out.firedMissile = shoot('fireRight', 1, out.missile);
  return { s, out };
}

/**
 * [C53] A locked missile (launched launchPitchDeg above the aim, homing down again) at the enemy 80 m down the lane
 * under the ceiling: the highest point of its flight and whether it hit the mech (it must stay under the ceiling)
 */
function lockedMissileApex(ceiling) {
  const s = new ArenaSim({ balance: data.balance, arena: { ...data.duel, ceiling }, rules, seed: 62,
    match: resolveMatch(data.balance, 'duel', { enemies: 1 }) });
  const p = s.player, e = s.mechs[1];
  place(p, LANE_X, LANE_Z, 0);
  place(e, LANE_X, LANE_Z - 80, Math.PI);
  const cmd = createCommand();
  cmd.aimYaw = 0; cmd.aimPitch = pitchTo(s, p, e);
  stepEvents(s, cmd, ARENA_SIM.hz / 2, () => {});
  cmd.lockTarget = true;
  stepEvents(s, cmd, 3 * ARENA_SIM.hz, () => {}, () => p.lockState === LOCK.LOCKED);
  const locked = p.lockState === LOCK.LOCKED;
  const arm = p.arms.findIndex((a) => a.mount.trigger === 'fireRight');
  let apex = 0, hitMech = false, hitCeiling = false, fired = false;
  const watch = () => {
    for (let i = 0; i < s.projectiles.count; i++) {
      const q = s.projectiles.list[i];
      if (q.owner === 0 && q.kind === WEAPON_KIND.missile && q.y > apex) apex = q.y;
    }
  };
  cmd.fireRight = true;
  stepEvents(s, cmd, ARENA_SIM.hz, (x) => { if (x.type === EV.FIRE && x.b === 0 && x.a === arm) fired = true; }, () => { watch(); return fired; });
  cmd.fireRight = false;
  stepEvents(s, cmd, CEILING_FLIGHT_SECONDS * ARENA_SIM.hz, (x) => {
    if (x.type === EV.MISSILE_HIT && x.d === 0) { if (x.a === SURFACE.MECH) hitMech = true; if (x.a === SURFACE.WALL) hitCeiling = true; }
  }, () => { watch(); return false; });
  return { locked, fired, apex, hitMech, hitCeiling };
}

/**
 * [C53] Ceiling in the simulation: an arena with `ceiling` gets one slab in `walls` (no other change); a shot and an
 * unlocked missile aimed up end on its underside, a sight cast straight up too; without it they fly on; Shaft 9
 * (once listed in balance arenas) has its ceiling, every other map none.
 */
// ---------------------------------------------------------------------------------------------------------------------
// block C106: the round island (data/arenas/isle.json `shape: "circle"` + `water`). The deep water is the mechs'
// boundary (deepRadius - mech radius) whatever moves them: walking straight / at a slant / side-stepping, a C86 jetpack
// flight, a push by another mech or a heavy monster; the shallows slow the legs (water.slow); square maps unchanged.
const ISLE_EPS = 1e-9;             // m: float slack of the circle clamp
const ISLE_WALK_SECONDS = 25;      // long enough to reach the water from where the mech starts
const ISLE_SPEED_SECONDS = 4;      // to full leg speed (accel) on land / in the shallows
const ISLE_SLOW_TOL = 0.01;        // speed ratio shallows / land within this of water.slow
const ISLE_RUN_TICKS = 900;        // determinism run (30 s)
const ISLE_FLIGHT_TICKS = 600;

/** Puts a mech at (x, z) facing yaw, standing (no leg speed), as if it had always stood there */
function placeStill(m, x, z, yaw) {
  place(m, x, z, yaw);
  m.speed = 0; m.strafeSpeed = 0; m.pitch = m.prevPitch = 0;
}

/** Isle duel: the player + one idle enemy (the island has no enemySpawns: one is added in the copy), no brains */
function isleSim(isle, seed, balance = data.balance, match = null) {
  const arena = { ...isle, enemySpawns: [{ x: 0, z: 60, yawDeg: 180 }] };
  const s = new ArenaSim({ balance, arena, match: match ?? resolveMatch(balance, 'duel', { enemies: 1 }), rules, seed });
  return s;
}

/** Steps `seconds` of one command; returns the largest distance of the player from the centre seen after any tick */
function isleWalk(s, cmd, seconds) {
  let maxR = 0;
  for (let i = 0; i < Math.round(seconds * ARENA_SIM.hz); i++) {
    s.step(cmd);
    maxR = Math.max(maxR, Math.hypot(s.player.x, s.player.z));
  }
  return maxR;
}

/**
 * [C134] How far a body of radius r at (x, z) is beyond the island boundary in its direction (deepRadiusAt - r; the
 * deep edge is irregular since C134, the circle deepRadius without water.deepShape): > 0 = beyond, <= 0 = inside
 */
const isleOver = (W, x, z, r) => Math.hypot(x, z) - (deepRadiusAt(W, x, z) - r);

/** [C134] isleWalk measuring the largest isleOver of the player after any tick (and where it ended) */
function isleWalkOver(s, cmd, seconds, W, r) {
  let over = -Infinity;
  for (let i = 0; i < Math.round(seconds * ARENA_SIM.hz); i++) {
    s.step(cmd);
    over = Math.max(over, isleOver(W, s.player.x, s.player.z, r));
  }
  return over;
}

async function islandChecks() {
  const load = async (p) => (await fetch(p)).json();
  const isle = await load('../data/arenas/isle.json');
  const W = prepareWater(isle);
  check(!!W && W.shoreRadius === isle.water.shoreRadius && W.deepRadius === isle.water.deepRadius && W.slow === isle.water.slow,
    'C106: prepareWater reads shape circle + water of isle.json', JSON.stringify(W));
  let threw = false;
  try { prepareWater({ id: 'bad', size: 100, shape: 'circle', water: { shoreRadius: 60, deepRadius: 40 } }); } catch { threw = true; }
  check(threw && prepareWater(data.duel) === null && prepareWater(data.forefield) === null,
    'C106: a broken water block throws; square maps (no shape) get no water');
  // [C134] the deep edge is irregular (water.deepShape, deepRadius .. deepMax): every boundary check takes the edge in the
  // body's own direction (isleOver / limAt); never nearer than the old circle W.deepRadius - r
  const r = rules.mech.radius;
  const limAt = (x, z) => deepRadiusAt(W, x, z) - r;

  const s0 = isleSim(isle, 3);
  check(!!s0.world.arena.water && s0.world.arena.water.deepRadius === W.deepRadius,
    'C106: buildWorld puts arena.water on the island (world.js: water: prepareWater(a))',
    s0.world.arena.water ? 'ok' : 'MISSING - the remaining island checks set it themselves');
  check(s0.world.arena.half === isle.size / 2 && isle.size / 2 >= W.deepMax,
    'C106: arena.half stays the square envelope of the circle', `half ${s0.world.arena.half}, deep ${W.deepRadius} .. ${W.deepMax}`);
  // until world.js prepares it (C105's file), the checks below give the prepared world the water themselves
  const sim = (seed, balance, match) => { const s = isleSim(isle, seed, balance, match); s.world.arena.water ??= prepareWater(isle); return s; };

  // helpers of the prepared water
  // [C134] deep water from the edge in that direction (0, -186 lies in the shallows where the edge is farther out); the
  // old circle deepRadius is never deep any more, beyond deepMax always
  const A0 = s0.world.arena;
  const southEdge = deepRadiusAt(W, 0, -1);
  check(!insideWater(A0, 0, 149) && insideWater(A0, 0, 151) && !inDeepWater(A0, 184, 0)
    && !inDeepWater(A0, 0, -(southEdge - 0.5)) && inDeepWater(A0, 0, -(southEdge + 0.5))
    && !inDeepWater(A0, W.deepRadius - 0.5, 0) && inDeepWater(A0, 0, -(W.deepMax + 1))
    && !insideWater(data.duel, 0, 1e6) && !inDeepWater(data.duel, 0, 1e6),
  'C106: insideWater / inDeepWater by the radii (false without water)', `south edge ${southEdge.toFixed(2)} m`);
  const body = { x: 300, z: -400 };
  const moved = clampToIsland(sim(1).world.arena, body, r);
  check(moved && Math.abs(Math.hypot(body.x, body.z) - limAt(body.x, body.z)) < 1e-6 && Math.abs(body.x * 400 + body.z * 300) < 1e-6
    && body.x > 0 && body.z < 0,
    'C106: clampToIsland pushes a body back along its radius to deepRadius - r', `${body.x.toFixed(2)}, ${body.z.toFixed(2)} (edge - r ${limAt(body.x, body.z).toFixed(2)})`);

  // walking into the sea: straight out (south), at a slant, side-stepping
  const cmd = createCommand();
  const walks = [
    { label: 'straight out (south)', x: 0, z: 128, yaw: Math.PI, set: (c) => { c.throttle = 1; c.sprint = true; } },
    { label: 'at a slant (30 deg off the radius, east)', x: 70, z: 70, yaw: -Math.PI / 2 - Math.PI / 12, set: (c) => { c.throttle = 1; c.sprint = true; } },
    { label: 'side-stepping (strafe left, west)', x: -100, z: 40, yaw: 0, set: (c) => { c.strafe = -1; } },
    { label: 'reverse (backing out, north)', x: 30, z: -110, yaw: Math.PI, set: (c) => { c.throttle = -1; } },
  ];
  for (const w of walks) {
    const s = sim(11);
    placeStill(s.player, w.x, w.z, w.yaw);
    const c = createCommand();
    w.set(c);
    c.aimYaw = w.yaw;
    const over = isleWalkOver(s, c, ISLE_WALK_SECONDS, W, r);   // [C134] against the edge in the mech's direction
    const end = Math.hypot(s.player.x, s.player.z), endLim = limAt(s.player.x, s.player.z);
    check(over <= ISLE_EPS && end >= endLim - 1, `C106: a mech walking ${w.label} stops at the deep water`,
      `beyond by at most ${over.toFixed(3)} m, end ${end.toFixed(2)} m, boundary there ${endLim.toFixed(2)} m`);
  }

  // pushed outward at the boundary by another mech and by a heavy monster: the clamp is the last step of collideBody
  {
    const s = sim(5);
    const p = s.player, o = s.mechs[1];
    // [C134] at the boundary in that direction (south +z / east +x: limAt there, not the old circle)
    const limS = limAt(0, 1), limE = limAt(1, 0);
    placeStill(p, 0, limS - 0.2, 0);
    placeStill(o, 0, limS - 0.2 - 2 * r + 1.5, 0);   // overlaps by 1.5 m on the inside
    collideBody({ rules, world: s.world, targets: [], mechs: [p, o], monsters: null }, p);
    check(isleOver(W, p.x, p.z, r) <= ISLE_EPS, 'C106: another mech cannot push a mech into the deep water',
      `${Math.hypot(p.x, p.z).toFixed(3)} m (boundary ${limS.toFixed(3)} m)`);
    placeStill(p, limE - 0.2, 0, 0);
    const monster = { alive: true, heavy: true, x: limE - 0.2 - r - 10 + 3, z: 0, radius: 10, height: 30 };
    collideBody({ rules, world: s.world, targets: [], mechs: [p], monsters: { list: [monster] } }, p);
    check(isleOver(W, p.x, p.z, r) <= ISLE_EPS, 'C106: a heavy monster cannot push a mech into the deep water',
      `${Math.hypot(p.x, p.z).toFixed(3)} m (boundary ${limE.toFixed(3)} m)`);
  }

  // shallows: the legs reach water.slow x their land speed
  {
    const s = sim(7);
    const c = createCommand();
    c.throttle = 1;
    placeStill(s.player, 0, 0, 0);
    c.aimYaw = 0;
    isleWalk(s, c, ISLE_SPEED_SECONDS);
    const land = s.player.speed;
    placeStill(s.player, 0, 160, -Math.PI / 2);   // shallows, walking east (tangential: stays in the shallows)
    c.aimYaw = -Math.PI / 2;
    isleWalk(s, c, ISLE_SPEED_SECONDS);
    const wet = s.player.speed, rr = Math.hypot(s.player.x, s.player.z);
    check(land > 0 && Math.abs(wet / land - W.slow) <= ISLE_SLOW_TOL && rr > W.shoreRadius && rr < W.deepRadius,
      'C106: the shallows slow the legs to water.slow', `land ${land.toFixed(2)} m/s, shallows ${wet.toFixed(2)} m/s (x ${(wet / land).toFixed(3)})`);
    check(waterSlowAt(data.duel, 0, 1e6) === 1 && waterSlowAt(s.world.arena, 0, 0) === 1,
      'C106: no slowdown on land and on maps without water');
  }

  // square map unchanged: walking into a corner of the duel arena still ends in the square's corner (beyond the circle
  // the island would allow), and the duel arena has no water
  {
    const s = duelSim(4, { enemies: 1 }, false, false);
    const half = s.world.arena.half;
    placeStill(s.player, half - 40, -(half - 40), -Math.PI / 4);   // facing north-east
    const c = createCommand();
    c.throttle = 1; c.sprint = true; c.aimYaw = -Math.PI / 4;
    isleWalk(s, c, ISLE_WALK_SECONDS);
    const e = half - r;
    check(!s.world.arena.water && Math.abs(s.player.x - e) < 1e-6 && Math.abs(s.player.z + e) < 1e-6,
      'C106: square maps keep the square edge (a mech reaches the corner)', `${s.player.x.toFixed(2)}, ${s.player.z.toFixed(2)} (edge ${e})`);
  }

  // jetpack flight (C86) aimed out to sea ends at the boundary
  try {
    const fetchRoot = async (p) => (await fetch(new URL(p, LOADOUT_ROOT_URL))).json();
    const [stats, loadoutData, models] = await Promise.all([
      fetchRoot(LOADOUT_DATA.stats), fetchRoot(LOADOUT_DATA.loadout), fetchRoot(LOADOUT_DATA.models)]);
    const catalog = buildCatalog({ stats, loadout: loadoutData, balance: data.balance, models });
    const base = { legs: 'Basic.legs', torso: 'Basic.torso', armL: 'Basic.arm', armR: 'Basic.arm' };
    const mk = (id, parts) => { const l = { ...base, ...parts }; return { id, loadout: makeLoadout('earth',l.legs, l.torso, l.armL, l.armR) }; };
    const { patch } = buildBalancePatch(catalog, [mk('isleJet', { torso: 'Jetpack.torso' }), mk('isleZ', {})]);
    const b = mergeBalancePatch(data.balance, patch);
    const match = resolveMatch(b, 'duel', { playerMech: 'isleJet', enemyMechs: ['isleZ'], enemies: 1 });
    const s = sim(9, b, match);
    const p = s.player;
    const c = createCommand();
    let ready = false;
    for (let i = 0; i < 600 && !ready; i++) { ready = activeStatus(s.world.act, p, 0) === ACT_STATUS.READY; if (!ready) s.step(c); }
    placeStill(p, 0, 128, Math.PI);   // facing south, just past the south building, the shallows 22 m ahead
    c.aimYaw = Math.PI; c.aimPitch = 0;
    c.ability1 = true; s.step(c); c.ability1 = false;
    const flew = p.actMove !== ACT_MOVE.NONE;
    // [C134] beyond the edge in the mech's own direction (isleOver), not the old circle
    let maxR = Math.hypot(p.x, p.z), over = isleOver(W, p.x, p.z, r);
    const track = () => { maxR = Math.max(maxR, Math.hypot(p.x, p.z)); over = Math.max(over, isleOver(W, p.x, p.z, r)); };
    for (let i = 0; i < ISLE_FLIGHT_TICKS && p.actMove !== ACT_MOVE.NONE; i++) { s.step(c); track(); }
    for (let i = 0; i < ARENA_SIM.hz; i++) { s.step(c); track(); }
    check(flew && over <= ISLE_EPS && p.alt === 0, 'C106: a jetpack flight out to sea ends at the deep water',
      `flew ${flew}, max ${maxR.toFixed(3)} m (beyond the edge by at most ${over.toFixed(3)} m), alt ${p.alt}`);
  } catch (err) {
    check(false, 'C106: jetpack flight check threw', String(err?.stack ?? err));
  }

  // determinism on the island (seeded random walk with sprint / side steps)
  const islandRun = (seed) => {
    const s = sim(seed);
    const rng = new Rng(seed ^ 0x106);
    const c = createCommand();
    for (let i = 0; i < ISLE_RUN_TICKS; i++) {
      if (i % 20 === 0) { c.throttle = rng.next() * 2 - 1; c.strafe = rng.next() * 2 - 1; c.turn = rng.next() * 2 - 1; c.sprint = rng.next() < 0.5; }
      s.step(c);
    }
    return s.stateHash();
  };
  const h1 = islandRun(21), h2 = islandRun(21);
  check(h1 === h2, 'C106: island determinism (same seed -> same hash)', `${h1.toString(16)} / ${h2.toString(16)}`);
}

function ceilingChecks() {
  const on = ceilingShots(CEILING_TEST_HEIGHT), off = ceilingShots(0);
  const a = on.s.world.arena, b = off.s.world.arena;
  const slab = a.walls[a.walls.length - 1];
  check(a.ceiling === CEILING_TEST_HEIGHT && a.walls.length === 5 && b.ceiling === null && b.walls.length === 4
    && slab.minY === CEILING_TEST_HEIGHT && slab.maxY === CEILING_TEST_HEIGHT + rules.sim.wallThickness
    && slab.minX < -a.half && slab.maxX > a.half && slab.minZ < -a.half && slab.maxZ > a.half,
  'C53: arena "ceiling" adds one slab over the whole square to walls (none without it)',
  `walls ${a.walls.length} / ${b.walls.length}, slab y ${slab.minY}..${slab.maxY}`);
  const onCeil = (list) => list.length === 1 && list[0][0] === SURFACE.WALL && Math.abs(list[0][1] - CEILING_TEST_HEIGHT) < CEILING_EPS;
  const fmt = (list) => (list.length ? list.map(([sf, y, d]) => `surface ${sf} at y ${y.toFixed(2)}, ${d.toFixed(0)} m`).join('; ') : 'no impact');
  check(on.out.firedCannon && onCeil(on.out.cannon), 'C53: a cannon shot aimed up (20°) ends on the ceiling',
    fmt(on.out.cannon));
  check(on.out.firedMissile && onCeil(on.out.missile), 'C53: an unlocked missile aimed up (20°) explodes on the ceiling',
    fmt(on.out.missile));
  check(off.out.firedCannon && off.out.firedMissile && off.out.cannon.length === 0 && off.out.missile.length === 0,
    'C53: without a ceiling the same shot and missile fly on (no impact)', `cannon: ${fmt(off.out.cannon)}, missile: ${fmt(off.out.missile)}`);
  const hit = createHit();
  const up = castSegment(on.s, LANE_X, 8, LANE_Z, LANE_X + 1, 60, LANE_Z, TEAM.NONE, hit);
  const free = !castSegment(off.s, LANE_X, 8, LANE_Z, LANE_X + 1, 60, LANE_Z, TEAM.NONE, hit);
  castSegment(on.s, LANE_X, 8, LANE_Z, LANE_X + 1, 60, LANE_Z, TEAM.NONE, hit);
  check(up && hit.surface === SURFACE.WALL && Math.abs(hit.y - CEILING_TEST_HEIGHT) < CEILING_EPS && free,
    'C53: a sight cast up ends on the ceiling (none without it)', `hit at y ${hit.y.toFixed(2)}`);
  const lm = lockedMissileApex(CEILING_TEST_HEIGHT);
  check(lm.locked && lm.fired && lm.hitMech && !lm.hitCeiling && lm.apex < CEILING_TEST_HEIGHT - 5,
    'C53: a locked missile (launched 18° up, homing) flies well under the 22 m ceiling and hits the mech 80 m away',
    `apex ${lm.apex.toFixed(1)} m, locked ${lm.locked}, hit mech ${lm.hitMech}, hit ceiling ${lm.hitCeiling}`);
  // every duel / FFA map: only Shaft 9 has a ceiling (the others are unchanged); Shaft 9 also when not listed yet
  const maps = { ...data.maps, vault: data.vault };
  const ceilings = Object.entries(maps).map(([id, arena]) => [id, new ArenaSim({ balance: data.balance, arena,
    match: resolveMatch(data.balance, 'duel', { arena: id }), rules, seed: 1 }).world.arena]);
  const bad = ceilings.filter(([id, w]) => (id === 'vault' ? w.ceiling !== CEILING_TEST_HEIGHT || w.walls.length !== 5
    : w.ceiling !== null || w.walls.length !== 4)).map(([id]) => id);
  check(bad.length === 0, 'C53: Shaft 9 (vault) has its 22 m ceiling, every other duel / FFA map none',
    `${ceilings.map(([id, w]) => `${id} ${w.ceiling ?? '-'}`).join(', ')}${data.maps.vault ? '' : ' (vault not in balance arenas yet)'}`);
  // Shaft 9 in an FFA of 8 bots: every mech starts in a room, under the ceiling; 60 s of play stay deterministic
  const vaultFfa = (seed) => new ArenaSim({ balance: data.balance, arena: data.vault,
    match: resolveMatch(data.balance, 'ffa', { enemies: 7 }), rules, seed, createBrain, autoPlayer: true });
  const v1 = vaultFfa(53), v2 = vaultFfa(53);
  const zones = data.vault.spawnZones.zones;
  const inRoom = v1.mechs.every((m) => zones.some((z) => Math.abs(m.x - z.x) <= z.w / 2 && Math.abs(m.z - z.z) <= z.d / 2));
  let same = true;
  for (let i = 0; i < 60 * ARENA_SIM.hz; i++) {
    v1.step(null); v2.step(null);
    if (v1.stateHash() !== v2.stateHash()) { same = false; break; }
  }
  check(inRoom && same, 'C53: Shaft 9 FFA (bots) - every mech spawns in a room; 60 s under the ceiling are deterministic',
    `in rooms ${inRoom}, same hashes ${same}, alive after 60 s ${v1.mechs.filter((m) => m.alive).length}/${v1.mechs.length}`);
}

// ------------------------------------------------------------------ block C79: first countdown, 'ready', intro route
const RDY_HASH_TICKS = ARENA_SIM.hz * 20;   // determinism runs: ready at RDY_PRESS_TICK, wave 1 inside the run
const RDY_PRESS_TICK = ARENA_SIM.hz * 3;
const RDY_SECOND_BREAK = 30;                // s: the between-waves break of the 'first countdown only' check
const RDY_ASPECT = 16 / 9;                  // route checks: a landscape screen
const RDY_EPS = 1e-6;
const RDY_MAPS = ['defense', 'forefield', 'district7_tdm'];

/** A command with ready = r */
function readyCmd(r) {
  const c = createCommand();
  c.ready = r;
  return c;
}

/** Defense sim of the data (firstBreak as in data/defense.json); mechs = match entries (no ai = human), nobody moves */
function readySim(seed, mechs, patch = (d) => { d.core.hp = DEF_HUGE_HP; return d; }) {
  const b = defenseBalance(patch);
  return new ArenaSim({ balance: b, arena: data.defenseArena, rules, seed, createBrain: null, autoPlayer: false,
    match: resolveMatch(b, 'defense', { mechs }) });
}

/** Hashes of a run where mech 0 presses ready at RDY_PRESS_TICK (null = never) */
function readyHashRun(press) {
  const s = readySim('c79-det', [{}, { ai: true }]);
  const on = readyCmd(true), off = readyCmd(false);
  return hashRun(s, RDY_HASH_TICKS, (sim, t) => (press !== null && t >= press ? on : off));
}

/** The flyover route of map id (Defense maps through defenseSim, the others with their mode) from the own mech's eye */
function introRouteOf(id) {
  let s;
  if (id === 'defense') s = defenseSim('c79-route', { allies: 0, brains: false, auto: false, patch: isolated });
  else if (id === 'forefield') s = defenseSim('c79-route', { allies: 0, brains: false, auto: false, patch: isolated, arena: data.forefield });
  else s = new ArenaSim({ balance: data.balance, arena: data.tdm, match: resolveMatch(data.balance, 'tdm'), rules, seed: 'c79-route' });
  const p = s.player;
  const yaw = p.legYaw + p.twist;
  const eye = eyePosition(p.x, p.z, yaw, MECH_SHAPE, { x: 0, y: 0, z: 0 }, s.world.arena);
  const map = buildMapPoints(s.world, { portalOrder: s.defense?.portalOrder ?? null, mechs: s.mechs.length, team: p.team });
  const boxes = introBoxes(s.world);
  const route = buildIntroRoute(s.world, map, { x: eye.x, y: eye.y, z: eye.z, yaw }, { boxes });
  return { s, map, boxes, route };
}

function introReadyChecks() {
  // data: the first countdown 45 s, 'everyone ready' 5 s
  const s1 = readySim('c79-a', [{}, { ai: true }]);
  const w = s1.world.defense.waves;
  check(data.defense.waves.firstBreak === 45 && w.readyBreak === 5 && s1.defense.timer === w.firstBreak
    && firstCountdown(s1) && s1.defense.readyHumans === 1,
  'C79: the first countdown is 45 s (data), readyBreak 5 s; humans = the player only (the bot does not count)',
  `timer ${s1.defense.timer}, readyBreak ${w.readyBreak}, humans mask ${s1.defense.readyHumans}`);

  // a bot's 'ready' does nothing; the single human's press -> 5 s (the bot is not waited for)
  s1.commands[1].ready = true;
  for (let i = 0; i < ARENA_SIM.hz; i++) s1.step(readyCmd(false));
  const afterBot = s1.defense.timer;
  s1.step(readyCmd(true));
  const rc = readyCounts(s1, {});
  check(afterBot > w.firstBreak - 1 - RDY_EPS && s1.defense.timer <= w.readyBreak && s1.defense.timer > w.readyBreak - 1
    && rc.on && rc.ready === 1 && rc.need === 1 && rc.own && rc.shortened,
  'C79: a bot\'s ready is ignored; the only human ready -> the countdown drops to readyBreak (bots not needed)',
  `after the bot ${afterBot.toFixed(2)} s, after ready ${s1.defense.timer.toFixed(2)} s, counts ${rc.ready}/${rc.need}`);

  // two humans: one ready is not enough; the press is latched (released later it still counts); both -> 5 s
  const s2 = readySim('c79-b', [{}, {}]);
  s2.step(readyCmd(false));   // [C79 review V1] ready counts after one not-ready command of the round (armed)
  s2.step(readyCmd(true));
  for (let i = 0; i < ARENA_SIM.hz; i++) s2.step(readyCmd(false));
  const one = readyCounts(s2, {});
  const t1 = s2.defense.timer;
  s2.commands[1].ready = true;
  s2.step(readyCmd(false));
  const both = readyCounts(s2, {});
  check(s2.defense.readyHumans === 3 && one.ready === 1 && one.need === 2 && !one.shortened && t1 > w.readyBreak
    && both.ready === 2 && both.shortened && s2.defense.timer <= w.readyBreak,
  'C79: two humans - one ready keeps the countdown, the press stays latched, both ready -> readyBreak',
  `one ${one.ready}/${one.need} (${t1.toFixed(1)} s), both ${both.ready}/${both.need} (${s2.defense.timer.toFixed(2)} s)`);

  // [C79 QA] a human whose command is AI-driven (network: dropped / left) does not count; its latch goes too
  const s2d = readySim('c79-b2', [{}, {}]);
  s2d.step(readyCmd(false));                       // both armed
  s2d.commands[1].ready = true;
  s2d.step(readyCmd(false));                       // mech 1 ready, the player not
  s2d.commands[1].aiDriven = true;                 // mech 1's player dropped: the AI drives it
  s2d.step(readyCmd(true));                        // the player alone is everyone now
  const dropped = readyCounts(s2d, {});
  check(dropped.need === 1 && dropped.ready === 1 && dropped.shortened && s2d.defense.timer <= w.readyBreak
    && s2d.defense.readyMask === 1,
  'C79: an AI-driven human (dropped player) is not waited for and loses its ready latch',
  `counts ${dropped.ready}/${dropped.need}, mask ${s2d.defense.readyMask}, ${s2d.defense.timer.toFixed(2)} s`);

  // [C79 review V1] restart after 'ready': a ready command carried over from the last round (the host repeating the
  // client's last command, a client frame before its resetRound) does not count until a not-ready command came
  const sr = readySim('c79-restart', [{}, {}]);
  sr.step(readyCmd(false));
  sr.commands[1].ready = true;
  sr.step(readyCmd(true));
  const before = sr.defense.timer <= w.readyBreak;
  sr.reset('c79-restart-2');
  sr.commands[1].ready = true;                     // stale: still pressed from the last round
  for (let i = 0; i < 3; i++) sr.step(readyCmd(true));
  const stale = sr.defense.readyMask === 0 && sr.defense.readyArm === 0 && sr.defense.timer > w.readyBreak;
  sr.commands[1].ready = false;
  sr.step(readyCmd(false));                        // the new round's first not-ready commands arm both
  sr.commands[1].ready = true;
  sr.step(readyCmd(true));
  check(before && stale && sr.defense.readyMask === 3 && sr.defense.timer <= w.readyBreak,
    'C79: after a restart a carried-over ready does not count; ready again after one not-ready command (armed)',
    `stale mask ${stale ? 0 : sr.defense.readyMask}, then mask ${sr.defense.readyMask}, ${sr.defense.timer.toFixed(2)} s`);

  // only the first countdown: a break between waves is not shortened (and never lengthened)
  const s3 = readySim('c79-c', [{}, { ai: true }], (d) => { d.core.hp = DEF_HUGE_HP; d.waves.break = RDY_SECOND_BREAK; return d; });
  startWave(s3, 1);
  s3.defense.toSpawn = 0;
  s3.defense.bossToSpawn = 0;
  killAllMonsters(s3);
  for (let k = 0; k < UPG_CLEAR_TICKS && s3.defense.phase !== DEFENSE_PHASE.BREAK; k++) s3.step(null);
  const tBreak = s3.defense.timer;
  s3.step(readyCmd(true));
  check(s3.defense.wave === 1 && s3.defense.phase === DEFENSE_PHASE.BREAK && !firstCountdown(s3)
    && s3.defense.timer > w.readyBreak && s3.defense.timer < tBreak && s3.defense.readyMask === 0,
  'C79: ready works only in the first countdown (the break after wave 1 stays)',
  `wave ${s3.defense.wave}, break ${tBreak.toFixed(1)} -> ${s3.defense.timer.toFixed(1)} s`);
  // a long first countdown is shortened only: a timer already under readyBreak stays
  const s4 = readySim('c79-d', [{}, { ai: true }]);
  s4.defense.timer = w.readyBreak / 2;
  const tLow = s4.defense.timer;
  s4.step(readyCmd(true));
  check(s4.defense.timer < tLow && s4.defense.timer > tLow - 1, 'C79: ready never lengthens the countdown',
    `${tLow} -> ${s4.defense.timer.toFixed(3)} s`);

  // determinism: same presses -> same hashes; the press changes the hash (readyMask is hashed) and wave 1 comes earlier
  const ha = readyHashRun(RDY_PRESS_TICK), hb = readyHashRun(RDY_PRESS_TICK), hn = readyHashRun(null);
  const diff = ha.findIndex((h, i) => h !== hb[i]);
  const pressSample = Math.ceil(RDY_PRESS_TICK / DEF_HASH_EVERY) - 1;
  check(diff === -1 && ha[pressSample] !== hn[pressSample], 'C79: determinism with ready (same run = same hashes, the press is in the hash)',
    diff === -1 ? `${ha.length} hashes` : `first difference at sample ${diff}`);
  const sw = readySim('c79-e', [{}, { ai: true }]);
  for (let t = 1; t <= RDY_HASH_TICKS && sw.defense.wave === 0; t++) sw.step(readyCmd(t >= RDY_PRESS_TICK));
  const startedAt = sw.tick / ARENA_SIM.hz;
  check(sw.defense.wave === 1 && startedAt <= RDY_PRESS_TICK / ARENA_SIM.hz + w.readyBreak + RDY_EPS + 1 / ARENA_SIM.hz,
    'C79: after everyone is ready wave 1 starts readyBreak s later', `wave 1 at ${startedAt.toFixed(2)} s`);

  // intro route (general, from the map data): exists, finite, never through an obstacle, every portal / the building
  // (TDM: the bunkers) in the picture at least minInViewSeconds
  for (const id of RDY_MAPS) {
    let r = null, err = '';
    try { r = introRouteOf(id); } catch (e) { err = String(e?.message ?? e); }
    const route = r?.route;
    let finite = !!route && route.n > 1;
    for (let k = 0; finite && k < route.pos.length; k++) if (!Number.isFinite(route.pos[k]) || !Number.isFinite(route.look[k])) finite = false;
    check(finite && route.stops.length > 0, `C79 intro route ${id}: built from the map data`,
      err || (route ? `${route.n} samples, ${route.stops.length} stops, ${route.seconds} s` : 'no route'));
    if (!finite) continue;
    const hit = routeHitsObstacle(route, r.boxes);
    check(hit === -1, `C79 intro route ${id}: never through an obstacle / wall / roof`, hit === -1 ? `${r.boxes.length} boxes` : `segment ${hit}`);
    const must = r.map.points.filter((p) => p.kind === INTRO_KIND.PORTAL || p.kind === INTRO_KIND.CORE
      || (id === 'district7_tdm' && (p.kind === INTRO_KIND.BUNKER || p.kind === INTRO_KIND.ENEMY_BUNKER)));
    const seen = must.map((p) => ({ p, sec: routeInViewSeconds(route, p.x, p.ground, p.z, ARENA_VIEW.fovDeg, RDY_ASPECT) }));
    const bad = seen.filter((v) => v.sec < ARENA_INTRO.minInViewSeconds);
    check(must.length > 0 && bad.length === 0, `C79 intro route ${id}: every portal / the building (TDM: bunkers) in view >= ${ARENA_INTRO.minInViewSeconds} s`,
      `${seen.map((v) => `${v.p.kind} ${v.sec.toFixed(1)} s`).join(', ')}${bad.length ? ` - too short: ${bad.length}` : ''}`);
  }
  // a missing place is left out: no guard posts / bunkers -> still a route (Defense without last lines)
  const bare = { ...data.forefield, guardPosts: [] };
  delete bare.bunkers;   // the mechs start on coopSpawns then
  let ok = false, info = '';
  try {
    const s = defenseSim('c79-bare', { allies: 0, brains: false, auto: false, patch: isolated, arena: bare });
    const map = buildMapPoints(s.world, { portalOrder: s.defense.portalOrder, mechs: 1, team: 0 });
    const p = s.player;
    const route = buildIntroRoute(s.world, map, { x: p.x, y: MECH_SHAPE.eyeHeight, z: p.z, yaw: p.legYaw }, {});
    ok = !!route && route.n > 1 && !map.points.some((q) => q.kind === INTRO_KIND.LAST_LINE || q.kind === INTRO_KIND.BUNKER);
    info = `${map.points.length} places, ${route?.stops.length ?? 0} stops`;
  } catch (e) { info = String(e?.message ?? e); }
  check(ok, 'C79 intro route: places without data are left out (forefield without guard posts / bunkers)', info);
}

async function main() {
  const load = async (p) => (await fetch(p)).json();
  const balance = await load('../data/balance.json');
  data.balance = balance;
  data.targets = await load('../data/arenas/targets.json');
  data.duel = await load('../data/arenas/duel.json');
  data.defense = await load('../data/defense.json');               // block C24
  data.defenseArena = await load('../data/arenas/defense.json');
  data.forefield = await load('../data/arenas/forefield.json');     // block C36
  const d7 = await loadDistrict7();                                 // block C27
  data.d7 = d7.arena;
  data.d7Source = d7.source;
  data.maps = {};                                                   // block C29a: every map of duel / FFA
  for (const id of new Set([...modeArenas(balance, 'duel'), ...modeArenas(balance, 'ffa')])) data.maps[id] = await load(`../data/arenas/${id}.json`);
  data.vault = data.maps.vault ?? await load('../data/arenas/vault.json');   // block C53: the bunker with a ceiling
  data.tdm = await load('../data/arenas/district7_tdm.json');       // block C79: intro route on a TDM map

  const a = run(balance, 12345);
  const b = run(balance, 12345);
  const firstDiff = a.hashes.findIndex((h, i) => h !== b.hashes[i]);
  check(firstDiff === -1, 'determinism: same seed + commands -> same hashes',
    firstDiff === -1 ? `final ${a.hashes.at(-1).toString(16)}` : `first difference at sample ${firstDiff}`);

  const c = run(balance, 999);
  check(c.hashes.at(-1) !== a.hashes.at(-1), 'different seed -> different state (spread rolls)');

  // reset replays the same round
  const sim = targetsSim(7);
  const cmd = createCommand();
  const rngA = new Rng('script');
  for (let i = 0; i < 400; i++) sim.step(scriptedCommand(i, rngA, cmd, sim));
  const h1 = sim.stateHash();
  sim.reset(7);
  const rngB = new Rng('script');
  const cmd2 = createCommand();
  for (let i = 0; i < 400; i++) sim.step(scriptedCommand(i, rngB, cmd2, sim));
  check(sim.stateHash() === h1, 'reset(seed) replays the round exactly');

  // garbage commands must not break the state
  const g = targetsSim(1);
  const bad = { throttle: NaN, turn: Infinity, sprint: 'yes', aimYaw: undefined, aimPitch: null, fireLeft: 1, fireRight: {}, centerTorso: 0,
    lockTarget: 'yes', lockIndex: 1e9, energy: { shield: NaN, weapons: -5, move: 'x' } };
  for (let i = 0; i < 60; i++) g.step(bad);
  const p = g.player;
  const en = p.energy;
  check(Number.isFinite(p.x) && Number.isFinite(p.z) && Number.isFinite(p.legYaw) && Number.isFinite(p.twist)
    && Math.abs(en.shield + en.weapons + en.move - 1) < 1e-9 && Number.isFinite(p.shield) && p.lockState === LOCK.NONE,
  'garbage command values are ignored (state stays finite, energy sums to 1, no lock)');

  // torso keeps its world direction while only the legs turn, and is dragged along at the twist limit
  const w = targetsSim(2);
  const turnCmd = createCommand();
  turnCmd.turn = 1;
  turnCmd.aimYaw = w.player.legYaw;   // world aim = where the torso already points
  for (let i = 0; i < ARENA_SIM.hz; i++) w.step(turnCmd);   // 1 s: legs turn ~55°, less than the limit
  const torsoWorld = wrapAngle(w.player.legYaw + w.player.twist);
  check(Math.abs(angleDiff(turnCmd.aimYaw, torsoWorld)) < 1e-6 && Math.abs(w.player.twist) > 0.5,
    'A/D turns only the legs: torso holds its world yaw', `twist ${w.player.twist.toFixed(3)} rad`);
  // 1.5 s more: legs ~137° from the aim - past ±90°, still short of 180° (beyond that the shorter way flips sides)
  for (let i = 0; i < Math.round(1.5 * ARENA_SIM.hz); i++) w.step(turnCmd);
  check(Math.abs(Math.abs(w.player.twist) - w.player.def.twistMax) < 1e-6,
    'legs past the limit drag the torso at ±twistMax');

  // gameplay sanity from run a
  const s = a.sim.stats;
  check((a.counts[EV.FIRE] || 0) > 0, 'player fires', `${a.counts[EV.FIRE] || 0} shots`);
  check((a.counts[EV.HIT_TARGET] || 0) > 0, 'shots hit targets', `${a.counts[EV.HIT_TARGET] || 0} hits`);
  check((a.counts[EV.TARGET_DESTROYED] || 0) > 0, 'targets get destroyed', `${a.counts[EV.TARGET_DESTROYED] || 0}`);
  check((a.counts[EV.TARGET_RESPAWN] || 0) > 0, 'destroyed targets respawn', `${a.counts[EV.TARGET_RESPAWN] || 0}`);
  check((a.counts[EV.OVERHEAT] || 0) > 0, 'continuous fire overheats', `${a.counts[EV.OVERHEAT] || 0}x`);
  check((a.counts[EV.HEAT_RECOVERED] || 0) > 0, 'heat recovers', `${a.counts[EV.HEAT_RECOVERED] || 0}x`);
  check((a.counts[EV.RELOAD_START] || 0) > 0, 'magazine weapon reloads', `${a.counts[EV.RELOAD_START] || 0}x`);
  log(`     turret shots: ${a.counts[EV.ENEMY_FIRE] || 0}, player hit: ${a.counts[EV.HIT_MECH] || 0}, `
    + `round stats now: shots ${s.shots}, hits ${s.hits}, targets ${s.targetsDestroyed}; events dropped: ${a.sim.events.dropped}, `
    + `projectiles dropped: ${a.sim.projectiles.dropped}`);

  // speed (the dev page may time itself; the simulation never reads the clock)
  const t0 = performance.now();
  run(balance, 5);
  const ms = performance.now() - t0;
  log(`     speed: ${TICKS} ticks in ${ms.toFixed(1)} ms (${(ms / TICKS * 1000).toFixed(1)} µs / tick incl. script)`);

  partDamageChecks();
  legMovementChecks();
  duelChecks();
  c4Checks();
  teamChecks();
  ffaChecks();   // block C20
  spawnZoneChecks();   // block C27
  mapChoiceChecks();   // block C29a
  goalChecks();
  aimAssistBreakChecks();   // block C23
  difficultyPartsChecks();
  armRaiseChecks();
  sniperShotChecks();   // [C149]
  magazineRefillChecks();   // block C54
  defenseChecks();   // block C24
  forefieldChecks();   // block C36
  forefieldV2Checks();   // block C75
  serviceChecks();     // block C60
  buildChecks();       // block C74
  upgradeChecks();     // block C78
  introReadyChecks();  // block C79
  weakSpotChecks();    // block C61
  restartChecks();    // block C45
  ceilingChecks();     // block C53
  await hunterChecks({ check, log, balance: data.balance, rules });   // block C105
  await hunterAttackChecks({ check, log, balance: data.balance, rules });   // block C107
  await islandChecks();   // block C106
  await shieldChecks({ check, log, balance: data.balance, rules, duel: data.duel });   // block C108
  await shieldFirstChecks({ check, log, balance: data.balance, rules, duel: data.duel });   // block C147
  await hunterPinChecks({ check, log, balance: data.balance, rules });   // block C109
  await hunterBotChecks({ check, log, balance: data.balance, rules });   // block C110
  await hunterSignatureChecks({ check, log, balance: data.balance, rules });   // block C112
  await hunterRangedSignatureChecks({ check, log, balance: data.balance, rules });   // block C113

  // source scan
  const files = [...SIM_FILES.map((f) => `sim/${f}`), ...AI_FILES.map((f) => `ai/${f}`)];
  for (const f of files) {
    const src = await (await fetch(`../src/${f}`)).text();
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');   // comments may mention the rules
    const m = code.match(FORBIDDEN);
    check(!m, `src/${f} uses no forbidden API`, m ? `found "${m[0]}"` : '');
  }

  log(failures ? `\n<span class="bad">${failures} check(s) failed</span>` : '\n<span class="ok">all checks passed</span>');
}

main().catch((err) => { console.error(err); log(`<span class="bad">ERROR</span> ${err?.stack || err}`); });
