// STEEL MEN: Crew - headless checks of the arena simulation (no three.js, no rendering): determinism (same seed +
// same commands = same state hash), reset, garbage commands, basic gameplay (hits, overheat, reload), part damage
// (block C2: slower legs, lost arms, destroyed core, round result), duels against the AI (determinism, AI vs. AI
// faster than real time), speed, and a scan of src/sim + src/ai for forbidden APIs.
// Open dev/sim-test.html through the local server; results print on the page.
import { ArenaSim, PHASE, RESULT } from '../src/sim/ArenaSim.js';
import { createCommand } from '../src/sim/mech.js';
import { resolveMatch } from '../src/sim/match.js';
import { damageMech, damageMechSplit } from '../src/sim/damage.js';
import { castSegment, createHit } from '../src/sim/raycast.js';
import { EV, SURFACE } from '../src/sim/events.js';
import { TEAM } from '../src/sim/world.js';
import { Rng } from '../src/sim/Rng.js';
import { angleDiff, wrapAngle } from '../src/sim/math.js';
import { createBrain } from '../src/ai/MechBrain.js';
import { ARENA_SIM, MECH_SHAPE, TARGET_SHAPES, ARENA_AI } from '../src/config.js';

const TICKS = 1800;              // 60 s at 30 Hz
const AIM_PHASE_TICKS = 300;     // first 10 s: stand still and fire at the first dummy
const HASH_EVERY = 30;
const DUEL_TICKS = 3600;         // 2 min of AI vs. AI
const SIM_FILES = ['ArenaSim.js', 'collision.js', 'damage.js', 'events.js', 'match.js', 'math.js', 'mech.js',
  'projectiles.js', 'raycast.js', 'Rng.js', 'targets.js', 'weapons.js', 'world.js'];
const AI_FILES = ['MechBrain.js', 'navigation.js'];
const FORBIDDEN = /Math\.random|Date\.now|performance\.now|new Date\b|\bdocument\b|\bwindow\b|requestAnimationFrame|from\s+['"]three['"]|\bfetch\s*\(|localStorage|navigator\./;

const out = document.getElementById('out');
const lines = [];
let failures = 0;
const log = (s) => { lines.push(s); out.innerHTML = lines.join('\n'); };
const check = (ok, label, detail = '') => {
  if (!ok) failures++;
  log(`<span class="${ok ? 'ok' : 'bad'}">${ok ? 'OK  ' : 'FAIL'}</span> ${label}${detail ? ` - ${detail}` : ''}`);
};

const rules = { sim: ARENA_SIM, mech: MECH_SHAPE, targets: TARGET_SHAPES, ai: ARENA_AI };
const data = { balance: null, targets: null, duel: null };

/** A targets-mode simulation (block C1 tests) */
const targetsSim = (seed) => new ArenaSim({
  balance: data.balance, arena: data.targets, match: resolveMatch(data.balance, 'targets'), rules, seed,
});

/**
 * A duel simulation with AI enemies (autoPlayer: mech 0 is driven by an AI brain too; brains = false: the enemies
 * stand idle - for isolated part-damage checks)
 */
const duelSim = (seed, options, autoPlayer = false, brains = true) => new ArenaSim({
  balance: data.balance, arena: data.duel, match: resolveMatch(data.balance, 'duel', options), rules, seed,
  createBrain: brains ? createBrain : null, autoPlayer,
});

const partOf = (mech, id) => mech.def.parts.findIndex((p) => p.id === id);

/** Destroys a part outright (shooter -1 = unknown) */
function destroyPart(sim, mech, id) {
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
  const tally = { fires: 0, mechHits: 0, parts: 0, kills: 0, rounds: 0, wins: 0, losses: 0, strafeTicks: 0 };
  for (let i = 0; i < ticks; i++) {
    sim.step(null);
    for (let m = 0; m < sim.commands.length; m++) if (sim.commands[m].strafe !== 0) tally.strafeTicks++;
    for (let e = 0; e < sim.events.count; e++) {
      const t = sim.events.list[e].type;
      if (t === EV.FIRE) tally.fires++;
      else if (t === EV.HIT_MECH) tally.mechHits++;
      else if (t === EV.PART_DESTROYED) tally.parts++;
      else if (t === EV.MECH_DESTROYED) tally.kills++;
    }
    if (sim.phase !== PHASE.PLAYING) {
      tally.rounds++;
      if (sim.result === RESULT.WIN) tally.wins++; else tally.losses++;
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

async function main() {
  const load = async (p) => (await fetch(p)).json();
  const balance = await load('../data/balance.json');
  data.balance = balance;
  data.targets = await load('../data/arenas/targets.json');
  data.duel = await load('../data/arenas/duel.json');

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
  const bad = { throttle: NaN, turn: Infinity, sprint: 'yes', aimYaw: undefined, aimPitch: null, fireLeft: 1, fireRight: {}, centerTorso: 0 };
  for (let i = 0; i < 60; i++) g.step(bad);
  const p = g.player;
  check(Number.isFinite(p.x) && Number.isFinite(p.z) && Number.isFinite(p.legYaw) && Number.isFinite(p.twist),
    'garbage command values are ignored (state stays finite)');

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
    + `round stats now: shots ${s.shots}, hits ${s.hits}, kills ${s.kills}; events dropped: ${a.sim.events.dropped}, `
    + `projectiles dropped: ${a.sim.projectiles.dropped}`);

  // speed (the dev page may time itself; the simulation never reads the clock)
  const t0 = performance.now();
  run(balance, 5);
  const ms = performance.now() - t0;
  log(`     speed: ${TICKS} ticks in ${ms.toFixed(1)} ms (${(ms / TICKS * 1000).toFixed(1)} µs / tick incl. script)`);

  partDamageChecks();
  legMovementChecks();
  duelChecks();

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
