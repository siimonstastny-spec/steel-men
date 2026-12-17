// STEEL MEN: Crew - headless checks of Steelfront (block C123, src/sim/steelfront.js + steelfrontWorld.js): structures from
// the data, the mode map's mirror symmetry (C124 round 2: steelfront1), towers (nearest target, only in range), the main building protected until a generator
// of its team falls, the match end, the same damage without regen, reduced weapon ranges (a shot past its range falls without
// damage), money, respawn after 120 s in the bunker, determinism, a bot match that ends, the network section, the start kit.
// Open dev/steelfront-test.html through the local server (port 8090). Output: ALL OK or the list of failures.
import { ArenaSim, PHASE } from '../src/sim/ArenaSim.js';
import { resolveMatch, modeLimits, modeArenas } from '../src/sim/match.js';
import { damageMech } from '../src/sim/damage.js';
import { EV } from '../src/sim/events.js';
import { WEAPON_KIND } from '../src/sim/world.js';
import { groundAt } from '../src/sim/barriers.js';
import { createBrain } from '../src/ai/MechBrain.js';
import { REINF, reinforcementsLeft, reinforceSeconds } from '../src/sim/reinforce.js';
import { SF_KIND, KILL, awardKill, hitStructure, coreOf, coreExposed, structuresStanding, moneyOf, mirrorSteelfront }
  from '../src/sim/steelfront.js';
// [C124] tank waves
import { TARGET_KIND, HOLD, damageVehicle, placeWaveUnit, waveFront, mirrorVehicles } from '../src/sim/vehicles.js';
import { pushOutOfObstacles } from '../src/sim/obstacleGrid.js';   // [C140] passable rubble
import { ARENA_RULES } from '../src/config.js';
import { NET_QUANT, NET_LOBBY } from '../src/config/net.js';
import { encodeSnapshot, decodeSnapshot, createSnapshot, createPacketWriter, EventHistory, CONTROL } from '../src/net/protocol.js';
import { PacketReader } from '../src/net/packet.js';
import { planMatch, startPayload, readStartPayload, startBalance, matchFromStart, dataFingerprint, steelfrontKit, steelfrontKitId,
  steelfrontShopData }
  from '../src/net/matchSetup.js';
import { loadLoadoutData } from '../src/loadout/data.js';
// [C126] assembly
import { SHOP_DENY, shopItems, zoneOf, zoneOwner, loadoutItem, ownsItem, ownedCopies, fitLeft, mirrorShop } from '../src/sim/steelfrontShop.js';
import { createNetCommand, quantizeCommand } from '../src/net/protocol.js';
import { jungleChecks } from './steelfront-test-jungle.js';   // [C125] jungle camps and bosses
import { botChecks, botPace } from './steelfront-test-bots.js';   // [C130] the full bots
import { c141Checks } from './steelfront-test-c141.js';   // [C141] tower hold, stall, lane offset, push, jungle roles, gang
import { growthChecks } from './steelfront-test-growth.js';   // [C145] growth of the parts, giant arm shields, shield + T1 start
import { assistChecks } from './steelfront-test-assist.js';   // [C148] assist money at any distance, far shots at the jungle
import { meleeChecks } from './steelfront-test-melee.js';   // [C150] every melee arm x every wave unit under the mech
import { isShieldPart } from '../src/sim/steelfrontShop.js';   // [C145] shield arms (tierPriceChecks)

const FORBIDDEN = /Math\.random|Date\.now|performance\.now|new Date\b|\bdocument\b|\bwindow\b|requestAnimationFrame|from\s+['"]three['"]|\bfetch\s*\(|localStorage|navigator\./;
const MODE = 'steelfront';
const MODE_ARENA = 'steelfront1';   // [C124 round 2] the mode's default map (coordinator 2026-12-16, block C129)
const SEED = 'steelfront-test';
const DET_TICKS = 3600;          // 2 min of bots for the determinism check
const HASH_EVERY = 30;
// [C130] 30 -> 40: the full bots (jungle, bosses, purchases) are meant to decide a match in ~40 min (brief C130); the
// structure falls are still checked at STRUCTURE_FALL_MINUTES
const BOT_MATCH_MINUTES = 40;    // game time of the bot match check (round 3: it must progress, see botMatchCheck)
const STRUCTURE_FALL_MINUTES = 30;   // [C130] each team has lost a structure by this minute
// "decided within BOT_MATCH_MINUTES" - [C124] tried with the tank waves; QA round 1 (steelfront_test): not decided in
// 30 min (A 13/13, B 11/13 standing). [C124 round 2] off again: on steelfront1 (interval 44 s, ~12 waves per tower 1)
// the waves alone need ~75 waves (~55 min) for t1 + t2 + generator tower + generator + main building of one lane, so a
// 30 min decision needs the bots' pushing / part purchases (C126, C130). The pace is printed by the "progresses" check
// (structures standing) and dev/steelfront-sim.html; docs/notes/c124-steelfront-waves.md round 2.
// [C130] on: the full bots (data/steelfront.json bots) should decide the match within BOT_MATCH_MINUTES (40). If this
// fails, the printed pace (bots pace / bosses lines) says how far it got - levers in docs/notes/c130-steelfront-bots.md.
const DECIDED_CHECK = true;
// "each team loses a structure within BOT_MATCH_MINUTES" - [C124 round 3] off (coordinator: waves cancel out in the middle,
// players and purchases decide the match): zapnout v C126
// [C126 round 4] off again - zapnout v C130 (boti): bots earn 2.5-7x less than a player who kills every tank of a lane
// (QA round 3: best bot 66 / min, mean 23 / min; A 13/13, B 10/13 after 30 min). Prices stay (user rule for a good player);
// the pace (structures after 30 min, money / min of the best and the mean bot) is only printed.
// [C130] on (bots push with the waves, buy T2 / T3, take bosses): each team loses a structure within STRUCTURE_FALL_MINUTES.
const STRUCTURE_FALL_CHECK = true;
// [C126 round 3] "one mech per zone": me / mate at (-+3.3, -2), enemy at (0, 4) around the zone centre - 6.6 m / 6.85 m
// apart (collision radius 3.2), all within the zone radius 6 of steelfront1
const ZONE_SPREAD_X = 3.3;
const ZONE_SPREAD_Z = 2;
const ZONE_SPREAD_ENEMY_Z = 4;
const PROTOCOL_C126 = 33;       // [C126] protocol with the assembly (purchase command, zones / loadouts in the snapshot)
const WAVE_MEET_METRES = 100;    // [C124 round 3] two units of the two teams on one lane this close = the waves met
const QUEUE_GAP_RADII = 2;       // [C124 round 4] free gap (x own radius) to an own tank ahead that still counts as queuing
const QUEUE_STANDING_SPEED = 0.5;   // [C124 round 4] m/s: an own tank ahead slower than this stands (a queue)
const PROTOCOL_C124 = 31;        // [C124] protocol with the wave units
const THINK_WAIT_SECONDS = 0.5;  // [C124] > vehicles.rules.thinkSeconds (0.3): a unit has chosen its target again
const WAVE_TOWER_MAX_SECONDS = 300;   // [C124] one wave at tower 1: at most this long until every unit is gone
const WAVES_PER_TOWER = [10, 15];     // [C124] user: the waves alone take tower 1 down in 10-15 waves
const WAVES_TARGET = 12;              // [C124] the share printed for retuning aims at this many waves
const MEET_SECONDS = 40;              // [C124] two waves on the middle lane meet within this
const WAVE_START_MAX_SHIFT = 30;      // [C124 round 2] m a column's clear start may lie from the lane's end point
const LANE_FLOW_SECONDS = 60;         // [C124 round 2] every unit of a column on a lane leaves its start within this
const LANE_STUCK_SECONDS = 20;        // [C124 round 2] a driving unit that moved < LANE_STUCK_METRES in this long = stuck
const LANE_STUCK_METRES = 5;
const STUCK_SECONDS = 180;       // a living bot outside its bunker standing longer than this = stuck (holding at a tower may wait)
const STUCK_METRES = 2;          // moved less than this between two samples = standing
const STUCK_SAMPLE_SECONDS = 5;
const BUNKER_MARGIN = 10;        // m past a bunker's radius that still count as "in the bunker" (waiting / riding / leaving)
const DET_LONG_MINUTES = 5;      // the bot match's hash at this time is compared with a second run
const PROTOCOL_BEFORE = 29;      // protocol version before this block (C121); C123 = +1
const EPS = 1e-6;

const out = document.getElementById('out');
const lines = [];
let failures = 0;
const log = (s) => { lines.push(s); out.innerHTML = lines.join('\n'); };
const check = (ok, label, detail = '') => {
  if (!ok) failures++;
  log(`<span class="${ok ? 'ok' : 'bad'}">${ok ? 'OK  ' : 'FAIL'}</span> ${label}${detail ? ` - ${detail}` : ''}`);
};

// arena = steelfront_test (the debug map most checks are written for); modeArena = [C124 round 2] the mode's map
// (balance.modes.steelfront.arena: steelfront1) - symmetry, the wave pace, the bot match
const data = { balance: null, sf: null, arena: null, modeArena: null, catalog: null, defense: null, hunter: null };   // [C125] + monsters

/** Balance with data/steelfront.json joined (as Arena.js / NetScreen.js) and modes.steelfront overridden */
function balanceWith(over = {}, sfOver = null, jungle = false) {
  const b = structuredClone(data.balance);
  Object.assign(b.modes[MODE], over);
  b.steelfront = structuredClone(data.sf);
  if (sfOver) sfOver(b.steelfront);
  // [C125] the jungle's monster data (as Arena.js / NetScreen.js should join it: balance.steelfrontMonsters); without it
  // (every check before C125) no jungle - the old checks keep their numbers
  if (jungle) b.steelfrontMonsters = { defense: data.defense, hunter: data.hunter };
  return b;
}

/** A Steelfront simulation; kit = every mech on the start kit (needs the catalog); jungle = [C125] with the jungle */
function makeSim({ over = {}, sfOver = null, options = {}, seed = SEED, brains = false, kit = false, arena = data.arena,
  jungle = false } = {}) {
  let balance = balanceWith(over, sfOver, jungle);
  const o = { ...options };
  if (kit && data.catalog) {
    const k = steelfrontKit(balance, data.catalog);
    balance = k.balance;
    o.teamMechs = k.teamMechs;
  }
  const match = resolveMatch(balance, MODE, o);
  return new ArenaSim({ balance, arena, match, rules: ARENA_RULES, seed, createBrain: brains ? createBrain : null,
    autoPlayer: brains });
}

/** [C124] sfOver: no tank wave in the whole test (the first one never comes) */
const noWaves = (s) => { s.waves.firstDelay = 1e6; };

const ticks = (sim, s) => Math.round(s * sim.hz);
const run = (sim, n) => { for (let i = 0; i < n; i++) sim.step(); };
function runUntil(sim, pred, max) {
  for (let i = 0; i <= max; i++) {
    if (pred(sim)) return i;
    sim.step();
  }
  return max + 1;
}
/** Steps until every mech rides up and stands in play (start delay + lift) */
const ready = (sim) => runUntil(sim, (s) => s.mechs.every((m, i) => s.reinforce.state[i] === REINF.ACTIVE && m.alive),
  ticks(sim, 60));
function place(m, x, z) { m.x = m.prevX = x; m.z = m.prevZ = z; }
const byId = (sim, id) => sim.steelfront.list.findIndex((s) => s.id === id);
const teamMechs = (sim, t) => sim.mechs.map((m, i) => i).filter((i) => sim.mechs[i].team === t);
/** Events of the last tick of a type */
function eventsOf(sim, type) {
  const res = [];
  for (let k = 0; k < sim.events.count; k++) { const e = sim.events.at ? sim.events.at(k) : sim.events.list[k]; if (e.type === type) res.push(e); }
  return res;
}
/** Steps n ticks collecting events of a type */
function collect(sim, type, n) {
  const res = [];
  for (let i = 0; i < n; i++) {
    sim.step();
    for (const e of eventsOf(sim, type)) res.push({ ...e });
  }
  return res;
}

// ---- data, structures, symmetry

function dataChecks() {
  const sim = makeSim();
  const lim = modeLimits(balanceWith(), MODE);
  check(lim?.steelfront === true && lim.tdm === true && lim.teams === 2 && sim.match.steelfront === true && !!sim.steelfront,
    'modes.steelfront: a team mode with the steelfront flag, the sim has its state');
  check(sim.mechs.length === 8 && sim.match.tdm.unlimited === true && sim.match.roundTimeLimit === 0,
    '4 v 4 (single player: the player + 7 bots), unlimited reinforcements, no time limit',
    `mechs ${sim.mechs.length}, limit ${sim.match.roundTimeLimit}`);
  const S = sim.steelfront;
  const raw = data.arena.steelfront.structures;
  check(S.list.length === raw.length && S.list.every((s, i) => s.id === raw[i].id && s.x === raw[i].x && s.z === raw[i].z),
    'every structure of the map data is in the simulation (order, positions)', `${S.list.length} structures`);
  const types = { tower: SF_KIND.TOWER, generator: SF_KIND.GENERATOR, core: SF_KIND.CORE };
  check(S.list.every((s, i) => s.kind === types[raw[i].type] && s.maxHp === data.sf.structures[raw[i].type].hp),
    'types and HP from data/steelfront.json');
  const obstacles = sim.world.arena.obstacles;
  check(S.list.every((s) => obstacles.includes(s.box) && s.box.maxY === s.type.h), 'every structure is an obstacle box of its height');
  // per team: 1 core, per lane 3 towers + 1 generator
  let lanesOk = true;
  for (let t = 0; t < 2; t++) {
    if (S.list.filter((s) => s.team === t && s.kind === SF_KIND.CORE).length !== 1) lanesOk = false;
    for (let l = 0; l < sim.world.steelfront.lanes.length; l++) {
      const own = S.list.filter((s) => s.team === t && s.lane === l);
      if (own.filter((s) => s.kind === SF_KIND.TOWER).length !== 3 || own.filter((s) => s.kind === SF_KIND.GENERATOR).length !== 1) lanesOk = false;
    }
  }
  check(lanesOk && sim.world.steelfront.lanes.length === 3, 'per team: a main building, per lane (3) two towers + a generator tower + a generator');
  // the lane of a structure ends at the right side: team 0's structures nearer the lane start, team 1's nearer its end
  check(S.list.every((s) => s.lane < 0 || s.team === 0 || s.team === 1), 'every structure has a team');
}

/**
 * [C124 round 2] The mode's map (balance.modes.steelfront.arena = steelfront1, block C129) is mirror symmetric about the
 * diagonal: a point of team B = the point of team A with x and z swapped, (x, z) -> (z, x); every lane maps onto itself
 * driven backwards. (steelfront_test was point symmetric - the old check; the debug map is no longer checked for it.)
 */
function symmetryChecks() {
  const sim = makeSim({ arena: data.modeArena });
  const S = sim.steelfront;
  const near = (a, b) => Math.abs(a - b) < EPS;
  const twinOf = (s) => S.list.find((o) => o.team !== s.team && o.kind === s.kind && near(o.x, s.z) && near(o.z, s.x));
  check(S.list.every((s) => !!twinOf(s)), `${data.modeArena.id}: structures mirror symmetric (every structure has its twin of the other team at (z, x))`,
    S.list.filter((s) => !twinOf(s)).map((s) => s.id).slice(0, 4).join(', '));
  check(S.list.every((s) => { const o = twinOf(s); return !o || o.lane === s.lane; }), 'structures: the twin stands on the same lane');
  const B = sim.world.arena.bunkers;
  check(B.length === 2 && near(B[0].x, B[1].z) && near(B[0].z, B[1].x), 'bunkers: mirror symmetric');
  const swap = (pts) => pts.map((p) => ({ x: p.z, z: p.x })).reverse();
  const same = (a, b) => a.length === b.length && a.every((p, i) => near(p.x, b[i].x) && near(p.z, b[i].z));
  check(data.modeArena.steelfront.lanes.every((l) => same(swap(l.points), l.points)), 'lanes: mirror symmetric (each onto itself, backwards)');
}

// ---- towers

function towerChecks() {
  const sim = makeSim({ over: { startDelay: 0 } });
  ready(sim);
  const S = sim.steelfront;
  check(Math.abs(S.towerRange - data.sf.structures.tower.rangeShare * 120) < EPS,
    'tower range = the longest reduced weapon range (120) x rangeShare', `${S.towerRange} m`);
  const tower = byId(sim, 'b_mid_t1');
  const T = S.list[tower];
  const [a, b] = teamMechs(sim, 0);
  place(sim.mechs[a], T.x, T.z - 32);   // 32 m in front of it
  place(sim.mechs[b], T.x, T.z - 72);   // 72 m
  const fires = collect(sim, EV.SF_FIRE, ticks(sim, 2)).filter((e) => e.a === tower);
  check(fires.length > 0 && fires.every((e) => e.b === a), 'a tower shoots the nearest enemy in range', `${fires.length} shots, targets ${[...new Set(fires.map((e) => e.b))]}`);
  const proj = sim.projectiles.list.slice(0, sim.projectiles.count).some((p) => p.owner === -1 && p.team === 1);
  check(proj || fires.length > 0, 'tower shots are normal projectiles (owner -1, the tower team)');
  // [C123 round 2] a mech right at the tower (5 m from its box face, under the roof edge): the tower still shoots it
  const simC = makeSim({ over: { startDelay: 0 } });
  ready(simC);
  const tc = byId(simC, 'b_mid_t1');
  const TC = simC.steelfront.list[tc];
  const close = teamMechs(simC, 0)[0];
  place(simC.mechs[close], TC.x, TC.z - TC.hd - 5);
  const closeFires = collect(simC, EV.SF_FIRE, ticks(simC, 2)).filter((e) => e.a === tc);
  const taken0 = simC.mechs[close].stats.damageTaken;
  run(simC, ticks(simC, 2));
  check(closeFires.length > 0 && closeFires.every((e) => e.b === close) && simC.mechs[close].stats.damageTaken > taken0,
    'a tower shoots (and hits) an enemy 5 m from its box (its own box does not hide it)',
    `${closeFires.length} shots, damage +${(simC.mechs[close].stats.damageTaken - taken0).toFixed(0)}`);
  // beyond range: nobody within 120 m of any tower of team 1
  const sim2 = makeSim({ over: { startDelay: 0 } });
  ready(sim2);
  const m = teamMechs(sim2, 0)[0];
  place(sim2.mechs[m], -100, -20);
  const far = sim2.steelfront.list.filter((s) => s.team === 1 && s.kind === SF_KIND.TOWER)
    .every((s) => Math.hypot(s.x + 100, s.z + 20) > sim2.steelfront.towerRange);
  const fired = collect(sim2, EV.SF_FIRE, ticks(sim2, 3)).filter((e) => sim2.steelfront.list[e.a].team === 1);
  check(far && fired.length === 0, 'no shot at an enemy beyond the tower range', `${fired.length} shots`);
}

// ---- hits: protected core, generator, match end, damage, no regen, own team

function hitChecks() {
  const sim = makeSim({ over: { startDelay: 0 } });
  ready(sim);
  const S = sim.steelfront;
  const k = teamMechs(sim, 0)[0];
  const ally1 = teamMechs(sim, 1)[0];
  const core = coreOf(sim, 1);
  const C = S.list[core];
  sim.events.clear();
  const tookProtected = hitStructure(sim, core, 500, k, C.x, 5, C.z);
  check(!tookProtected && C.hp === C.maxHp && eventsOf(sim, EV.SF_PROTECTED).length === 1 && !coreExposed(sim, 1),
    'the main building takes nothing while its generators stand (SF_PROTECTED)');
  const tower = byId(sim, 'b_top_t1');
  const T = S.list[tower];
  const before = T.hp;
  const took = hitStructure(sim, tower, 100, k, T.x, 3, T.z);
  check(took && Math.abs(T.hp - (before - 100)) < EPS, 'a hit takes the full damage (no armour)', `${before} -> ${T.hp}`);
  check(!hitStructure(sim, tower, 100, ally1, T.x, 3, T.z) && !hitStructure(sim, tower, 100, -1, T.x, 3, T.z)
    && Math.abs(T.hp - (before - 100)) < EPS, 'own team and towers (owner -1) do no damage');
  run(sim, ticks(sim, 10));
  check(Math.abs(T.hp - (before - 100)) < EPS, 'no regeneration (10 s later the same HP)');
  // a generator falls -> the core can be damaged
  const gen = byId(sim, 'b_mid_gen');
  sim.events.clear();
  hitStructure(sim, gen, 1e9, k, 0, 2, 0);
  check(!S.list[gen].alive && S.list[gen].box.pass === true && S.list[gen].box.maxY === 0 && coreExposed(sim, 1)
    && eventsOf(sim, EV.SF_CORE_EXPOSED).length === 1 && eventsOf(sim, EV.SF_DESTROYED).length === 1,
    'a destroyed generator: passable rubble without cover ([C140] box.pass, maxY 0), its main building exposed (SF_CORE_EXPOSED)');
  check(hitStructure(sim, core, 500, k, C.x, 5, C.z) && Math.abs(C.hp - (C.maxHp - 500)) < EPS, 'the exposed main building takes damage');
  check(!coreExposed(sim, 0), 'the other team\'s main building stays protected');
  hitStructure(sim, core, 1e9, k, C.x, 5, C.z);
  check(!C.alive && sim.winnerTeam === 0, 'the main building destroyed = the match is decided for the other team', `winner ${sim.winnerTeam}`);
  const over = runUntil(sim, (s) => s.phase === PHASE.OVER, ticks(sim, 30));
  check(over <= ticks(sim, 30), 'the round ends (phase over)');
}

// ---- reduced ranges, shot past its range

function rangeChecks() {
  const sim = makeSim({ over: { startDelay: 0 } });
  const tdmBalance = structuredClone(data.balance);
  const tdm = new ArenaSim({ balance: tdmBalance, arena: data.arena, match: resolveMatch(tdmBalance, 'tdm', {}), rules: ARENA_RULES, seed: SEED });
  const W = sim.world.weapons, T = tdm.world.weapons;
  const caps = data.sf.weaponRanges;
  let ok = true, reduced = 0, long = 0;
  const bad = [];
  for (const [id, w] of Object.entries(W)) {
    const base = T[id];
    if (!base) continue;
    if (w.kind === WEAPON_KIND.melee) { if (w.range !== base.range) { ok = false; bad.push(id); } continue; }
    if (!(w.sfCap < Infinity)) continue;
    if (w.range > w.sfCap + EPS || w.range > base.range + EPS) { ok = false; bad.push(id); }
    if (w.range < base.range - EPS) reduced++;
    if (w.sfCap === caps.longCap) long++;
  }
  check(ok && reduced > 0, 'arm weapons: range <= their cap and <= the data, melee unchanged',
    `${reduced} reduced, ${long} long (cap ${caps.longCap})${bad.length ? `, bad: ${bad.join(', ')}` : ''}`);
  check(tdm.steelfront === null && !tdm.world.steelfront, 'other modes: no Steelfront state, weapons as in the data');
  // a shot past its range: SHOT_SPENT, no damage
  ready(sim);
  const k = teamMechs(sim, 0)[0], v = teamMechs(sim, 1)[0];
  place(sim.mechs[k], -100, -20);
  place(sim.mechs[v], -100, -20 + 150);   // 150 m ahead (the shot flies 100 m)
  const K = sim.mechs[k], V = sim.mechs[v];
  const y = K.def.aimY + groundAt(sim.world.arena, K.x, K.z);
  const speed = 200;
  sim.projectiles.spawn(K.x, y, K.z + 3, 0, 0, speed, 100 / speed, K.team, k, 50, WEAPON_KIND.projectile);
  const taken = V.stats.damageTaken;
  const spent = collect(sim, EV.SHOT_SPENT, ticks(sim, 1.5));
  check(spent.length >= 1 && spent.some((e) => e.d === k) && V.stats.damageTaken === taken,
    'a shot past its range: SHOT_SPENT (falls in the view), no damage', `${spent.length} spent`);
}

// ---- money

function moneyChecks() {
  const sim = makeSim({ over: { startDelay: 0 }, sfOver: noWaves });   // [C124] 2+ min of play: no tanks in the way
  const M = data.sf.money;
  check(sim.mechs.every((m, i) => moneyOf(sim, i) === M.start), 'every mech starts with money.start', `${M.start}`);
  ready(sim);
  const [k, n, f] = teamMechs(sim, 0);
  const victims = teamMechs(sim, 1);
  place(sim.mechs[k], -100, -20);
  place(sim.mechs[n], -100, -40);   // 20 m from the kill: nearby
  // f stays in the bunker (far)
  const v = victims[0];
  place(sim.mechs[v], -90, -20);
  const m0 = Array.from(sim.steelfront.money);
  awardKill(sim, KILL.MECH, 1, k, -90, -20, v);
  const d = (i) => sim.steelfront.money[i] - m0[i];
  check(d(k) === M.mechKill && d(n) === M.mechNearby && d(f) === 0 && victims.every((i) => d(i) === 0),
    'mech kill: the killer kill money, a team mate within nearbyRadius the nearby money, far away nothing, the victims nothing',
    `killer +${d(k)}, near +${d(n)}, far +${d(f)}`);
  // the real path: a kill in a tick pays (mech.deathTick / killer read by stepSteelfront)
  const V = sim.mechs[v], K = sim.mechs[k];
  V.protect = 0;
  const m1 = Array.from(sim.steelfront.money);
  const y = V.def.aimY + groundAt(sim.world.arena, V.x, V.z);
  // [C123 round 2] straight into the torso from in front of it (a shot from the side hits an arm: armBreaks keeps it alive)
  const vy = V.legYaw + V.twist, fx = -Math.sin(vy), fz = -Math.cos(vy);
  const shotSpeed = 200, shotFrom = 6;
  sim.projectiles.spawn(V.x + fx * shotFrom, y, V.z + fz * shotFrom, -fx * shotSpeed, 0, -fz * shotSpeed, 1, K.team, k, 1e9,
    WEAPON_KIND.projectile);
  const died = runUntil(sim, () => !V.alive, ticks(sim, 1));
  check(!V.alive && V.killer === k && sim.steelfront.money[k] - m1[k] === M.mechKill && sim.steelfront.money[v] === m1[v],
    'a kill in the simulation pays the killer; the death costs nothing', `died after ${died} ticks, killer +${sim.steelfront.money[k] - m1[k]}`);
  // respawn: 120 s in its bunker, reinforcements never run out
  const r = sim.reinforce;
  const left = reinforcementsLeft(sim, 1);
  check(r.state[v] === REINF.DOWN && Math.abs(reinforceSeconds(sim, v) - data.sf.respawn.delay) <= 2 * sim.dt,
    'respawn: the destroyed mech waits respawn.delay (120 s)', `${reinforceSeconds(sim, v).toFixed(2)} s`);
  run(sim, ticks(sim, data.sf.respawn.delay - 1));
  check(!V.alive, 'not back before the delay');
  const back = runUntil(sim, () => V.alive && r.state[v] === REINF.ACTIVE, ticks(sim, 20));
  const bunker = sim.world.arena.bunkers[1];
  check(V.alive && Math.hypot(V.x - bunker.x, V.z - bunker.z) < 40 && reinforcementsLeft(sim, 1) === left && r.out[1] === 0,
    'after the delay + the lift it stands in its own bunker; reinforcements unchanged, the team never out',
    `back ${back} ticks after, ${Math.hypot(V.x - bunker.x, V.z - bunker.z).toFixed(1)} m from the bunker`);
  // tower: team money for the attackers, the last hit bonus
  const tower = byId(sim, 'b_mid_t1');
  const m2 = Array.from(sim.steelfront.money);
  hitStructure(sim, tower, 1e9, k, 0, 3, 0);
  const d2 = (i) => sim.steelfront.money[i] - m2[i];
  check(teamMechs(sim, 0).every((i) => d2(i) === M.towerTeam + (i === k ? M.towerLastHit : 0)) && victims.every((i) => d2(i) === 0),
    'tower destroyed: every attacker the team money, the last hitter + the bonus', `killer +${d2(k)}, mate +${d2(n)}`);
  const gen = byId(sim, 'b_mid_gen');
  const m3 = Array.from(sim.steelfront.money);
  hitStructure(sim, gen, 1e9, n, 0, 3, 0);
  check(sim.steelfront.money[n] - m3[n] === M.generatorTeam + M.generatorLastHit && sim.steelfront.money[k] - m3[k] === M.generatorTeam,
    'generator destroyed: team money + the last hit bonus');
  // placeholders for C124 / C129: unit and monster kills
  const m4 = Array.from(sim.steelfront.money);
  awardKill(sim, KILL.UNIT, 1, k, K.x, K.z);
  awardKill(sim, KILL.MONSTER, -1, k, K.x, K.z);
  check(sim.steelfront.money[k] - m4[k] === M.unitKill + M.monsterKill, 'unit / monster kill money (placeholders for C124 / C129)');
}

// ---- determinism, bot match

function determinismChecks() {
  const a = makeSim({ brains: true, kit: true });
  const b = makeSim({ brains: true, kit: true });
  let same = true;
  for (let t = 1; t <= DET_TICKS; t++) {
    a.step(); b.step();
    if (t % HASH_EVERY === 0 && a.stateHash() !== b.stateHash()) { same = false; break; }
  }
  check(same && a.stateHash() === b.stateHash(), 'determinism: two bot runs with the same seed give the same hashes');
  a.reset(); b.reset();
  check(a.stateHash() === b.stateHash() && a.steelfront.list.every((s) => s.alive && s.hp === s.maxHp)
    && a.steelfront.money.every((v) => v === data.sf.money.start), 'reset: structures whole, money = start');
}

/**
 * [C123 round 3] The bot match PROGRESSES (coordinator 2026-12-15: towers are meant to be very tough, a match is decided
 * only with the tank waves C124 and the part purchases C126): within BOT_MATCH_MINUTES of game time at least one enemy
 * structure falls (each team; [C124 round 3] off until C126 - STRUCTURE_FALL_CHECK), [C124 round 3] the waves of both
 * teams meet on every lane, no tank driving its lane stands LANE_STUCK_SECONDS, nothing throws, no living bot outside its bunker stands longer than STUCK_SECONDS (moved
 * less than STUCK_METRES), and a second run with the same seed has the same hash at DET_LONG_MINUTES.
 * The old rule "decided within 30 min" stays below, switched off (DECIDED_CHECK) - switch it on in C124 / C126.
 */
/**
 * [C124 round 4] A tank waiting behind its own column, not stuck: an own living tank stands ahead of it (in front of its
 * hull) within QUEUE_GAP_RADII x its radius of free gap, and that one fights (holds / has a target) or stands itself (the
 * queue behind it). QA round 3: unit 37 (team 0's heavy) stood 35 s on steelfront1's top lane in the curve at (-257, -288)
 * - nothing static within ~22 m; the rocks inside the curve hide the enemy from it while the lights ahead fire.
 */
function queuedBehindOwn(list, v) {
  const fx = -Math.sin(v.yaw), fz = -Math.cos(v.yaw);
  for (let i = 0; i < list.length; i++) {
    const o = list[i];
    if (o === v || !o.alive || o.team !== v.team) continue;
    const dx = o.x - v.x, dz = o.z - v.z;
    if (dx * fx + dz * fz <= 0) continue;   // behind or beside
    const reach = v.def.radius + o.def.radius + QUEUE_GAP_RADII * v.def.radius;
    if (dx * dx + dz * dz > reach * reach) continue;
    if (o.hold !== HOLD.NONE || o.targetKind !== TARGET_KIND.NONE || Math.abs(o.speed) < QUEUE_STANDING_SPEED) return true;
  }
  return false;
}

function botMatchCheck() {
  const kitLabel = data.catalog ? ', start kit' : ', default mechs';
  // [C124 round 2] the mode's map; [C130] with the jungle (the bots' junglers and bosses)
  const sim = makeSim({ arena: data.modeArena, brains: true, kit: true, seed: 'steelfront-bots', jungle: true });
  const max = ticks(sim, BOT_MATCH_MINUTES * 60);
  const fallAt = ticks(sim, STRUCTURE_FALL_MINUTES * 60);
  const pace = botPace(sim);   // [C130] money / min, full T3, bosses, deaths under towers
  let fallen = null;
  const sample = ticks(sim, STUCK_SAMPLE_SECONDS);
  const detAt = ticks(sim, DET_LONG_MINUTES * 60);
  const n = sim.mechs.length;
  const lastX = new Float64Array(n), lastZ = new Float64Array(n), still = new Float64Array(n);
  let worstStill = 0, worstMech = -1, detHash = null, error = null, t = 0;
  let worstMechAt = '';
  const firedWin = new Uint8Array(n), quiet = new Float64Array(n), stillFired = new Float64Array(n);   // [C146 round 2]
  let worstQuiet = 0;
  const spent = new Float64Array(n);   // [C126 round 3] money spent in the assembly per mech (earned = money + spent - start)
  // [C124 round 3] the waves of both teams meet on every lane; a unit driving its lane (no target, not holding) never stands
  const VL = sim.vehicles.list;
  const nv = VL.length;
  const nl = sim.world.steelfront.lanes.length;
  const met = new Uint8Array(nl);
  const vX = new Float64Array(nv), vZ = new Float64Array(nv), vStill = new Float64Array(nv);
  let worstTank = 0, worstTankAt = '';
  const inBunker = (m) => {
    const b = sim.world.arena.bunkers[m.team];
    const r = (b?.radius ?? 0) + BUNKER_MARGIN;
    return !!b && (m.x - b.x) * (m.x - b.x) + (m.z - b.z) * (m.z - b.z) <= r * r;
  };
  try {
    for (t = 1; t <= max && sim.winnerTeam < 0; t++) {
      sim.step();
      pace.step(sim);
      if (t === detAt) detHash = sim.stateHash();
      if (t === fallAt) fallen = [0, 1].map((tm) => structuresStanding(sim, tm));
      for (let k = 0; k < sim.events.count; k++) {   // [C126 round 3] purchases (paid c)
        const e = sim.events.at ? sim.events.at(k) : sim.events.list[k];
        if (e.type === EV.SF_SHOP && e.a >= 0 && e.a < n) spent[e.a] += e.c;
      }
      // [C146 round 2] did it fire in this sample window (a bot fighting from one spot - a defender at its core in the
      // final siege - is not stuck; QA round 1: 125 s at its own core (283, -297) in the match's last minutes)
      for (let i = 0; i < n; i++) for (const arm of sim.mechs[i].arms) if (arm.firedTick === sim.tick) firedWin[i] = 1;
      if (t % sample !== 0) continue;
      for (let i = 0; i < n; i++) {
        const m = sim.mechs[i];
        const moved = Math.hypot(m.x - lastX[i], m.z - lastZ[i]) >= STUCK_METRES;
        lastX[i] = m.x; lastZ[i] = m.z;
        const fired = firedWin[i] === 1;
        firedWin[i] = 0;
        if (!m.alive || moved || inBunker(m)) { still[i] = 0; quiet[i] = 0; stillFired[i] = 0; continue; }
        still[i] += STUCK_SAMPLE_SECONDS;
        if (fired) { stillFired[i] += STUCK_SAMPLE_SECONDS; quiet[i] = 0; } else quiet[i] += STUCK_SAMPLE_SECONDS;
        worstQuiet = Math.max(worstQuiet, quiet[i]);
        if (still[i] > worstStill) {
          worstStill = still[i]; worstMech = i;
          // [C126 round 3] where it stands and why (assembly zone / shopping / mounting, its target)
          // [C146 round 2] + its Steelfront plan (mode LANE 0 / JUNGLE 1 / BOSS 2 / DEFEND 3 / RECALL 4, place, boss phase),
          // its target, the minute and how many of those seconds it was firing
          const B = sim.brains[i];
          const P = B?.moba;
          worstMechAt = `(${m.x.toFixed(0)}, ${m.z.toFixed(0)}) team ${m.team} zone ${sim.shop ? zoneOf(sim, i) : -1}`
            + ` shopping ${!!B?.sf?.shopping} servicing ${!!m.servicing} forced ${!!B?.forced} speed ${(m.speed ?? 0).toFixed(1)}`
            + `; mode ${P?.mode} place ${P?.place} phase ${P?.phase} target ${B?.target} visible ${B?.visible}`
            + ` at min ${(t / sim.hz / 60).toFixed(1)}, firing ${stillFired[i]} of ${still[i]} s`;
        }
      }
      for (let k = 0; k < nv; k++) {
        const v = VL[k];
        const lane = v.alive && v.hold === HOLD.NONE && v.targetKind === TARGET_KIND.NONE && !queuedBehindOwn(VL, v);
        const moved = Math.hypot(v.x - vX[k], v.z - vZ[k]) >= LANE_STUCK_METRES;
        vX[k] = v.x; vZ[k] = v.z;
        if (!lane || moved) { vStill[k] = 0; continue; }
        vStill[k] += STUCK_SAMPLE_SECONDS;
        if (vStill[k] > worstTank) {
          // [C124 round 4] what stands nearest ahead of it (to tell a real jam from a queue when it fails)
          let near = '';
          let best = Infinity;
          for (const o of VL) {
            if (o === v || !o.alive) continue;
            const d = Math.hypot(o.x - v.x, o.z - v.z);
            if (d < best) { best = d; near = `nearest unit ${o.index} team ${o.team} ${d.toFixed(1)} m hold ${o.hold} target ${o.targetKind} speed ${o.speed.toFixed(1)}`; }
          }
          // [C126 round 3] and the nearest mech (a bot shopping / standing in an assembly zone in the tanks' way?)
          let nearMech = '';
          let bestM = Infinity;
          for (let i = 0; i < n; i++) {
            const mm = sim.mechs[i];
            if (!mm.alive) continue;
            const d = Math.hypot(mm.x - v.x, mm.z - v.z);
            if (d < bestM) {
              bestM = d;
              nearMech = `nearest mech ${i} team ${mm.team} ${d.toFixed(1)} m zone ${sim.shop ? zoneOf(sim, i) : -1} servicing ${!!mm.servicing}`
                + ` shopping ${!!sim.brains[i]?.sf?.shopping}`;
            }
          }
          worstTank = vStill[k];
          worstTankAt = `unit ${k} team ${v.team} lane ${v.lane} (${v.x.toFixed(0)}, ${v.z.toFixed(0)}) speed ${v.speed.toFixed(1)}; ${near}; ${nearMech}`;
        }
      }
      for (let a = 0; a < nv; a++) {
        const u = VL[a];
        if (!u.alive || u.team !== 0 || u.lane < 0 || met[u.lane]) continue;
        for (let b = 0; b < nv; b++) {
          const w = VL[b];
          if (w.alive && w.team === 1 && w.lane === u.lane && Math.hypot(u.x - w.x, u.z - w.z) <= WAVE_MEET_METRES) { met[u.lane] = 1; break; }
        }
      }
    }
  } catch (e) { error = e; console.error(e); }
  const st = [0, 1].map((tm) => structuresStanding(sim, tm));
  const total = [0, 1].map((tm) => sim.steelfront.list.filter((s) => s.team === tm).length);
  const minutes = (Math.min(t, max) / sim.hz / 60).toFixed(1);
  check(!error, `bot match (the player + 7 bots${kitLabel}) runs ${BOT_MATCH_MINUTES} min without an error`, error ? `${error.message ?? error}` : `${minutes} min`);
  check(met.every((m) => m === 1), `bot match: the waves of both teams meet on every lane (within ${WAVE_MEET_METRES} m)`,
    `lanes met ${Array.from(met).join(' ')}`);
  check(worstTank < LANE_STUCK_SECONDS, `bot match: no tank driving its lane stands (< ${LANE_STUCK_METRES} m) ${LANE_STUCK_SECONDS} s or longer`,
    `longest ${worstTank} s ${worstTankAt}`);
  // [C124 round 3] coordinator 2026-12-16: the waves cancel out in the lanes' middle (right); the 10-15 waves per tower
  // hold only when nothing opposes them (waveTowerCheck). Players and purchases decide a match - zapnout v C126.
  const progress = `standing A ${st[0]}/${total[0]}, B ${st[1]}/${total[1]}, winner ${sim.winnerTeam}`;
  if (STRUCTURE_FALL_CHECK) {
    // [C130] at STRUCTURE_FALL_MINUTES (or the match end before it: the state then)
    const f = fallen ?? st;
    check(f[0] < total[0] && f[1] < total[1], `bot match progresses: each team loses at least one structure within ${STRUCTURE_FALL_MINUTES} min`,
      `at ${STRUCTURE_FALL_MINUTES} min standing A ${f[0]}/${total[0]}, B ${f[1]}/${total[1]}; end: ${progress}`);
  } else log(`     (bot match pace after ${minutes} min: ${progress}; structure falls checked from C130 - bots)`);
  pace.report({ data, log }, Math.min(t, max) / sim.hz / 60);   // [C130]
  check(worstStill <= STUCK_SECONDS, `no bot stands still (< ${STUCK_METRES} m) outside its bunker longer than ${STUCK_SECONDS} s`,
    `longest ${worstStill} s (mech ${worstMech} ${worstMechAt}); longest stand without firing ${worstQuiet} s`);
  // [C126 round 3] the T3 kit from the measured income of this match (money earned per minute: the best mech and the mean)
  if (sim.shop) {
    const mins = Math.min(t, max) / sim.hz / 60;
    const earned = sim.mechs.map((m, i) => sim.steelfront.money[i] + spent[i] - data.sf.money.start);
    const perMin = earned.map((e) => e / Math.max(mins, 1e-6));
    const best = Math.max(...perMin);
    const mean = perMin.reduce((a, b) => a + b, 0) / Math.max(1, perMin.length);
    for (let tm = 0; tm < sim.shop.teams.length; tm++) {
      const T = sim.shop.teams[tm];
      const p = (section) => { const k = itemOf(sim, tm, section, { tier: 3, dearest: true }); return k >= 0 ? T.items[k].price : 0; };
      const kit = p('legs') + p('torso') + 2 * p('arm');
      const need = kit - data.sf.money.start;
      log(`     (measured T3 kit ${T.faction}: ${kit} money = ${(need / best).toFixed(1)} min at the best bot's ${best.toFixed(0)} / min,`
        + ` ${(need / mean).toFixed(1)} min at the mean ${mean.toFixed(0)} / min; ${mins.toFixed(1)} min match, spent ${Array.from(spent).join(' ')})`);
    }
  }
  if (detHash !== null) {
    const b = makeSim({ arena: data.modeArena, brains: true, kit: true, seed: 'steelfront-bots', jungle: true });
    run(b, detAt);
    check(b.stateHash() === detHash, `bot match: the same seed gives the same hash at ${DET_LONG_MINUTES} min`);
  }
  // switched off until C124 / C126 (tank waves, part purchases): towers are meant to outlast bots with T1 arms alone
  if (DECIDED_CHECK) {
    check(sim.winnerTeam >= 0, `bot match (the player + 7 bots${kitLabel}) is decided within ${BOT_MATCH_MINUTES} min`,
      `${minutes} min, winner ${sim.winnerTeam}, standing A ${st[0]} / B ${st[1]}`);
  }
}

// ---- [C124] tank waves

/** A sim with tanks but no bot brains; wave(s) = the data's waves section override (firstDelay / interval / ...) */
function waveSim(wave = {}, seed = SEED) {
  return makeSim({ over: { startDelay: 0 }, seed, sfOver: (s) => { Object.assign(s.waves, wave); } });
}
const roleIndex = (sim, name) => sim.vehicles.waves.roles.indexOf(name);
const laneId = (sim, id) => sim.world.steelfront.laneIndex[id];
const alivePerTeam = (sim, t) => sim.vehicles.list.filter((v) => v.alive && v.team === t).length;
/** Owe one column of units on (team, lane) by hand (the timer never fires: firstDelay 1e6); [C140] a whole owed column */
function oweColumn(sim, t, l) {
  const W = sim.vehicles.waves;
  W.owed[t * W.lanes.length + l]++;
}
/** [C140] Nothing owed or still leaving on any lane */
const wavesDone = (W) => W.pending.every((p) => p === 0) && W.owed.every((p) => p === 0);

function waveCompositionChecks() {
  const Wd = data.sf.waves;
  const sim = waveSim({ firstDelay: 0.5, interval: 1e5 });
  const W = sim.vehicles.waves;
  check(!!W && sim.vehicles.list.length >= 2 * Wd.maxAlivePerTeam && sim.vehicles.list.every((v) => !v.alive && v.offstage),
    'the waves\' vehicle pool: >= 2 x maxAlivePerTeam slots, all off the map at the start', `${sim.vehicles.list.length} slots`);
  const spawns = [];
  let waveTick = -1;
  for (let i = 0; i < ticks(sim, 40); i++) {
    sim.step();
    if (waveTick < 0 && eventsOf(sim, EV.SF_WAVE).length > 0) waveTick = sim.tick;
    for (const e of eventsOf(sim, EV.VEHICLE_SPAWN)) {
      const v = sim.vehicles.list[e.a];
      spawns.push({ tick: sim.tick, team: v.team, lane: v.lane, role: v.role, def: v.def, x: e.x, z: e.z });
    }
  }
  const nl = sim.world.steelfront.lanes.length;
  const light = roleIndex(sim, 'light'), heavy = roleIndex(sim, 'heavy');
  const lightN = Wd.composition.filter((c) => c.role === 'light').reduce((s, c) => s + c.count, 0);
  const heavyN = Wd.composition.filter((c) => c.role === 'heavy').reduce((s, c) => s + c.count, 0);
  let compOk = true, firstOk = true, startOk = true, clearOk = true;
  const firstTicks = [];
  const detail = [];
  for (let t = 0; t < 2; t++) {
    for (let l = 0; l < nl; l++) {
      const own = spawns.filter((s) => s.team === t && s.lane === l);
      const nL = own.filter((s) => s.role === light).length, nH = own.filter((s) => s.role === heavy).length;
      if (nL !== lightN || nH !== heavyN) { compOk = false; detail.push(`t${t} l${l}: ${nL}+${nH}`); }
      if (own.length === 0) { firstOk = false; continue; }
      firstTicks.push(own[0].tick);
      // team 0 starts near points[0], team 1 near the last point (the lane backwards) - [C124 round 2] at the first point
      // along the lane clear of every obstacle / structure (W.start)
      const pts = sim.world.steelfront.lanes[l].points;
      const p = t === 0 ? pts[0] : pts[pts.length - 1];
      const k = t * nl + l;
      const sx = W.start[2 * k], sz = W.start[2 * k + 1];
      if (Math.hypot(own[0].x - sx, own[0].z - sz) > 1 || Math.hypot(sx - p.x, sz - p.z) > WAVE_START_MAX_SHIFT) startOk = false;
      const r = Math.max(...Object.values(sim.vehicles.types).map((d) => d.radius));
      if (sim.world.arena.obstacles.some((o) => Math.hypot(Math.max(o.minX - sx, 0, sx - o.maxX), Math.max(o.minZ - sz, 0, sz - o.maxZ)) < r)) clearOk = false;
    }
  }
  firstOk = firstOk && firstTicks.length === 2 * nl && firstTicks.every((k) => k === waveTick);
  check(compOk, `a wave = ${lightN} light + ${heavyN} heavy per lane and team (data composition)`, detail.join(', ') || `${spawns.length} units`);
  check(firstOk, 'every lane of both teams starts its wave on the same tick (EV.SF_WAVE)', `ticks ${[...new Set(firstTicks)]} wave ${waveTick}`);
  check(startOk, `team 0 leaves near the lane's points[0], team 1 near its last point (the lane backwards; <= ${WAVE_START_MAX_SHIFT} m)`);
  check(clearOk, 'every column starts clear of the obstacles and structures (room for the biggest unit)');
  // the same stats for every faction; the type (model) by the team's faction
  const facs = sim.world.steelfront.factions;
  const roleName = (r) => W.roles[r];
  const typeOk = spawns.every((s) => s.def.id === Wd.byFaction[facs[s.team]]?.[roleName(s.role)]);
  check(typeOk, 'the unit type by the team\'s faction (waves.byFaction)', `factions ${facs.join(' / ')}`);
  if (facs[1] === 'mars') {
    check(spawns.some((s) => s.team === 1 && s.role === light && s.def.id === 'tankMissileHeavy'),
      'Mars: the light unit is the heavy missile vehicle (no artillery)');
  }
  const statOk = spawns.every((s) => {
    const set = Wd[roleName(s.role)];
    const w = s.def.weapons[0];
    return s.def.hp === set.hp && s.def.speed === set.speed && s.def.sight === set.sight && w.damage === set.weapon.damage
      && w.interval === set.weapon.interval && w.range <= set.weapon.range;
  });
  const campaignHp = data.balance.vehicles.types[Wd.byFaction.earth.light].hp;
  check(statOk && campaignHp !== Wd.light.hp, 'every faction\'s unit has its role\'s stat set (not the RTS numbers; the campaign type unchanged)',
    `campaign ${Wd.byFaction.earth.light} hp ${campaignHp}, wave light hp ${Wd.light.hp}`);
  check(spawns.every((s) => s.def.weapons.every((w) => w.sfUnit === true && w.range <= 100)), 'wave weapons: capped by weaponRanges, marked for structure hits');
  // the interval: one constant for every lane and team
  const sim2 = waveSim({ firstDelay: 0.5, interval: 10 });
  const waveTicks = [];
  for (let i = 0; i < ticks(sim2, 35); i++) { sim2.step(); if (eventsOf(sim2, EV.SF_WAVE).length > 0) waveTicks.push(sim2.tick); }
  const gaps = waveTicks.slice(1).map((k, i) => k - waveTicks[i]);
  check(waveTicks.length >= 3 && gaps.every((g) => Math.abs(g - ticks(sim2, 10)) <= 1), 'waves come every `interval` s', `gaps ${gaps.join(', ')} ticks`);
}

/**
 * [C124 round 2] QA verify-c124: units stuck at a lane start (between a generator and its tower) and team 1 stuck in an
 * 11 m gap that team 0 drove through. One wave, no bots' brains: every column leaves its start in time and no unit that
 * drives (hold NONE) stays within LANE_STUCK_METRES for LANE_STUCK_SECONDS - on the debug map and on the mode's map.
 */
function laneFlowChecks(arena) {
  const sim = makeSim({ arena, over: { startDelay: 0 }, sfOver: (s) => { s.waves.firstDelay = 0.5; s.waves.interval = 1e5; } });
  const W = sim.vehicles.waves;
  const list = sim.vehicles.list;
  const n = list.length;
  const anchorX = new Float64Array(n), anchorZ = new Float64Array(n), since = new Float64Array(n).fill(-1);
  let left = -1, worst = 0, worstAt = '';
  const stuckByTeam = [0, 0];
  const total = ticks(sim, LANE_FLOW_SECONDS + LANE_STUCK_SECONDS * 2);
  for (let i = 0; i < total; i++) {
    sim.step();
    if (left < 0 && W.count > 0 && wavesDone(W)) left = sim.tick;
    for (let k = 0; k < n; k++) {
      const v = list[k];
      // only units driving the lane: standing on purpose (firing / arrived), gone, or busy with a target (it may queue
      // behind its own column in a fight) do not count
      if (!v.alive || v.hold !== HOLD.NONE || v.targetKind !== TARGET_KIND.NONE) { since[k] = -1; continue; }
      if (since[k] < 0 || Math.hypot(v.x - anchorX[k], v.z - anchorZ[k]) >= LANE_STUCK_METRES) {
        anchorX[k] = v.x; anchorZ[k] = v.z; since[k] = sim.tick; continue;
      }
      const s = (sim.tick - since[k]) / sim.hz;
      if (s > worst) { worst = s; worstAt = `unit ${k} team ${v.team} lane ${v.lane} at (${v.x.toFixed(0)}, ${v.z.toFixed(0)})`; }
      if (s >= LANE_STUCK_SECONDS && Math.abs(s - LANE_STUCK_SECONDS) < 0.5 / sim.hz) stuckByTeam[v.team]++;
    }
  }
  const leftS = left < 0 ? Infinity : left / sim.hz;
  check(leftS <= LANE_FLOW_SECONDS, `${arena.id}: every column of one wave leaves its lane start within ${LANE_FLOW_SECONDS} s`,
    `${leftS === Infinity ? 'never' : `${leftS.toFixed(1)} s`}, still owed ${Array.from(W.pending).join(' ')}`);
  check(worst < LANE_STUCK_SECONDS, `${arena.id}: no unit driving its lane stuck (< ${LANE_STUCK_METRES} m in ${LANE_STUCK_SECONDS} s), both teams`,
    `longest ${worst.toFixed(1)} s ${worstAt}; stuck A ${stuckByTeam[0]}, B ${stuckByTeam[1]}`);
}

function waveTargetChecks() {
  // towers silent: they would shoot the placed tanks / mech during the waits
  const sim = makeSim({ over: { startDelay: 0 }, sfOver: (s) => { noWaves(s); s.structures.tower.damage = 0; } });
  ready(sim);
  const LIGHT = roleIndex(sim, 'light');
  const mid = laneId(sim, 'mid');
  const [m0, m1] = teamMechs(sim, 0);
  for (const i of teamMechs(sim, 0)) place(sim.mechs[i], 100, -65);   // out of the way (far from the middle)
  // a team 1 tank in the middle, a team 0 tank 25 m and a team 0 mech 39 m away (the nearest tower ~47 m)
  const v = placeWaveUnit(sim, 1, LIGHT, mid, 0, 0);
  const foe = placeWaveUnit(sim, 0, LIGHT, mid, 0, -25);
  place(sim.mechs[m0], 25, 30);
  run(sim, ticks(sim, THINK_WAIT_SECONDS));
  check(v.targetKind === TARGET_KIND.VEHICLE && v.target === foe.index, 'a tank targets the nearest enemy: a tank (25 m) before a mech (39 m)',
    `kind ${v.targetKind} target ${v.target}`);
  damageVehicle(sim, foe, 0, 1e9, -1, 0, foe.x, foe.y, foe.z);
  run(sim, ticks(sim, THINK_WAIT_SECONDS));
  check(v.targetKind === TARGET_KIND.MECH && v.target === m0, 'the tank gone: the nearest is the mech', `kind ${v.targetKind} target ${v.target}`);
  place(sim.mechs[m0], 100, -65);
  run(sim, ticks(sim, THINK_WAIT_SECONDS));
  const t1 = byId(sim, 'a_mid_t1');
  check(v.targetKind === TARGET_KIND.STRUCTURE && v.target === t1, 'no body near: the nearest enemy structure (tower 1 of the lane)',
    `kind ${v.targetKind} target ${v.target} (want ${t1})`);
  // a protected main building is skipped, an exposed one is a target
  const core = coreOf(sim, 0);
  const u = placeWaveUnit(sim, 1, LIGHT, mid, -100, -125);
  run(sim, ticks(sim, THINK_WAIT_SECONDS));
  check(u.targetKind === TARGET_KIND.STRUCTURE && u.target !== core, 'a protected main building is skipped (another structure instead)',
    `target ${sim.steelfront.list[u.target]?.id ?? u.target}`);
  hitStructure(sim, byId(sim, 'a_mid_gen'), 1e9, teamMechs(sim, 1)[0], 0, 2, 0);
  run(sim, ticks(sim, THINK_WAIT_SECONDS));
  check(coreExposed(sim, 0) && u.targetKind === TARGET_KIND.STRUCTURE && u.target === core, 'an exposed main building (the nearest) is a target',
    `target ${sim.steelfront.list[u.target]?.id ?? u.target}`);
  // the tank's shots hurt the structure (x unitDamageShare)
  const C = sim.steelfront.list[core];
  const before = C.hp;
  run(sim, ticks(sim, 8));
  check(C.hp < before, 'the tank\'s shots damage the structure (x unitDamageShare)', `${before} -> ${C.hp.toFixed(1)}`);
  void m1;
}

function towerVsTankChecks() {
  const sim = makeSim({ over: { startDelay: 0 }, sfOver: noWaves });
  ready(sim);
  const t1 = byId(sim, 'a_mid_t1');
  const T = sim.steelfront.list[t1];
  const v = placeWaveUnit(sim, 1, roleIndex(sim, 'light'), laneId(sim, 'mid'), T.x + 28, T.z + 28);   // ~40 m from it
  const fires = collect(sim, EV.SF_FIRE, ticks(sim, 3)).filter((e) => e.a === t1);
  check(fires.length > 0 && fires.every((e) => e.b === -1) && v.hp < v.maxHp, 'a tower shoots a tank in range (and hits it)',
    `${fires.length} shots, tank hp ${v.hp.toFixed(0)} / ${v.maxHp}`);
}

// ---- [C140] whole waves, passable wrecks, soft tank push, smaller units

const WHOLE_WAVES = 5;           // [C140 round 2] waves of the "with combat" run (at the data's interval)
const WHOLE_TAIL_SECONDS = 10;   // [C140 round 2] s after the last wave: its columns have left their starts
const FREE_SPOT_CLEAR = 12;      // [C140 round 2] m from every obstacle / structure: an open spot for the body checks
const FREE_SPOT_STEP = 5;        // m between the candidate spots

/** [C140 round 2] The open spot nearest the map centre (no obstacle box within FREE_SPOT_CLEAR) - QA: (0, -40) touched a jungle wall */
function freeSpot(sim) {
  const obs = sim.world.arena.obstacles;
  const half = sim.world.arena.half - FREE_SPOT_CLEAR;
  let best = null;
  for (let x = -half; x <= half; x += FREE_SPOT_STEP) {
    for (let z = -half; z <= half; z += FREE_SPOT_STEP) {
      if (best && Math.hypot(x, z) >= Math.hypot(best.x, best.z)) continue;
      const clear = obs.every((o) => Math.hypot(Math.max(o.minX - x, 0, x - o.maxX), Math.max(o.minZ - z, 0, z - o.maxZ)) >= FREE_SPOT_CLEAR);
      if (clear) best = { x, z };
    }
  }
  return best ?? { x: 0, z: 0 };
}

/** [C140] sfOver: nobody hurts anybody (tanks, towers): the pool only fills up */
const noCombat = (s) => {
  s.waves.light.weapon.damage = 0;
  s.waves.heavy.weapon.damage = 0;
  s.structures.tower.damage = 0;
};

/** [C140] Steps `seconds` collecting the role of every unit leaving a lane start, per (team, lane) key; most = living per team */
function waveRun(sim, seconds) {
  const W = sim.vehicles.waves;
  const nl = W.lanes.length;
  const seq = Array.from({ length: 2 * nl }, () => []);
  let most = 0, waited = false;
  for (let i = 0; i < ticks(sim, seconds); i++) {
    sim.step();
    for (const e of eventsOf(sim, EV.VEHICLE_SPAWN)) {
      const v = sim.vehicles.list[e.a];
      seq[v.team * nl + v.lane].push(v.role);
    }
    most = Math.max(most, alivePerTeam(sim, 0), alivePerTeam(sim, 1));
    if (W.owed.some((o, k) => o > 0 && W.pending[k] === 0)) waited = true;   // a whole column waits for the pool
  }
  return { seq, most, waited };
}

/** [C140] '' = every lane left whole columns in the data order (only the column still leaving may be short) */
function wholeColumns(W, seq) {
  const size = W.order.length;
  for (let k = 0; k < seq.length; k++) {
    const s = seq[k];
    for (let i = 0; i < s.length; i++) if (s[i] !== W.order[i % size]) return `key ${k}: unit ${i} is role ${s[i]}, column wants ${W.order[i % size]}`;
    if ((s.length + W.pending[k]) % size !== 0) return `key ${k}: ${s.length} units left + ${W.pending[k]} leaving is not whole columns`;
  }
  return '';
}

/**
 * [C140] User 2026-12-17: 'vlny jsou nekonzistentní ... vždy musí chodit stejně', 've vlně občas chyběl těžký tank'.
 * Every lane of both teams, all 4 factions: with combat (towers, the waves fight) every wave leaves exactly the data
 * column, one column per wave; without combat (the pool fills up) still only whole columns - a column waits as a whole.
 */
function waveWholeChecks() {
  const Wd = data.sf.waves;
  const size = Wd.composition.reduce((s, c) => s + c.count, 0);
  for (const facs of [['earth', 'mars'], ['venus', 'mercury']]) {
    const setF = (s) => { s.factions.default = facs.slice(); };
    // with combat: [C140 round 2] the mode's map and the data's own interval (QA: a 10 s interval filled the pool and the
    // queue dropped a whole wave - the rule, but not the game's pace: steelfront1 with 44 s peaks at 63 of 84 per team)
    const a = makeSim({ arena: data.modeArena, over: { startDelay: 0 }, seed: `c140-${facs[0]}`,
      sfOver: (s) => { setF(s); s.waves.firstDelay = 0.5; } });
    const A = a.vehicles.waves;
    const ra = waveRun(a, 0.5 + A.interval * (WHOLE_WAVES - 1) + WHOLE_TAIL_SECONDS);
    const bad = wholeColumns(A, ra.seq);
    // no column dropped: columns begun (left + leaving) + owed = waves started
    const perWave = ra.seq.every((s, k) => (s.length + A.pending[k]) / size + A.owed[k] === A.count);
    check(!bad && perWave && A.count >= WHOLE_WAVES, `${facs.join(' / ')}, with combat (${data.modeArena.id}, interval ${A.interval} s): each of ${A.count} waves = the whole data column on every lane (${size} units, heavy included)`,
      bad || `per lane ${ra.seq.map((s) => s.length).join(' ')} units, owed ${Array.from(A.owed).join(' ')}`);
    // without combat: the pool fills, columns wait whole
    const b = makeSim({ over: { startDelay: 0 }, seed: `c140-calm-${facs[0]}`,
      sfOver: (s) => { setF(s); noCombat(s); Object.assign(s.waves, { firstDelay: 0.5, interval: 3 }); } });
    const B = b.vehicles.waves;
    const rb = waveRun(b, 90);
    const bad2 = wholeColumns(B, rb.seq);
    check(!bad2 && rb.most <= B.maxAlive && rb.most > 0,
      `${facs.join(' / ')}, without combat (nobody dies): never more than the pool (${B.maxAlive} per team), still only whole columns leave`,
      bad2 || `most ${rb.most}, a column waited for the pool ${rb.waited}, per lane ${rb.seq.map((s) => s.length).join(' ')}`);
  }
  // the pool = whole columns of the data's maxAlivePerTeam
  const c = waveSim({ firstDelay: 1e6 });
  const C = c.vehicles.waves;
  check(C.maxAlive === Math.floor(Wd.maxAlivePerTeam / size) * size && c.vehicles.list.length === 2 * C.maxAlive
    && C.slotCount.every((n, k) => n === (C.maxAlive / size) * C.roleCount[k % C.roles.length]),
    'the pool holds whole columns (slots per role = columns x the role\'s count)', `${c.vehicles.list.length} slots`);
}

function waveCapChecks() {
  const cap = 21;   // [C140] one column per lane (3 lanes x 7); fewer than a column per lane is refused by the data check
  const sim = waveSim({ firstDelay: 0.5, interval: 3, maxAlivePerTeam: cap });
  const r = waveRun(sim, 30);
  const bad = wholeColumns(sim.vehicles.waves, r.seq);
  check(r.most <= cap && r.most > 0 && !bad, `maxAlivePerTeam: never more living units per team (cap ${cap}), whole columns only`,
    bad || `most ${r.most}`);
}

/** [C140] Wrecks block nobody: a mech wreck (Steelfront), the rubble of a structure; a standing tower still does */
function wreckChecks() {
  const sim = makeSim({ over: { startDelay: 0 }, sfOver: noWaves });
  ready(sim);
  const r = sim.rules.mech.radius;
  const [a, b] = teamMechs(sim, 0);
  const A = sim.mechs[a], B = sim.mechs[b];
  const spot = freeSpot(sim);   // [C140 round 2] away from every wall
  place(B, spot.x, spot.z);
  // [C140 round 3] right after ready() every mech still has its respawn protection (reinforce.js m.protect): damageMech
  // did nothing, B stayed ALIVE and pushed A out by exactly 2 r (QA: 'gap 6.40 m'). Off, then the kill.
  B.protect = 0;
  damageMech(sim, B, B.def.corePart, 1e9, -1, B.x, B.z, B.x, 1, B.z);
  place(A, spot.x + 0.5, spot.z - 0.5);
  sim.step();
  check(!B.alive && Math.hypot(A.x - B.x, A.z - B.z) < r, 'a mech wreck is passable (a mech inside it is not pushed out)',
    `B alive ${B.alive}, gap ${Math.hypot(A.x - B.x, A.z - B.z).toFixed(2)} m, radius ${r}`);
  // rubble
  const ti = byId(sim, 'b_top_t1');
  const T = sim.steelfront.list[ti];
  const box = T.box;
  const inside = (p) => p.x > box.minX && p.x < box.maxX && p.z > box.minZ && p.z < box.maxZ;
  const probe = { x: T.x, z: T.z };
  pushOutOfObstacles(sim.world.arena, probe, 3, sim.rules.sim.gridCollideMargin);
  check(!inside(probe), 'a standing tower still blocks (control)');
  hitStructure(sim, ti, 1e9, a, T.x, 3, T.z);
  const probe2 = { x: T.x, z: T.z };
  pushOutOfObstacles(sim.world.arena, probe2, 3, sim.rules.sim.gridCollideMargin);
  place(A, T.x, T.z);
  sim.step();
  check(!T.alive && inside(probe2) && Math.hypot(A.x - T.x, A.z - T.z) < box.maxX - box.minX,
    'the rubble of a destroyed tower is passable for bodies and mechs (box.pass)', `mech ${Math.hypot(A.x - T.x, A.z - T.z).toFixed(2)} m from its centre`);
}

/** [C140] A mech squeezes past wave tanks: the tank yields mechShove of the overlap, never through a wall */
function tankPushChecks() {
  const shoveSim = (shove) => makeSim({ over: { startDelay: 0 }, sfOver: (s) => { noWaves(s); s.waves.mechShove = shove; } });
  const measure = (shove) => {
    const sim = shoveSim(shove);
    ready(sim);
    const LIGHT = roleIndex(sim, 'light');
    const m = sim.mechs[teamMechs(sim, 0)[0]];
    const spot = freeSpot(sim);   // [C140 round 2]
    place(m, spot.x, spot.z);
    const v = placeWaveUnit(sim, 1, LIGHT, laneId(sim, 'mid'), spot.x, spot.z + sim.rules.mech.radius + 0.5);   // 1+ m overlap
    const mx = m.x, mz = m.z;
    sim.step();
    return { moved: Math.hypot(m.x - mx, m.z - mz), gap: Math.hypot(m.x - v.x, m.z - v.z) - sim.rules.mech.radius - v.def.radius };
  };
  const hard = measure(0), soft = measure(1);
  check(soft.moved < hard.moved && soft.moved < 0.1 && soft.gap > -0.05,
    'mechShove 1: the wave tank yields, the mech keeps its place (0 = the old hard push)', `mech moved ${soft.moved.toFixed(2)} m (hard ${hard.moved.toFixed(2)} m), gap ${soft.gap.toFixed(2)}`);
  // a tank against a wall never shoves the mech into it, nor itself
  const sim = shoveSim(data.sf.waves.mechShove);
  ready(sim);
  const T = sim.steelfront.list[byId(sim, 'b_top_t1')];
  const box = T.box;
  const m = sim.mechs[teamMechs(sim, 0)[0]];
  const v = placeWaveUnit(sim, 1, roleIndex(sim, 'light'), laneId(sim, 'top'), box.maxX + 0.01 + 3, T.z);
  place(m, v.x + v.def.radius + sim.rules.mech.radius - 1.5, T.z);
  let worst = 0;
  const into = (p, r) => {
    const dx = Math.max(box.minX - p.x, 0, p.x - box.maxX), dz = Math.max(box.minZ - p.z, 0, p.z - box.maxZ);
    return r - Math.hypot(dx, dz);
  };
  for (let i = 0; i < ticks(sim, 1); i++) {
    m.x -= 0.2;   // the mech keeps walking into the tank towards the tower
    sim.step();
    worst = Math.max(worst, into(m, sim.rules.mech.radius), into(v, v.def.radius));
  }
  check(worst < 0.05, 'a mech pressing a tank against a tower: neither ends inside the tower', `deepest ${worst.toFixed(2)} m`);
}

/** [C140] waves.unitScale: collision and hit boxes x it, the GLB scale (def.scale) untouched (the view scales the model) */
function unitScaleChecks() {
  const k = data.sf.waves.unitScale;
  const a = waveSim({ firstDelay: 1e6 });
  const b = waveSim({ firstDelay: 1e6, unitScale: 1 });
  const da = a.vehicles.list[0].def, db = b.vehicles.list[0].def;
  check(k > 0 && k < 1 && a.vehicles.waves.unitScale === k && Math.abs(da.radius - data.sf.waves.light.radius * k) < EPS
    && Math.abs(da.hull[4] - db.hull[4] * k) < EPS && Math.abs(da.aimY - db.aimY * k) < EPS && da.scale === db.scale,
    `waves.unitScale ${k}: radius / hit boxes / aim x it, def.scale (the model's) unchanged`,
    `radius ${da.radius}, hull top ${da.hull[4].toFixed(2)} vs ${db.hull[4].toFixed(2)}, scale ${da.scale}`);
}

function waveMoneyChecks() {
  const sim = makeSim({ over: { startDelay: 0 }, sfOver: noWaves });
  ready(sim);
  const M = data.sf.money;
  const [k, n, f] = teamMechs(sim, 0);
  place(sim.mechs[k], 0, -40);
  place(sim.mechs[n], 10, -55);   // ~20 m from the kill
  const LIGHT = roleIndex(sim, 'light');
  const v = placeWaveUnit(sim, 1, LIGHT, laneId(sim, 'mid'), 0, -20);
  const m0 = Array.from(sim.steelfront.money);
  damageVehicle(sim, v, 0, 1e9, k, 0, v.x, v.y, v.z);
  const d = (i) => sim.steelfront.money[i] - m0[i];
  check(M.unitKill > M.unitNearby && d(k) === M.unitKill && d(n) === M.unitNearby && d(f) === 0,
    'a tank destroyed by a mech: the killer unitKill, a mate nearby unitNearby (less), far away nothing', `killer +${d(k)}, near +${d(n)}, far +${d(f)}`);
  const w = placeWaveUnit(sim, 1, LIGHT, laneId(sim, 'mid'), 0, -20);
  const m1 = Array.from(sim.steelfront.money);
  damageVehicle(sim, w, 0, 1e9, -1, 0, w.x, w.y, w.z);   // a tower / tank made the kill
  const d1 = (i) => sim.steelfront.money[i] - m1[i];
  check(d1(k) === M.unitNearby && d1(n) === M.unitNearby && d1(f) === 0, 'a tank destroyed by a tower: the mechs nearby unitNearby',
    `+${d1(k)} / +${d1(n)} / +${d1(f)}`);
}

/**
 * The user's measure: one wave of ONE team at an undefended tower 1 (no defenders, no counter wave) - how much of its HP it
 * takes before the towers destroy every unit; N = waves needed for the tower = ceil(HP / damage), must be 10-15.
 */
function waveTowerCheck() {
  // [C124 round 2] measured on the mode's map (steelfront1): the pace the game plays
  const sim = makeSim({ arena: data.modeArena, over: { startDelay: 0 }, sfOver: noWaves, seed: 'steelfront-wave-tower' });
  ready(sim);
  const top = laneId(sim, 'top');
  oweColumn(sim, 1, top);
  const W = sim.vehicles.waves;
  const T = sim.steelfront.list[byId(sim, 'a_top_t1')];
  const hp0 = T.hp;
  let spawned = 0, t = 0;
  const max = ticks(sim, WAVE_TOWER_MAX_SECONDS);
  for (t = 0; t < max; t++) {
    sim.step();
    spawned += eventsOf(sim, EV.VEHICLE_SPAWN).length;
    const k1 = 1 * W.lanes.length + top;
    if (W.pending[k1] === 0 && W.owed[k1] === 0 && spawned > 0 && alivePerTeam(sim, 1) === 0) break;
  }
  const taken = hp0 - T.hp;
  const share = T.type.unitDamageShare;
  const raw = share > 0 ? taken / share : 0;
  const N = taken > 0 ? Math.ceil(T.maxHp / taken) : Infinity;
  const advise = raw > 0 ? (T.maxHp / (WAVES_TARGET * raw)).toFixed(3) : '?';
  check(spawned === W.order.length && T.alive && N >= WAVES_PER_TOWER[0] && N <= WAVES_PER_TOWER[1],
    `${data.modeArena.id}: the waves alone take tower 1 down in ${WAVES_PER_TOWER[0]}-${WAVES_PER_TOWER[1]} waves`,
    `one wave: ${taken.toFixed(0)} HP of ${T.maxHp} (raw ${raw.toFixed(0)} x ${share}) in ${(t / sim.hz).toFixed(0)} s -> N = ${N}; `
    + `share for ${WAVES_TARGET} waves = ${advise}`);
  log(`     (waveTowerCheck: ${spawned} units, raw damage per wave ${raw.toFixed(0)}, unitDamageShare ${share})`);
}

function waveMeetChecks() {
  const sim = makeSim({ over: { startDelay: 0 }, sfOver: noWaves, seed: 'steelfront-meet' });
  ready(sim);
  const mid = laneId(sim, 'mid');
  oweColumn(sim, 0, mid);
  oweColumn(sim, 1, mid);
  let both = false, hit0 = 0, hit1 = 0, gap = Infinity;
  for (let i = 0; i < ticks(sim, MEET_SECONDS); i++) {
    sim.step();
    for (const e of eventsOf(sim, EV.VEHICLE_HIT)) { if (sim.vehicles.list[e.a].team === 0) hit0++; else hit1++; }
    const fire = (t) => sim.vehicles.list.some((v) => v.alive && v.team === t && v.hold === HOLD.FIRING && v.targetKind === TARGET_KIND.VEHICLE);
    if (!both && fire(0) && fire(1)) {
      both = true;
      gap = sim.vehicles.list.filter((v) => v.alive && v.team === 0).reduce((g, a) => Math.min(g, ...sim.vehicles.list
        .filter((b) => b.alive && b.team === 1).map((b) => Math.hypot(a.x - b.x, a.z - b.z))), Infinity);
    }
  }
  check(both && hit0 > 0 && hit1 > 0, 'two waves on one lane meet: both stand and fire at each other\'s tanks',
    `hits on A ${hit0}, on B ${hit1}, nearest gap when both stood ${gap.toFixed(0)} m`);
  check(waveFront(sim, 0, mid) >= 0 || waveFront(sim, 1, mid) >= 0 || hit0 + hit1 > 0, 'waveFront reads the units on the lane');
}

function waveDeterminismChecks() {
  const a = waveSim({ firstDelay: 0.5, interval: 12 }, 'steelfront-waves-det');
  const b = waveSim({ firstDelay: 0.5, interval: 12 }, 'steelfront-waves-det');
  let same = true;
  for (let t = 1; t <= ticks(a, 75); t++) {
    a.step(); b.step();
    if (t % HASH_EVERY === 0 && a.stateHash() !== b.stateHash()) { same = false; break; }
  }
  const any = a.vehicles.waves.count > 0 && a.vehicles.list.some((v) => v.deathTick >= 0 || v.alive);
  check(same && any, 'determinism: two runs with waves give the same hashes', `waves ${a.vehicles.waves.count}`);
  a.reset();
  check(a.vehicles.list.every((v) => !v.alive && v.offstage) && a.vehicles.waves.count === 0
    && Math.abs(a.vehicles.waves.timer - a.vehicles.waves.firstDelay) < EPS, 'reset: no unit on the map, the wave timer from the start');
}

/** Bots wait at their lane's start for the first wave (it appears at the main building) */
function botWaitChecks() {
  const sim = makeSim({ brains: true, kit: true, seed: 'steelfront-bot-wait' });
  const first = sim.vehicles.waves.firstDelay;
  run(sim, ticks(sim, first - 1));
  const lanes = sim.world.steelfront.lanes;
  let near = 0, bots = 0;
  for (let i = 0; i < sim.mechs.length; i++) {
    const m = sim.mechs[i];
    const br = sim.brains[i];
    if (!br?.sf || !m.alive) continue;
    bots++;
    const pts = lanes[br.sf.lane].points;
    const p = m.team === 0 ? pts[0] : pts[pts.length - 1];
    if (Math.hypot(m.x - p.x, m.z - p.z) <= 30) near++;
  }
  check(bots > 0 && near >= Math.ceil(bots * 0.75), 'bots wait at their lane start for the first wave (>= 75 % within 30 m)', `${near} / ${bots}`);
}

// ---- [C126] assembly: parts during the match

/** A sim on the mode's map (it has assembly zones) with the start kit and the shop, no waves; mech 0 = the player */
function shopSim(opts = {}) {
  return makeSim({ arena: data.modeArena, kit: true, sfOver: noWaves, over: { startDelay: 0 }, ...opts });
}
/** Steps one tick with mech i's purchase command (slot index, item), then clears it; returns the tick's shop events */
function buy(sim, i, slot, item) {
  const c = sim.commands[i];
  c.shopSlot = slot + 1; c.shopItem = item;
  sim.step();
  c.shopSlot = 0; c.shopItem = 0;
  return { shop: eventsOf(sim, EV.SF_SHOP).filter((e) => e.a === i).map((e) => ({ ...e })),
    denied: eventsOf(sim, EV.SF_SHOP_DENIED).filter((e) => e.a === i).map((e) => ({ ...e })) };
}
/** Puts mech i into zone z (its centre) and steps once (the zone is taken in the next stepShop) */
function intoZone(sim, i, z) {
  const Z = sim.shop.zones[z];
  place(sim.mechs[i], Z.x, Z.z);
  sim.step();
}
const zoneOfTeam = (sim, t, n = 0) => sim.shop.zones.map((z, k) => (z.team === t ? k : -1)).filter((k) => k >= 0)[n];
/** Item index of team t's offer: section, tier, ranged (null = any), the cheapest / the dearest */
function itemOf(sim, t, section, { tier = null, ranged = null, dearest = false, not = -1 } = {}) {
  const items = shopItems(sim, t);
  let best = -1;
  for (let k = 0; k < items.length; k++) {
    const it = items[k];
    if (k === not || it.section !== section || (tier !== null && it.tier !== tier) || (ranged !== null && it.ranged !== ranged)) continue;
    if (best < 0 || (dearest ? it.price > items[best].price : it.price < items[best].price)) best = k;
  }
  return best;
}

/**
 * [C126 round 2] Prices by tier over EVERY faction of the catalog (data shop._tierPrice): money.start = the dearest T1 arm
 * ([C145] = the dearest T1 shield + the dearest T1 weapon arm; two T1 weapon arms never fit),
 * no T2 / T3 part is affordable with the start money, every T1 part costs less than every T3 part of the same slot
 * section, tierMin[3] above the dearest T2.
 */
function tierPriceChecks() {
  const all = Object.keys(data.catalog.factions);
  const pairs = [];
  for (let i = 0; i < all.length; i += 2) pairs.push([all[i], all[i + 1] ?? all[0]]);
  const items = {};
  for (const fs of pairs) {
    const r = steelfrontShopData(data.sf, data.catalog, fs);
    // [C145 round 2] the offer already carries the shield price (matchSetup.js: shop.shieldPrice[tier]); shield = a shield arm
    const C = r?.shop.catalog;
    for (const f of fs) {
      if (!r?.shop.items[f]) continue;
      items[f] = r.shop.items[f].map((it) => ({ ...it, shield: isShieldPart(C.parts[it.id], C.config) }));
    }
  }
  // [C145 round 3] once, after every faction's offer (was inside the loop of faction pairs: printed twice)
  const sp = data.sf.shop.shieldPrice?.['1'];
  const wrong = Object.entries(items).flatMap(([f, l]) => l.filter((it) => it.shield && it.tier === 1 && it.price !== sp).map((it) => `${f} ${it.id} ${it.price}`));
  check(wrong.length === 0, `tier prices: the offer data carries the T1 shield price ${sp} (C145, matchSetup.js)`, wrong.join(', ') || `${Object.keys(items).length} factions`);
  const start = data.sf.money.start;
  const list = Object.entries(items).flatMap(([f, l]) => l.map((it) => ({ ...it, f })));
  // [C145] start = the dearest T1 shield + the dearest T1 WEAPON arm of all factions (data money._startC145); every faction
  // can buy its cheapest T1 shield + any of its T1 weapons
  const t1Weapon = Math.max(0, ...list.filter((it) => it.section === 'arm' && it.tier === 1 && !it.shield).map((it) => it.price));
  const t1Shield = Math.max(0, ...list.filter((it) => it.section === 'arm' && it.tier === 1 && it.shield && it.price > 0).map((it) => it.price));
  check(start === t1Shield + t1Weapon, 'tier prices: money.start = the dearest T1 shield + the dearest T1 weapon arm of all factions (C145)',
    `start ${start}, shield ${t1Shield} + weapon ${t1Weapon}`);
  const noPair = [];
  for (const f of Object.keys(items)) {
    const arms = items[f].filter((it) => it.section === 'arm' && it.tier === 1 && it.price > 0);
    const shield = Math.min(Infinity, ...arms.filter((it) => it.shield).map((it) => it.price));
    const weapon = Math.max(0, ...arms.filter((it) => !it.shield).map((it) => it.price));
    if (!(shield + weapon <= start)) noPair.push(`${f} shield ${shield} + weapon ${weapon}`);
  }
  check(noPair.length === 0, 'tier prices: every faction buys its T1 shield + any T1 weapon with the start money (C145)',
    noPair.join(', ') || `${Object.keys(items).length} factions, start ${start}`);
  const cheapHigh = list.filter((it) => it.tier >= 2 && it.price <= start);
  check(cheapHigh.length === 0, 'tier prices: no T2 / T3 part is affordable with the start money',
    cheapHigh.slice(0, 4).map((it) => `${it.f} ${it.id} T${it.tier} ${it.price}`).join(', ') || `start ${start}`);
  const bad = [];
  for (const f of Object.keys(items)) {
    for (const section of ['legs', 'torso', 'arm']) {
      const of = (tier) => items[f].filter((it) => it.section === section && it.tier === tier).map((it) => it.price);
      const t1 = of(1), t3 = of(3);
      if (t1.length && t3.length && Math.max(...t1) >= Math.min(...t3)) bad.push(`${f} ${section} T1 ${Math.max(...t1)} >= T3 ${Math.min(...t3)}`);
    }
  }
  check(bad.length === 0, 'tier prices: every T1 part costs less than every T3 part of its slot', bad.slice(0, 4).join(', ') || `${Object.keys(items).length} factions`);
  // [round 3] the start money buys ONE T1 arm: the two cheapest paid T1 arms of a faction (or one arm twice, both arm
  // slots: a copy per slot) cost more than start. [C145] weapon arms only (a shield is meant to fit next to one)
  const pairs2 = [];
  for (const f of Object.keys(items)) {
    const arms = items[f].filter((it) => it.section === 'arm' && it.tier === 1 && it.price > 0 && !it.shield).map((it) => it.price).sort((a, b) => a - b);
    if (arms.length > 0 && Math.min(arms[0] * 2, arms.length > 1 ? arms[0] + arms[1] : Infinity) <= start) pairs2.push(`${f} ${arms[0]} + ${arms[1] ?? arms[0]}`);
  }
  check(pairs2.length === 0, 'tier prices: no two T1 weapon arms fit the start money', pairs2.join(', ') || `start ${start}`);
  const maxT2 = Math.max(0, ...list.filter((it) => it.tier === 2).map((it) => it.price));
  const min3 = data.sf.shop.tierMin?.['3'] ?? 0, min2 = data.sf.shop.tierMin?.['2'] ?? 0;
  check(min2 > start && min3 > maxT2, 'tier prices: tierMin[2] > money.start, tierMin[3] > the dearest T2',
    `tierMin 2 ${min2} / 3 ${min3}, start ${start}, dearest T2 ${maxT2}`);
}

function shopChecks() {
  if (!data.catalog) { check(false, 'workshop catalog for the assembly checks'); return; }
  const sim = shopSim();
  const S = sim.shop;
  const raw = data.modeArena.steelfront.assemblies;
  check(!!S && S.zones.length === raw.length && S.zones.every((z, k) => z.x === raw[k].x && z.r === raw[k].r),
    'assembly: zones from the map (steelfront.assemblies, position and radius)', S ? `${S.zones.length} zones` : 'no sim.shop');
  if (!S) return;
  check(S.teams.every((T) => T.items.length > 0 && T.kit.every((k) => T.items[k].price === 0)),
    'assembly: every team has its faction\'s offer; the start kit = basic parts, free',
    S.teams.map((T) => `${T.faction} ${T.items.length}`).join(', '));
  // money.start = the dearest T1 arm of the factions (data _start)
  const t1Arm = Math.max(...S.teams.map((T, t) => { const k = itemOf(sim, t, 'arm', { tier: 1, dearest: true }); return k >= 0 ? T.items[k].price : 0; }));
  const allFactions = Object.keys(sim.shop.catalog.factions);
  check(data.sf.money.start >= t1Arm, 'money.start buys the dearest T1 arm of the teams in play',
    `start ${data.sf.money.start}, dearest T1 arm ${t1Arm} (factions in the catalog: ${allFactions.join(', ')})`);
  tierPriceChecks();
  ready(sim);
  const me = 0, m = sim.mechs[me], t = m.team, T = S.teams[t];
  const z = zoneOfTeam(sim, t);
  const arm = itemOf(sim, t, 'arm', { tier: 1, ranged: true });
  const arm2 = itemOf(sim, t, 'arm', { ranged: true, not: arm });
  const legs = itemOf(sim, t, 'legs', { tier: 1 });
  // refusals: out of the zone, not offered, wrong slot, no money
  place(m, S.zones[z].x + 3 * S.zones[z].r, S.zones[z].z);
  const out = buy(sim, me, 2, arm);
  check(out.denied.length === 1 && out.denied[0].b === SHOP_DENY.NOT_IN_ZONE && out.shop.length === 0,
    'refused outside its zone (SF_SHOP_DENIED not in zone), nothing paid', `${out.denied.map((e) => e.b)}`);
  intoZone(sim, me, z);
  check(zoneOf(sim, me) === z && zoneOwner(sim, z) === me, 'a mech in a zone of its team owns it');
  const no = buy(sim, me, 2, 250);
  const wrong = buy(sim, me, 2, legs);
  sim.steelfront.money[me] = 0;
  const poor = buy(sim, me, 2, arm);
  check(no.denied[0]?.b === SHOP_DENY.NOT_OFFERED && wrong.denied[0]?.b === SHOP_DENY.WRONG_SLOT && poor.denied[0]?.b === SHOP_DENY.MONEY
    && loadoutItem(sim, me, 2) === T.kit[2], 'refused: a part not in the offer, a part for another slot, too little money - loadout unchanged',
  `${no.denied[0]?.b} ${wrong.denied[0]?.b} ${poor.denied[0]?.b}`);
  // a purchase in the zone: pays, mounts for swapSeconds (the mech stands), then the new weapon and stats
  const money0 = 100000;
  sim.steelfront.money[me] = money0;
  const oldDef = m.def;
  const b1 = buy(sim, me, 2, arm);
  const price = T.items[arm].price;
  check(b1.shop.length === 1 && b1.shop[0].c === price && sim.steelfront.money[me] === money0 - price && m.servicing === true
    && fitLeft(sim, me) > 0, 'a purchase in the zone pays the price and starts mounting (the mech stands)',
  `paid ${b1.shop[0]?.c} of ${price}, mounting ${fitLeft(sim, me).toFixed(2)} s`);
  const fitted = collect(sim, EV.SF_FITTED, ticks(sim, data.sf.assembly.swapSeconds) + 1).filter((e) => e.a === me);
  const wid = S.catalog.parts[T.items[arm].id].weapon?.id;
  const armMount = m.def.mounts.findIndex((mt) => sim.rules.mech.parts[mt.part].id === 'leftArm');
  check(fitted.length === 1 && m.def !== oldDef && m.def.mounts[armMount].weapon?.id === wid && m.arms.some((a) => a.weapon.id === wid)
    && m.servicing === false && loadoutItem(sim, me, 2) === arm,
  'after swapSeconds the part is on: new definition, the arm fires the new weapon, the mech moves again',
  `weapon ${m.def.mounts[armMount].weapon?.id} (want ${wid})`);
  const bw = m.def.mounts[armMount].weapon;
  check(bw === sim.world.weapons[bw.id] && bw.range <= (bw.sfCap ?? Infinity), 'the bought arm\'s weapon is the world\'s, with the mode\'s range cap',
    `range ${bw.range}, cap ${bw.sfCap}`);
  // back to an owned part: free
  sim.steelfront.money[me] = money0;
  buy(sim, me, 2, arm2);
  run(sim, ticks(sim, data.sf.assembly.swapSeconds) + 1);
  const paid2 = money0 - sim.steelfront.money[me];
  const back = buy(sim, me, 2, arm);
  run(sim, ticks(sim, data.sf.assembly.swapSeconds) + 1);
  check(back.shop.length === 1 && back.shop[0].c === 0 && sim.steelfront.money[me] === money0 - paid2 && loadoutItem(sim, me, 2) === arm
    && ownsItem(sim, me, arm2), 'a part owned before goes back on for free (no selling: the other stays owned)',
  `second arm ${paid2}, back ${back.shop[0]?.c}`);
  const same = buy(sim, me, 2, arm);
  check(same.shop.length === 0 && same.denied.length === 0, 'the same part as mounted: nothing (a held command repeats)');
  // [round 3] one copy = one arm slot: the same arm into the other arm slot costs its price again; then both are free
  sim.steelfront.money[me] = money0;
  const second = buy(sim, me, 3, arm);
  run(sim, ticks(sim, data.sf.assembly.swapSeconds) + 1);
  check(second.shop[0]?.c === price && loadoutItem(sim, me, 3) === arm && ownedCopies(sim, me, arm) === 2,
    'an arm owned once covers one arm slot: the second arm slot pays again (2 copies)', `paid ${second.shop[0]?.c} of ${price}`);
  // a held refused command is refused once, not every tick
  sim.steelfront.money[me] = 0;
  const legsT2 = itemOf(sim, t, 'legs', { tier: 2 });
  const c = sim.commands[me];
  c.shopSlot = 1; c.shopItem = legsT2;
  let denies = 0;
  for (let k = 0; k < 5; k++) { sim.step(); denies += eventsOf(sim, EV.SF_SHOP_DENIED).filter((e) => e.a === me).length; }
  c.shopSlot = 0; c.shopItem = 0;
  sim.step();
  check(denies === 1, 'a held refused command gives one SF_SHOP_DENIED (not one per tick)', `${denies} in 5 ticks`);
  sim.steelfront.money[me] = money0;
  buy(sim, me, 3, T.kit[3]);   // the right arm back on the kit (free) for the checks below
  run(sim, ticks(sim, data.sf.assembly.swapSeconds) + 1);
  // repair in the zone: a deactivated arm works again
  const ai = m.arms.findIndex((a) => a.mount.index === armMount);
  const pi = m.def.mounts[armMount].part;
  m.partHp[pi] = 0; m.arms[ai].alive = false;
  const restoreTicks = ticks(sim, data.sf.assembly.armUsableAt / data.sf.assembly.repairPerSecond) + 2;
  const restored = collect(sim, EV.ARM_RESTORED, restoreTicks).filter((e) => e.a === me);
  check(restored.length === 1 && m.arms[ai].alive && m.partHp[pi] > 0, 'repair in the zone: a deactivated arm is active again',
    `after ${(restoreTicks / sim.hz).toFixed(1)} s, part HP ${m.partHp[pi].toFixed(0)} / ${m.def.parts[pi].hp.toFixed(0)}`);
  // one mech per zone; an enemy in the zone does nothing
  const mate = teamMechs(sim, t).find((i) => i !== me);
  const enemy = teamMechs(sim, 1 - t)[0];
  // [round 3] three bodies in the circle without touching (collision radius 3.2: centres >= 6.4 m apart, all inside r 6) -
  // QA: 1 m apart, the collision pushed `me` out and the mate took the zone
  const Z0 = S.zones[z];
  const spots = [[-ZONE_SPREAD_X, -ZONE_SPREAD_Z], [ZONE_SPREAD_X, -ZONE_SPREAD_Z], [0, ZONE_SPREAD_ENEMY_Z]];
  const putAll = () => {
    place(m, Z0.x + spots[0][0], Z0.z + spots[0][1]);
    place(sim.mechs[mate], Z0.x + spots[1][0], Z0.z + spots[1][1]);
    place(sim.mechs[enemy], Z0.x + spots[2][0], Z0.z + spots[2][1]);
  };
  putAll();
  sim.step();
  const ownerAfter = zoneOwner(sim, z);
  sim.steelfront.money[mate] = money0;
  putAll();
  const mb = buy(sim, mate, 2, arm);
  putAll();
  const eb = buy(sim, enemy, 2, 0);
  check(ownerAfter === me && zoneOwner(sim, z) === me && zoneOf(sim, mate) < 0 && mb.denied[0]?.b === SHOP_DENY.NOT_IN_ZONE
    && zoneOf(sim, enemy) < 0 && eb.denied[0]?.b === SHOP_DENY.NOT_IN_ZONE, 'one mech per zone: a team mate in a taken zone and an enemy can buy nothing',
  `owner ${ownerAfter} / ${zoneOwner(sim, z)} (me ${me}), mate ${mb.denied[0]?.b}, enemy ${eb.denied[0]?.b}`);
  place(m, Z0.x, Z0.z);
  // respawn with the current loadout
  const bought = m.def;
  m.protect = 0;
  damageMech(sim, m, m.def.corePart, 1e9, enemy, m.x, m.z, m.x, 1, m.z);
  const r = sim.reinforce;
  const backT = runUntil(sim, () => m.alive && r.state[me] === REINF.ACTIVE, ticks(sim, data.sf.respawn.delay + 30));
  check(m.alive && m.def === bought && loadoutItem(sim, me, 2) === arm && m.partHp.every((hp, p) => hp === m.def.parts[p].hp),
    'respawn: the mech comes back with its current loadout, whole', `back after ${(backT / sim.hz).toFixed(0)} s`);
  // reset: start kit, nothing owned
  sim.reset();
  check(m.def === S.kitDef[me] && !ownsItem(sim, me, arm) && loadoutItem(sim, me, 2) === T.kit[2], 'new round: start kit again, nothing owned');
}

/** [C126] Bots shop after their ride; the same seed gives the same purchases (hash); T3 timing */
function shopBotChecks() {
  if (!data.catalog) return;
  const run2 = () => {
    const sim = shopSim({ brains: true, seed: 'steelfront-shop-bots' });
    let fits = 0;
    for (let i = 0; i < ticks(sim, 90); i++) { sim.step(); fits += eventsOf(sim, EV.SF_FITTED).length; }
    return { sim, fits };
  };
  const a = run2(), b = run2();
  const changed = a.sim.mechs.filter((m, i) => m.def !== a.sim.shop.kitDef[i]).length;
  check(a.fits > 0 && changed > 0, 'bots go to a zone after their ride and buy parts (simple order of data shop.botOrder)',
    `${a.fits} parts mounted, ${changed} mechs off the start kit after 90 s`);
  check(a.sim.stateHash() === b.sim.stateHash(), 'assembly determinism: the same seed gives the same purchases and hash');
  // T3 kit: the dearest T3 part per slot (arms x 2) / the money of a lane killer (every wave's tanks, data money / waves)
  const W = data.sf.waves;
  const perWave = (W.composition ?? []).reduce((n, c) => n + (c.count ?? 0), 0);   // tanks of one lane's column
  const perSecond = (perWave * data.sf.money.unitKill) / W.interval;
  const S = a.sim.shop;
  for (let t = 0; t < S.teams.length; t++) {
    const T = S.teams[t];
    const p = (section) => { const k = itemOf(a.sim, t, section, { tier: 3, dearest: true }); return k >= 0 ? T.items[k].price : 0; };
    const kit = p('legs') + p('torso') + 2 * p('arm');
    const minutes = (kit - data.sf.money.start) / perSecond / 60;
    log(`     (T3 kit ${T.faction}: ${kit} money = ${minutes.toFixed(1)} min of killing every tank of a lane, ${perWave} per wave)`);
    check(minutes > 12 && minutes < 28, `T3 kit of ${T.faction} in about 20 min of a lane's tanks (12-28 min)`, `${minutes.toFixed(1)} min`);
  }
}

function shopNetChecks() {
  if (!data.catalog) return;
  check(NET_QUANT.version >= PROTOCOL_C126, `protocol version >= C126 (${PROTOCOL_C126}, now ${NET_QUANT.version})`);
  const c = createNetCommand();
  c.shopSlot = 3; c.shopItem = 7;
  quantizeCommand(c);
  const d = createNetCommand();
  d.shopSlot = 9; d.shopItem = 1;
  quantizeCommand(d);
  check(c.shopSlot === 3 && c.shopItem === 7 && d.shopSlot === 0 && d.shopItem === 0,
    'command: the purchase travels (slot + 1, item); a bad slot = no purchase');
  const host = shopSim();
  ready(host);
  const z = zoneOfTeam(host, host.mechs[1].team, 1);
  intoZone(host, 1, z);
  host.steelfront.money[1] = 100000;
  buy(host, 1, 2, itemOf(host, host.mechs[1].team, 'arm', { tier: 1, ranged: true }));
  run(host, ticks(host, data.sf.assembly.swapSeconds) + 1);
  const mirror = shopSim();
  const w = createPacketWriter();
  const client = { mechIndex: 0, ackCmdTick: 0, ackEventTick: host.tick, echoStamp: 0, holdMs: 0 };
  const v = encodeSnapshot(w, host, client, host.mechs.map(() => CONTROL.AI), new EventHistory(), 1, false);
  const snap = createSnapshot();
  const rd = new PacketReader();
  const ok = !!v && rd.attach(v.slice().buffer) && decodeSnapshot(rd, snap);
  if (ok) mirrorShop(mirror, snap.steelfront.shop, 0);
  const H = host.shop, M = mirror.shop;
  check(ok && snap.steelfront.shop.loadouts && M.owner[z] === 1 && Array.from(H.loadout).every((x, k) => M.loadout[k] === x)
    && mirror.mechs[1].def.mounts.every((mt, k) => mt.weapon?.id === host.mechs[1].def.mounts[k].weapon?.id),
  'snapshot: zone owners, loadouts and the rebuilt mech reach the mirror (sent after a change)', `decode ${ok}`);
}

// ---- network: snapshot section, start kit through the lobby

function netChecks() {
  check(NET_QUANT.version >= PROTOCOL_BEFORE + 1, `protocol version >= C123 (${PROTOCOL_BEFORE + 1}, now ${NET_QUANT.version})`);
  check(NET_LOBBY.netModes.includes(MODE), 'steelfront is a network mode');
  const host = makeSim({ over: { startDelay: 0 } });
  ready(host);
  const k = teamMechs(host, 0)[0];
  hitStructure(host, byId(host, 'b_top_t1'), 1e9, k, 0, 3, 0);
  hitStructure(host, byId(host, 'b_bot_gen'), 1e9, k, 0, 3, 0);
  hitStructure(host, coreOf(host, 1), 333, k, 0, 3, 0);
  const mirror = makeSim({ over: { startDelay: 0 } });
  const w = createPacketWriter();
  const client = { mechIndex: 0, ackCmdTick: 0, ackEventTick: host.tick, echoStamp: 0, holdMs: 0 };
  const v = encodeSnapshot(w, host, client, host.mechs.map(() => CONTROL.AI), new EventHistory(), 1, false);
  const snap = createSnapshot();
  const rd = new PacketReader();
  const okDecode = !!v && rd.attach(v.slice().buffer) && decodeSnapshot(rd, snap);
  if (okDecode) mirrorSteelfront(mirror, snap.steelfront);
  const H = host.steelfront, M = mirror.steelfront;
  const same = H.list.every((s, i) => s.alive === M.list[i].alive && Math.abs(Math.ceil(s.hp) - M.list[i].hp) < EPS
    && M.list[i].box.maxY === (s.alive ? s.type.h : 0) && M.list[i].box.pass === !s.alive);   // [C140] rubble passable
  check(okDecode && snap.steelfront.present && same && M.exposed[1] === 1 && M.exposed[0] === 0
    && H.money.every((m, i) => M.money[i] === m), 'snapshot: structures (HP, rubble), exposed cores and money reach the mirror',
  `decode ${okDecode}`);
  // other modes: the section is absent (one u8)
  const tdmBalance = structuredClone(data.balance);
  const tdm = new ArenaSim({ balance: tdmBalance, arena: data.arena, match: resolveMatch(tdmBalance, 'tdm', {}), rules: ARENA_RULES, seed: SEED });
  const v2 = encodeSnapshot(createPacketWriter(), tdm, client, tdm.mechs.map(() => CONTROL.AI), new EventHistory(), 1, false);
  const snap2 = createSnapshot();
  const rd2 = new PacketReader();
  check(!!v2 && rd2.attach(v2.slice().buffer) && decodeSnapshot(rd2, snap2) && !snap2.steelfront.present,
    'other modes: no Steelfront section');
  // start kit through planMatch / the start payload
  if (!data.catalog) { check(false, 'workshop catalog for the start kit checks'); return; }
  const base = balanceWith();
  const kit = steelfrontKit(base, data.catalog);
  check(kit.teamMechs[0] === steelfrontKitId(0) && kit.teamMechs[1] === steelfrontKitId(1) && !!kit.balance.mechs[steelfrontKitId(0)],
    'start kit: built from the catalog per team (data startKit)');
  const peers = { 1: 'peer0', [NET_LOBBY.slots / 2 + 1]: 'peer1' };
  const slots = [];
  for (let i = 1; i <= NET_LOBBY.slots; i++) slots.push({ slot: i, peerId: peers[i] ?? null, name: peers[i] ? `P${i}` : '', ready: true });
  const lobby = { mode: MODE, difficulty: 'medium', sizes: [4, 4], slots };
  const someLoadout = { faction: 'earth', legs: 'Basic.legs', torso: 'Basic.torso', armL: 'RocketVolley.arm', armR: 'RocketVolley.arm' };
  const plan = planMatch(base, data.arena, lobby, 'peer0', { catalog: data.catalog, loadoutOf: () => someLoadout });
  check(plan.ok === true && plan.match.mechs.every((e) => e.mech === steelfrontKitId(e.team)) && plan.mechs.every((m) => m.loadout === null),
    'planMatch: everybody (humans too) plays the team\'s start kit, own loadouts ignored', plan.ok ? '' : plan.error);
  if (!plan.ok) return;
  const start = startPayload({ seed: 1, lobby, plan, dataHash: dataFingerprint(plan.balance, data.arena), hostId: 'peer0' });
  const read = readStartPayload(JSON.parse(JSON.stringify(start)));
  const sb = read ? startBalance(base, data.catalog, read) : null;
  const match = sb ? matchFromStart(sb, read) : null;
  check(!!match && dataFingerprint(sb, data.arena) === start.dataHash && match.steelfront === true
    && match.mechs.every((e, i) => e.mech === plan.match.mechs[i].mech), 'client: same balance (fingerprint) and match from the start payload');
}

async function main() {
  const load = async (p) => (await fetch(p)).json();
  data.balance = await load('../data/balance.json');
  data.sf = await load('../data/steelfront.json');
  data.arena = await load('../data/arenas/steelfront_test.json');
  data.modeArena = await load(`../data/arenas/${data.balance.modes[MODE].arena}.json`);   // [C124 round 2] steelfront1
  try { data.catalog = (await loadLoadoutData()).catalog; } catch (e) { log(`workshop data not loaded: ${e?.message ?? e}`); }
  data.defense = await load('../data/defense.json');   // [C125] the jungle's monsters (balance.steelfrontMonsters)
  data.hunter = await load('../data/hunter.json');
  // [C125] ?only=jungle: just the jungle checks (they take a while: the boss respawns, the strength fights)
  const jungleApi = { data, check, log, makeSim, ready, run, runUntil, ticks, place, eventsOf, collect, teamMechs, noWaves,
    buy, intoZone, itemOf, zoneOfTeam, EPS, SEED, MODE };
  if (new URLSearchParams(location.search).get('only') === 'jungle') {
    await jungleChecks(jungleApi);
    const src = await (await fetch('../src/sim/steelfrontJungle.js')).text();
    const m = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '').match(FORBIDDEN);
    check(!m, 'src/sim/steelfrontJungle.js uses no forbidden API', m ? `found "${m[0]}"` : '');
    log(`\n<b class="${failures ? 'bad' : 'ok'}">${failures ? `${failures} FAILED` : 'ALL OK'}</b>`);
    return;
  }
  // [C130] ?only=bots: the bots' checks and the bot match (pace); ?only=botunits: without the long match
  const only = new URLSearchParams(location.search).get('only');
  // [C145] ?only=growth: just the growth / shield / start money checks
  if (only === 'growth') {
    await growthChecks({ ...jungleApi, shopSim, freeSpot });
    await forbiddenScan(['../src/sim/steelfrontGrowth.js', '../src/sim/damage.js', '../src/sim/abilities.js']);
    log(`\n<b class="${failures ? 'bad' : 'ok'}">${failures ? `${failures} FAILED` : 'ALL OK'}</b>`);
    return;
  }
  // [C148] ?only=assist: assist money and the jungle's answer to far shots
  if (only === 'assist') {
    await assistChecks(jungleApi);
    await forbiddenScan(['../src/sim/steelfrontAssist.js', '../src/sim/steelfront.js', '../src/sim/monsters.js', '../src/sim/damage.js']);
    log(`\n<b class="${failures ? 'bad' : 'ok'}">${failures ? `${failures} FAILED` : 'ALL OK'}</b>`);
    return;
  }
  // [C150] ?only=melee: melee blows on the wave units under the mech (every arm x every faction's units)
  if (only === 'melee') {
    await meleeChecks(jungleApi);
    await forbiddenScan(['../src/sim/weapons.js', '../src/config/melee.js', '../src/ai/MechBrain.js']);
    log(`\n<b class="${failures ? 'bad' : 'ok'}">${failures ? `${failures} FAILED` : 'ALL OK'}</b>`);
    return;
  }
  if (only === 'bots' || only === 'botunits') {
    await botChecks(jungleApi);
    await c141Checks(jungleApi);   // [C141]
    if (only === 'bots') botMatchCheck();
    await forbiddenScan(BOT_FILES);
    log(`\n<b class="${failures ? 'bad' : 'ok'}">${failures ? `${failures} FAILED` : 'ALL OK'}</b>`);
    return;
  }
  // [C124 round 3] steelfront_test is not in the map choice (the menu's Random picked it), only a debug map
  const M = data.balance.modes[MODE];
  check(M.arena === MODE_ARENA && !modeArenas(data.balance, MODE).includes('steelfront_test') && M.debugArenas.includes('steelfront_test'),
    `the mode's map is ${MODE_ARENA}; steelfront_test only a debug map (not in the choice / Random)`, `${M.arena}; ${modeArenas(data.balance, MODE).join(', ')}`);
  dataChecks();
  symmetryChecks();
  towerChecks();
  hitChecks();
  rangeChecks();
  moneyChecks();
  determinismChecks();
  netChecks();
  // [C124] tank waves
  check(NET_QUANT.version >= PROTOCOL_C124, `protocol version >= C124 (${PROTOCOL_C124}, now ${NET_QUANT.version})`);
  waveCompositionChecks();
  laneFlowChecks(data.arena);
  laneFlowChecks(data.modeArena);
  waveTargetChecks();
  towerVsTankChecks();
  waveCapChecks();
  waveWholeChecks();   // [C140]
  wreckChecks();       // [C140]
  tankPushChecks();    // [C140]
  unitScaleChecks();   // [C140]
  waveMoneyChecks();
  waveTowerCheck();
  waveMeetChecks();
  waveDeterminismChecks();
  if (data.catalog) botWaitChecks();
  // [C126] assembly
  shopChecks();
  shopBotChecks();
  shopNetChecks();
  await growthChecks({ ...jungleApi, shopSim, freeSpot });   // [C145]
  await jungleChecks(jungleApi);   // [C125]
  await assistChecks(jungleApi);   // [C148]
  await meleeChecks(jungleApi);    // [C150]
  await botChecks(jungleApi);      // [C130]
  await c141Checks(jungleApi);     // [C141]
  botMatchCheck();
  await forbiddenScan(['../src/sim/steelfront.js', '../src/sim/steelfrontWorld.js', '../src/sim/vehicles.js', '../src/sim/steelfrontShop.js',
    '../src/sim/steelfrontJungle.js', '../src/sim/obstacleGrid.js', '../src/sim/mech.js', '../src/sim/steelfrontGrowth.js', '../src/sim/damage.js',
    '../src/sim/abilities.js', '../src/sim/steelfrontAssist.js', '../src/sim/weapons.js', '../src/config/melee.js', ...BOT_FILES]);   // [C140] + grid, mech; [C145] growth, damage, abilities; [C148]; [C150] weapons, melee config
  log(`\n<b class="${failures ? 'bad' : 'ok'}">${failures ? `${failures} FAILED` : 'ALL OK'}</b>`);
}

/** [C130] the bots' modules run inside the simulation step (brains): same rule as src/sim (no rng / clock / DOM / three.js) */
const BOT_FILES = ['../src/ai/MobaBrain.js', '../src/ai/mobaNav.js', '../src/ai/navigation.js'];   // [C141] + navigation

async function forbiddenScan(files) {
  for (const file of files) {
    const src = await (await fetch(file)).text();
    const m = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '').match(FORBIDDEN);
    check(!m, `${file.slice(3)} uses no forbidden API`, m ? `found "${m[0]}"` : '');
  }
}

main().catch((err) => { console.error(err); log(`<span class="bad">ERROR</span> ${err?.stack || err}`); });
