/**
 * [C124] Steelfront debug overview: the simulation headless (no three.js), the tank waves along the lanes drawn top-down.
 * "waves only": no bot brains - the mechs stay in their bunkers, only tanks and towers fight: when do tower 1 / tower 2 /
 * the generator / the main building of each lane fall (time and wave number)? This is the pace the user's rule "the waves
 * alone take tower 1 down in 10-15 waves" is about (steelfront.json structures.*.unitDamageShare).
 * "waves + bots": every mech a bot on the start kit (needs the workshop catalog) - the match time with waves.
 * World x -> canvas x, world z -> canvas y. Dev page: performance.now / setTimeout are fine here (never in src/sim).
 */
import { ArenaSim } from '../src/sim/ArenaSim.js';
import { resolveMatch } from '../src/sim/match.js';
import { createBrain } from '../src/ai/MechBrain.js';
import { ARENA_RULES } from '../src/config.js';
import { EV } from '../src/sim/events.js';
import { SF_KIND } from '../src/sim/steelfrontWorld.js';
import { steelfrontKit } from '../src/net/matchSetup.js';
import { loadLoadoutData } from '../src/loadout/data.js';

const MODE = 'steelfront';
const VIEW = Object.freeze({
  margin: 12,
  ticksPerSlice: 600,        // sim ticks per setTimeout slice (UI stays responsive)
  drawEverySlices: 1,
  teamColors: ['#4fc3f7', '#ff8a65'],
  dead: '#555',
  lane: 'rgba(255,255,255,0.12)',
  obstacle: '#4a4f55',
  heavyPx: 4, lightPx: 2.5, mechPx: 4,
});

const $ = (id) => document.getElementById(id);
const canvas = $('map');
const ctx = canvas.getContext('2d');
const data = { balance: null, sf: null, arena: null, catalog: null };
let sim = null;
let running = false;
let logLines = [];
let falls = [];

const log = (s) => { logLines.push(s); $('log').textContent = logLines.join('\n'); };

function makeSim(kind, seed) {
  let balance = structuredClone(data.balance);
  balance.steelfront = structuredClone(data.sf);
  const o = {};
  const bots = kind === 'bots';
  if (bots && data.catalog) {
    const k = steelfrontKit(balance, data.catalog);
    balance = k.balance;
    o.teamMechs = k.teamMechs;
  }
  const match = resolveMatch(balance, MODE, o);
  return new ArenaSim({ balance, arena: data.arena, match, rules: ARENA_RULES, seed, createBrain: bots ? createBrain : null, autoPlayer: bots });
}

const tierOf = (s) => (s.kind === SF_KIND.TOWER ? (/_t(\d+)$/.exec(s.id)?.[1] ?? '?') : '');
const kindName = (s) => (s.kind === SF_KIND.TOWER ? `tower ${tierOf(s)}` : s.kind === SF_KIND.GENERATOR ? 'generator' : 'core');

function onEvents() {
  const ev = sim.events;
  for (let k = 0; k < ev.count; k++) {
    const e = ev.at ? ev.at(k) : ev.list[k];
    if (e.type === EV.SF_DESTROYED) {
      const s = sim.steelfront.list[e.a];
      const lane = s.lane >= 0 ? sim.world.steelfront.lanes[s.lane].id : '-';
      const W = sim.vehicles.waves;
      const line = `${(sim.tick / sim.hz).toFixed(0).padStart(5)} s  wave ${String(W.count).padStart(3)}  team ${s.team}  ${lane.padEnd(4)} ${kindName(s)}`
        + `  (${s.lastHitBy >= 0 ? `mech ${s.lastHitBy}` : 'tank / tower'})`;
      falls.push(line);
      log(line);
    }
  }
}

function info(ms) {
  const W = sim.vehicles.waves;
  const alive = [0, 0];
  for (const v of sim.vehicles.list) if (v.alive) alive[v.team]++;
  const standing = [0, 0];
  for (const s of sim.steelfront.list) if (s.alive) standing[s.team]++;
  $('info').textContent = [
    `t ${(sim.tick / sim.hz).toFixed(0)} s   wave ${W.count}   next in ${Math.max(0, W.timer).toFixed(1)} s   (interval ${W.interval} s, first ${W.firstDelay} s)`,
    `tanks alive  A ${alive[0]}  B ${alive[1]}   (cap ${W.maxAlive} per team)`,
    `structures standing  A ${standing[0]}  B ${standing[1]}`,
    `winner ${sim.winnerTeam >= 0 ? `team ${sim.winnerTeam}` : '-'}   sim ${ms.toFixed(1)} ms per slice`,
  ].join('\n');
}

function draw() {
  const size = data.arena.size || 360;
  const px = (canvas.width - 2 * VIEW.margin) / size;
  const X = (x) => VIEW.margin + (x + size / 2) * px;
  const Z = (z) => VIEW.margin + (z + size / 2) * px;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.strokeStyle = VIEW.lane;
  ctx.lineWidth = 8;
  for (const l of sim.world.steelfront.lanes) {
    ctx.beginPath();
    l.points.forEach((p, i) => (i ? ctx.lineTo(X(p.x), Z(p.z)) : ctx.moveTo(X(p.x), Z(p.z))));
    ctx.stroke();
  }
  ctx.fillStyle = VIEW.obstacle;
  for (const o of sim.world.arena.obstacles) {
    if (o.sf !== undefined) continue;
    ctx.fillRect(X(o.minX), Z(o.minZ), (o.maxX - o.minX) * px, (o.maxZ - o.minZ) * px);
  }
  for (const s of sim.steelfront.list) {
    ctx.fillStyle = s.alive ? VIEW.teamColors[s.team] : VIEW.dead;
    const w = s.type.w * px, d = s.type.d * px;
    ctx.fillRect(X(s.x) - w / 2, Z(s.z) - d / 2, w, d);
    if (s.alive) {
      ctx.fillStyle = '#000';
      ctx.fillRect(X(s.x) - w / 2, Z(s.z) + d / 2 + 1, w, 2);
      ctx.fillStyle = '#c5e1a5';
      ctx.fillRect(X(s.x) - w / 2, Z(s.z) + d / 2 + 1, w * (s.hp / s.maxHp), 2);
    }
  }
  const heavy = sim.vehicles.waves.roles.indexOf('heavy');
  for (const v of sim.vehicles.list) {
    if (!v.alive) continue;
    ctx.fillStyle = VIEW.teamColors[v.team];
    const r = v.role === heavy ? VIEW.heavyPx : VIEW.lightPx;
    ctx.fillRect(X(v.x) - r, Z(v.z) - r, 2 * r, 2 * r);
  }
  for (const m of sim.mechs) {
    if (!m.alive) continue;
    ctx.strokeStyle = VIEW.teamColors[m.team];
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(X(m.x), Z(m.z), VIEW.mechPx, 0, Math.PI * 2);
    ctx.stroke();
  }
}

function slice(endTick) {
  if (!running) return;
  const t0 = performance.now();
  for (let i = 0; i < VIEW.ticksPerSlice && sim.tick < endTick && sim.winnerTeam < 0; i++) {
    sim.step();
    onEvents();
  }
  const ms = performance.now() - t0;
  info(ms);
  if ($('draw').checked) draw();
  if (sim.tick >= endTick || sim.winnerTeam >= 0) {
    running = false;
    log(`-- end at ${(sim.tick / sim.hz).toFixed(0)} s, wave ${sim.vehicles.waves.count}, winner ${sim.winnerTeam >= 0 ? sim.winnerTeam : '-'}`);
    summary();
    return;
  }
  setTimeout(() => slice(endTick), 0);
}

/** The first tower 1 of each team: at which wave (the user's 10-15 waves) */
function summary() {
  const first = [null, null];
  for (const line of falls) {
    const m = /wave\s+(\d+)\s+team (\d)\s+\S+\s+tower 1/.exec(line);
    if (m && first[+m[2]] === null) first[+m[2]] = +m[1];
  }
  log(`first tower 1 down: team A at wave ${first[0] ?? '-'}, team B at wave ${first[1] ?? '-'} (wanted 10-15 with waves only)`);
}

function start() {
  const kind = $('kind').value;
  if (kind === 'bots' && !data.catalog) log('workshop catalog not loaded: bots play their default mechs');
  sim = makeSim(kind, $('seed').value || 'steelfront-sim');
  logLines = [];
  falls = [];
  log(`run ${kind}, seed ${$('seed').value}`);
  running = true;
  const minutes = Number($('minutes').value) > 0 ? Number($('minutes').value) : 40;
  slice(Math.round(minutes * 60 * sim.hz));
}

async function main() {
  const load = async (p) => (await fetch(p)).json();
  data.balance = await load('../data/balance.json');
  data.sf = await load('../data/steelfront.json');
  const arenaId = data.balance.modes[MODE].arena ?? 'steelfront_test';
  data.arena = await load(`../data/arenas/${arenaId}.json`);
  try { data.catalog = (await loadLoadoutData()).catalog; } catch (e) { log(`workshop data not loaded: ${e?.message ?? e}`); }
  $('start').addEventListener('click', start);
  $('stop').addEventListener('click', () => { running = false; });
  $('info').textContent = 'press run';
  window.steelMenCrew = { ...(window.steelMenCrew ?? {}), get steelfrontSim() { return sim; } };
}

main().catch((err) => { console.error(err); $('info').textContent = `ERROR ${err?.stack || err}`; });
