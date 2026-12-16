// STEEL MEN: Crew - headless checks of Practice / Trénink (block C135, src/sim/practice.js, src/ai/PracticeBrain.js):
// the match (roster, roles, easy difficulty, no choices), the map (obstacles = the pieces' boxes, points free, the room
// closed but for its doorway), range mechs that never fire and walk their paths, the short-range tower, the room bot that
// attacks only after the player walked in, every comeback (range mech, room, player at the entrance), no round end,
// determinism, the menus (Practice last in Play, no targets mode in Solo, never online) and the forbidden APIs.
// Open dev/practice-test.html through the local server (port 8090). Output: ALL OK or the list of failures.
import { ArenaSim, PHASE } from '../src/sim/ArenaSim.js';
import { resolveMatch, modeLimits, RESULT, MODE, MATCH_FORMAT, PRACTICE_ROLE } from '../src/sim/match.js';
import { damageMech } from '../src/sim/damage.js';
import { damageTarget } from '../src/sim/targets.js';
import { createCommand, setMechFacing } from '../src/sim/mech.js';
import { EV } from '../src/sim/events.js';
import { ROOM, ROLE } from '../src/sim/practice.js';
import { createBrain } from '../src/ai/MechBrain.js';
import { obstaclesFromPieces } from '../src/view/assets/mapLayout.js';
import { ARENA_RULES, MENU, ARENA_MENU, NET_LOBBY, PRACTICE_MENU, PRACTICE_AI } from '../src/config.js';

const FORBIDDEN = /Math\.random|Date\.now|performance\.now|new Date\b|\bdocument\b|\bwindow\b|requestAnimationFrame|from\s+['"]three['"]|\bfetch\s*\(|localStorage|navigator\./;
const SEED = 'practice-test';
const DET_TICKS = 3600;   // 2 min (60 Hz) of AI play for the determinism check
const HASH_EVERY = 30;
const EPS = 0.05;

const out = document.getElementById('out');
const lines = [];
let failures = 0;
const log = (s) => { lines.push(s); out.innerHTML = lines.join('\n'); };
const check = (ok, label, detail = '') => {
  if (!ok) failures++;
  log(`<span class="${ok ? 'ok' : 'bad'}">${ok ? 'OK  ' : 'FAIL'}</span> ${label}${detail ? ` - ${detail}` : ''}`);
};

const data = { balance: null, arena: null, pieces: null, net: null };

function makeSim({ seed = SEED, autoPlayer = false } = {}) {
  const match = resolveMatch(data.balance, MODE.PRACTICE, {});
  return new ArenaSim({ balance: data.balance, arena: data.arena, match, rules: ARENA_RULES, seed, createBrain, autoPlayer });
}

const ticks = (sim, s) => Math.round(s * sim.hz);
const idleCmd = createCommand();

/** Steps with the player standing still; onTick(sim) after every tick (events of that tick readable) */
function run(sim, n, onTick = null) {
  for (let i = 0; i < n; i++) {
    sim.step(idleCmd);
    if (onTick) onTick(sim);
  }
}

/** Puts mech i at (x, z) standing (test only) */
function place(sim, i, x, z, yawDeg = null) {
  const m = sim.mechs[i];
  m.x = m.prevX = x; m.z = m.prevZ = z; m.speed = 0; m.strafeSpeed = 0;
  if (yawDeg !== null) setMechFacing(m, yawDeg * Math.PI / 180);
}

function kill(sim, i, killer = -1) {
  const m = sim.mechs[i];
  m.protect = 0;
  damageMech(sim, m, m.def.corePart, 1e9, killer, m.x, m.z, m.x, 2, m.z);
}

const eventsOf = (sim, type) => sim.events.list.slice(0, sim.events.count).filter((e) => e.type === type);
const indexesWith = (sim, role) => sim.mechs.map((_, i) => i).filter((i) => sim.practice.role[i] === role);
const dist = (m, x, z) => Math.hypot(m.x - x, m.z - z);

// ------------------------------------------------------------------------------------------------ match

function matchChecks() {
  const b = data.balance;
  const lim = modeLimits(b, MODE.PRACTICE);
  check(lim?.practice === true && lim.format === MATCH_FORMAT.PRACTICE && lim.maxMechs === 1, 'modeLimits: Practice = one player');
  const m = resolveMatch(b, MODE.PRACTICE, { difficulty: 'hard', enemies: 3, arena: 'district7', mechs: [{ team: 0 }, { team: 1 }] });
  const mode = b.modes.practice;
  check(m.mode === 'practice' && m.arena === mode.arena && m.difficulty === 'easy', 'match: own arena, easy difficulty whatever the options',
    `${m.arena} / ${m.difficulty}`);
  check(m.mechs.length === 1 + mode.rangeMechs.length + 1 && m.mechs[0].ai === false && m.mechs[0].team === 0,
    'match: player + one range mech per rangeMechs id + the room bot', `${m.mechs.length}`);
  check(m.mechs.slice(1, -1).every((e, k) => e.practice === PRACTICE_ROLE.RANGE && e.mech === mode.rangeMechs[k] && e.team === 1 && e.spawn === k)
    && m.mechs.at(-1).practice === PRACTICE_ROLE.ROOM && m.mechs.at(-1).mech === mode.roomMech, 'match: roles, mechs and spawns');
  check(m.targets === true && m.winOnNoEnemies === false && m.goalKills === 0 && m.roundTimeLimit === 0 && !m.teamMatch,
    'match: the tower, no end condition');
  check(m.practice.range === mode.respawn.range && m.practice.player === mode.respawn.player && m.practice.room === mode.respawn.room
    && m.practice.protect === mode.respawn.protect, 'match: respawn rules from the data');
  const own = resolveMatch(b, MODE.PRACTICE, { playerMech: 'lancer' });
  check(own.mechs[0].mech === 'lancer', 'match: the player keeps its own mech (loadout)');
  check(b.targets.towerClose && b.targets.towerClose.range < b.targets.turret.range
    && b.targets.towerClose.weapon === b.targets.turret.weapon && b.targets.towerClose.shape === b.targets.turret.shape,
    'balance: towerClose = the turret with a shorter range', `${b.targets.towerClose?.range} < ${b.targets.turret.range}`);
  // the old targets mode stays only as a test fixture
  check(resolveMatch(b, MODE.TARGETS).targets === true, 'balance: modes.targets still resolves (test fixture)');
}

// ------------------------------------------------------------------------------------------------ map

/** Does the circle (x, z, r) overlap box o { x, z, w, d }? */
const hitsBox = (x, z, r, o) => Math.abs(x - o.x) < o.w / 2 + r && Math.abs(z - o.z) < o.d / 2 + r;

function mapChecks() {
  const a = data.arena;
  const want = obstaclesFromPieces(data.pieces, a.pieces);
  const same = want.length === a.obstacles.length && want.every((o, i) => ['x', 'z', 'w', 'd', 'h'].every((k) => Math.abs(o[k] - a.obstacles[i][k]) < 0.011));
  check(same, 'map: obstacles = the pieces\' boxes (obstaclesFromPieces)', same ? '' : `paste: ${JSON.stringify(want)}`);
  const r = ARENA_RULES.mech.radius;
  const half = a.size / 2;
  const free = (x, z, what) => {
    const bad = a.obstacles.findIndex((o) => hitsBox(x, z, r, o));
    const inside = Math.abs(x) < half - r && Math.abs(z) < half - r;
    check(bad < 0 && inside, `map: ${what} is free`, bad >= 0 ? `obstacle ${bad}` : inside ? '' : 'outside');
  };
  free(a.playerStart.x, a.playerStart.z, 'playerStart');
  a.practice.range.forEach((p, k) => {
    if (!p.path) { free(p.x, p.z, `range point ${k}`); return; }
    const steps = 20;
    for (let s = 0; s + 1 < p.path.length; s++) {
      for (let j = 0; j <= steps; j++) {
        const x = p.path[s][0] + (p.path[s + 1][0] - p.path[s][0]) * j / steps;
        const z = p.path[s][1] + (p.path[s + 1][1] - p.path[s][1]) * j / steps;
        if (a.obstacles.some((o) => hitsBox(x, z, r, o))) { check(false, `map: range path ${k} is free`, `blocked at (${x}, ${z})`); return; }
      }
    }
    check(true, `map: range path ${k} is free`);
  });
  const room = a.practice.room;
  free(room.bot.x, room.bot.z, 'room bot');
  free(room.entrance.x, room.entrance.z, 'room entrance');
  const t = room.trigger;
  const inT = (x, z) => Math.abs(x - t.x) <= t.w / 2 && Math.abs(z - t.z) <= t.d / 2;
  check(inT(room.bot.x, room.bot.z) && !inT(room.entrance.x, room.entrance.z) && !inT(a.playerStart.x, a.playerStart.z),
    'map: the bot inside the trigger, entrance and playerStart outside');
  // the room is closed but for the doorway: walk a ring just outside the trigger and find the open stretches
  const ring = [];
  const step = 0.5, m = 2;
  const x0 = t.x - t.w / 2 - m, x1 = t.x + t.w / 2 + m, z0 = t.z - t.d / 2 - m, z1 = t.z + t.d / 2 + m;
  for (let x = x0; x <= x1; x += step) { ring.push([x, z0]); }
  for (let z = z0; z <= z1; z += step) { ring.push([x1, z]); }
  for (let x = x1; x >= x0; x -= step) { ring.push([x, z1]); }
  for (let z = z1; z >= z0; z -= step) { ring.push([x0, z]); }
  const open = ring.map(([x, z]) => !a.obstacles.some((o) => hitsBox(x, z, 0.01, o)));
  const gaps = [];
  let run0 = -1;
  for (let i = 0; i <= open.length; i++) {
    const o = i < open.length && open[i];
    if (o && run0 < 0) run0 = i;
    if (!o && run0 >= 0) { gaps.push((i - run0) * step); run0 = -1; }
  }
  const wide = gaps.filter((g) => g >= 2 * r);
  check(wide.length === 1 && wide[0] >= 2 * r + 4, 'map: the room has exactly one doorway a mech walks through', `gaps ${gaps.map((g) => g.toFixed(1)).join(', ')}`);
  const tower = a.targets.find((x) => x.kind === 'towerClose');
  check(!!tower, 'map: the short-range tower stands on the map');
  if (tower) {
    const range = data.balance.targets.towerClose.range;
    check(Math.hypot(tower.x - a.playerStart.x, tower.z - a.playerStart.z) > range && Math.hypot(tower.x - room.entrance.x, tower.z - room.entrance.z) > range,
      'map: playerStart and the room entrance are out of the tower\'s range');
  }
}

// ------------------------------------------------------------------------------------------------ range mechs

function rangeChecks() {
  const sim = makeSim();
  const range = indexesWith(sim, ROLE.RANGE);
  check(range.length === data.arena.practice.range.length && sim.practice.roomBot === sim.mechs.length - 1,
    'sim: roles (range mechs, the room bot)', `${range.length} range, room ${sim.practice.roomBot}`);
  check(sim.brains[0] === null && range.every((i) => sim.brains[i] && sim.brains[i].constructor.name === 'RangeBrain')
    && sim.brains[sim.practice.roomBot]?.constructor.name === 'RoomBrain', 'sim: brains by role');
  // the player stands in front of the range for 20 s: nobody fires, no trigger is ever pressed
  place(sim, 0, -70, -32, 180);
  sim.player.protect = 1e6;
  const starts = range.map((i) => ({ x: sim.mechs[i].x, z: sim.mechs[i].z }));
  let pressed = 0, shots = 0;
  const far = range.map(() => 0);   // farthest each got from its start (a walker turns back at its path's end)
  run(sim, ticks(sim, 20), (s) => {
    range.forEach((i, k) => { far[k] = Math.max(far[k], dist(s.mechs[i], starts[k].x, starts[k].z)); });
    for (const i of range) {
      const c = s.commands[i];
      if (c.fireLeft || c.fireRight || c.lockTarget || c.ability1 || c.ability2 || c.shieldBash) pressed++;
      for (const arm of s.mechs[i].arms) if (c[arm.mount.trigger]) pressed++;
    }
    for (let k = 0; k < s.projectiles.count; k++) if (range.includes(s.projectiles.list[k].owner)) shots++;
  });
  check(pressed === 0 && shots === 0 && range.every((i) => sim.mechs[i].stats.shots === 0), 'range mechs never fire (20 s, player 15 m away)',
    `pressed ${pressed}, projectiles ${shots}`);
  const walkers = range.filter((i) => sim.mechs[i].spawn.path);
  check(walkers.length > 0 && walkers.every((i) => far[range.indexOf(i)] > 8),
    'range mechs with a path walk it', `farthest ${walkers.map((i) => far[range.indexOf(i)].toFixed(1)).join(', ')} m`);
  const standers = range.filter((i) => !sim.mechs[i].spawn.path);
  check(standers.every((i) => far[range.indexOf(i)] < 0.5), 'range mechs without a path stand');
  check(sim.player.alive && sim.result === RESULT.NONE, 'the player was never attacked at the range');
  // a destroyed range mech comes back whole at its start after respawn.range s; no round end
  const i = standers[0] ?? range[0];
  kill(sim, i, 0);
  check(!sim.mechs[i].alive && sim.result === RESULT.NONE, 'a destroyed range mech ends nothing');
  let back = -1;
  const due = ticks(sim, data.balance.modes.practice.respawn.range);
  for (let k = 1; k <= due + 2 && back < 0; k++) {
    sim.step(idleCmd);
    if (eventsOf(sim, EV.MECH_RESPAWN).some((e) => e.a === i)) back = k;
  }
  const m = sim.mechs[i];
  check(back >= due - 1 && back <= due + 1 && m.alive && m.hp === m.maxHp && dist(m, m.spawn.x, m.spawn.z) < EPS,
    'the range mech comes back whole at its start after respawn.range', `after ${back} ticks (due ${due})`);
  check(sim.player.stats.kills === 1, 'the kill counts in the player\'s stats');
  // every enemy down: still no end
  for (let k = 1; k < sim.mechs.length; k++) if (sim.mechs[k].alive) kill(sim, k, 0);
  run(sim, 5);
  check(sim.result === RESULT.NONE && sim.phase === PHASE.PLAYING, 'no round end with every enemy down');
}

// ------------------------------------------------------------------------------------------------ tower

function towerChecks() {
  const sim = makeSim();
  const ti = sim.targets.findIndex((x) => x.kind.id === 'towerClose');
  check(ti >= 0, 'sim: the tower is a simulation target');
  if (ti < 0) return;
  const t = sim.targets[ti];
  const range = t.kind.range;
  sim.player.protect = 1e6;
  // just outside its range (with a clear line): never fires
  let fired = 0;
  const hold = (x, z) => (s) => { place(s, 0, x, z); fired += eventsOf(s, EV.ENEMY_FIRE).filter((e) => e.a === ti).length; };
  run(sim, ticks(sim, 12), hold(t.x, t.z + range + 15));
  check(fired === 0, `the tower does not fire at ${range + 15} m`, `${fired} shots`);
  fired = 0;
  run(sim, ticks(sim, 8), hold(t.x, t.z + range * 0.6));
  check(fired > 0, `the tower fires at ${Math.round(range * 0.6)} m`, `${fired} shots`);
  // destroyed: back after its respawn
  for (let z = 0; z < t.zoneHp.length; z++) if (t.kind.shape.zones[z].critical) damageTarget(sim, t, z, 1e9, 0);
  check(!t.alive, 'the tower can be destroyed');
  run(sim, ticks(sim, t.kind.respawn) + 2);
  check(t.alive && t.zoneHp.every((hp, z) => hp === t.kind.zoneHp[z]), 'the tower comes back whole after its respawn');
}

// ------------------------------------------------------------------------------------------------ room

function roomChecks() {
  const sim = makeSim();
  const p = sim.practice;
  const bi = p.roomBot;
  const bot = sim.mechs[bi];
  const room = data.arena.practice.room;
  const t = room.trigger;
  sim.player.protect = 1e6;
  // outside: the bot stands and never fires
  place(sim, 0, room.entrance.x, room.entrance.z, room.entrance.yawDeg);
  run(sim, ticks(sim, 10), (s) => place(s, 0, room.entrance.x, room.entrance.z));
  check(p.room === ROOM.READY && bot.stats.shots === 0 && dist(bot, bot.spawn.x, bot.spawn.z) < 0.5, 'room: the bot waits while the player stays outside',
    `room ${p.room}, shots ${bot.stats.shots}`);
  // walk in: the room fights, the bot attacks
  place(sim, 0, t.x - t.w / 4, t.z, -90);
  sim.step(idleCmd);
  check(p.room === ROOM.ACTIVE && p.entered === 1, 'room: the player inside the trigger wakes the room');
  let firstShot = -1;
  for (let k = 0; k < ticks(sim, 40) && firstShot < 0; k++) {
    sim.step(idleCmd);
    if (bot.stats.shots > 0) firstShot = k;
  }
  check(firstShot >= 0, 'room: the bot attacks after the player walked in', firstShot >= 0 ? `first shot after ${(firstShot / sim.hz).toFixed(1)} s` : 'no shot in 40 s');
  // the bot destroyed: the room resets after respawn.room s, the bot back whole (and wakes again: the player is still inside)
  place(sim, 0, t.x - t.w / 4, t.z);
  kill(sim, bi, 0);
  sim.step(idleCmd);
  check(p.room === ROOM.RESET && !bot.alive && sim.result === RESULT.NONE, 'room: the bot destroyed -> RESET, no round end');
  const due = ticks(sim, data.balance.modes.practice.respawn.room);
  let back = -1;
  for (let k = 1; k <= due + 2 && back < 0; k++) {
    sim.step(idleCmd);
    if (eventsOf(sim, EV.MECH_RESPAWN).some((e) => e.a === bi)) back = k;
  }
  check(back >= due - 2 && back <= due + 1 && bot.alive && bot.hp === bot.maxHp && dist(bot, bot.spawn.x, bot.spawn.z) < EPS,
    'room: the bot comes back whole at its point after respawn.room', `after ${back} ticks (due ${due})`);
  check(p.room === ROOM.ACTIVE && p.entered === 2, 'room: the player still inside wakes it again');
  // the player falls in the fight: back at the entrance, the room ready again with the bot at its point
  run(sim, ticks(sim, 2));
  sim.player.protect = 0;
  kill(sim, 0, bi);
  sim.step(idleCmd);
  check(!sim.player.alive && p.room === ROOM.RESET && sim.result === RESULT.NONE && sim.phase === PHASE.PLAYING,
    'room: the player destroyed -> RESET, no round end');
  run(sim, Math.max(ticks(sim, data.balance.modes.practice.respawn.player), due) + 2);
  check(sim.player.alive && dist(sim.player, room.entrance.x, room.entrance.z) < EPS, 'room: the player comes back at the entrance',
    `at (${sim.player.x.toFixed(1)}, ${sim.player.z.toFixed(1)})`);
  check(p.room === ROOM.READY && bot.alive && dist(bot, bot.spawn.x, bot.spawn.z) < EPS && bot.hp === bot.maxHp,
    'room: ready again, the bot whole at its point (dormant)');
  // [user 2026-12-16] the player leaves the fighting room: after respawn.leave s it falls asleep, the bot back whole at its point
  sim.player.protect = 1e6;
  const leave = ticks(sim, data.balance.modes.practice.respawn.leave ?? 0);
  const stayOut = (s) => place(s, 0, room.entrance.x, room.entrance.z);
  place(sim, 0, t.x - t.w / 4, t.z, -90);
  run(sim, ticks(sim, 3));
  bot.hp = Math.max(1, Math.floor(bot.maxHp / 2));   // hurt, so "whole" is seen
  check(p.room === ROOM.ACTIVE, 'room: awake again with the player inside');
  // out for a moment and back in: the countdown is cancelled
  if (leave > 2) {
    run(sim, Math.floor(leave / 2), stayOut);
    place(sim, 0, t.x - t.w / 4, t.z);
    run(sim, leave);
    check(p.room === ROOM.ACTIVE, 'room: back inside before respawn.leave keeps the room fighting');
  }
  let slept = -1;
  for (let k = 1; k <= leave + 3 && slept < 0; k++) {
    stayOut(sim);
    sim.step(idleCmd);
    if (p.room === ROOM.READY) slept = k;
  }
  check(slept >= leave - 1 && slept <= leave + 2 && bot.alive && bot.hp === bot.maxHp && dist(bot, bot.spawn.x, bot.spawn.z) < EPS,
    'room: the player outside for respawn.leave -> asleep, the bot whole at its point', `after ${slept} ticks (due ${leave}), hp ${bot.hp}/${bot.maxHp}`);
  const shots = bot.stats.shots;
  run(sim, ticks(sim, 5), stayOut);
  check(p.room === ROOM.READY && bot.stats.shots === shots && dist(bot, bot.spawn.x, bot.spawn.z) < 0.5, 'room: asleep, the bot stands again (dormant)');
  // the player destroyed outside a fight: back at playerStart
  sim.player.protect = 0;
  place(sim, 0, 0, 0);
  kill(sim, 0, -1);
  run(sim, ticks(sim, data.balance.modes.practice.respawn.player) + 2);
  const s = data.arena.playerStart;
  check(sim.player.alive && dist(sim.player, s.x, s.z) < EPS && p.room === ROOM.READY, 'the player destroyed outside the room comes back at playerStart');
}

// ------------------------------------------------------------------------------------------------ determinism

function determinismChecks() {
  const a = makeSim({ autoPlayer: true });
  const b = makeSim({ autoPlayer: true });
  let diverged = -1;
  for (let k = 1; k <= DET_TICKS && diverged < 0; k++) {
    a.step(); b.step();
    if (k % HASH_EVERY === 0 && a.stateHash() !== b.stateHash()) diverged = k;
  }
  check(diverged < 0, `determinism: two runs, ${DET_TICKS / 60} min of AI play, equal hashes`, diverged >= 0 ? `diverged at tick ${diverged}` : '');
  const c = makeSim({ autoPlayer: true });
  c.reset(SEED);
  let same = true;
  const d = makeSim({ autoPlayer: true });
  for (let k = 1; k <= 600; k++) { c.step(); d.step(); if (c.stateHash() !== d.stateHash()) { same = false; break; } }
  check(same, 'determinism: reset(seed) = a fresh simulation');
}

// ------------------------------------------------------------------------------------------------ menus

function menuChecks() {
  const items = MENU.playItems.map((it) => it.action);
  check(items.at(-1) === PRACTICE_MENU.action && items.slice(0, 3).join() === 'campaign,solo,multiplayer', 'menu: Practice is the last Play item',
    items.join(', '));
  check(MENU.playBack[PRACTICE_MENU.screen] === MENU.playScreen, 'menu: Back from Practice leads to Play');
  check(!ARENA_MENU.modes.includes(MODE.TARGETS) && !ARENA_MENU.modes.includes(MODE.PRACTICE), 'menu: Solo offers neither targets nor practice',
    ARENA_MENU.modes.join(', '));
  check(!data.net.netModes.includes(MODE.PRACTICE) && !data.net.netModes.includes(MODE.TARGETS), 'network: Practice is never offered online');
  check(PRACTICE_MENU.mode === MODE.PRACTICE && PRACTICE_AI.walkThrottle > 0 && PRACTICE_AI.walkThrottle <= 1, 'config: practice constants');
}

async function main() {
  const load = async (p) => (await fetch(p)).json();
  data.balance = await load('../data/balance.json');
  data.arena = await load('../data/arenas/practice.json');
  data.pieces = await load('../data/mapPieces.json');
  data.net = NET_LOBBY;
  matchChecks();
  mapChecks();
  rangeChecks();
  towerChecks();
  roomChecks();
  determinismChecks();
  menuChecks();
  for (const file of ['../src/sim/practice.js', '../src/ai/PracticeBrain.js']) {
    const src = await (await fetch(file)).text();
    const m = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '').match(FORBIDDEN);
    check(!m, `${file.slice(3)} uses no forbidden API`, m ? `found "${m[0]}"` : '');
  }
  log(`\n<b class="${failures ? 'bad' : 'ok'}">${failures ? `${failures} FAILED` : 'ALL OK'}</b>`);
}

main().catch((err) => { console.error(err); log(`<span class="bad">ERROR</span> ${err?.stack || err}`); });
