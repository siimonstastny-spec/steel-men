/**
 * Defense mode debug page (block C24): the simulation without three.js, drawn top-down in a 2D canvas.
 * All mechs are bots (autoPlayer); speed x1 / x4 / x16, pause, 1-4 mechs, seed, restart, flow field arrows.
 * World x -> canvas x, world z -> canvas y (north = -z up); yaw 0 faces -z, forward = (-sin yaw, -cos yaw).
 * Dev page: performance.now / requestAnimationFrame are fine here (never in src/sim).
 * C36: the arena is the mode's default (balance.modes.defense.arena: forefield); ?arena=<id> loads another one of
 * data/arenas (e.g. ?arena=defense = the old ring arena). Guard posts of the arena are drawn as squares.
 * [C105] ?mode=hunter = Monster Hunter (data/hunter.json, balance.modes.hunter.arena; emerge points as rings; the C48
 * check is Defense only).
 */
import { ArenaSim, RESULT } from '../src/sim/ArenaSim.js';
import { resolveMatch } from '../src/sim/match.js';
import { createBrain } from '../src/ai/MechBrain.js';
import { ARENA_RULES } from '../src/config.js';
import { EV } from '../src/sim/events.js';
import { MONSTER_STATE, TARGET_CORE, coreReach } from '../src/sim/monsters.js';
import { respawnLeft, portalOpen, DEFENSE_PHASE } from '../src/sim/defense.js';
import { distToBox } from '../src/sim/defenseWorld.js';
import { huntWaveType } from '../src/sim/defense.js';   // [C105], [C115] by waves.pick

/** [C115] Monster Hunter: the type ids of the current bag cycle, the wave's one in [brackets], and the wave monster's size */
function huntLine(d) {
  const def = sim.world.defense;
  const n = def.hunter.cycle;
  const w = Math.max(1, d.wave);
  const c = Math.floor((w - 1) / n);
  const ids = [];
  for (let k = 0; k < n; k++) {
    const id = def.types[huntWaveType(sim, c * n + k + 1)]?.id ?? '?';
    ids.push(c * n + k + 1 === w ? `[${id}]` : id);
  }
  const m = d.hunt && d.hunt.slot >= 0 ? sim.monsters.list[d.hunt.slot] : null;
  const size = m && m.active ? `   size ${m.height.toFixed(1)} m (x${m.scale.toFixed(2)})  hp ${Math.ceil(m.hp)} / ${Math.ceil(m.maxHp)}` : '';
  return `killed total ${d.killedTotal}   ${def.hunter.pick} cycle ${c + 1}: ${ids.join(' ')}${size}`;
}

// [C105] ?mode=hunter: Monster Hunter instead of Defense
const MODE = new URLSearchParams(location.search).get('mode') === 'hunter' ? 'hunter' : 'defense';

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
  wall: '#a1887f', turret: '#ffd54f', turretAimShare: 0.15, beam: 'rgba(255,82,82,0.8)', unfinished: 0.45,   // C74 structures (alpha while built)
  crystal: '#18ffff', crystalSize: 2.5,   // C74 crystals (px half diagonal)
  leap: '#ff6d00', leapDash: [6, 4], emerge: '#4dd0e1',   // [C107] leap: line to the landing + its circle; rising monster
  usAvgShare: 0.05,        // exponential average of the tick cost
});
const ARENA_ID_RE = /^[a-z0-9_-]+$/;   // ?arena= ids (files of data/arenas)

// C48 check (verify-c36 point 4, docs/blocks/C48.md): 1 mech, seed 'defense' - no melee monster going for the building
// stands next to it out of its reach (edge within strike reach + coreSlotBand, as the simulation's ring band) longer than
// maxStandSeconds in t from..to (before C48: a thrall 71.5 s at (-116; 121), t 925-1006 s). "Stands" = walking state and
// never farther than standMove from where it began to stand. Seeds of infoSeeds: the whole run up to `to`, info only.
const CHECK = Object.freeze({
  seed: 'defense', mechs: 1,
  from: 900, to: 1000,       // s of simulated time (the building fell at 1006 s before C48)
  maxStandSeconds: 15,
  standMove: 2,              // m
  infoSeeds: [7, 12345],
  ticksPerChunk: 1200,       // simulated ticks between two yields to the page
});

const canvas = document.getElementById('map');
const ctx = canvas.getContext('2d');
const infoEl = document.getElementById('info');
const logEl = document.getElementById('log');
const mechsEl = document.getElementById('mechs');
const seedEl = document.getElementById('seed');
const flowEl = document.getElementById('flow');
const checkEl = document.getElementById('check');
const checkBtn = document.getElementById('runCheck');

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

/** A Defense simulation with n bot mechs (as the page shows it) */
function makeSim(seed, n) {
  const balance = { ...data.balance, defense: data.defense };
  return new ArenaSim({ balance, arena: data.arena, match: resolveMatch(balance, MODE, { allies: n - 1 }),
    rules: ARENA_RULES, seed, createBrain, autoPlayer: true });
}

function restart() {
  const n = Number(mechsEl.value) || 4;
  sim = makeSim(seedValue(), n);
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
      case EV.MONSTER_LAND: addLog(`leap landed at ${e.x.toFixed(0)}, ${e.z.toFixed(0)}: ${e.d} mech(s) hit`); break;   // [C107]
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

  for (const o of w.arena.obstacles) {   // the building is the last static obstacle (o.core)
    if (o.core || o.structure !== undefined) continue;   // C74 structures: drawStructures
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

  drawStructures();
  drawCrystals();
  drawMonsters();
  drawProjectiles();
  drawMechs();
}

/** C74: walls and turrets (alpha while built, HP bar, turret aim line, laser beam) */
function drawStructures() {
  const st = sim.structures;
  if (!st) return;
  const types = sim.world.defense.build.types;
  for (const s of st.list) {
    if (!s.active) continue;
    const b = s.box;
    const turret = types[s.type].turret;
    ctx.globalAlpha = s.done ? 1 : VIEW.unfinished;
    ctx.fillStyle = turret ? VIEW.turret : VIEW.wall;
    ctx.fillRect(px(b.minX), py(b.minZ), (b.maxX - b.minX) * scale, (b.maxZ - b.minZ) * scale);
    ctx.globalAlpha = 1;
    const w = Math.max(4, (b.maxX - b.minX) * scale);
    ctx.fillStyle = '#222'; ctx.fillRect(px(b.minX), py(b.minZ) - 5, w, 3);
    ctx.fillStyle = VIEW.wall; ctx.fillRect(px(b.minX), py(b.minZ) - 5, w * Math.max(0, s.hp / s.maxHp), 3);
    if (!turret) continue;
    const r = types[s.type].range * VIEW.turretAimShare;
    ctx.strokeStyle = VIEW.turret;
    ctx.beginPath(); ctx.moveTo(px(s.x), py(s.z));
    ctx.lineTo(px(s.x - Math.sin(s.aimYaw) * r), py(s.z - Math.cos(s.aimYaw) * r)); ctx.stroke();
    if (s.beamOn) {
      ctx.strokeStyle = VIEW.beam;
      ctx.beginPath(); ctx.moveTo(px(s.x), py(s.z)); ctx.lineTo(px(s.beamX), py(s.beamZ)); ctx.stroke();
    }
  }
}

/** C74: crystals (small diamonds) */
function drawCrystals() {
  const pool = sim.crystals;
  if (!pool) return;
  ctx.fillStyle = VIEW.crystal;
  const k = VIEW.crystalSize;
  for (const c of pool.list) {
    if (!c.active) continue;
    const x = px(c.x), y = py(c.z);
    ctx.beginPath(); ctx.moveTo(x, y - k); ctx.lineTo(x + k, y); ctx.lineTo(x, y + k); ctx.lineTo(x - k, y); ctx.fill();
  }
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
  if (!c) {   // [C105] Monster Hunter: the emerge points instead of the building
    ctx.strokeStyle = VIEW.portal;
    for (const p of sim.world.defense.hunter?.emerge ?? []) { ctx.beginPath(); ctx.arc(px(p.x), py(p.z), 6, 0, Math.PI * 2); ctx.stroke(); }
    return;
  }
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
    if (m.state === MONSTER_STATE.LEAP && m.atk >= 0) {   // [C107] leap: dashed line take-off -> landing, landing circle
      const at = types[m.type].attacks[m.atk];
      ctx.strokeStyle = VIEW.leap;
      ctx.setLineDash(VIEW.leapDash);
      ctx.beginPath(); ctx.moveTo(px(m.leapSX), py(m.leapSZ)); ctx.lineTo(px(m.leapEX), py(m.leapEZ)); ctx.stroke();
      ctx.setLineDash([]);
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(px(m.leapEX), py(m.leapEZ), Math.max(2, at.radius * scale), 0, Math.PI * 2); ctx.stroke();
      ctx.lineWidth = 1;
    } else if (m.state === MONSTER_STATE.EMERGE) {   // [C107] rising out of the sea
      ctx.strokeStyle = VIEW.emerge;
      ctx.setLineDash(VIEW.leapDash);
      ctx.beginPath(); ctx.arc(x, y, r + 4, 0, Math.PI * 2); ctx.stroke();
      ctx.setLineDash([]);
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
    c ? `killed total ${d.killedTotal}   building ${Math.ceil(c.hp)} / ${c.maxHp}${c.alive ? '' : '  DESTROYED'}`
      : huntLine(d),   // [C105], [C115] the bag and the monster's size
    `projectiles ${sim.projectiles.count}   tick ${usAvg.toFixed(0)} us avg / ${usMax.toFixed(0)} us max`,
    sim.result !== RESULT.NONE ? `RESULT ${sim.result}` : '',
    '',
    'mech  type        hp     kills boss  deaths  xp   credits  points',
  ];
  for (let i = 0; i < sim.mechs.length; i++) {
    const m = sim.mechs[i];
    const s = m.stats;
    lines.push(`${String(i).padEnd(5)} ${String(m.def.id ?? '').padEnd(11)} ${(m.alive ? Math.ceil(m.hp) : 0).toString().padStart(5)}  `
      + `${String(s.monsterKills).padStart(5)} ${String(s.bossKills).padStart(4)}  ${String(s.deaths).padStart(6)}  `
      + `${String(s.monsterXp).padStart(4)} ${String(s.monsterCredits).padStart(6)}`
      + `  ${sim.defense.points ? sim.defense.points[i].toFixed(0).padStart(6) : '-'}`);   // C74 (bots collect none)
  }
  infoEl.textContent = lines.join('\n');
  logEl.textContent = log.join('\n');
}

// ---------------------------------------------------------------------------------------------------- C48 check

const yieldToPage = () => new Promise((r) => setTimeout(r, 0));

/**
 * Runs its own simulation (seed, n mechs) up to `to` s (or until the building falls) and measures, per melee monster going
 * for the building, how long it stands next to the building out of reach (CHECK). Counts stands still going on at from..to.
 * Returns { worst: { sec, id, type, x, z, t, ringS, ringOut, ringBlocked } | null, near: longest in the band without a
 * strike (s, info), fell: s when the building fell (-1 = standing), wave, seconds simulated }.
 */
async function measureStanding(seed, n, from, to) {
  const s = makeSim(seed, n);
  const R = s.rules.defense;
  const types = s.world.defense.types;
  const list = s.monsters.list;
  const cap = list.length;
  const ids = new Int32Array(cap), since = new Int32Array(cap).fill(-1), nearSince = new Int32Array(cap).fill(-1);
  const sx = new Float64Array(cap), sz = new Float64Array(cap);
  const endTick = Math.round(to * s.hz), fromTick = Math.round(from * s.hz);
  let worst = null;
  let near = 0;
  let fell = -1;
  while (s.tick < endTick && s.result === RESULT.NONE) {
    for (let k = 0; k < CHECK.ticksPerChunk && s.tick < endTick && s.result === RESULT.NONE; k++) {
      s.step(null);
      const core = s.core;
      if (!core.alive) { fell = s.tick * s.dt; break; }
      for (let i = 0; i < cap; i++) {
        const m = list[i];
        const t = m.alive ? types[m.type] : null;
        if (!t || t.attack.ranged || m.target !== TARGET_CORE || ids[i] !== m.id) {
          since[i] = -1; nearSince[i] = -1; ids[i] = m.id;
          if (!t || t.attack.ranged || m.target !== TARGET_CORE) continue;
        }
        const reach = coreReach(m, t, R);   // melee only here (ranged skipped above)
        const db = distToBox(m.x, m.z, core);
        const inBand = db > reach && db <= reach + R.coreSlotBand;
        // near: in the band without striking (info; ends with a strike or out of the band)
        if (m.state !== MONSTER_STATE.WALK || !inBand) nearSince[i] = -1;
        else if (nearSince[i] < 0) nearSince[i] = s.tick;
        else if (s.tick >= fromTick) near = Math.max(near, (s.tick - nearSince[i]) * s.dt);
        // stands: walking in the band, never farther than standMove from where it began
        if (m.state !== MONSTER_STATE.WALK || !inBand) { since[i] = -1; continue; }
        const dx = m.x - sx[i], dz = m.z - sz[i];
        if (since[i] < 0 || dx * dx + dz * dz > CHECK.standMove * CHECK.standMove) {
          since[i] = s.tick; sx[i] = m.x; sz[i] = m.z;
          continue;
        }
        const sec = (s.tick - since[i]) * s.dt;
        if (s.tick >= fromTick && (!worst || sec > worst.sec)) {
          worst = { sec, id: m.id, type: t.id ?? String(m.type), x: m.x, z: m.z, t: s.tick * s.dt,
            ringS: m.ringS, ringOut: m.ringOut, ringBlocked: m.ringBlocked };
        }
      }
      if (fell >= 0) break;
    }
    if (fell >= 0) break;
    await yieldToPage();
  }
  return { worst, near, fell, wave: s.defense.wave, seconds: s.tick * s.dt };
}

const fmtStand = (r) => (r.worst
  ? `longest stand ${r.worst.sec.toFixed(1)} s (${r.worst.type} id ${r.worst.id} at (${r.worst.x.toFixed(1)}; `
    + `${r.worst.z.toFixed(1)}), t ${r.worst.t.toFixed(0)} s, ringS ${r.worst.ringS.toFixed(1)}, ringOut `
    + `${r.worst.ringOut.toFixed(1)}, blocked ${r.worst.ringBlocked})`
  : 'nobody stood')
  + `; longest in the band without a strike ${r.near.toFixed(1)} s; building ${r.fell >= 0 ? `fell at ${r.fell.toFixed(0)} s` : 'standing'}`
  + `, wave ${r.wave}, ${r.seconds.toFixed(0)} s simulated`;

/** All C48 checks; lines into #check, returns { ok, lines } (console: steelMenCrew.defenseCheck()) */
async function runChecks() {
  const lines = [];
  const show = (text) => { lines.push(text); checkEl.textContent = lines.join('\n'); };
  show(`C48 check: seed '${CHECK.seed}', ${CHECK.mechs} mech, t ${CHECK.from}-${CHECK.to} s ...`);
  const r = await measureStanding(CHECK.seed, CHECK.mechs, CHECK.from, CHECK.to);
  const ok = !r.worst || r.worst.sec <= CHECK.maxStandSeconds;
  lines.pop();
  show(`${ok ? 'OK  ' : 'FAIL'} C48: no melee monster stands at the building out of reach > ${CHECK.maxStandSeconds} s `
    + `(seed '${CHECK.seed}', ${CHECK.mechs} mech, t ${CHECK.from}-${CHECK.to} s): ${fmtStand(r)}`);
  for (const seed of CHECK.infoSeeds) {
    show(`info seed ${seed} ...`);
    const ri = await measureStanding(seed, CHECK.mechs, 0, CHECK.to);
    lines.pop();
    show(`info seed ${seed}, ${CHECK.mechs} mech, t 0-${CHECK.to} s: ${fmtStand(ri)}`);
  }
  const rw = await measureStanding(CHECK.seed, CHECK.mechs, 0, CHECK.to);
  show(`info seed '${CHECK.seed}', ${CHECK.mechs} mech, t 0-${CHECK.to} s: ${fmtStand(rw)}`);
  show(ok ? 'C48 CHECK PASSED' : 'C48 CHECK FAILED');
  return { ok, lines };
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
  data.defense = await load(MODE === 'hunter' ? '../data/hunter.json' : '../data/defense.json');   // [C105]
  const q = new URLSearchParams(location.search).get('arena');
  const id = q && ARENA_ID_RE.test(q) ? q : data.balance.modes[MODE].arena;
  data.arena = await load(`../data/arenas/${id}.json`);
  restart();
  window.steelMenCrew = { ...(window.steelMenCrew ?? {}), defenseSim: () => sim, defenseCheck: startCheck };
  requestAnimationFrame(frame);
  if (new URLSearchParams(location.search).get('check') === 'c48') startCheck();   // ?check=c48 runs it at once
}

/** The C48 check (button, ?check=c48, console); one at a time */
async function startCheck() {
  if (checkBtn.disabled || MODE === 'hunter') return null;   // [C105] the C48 check needs the building
  checkBtn.disabled = true;
  try {
    return await runChecks();
  } catch (err) {
    checkEl.textContent += `\nERROR: ${err.stack ?? err}`;
    console.error(err);
    return { ok: false, lines: [String(err)] };
  } finally {
    checkBtn.disabled = false;
  }
}
checkBtn.addEventListener('click', () => { startCheck(); });

main().catch((err) => { infoEl.textContent = `ERROR: ${err.stack ?? err}`; console.error(err); });
