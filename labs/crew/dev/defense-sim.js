/**
 * Defense mode debug page (block C24): the simulation without three.js, drawn top-down in a 2D canvas.
 * All mechs are bots (autoPlayer); speed x1 / x4 / x16, pause, 1-4 mechs, seed, restart, flow field arrows.
 * World x -> canvas x, world z -> canvas y (north = -z up); yaw 0 faces -z, forward = (-sin yaw, -cos yaw).
 * Dev page: performance.now / requestAnimationFrame are fine here (never in src/sim).
 * C36: the arena is the mode's default (balance.modes.defense.arena: forefield); ?arena=<id> loads another one of
 * data/arenas (e.g. ?arena=defense = the old ring arena). Guard posts of the arena are drawn as squares.
 */
import { ArenaSim, RESULT } from '../src/sim/ArenaSim.js';
import { resolveMatch } from '../src/sim/match.js';
import { createBrain } from '../src/ai/MechBrain.js';
import { ARENA_RULES } from '../src/config.js';
import { EV } from '../src/sim/events.js';
import { MONSTER_STATE } from '../src/sim/monsters.js';
import { respawnLeft, portalOpen, DEFENSE_PHASE } from '../src/sim/defense.js';

const VIEW = Object.freeze({
  margin: 12,              // px around the arena
  maxStepsPerFrame: 64,    // safety cap at x16 on a slow machine
  logLines: 80,
  flowEvery: 2,            // draw a flow arrow on every n-th cell
  mechColors: ['#4fc3f7', '#81c784', '#ffb74d', '#ba68c8'],
  windup: '#ffeb3b', attack: '#ff3b30', boss: '#ff1744', dying: '#666',
  obstacle: '#4a4f55', coreBox: '#b0bec5', portal: '#7c4dff', portalClosed: '#3a3550', flow: 'rgba(255,255,255,0.18)',
  projectileMech: '#fff59d', projectileMonster: '#76ff03',
  post: '#26c6da', postSize: 3,   // C36 guard posts (px half size)
  usAvgShare: 0.05,        // exponential average of the tick cost
});
const ARENA_ID_RE = /^[a-z0-9_-]+$/;   // ?arena= ids (files of data/arenas)

const canvas = document.getElementById('map');
const ctx = canvas.getContext('2d');
const infoEl = document.getElementById('info');
const logEl = document.getElementById('log');
const mechsEl = document.getElementById('mechs');
const seedEl = document.getElementById('seed');
const flowEl = document.getElementById('flow');

const data = { balance: null, defense: null, arena: null };
let sim = null;
let speed = 1;
let acc = 0;
let lastTime = 0;
let usAvg = 0;
let usMax = 0;
const log = [];

const seedValue = () => {
  const s = seedEl.value.trim();
  return /^\d+$/.test(s) ? Number(s) : (s || 'defense');
};

function restart() {
  const n = Number(mechsEl.value) || 4;
  const balance = { ...data.balance, defense: data.defense };
  sim = new ArenaSim({ balance, arena: data.arena, match: resolveMatch(balance, 'defense', { allies: n - 1 }),
    rules: ARENA_RULES, seed: seedValue(), createBrain, autoPlayer: true });
  acc = 0; usAvg = 0; usMax = 0;
  log.length = 0;
  addLog(`restart: ${n} mech(s), seed ${seedEl.value}`);
}

function addLog(text) {
  log.push(`${sim ? (sim.tick * sim.dt).toFixed(1).padStart(7) : '      0'}s  ${text}`);
  if (log.length > VIEW.logLines) log.shift();
}

const typeName = (i) => sim.world.defense.types[i]?.id ?? `#${i}`;

function readEvents() {
  const ev = sim.events;
  for (let i = 0; i < ev.count; i++) {
    const e = ev.list[i];
    switch (e.type) {
      case EV.WAVE_START: addLog(`WAVE ${e.a} start: ${e.b} monsters, ${e.c} boss(es)`); break;
      case EV.WAVE_CLEARED: addLog(`wave ${e.a} cleared, break ${e.c.toFixed(0)} s`); break;
      case EV.BOSS_SPAWN: addLog(`BOSS ${typeName(e.b)} (wave ${e.c})`); break;
      case EV.MONSTER_KILLED: if (e.v) addLog(`boss ${typeName(e.b)} killed by mech ${e.d}`); break;
      case EV.MECH_DESTROYED: addLog(`mech ${e.a} destroyed`); break;
      case EV.MECH_RESPAWN: addLog(`mech ${e.a} respawned`); break;
      case EV.CORE_DESTROYED: addLog(`BUILDING DESTROYED at wave ${e.a}`); break;
      case EV.PORTAL_OPEN: addLog(`portal ${e.a} opens for wave ${e.c} (${e.b} open)`); break;
      default: break;
    }
  }
}

function stepOnce() {
  const t0 = performance.now();
  sim.step(null);   // null: mech 0's brain drives it too (a command would override the brain)
  const us = (performance.now() - t0) * 1000;
  usAvg += (us - usAvg) * VIEW.usAvgShare;
  if (us > usMax) usMax = us;
  readEvents();
}

function frame(now) {
  const dtReal = lastTime ? Math.min(0.25, (now - lastTime) / 1000) : 0;
  lastTime = now;
  if (sim && speed > 0 && sim.result === RESULT.NONE) {
    acc += dtReal * speed;
    let n = 0;
    while (acc >= sim.dt && n < VIEW.maxStepsPerFrame) { stepOnce(); acc -= sim.dt; n++; }
    if (n >= VIEW.maxStepsPerFrame) acc = 0;
  }
  if (sim) { draw(); info(); }
  requestAnimationFrame(frame);
}

// ---------------------------------------------------------------------------------------------------- drawing

let scale = 1;
let half = 1;
const px = (x) => VIEW.margin + (x + half) * scale;
const py = (z) => VIEW.margin + (z + half) * scale;

function draw() {
  const w = sim.world;
  half = w.arena.half;
  scale = (canvas.width - VIEW.margin * 2) / (half * 2);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.strokeStyle = '#777';
  ctx.strokeRect(px(-half), py(-half), half * 2 * scale, half * 2 * scale);

  if (flowEl.checked) drawFlow(w.defense.flow);

  for (const o of w.arena.obstacles) {   // the building is the last obstacle (o.core)
    if (o.core) continue;
    ctx.fillStyle = VIEW.obstacle;
    ctx.fillRect(px(o.minX), py(o.minZ), (o.maxX - o.minX) * scale, (o.maxZ - o.minZ) * scale);
  }
  drawCore();
  ctx.strokeStyle = VIEW.post;   // C36 guard posts
  for (const g of w.defense.guardPosts ?? []) {
    ctx.strokeRect(px(g.x) - VIEW.postSize, py(g.z) - VIEW.postSize, VIEW.postSize * 2, VIEW.postSize * 2);
  }

  ctx.lineWidth = 2;
  w.defense.portals.forEach((p, i) => {   // closed portals dim (gradual opening, data waves.portals)
    ctx.strokeStyle = portalOpen(sim, i) ? VIEW.portal : VIEW.portalClosed;
    ctx.beginPath(); ctx.arc(px(p.x), py(p.z), p.radius * scale, 0, Math.PI * 2); ctx.stroke();
  });
  ctx.lineWidth = 1;

  drawMonsters();
  drawProjectiles();
  drawMechs();
}

function drawFlow(f) {
  ctx.strokeStyle = VIEW.flow;
  ctx.beginPath();
  const step = VIEW.flowEvery;
  for (let r = 0; r < f.cols; r += step) {
    for (let c = 0; c < f.cols; c += step) {
      const i = r * f.cols + c;
      if (f.blocked[i]) continue;
      const x = f.origin + (c + 0.5) * f.cell;
      const z = f.origin + (r + 0.5) * f.cell;
      const l = f.cell * 0.8;
      ctx.moveTo(px(x), py(z));
      ctx.lineTo(px(x + f.dirX[i] * l), py(z + f.dirZ[i] * l));
    }
  }
  ctx.stroke();
}

function drawCore() {
  const c = sim.core;
  ctx.fillStyle = c.alive ? VIEW.coreBox : '#5d4037';
  ctx.fillRect(px(c.minX), py(c.minZ), (c.maxX - c.minX) * scale, (c.maxZ - c.minZ) * scale);
  const share = c.maxHp > 0 ? c.hp / c.maxHp : 0;
  const bw = (c.maxX - c.minX) * scale;
  ctx.fillStyle = '#222'; ctx.fillRect(px(c.minX), py(c.minZ) - 8, bw, 5);
  ctx.fillStyle = share > 0.5 ? '#66bb6a' : share > 0.25 ? '#ffca28' : '#ef5350';
  ctx.fillRect(px(c.minX), py(c.minZ) - 8, bw * share, 5);
}

function drawMonsters() {
  const types = sim.world.defense.types;
  const list = sim.monsters.list;
  for (let i = 0; i < list.length; i++) {
    const m = list[i];
    if (!m.active) continue;
    const x = px(m.x);
    const y = py(m.z);
    const r = Math.max(2, m.radius * scale);
    ctx.fillStyle = m.state === MONSTER_STATE.DYING ? VIEW.dying : (types[m.type].view?.color ?? '#e57373');
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
    // facing
    ctx.strokeStyle = '#000';
    ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x - Math.sin(m.yaw) * r * 1.4, y - Math.cos(m.yaw) * r * 1.4); ctx.stroke();
    if (m.state === MONSTER_STATE.WINDUP || m.state === MONSTER_STATE.ATTACK) {
      ctx.strokeStyle = m.state === MONSTER_STATE.WINDUP ? VIEW.windup : VIEW.attack;
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(x, y, r + 2, 0, Math.PI * 2); ctx.stroke();
      ctx.lineWidth = 1;
    }
    if (m.boss) {
      ctx.strokeStyle = VIEW.boss;
      ctx.lineWidth = 3;
      ctx.beginPath(); ctx.arc(x, y, r + 6, 0, Math.PI * 2); ctx.stroke();
      ctx.lineWidth = 1;
      ctx.fillStyle = '#222'; ctx.fillRect(x - 30, y - r - 16, 60, 5);
      ctx.fillStyle = VIEW.boss; ctx.fillRect(x - 30, y - r - 16, 60 * Math.max(0, m.hp / m.maxHp), 5);
    }
  }
}

function drawProjectiles() {
  const pr = sim.projectiles;
  for (let i = 0; i < pr.count; i++) {
    const q = pr.list[i];
    ctx.fillStyle = q.team === sim.monsters.team ? VIEW.projectileMonster : VIEW.projectileMech;
    ctx.fillRect(px(q.x) - 1.5, py(q.z) - 1.5, 3, 3);
  }
}

function drawMechs() {
  ctx.font = '12px ui-monospace, Consolas, monospace';
  for (let i = 0; i < sim.mechs.length; i++) {
    const m = sim.mechs[i];
    const x = px(m.x);
    const y = py(m.z);
    const r = Math.max(4, sim.rules.mech.radius * scale);
    const color = VIEW.mechColors[i % VIEW.mechColors.length];
    if (!m.alive) {
      ctx.strokeStyle = color;
      ctx.beginPath(); ctx.moveTo(x - r, y - r); ctx.lineTo(x + r, y + r); ctx.moveTo(x + r, y - r); ctx.lineTo(x - r, y + r); ctx.stroke();
      const left = respawnLeft(sim, i);
      ctx.fillStyle = color;
      ctx.fillText(left >= 0 ? `${left.toFixed(1)}s` : '†', x + r + 3, y + 4);
      continue;
    }
    ctx.fillStyle = color;
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
    if (m.protect > 0) { ctx.strokeStyle = '#fff'; ctx.beginPath(); ctx.arc(x, y, r + 3, 0, Math.PI * 2); ctx.stroke(); }
    const torso = m.legYaw + m.twist;
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x - Math.sin(torso) * r * 2.2, y - Math.cos(torso) * r * 2.2); ctx.stroke();
    ctx.lineWidth = 1;
    const share = m.maxHp > 0 ? m.hp / m.maxHp : 0;
    ctx.fillStyle = '#222'; ctx.fillRect(x - r, y - r - 7, r * 2, 4);
    ctx.fillStyle = color; ctx.fillRect(x - r, y - r - 7, r * 2 * share, 4);
    ctx.fillText(String(i), x + r + 3, y + 4);
  }
}

// ---------------------------------------------------------------------------------------------------- text

function info() {
  const d = sim.defense;
  const c = sim.core;
  const lines = [
    `t ${(sim.tick * sim.dt).toFixed(1)} s   tick ${sim.tick}   speed ${speed ? `x${speed}` : 'paused'}`,
    `wave ${d.wave}   phase ${d.phase}${d.phase === DEFENSE_PHASE.BREAK ? ` (${d.timer.toFixed(1)} s)` : ''}`
      + `   portals ${d.openPortals}/${sim.world.defense.portals.length}`,
    `alive ${d.alive} (boss ${d.bossAlive})   to spawn ${d.toSpawn} + boss ${d.bossToSpawn}   wave ${d.killed}/${d.waveTotal}`,
    `killed total ${d.killedTotal}   building ${Math.ceil(c.hp)} / ${c.maxHp}${c.alive ? '' : '  DESTROYED'}`,
    `projectiles ${sim.projectiles.count}   tick ${usAvg.toFixed(0)} us avg / ${usMax.toFixed(0)} us max`,
    sim.result !== RESULT.NONE ? `RESULT ${sim.result}` : '',
    '',
    'mech  type        hp     kills boss  deaths  xp   credits',
  ];
  for (let i = 0; i < sim.mechs.length; i++) {
    const m = sim.mechs[i];
    const s = m.stats;
    lines.push(`${String(i).padEnd(5)} ${String(m.def.id ?? '').padEnd(11)} ${(m.alive ? Math.ceil(m.hp) : 0).toString().padStart(5)}  `
      + `${String(s.monsterKills).padStart(5)} ${String(s.bossKills).padStart(4)}  ${String(s.deaths).padStart(6)}  `
      + `${String(s.monsterXp).padStart(4)} ${String(s.monsterCredits).padStart(6)}`);
  }
  infoEl.textContent = lines.join('\n');
  logEl.textContent = log.join('\n');
}

// ---------------------------------------------------------------------------------------------------- controls

for (const b of document.querySelectorAll('button[data-speed]')) {
  b.addEventListener('click', () => {
    speed = Number(b.dataset.speed);
    for (const o of document.querySelectorAll('button[data-speed]')) o.classList.toggle('on', o === b);
  });
}
document.getElementById('restart').addEventListener('click', restart);
mechsEl.addEventListener('change', restart);
document.getElementById('skip').addEventListener('click', () => {   // debug: ends the current break now
  if (sim.defense.phase === DEFENSE_PHASE.BREAK) sim.defense.timer = 0;
});

async function main() {
  const load = async (p) => (await fetch(p)).json();
  data.balance = await load('../data/balance.json');
  data.defense = await load('../data/defense.json');
  const q = new URLSearchParams(location.search).get('arena');
  const id = q && ARENA_ID_RE.test(q) ? q : data.balance.modes.defense.arena;
  data.arena = await load(`../data/arenas/${id}.json`);
  restart();
  window.steelMenCrew = { ...(window.steelMenCrew ?? {}), defenseSim: () => sim };
  requestAnimationFrame(frame);
}

main().catch((err) => { infoEl.textContent = `ERROR: ${err.stack ?? err}`; console.error(err); });
