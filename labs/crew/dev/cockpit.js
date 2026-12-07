// STEEL MEN: Crew - dev page of block C10: the cockpit (frame with canopy / shutter, console with levers, triggers and
// the instrument screens) and the own arms without the arena. A real ArenaSim (never stepped) feeds the instruments;
// the panel switches weapons, fires (hold = repeat), punches, shoots arms off, moves the levers, walks / turns (sway),
// changes the aspect ratio, touch scale, handedness and graphics tier, and shows draw calls / triangles per frame.
// [C13] Arm states with the simulation's raise rules (balance.armRaise): Rest (both arms hanging), Shot (one tap: the
// arm comes up, fires once, lowers after the hold time), Fire hold (continuous fire: stays up), a fist = punch.
// Console: window.steelMenCrew = { sim, arms, console, frame, instruments, renderer }.
import * as THREE from 'three';
import {
  ARENA_FX, ARENA_HUD, ARENA_RULES, ARENA_VIEW, COCKPIT_CONSOLE, COCKPIT_FRAME, CONTROL_LAYOUT, CONTROLS_DEFAULTS, GRAPHICS,
} from '../src/config.js';
import { COCKPIT_ARMS, COCKPIT_MODELS, COCKPIT_TOP, COCKPIT_WEAPONS } from '../src/config/cockpit.js';
import { MECH_VIEW } from '../src/config/arena.js';
import { hasCockpitModels, loadCockpitModels } from '../src/view/cockpit/cockpitModels.js';
import { ArenaSim } from '../src/sim/ArenaSim.js';
import { resolveMatch } from '../src/sim/match.js';
import { Rng } from '../src/sim/Rng.js';
import { DEG_TO_RAD } from '../src/sim/math.js';
import { computeControlLayout, createControlLayout } from '../src/input/controlLayout.js';
import { CockpitFrame } from '../src/view/CockpitFrame.js';
import { CockpitConsole } from '../src/view/CockpitConsole.js';
import { CockpitInstruments } from '../src/view/CockpitInstruments.js';
import { EffectsView } from '../src/view/EffectsView.js';
import { ArmsView } from '../src/view/cockpit/ArmsView.js';
import { cockpitScreens, releaseCockpitScreens } from '../src/view/cockpit/screens.js';
import { t } from '../src/i18n/i18n.js';

const DEV_MAX_PIXEL_RATIO = 2;
const ASPECTS = { fill: 0, '19.5:9': 19.5 / 9, '20:9': 20 / 9, '16:9': 16 / 9, '4:3': 4 / 3 };
const WEAPON_KEYS = ['rapid', 'projectile', 'missile', 'melee', 'laser', 'shield', 'none'];
const WEAPON_ID = { rapid: 'autocannon', projectile: 'cannon', missile: 'missiles', melee: 'fist', laser: 'laser' };
const FIRE_INTERVAL = { rapid: 0.1, projectile: 0.8, missile: 0.5, melee: 0.6 };   // seconds between shots while held
const HEAT_PER_SHOT = 0.03;   // share of max heat
const HEAT_DROP_PER_SEC = 0.08;
const DEV_ENEMIES = 2;
const DEV_SEED = 1;
const MAX_DT = 0.1;
const SHOW_STATS_EVERY = 10;  // frames
const STATS = { meshes: 0, triangles: 0 };

const $ = (id) => document.getElementById(id);
const box = $('box');
const canvas = $('view');
const hudRoot = $('hud');
const statsEl = $('stats');

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, DEV_MAX_PIXEL_RATIO));
renderer.info.autoReset = false;

const v = ARENA_VIEW;
const scene = new THREE.Scene();
scene.background = new THREE.Color(v.background);
scene.fog = new THREE.Fog(v.background, v.fogNear, v.fogFar);
const camera = new THREE.PerspectiveCamera(v.fovDeg, 1, v.near, v.far);
camera.rotation.order = 'YXZ';
scene.add(camera);
scene.add(new THREE.HemisphereLight(v.hemiSky, v.hemiGround, v.hemiIntensity));
const sun = new THREE.DirectionalLight(v.sunColor, v.sunIntensity);
sun.position.set(v.sunDir.x, v.sunDir.y, v.sunDir.z);
scene.add(sun);
const grid = new THREE.GridHelper(400, 80, v.gridColor, v.gridColor);
scene.add(grid);

const rng = new Rng('crew-cockpit-dev');
let frame = null;   // [C12] rebuilt with / without its model (rebuild)
const layout = createControlLayout();
const state = {
  balance: null, arena: null, sim: null, console: null, instruments: null, arms: null, effects: null, models: null,
  weapons: ['rapid', 'projectile'], tier: 'full', w: 1, h: 1,
  held: [false, false], cooldown: [0, 0], yaw: 0, bobPhase: 0, frameNo: 0,
  // [C13] arm raise like the simulation (stepArmRaise / stepMelee): raise 0..1, idle s, committed shot, fist wind-up
  raise: [0, 0], idle: [0, 0], queued: [false, false], swing: [-1, -1], press: [false, false],
  target: { shield: 1 / 3, weapons: 1 / 3, move: 1 / 3 },
  levers: { moveY: 0, turnX: 0, aimX: 0, aimY: 0, fireLeft: false, fireRight: false, center: false },
  motion: { bobPhase: 0, bobAmp: 0, yawRate: 0 },
};

function controls() {
  return { ...CONTROLS_DEFAULTS, touchScale: Number($('touchScale').value), leftHanded: $('leftHanded').checked };
}

/** (Re)creates the simulation and everything that depends on it (loadout / quality change) */
function rebuild() {
  disposeParts();
  const ids = state.weapons.map((k) => WEAPON_ID[k] ?? null);
  const match = resolveMatch(state.balance, 'duel', { playerWeapons: ids, enemies: DEV_ENEMIES });
  const sim = new ArenaSim({ balance: state.balance, arena: state.arena, match, rules: ARENA_RULES, seed: DEV_SEED });
  state.sim = sim;
  const scale = GRAPHICS.effectDensityScale[state.tier] ?? 1;   // tier names = effectDensity choices
  const screens = cockpitScreens(sim, state.tier);
  // [C12] console / frame models (COCKPIT_MODELS) or the grey placeholders (checkbox "Cockpit model")
  const parts = $('usePartsModel').checked;
  const teamColor = MECH_VIEW.modelTeamColors[0];
  frame?.dispose();
  frame = new CockpitFrame(camera, COCKPIT_FRAME, COCKPIT_TOP, { modelPath: parts ? COCKPIT_MODELS.frame : null, teamColor });
  frame.setShutter(Number($('shutter').value));
  frame.setLights(Number($('power').value));
  state.console = new CockpitConsole(COCKPIT_CONSOLE, layout,
    { screens, modelPath: parts ? COCKPIT_MODELS.console : null, teamColor });
  state.instruments = new CockpitInstruments(hudRoot, t, sim, ARENA_HUD, {
    onEnergy: (s, w, m) => {
      state.target.shield = s; state.target.weapons = w; state.target.move = m;
      const en = sim.player.energy;
      en.shield = s; en.weapons = w; en.move = m;
    },
  });
  state.effects = new EffectsView(scene, sim, ARENA_FX, scale, rng);
  state.arms = new ArmsView({ camera, cfg: COCKPIT_ARMS, shapes: COCKPIT_WEAPONS, effectScale: scale, rng,
    teamColor: MECH_VIEW.modelTeamColors[0] });
  state.arms.guardsOn = $('guards').checked;   // [C17] laid out by setLoadout / applyModels / resize below
  state.arms.setLoadout(state.weapons);
  if (state.models && $('useModel').checked) state.arms.applyModels(state.models);   // [C12] GLB arms (shared, loaded once)
  for (let i = 0; i < 2; i++) {   // [C13] new loadout: arms hanging, nothing pending
    state.raise[i] = 0; state.idle[i] = 0; state.queued[i] = false; state.swing[i] = -1; state.press[i] = false;
  }
  resize();
  state.console.setScreenPower(Number($('power').value));
  window.steelMenCrew = { sim, arms: state.arms, console: state.console, frame, instruments: state.instruments, renderer };
}

function disposeParts() {
  state.instruments?.dispose();
  state.console?.dispose();
  state.effects?.dispose();
  state.arms?.dispose();
  if (state.sim) releaseCockpitScreens(state.sim);
  state.instruments = state.console = state.effects = state.arms = null;
}

function resize() {
  const ww = window.innerWidth, wh = window.innerHeight;
  const ratio = ASPECTS[$('aspect').value] || 0;
  let w = ww, h = wh;
  if (ratio > 0) {
    if (ww / wh > ratio) { h = wh; w = Math.round(wh * ratio); } else { w = ww; h = Math.round(ww / ratio); }
  }
  state.w = w; state.h = h;
  box.style.left = `${Math.round((ww - w) / 2)}px`;
  box.style.top = `${Math.round((wh - h) / 2)}px`;
  box.style.width = `${w}px`;
  box.style.height = `${h}px`;
  renderer.setSize(w, h, false);
  camera.aspect = w / Math.max(1, h);
  camera.updateProjectionMatrix();
  computeControlLayout(w, h, controls(), CONTROL_LAYOUT, layout);
  frame?.layout();
  // [C17] guard b against the real side-console top of this layout (NDC y; re-lays the arms)
  state.arms?.setConsoleTop(-1 + (2 * COCKPIT_CONSOLE.sideHeight * layout.u) / Math.max(1, h));
  state.console?.resize(w, h);
}

function fire(i) {
  const type = state.weapons[i];
  state.arms.onFire(i);
  state.console.onFire(i);
  const p = state.sim.player;
  p.heat = Math.min(state.sim.world.heat.max, p.heat + HEAT_PER_SHOT * state.sim.world.heat.max);
  state.cooldown[i] = FIRE_INTERVAL[type] ?? Infinity;
}

/** Sim arm of mount i (null = shield / empty mount) */
function simArm(i) {
  const arms = state.sim.player.arms;
  for (let k = 0; k < arms.length; k++) if (arms[k].mount.index === i) return arms[k];
  return null;
}

/**
 * [C13] Mount i for one frame, with the simulation's rules (mech.js stepArmRaise, weapons.js stepMelee): a press or
 * held trigger raises the arm over weapon.raiseSeconds, it fires only fully up; a fist winds up first; without trigger
 * for armRaise.holdSeconds it lowers over lowerSeconds
 */
function stepArm(i, dt) {
  const arm = simArm(i);
  const view = state.arms.arms[i];
  const press = state.press[i];
  state.press[i] = false;
  if (!arm || view.lost) {
    state.raise[i] = 0; state.queued[i] = false; state.swing[i] = -1;
    state.arms.setRaise(i, 0);
    state.arms.setWindup(i, -1);
    state.arms.setBeam(i, false);
    return;
  }
  const w = arm.weapon;
  const type = state.weapons[i];
  const R = state.sim.world.armRaise;
  const held = state.held[i];
  if (type === 'melee') {
    if (state.swing[i] < 0) { if (press && state.cooldown[i] <= 0) state.swing[i] = w.windupSeconds; }
    else state.swing[i] = Math.max(0, state.swing[i] - dt);
  } else if (type !== 'laser' && held && state.raise[i] < 1) state.queued[i] = true;
  if (held || state.swing[i] >= 0 || state.queued[i]) {
    state.idle[i] = 0;
    state.raise[i] = w.raiseSeconds > 0 ? Math.min(1, state.raise[i] + dt / w.raiseSeconds) : 1;
  } else {
    state.idle[i] += dt;
    if (state.idle[i] >= R.holdSeconds) {
      state.raise[i] = R.lowerSeconds > 0 ? Math.max(0, state.raise[i] - dt / R.lowerSeconds) : 0;
    }
  }
  const up = state.raise[i] >= 1;
  state.arms.setRaise(i, state.raise[i]);
  state.arms.setWindup(i, state.swing[i] >= 0 && w.windupSeconds > 0 ? 1 - state.swing[i] / w.windupSeconds : -1);
  state.arms.setBeam(i, type === 'laser' && held && up);
  if (type === 'melee') {
    if (state.swing[i] === 0 && up) { state.swing[i] = -1; state.arms.setWindup(i, -1); fire(i); }
  } else if (type !== 'laser' && (held || state.queued[i]) && up && state.cooldown[i] <= 0 && FIRE_INTERVAL[type]) {
    state.queued[i] = false;
    fire(i);
  }
}

/** [C13] Both arms straight back to the hanging rest pose */
function rest() {
  for (let i = 0; i < 2; i++) {
    state.held[i] = false; state.queued[i] = false; state.swing[i] = -1;
    state.raise[i] = 0; state.idle[i] = state.sim.world.armRaise.holdSeconds;
    state.arms.setRaise(i, 0);
    state.arms.setWindup(i, -1);
    state.arms.snapRaise(i);
  }
}

/** [C13] One committed shot / blow of mount i (a tap: the arm comes up, fires once, lowers after the hold time) */
function tap(i) {
  if (state.weapons[i] === 'melee') state.press[i] = true;
  else if (state.weapons[i] !== 'laser') state.queued[i] = true;
}

function setLost(i, lost) {
  const p = state.sim.player;
  const mt = p.def.mounts[i];
  if (mt) p.partHp[mt.part] = lost ? 0 : p.def.parts[mt.part].hp;
  if (state.arms.setLost(i, lost)) {
    const at = state.arms.lostAt;
    state.effects.burst(at.x, at.y, at.z, COCKPIT_ARMS.lostSparks);
  }
}

let last = performance.now();
function frameLoop(now) {
  requestAnimationFrame(frameLoop);
  const dt = Math.min(MAX_DT, (now - last) / 1000);
  last = now;
  if (!state.sim) return;
  const sim = state.sim;
  const p = sim.player;

  // [C13] raise, then hold-to-fire / one blow per press / laser beam while held (stepArm)
  for (let i = 0; i < 2; i++) {
    state.cooldown[i] -= dt;
    stepArm(i, dt);
  }
  p.heat = Math.max(0, p.heat - HEAT_DROP_PER_SEC * sim.world.heat.max * dt);
  p.overheated = p.heat >= sim.world.heat.max;

  // walk bob + torso turn (like ArenaView)
  const speed = Number($('walk').value);
  const turn = Number($('turn').value);
  state.bobPhase += (speed * dt * Math.PI) / v.bobStepLength;
  const amp = Math.min(1, speed / v.bobSpeedRef);
  const bobY = -Math.abs(Math.sin(state.bobPhase)) * v.bobHeight * amp;
  state.yaw += turn * dt;
  camera.position.set(0, ARENA_RULES.mech.eyeHeight + bobY, 0);
  camera.rotation.set(0, state.yaw, Math.sin(state.bobPhase) * v.bobRollDeg * DEG_TO_RAD * amp);
  frame.setBob(bobY, v.bobFrameFactor);
  camera.updateMatrixWorld();

  const mo = state.motion;
  mo.bobPhase = state.bobPhase; mo.bobAmp = amp; mo.yawRate = turn;
  state.arms.syncToCamera();
  state.arms.update(dt, mo);
  state.effects.update(dt, 1);

  const L = state.levers;
  L.moveY = Number($('moveY').value); L.turnX = Number($('turnX').value);
  L.aimX = Number($('aimX').value); L.aimY = Number($('aimY').value);
  L.fireLeft = state.held[0]; L.fireRight = state.held[1];
  state.console.update(dt, L);
  state.instruments.update(state.yaw, state.target);

  renderer.info.reset();
  renderer.autoClear = false;
  renderer.clear();
  const ri = renderer.info.render;
  renderer.render(scene, camera);   // world + frame (the frame is a child of the camera)
  const worldCalls = ri.calls;
  if (frame.shutter <= 0) {
    renderer.clearDepth();
    renderer.render(state.arms.scene, state.arms.eyeCamera);   // [C17] own camera, near plane close to the eye
  }
  const armsCalls = ri.calls - worldCalls;
  renderer.clearDepth();
  renderer.render(state.console.scene, state.console.camera);
  const consoleCalls = ri.calls - worldCalls - armsCalls;

  if (++state.frameNo % SHOW_STATS_EVERY === 0) {
    const info = renderer.info.render;
    state.arms.stats(STATS);
    const s = cockpitScreens(sim);
    // [C12] per pass; the frame's share = its visible meshes (grid + world are the rest of the world pass)
    let frameCalls = 0;
    frame.group.traverseVisible((o) => { if (o.isMesh) frameCalls++; });
    statsEl.textContent = `draw calls ${info.calls}  triangles ${info.triangles}\n`
      + `passes: world ${worldCalls} (frame ${frameCalls})  arms ${armsCalls}  console ${consoleCalls}\n`
      + `arms: ${STATS.meshes} meshes, ${STATS.triangles} tris\n`
      + `screens ${s.split ? 'split' : 'centre'}  atlas ${s.canvas.width}x${s.canvas.height} (${s.tier})\n`
      + `view ${state.w}x${state.h}  u ${Math.round(layout.u)}\n`
      + guardReport(state.arms);
  }
}

const f2 = (x) => (Number.isFinite(x) ? x.toFixed(2) : '--');
const f3 = (x) => (Number.isFinite(x) ? x.toFixed(3) : '--');

/**
 * [C17] Guard result per arm (ArmsView arm.guard): shoulder source, a) pauldron outside (share of the caps, shift m),
 * b) attack visible (share, elbow raise rad, shift m), anchor NDC of the raised pose vs. the console top, rest hidden
 */
function guardReport(arms) {
  const G = COCKPIT_ARMS.guard;
  let out = `guards ${arms.guardsOn ? 'on' : 'OFF'}  console top ${f2(arms.consoleTop)} (+${G.aboveConsole})`;
  for (const a of arms.arms) {
    const g = a.guard;
    const s = a.shoulderAt;
    out += `\n${a.arm.name}: shoulder ${g.fromFile ? 'file' : 'config'} (${f3(s.x)}, ${f3(s.y)}, ${f3(s.z)})`
      + `\n  a) ${g.aOk ? 'ok' : 'FAIL'}  ${g.a > 0 ? `fix ${f2(g.a)} = ${f3(g.shiftA)} m` : 'no fix'}`
      + `\n  b) ${g.bOk ? 'ok' : g.bCap ? 'at cap' : 'FAIL'}  ${g.b > 0 ? `fix ${f2(g.b)} = bend +${f2(g.bend)} rad, ${f3(g.shiftB)} m` : 'no fix'}`
      + `${g.conflict ? '  CONFLICT (a wins)' : ''}`
      + `\n  anchor x ${f2(g.x)} y ${f2(g.y)}  muzzle x ${f2(g.mx)} y ${f2(g.my)}`
      + `  rest ${g.restHidden ? 'hidden' : 'VISIBLE'}`;
  }
  return out;
}

function bindHold(id, i) {
  const b = $(id);
  const down = (e) => { e.preventDefault(); state.held[i] = true; state.press[i] = true; };   // fires in stepArm
  const up = () => { state.held[i] = false; };
  b.addEventListener('pointerdown', down);
  b.addEventListener('pointerup', up);
  b.addEventListener('pointerleave', up);
  b.addEventListener('pointercancel', up);
}

function fillSelect(id, values, value) {
  const s = $(id);
  for (const k of values) {
    const o = document.createElement('option');
    o.value = k; o.textContent = k;
    s.appendChild(o);
  }
  s.value = value;
}

async function start() {
  fillSelect('wL', WEAPON_KEYS, state.weapons[0]);
  fillSelect('wR', WEAPON_KEYS, state.weapons[1]);
  fillSelect('aspect', Object.keys(ASPECTS), 'fill');
  fillSelect('quality', ['full', 'reduced', 'minimal'], state.tier);
  $('toggle').addEventListener('click', () => $('panel').classList.toggle('min'));
  $('wL').addEventListener('change', (e) => { state.weapons[0] = e.target.value; rebuild(); });
  $('wR').addEventListener('change', (e) => { state.weapons[1] = e.target.value; rebuild(); });
  $('quality').addEventListener('change', (e) => { state.tier = e.target.value; rebuild(); });
  for (const id of ['aspect', 'touchScale', 'leftHanded']) $(id).addEventListener('input', resize);
  window.addEventListener('resize', resize);
  bindHold('fireL', 0);
  bindHold('fireR', 1);
  $('hit').addEventListener('click', () => state.arms.onHit());
  $('rest').addEventListener('click', rest);
  $('tapL').addEventListener('click', () => tap(0));
  $('tapR').addEventListener('click', () => tap(1));
  $('lostL').addEventListener('click', () => setLost(0, true));
  $('lostR').addEventListener('click', () => setLost(1, true));
  $('restore').addEventListener('click', () => { setLost(0, false); setLost(1, false); });
  $('shutter').addEventListener('input', (e) => frame.setShutter(Number(e.target.value)));
  $('power').addEventListener('input', (e) => {
    frame.setLights(Number(e.target.value));
    state.console.setScreenPower(Number(e.target.value));
  });
  $('heat').addEventListener('input', (e) => { if (state.sim) state.sim.player.heat = Number(e.target.value) * state.sim.world.heat.max; });

  state.balance = await (await fetch('../data/balance.json')).json();
  const match = resolveMatch(state.balance, 'duel', { enemies: DEV_ENEMIES });
  state.arena = await (await fetch(`../data/arenas/${match.arena}.json`)).json();
  // [C12] arm model (COCKPIT_MODELS); a load error leaves models empty = placeholders
  if (hasCockpitModels(COCKPIT_MODELS)) state.models = await loadCockpitModels(COCKPIT_MODELS);
  $('useModel').addEventListener('change', rebuild);
  $('guards').addEventListener('change', (e) => state.arms?.setGuards(e.target.checked));   // [C17]
  $('usePartsModel').addEventListener('change', rebuild);
  rebuild();
  state.sim.player.heat = Number($('heat').value) * state.sim.world.heat.max;
  requestAnimationFrame(frameLoop);
}

start().catch((err) => {
  console.error(err);
  const msg = $('msg');
  msg.textContent = String(err?.message ?? err);
  msg.style.display = 'flex';
});
