// STEEL MEN: Crew - dev page of block C132: the Monster Hunter giants one at a time (tabs; the five C122 / C132 monsters
// first, gold edge), orbit camera, the light of the isle (MAP_PLANETS.venus + MAP_SETTINGS.acid_sea look), sand and the
// shallow water ring of the isle. The real MonstersView + EffectsView (textures, death pose, fluid, flash) - no copy.
//   idle / walk / wind-up (held) / attack (bite loop) / leap (crouch, flight, landing)   - the states, driven by this page
//   hit (fluid) / weak spot hit / fire (a hit every few ticks: the colour-loss check of PLAN 2026-12-15)
//   death (ARENA_DEFENSE.hunter.dyingSeconds, then the monster comes back) / place: land or shallow water
//   tier (data tiers) / LOD auto, 0, 1 / graphics full, reduced, minimal (rebuilds the views: texture size) / weak spots
// The simulation is a real ArenaSim in Monster Hunter mode (isle, no wave ever starts) that is never stepped: this page
// sets the monster's state and timer itself. Console: window.steelMenCrew.hunterMonsters = { sim, view, effects, ... }.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { ARENA_RULES, ARENA_FX, MODEL_DEV, MAP_PLANETS, MAP_SETTINGS, MAP_WATER } from '../src/config.js';
import { ArenaSim } from '../src/sim/ArenaSim.js';
import { resolveMatch } from '../src/sim/match.js';
import { EV, EV_FLAG } from '../src/sim/events.js';
import { Rng } from '../src/sim/Rng.js';
import { MONSTER_STATE, spawnMonster } from '../src/sim/monsters.js';
import { HUNT_ATTACK } from '../src/sim/defenseWorld.js';
import { weakSpotCenter } from '../src/sim/raycast.js';
import { getRenderSettings, effectScale } from '../src/core/Graphics.js';
import { EffectsView } from '../src/view/EffectsView.js';
import { MonstersView } from '../src/view/MonstersView.js';
import { MONSTER_SHAPES } from '../src/view/assets/monsterShapes.js';   // [C132 QA D1] which file a family loads

const DEV = Object.freeze({
  seed: 'hunter-monsters-dev',
  newTypes: ['scythe', 'leaper', 'lurer', 'burrower', 'abyssal'],   // C122 / C132: first tabs
  never: 1e6,                     // s: no wave starts by itself
  landAt: { x: 0, z: 40 },        // on the sand (the isle's buildings stand ~94 m out on the axes)
  waterShare: 0.5,                // in the shallows: this share of the way from the shore to the deep water
  yaw: Math.PI * 0.8,             // facing the camera at +z, turned a little (3/4 view)
  walkMeters: 24,                 // walking back and forth over this length
  leapMeters: 22,                 // a leap covers this
  pauseSeconds: 0.9,              // standing between two loops (attack / wind-up / leap)
  deathPauseSeconds: 1.5,         // after the death, before it comes back
  fireEveryTicks: 3,              // 'fire': a hit this often (beams hit every tick, rapid fire every 2-4)
  camDistShare: 2.3, camHeightShare: 0.9, camTargetShare: 0.45,   // x the monster height
  groundSize: 1200, groundColor: 0xb8a66e,   // the isle's sand (MAP_SETTINGS.acid_sea sand surface)
  waterSegments: 96,
  infoEverySeconds: 0.25,
});

const canvas = document.getElementById('view');
const tabs = document.getElementById('tabs');
const bar = document.getElementById('bar');
const info = document.getElementById('info');

const look = { ...MAP_PLANETS.venus.look, ...MAP_SETTINGS.acid_sea.look };
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, MODEL_DEV.maxPixelRatio));
const scene = new THREE.Scene();
scene.background = new THREE.Color(look.background);
scene.fog = new THREE.Fog(look.background, look.fogNear, look.fogFar);
const camera = new THREE.PerspectiveCamera(MODEL_DEV.fovDeg, 1, MODEL_DEV.near, MODEL_DEV.far);
const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
const hemi = new THREE.HemisphereLight(look.hemiSky, look.hemiGround, look.hemiIntensity);
const sun = new THREE.DirectionalLight(look.sunColor, look.sunIntensity);
sun.position.set(look.sunDir.x, look.sunDir.y, look.sunDir.z).normalize().multiplyScalar(500);
scene.add(hemi, sun);
const groundGeo = new THREE.PlaneGeometry(DEV.groundSize, DEV.groundSize).rotateX(-Math.PI / 2);
const groundMat = new THREE.MeshLambertMaterial({ color: DEV.groundColor });
scene.add(new THREE.Mesh(groundGeo, groundMat));
let waterGeo = null;
let waterMat = null;

function resize() {
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize);
resize();

// ---- state -------------------------------------------------------------------------------------------------------------
let sim = null;
let effects = null;
let view = null;
const rng = new Rng(DEV.seed);
const st = { type: 0, tier: 0, anim: 'idle', wet: false, fire: false, weak: false, lod: -1,
  slot: -1, t: 0, s: 0, dir: 1, leapFrom: null, acc: 0, last: 0, infoAt: 0, fps: 0, frames: 0, fpsAt: 0, disposed: false };
const groups = { type: {}, anim: {}, tier: {}, lod: {}, gfx: {}, place: {} };

const load = async (p) => {
  const res = await fetch(p);
  if (!res.ok) throw new Error(`${p}: HTTP ${res.status}`);
  return res.json();
};

function button(parent, label, onClick, group = null, key = null, cls = '') {
  const b = document.createElement('button');
  b.textContent = label;
  if (cls) b.className = cls;
  b.addEventListener('click', onClick);
  parent.appendChild(b);
  if (group) groups[group][key] = b;
  return b;
}
function sep(parent) { const s = document.createElement('span'); s.className = 'sep'; parent.appendChild(s); }
function label(parent, text) { const s = document.createElement('span'); s.className = 'lbl'; s.textContent = text; parent.appendChild(s); }
function mark(group, key) { for (const [k, b] of Object.entries(groups[group])) b.classList.toggle('on', k === String(key)); }

// ---- views -------------------------------------------------------------------------------------------------------------
function buildViews() {
  effects = new EffectsView(scene, sim, ARENA_FX, effectScale(), rng);
  view = new MonstersView(scene, sim, { effects, rng });
  view.forceLod = st.lod;
  if (st.weak) view.showWeakSpots(true);
  // [C132 QA D1] the monster is drawn only once its GLB (and textures) arrived, not as the placeholder boxes before:
  // MonstersView's own handler on the same lease promise runs first, so typeModel is set when this one runs
  const v = view;
  st.loaded = new Set();
  for (const t of def().types) {
    const file = MONSTER_SHAPES[t.view?.family]?.model?.file;
    if (file) v.models.load(file).then(() => { if (view === v) st.loaded.add(file); });
  }
}

/** [C132 QA D1] The current type's model is there (or the type has none / it failed: then the procedural shape) */
function modelReady() {
  const file = MONSTER_SHAPES[typeOf().view?.family]?.model?.file;
  return !file || st.loaded.has(file);
}
function disposeViews() {
  view?.dispose(); view = null;
  effects?.dispose(); effects = null;
}

/** Graphics tier: a dev shortcut into the live render settings; rebuilds the views (texture size / normal map, counts) */
function setGraphics(tier) {
  getRenderSettings().effectDensity = tier;
  getRenderSettings().effectScale = { full: 1, reduced: 0.5, minimal: 0.2 }[tier] ?? 1;
  mark('gfx', tier);
  disposeViews();
  buildViews();
}

// ---- the monster -------------------------------------------------------------------------------------------------------
const def = () => sim.world.defense;
const monster = () => (st.slot >= 0 ? sim.monsters.list[st.slot] : null);
const typeOf = () => def().types[st.type];
const attackOf = (kind) => (typeOf().attacks ?? []).findIndex((a) => a.hunt === kind);

/** Where the monster stands: on the sand or in the shallows of the isle */
function homeOf() {
  const w = sim.world.arena.water;
  if (st.wet && w) return { x: 0, z: -(w.shoreRadius + (w.deepRadius - w.shoreRadius) * DEV.waterShare) };
  return DEV.landAt;
}

/** (Re)places the current type / tier: frees the slot, spawns anew (a new id: the view starts its animation fresh) */
function respawn() {
  const m = monster();
  if (m && m.active) { m.active = false; m.alive = false; sim.monsters.active--; }
  sim.defense.alive = 0;
  const h = homeOf();
  st.slot = spawnMonster(sim, st.type, st.tier, h.x, h.z, DEV.yaw, -1);
  st.t = 0; st.s = 0; st.dir = 1;
  dispatchEvents();
}

function frameCamera() {
  const t = typeOf();
  const h = homeOf();
  const H = t.height * (def().tiers[st.tier]?.size ?? 1);
  camera.position.set(h.x + H * DEV.camDistShare * 0.5, H * DEV.camHeightShare, h.z + H * DEV.camDistShare);
  controls.target.set(h.x, H * DEV.camTargetShare, h.z);
  controls.minDistance = Math.max(2, H * 0.3);
  controls.maxDistance = H * 12;
  controls.update();
}

function setType(i) {
  st.type = i;
  st.tier = Math.min(st.tier, def().tiers.length - 1);
  mark('type', i);
  respawn();
  frameCamera();
  setAnim(st.anim);
}
function setTier(k) { st.tier = k; mark('tier', k); respawn(); setAnim(st.anim); }
function setPlace(wet) { st.wet = wet; mark('place', wet ? 'water' : 'land'); respawn(); frameCamera(); setAnim(st.anim); }
function setLod(l) { st.lod = l; mark('lod', l); if (view) view.forceLod = l; }

function setAnim(name) {
  st.anim = name;
  mark('anim', name);
  const m = monster();
  if (!m) return;
  if (!m.alive) respawn();
  const n = monster();
  n.state = MONSTER_STATE.WALK; n.timer = 0; n.atk = -1; n.y = 0;
  // [C132 QA D2] back to the centre, facing the camera (walk / leap moved it away)
  const h = homeOf();
  n.x = n.prevX = h.x; n.z = n.prevZ = h.z; n.yaw = n.prevYaw = DEV.yaw;
  st.t = 0; st.s = 0; st.dir = 1;
}

/** Hit event at a point of the body (weak = at its first weak spot); the view splashes its fluid and flashes */
function hit(weak = false) {
  const m = monster();
  if (!m || !m.alive) return;
  const t = typeOf();
  let x, y, z;
  if (weak && t.weakSpots?.length) {
    const ws = { x: 0, y: 0, z: 0, r: 0 };
    weakSpotCenter(m, t, def().tiers[m.tier], 0, ws);
    x = ws.x; y = ws.y; z = ws.z;
  } else {
    const a = rng.next() * Math.PI * 2;
    x = m.x + Math.cos(a) * m.radius * 0.8;
    z = m.z + Math.sin(a) * m.radius * 0.8;
    y = m.height * (0.3 + rng.next() * 0.45);
  }
  m.hitTick = sim.tick;
  const e = sim.events.push(EV.HIT_MONSTER, m.slot, m.type, 10, x, y, z);
  if (e) { e.d = -1; e.u = m.id; if (weak) e.f |= EV_FLAG.WEAK; }
}

function kill() {
  const m = monster();
  if (!m || !m.alive) return;
  m.alive = false;
  m.state = MONSTER_STATE.DYING;
  m.atk = -1;
  m.timer = deathSeconds();
  sim.defense.alive = 0;
  const e = sim.events.push(EV.MONSTER_KILLED, m.slot, m.type, m.tier, m.x, 0, m.z);
  if (e) { e.d = -1; e.u = m.id; e.v = 0; }
  st.t = 0;
}

/** One fixed step of the page: the state machine of the chosen animation, timers, the walk / leap movement */
function tick() {
  const dt = sim.dt;
  sim.tick++;
  const m = monster();
  if (!m) { dispatchEvents(); return; }
  if (!m.active) {   // [C132 QA V2] gone after a death: the pause runs on, then it comes back
    st.t += dt;
    dispatchEvents();
    if (st.t >= deathSeconds() + DEV.deathPauseSeconds) { respawn(); setAnim(st.anim); }
    return;
  }
  const t = typeOf();
  const R = sim.rules.defense;
  m.prevX = m.x; m.prevZ = m.z; m.prevYaw = m.yaw;
  st.t += dt;
  if (m.timer > 0) m.timer = Math.max(0, m.timer - dt);
  if (m.state === MONSTER_STATE.DYING) {
    if (m.timer <= 0) { m.active = false; sim.monsters.active--; }
  } else if (!m.alive) {
    // (gone) - comes back below
  } else if (st.anim === 'walk') {
    const half = DEV.walkMeters / 2;
    st.s += st.dir * m.speed * dt;
    if (st.s > half) { st.s = half; st.dir = -1; } else if (st.s < -half) { st.s = -half; st.dir = 1; }
    const h = homeOf();
    m.yaw = st.dir > 0 ? DEV.yaw : DEV.yaw + Math.PI;
    m.x = h.x - Math.sin(DEV.yaw) * st.s;   // forward = (-sin yaw, -cos yaw)
    m.z = h.z - Math.cos(DEV.yaw) * st.s;
  } else if (st.anim === 'windup' || st.anim === 'attack') {
    const ai = Math.max(0, attackOf(HUNT_ATTACK.BITE));
    const at = t.attacks?.[ai];
    if (m.state === MONSTER_STATE.WALK) {
      if (st.t >= DEV.pauseSeconds && at) { m.atk = ai; m.state = MONSTER_STATE.WINDUP; m.timer = at.windup; st.t = 0; }
    } else if (m.state === MONSTER_STATE.WINDUP && m.timer <= 0) {
      if (st.anim === 'windup') { if (st.t >= at.windup + DEV.pauseSeconds) { m.state = MONSTER_STATE.WALK; m.atk = -1; st.t = 0; } }
      else { m.state = MONSTER_STATE.ATTACK; m.timer = R.strikeSeconds; }
    } else if (m.state === MONSTER_STATE.ATTACK && m.timer <= 0) { m.state = MONSTER_STATE.RECOVER; m.timer = at.recover; }
    else if (m.state === MONSTER_STATE.RECOVER && m.timer <= 0) { m.state = MONSTER_STATE.WALK; m.atk = -1; st.t = 0; }
  } else if (st.anim === 'leap') {
    const ai = attackOf(HUNT_ATTACK.LEAP);
    const at = ai >= 0 ? t.attacks[ai] : null;
    const h = homeOf();
    if (!at) { /* no leap: stands */ } else if (m.state === MONSTER_STATE.WALK) {
      if (st.t >= DEV.pauseSeconds) { m.atk = ai; m.state = MONSTER_STATE.WINDUP; m.timer = at.windup; }
    } else if (m.state === MONSTER_STATE.WINDUP && m.timer <= 0) {
      m.state = MONSTER_STATE.LEAP; m.timer = at.flight; st.leapFrom = { x: m.x, z: m.z };
    } else if (m.state === MONSTER_STATE.LEAP) {
      const k = 1 - m.timer / Math.max(1e-3, at.flight);
      // [C132 QA D2] always forward along its facing (the facing alternates: there and back), not dir x facing
      m.x = st.leapFrom.x - Math.sin(m.yaw) * DEV.leapMeters * k;
      m.z = st.leapFrom.z - Math.cos(m.yaw) * DEV.leapMeters * k;
      if (m.timer <= 0) { m.state = MONSTER_STATE.RECOVER; m.timer = at.recover; }
    } else if (m.state === MONSTER_STATE.RECOVER && m.timer <= 0) {
      m.state = MONSTER_STATE.WALK; m.atk = -1; st.t = 0;
      st.dir = -st.dir; m.yaw = st.dir > 0 ? DEV.yaw : DEV.yaw + Math.PI;   // back the other way next time
      if (Math.hypot(m.x - h.x, m.z - h.z) > DEV.leapMeters * 1.5) { m.x = h.x; m.z = h.z; }
    }
  } else if (st.anim === 'death') {
    if (st.t >= DEV.pauseSeconds) kill();
  }
  if (st.fire && m.alive && sim.tick % DEV.fireEveryTicks === 0) hit(false);
  dispatchEvents();
}

/** Dying time of the current type (the giants: ARENA_DEFENSE.hunter.dyingSeconds) */
function deathSeconds() {
  const R = sim.rules.defense;
  return typeOf().hunt ? (R.hunter?.dyingSeconds ?? R.dyingSeconds) : R.dyingSeconds;
}

function dispatchEvents() {
  const ev = sim.events;
  for (let i = 0; i < ev.count; i++) {
    // [C132 QA D1] the sea-emerge splash belongs to a monster rising from water: on land (every respawn here) skip it
    if (ev.list[i].type === EV.MONSTER_SPAWN && !st.wet) continue;
    view?.onEvent(ev.list[i]);
  }
  ev.clear();
}

// ---- water ring of the isle (simple: one flat ring at MAP_WATER.level, the shallow colour) -----------------------------
function buildWater() {
  const w = sim.world.arena.water;
  if (!w) return;
  waterGeo = new THREE.RingGeometry(w.shoreRadius, DEV.groundSize / 2, DEV.waterSegments, 1).rotateX(-Math.PI / 2);
  waterMat = new THREE.MeshLambertMaterial({ color: MAP_WATER.colors.shallow, transparent: true,
    opacity: MAP_WATER.alpha.shallow, depthWrite: false });
  const mesh = new THREE.Mesh(waterGeo, waterMat);
  mesh.position.y = MAP_WATER.level;
  mesh.renderOrder = MAP_WATER.renderOrder;
  scene.add(mesh);
}

// ---- loop ----------------------------------------------------------------------------------------------------------------
function frame(now) {
  if (st.disposed) return;
  requestAnimationFrame(frame);
  const dt = st.last ? Math.min(0.25, (now - st.last) / 1000) : 0;
  st.last = now;
  st.acc += dt;
  while (st.acc >= sim.dt) { tick(); st.acc -= sim.dt; }
  const alpha = st.acc / sim.dt;
  controls.update();
  camera.updateMatrixWorld();
  if (modelReady()) view.update(dt, alpha, camera, false);
  else view.reset();   // [C132 QA D1] nothing drawn while the model loads
  effects.update(dt, alpha);
  renderer.render(scene, camera);
  st.frames++;
  if (now - st.fpsAt >= 1000) { st.fps = (st.frames * 1000) / (now - st.fpsAt); st.frames = 0; st.fpsAt = now; }
  if (now >= st.infoAt) { st.infoAt = now + DEV.infoEverySeconds * 1000; showInfo(); }
}

function showInfo() {
  const r = renderer.info.render;
  const g = getRenderSettings();
  const t = typeOf();
  const m = monster();
  const mf = view.typeModel[st.type];
  const md = mf?.model;
  const defs = md?.mat.defines ?? {};
  const shape = t.view?.family ?? '-';
  const fl = t.view?.fluid;
  const states = Object.fromEntries(Object.entries(MONSTER_STATE).map(([k, v]) => [v, k]));
  info.textContent = [
    `${t.id}  family ${shape}  h ${t.height} m  r ${t.radius} m  tier ${def().tiers[st.tier]?.view ?? st.tier}  ` +
      `state ${m ? states[m.state] ?? m.state : '-'}${m && m.timer > 0 ? ` ${m.timer.toFixed(2)} s` : ''}`,
    `model ${!modelReady() ? 'LOADING…' : mf ? `loaded  LOD tris ${md.lods.map((L) => L.mesh.geometry.index.count / 3).join(' / ')}` : 'not (procedural shape)'}  ` +
      `textures ${defs.MON_TEX ? `yes${defs.MON_NMAP ? ' + normal map' : ''}` : 'no'}  paint ${defs.MON_PAINT ? 'yes' : 'no'}  ` +
      `death pose ${mf?.deathX ? `yes (fall ${JSON.stringify(mf.anim.deathFall ?? {})})` : 'no (falls as Defense)'}`,
    `fluid ${fl ? `${fl.kind} ${fl.color} glow ${fl.glow}` : '- (ichor colour)'}  place ${st.wet ? 'shallow water' : 'land'}  ` +
      `fire ${st.fire ? 'ON' : 'off'}  LOD ${st.lod < 0 ? 'auto' : st.lod}`,
    `draw calls ${r.calls}  triangles ${r.triangles}  graphics ${g.effectDensity}  ${st.fps.toFixed(0)} FPS  ` +
      `geometries ${renderer.info.memory.geometries}  textures ${renderer.info.memory.textures}`,
  ].join('\n');
}

// ---- start ---------------------------------------------------------------------------------------------------------------
async function start() {
  const [balance, hunter, arena] = await Promise.all([
    load('../data/balance.json'), load('../data/hunter.json'), load('../data/arenas/isle.json'),
  ]);
  const hd = JSON.parse(JSON.stringify(hunter));   // the whole file is balance.defense (as dev/hunter-checks.js)
  hd.waves.firstBreak = DEV.never;   // no wave starts: this page spawns the monster itself
  if (hd.pin) hd.pin.chance = 0;
  const bal = { ...balance, defense: hd };
  sim = new ArenaSim({ balance: bal, arena, match: resolveMatch(bal, 'hunter', { allies: 0 }), rules: ARENA_RULES, seed: DEV.seed });
  if (!sim.monsters || !sim.world.defense.hunter) throw new Error('the simulation has no Monster Hunter (sim.world.defense.hunter)');
  for (const o of sim.mechs) { o.x = o.prevX = 0; o.z = o.prevZ = -400; }   // out of the way (the monster never thinks)
  buildWater();
  buildViews();

  const types = def().types;
  const order = [...DEV.newTypes.map((id) => types.findIndex((t) => t.id === id)).filter((i) => i >= 0),
    ...types.map((t, i) => i).filter((i) => !DEV.newTypes.includes(types[i].id))];
  for (const i of order) button(tabs, types[i].id, () => setType(i), 'type', i, DEV.newTypes.includes(types[i].id) ? 'new' : '');

  for (const [k, l] of [['idle', 'klid'], ['walk', 'chůze'], ['windup', 'nápřah'], ['attack', 'útok'], ['leap', 'skok'],
    ['death', 'smrt (smyčka)']]) button(bar, l, () => setAnim(k), 'anim', k);
  button(bar, 'smrt 1×', () => kill());
  sep(bar);
  button(bar, 'zásah', () => { hit(false); dispatchEvents(); });
  button(bar, 'slabé místo', () => { hit(true); dispatchEvents(); });
  const fireBtn = button(bar, 'palba', () => { st.fire = !st.fire; fireBtn.classList.toggle('on', st.fire); });
  sep(bar);
  label(bar, 'úroveň');
  def().tiers.forEach((tr, k) => button(bar, String(k + 1), () => setTier(k), 'tier', k));
  sep(bar);
  label(bar, 'LOD');
  for (const [k, l] of [[-1, 'auto'], [0, '0'], [1, '1']]) button(bar, l, () => setLod(k), 'lod', k);
  sep(bar);
  label(bar, 'grafika');
  for (const t of ['full', 'reduced', 'minimal']) button(bar, t, () => setGraphics(t), 'gfx', t);
  sep(bar);
  button(bar, 'pevnina', () => setPlace(false), 'place', 'land');
  button(bar, 'mělčina', () => setPlace(true), 'place', 'water');
  const weakBtn = button(bar, 'slabá místa', () => { st.weak = !st.weak; view.showWeakSpots(st.weak); weakBtn.classList.toggle('on', st.weak); });
  button(bar, 'dispose', () => {   // everything out of the scene: what is left = lights, ground, water
    if (st.disposed) return;
    st.disposed = true;
    disposeViews();
    renderer.render(scene, camera);
    info.textContent = `after dispose: scene children ${scene.children.length} (2 lights + ground + water = 4), ` +
      `geometries ${renderer.info.memory.geometries}, textures ${renderer.info.memory.textures}. Reload the page.`;
  });

  mark('gfx', getRenderSettings().effectDensity);
  mark('lod', -1);
  mark('place', 'land');
  const want = new URLSearchParams(location.search).get('type');
  const first = want ? Math.max(0, types.findIndex((t) => t.id === want)) : order[0];
  st.anim = 'idle';
  setType(first);
  setTier(0);
  window.steelMenCrew = { ...(window.steelMenCrew ?? {}),
    hunterMonsters: { sim, get view() { return view; }, get effects() { return effects; }, renderer, scene, st, hit, kill } };
  requestAnimationFrame((now) => { st.last = now; st.fpsAt = now; frame(now); });
}

start().catch((err) => { info.textContent = `error: ${err.message}\n${err.stack ?? ''}`; console.error(err); });
