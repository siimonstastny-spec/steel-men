// STEEL MEN: Crew - headless checks of the team deathmatch (block C67, src/sim/reinforce.js): reinforcements, respawn by
// lift (every mech its own bay), the queue, loadout choice at the next arrival, round end, time limit, determinism, four
// teams, the arena checks of the bunkers and the network parts (command, snapshot section, start payload).
// Open dev/tdm-test.html through the local server (port 8090). Output: ALL OK or the list of failures.
import { ArenaSim } from '../src/sim/ArenaSim.js';
import { resolveMatch, modeLimits, RESULT } from '../src/sim/match.js';
import { damageMech } from '../src/sim/damage.js';
import { castSegment, createHit } from '../src/sim/raycast.js';
import { EV, SURFACE } from '../src/sim/events.js';
import { TEAM } from '../src/sim/world.js';
import { createBrain } from '../src/ai/MechBrain.js';
import { REINF, reinforcementsLeft, reinforceSeconds, loadoutChoiceCount, mirrorReinforce } from '../src/sim/reinforce.js';
import { ARENA_RULES, TDM_VIEW, BOOT_STEPS, BOOT_PHASE, BOOT_TIMING } from '../src/config.js';
import { BootSequence } from '../src/game/BootSequence.js';
import { bootOpenDue, liftShutterClosed } from '../src/game/liftShutter.js';
import { NET_QUANT, NET_LOADOUT, NET_LOBBY, NET_LIMITS } from '../src/config/net.js';
import {
  createNetCommand, copyCommand, quantizeCommand, encodeSnapshot, decodeSnapshot, createSnapshot, createPacketWriter,
  EventHistory, CONTROL,
} from '../src/net/protocol.js';
import { PacketReader } from '../src/net/packet.js';
import { ClientPredictor } from '../src/net/ClientPredictor.js';
import { planMatch, startPayload, readStartPayload, startBalance, matchFromStart, dataFingerprint, lobbyBotSlots, teamTarget }
  from '../src/net/matchSetup.js';
import { loadBotNames, pickBotNames } from '../src/net/botNames.js';
import { seedFrom } from '../src/sim/Rng.js';
import { loadLoadoutData } from '../src/loadout/data.js';

const FORBIDDEN = /Math\.random|Date\.now|performance\.now|new Date\b|\bdocument\b|\bwindow\b|requestAnimationFrame|from\s+['"]three['"]|\bfetch\s*\(|localStorage|navigator\./;
const MODE = 'tdm';
const SEED = 'tdm-test';
const DET_TICKS = 3600;    // 2 min of AI vs. AI for the determinism check
const HASH_EVERY = 30;
const PROTOCOL_BEFORE = 14;   // protocol version before this block (C60); C67 = +1

const out = document.getElementById('out');
const lines = [];
let failures = 0;
const log = (s) => { lines.push(s); out.innerHTML = lines.join('\n'); };
const check = (ok, label, detail = '') => {
  if (!ok) failures++;
  log(`<span class="${ok ? 'ok' : 'bad'}">${ok ? 'OK  ' : 'FAIL'}</span> ${label}${detail ? ` - ${detail}` : ''}`);
};

const data = { balance: null, arena: null, startLoadout: null, duelArena: null };

/** Balance with modes.tdm overridden (test timings) */
function balanceWith(over = {}) {
  const b = structuredClone(data.balance);
  Object.assign(b.modes[MODE], over);
  return b;
}

/** A team deathmatch simulation: over = modes.tdm overrides, options = resolveMatch options, brains = AI bots */
function makeSim({ over = {}, options = {}, seed = SEED, brains = false, arena = data.arena } = {}) {
  const balance = balanceWith(over);
  const match = resolveMatch(balance, MODE, options);
  return new ArenaSim({ balance, arena, match, rules: ARENA_RULES, seed, createBrain: brains ? createBrain : null,
    autoPlayer: brains });
}

const ticks = (sim, s) => Math.round(s * sim.hz);
const run = (sim, n) => { for (let i = 0; i < n; i++) sim.step(); };
/** Steps until pred(sim) or max ticks; returns the ticks stepped (max + 1 = never) */
function runUntil(sim, pred, max) {
  for (let i = 0; i <= max; i++) {
    if (pred(sim)) return i;
    sim.step();
  }
  return max + 1;
}

/** Destroys mech i (as a hit from `killer`) */
function kill(sim, i, killer = -1) {
  const m = sim.mechs[i];
  m.protect = 0;
  return damageMech(sim, m, m.def.corePart, 1e9, killer, m.x, m.z, m.x, 2, m.z);
}

/** Puts a living mech at (x, z) (test only) */
function place(m, x, z) { m.x = m.prevX = x; m.z = m.prevZ = z; }

const inPlay = (sim) => sim.mechs.every((m, i) => sim.reinforce.state[i] === REINF.ACTIVE && m.alive);

// ---- start of the round: everyone waits startDelay, then rides up its own bay

function startChecks() {
  const sim = makeSim();
  const r = sim.reinforce;
  const rules = sim.match.tdm;
  const lim = modeLimits(sim.match ? balanceWith() : null, MODE);
  check(lim?.tdm === true && lim.teams === 2 && sim.match.teams === 2 && sim.mechs.length === 2 * lim.maxTeamSize,
    'modes.tdm: 2 teams of maxTeamSize, single player = the player + bots', `mechs ${sim.mechs.length}, teams ${sim.match.teams}`);
  check(r.left[0] === rules.reinforcements && r.left[1] === rules.reinforcements && rules.reinforcements === 20
    && rules.respawnDelay === 8 && sim.match.roundTimeLimit === 720,
    'data: 20 reinforcements per team, respawn 8 s, time limit 12 min', `left ${r.left[0]}/${r.left[1]}`);
  const hidden = sim.mechs.every((m) => !m.alive && m.deathTick < 0 && m.arriving === 0);
  check(hidden && sim.mechs.every((m, i) => r.state[i] === REINF.DOWN),
    'round start: every mech waits in its bunker (not alive, never died, not riding = hidden)');
  check(Math.abs(reinforceSeconds(sim, 0) - rules.startDelay) < 1e-9, 'round start: the countdown is startDelay',
    `${reinforceSeconds(sim, 0)} s`);
  run(sim, ticks(sim, rules.startDelay));
  const riding = sim.mechs.every((m, i) => r.state[i] === REINF.ARRIVING && !m.alive && m.arriving > 0);
  let distinct = true;
  for (let t = 0; t < 2; t++) {
    const seen = new Set();
    for (let i = 0; i < sim.mechs.length; i++) {
      if (sim.mechs[i].team !== t) continue;
      if (seen.has(r.bayOf[i])) distinct = false;
      seen.add(r.bayOf[i]);
    }
  }
  check(riding && distinct, 'after startDelay every mech rides up its own bay of its team');
  const onBay = sim.mechs.every((m, i) => {
    const bay = sim.world.arena.bunkers[m.team].bays[r.bayOf[i]];
    return Math.abs(m.x - bay.x) < 1e-9 && Math.abs(m.z - bay.z) < 1e-9;
  });
  check(onBay, 'a riding mech stands in its bay (bunker space turned into the world)');
  run(sim, ticks(sim, rules.liftSeconds));
  check(inPlay(sim) && sim.mechs.every((m) => m.protect > 0 && m.arriving === 0),
    'after liftSeconds every mech is in play with spawn protection');
}

// ---- reinforcements, respawn, two at once, the ride, loadout choice

function respawnChecks() {
  const sim = makeSim();
  const r = sim.reinforce;
  const rules = sim.match.tdm;
  run(sim, ticks(sim, rules.startDelay + rules.liftSeconds) + 1);
  const left0 = r.left[0];
  kill(sim, 1, 4);
  sim.step();
  check(r.left[0] === left0 - 1 && r.state[1] === REINF.DOWN && sim.mechs[1].stats.deaths === 1
    && sim.mechs[4].stats.kills === 1, 'a destroyed mech costs its team one reinforcement and waits',
    `left ${r.left[0]}, state ${r.state[1]}`);
  const lost = sim.events.list.slice(0, sim.events.count).some((e) => e.type === EV.REINFORCEMENT_LOST && e.a === 0 && e.b === left0 - 1);
  check(lost, 'REINFORCEMENT_LOST (team, left) is sent');
  // the death is handled at the end of its step (after the tick count moved on): the countdown starts full on that frame
  // (decided in round 4 of C67: the test's "- dt" was wrong, the ride still comes after respawnDelay - checked below)
  check(Math.abs(reinforceSeconds(sim, 1) - rules.respawnDelay) < 1e-6, 'respawn countdown = respawnDelay',
    `${reinforceSeconds(sim, 1).toFixed(3)} s`);
  // two destroyed on the same tick get different bays
  kill(sim, 2, 5); kill(sim, 3, 5);
  const waited = runUntil(sim, (s) => s.reinforce.state[1] === REINF.ARRIVING, ticks(sim, rules.respawnDelay) + 2);
  check(waited <= ticks(sim, rules.respawnDelay), 'the mech rides up after respawnDelay', `${waited} ticks`);
  runUntil(sim, (s) => s.reinforce.state[2] === REINF.ARRIVING, ticks(sim, rules.respawnDelay) + 2);
  check(r.state[2] === REINF.ARRIVING && r.state[3] === REINF.ARRIVING && r.bayOf[2] !== r.bayOf[3]
    && r.bayOf[2] >= 0 && r.bayOf[3] >= 0, 'two mechs destroyed on the same tick ride up different bays',
    `bays ${r.bayOf[2]} / ${r.bayOf[3]}`);
  // during the ride: no hit, no damage, no motion
  const m = sim.mechs[2];
  const hit = createHit();
  castSegment(sim, m.x, 3, m.z + 40, m.x, 3, m.z - 40, TEAM.HOSTILE, hit);
  const shotPasses = !(hit.surface === SURFACE.MECH && hit.index === 2);
  const hurt = damageMech(sim, m, m.def.corePart, 1e6, 5, m.x, m.z, m.x, 2, m.z);
  sim.commands[2].throttle = 1;
  const x0 = m.x, z0 = m.z;
  sim.step();
  check(shotPasses && !hurt && m.x === x0 && m.z === z0 && m.partHp[m.def.corePart] === m.def.parts[m.def.corePart].hp,
    'a riding mech cannot be hit, damaged or moved');
  sim.commands[2].throttle = 0;
  runUntil(sim, (s) => s.reinforce.state[3] === REINF.ACTIVE, ticks(sim, rules.liftSeconds) + 2);
  const whole = sim.mechs[3].partHp.every((hp, k) => hp === sim.mechs[3].def.parts[k].hp);
  check(sim.mechs[3].alive && whole && sim.mechs[3].protect > 0, 'after the ride the mech is whole, in play and protected');
}

function choiceChecks() {
  const options = {
    mechs: [
      { team: 0, mech: 'standard', choices: ['standard', 'brawler', 'not-a-mech', 'lancer'], ai: false },
      { team: 1, mech: 'gunner', choices: ['gunner', 'brawler', 'lancer'], autoChoice: true, ai: true },
    ],
  };
  const sim = makeSim({ options, over: { startDelay: 0, liftSeconds: 1, respawnDelay: 1 } });
  const r = sim.reinforce;
  check(loadoutChoiceCount(sim, 0) === 3 && sim.match.mechs[0].choices.join() === 'standard,brawler,lancer',
    'options.mechs[i].choices: unknown ids dropped, the start mech first', sim.match.mechs[0].choices.join());
  run(sim, ticks(sim, 1) + 1);
  const p = sim.mechs[0];
  sim.commands[0].loadoutChoice = 1;
  sim.step();
  check(p.def.id === 'standard' && r.next[0] === 1, 'loadoutChoice is remembered, the mech in play keeps its loadout');
  sim.commands[0].loadoutChoice = 99;   // garbage keeps the last valid pick
  sim.step();
  check(r.next[0] === 1, 'an invalid loadoutChoice is ignored');
  kill(sim, 0, 1);
  sim.step();
  check(p.def.id === 'standard', 'still the old loadout while destroyed');
  runUntil(sim, (s) => s.reinforce.state[0] === REINF.ARRIVING, ticks(sim, 2));
  check(p.def.id === 'brawler' && p.spawn.def === p.def && r.choice[0] === 1
    && p.hp === p.def.maxHp && p.arms.every((a) => a.alive && a.ammo === a.weapon.magazine),
    'the chosen loadout applies at the next arrival (whole, armed)', p.def.id);
  // bot: picks by the simulation's rng among its choices
  const picks = new Set();
  for (let k = 0; k < 6; k++) {
    runUntil(sim, (s) => s.reinforce.state[1] === REINF.ACTIVE && s.mechs[1].alive, ticks(sim, 4));
    kill(sim, 1, 0);
    sim.step();
    picks.add(r.next[1]);
  }
  check([...picks].every((k) => k >= 0 && k < 3), 'a bot picks its next loadout among its choices', [...picks].join());
}

// ---- the queue: full bunker -> FIFO (death tick, then index); a mech on a platform blocks its bay

function queueChecks() {
  const sim = makeSim({ over: { startDelay: 0, liftSeconds: 1, respawnDelay: 1, liftCooldown: 60 } });
  const r = sim.reinforce;
  run(sim, ticks(sim, 1) + 1);
  const bays = sim.world.arena.bunkers[0].bays;
  check([0, 1, 2, 3].every((i) => r.bayOf[i] === i), 'start: team 0 takes bays 0..3 in mech order (round robin)',
    [0, 1, 2, 3].map((i) => r.bayOf[i]).join());
  check(r.bayMech[0][0] === 0, 'a bay stays taken while its mech stands on it');
  // enemies stand on the two free bays of team 0: blocked
  place(sim.mechs[4], bays[4].x, bays[4].z);
  place(sim.mechs[5], bays[5].x, bays[5].z);
  kill(sim, 1, 4);
  sim.step();
  kill(sim, 3, 4); kill(sim, 2, 4);   // same tick: lower index first
  sim.step();
  run(sim, ticks(sim, 1) + 1);
  check([1, 2, 3].every((i) => r.state[i] === REINF.QUEUED && reinforceSeconds(sim, i) === 0),
    'full bunker (bays cooling or blocked by a mech on the platform): the mechs wait for a lift',
    [1, 2, 3].map((i) => r.state[i]).join());
  place(sim.mechs[4], 0, 0);
  sim.step();
  check(r.state[1] === REINF.ARRIVING && r.bayOf[1] === 4 && r.state[2] === REINF.QUEUED && r.state[3] === REINF.QUEUED,
    'a freed bay goes to the mech destroyed first (FIFO)', `mech 1 bay ${r.bayOf[1]}`);
  place(sim.mechs[5], 0, 20);
  sim.step();
  check(r.state[2] === REINF.ARRIVING && r.bayOf[2] === 5 && r.state[3] === REINF.QUEUED,
    'same death tick: the lower mech index goes first');
  // mech 0 walks off its bay: free after liftCooldown, then mech 3 takes it
  place(sim.mechs[0], bays[0].x, bays[0].z - 3 * sim.world.arena.bunkers[0].radius);
  sim.step();
  check(r.bayMech[0][0] === -1 && r.bayFree[0][0] > sim.tick, 'a mech that left its platform frees the bay after liftCooldown');
  const waited = runUntil(sim, (s) => s.reinforce.state[3] === REINF.ARRIVING, ticks(sim, 61));
  // bay 1 was released at mech 1's death (~1 s earlier than bay 0): it cools down first
  check(r.state[3] === REINF.ARRIVING && r.bayOf[3] === 1 && waited >= ticks(sim, 55),
    'the last queued mech rides once a bay cooled down (the one released first)', `bay ${r.bayOf[3]}, waited ${waited} ticks`);
}

// ---- end of the round: 0 reinforcements, nobody comes back; time limit; four teams

function endChecks() {
  const sim = makeSim({ over: { reinforcements: 2, startDelay: 0, liftSeconds: 1, respawnDelay: 1 }, options: { teamSize: 1 } });
  const r = sim.reinforce;
  for (let k = 0; k < 2; k++) {
    runUntil(sim, (s) => s.mechs[1].alive, ticks(sim, 5));
    kill(sim, 1, 0);
    sim.step();
  }
  check(r.left[1] === 0 && r.state[1] === REINF.DOWN && sim.result === RESULT.NONE,
    'the last reinforcement still brings the mech back (count was > 0 before the cost)');
  runUntil(sim, (s) => s.mechs[1].alive, ticks(sim, 5));
  kill(sim, 1, 0);
  sim.step();
  const evs = sim.events.list.slice(0, sim.events.count);
  check(r.state[1] === REINF.OUT && r.left[1] === 0, 'with 0 reinforcements a destroyed mech is out (never below 0)');
  check(sim.result === RESULT.WIN && sim.winnerTeam === 0 && evs.some((e) => e.type === EV.TEAM_OUT && e.a === 1)
    && evs.some((e) => e.type === EV.ROUND_END), 'a team out of reinforcements and mechs loses (TEAM_OUT, ROUND_END)');
  run(sim, ticks(sim, 3));
  check(!sim.mechs[1].alive && r.state[1] === REINF.OUT, 'nobody comes back after that');

  const timed = makeSim({ over: { roundTimeLimit: 30, startDelay: 0, liftSeconds: 1, respawnDelay: 1 } });
  run(timed, ticks(timed, 2));
  kill(timed, 0, 4);   // team 0 has one reinforcement less
  runUntil(timed, (s) => s.result !== RESULT.NONE, ticks(timed, 31));
  check(timed.timedOut && timed.winnerTeam === 1 && timed.result === RESULT.LOSE,
    'time limit: more reinforcements win', `winner ${timed.winnerTeam}`);
  // team 0 loses two mechs early (they come back), team 1 one mech late (still down at the limit): team 1 has more
  // reinforcements (19 vs 18) but fewer mechs standing - reinforcements decide
  const even = makeSim({ over: { roundTimeLimit: 20, startDelay: 0, liftSeconds: 1, respawnDelay: 2 } });
  run(even, ticks(even, 2));
  kill(even, 0, 4); kill(even, 1, 4);
  run(even, ticks(even, 18.5) - even.tick);
  kill(even, 4, 0);
  even.step();
  const standing = (t) => even.mechs.filter((m) => m.team === t && m.alive).length;
  const moreStanding0 = standing(0) > standing(1);
  const left = `${even.reinforce.left[0]} / ${even.reinforce.left[1]}`;
  runUntil(even, (s) => s.result !== RESULT.NONE, ticks(even, 21));
  check(even.timedOut && even.winnerTeam === 1 && moreStanding0 && even.reinforce.left[0] === 18 && even.reinforce.left[1] === 19,
    'time limit: compares reinforcements first, not mechs standing', `left ${left}, winner ${even.winnerTeam}`);

  const four = makeSim({ over: { teams: 4, reinforcements: 0, startDelay: 0, liftSeconds: 1 }, options: { teamSize: 2 } });
  const fr = four.reinforce;
  run(four, ticks(four, 1) + 1);
  const bunkerOk = four.mechs.every((m, i) => {
    const b = four.world.arena.bunkers[m.team].bays[fr.bayOf[i]];
    return Math.hypot(m.x - b.x, m.z - b.z) < 1e-9;
  });
  check(four.match.teams === 4 && four.mechs.length === 8 && four.world.arena.bunkers.length === 4 && bunkerOk
    && inPlay(four), 'four teams (data): every team rides up in its own bunker');
  const order = [3, 1, 2];
  let fine = true;
  for (const t of order) {
    four.mechs.forEach((m, i) => { if (m.team === t) kill(four, i, 0); });
    four.step();
    if (!fr.out[t]) fine = false;
    if (t !== order[order.length - 1] && four.result !== RESULT.NONE) fine = false;
  }
  check(fine && four.result === RESULT.WIN && four.winnerTeam === 0, 'four teams drop out one by one, the last one wins');
}

// ---- determinism (bots, two runs) and arena checks

function determinismChecks() {
  const a = makeSim({ brains: true, over: { reinforcements: 6 } });
  const b = makeSim({ brains: true, over: { reinforcements: 6 } });
  let same = true;
  let deaths = 0;
  for (let t = 0; t < DET_TICKS && a.phase === 'playing'; t++) {
    a.step(); b.step();
    for (let k = 0; k < a.events.count; k++) if (a.events.list[k].type === EV.MECH_DESTROYED) deaths++;
    if (t % HASH_EVERY === 0 && a.stateHash() !== b.stateHash()) { same = false; break; }
  }
  check(same && a.stateHash() === b.stateHash(), 'determinism: two runs with the same seed give the same hashes (bots)',
    `${deaths} mechs destroyed, left ${reinforcementsLeft(a, 0)} / ${reinforcementsLeft(a, 1)}`);
  const c = makeSim({ brains: true, seed: 'other' });
  run(c, 300);
  a.reset(SEED); b.reset(SEED);
  check(a.stateHash() === b.stateHash() && a.reinforce.left[0] === a.match.tdm.reinforcements, 'reset: a new round starts full');
}

function arenaChecks() {
  const bad = (mutate) => {
    const arena = structuredClone(data.arena);
    mutate(arena);
    try { makeSim({ arena }); return false; } catch { return true; }
  };
  check(bad((a) => { a.bunkers[0].bays.length = 4; }), 'arena: a bunker with no more bays than maxTeamSize is refused');
  check(bad((a) => { a.bunkers[1].bays[1].x = a.bunkers[1].bays[0].x + 1; }), 'arena: overlapping bays are refused');
  check(bad((a) => { a.bunkers = a.bunkers.filter((b) => b.team !== 1); }), 'arena: a team without a bunker is refused');
  // (C68 validates barriers now - an invalid one is refused, bunker-test checks them; an unknown field is still ignored)
  check(!bad((a) => { a.bunkers[0].note = 'later block'; }), 'arena: unknown bunker fields pass');
}

// ---- network: command field, snapshot section, start payload with every loadout

function netChecks(catalog) {
  // later blocks raise the version further (C79 = 19, C83 = 20): only check it moved past C67's
  check(NET_QUANT.version >= PROTOCOL_BEFORE + 1, `protocol version >= C67 (${PROTOCOL_BEFORE + 1}, now ${NET_QUANT.version})`);
  const c = createNetCommand();
  c.loadoutChoice = 3;
  const d = createNetCommand();
  copyCommand(c, d);
  const q = quantizeCommand(c);
  check(d.loadoutChoice === 3 && q.loadoutChoice === 3, 'command: loadoutChoice is copied and survives quantisation');

  // snapshot: host sim -> mirror (reinforcements, states, rides, loadout)
  const options = {
    mechs: [
      { team: 0, mech: 'standard', choices: ['standard', 'brawler'], ai: true },
      { team: 1, mech: 'gunner', ai: true },
    ],
  };
  const host = makeSim({ options, over: { startDelay: 0, liftSeconds: 2, respawnDelay: 1 } });
  host.commands[0].loadoutChoice = 1;
  run(host, ticks(host, 2) + 2);
  kill(host, 0, 1);
  run(host, ticks(host, 1) + 3);   // mech 0 rides up as a brawler
  const mirror = makeSim({ options, over: { startDelay: 0, liftSeconds: 2, respawnDelay: 1 } });
  // the predictor is made with the mirror (NetMirror constructor), before any snapshot
  const pred = new ClientPredictor({ world: mirror.world, rules: ARENA_RULES, mechs: mirror.mechs, me: 0 });
  pred.setChoices(mirror.reinforce.defs[0]);
  const w = createPacketWriter();
  const client = { mechIndex: 0, ackCmdTick: 0, ackEventTick: host.tick, echoStamp: 0, holdMs: 0 };
  const v = encodeSnapshot(w, host, client, [CONTROL.LOCAL, CONTROL.AI], new EventHistory(), 1, false);
  const snap = createSnapshot();
  const rd = new PacketReader();
  const okDecode = !!v && rd.attach(v.slice().buffer) && decodeSnapshot(rd, snap);
  // the mirror is never stepped: NetMirror sets its tick and copies the section (src/net/NetMirror.js #applyRound)
  mirror.tick = snap.tick;
  if (okDecode) mirrorReinforce(mirror, snap.tdm);
  const hr = host.reinforce, mr = mirror.reinforce;
  check(okDecode && snap.tdm?.present === true && mr.left[0] === hr.left[0] && mr.state[0] === hr.state[0]
    && hr.state[0] === REINF.ARRIVING && mirror.mechs[0].def.id === 'brawler' && mr.choice[0] === 1
    && Math.abs(mirror.mechs[0].arriving - host.mechs[0].arriving) < 0.05 && mirror.mechs[0].stats.deaths === 1,
    'snapshot: reinforcements, respawn state, ride, deaths and loadout reach the mirror',
    `decode ${okDecode}, left ${mr.left[0]}/${hr.left[0]}, state ${mr.state[0]}/${hr.state[0]}, def ${mirror.mechs[0].def.id}`);
  // own prediction: the predictor swaps to its own arms set of the picked loadout
  const first = pred.mech.def.id;
  pred.useChoice(1);
  check(first === 'standard' && pred.mech.def.id === 'brawler'
    && pred.mech.arms.every((a, k) => a.weapon === mirror.reinforce.defs[0][1].mounts[k].weapon),
    'ClientPredictor.useChoice: the own predicted mech takes the picked loadout', `${first} -> ${pred.mech.def.id}`);

  // start payload: every valid loadout of a player goes along (8 mechs x 7 loadouts), size measured
  if (!catalog) { check(false, 'catalog for the payload check'); return; }
  const base = structuredClone(data.balance);
  const loadout = data.startLoadout;
  if (!loadout) { check(false, 'start loadout (data/loadout.json start.loadout) for the payload check'); return; }
  const loadouts = Array.from({ length: NET_LOADOUT.maxChoices }, () => loadout);
  // slots as net-test lobbyOf: NET_LOBBY.slots, the first four team A, the rest team B (sizes 4 / 4), everyone ready
  const peers = {};
  for (let k = 0; k < 4; k++) { peers[k + 1] = `peer${k}`; peers[NET_LOBBY.slots / 2 + k + 1] = `peer${k + 4}`; }
  const slots = [];
  for (let i = 1; i <= NET_LOBBY.slots; i++) slots.push({ slot: i, peerId: peers[i] ?? null, name: peers[i] ? `P${i}` : '', ready: true });
  const lobby = { mode: MODE, difficulty: 'medium', sizes: [4, 4], slots };
  const plan = planMatch(base, data.arena, lobby, 'peer0', { catalog, loadoutOf: () => loadout, loadoutsOf: () => loadouts });
  check(plan.ok === true, 'planMatch: a 4 v 4 team deathmatch', plan.ok ? '' : plan.error);
  if (!plan.ok) return;
  const start = startPayload({ seed: 1, lobby, plan, dataHash: dataFingerprint(plan.balance, data.arena), hostId: 'peer0' });
  const size = JSON.stringify(start).length;
  const read = readStartPayload(JSON.parse(JSON.stringify(start)));
  const sb = read ? startBalance(base, catalog, read) : null;
  const match = sb ? matchFromStart(sb, read) : null;
  check(!!read && !!match && dataFingerprint(sb, data.arena) === start.dataHash
    && match.mechs.every((e, i) => e.choices.length === plan.match.mechs[i].choices.length),
    'start payload: every loadout travels, the client builds the same match', `${size} chars JSON`);
  check(size <= NET_LIMITS.maxJsonChars, 'start payload fits NET_LIMITS.maxJsonChars', `${size} / ${NET_LIMITS.maxJsonChars}`);
  log(`     payload 8 mechs x ${loadouts.length} loadouts: ${size} chars`);
}

// ---- kap. 6: even teams with bots, bot names, balanced single-player Elimination

async function balanceChecks() {
  const lobbyWith = (mode, sizes, peers, bots) => {
    const slots = [];
    for (let i = 1; i <= NET_LOBBY.slots; i++) slots.push({ slot: i, peerId: peers[i] ?? null, name: peers[i] ? `P${i}` : '', ready: true });
    return { mode, difficulty: 'medium', sizes, slots, bots, format: 'teams' };
  };
  // bots off: 2 humans in team A, 1 in team B -> team B gets one bot (2 v 2)
  const off = lobbyWith('duel', [2, 2], { 1: 'h', 2: 'a', 5: 'b' }, false);
  const offBots = [...lobbyBotSlots(off)];
  check(teamTarget(off) === 2 && offBots.length === 1 && offBots[0] === 6, 'bots off: the smaller team gets bots up to the larger human team',
    `target ${teamTarget(off)}, bots ${offBots.join()}`);
  // bots on ("fill up to the maximum"): sizes 3 / 1 -> both teams 3
  const on = lobbyWith('duel', [3, 1], { 1: 'h', 5: 'b' }, true);
  check(teamTarget(on) === 3 && lobbyBotSlots(on).size === 4, 'bots on: every team filled to the larger team size',
    `bots ${[...lobbyBotSlots(on)].join()}`);
  const planOff = planMatch(data.balance, data.duelArena, off, 'h');
  const teamsOf = (plan) => [0, 1].map((t) => plan.match.mechs.filter((e) => e.team === t).length);
  check(planOff.ok && teamsOf(planOff).join() === '2,2' && planOff.mechs.filter((m) => m.bot).length === 1,
    'planMatch: even teams (2 v 2) with one bot', planOff.ok ? teamsOf(planOff).join() : planOff.error);
  if (planOff.ok) {
    const start = readStartPayload(JSON.parse(JSON.stringify(startPayload({ seed: 'b', lobby: off, plan: planOff,
      dataHash: dataFingerprint(planOff.balance, data.duelArena), hostId: 'h' }))));
    check(!!start && !!matchFromStart(data.balance, start), 'start payload of a balanced lobby is accepted by the client');
  }
  const planOn = planMatch(data.balance, data.duelArena, on, 'h');
  check(planOn.ok && teamsOf(planOn).join() === '3,3', 'planMatch bots on: 3 v 3', planOn.ok ? teamsOf(planOn).join() : planOn.error);

  // bot names: deterministic, no repeats, host string seed = client numeric round seed
  const list = await loadBotNames();
  const bots = [false, true, true, true, true, true, true, true];
  const a = pickBotNames(list, 'round-seed', bots), b = pickBotNames(list, 'round-seed', bots);
  const c = pickBotNames(list, seedFrom('round-seed'), bots);
  const named = a.filter(Boolean);
  check(list.length >= 8 && a[0] === '' && named.length === 7 && new Set(named).size === 7 && a.join() === b.join() && a.join() === c.join(),
    'bot names: from data/botNames.json, no repeats, same on every peer (string / numeric seed)', named.join(', '));
  check(pickBotNames(list, 'other-seed', bots).join() !== a.join(), 'bot names: another round seed gives other names');

  // single player Elimination (free battle): the player gets bot allies, teams even
  const duel = resolveMatch(data.balance, 'duel', { enemies: 3, balanceTeams: true });
  const sides = [0, 1].map((t) => duel.mechs.filter((e) => e.team === t).length);
  check(duel.teamMatch && sides.join() === '3,3' && duel.mechs[0].ai === false && duel.mechs.slice(1).every((e) => e.ai),
    'free battle Elimination: 3 enemies -> 2 bot allies beside the player', sides.join());
  const mission = resolveMatch(data.balance, 'duel', { enemies: 3 });
  check(mission.mechs.filter((e) => e.team === 0).length === 1, 'a session without balanceTeams keeps the player alone');
}

// ---- [C67] start by lift: one boot sequence, its shutter opens so that rideVisibleSeconds of the ride are left
function liftStartChecks() {
  const FRAME = 1 / 60;
  const visible = TDM_VIEW.rideVisibleSeconds;
  // the pure timing
  check(!bootOpenDue(0, false, visible, 1) && bootOpenDue(0, true, visible, 1) && !bootOpenDue(3, true, visible, 1)
    && bootOpenDue(2, true, visible, 1), 'bootOpenDue: held before the first ride, due with visible + open s left, at once when up');
  check(liftShutterClosed(4, visible, 1.2) === 1 && liftShutterClosed(visible, visible, 1.2) === 0
    && Math.abs(liftShutterClosed(visible + 0.6, visible, 1.2) - 0.5) < 1e-9 && liftShutterClosed(0, visible, 1.2) === 0,
  'liftShutterClosed: closed, opens linearly, open with rideVisibleSeconds left');
  // a held boot stays READY with the shutter closed
  const held = new BootSequence({ net: false });
  for (const s of BOOT_STEPS) held.done(s.id);
  held.holdOpening(true);
  for (let t = 0; t < 10; t += FRAME) held.update(FRAME);
  check(held.holding && held.phase === BOOT_PHASE.READY && held.model.shutter === 0, 'a held boot waits READY, shutter closed');
  held.holdOpening(false);
  for (let t = 0; t < held.openSeconds + BOOT_TIMING.readyHoldSeconds + 0.1; t += FRAME) held.update(FRAME);
  check(held.phase === BOOT_PHASE.OPEN, 'released: the shutter opens');
  held.dispose();
  // the arena's frame loop in short (Arena.js): the simulation runs while the boot is READY / OPENING (single player)
  const sim = makeSim();
  const boot = new BootSequence({ net: false });
  for (const s of BOOT_STEPS) boot.done(s.id);
  boot.holdOpening(true);
  const me = sim.playerIndex;
  let acc = 0, openings = 0, phase = boot.phase, rodeClosed = false, leftAtOpen = -1;
  for (let f = 0; f < 60 * 30 && boot.phase !== BOOT_PHASE.OPEN; f++) {
    if (boot.holding && bootOpenDue(sim.player.arriving, sim.reinforce.shown[me] === 1, visible, boot.openSeconds)) boot.holdOpening(false);
    boot.update(FRAME);
    if (boot.phase !== phase) { if (boot.phase === BOOT_PHASE.OPENING) openings++; phase = boot.phase; }
    if (boot.phase === BOOT_PHASE.READY || boot.phase === BOOT_PHASE.OPENING) {
      acc += FRAME;
      while (acc >= sim.dt) { acc -= sim.dt; sim.step(); }
    }
    if (sim.player.arriving > 0 && boot.model.shutter === 0) rodeClosed = true;
    if (boot.phase === BOOT_PHASE.OPEN) leftAtOpen = sim.player.arriving;
  }
  const tol = sim.dt + FRAME;
  check(boot.phase === BOOT_PHASE.OPEN && openings === 1 && rodeClosed, 'round start: one opening, the ride starts behind the closed shutter',
    `openings ${openings}, phase ${boot.phase}`);
  check(Math.abs(leftAtOpen - visible) <= tol, 'round start: the shutter is open with rideVisibleSeconds of the ride left',
    `${leftAtOpen.toFixed(3)} s left (want ${visible} ± ${tol.toFixed(3)})`);
  boot.dispose();
}

async function main() {
  const load = async (p) => (await fetch(p)).json();
  data.balance = await load('../data/balance.json');
  data.arena = await load('../data/arenas/tdm_test.json');
  data.duelArena = await load('../data/arenas/duel.json');   // [kap. 6] Elimination lobby checks
  let catalog = null;
  try {   // as net-test: the workshop catalog + the start loadout of data/loadout.json
    catalog = (await loadLoadoutData()).catalog;
    data.startLoadout = (await load('../data/loadout.json')).start?.loadout ?? null;
  } catch (e) { log(`workshop data not loaded: ${e?.message ?? e}`); }
  startChecks();
  respawnChecks();
  choiceChecks();
  queueChecks();
  endChecks();
  determinismChecks();
  arenaChecks();
  liftStartChecks();
  netChecks(catalog);
  await balanceChecks();
  const src = await (await fetch('../src/sim/reinforce.js')).text();
  const m = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '').match(FORBIDDEN);
  check(!m, 'src/sim/reinforce.js uses no forbidden API', m ? `found "${m[0]}"` : '');
  log(`\n<b class="${failures ? 'bad' : 'ok'}">${failures ? `${failures} FAILED` : 'ALL OK'}</b>`);
}

main().catch((err) => { console.error(err); log(`<span class="bad">ERROR</span> ${err?.stack || err}`); });
