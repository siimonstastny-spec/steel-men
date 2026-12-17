// STEEL MEN: Crew - headless checks of the Steelfront UI (block C127): the minimap's team vision (src/view/steelfrontVision.js:
// an enemy behind a jungle wall is not seen, in the open within sight it is, near an own wave tank it is, far away not;
// structures known once seen, destroyed ones known at once), the simulation's round counters (src/sim/steelfront.js stats:
// kills, deaths, structures, tanks, monsters, bosses, money earned, EV.MONEY.u = kill kind + 1), the HUD formats
// (reward reasons, the boss clock, the end board's rows) and that every new i18n key exists in cs and en.
// Plus a timing line: the vision's rays on steelfront1 with waves running (ms per step, rays per step).
// Open dev/steelfront-ui-test.html through the local server (port 8090). Output: ALL OK or the list of failures.
import { ArenaSim } from '../src/sim/ArenaSim.js';
import { resolveMatch } from '../src/sim/match.js';
import { EV } from '../src/sim/events.js';
import { WEAPON_KIND, TEAM } from '../src/sim/world.js';
import { groundAt } from '../src/sim/barriers.js';
import { castSegment, createHit } from '../src/sim/raycast.js';
import { REINF } from '../src/sim/reinforce.js';
import { KILL, MONEY_REASON, SF_STAT_KEYS, awardKill, hitStructure, steelfrontStats } from '../src/sim/steelfront.js';
import { placeWaveUnit } from '../src/sim/vehicles.js';
import { steelfrontKit } from '../src/net/matchSetup.js';
import { loadLoadoutData } from '../src/loadout/data.js';
import { ARENA_RULES, STEELFRONT_MINIMAP, STEELFRONT_FOG } from '../src/config.js';
import { SteelfrontVision, SteelfrontFog, visionOf, steelfrontFogOf } from '../src/view/steelfrontVision.js';
import { rewardReasonKey, clockText } from '../src/view/HudSteelfront.js';
import { steelfrontRows } from '../src/ui/SteelfrontResult.js';
import cs from '../src/i18n/cs.js';
import en from '../src/i18n/en.js';

const MODE = 'steelfront';
const SEED = 'steelfront-ui-test';
const WALL_SIDE = 15;          // m: observer / target on each side of a jungle wall box
const WALL_MIN_LEN = 30;       // m: a wall box at least this long (the ray crosses it in its middle)
const OPEN_SHIFT = 40;         // m: the open-ground target this far from the observer along the lane
const PERF_SECONDS = 90;       // game time of the timing run (waves on the lanes)
const PERF_FRAMES = 300;       // vision steps timed
const FORBIDDEN_VIEW = /\bdocument\b|\bwindow\b|from\s+['"]three['"]|Math\.random/;

// every i18n key the C127 code asks for (the coordinator adds them to src/i18n/cs.js + en.js - until then this FAILs)
const KEYS = [
  'sf.hud.rewardWhy', 'sf.hud.why.mech', 'sf.hud.why.nearby', 'sf.hud.why.tower', 'sf.hud.why.generator', 'sf.hud.why.unit',
  'sf.hud.why.camp', 'sf.hud.why.boss', 'sf.hud.exposed', 'sf.hud.teamOwn', 'sf.hud.teamEnemy', 'sf.hud.ownTowerDown',
  'sf.hud.enemyTowerDown', 'sf.hud.ownGeneratorDown', 'sf.hud.enemyGeneratorDown', 'sf.hud.bossKilled', 'sf.hud.bossDied',
  'sf.hud.boss', 'sf.hud.bossUp', 'sf.hud.bossUnknown', 'sf.hud.destroyed', 'sf.hud.destroyedBy',
  'sf.shop.recMark', 'sf.shop.recommend', 'sf.shop.cmp.hp', 'sf.shop.cmp.dps', 'sf.shop.cmp.range', 'sf.shop.cmp.mass',
  'sf.shop.cmp.capacity', 'sf.shop.keys', 'sf.shop.keysTouch',
  'sf.over.won', 'sf.over.lost', 'sf.over.draw', 'sf.over.winner', 'sf.over.noWinner', 'sf.over.time', 'sf.over.col.kills',
  'sf.over.col.deaths', 'sf.over.col.structures', 'sf.over.col.units', 'sf.over.col.monsters', 'sf.over.col.earned',
  'sf.over.monstersBosses', 'sf.over.hostOnly',
  // older keys the C127 code reads too
  'sf.hud.reward', 'sf.hud.locked', 'sf.hud.money', 'sf.shop.tier', 'sf.shop.basic', 'net.over.pilot', 'net.over.waitHost',
];

const out = document.getElementById('out');
const lines = [];
let failures = 0;
const log = (s) => { lines.push(s); out.innerHTML = lines.join('\n'); };
const check = (ok, label, detail = '') => {
  if (!ok) failures++;
  log(`<span class="${ok ? 'ok' : 'bad'}">${ok ? 'OK  ' : 'FAIL'}</span> ${label}${detail ? ` - ${detail}` : ''}`);
};

const data = { balance: null, sf: null, arena: null, modeArena: null, catalog: null };

function makeSim({ arena = data.arena, waves = false, kit = false, over = {} } = {}) {
  let balance = structuredClone(data.balance);
  Object.assign(balance.modes[MODE], over);
  balance.steelfront = structuredClone(data.sf);
  if (!waves) balance.steelfront.waves.firstDelay = 1e6;
  const o = {};
  if (kit && data.catalog) {
    const k = steelfrontKit(balance, data.catalog);
    balance = k.balance;
    o.teamMechs = k.teamMechs;
  }
  const match = resolveMatch(balance, MODE, o);
  return new ArenaSim({ balance, arena, match, rules: ARENA_RULES, seed: SEED });
}
const ticks = (sim, s) => Math.round(s * sim.hz);
function runUntil(sim, pred, max) {
  for (let i = 0; i <= max; i++) { if (pred(sim)) return i; sim.step(); }
  return max + 1;
}
const ready = (sim) => runUntil(sim, (s) => s.mechs.every((m, i) => s.reinforce.state[i] === REINF.ACTIVE && m.alive), ticks(sim, 60));
function place(m, x, z) { m.x = m.prevX = x; m.z = m.prevZ = z; }
const teamMechs = (sim, t) => sim.mechs.map((m, i) => i).filter((i) => sim.mechs[i].team === t);
const byId = (sim, id) => sim.steelfront.list.findIndex((s) => s.id === id);
function eventsOf(sim, type) {
  const res = [];
  for (let k = 0; k < sim.events.count; k++) { const e = sim.events.at ? sim.events.at(k) : sim.events.list[k]; if (e.type === type) res.push(e); }
  return res;
}

// ---------------------------------------------------------------------------------------------------------------- counters

function counterChecks() {
  const sim = makeSim({ over: { startDelay: 0 } });
  ready(sim);
  const st = steelfrontStats(sim);
  check(!!st && SF_STAT_KEYS.every((k) => st[k] && st[k].length === sim.mechs.length && st[k].every((v) => v === 0)),
    'counters exist per mech and start at 0', SF_STAT_KEYS.join(', '));
  const [k, n] = teamMechs(sim, 0);
  const [v, w] = teamMechs(sim, 1);
  place(sim.mechs[k], -100, -20); place(sim.mechs[n], -100, -40); place(sim.mechs[v], -90, -20);
  const e0 = st.earned[k];
  awardKill(sim, KILL.MECH, 1, k, -90, -20, v);
  const money = eventsOf(sim, EV.MONEY).filter((e) => e.a === k);
  check(st.kills[k] === 1 && st.kills[n] === 0 && st.earned[k] - e0 === data.sf.money.mechKill,
    'mech kill: the killer +1 kill, earned = the kill money', `kills ${st.kills[k]}, earned +${st.earned[k] - e0}`);
  check(money.length > 0 && money.every((e) => e.u === KILL.MECH + 1 && e.b === MONEY_REASON.KILL), 'EV.MONEY.u = KILL.MECH + 1 (HUD reason)',
    money.map((e) => `u ${e.u} b ${e.b}`).join('; '));
  awardKill(sim, KILL.MECH, 0, n, -100, -20, k);   // a team kill: no counter
  check(st.kills[n] === 0, 'a team kill counts nothing');
  awardKill(sim, KILL.UNIT, 1, k, -90, -20);
  awardKill(sim, KILL.MONSTER, -1, k, -90, -20, -1, 12, 4);
  awardKill(sim, KILL.BOSS, -1, k, -90, -20, 0, 400, 100);
  check(st.units[k] === 1 && st.monsters[k] === 1 && st.bosses[k] === 1, 'tank / camp monster / boss kills counted for the killer',
    `units ${st.units[k]}, monsters ${st.monsters[k]}, bosses ${st.bosses[k]}`);
  check(eventsOf(sim, EV.MONEY).some((e) => e.a === k && e.u === KILL.BOSS + 1 && e.b === MONEY_REASON.LAST_HIT),
    'boss money: EV.MONEY.u = KILL.BOSS + 1');
  // structure: the last damaging hit
  const tower = byId(sim, 'b_mid_t1');
  const e1 = st.earned[n];
  hitStructure(sim, tower, 1e9, n, 0, 3, 0);
  check(st.structures[n] === 1 && st.structures[k] === 0 && st.earned[n] - e1 === data.sf.money.towerTeam + data.sf.money.towerLastHit,
    'tower destroyed: the last hitter +1 structure, earned = team + last hit money', `structures ${st.structures[n]}`);
  // a death in the simulation (a shot into the torso, as dev/steelfront-test.js)
  const V = sim.mechs[w], K = sim.mechs[k];
  place(V, -90, 10);
  V.protect = 0;
  const y = V.def.aimY + groundAt(sim.world.arena, V.x, V.z);
  const vy = V.legYaw + V.twist, fx = -Math.sin(vy), fz = -Math.cos(vy);
  sim.projectiles.spawn(V.x + fx * 6, y, V.z + fz * 6, -fx * 200, 0, -fz * 200, 1, K.team, k, 1e9, WEAPON_KIND.projectile);
  const kills0 = st.kills[k];
  runUntil(sim, () => !V.alive, ticks(sim, 1));
  sim.step();
  check(!V.alive && st.deaths[w] === 1 && st.kills[k] === kills0 + 1, 'a kill in the simulation: victim +1 death, killer +1 kill',
    `deaths ${st.deaths[w]}, kills ${st.kills[k]}`);
  // hash, reset
  const h = sim.stateHash();
  st.units[k]++;
  const h2 = sim.stateHash();
  st.units[k]--;
  check(h2 !== h && sim.stateHash() === h, 'the counters are part of the state hash');
  sim.reset();
  check(SF_STAT_KEYS.every((key) => st[key].every((x) => x === 0)), 'a new round zeroes every counter');
  // end board rows: live vs. a network client (counters not mirrored)
  awardKill(sim, KILL.MECH, 1, k, 0, 0, v);
  const live = steelfrontRows(sim, null, true), net = steelfrontRows(sim, null, false);
  check(live[k].kills === 1 && live[k].earned > 0 && net[k].deaths === null && net[k].earned === null,
    'end board rows: live counters; a client row shows "–" (null) for what is host-only');
}

// ---------------------------------------------------------------------------------------------------------------- vision

/** A long jungle wall box (slot of a jungle group) of steelfront1, along z (d >= WALL_MIN_LEN) */
function jungleWall(arena) {
  return (arena.slots ?? []).find((s) => typeof s.group === 'string' && s.group.startsWith('jungle') && s.role === 'wall'
    && s.d >= WALL_MIN_LEN && s.w < s.d);
}

function visionChecks() {
  const sim = makeSim({ arena: data.modeArena, over: { startDelay: 0 } });
  ready(sim);
  const own = 0;
  const me = teamMechs(sim, own)[0];
  const foe = teamMechs(sim, 1)[0];
  // only two mechs and no own structure look: the others die / fall for the test (the sim is thrown away)
  for (let i = 0; i < sim.mechs.length; i++) if (i !== me && i !== foe) sim.mechs[i].alive = false;
  for (const s of sim.steelfront.list) if (s.team === own) s.alive = false;
  const vis = new SteelfrontVision(sim, own, STEELFRONT_MINIMAP);
  const wall = jungleWall(data.modeArena);
  check(!!wall, 'steelfront1 has a long jungle wall box', wall ? `${wall.group} at (${wall.x}, ${wall.z})` : '');
  if (!wall) return;
  const M = sim.mechs[me], F = sim.mechs[foe];
  const look = () => { vis.cursor = 0; vis.step(1e6); return vis.mechVisible(foe); };
  const h = createHit();
  const blocked = (a, b) => castSegment(sim, a.x, groundAt(sim.world.arena, a.x, a.z) + a.def.aimY, a.z,
    b.x, groundAt(sim.world.arena, b.x, b.z) + b.def.aimY, b.z, TEAM.NONE, h);
  // behind the wall
  place(M, wall.x - WALL_SIDE, wall.z);
  place(F, wall.x + WALL_SIDE, wall.z);
  check(blocked(M, F), 'precondition: the wall blocks the ray between the two spots');
  check(!look(), 'an enemy mech behind a jungle wall (30 m away) is not seen');
  // the same spot from the open side: both west of the wall
  place(F, wall.x - WALL_SIDE, wall.z + OPEN_SHIFT);
  const free = !blocked(M, F);
  check(free, 'precondition: open ground between the observer and the second spot', `(${F.x.toFixed(0)}, ${F.z.toFixed(0)})`);
  if (free) check(look(), 'an enemy mech in the open within sight is seen');
  // far away
  place(F, wall.x - WALL_SIDE, wall.z + STEELFRONT_MINIMAP.sight.mech + OPEN_SHIFT);
  check(!look(), 'an enemy beyond every own observer\'s sight is not seen');
  // own wave tank: an enemy near it is seen (no own mech near); with a free ray in its sight too
  M.alive = false;   // the own mech gone
  // placeWaveUnit takes the role INDEX (waves.roles), not its name (QA C127 round 2: the name gave no slot)
  const light = sim.vehicles?.waves ? sim.vehicles.waves.roles.indexOf('light') : -1;
  const tank = light >= 0 ? placeWaveUnit(sim, own, light, 0, F.x, F.z - (STEELFRONT_MINIMAP.closeSight - 1)) : null;
  check(!!tank, 'a wave tank of the own team placed');
  if (tank) {
    check(look(), 'an enemy within closeSight of an own wave tank is seen');
    // in the open within the tank's sight (the spot west of the wall checked free from the mech's spot above)
    place(F, wall.x - WALL_SIDE, wall.z + OPEN_SHIFT);
    tank.x = tank.prevX = wall.x - WALL_SIDE; tank.z = tank.prevZ = wall.z;
    tank.y = tank.prevY = groundAt(sim.world.arena, tank.x, tank.z);
    if (free) check(look(), 'an enemy in the open within an own wave tank\'s sight is seen (a ray)');
    place(F, wall.x + WALL_SIDE, wall.z);
    check(!look(), 'an enemy behind the wall is not seen by the own wave tank either');
  }
  // structures: an enemy structure seen once stays known; a destroyed one is known destroyed
  const vis2 = new SteelfrontVision(sim, own, STEELFRONT_MINIMAP);
  const k = sim.steelfront.list.findIndex((s) => s.team === 1 && s.kind === 0);
  check(k >= 0 && !vis2.structureKnown(k), 'an enemy tower is unknown at the start');
  const s = sim.steelfront.list[k];
  if (tank) { tank.x = tank.prevX = s.x + STEELFRONT_MINIMAP.closeSight - 1; tank.z = tank.prevZ = s.z; }
  vis2.step(1e6);
  check(vis2.structureKnown(k) && vis2.structureVisible(k), 'an enemy tower next to an own tank: seen and known');
  if (tank) { tank.alive = false; }
  vis2.step(1e6);
  check(vis2.structureKnown(k) && !vis2.structureVisible(k) && vis2.structureKnownAlive(k), 'out of sight: still known (dim), last known standing');
  const k2 = sim.steelfront.list.findIndex((q, i) => i !== k && q.team === 1 && q.kind === 0);
  sim.steelfront.list[k2].alive = false;
  vis2.step(1e6);
  check(vis2.structureKnown(k2) && !vis2.structureKnownAlive(k2), 'a destroyed enemy structure is known destroyed at once');
  vis2.reset();
  check(!vis2.structureKnown(k), 'reset: enemy structures unknown again');
}

// ---------------------------------------------------------------------------------------------------------------- [C142] fog

/**
 * [C142] Fog of war of the 3D scene (SteelfrontFog): one vision shared with the minimap (registered per sim, stepped once
 * a frame), own mechs always drawn, an enemy drawn once seen, kept holdSeconds after it is lost, then faded out; a
 * respawn starts hidden.
 */
function fogChecks() {
  const sim = makeSim({ arena: data.modeArena, over: { startDelay: 0 } });
  ready(sim);
  const own = sim.player.team;
  const me = sim.playerIndex;
  const foe = teamMechs(sim, 1 - own)[0];
  const mate = teamMechs(sim, own).find((i) => i !== me);
  for (let i = 0; i < sim.mechs.length; i++) if (i !== me && i !== foe && i !== mate) sim.mechs[i].alive = false;
  for (const s of sim.steelfront.list) if (s.team === own) s.alive = false;
  // shared vision: the minimap's (player team) registers; the fog steps it only when nobody else did this frame
  const mm = new SteelfrontVision(sim, own, STEELFRONT_MINIMAP);
  check(visionOf(sim) === mm, 'fog: a vision of the player\'s team registers itself (one vision for minimap + 3D)');
  const fog = new SteelfrontFog(sim);
  const frame = (dt, minimap) => { if (minimap) mm.step(1e6); fog.update(dt, 1e6); };
  const n0 = mm.stepCount;
  frame(0, true); frame(0, true); frame(0, true);
  const withMap = mm.stepCount - n0;
  frame(0, false); frame(0, false);
  const without = mm.stepCount - n0 - withMap;
  check(withMap <= 4 && without === 2, 'fog: the rays are cast once per frame (minimap stepping: the fog skips; none: the fog steps)',
    `3 frames with the minimap: ${withMap} steps, 2 without: ${without}`);
  check(steelfrontFogOf(sim) === steelfrontFogOf(sim) && steelfrontFogOf({}) === null, 'fog: one per sim, none outside Steelfront');
  const M = sim.mechs[me], F = sim.mechs[foe];
  check(fog.mechShown(me) && (mate === undefined || fog.mechShown(mate)), 'fog: own mechs always drawn');
  // seen: within closeSight of the own mech (no ray needed)
  const gx = M.x, gz = M.z;
  place(F, gx + STEELFRONT_MINIMAP.closeSight - 2, gz);
  frame(1 / 30, false);
  check(fog.mechShown(foe) && fog.mechAlpha(foe) > 0, 'fog: an enemy within sight is drawn at once', `alpha ${fog.mechAlpha(foe).toFixed(2)}`);
  for (let f = 0; f < 30; f++) frame(1 / 30, false);
  check(fog.mechAlpha(foe) === 1, 'fog: its bar alpha faded in to 1');
  // lost: far beyond every sight - still drawn during the hold, hidden after hold + fade out
  place(F, gx + STEELFRONT_MINIMAP.sight.mech * 3, gz);
  frame(1 / 30, false);
  check(!mm.mechVisible(foe) && fog.mechShown(foe), 'fog: just lost - still drawn (hold, no flicker at the edge)');
  const T = STEELFRONT_FOG.holdSeconds + STEELFRONT_FOG.fadeOutSeconds;
  for (let f = 0; f < Math.ceil(T * 30) + 2; f++) frame(1 / 30, false);
  check(!fog.mechShown(foe), 'fog: hidden after holdSeconds + fadeOutSeconds', `${T.toFixed(2)} s`);
  // seen again, then dies: the wreck stays drawn; a respawn starts hidden
  place(F, gx + STEELFRONT_MINIMAP.closeSight - 2, gz);
  frame(1 / 30, false);
  F.alive = false;
  for (let f = 0; f < 60; f++) frame(1 / 30, false);
  check(fog.mechShown(foe), 'fog: a mech seen dying stays drawn as a wreck');
  // [C142 round 2] respawned, riding the lift (alive, arriving) next to the own mech: hidden at once, not its death alpha
  const arriving0 = F.arriving;
  F.alive = true;
  F.arriving = 1;
  frame(1 / 30, false);
  check(!fog.mechShown(foe), 'fog: a respawned enemy riding the lift is hidden (review C142-2)');
  F.arriving = arriving0;
  place(F, gx + STEELFRONT_MINIMAP.sight.mech * 3, gz);
  F.alive = true;
  frame(1 / 30, false);
  check(!fog.mechShown(foe), 'fog: a respawn out of sight starts hidden');
  fog.reset();
  check(!fog.mechShown(foe) && fog.mechShown(me), 'fog: reset - enemies hidden, own drawn');
}

// ---------------------------------------------------------------------------------------------------------------- formats

function formatChecks() {
  check(rewardReasonKey(MONEY_REASON.KILL, KILL.MECH + 1) === 'sf.hud.why.mech' && rewardReasonKey(MONEY_REASON.NEARBY, KILL.UNIT + 1) === 'sf.hud.why.nearby'
    && rewardReasonKey(MONEY_REASON.TEAM, KILL.TOWER + 1) === 'sf.hud.why.tower' && rewardReasonKey(MONEY_REASON.LAST_HIT, KILL.GENERATOR + 1) === 'sf.hud.why.generator'
    && rewardReasonKey(MONEY_REASON.KILL, KILL.UNIT + 1) === 'sf.hud.why.unit' && rewardReasonKey(MONEY_REASON.KILL, KILL.MONSTER + 1) === 'sf.hud.why.camp'
    && rewardReasonKey(MONEY_REASON.TEAM, KILL.BOSS + 1) === 'sf.hud.why.boss' && rewardReasonKey(MONEY_REASON.KILL, 0) === null
    && rewardReasonKey(MONEY_REASON.ASSIST, KILL.MECH + 1) === 'sf.hud.why.assist',   // [C148]
  'reward reasons: kill / near / tower / generator / tank / camp / boss, unknown = none');
  check(clockText(75) === '1:15' && clockText(0.2) === '0:01' && clockText(600) === '10:00', 'boss clock m:ss (whole seconds up)',
    `${clockText(75)} ${clockText(0.2)} ${clockText(600)}`);
  const missingCs = KEYS.filter((k) => typeof cs[k] !== 'string');
  const missingEn = KEYS.filter((k) => typeof en[k] !== 'string');
  check(missingCs.length === 0, 'every C127 i18n key exists in cs (coordinator adds them: docs/notes/c127-steelfront-ui.md)', missingCs.join(', '));
  check(missingEn.length === 0, 'every C127 i18n key exists in en', missingEn.join(', '));
}

async function forbiddenChecks() {
  const src = await (await fetch('../src/view/steelfrontVision.js')).text();
  const m = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '').match(FORBIDDEN_VIEW);
  check(!m, 'src/view/steelfrontVision.js: no DOM / three / Math.random (runs headless)', m ? `found "${m[0]}"` : '');
}

// ---------------------------------------------------------------------------------------------------------------- timing

function perfCheck() {
  const sim = makeSim({ arena: data.modeArena, waves: true, kit: true, over: { startDelay: 0 } });
  for (let i = 0; i < ticks(sim, PERF_SECONDS); i++) sim.step();
  const vis = new SteelfrontVision(sim, 0, STEELFRONT_MINIMAP);
  const units = sim.vehicles?.list.filter((v) => v.alive && !v.offstage).length ?? 0;
  for (const [density, d] of Object.entries(STEELFRONT_MINIMAP.byDensity)) {
    vis.raysTotal = 0;
    const t0 = performance.now();
    for (let f = 0; f < PERF_FRAMES; f++) vis.step(d.rays);
    const ms = (performance.now() - t0) / PERF_FRAMES;
    log(`vision ${density}: ${ms.toFixed(3)} ms / frame, ${(vis.raysTotal / PERF_FRAMES).toFixed(1)} rays / frame (budget ${d.rays}), `
      + `${vis.count} enemy targets, ${units} tanks alive after ${PERF_SECONDS} s`);
    check(vis.raysTotal / PERF_FRAMES <= d.rays + STEELFRONT_MINIMAP.maxRaysPerTarget, `vision ${density}: rays per frame within the budget`);
  }
}

async function main() {
  const load = async (p) => (await fetch(p)).json();
  data.balance = await load('../data/balance.json');
  data.sf = await load('../data/steelfront.json');
  data.arena = await load('../data/arenas/steelfront_test.json');
  data.modeArena = await load(`../data/arenas/${data.balance.modes[MODE].arena}.json`);
  try { data.catalog = (await loadLoadoutData()).catalog; } catch (e) { log(`workshop data not loaded: ${e?.message ?? e}`); }
  counterChecks();
  visionChecks();
  fogChecks();   // [C142]
  formatChecks();
  await forbiddenChecks();
  perfCheck();
  log(`\n<b class="${failures ? 'bad' : 'ok'}">${failures ? `${failures} FAILED` : 'ALL OK'}</b>`);
}

main().catch((err) => { console.error(err); log(`<span class="bad">ERROR</span> ${err?.stack || err}`); });
