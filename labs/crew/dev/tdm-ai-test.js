// STEEL MEN: Crew - headless checks of the team deathmatch AI (block C69, src/ai/MechBrain.js + bunkerNav.js +
// botLoadout.js): bots leave their bunker after every lift ride, nobody camps in another team's doorway, enemies behind
// their own barrier are ignored, another team's barrier is a wall, eye / aim over the bunker ground (groundAt, C68),
// no cover on a bunker floor, the loadout counter pick by the killers' roles (C66), the round ends on reinforcements,
// determinism. 4 v 4 bots on district7_tdm and tdm_test.
// Open dev/tdm-ai-test.html through the local server (port 8090). Output: ALL OK or the list of failures.
// Afterwards dev/sim-test.html (the other AI checks) must still pass.
import { ArenaSim } from '../src/sim/ArenaSim.js';
import { resolveMatch, RESULT } from '../src/sim/match.js';
import { REINF } from '../src/sim/reinforce.js';
import { groundAt, barrierBlocks } from '../src/sim/barriers.js';
import { createHit } from '../src/sim/raycast.js';
import { createBrain } from '../src/ai/MechBrain.js';
import { freeDistance, findCover } from '../src/ai/navigation.js';
import { interiorAt, onBunkerFloor, patrolPoint, foreignZoneAt } from '../src/ai/bunkerNav.js';
import { setBotLoadoutData, clearBotLoadoutData, botLoadoutReady, defRoleIds, counterChoice, counterMemory,
  counterPickUnknown, counterPickMissing } from '../src/ai/botLoadout.js';
import { Rng } from '../src/sim/Rng.js';
import { mechRoles } from '../src/loadout/roles.js';
import { loadLoadoutData } from '../src/loadout/data.js';
import { ARENA_RULES } from '../src/config.js';

const FORBIDDEN = /Math\.random|Date\.now|performance\.now|new Date\b|\bdocument\b|\bwindow\b|requestAnimationFrame|from\s+['"]three['"]|\bfetch\s*\(|localStorage|navigator\./;
// the brain and every module it reaches (review C69 6.4: the role chain is server code too), paths under src/
const AI_FILES = ['ai/MechBrain.js', 'ai/bunkerNav.js', 'ai/botLoadout.js', 'ai/navigation.js', 'loadout/roles.js',
  'loadout/loadout.js', 'loadout/catalog.js', 'cosmetics/shape.js', 'config/loadout.js', 'config/cosmetics.js'];
const MODE = 'tdm';
const SEED = 'tdm-ai-test';
const EXIT_LIMIT_S = 20;        // N: every bot is out of its bunker this long after its lift ride (or destroyed)
const CAMP_LIMIT_S = 12;        // nobody stays longer in another team's doorway (campMaxSeconds 5 + the way out)
const TEST_DOOR_R = 20;         // the test's doorway zone (m round a barrier centre; the AI keeps out of 26 m)
const TEST_OPEN_R = 30;         // the test's zone of a bunker without barriers (m round its centre; the AI: 39 m)
const ROUND_LIMIT_S = 1200;     // the round must end (a team out of reinforcements) within this
const TEST_REINFORCEMENTS = 6;  // per team in the fight runs (20 would take too long)
const DET_TICKS = 3600;
const HASH_EVERY = 30;
const PLAYER_CHOICES = ['gunner', 'brawler', 'lancer'];   // mech 0 (with a brain, not auto) = standard + these
const GROUND_EPS = 0.05;
const PATROL_LIMIT_S = 10;      // N: a bot without a target is off its place within this ...
const PATROL_MIN_MOVE = 15;     // ... by at least this many metres

const out = document.getElementById('out');
const lines = [];
let failures = 0;
const log = (s) => { lines.push(s); out.innerHTML = lines.join('\n'); };
const info = (s) => log(`<span class="info">    ${s}</span>`);
const check = (ok, label, detail = '') => {
  if (!ok) failures++;
  log(`<span class="${ok ? 'ok' : 'bad'}">${ok ? 'OK  ' : 'FAIL'}</span> ${label}${detail ? ` - ${detail}` : ''}`);
};
const pause = () => new Promise((r) => setTimeout(r, 0));

const data = { balance: null, d7: null, test: null, catalog: null };

/** 4 v 4 bots (mech 0 too: autoPlayer brain, with loadout choices) */
function makeSim({ arena, over = {}, seed = SEED, difficulty = 'medium' } = {}) {
  const balance = structuredClone(data.balance);
  Object.assign(balance.modes[MODE], over);
  const match = resolveMatch(balance, MODE, { difficulty, playerChoices: PLAYER_CHOICES });
  return new ArenaSim({ balance, arena, match, rules: ARENA_RULES, seed, createBrain, autoPlayer: true });
}

const run = (sim, n) => { for (let i = 0; i < n; i++) sim.step(); };
const place = (m, x, z) => { m.x = m.prevX = x; m.z = m.prevZ = z; };
const inRect = (q, x, z) => x >= q.minX && x <= q.maxX && z >= q.minZ && z <= q.maxZ;

/** Until every mech is in play (start delay + lift); returns false when that never happened */
function runToPlay(sim) {
  for (let t = 0; t < 30 * sim.hz; t++) {
    if (sim.mechs.every((m, i) => m.alive && sim.reinforce.state[i] === REINF.ACTIVE)) return true;
    sim.step();
  }
  return false;
}

/** The test's own view of the bunkers (independent of bunkerNav.js): floor, doorways (barrier centres), bay extent */
function bunkerGeom(sim) {
  const arena = sim.world.arena;
  return arena.bunkers.map((b) => {
    const floor = (arena.grounds ?? []).find((g) => !g.ramp && inRect(g, b.x, b.z)) ?? null;
    const doors = (arena.barriers ?? []).filter((q) => q.team === b.team)
      .map((q) => ({ x: (q.minX + q.maxX) / 2, z: (q.minZ + q.maxZ) / 2 }));
    let ext = 0;
    for (const bay of b.bays) ext = Math.max(ext, Math.hypot(bay.x - b.x, bay.z - b.z));
    return { team: b.team, x: b.x, z: b.z, floor, doors, ext: ext + b.radius };
  });
}

/** Mech m is out of its own bunker: off the sunken floor and the ramp (terrain), or past the bays of an open bunker */
function outOfBunker(sim, geom, m) {
  const g = geom.find((q) => q.team === m.team);
  if (!g) return true;
  if (g.floor) return !inRect(g.floor, m.x, m.z) && groundAt(sim.world.arena, m.x, m.z) > -GROUND_EPS;
  return Math.hypot(m.x - g.x, m.z - g.z) > g.ext;
}

/** Mech m stands in another team's doorway zone (the test's radii) */
function inForeignDoor(geom, m) {
  for (const g of geom) {
    if (g.team === m.team) continue;
    if (g.doors.length > 0) {
      for (const d of g.doors) if (Math.hypot(m.x - d.x, m.z - d.z) < TEST_DOOR_R) return true;
    } else if (Math.hypot(m.x - g.x, m.z - g.z) < TEST_OPEN_R) return true;
  }
  return false;
}

// ---- static: exits, interiors, zones from the data

function navChecks() {
  for (const [label, arena] of [['district7_tdm', data.d7], ['tdm_test', data.test]]) {
    const sim = makeSim({ arena });
    const brain = sim.brains.find((b) => b && b.nav);
    const nav = brain?.nav;
    check(!!nav && nav.bunkers.length === 2, `${label}: bunker navigation prepared for both teams`);
    if (!nav) continue;
    const arenaW = sim.world.arena;
    const r = sim.rules.mech.radius;
    for (const b of nav.bunkers) {
      const bars = (arenaW.barriers ?? []).filter((q) => q.team === b.team).length;
      check(b.exits.length === Math.max(1, bars), `${label} team ${b.team}: one exit per barrier (open bunker: one)`,
        `${b.exits.length} exits, ${bars} barriers`);
      for (const e of b.exits) {
        const outward = (e.cx - b.x) * e.dx + (e.cz - b.z) * e.dz;
        const clear = arenaW.obstacles.every((o) => {
          const cx = Math.max(o.minX, Math.min(e.ox, o.maxX)), cz = Math.max(o.minZ, Math.min(e.oz, o.maxZ));
          return Math.hypot(e.ox - cx, e.oz - cz) >= r;
        });
        check((e.open || outward > 0) && Math.abs(groundAt(arenaW, e.ox, e.oz)) < GROUND_EPS && clear
          && interiorAt(nav, e.ox, e.oz) < 0,
          `${label} team ${b.team}: exit outwards, outside point on the terrain, clear, not in a bunker`,
          `outside (${e.ox.toFixed(1)}, ${e.oz.toFixed(1)}), ${e.out.toFixed(1)} m from the doorway, zone ${e.zoneR} m`);
        if (!e.open) {
          check(groundAt(arenaW, e.ix, e.iz) < -4 && interiorAt(nav, e.ix, e.iz) >= 0,
            `${label} team ${b.team}: inside waypoint on the hall floor`, `y ${groundAt(arenaW, e.ix, e.iz)}`);
        }
      }
      if (bars > 0) check(!!b.interior, `${label} team ${b.team}: interior = the sunken floor`);
      else check(b.interior === null, `${label} team ${b.team}: open bunker without an interior`);
    }
  }
}

// ---- barrier = wall for the other team's feelers; sheltered enemies ignored; heights; cover

function unitChecks() {
  const sim = makeSim({ arena: data.d7 });
  check(runToPlay(sim), 'district7_tdm: every mech arrives (start delay + lift)');
  const arena = sim.world.arena;
  const nav = sim.brains.find((b) => b && b.nav).nav;
  const red = nav.bunkers.find((b) => b.team === 1);
  const blue = nav.bunkers.find((b) => b.team === 0);
  const e = red.exits[0];
  const r = sim.rules.mech.radius, share = sim.rules.ai.feelerRadiusShare;
  const len = e.out + 8;
  const foreign = freeDistance(sim, e.ox, e.oz, -e.dx, -e.dz, len, r, share, 0);
  const own = freeDistance(sim, e.ox, e.oz, -e.dx, -e.dz, len, r, share, 1);
  const none = freeDistance(sim, e.ox, e.oz, -e.dx, -e.dz, len, r, share);
  check(foreign < e.out && own > e.out + 2 && Math.abs(none - own) < 1e-9,
    'feelers: the red barrier is a wall for blue, open for red (and without a team as before)',
    `blue ${foreign.toFixed(1)} m, red ${own.toFixed(1)} m, doorway at ${e.out.toFixed(1)} m`);
  check(barrierBlocks(arena, 0, e.ox, e.oz, e.ix, e.iz, r) && !barrierBlocks(arena, 1, e.ox, e.oz, e.ix, e.iz, r),
    'barrierBlocks (C68) agrees: blue cannot walk in, red can');

  // sheltered: every red mech inside its hall -> a blue bot has no target; one red outside -> that one
  const bi = sim.mechs.findIndex((m, i) => m.team === 0 && i !== sim.playerIndex && sim.brains[i]);
  const brain = sim.brains[bi];
  const reds = sim.mechs.filter((m) => m.team === 1);
  const n = red.interior;
  const cx = (n.minX + n.maxX) / 2, cz = (n.minZ + n.maxZ) / 2;
  reds.forEach((m, k) => place(m, cx + (k - 1.5) * 9, cz));
  brain.target = -1;
  brain.perceive(sim);
  check(brain.target === -1, 'enemies behind their own barrier are ignored (no target, no hunt into their bunker)',
    `target ${brain.target}`);
  const blueOut = blue.exits[0];
  place(reds[0], blueOut.ox + blueOut.dx * 30, blueOut.oz + blueOut.dz * 30);
  brain.perceive(sim);
  check(brain.target === reds[0].index, 'an enemy outside is the target again', `target ${brain.target}`);

  // eye / aim over the ground: the bot on its hall floor (-5), the target on the terrain
  const bm = sim.mechs[bi];
  place(bm, blueOut.ix, blueOut.iz);
  const t = reds[0];
  brain.target = t.index; brain.visible = true; brain.errPitch = 0; brain.errYaw = 0;
  brain.targetDist = Math.hypot(t.x - bm.x, t.z - bm.z);
  brain.aim(sim, sim.commands[bi], t, sim.dt);
  const gy = groundAt(arena, bm.x, bm.z);
  const want = Math.atan2(t.def.aimY + groundAt(arena, t.x, t.z) - sim.rules.mech.eyeHeight - gy,
    Math.max(brain.targetDist, sim.rules.ai.aimMinDistance));
  check(gy < -4 && Math.abs(brain.wantPitch - want) < 1e-9, 'aim pitch from the eye over the hall floor (groundAt)',
    `floor ${gy}, pitch ${(brain.wantPitch * 180 / Math.PI).toFixed(2)} deg`);

  // cover: never on a bunker floor (no retreat into the bunker)
  const hit = createHit();
  const cover = { x: 0, z: 0 };
  let found = 0, onFloor = 0;
  for (const [tx, tz] of [[-60, -60], [-100, -40], [-40, -100], [0, 0], [-120, -60]]) {
    for (const retreat of [false, true]) {
      if (findCover(sim, blueOut.ox, blueOut.oz, tx, tz, retreat, brain.coverOpts, hit, cover)) {
        found++;
        if (onBunkerFloor(arena, cover.x, cover.z)) onFloor++;
      }
    }
  }
  check(found > 0 && onFloor === 0, 'cover / retreat points near the own bunker are never on its floor',
    `${found} found, ${onFloor} on a floor`);
}

// ---- no target: patrol (coordinator 2026-12-11), never in a doorway zone, the bot leaves its place within N s

function patrolChecks() {
  const sim = makeSim({ arena: data.d7 });
  check(runToPlay(sim), 'patrol: every mech arrives');
  const arena = sim.world.arena;
  const nav = sim.brains.find((b) => b && b.nav).nav;
  const k = sim.rules.ai.tdm;
  const r = sim.rules.mech.radius;
  const p = { x: 0, z: 0 };
  const rng = new Rng(11);
  let bad = 0, enemySide = 0;
  for (let i = 0; i < 200; i++) {
    patrolPoint(nav, sim, 0, rng, k, p);
    const clear = arena.obstacles.every((o) => {
      const cx = Math.max(o.minX, Math.min(p.x, o.maxX)), cz = Math.max(o.minZ, Math.min(p.z, o.maxZ));
      return Math.hypot(p.x - cx, p.z - cz) >= r;
    });
    if (!clear || interiorAt(nav, p.x, p.z) >= 0 || foreignZoneAt(nav, 0, p.x, p.z, k.campAvoidMargin) >= 0) bad++;
    if (Math.hypot(p.x, p.z) > arena.half * k.patrolCenterShare + 1) enemySide++;
  }
  check(bad === 0, 'patrol points: clear, in no bunker, in no other team\'s doorway zone', `${bad} of 200 bad`);
  check(enemySide > 0, 'patrol points also between the centre and the other team\'s doorways', `${enemySide} of 200`);

  // a blue bot outside, every red mech held in its hall (sheltered): no target -> it walks off
  const bi = sim.mechs.findIndex((m, i) => m.team === 0 && i !== sim.playerIndex && sim.brains[i]);
  const brain = sim.brains[bi];
  const bm = sim.mechs[bi];
  const red = nav.bunkers.find((b) => b.team === 1).interior;
  const reds = sim.mechs.filter((m) => m.team === 1);
  const hold = () => reds.forEach((m, j) => place(m, (red.minX + red.maxX) / 2 + (j - 1.5) * 9, (red.minZ + red.maxZ) / 2));
  const e = nav.bunkers.find((b) => b.team === 0).exits[0];
  place(bm, e.ox, e.oz);
  brain.exiting = false;
  brain.target = -1;
  hold();
  let idle = 0;
  for (let t = 0; t < PATROL_LIMIT_S * sim.hz; t++) {
    hold();
    sim.step();
    if (brain.state === 0) idle++;   // AI_STATE.IDLE
  }
  const moved = Math.hypot(bm.x - e.ox, bm.z - e.oz);
  check(idle > 0 && moved > PATROL_MIN_MOVE,
    `a bot without a target leaves its place within ${PATROL_LIMIT_S} s (patrol)`,
    `moved ${moved.toFixed(1)} m, idle ${(idle / sim.hz).toFixed(1)} s, patrol point (${brain.patrol.x.toFixed(0)}, ${brain.patrol.z.toFixed(0)})`);
}

// ---- loadout counter pick (roles C66)

/** The test's own score of loadout roles against killer roles (data counters, primary 1, second badge secondaryShare) */
function score(roles, killer) {
  const cp = data.balance.ai.counterPick;
  let s = 0;
  killer.forEach((kr, r) => {
    const list = cp.counters[kr] ?? [];
    const w = r === 0 ? 1 : cp.secondaryShare;
    for (const q of roles) if (list.includes(q)) s += w;
  });
  return s;
}

function counterChecks() {
  check(setBotLoadoutData({ catalog: data.catalog, balance: data.balance }) && botLoadoutReady(),
    'counter pick data handed in (catalog roles + balance ai.counterPick)');
  check(counterPickUnknown().length === 0 && counterPickMissing().length === 0,
    'ai.counterPick uses exactly the roles of data/loadout.json (every role has a rule, no unknown id)',
    `unknown ${counterPickUnknown().join(', ') || '-'}, missing ${counterPickMissing().join(', ') || '-'}`);
  const sim = makeSim({ arena: data.d7 });
  const ids = Object.keys(data.balance.mechs).filter((id) => sim.world.mechs[id]);
  const same = ids.filter((id) => defRoleIds(sim.world.mechs[id]).join() === mechRoles(data.catalog, data.balance.mechs[id]).join());
  check(same.length === ids.length, 'roles of the simulation mechs = roles.js mechRoles of the balance mechs (C66)',
    ids.map((id) => `${id}: ${defRoleIds(sim.world.mechs[id]).join('+')}`).join(', '));
  check(counterMemory('easy') === 0 && counterMemory('medium') === 1 && counterMemory('hard') === 3,
    'memory per difficulty: easy random, medium the last killer, hard three');
  const defs = sim.reinforce.defs[0];
  check(defs.length === 1 + PLAYER_CHOICES.length, 'mech 0 has its loadout choices', defs.map((d) => d.id).join(', '));
  const roleIds = (data.catalog.config.roles.list ?? []).map((q) => q.id);
  const rng = new Rng(7);
  for (const killer of roleIds.map((id) => [id]).concat([['sniper', 'artillery'], ['tank', 'brawler']])) {
    const mem = [killer, null, null, null];
    const k = counterChoice(sim, 0, mem, 1, 1, rng);
    const scores = defs.map((d) => score(defRoleIds(d), killer));
    const best = Math.max(...scores);
    const ok = best > 0 ? k >= 0 && scores[k] === best : k === -1;
    check(ok, `counter pick vs ${killer.join('+')}: ${k >= 0 ? defs[k].id : 'random (nothing counters)'}`,
      `scores ${defs.map((d, j) => `${d.id} ${scores[j]}`).join(', ')}`);
  }
  // older killers weigh less, the memory span limits them
  const two = [['scout'], ['tank'], null, null];   // newest = index 1 (count 2)
  const k1 = counterChoice(sim, 0, two, 2, 1, new Rng(1));
  const s1 = defs.map((d) => score(defRoleIds(d), ['tank']));
  check(k1 >= 0 && s1[k1] === Math.max(...s1), 'span 1: only the newest killer counts',
    k1 >= 0 ? defs[k1].id : '-');
  const a = counterChoice(sim, 0, two, 2, 3, new Rng(5)), b = counterChoice(sim, 0, two, 2, 3, new Rng(5));
  check(a === b, 'counter pick is deterministic (same memory, same rng)');
  clearBotLoadoutData();
  check(counterChoice(sim, 0, [['tank']], 1, 1, new Rng(1)) === -1, 'without the data: the random pick stays');
  setBotLoadoutData({ catalog: data.catalog, balance: data.balance });
}

// ---- 4 v 4 to the end of the round

async function fightRun(arena, label, difficulty) {
  const sim = makeSim({ arena, difficulty, over: { reinforcements: TEST_REINFORCEMENTS, roundTimeLimit: ROUND_LIMIT_S * 2 } });
  const r = sim.reinforce;
  const geom = bunkerGeom(sim);
  const n = sim.mechs.length;
  const prev = Int8Array.from(r.state);
  const arrived = new Int32Array(n).fill(-1);
  const camp = new Int32Array(n);
  const want = new Int32Array(n).fill(-1);
  let exitsOk = 0, exitsDied = 0, worstExit = 0, late = [];
  let worstCamp = 0, campWho = '';
  const pick = { playerOk: 0, playerBad: 0, botOk: 0, botBad: 0 };
  const max = ROUND_LIMIT_S * sim.hz;
  let t = 0;
  for (; t < max && sim.result === RESULT.NONE; t++) {
    sim.step();
    for (let i = 0; i < n; i++) {
      const m = sim.mechs[i];
      const s = r.state[i];
      const brain = sim.brains[i];
      if ((s === REINF.DOWN || s === REINF.QUEUED) && brain) want[i] = brain.nextChoice;
      if (s === REINF.ARRIVING && prev[i] !== REINF.ARRIVING && want[i] >= 0) {
        const ok = r.choice[i] === want[i];
        if (r.auto[i]) { if (ok) pick.botOk++; else pick.botBad++; } else if (ok) pick.playerOk++; else pick.playerBad++;
        want[i] = -1;
      }
      if (s === REINF.ACTIVE && prev[i] === REINF.ARRIVING) arrived[i] = sim.tick;
      if (arrived[i] >= 0) {
        const secs = (sim.tick - arrived[i]) * sim.dt;
        if (!m.alive) { exitsDied++; arrived[i] = -1; }
        else if (outOfBunker(sim, geom, m)) { exitsOk++; worstExit = Math.max(worstExit, secs); arrived[i] = -1; }
        else if (secs > EXIT_LIMIT_S) { late.push(`mech ${i} at (${m.x.toFixed(0)}, ${m.z.toFixed(0)})`); arrived[i] = -1; }
      }
      if (m.alive && inForeignDoor(geom, m)) {
        camp[i]++;
        if (camp[i] > worstCamp) { worstCamp = camp[i]; campWho = `mech ${i} (team ${m.team}) at (${m.x.toFixed(0)}, ${m.z.toFixed(0)})`; }
      } else camp[i] = 0;
      prev[i] = s;
    }
    if (t % 3000 === 0) await pause();
  }
  const secs = t * sim.dt;
  check(exitsOk > 0 && late.length === 0,
    `${label} (${difficulty}): every bot leaves its bunker within ${EXIT_LIMIT_S} s of its lift ride`,
    `${exitsOk} out (slowest ${worstExit.toFixed(1)} s), ${exitsDied} destroyed inside first${late.length ? `, late: ${late.slice(0, 4).join('; ')}` : ''}`);
  check(worstCamp * sim.dt <= CAMP_LIMIT_S,
    `${label} (${difficulty}): nobody stays over ${CAMP_LIMIT_S} s in another team's doorway`,
    `longest ${(worstCamp * sim.dt).toFixed(1)} s${campWho ? ` (${campWho})` : ''}`);
  check(sim.result !== RESULT.NONE && !sim.timedOut,
    `${label} (${difficulty}): the round ends on reinforcements within ${ROUND_LIMIT_S} s`,
    `${secs.toFixed(0)} s, reinforcements ${r.left[0]} / ${r.left[1]}, winner team ${sim.winnerTeam}`);
  check(pick.playerBad === 0, `${label} (${difficulty}): mech 0's counter pick rides up (command loadoutChoice)`,
    `${pick.playerOk} applied`);
  if (pick.botOk + pick.botBad > 0) {
    check(pick.botBad === 0,
      `${label} (${difficulty}): bots' counter picks reach the simulation (needs reinforce.js wiring, docs/notes/c69-tdm-ai.md)`,
      `${pick.botOk} applied, ${pick.botBad} replaced by the random pick`);
  } else info(`${label} (${difficulty}): no bot counter pick happened this run`);
}

function determinism() {
  const a = makeSim({ arena: data.d7, difficulty: 'hard' });
  const b = makeSim({ arena: data.d7, difficulty: 'hard' });
  let same = true;
  for (let t = 1; t <= DET_TICKS; t++) {
    a.step(); b.step();
    if (t % HASH_EVERY === 0 && a.stateHash() !== b.stateHash()) { same = false; break; }
  }
  check(same, 'determinism: two runs with the same seed give the same hashes (bots, exits, counter picks)');
  const c = makeSim({ arena: data.d7, difficulty: 'hard', seed: `${SEED}-other` });
  run(c, DET_TICKS);
  check(c.stateHash() !== a.stateHash(), 'another seed gives another round');
}

async function forbiddenChecks() {
  for (const f of AI_FILES) {
    const src = (await (await fetch(`../src/${f}`)).text())
      .replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');   // code only (the headers say "no Math.random")
    const hitApi = src.match(FORBIDDEN);
    check(!hitApi, `src/${f}: no random / clock / DOM / three.js`, hitApi ? hitApi[0] : '');
  }
}

async function main() {
  const load = async (p) => (await fetch(p)).json();
  data.balance = await load('../data/balance.json');
  data.d7 = await load('../data/arenas/district7_tdm.json');
  data.test = await load('../data/arenas/tdm_test.json');
  data.catalog = (await loadLoadoutData()).catalog;
  await forbiddenChecks();
  navChecks();
  unitChecks();
  patrolChecks();
  counterChecks();
  await pause();
  await fightRun(data.d7, 'district7_tdm', 'medium');
  await fightRun(data.d7, 'district7_tdm', 'hard');
  await fightRun(data.test, 'tdm_test', 'medium');
  determinism();
  clearBotLoadoutData();
  log(failures === 0 ? '\n<span class="ok">ALL OK</span>' : `\n<span class="bad">${failures} FAILED</span>`);
}

main().catch((err) => { failures++; log(`<span class="bad">ERROR ${err?.stack ?? err}</span>`); });
