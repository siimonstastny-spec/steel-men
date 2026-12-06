// STEEL MEN: Crew - headless checks of the arena simulation (no three.js, no rendering): determinism (same seed +
// same commands = same state hash), reset, garbage commands, basic gameplay (hits, overheat, reload), speed, and a
// scan of src/sim for forbidden APIs. Open dev/sim-test.html through the local server; results print on the page.
import { ArenaSim, PHASE } from '../src/sim/ArenaSim.js';
import { createCommand } from '../src/sim/player.js';
import { EV } from '../src/sim/events.js';
import { Rng } from '../src/sim/Rng.js';
import { angleDiff, wrapAngle } from '../src/sim/math.js';
import { ARENA_SIM, MECH_SHAPE, TARGET_SHAPES } from '../src/config.js';

const TICKS = 1800;              // 60 s at 30 Hz
const AIM_PHASE_TICKS = 300;     // first 10 s: stand still and fire at the first dummy
const HASH_EVERY = 30;
const SIM_FILES = ['ArenaSim.js', 'collision.js', 'events.js', 'math.js', 'player.js', 'projectiles.js', 'raycast.js',
  'Rng.js', 'targets.js', 'world.js'];
const FORBIDDEN = /Math\.random|Date\.now|performance\.now|new Date\b|\bdocument\b|\bwindow\b|requestAnimationFrame|from\s+['"]three['"]|\bfetch\s*\(|localStorage|navigator\./;

const out = document.getElementById('out');
const lines = [];
let failures = 0;
const log = (s) => { lines.push(s); out.innerHTML = lines.join('\n'); };
const check = (ok, label, detail = '') => {
  if (!ok) failures++;
  log(`<span class="${ok ? 'ok' : 'bad'}">${ok ? 'OK  ' : 'FAIL'}</span> ${label}${detail ? ` - ${detail}` : ''}`);
};

const rules = { sim: ARENA_SIM, mech: MECH_SHAPE, targets: TARGET_SHAPES };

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
  const sim = new ArenaSim({ balance, rules, seed });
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

async function main() {
  const balance = await (await fetch('../data/balance.json')).json();

  const a = run(balance, 12345);
  const b = run(balance, 12345);
  const firstDiff = a.hashes.findIndex((h, i) => h !== b.hashes[i]);
  check(firstDiff === -1, 'determinism: same seed + commands -> same hashes',
    firstDiff === -1 ? `final ${a.hashes.at(-1).toString(16)}` : `first difference at sample ${firstDiff}`);

  const c = run(balance, 999);
  check(c.hashes.at(-1) !== a.hashes.at(-1), 'different seed -> different state (spread rolls)');

  // reset replays the same round
  const sim = new ArenaSim({ balance, rules, seed: 7 });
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
  const g = new ArenaSim({ balance, rules, seed: 1 });
  const bad = { throttle: NaN, turn: Infinity, sprint: 'yes', aimYaw: undefined, aimPitch: null, fireLeft: 1, fireRight: {}, centerTorso: 0 };
  for (let i = 0; i < 60; i++) g.step(bad);
  const p = g.player;
  check(Number.isFinite(p.x) && Number.isFinite(p.z) && Number.isFinite(p.legYaw) && Number.isFinite(p.twist),
    'garbage command values are ignored (state stays finite)');

  // torso keeps its world direction while only the legs turn, and is dragged along at the twist limit
  const w = new ArenaSim({ balance, rules, seed: 2 });
  const turnCmd = createCommand();
  turnCmd.turn = 1;
  turnCmd.aimYaw = w.player.legYaw;   // world aim = where the torso already points
  for (let i = 0; i < ARENA_SIM.hz; i++) w.step(turnCmd);   // 1 s: legs turn ~55°, less than the limit
  const torsoWorld = wrapAngle(w.player.legYaw + w.player.twist);
  check(Math.abs(angleDiff(turnCmd.aimYaw, torsoWorld)) < 1e-6 && Math.abs(w.player.twist) > 0.5,
    'A/D turns only the legs: torso holds its world yaw', `twist ${w.player.twist.toFixed(3)} rad`);
  // 1.5 s more: legs ~137° from the aim - past ±90°, still short of 180° (beyond that the shorter way flips sides)
  for (let i = 0; i < Math.round(1.5 * ARENA_SIM.hz); i++) w.step(turnCmd);
  check(Math.abs(Math.abs(w.player.twist) - w.world.mech.twistMax) < 1e-6,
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
  log(`     turret shots: ${a.counts[EV.ENEMY_FIRE] || 0}, player hit: ${a.counts[EV.PLAYER_HIT] || 0}, `
    + `round stats now: shots ${s.shots}, hits ${s.hits}, kills ${s.kills}; events dropped: ${a.sim.events.dropped}, `
    + `projectiles dropped: ${a.sim.projectiles.dropped}`);

  // speed (the dev page may time itself; the simulation never reads the clock)
  const t0 = performance.now();
  run(balance, 5);
  const ms = performance.now() - t0;
  log(`     speed: ${TICKS} ticks in ${ms.toFixed(1)} ms (${(ms / TICKS * 1000).toFixed(1)} µs / tick incl. script)`);

  // source scan
  for (const f of SIM_FILES) {
    const src = await (await fetch(`../src/sim/${f}`)).text();
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');   // comments may mention the rules
    const m = code.match(FORBIDDEN);
    check(!m, `src/sim/${f} uses no forbidden API`, m ? `found "${m[0]}"` : '');
  }

  log(failures ? `\n<span class="bad">${failures} check(s) failed</span>` : '\n<span class="ok">all checks passed</span>');
}

main().catch((err) => { console.error(err); log(`<span class="bad">ERROR</span> ${err?.stack || err}`); });
