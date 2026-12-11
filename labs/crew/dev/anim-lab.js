// STEEL MEN: Crew - animation lab of block C57: one mech of the RTS models animated by src/anim (the same MechAnimator the
// arena uses). Pick the type and the weapon per arm; the trigger buttons drive an emulated simulation arm (the rules of
// src/sim/mech.js stepArmRaise + src/sim/weapons.js, times from data/balance.json, 30 ticks/s) through ArmTracker, exactly
// as MechsView feeds bots and other players. The time line shows the side's clip with its marks (raiseFrom / ready / hit /
// end); "scrub" drags the clip time by hand; the mark fields edit the sections IN MEMORY ("← scrub" takes the scrubbed time;
// the text box shows the entry - original clip + sections from / to + origin - ready to copy into data/animation.json);
// "re-measure clips" prints a fresh data.clips table (file, duration, fingerprint) from the loaded skeleton + the warnings of
// the source check (docs/anim/GUIDE.md section 6: RTS changed its animations). "head view" = [C58] camera at the cockpit eye of the type (data/models.json eye, riding the animated torso); the info box shows the "eye check" (rays from the eye against the own torso, COCKPIT_ARMS.anim.eyeCheck). Console: window.steelMenCrew.animLab.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { MODEL_DEV } from '../src/config.js';
import { ANIM_DEV, ANIM_SOURCE } from '../src/config/anim.js';
import { clipFingerprint, roundFingerprint, sectionsFromMarks, clipEntries } from '../src/anim/source.js';
import { armSetOf } from '../src/view/assets/armSet.js';   // [C71] attack clips by the drawn arm set
import { ANIM_SETS } from '../src/config/anim.js';
import { ModelLibrary } from '../src/view/assets/ModelLibrary.js';
import { loadAnimLibrary } from '../src/anim/AnimLibrary.js';
import { ArmTracker } from '../src/anim/ArmTracker.js';
import { createArmInput, ARM_PHASE } from '../src/anim/armPhase.js';
import { COCKPIT_ARMS } from '../src/config/cockpit.js';
import { eyeLocal } from '../src/view/cockpit/AnimArms.js';   // [C58] cockpit eye of a type (data/models.json mechTypes.<id>.eye)
import { v2PartOptions } from '../src/view/assets/MechV2.js';            // [C62] V2 parts per faction
import { mechModelKey } from '../src/view/assets/mechModelKey.js';

const $ = (id) => document.getElementById(id);
const canvas = $('view');
const info = $('info');
const DT = 1 / ANIM_DEV.testTickHz;
const DEG = Math.PI / 180;
const PHASE_NAMES = Object.fromEntries(Object.entries(ARM_PHASE).map(([k, v]) => [v, k]));
const MARKS = ['raiseFrom', 'ready', 'hit', 'end'];
const MARK_COLORS = { raiseFrom: '#8aa0b8', ready: '#7fd07a', hit: '#ff6a4a', end: '#d0b060' };

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, ANIM_DEV.maxPixelRatio));
const scene = new THREE.Scene();
scene.background = new THREE.Color(ANIM_DEV.background);
const camera = new THREE.PerspectiveCamera(ANIM_DEV.fovDeg, 1, ANIM_DEV.near, ANIM_DEV.far);
camera.position.set(ANIM_DEV.cameraDistance * 0.7, ANIM_DEV.cameraHeight, -ANIM_DEV.cameraDistance * 0.7);
const headCamera = new THREE.PerspectiveCamera(ANIM_DEV.headFovDeg, 1, ANIM_DEV.near, ANIM_DEV.far);
const controls = new OrbitControls(camera, canvas);
controls.target.set(0, ANIM_DEV.cameraTargetY, 0);
controls.enableDamping = true;
scene.add(new THREE.HemisphereLight(MODEL_DEV.hemiSky, MODEL_DEV.hemiGround, MODEL_DEV.hemiIntensity));
const sun = new THREE.DirectionalLight(MODEL_DEV.sunColor, MODEL_DEV.sunIntensity);
sun.position.set(MODEL_DEV.sunDir.x, MODEL_DEV.sunDir.y, MODEL_DEV.sunDir.z).multiplyScalar(100);
scene.add(sun);
const ground = new THREE.Mesh(new THREE.PlaneGeometry(ANIM_DEV.groundSize, ANIM_DEV.groundSize),
  new THREE.MeshStandardMaterial({ color: ANIM_DEV.groundColor }));
ground.rotation.x = -Math.PI / 2;
scene.add(ground);
const grid = new THREE.GridHelper(ANIM_DEV.groundSize, ANIM_DEV.gridDivisions, ANIM_DEV.gridCenterColor, ANIM_DEV.gridColor);
grid.position.y = ANIM_DEV.gridLift;
scene.add(grid);

function resize() {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h, false);
  camera.aspect = headCamera.aspect = w / h;
  camera.updateProjectionMatrix();
  headCamera.updateProjectionMatrix();
  const tl = $('timeline');
  tl.width = tl.clientWidth * (window.devicePixelRatio || 1);
  tl.height = ANIM_DEV.timelineHeight * (window.devicePixelRatio || 1);
}
window.addEventListener('resize', resize);

// ---- emulated simulation arm (same rules as src/sim, see dev/anim-test.js) -------------------------------------------
let balance = null;
function fakeArm(type) {
  if (!type || type === 'none') return null;
  const id = Object.keys(balance.weapons).find((k) => balance.weapons[k].type === type && balance.weapons[k].playerUsable !== false);
  const w = balance.weapons[id];
  return {
    alive: true, raise: 0, raiseIdle: 0, swingTimer: -1, swingHeld: false, firedTick: -1, beamOn: false, cooldown: 0,
    weapon: { id, type, fireInterval: w.fireInterval ?? 0,
      raiseSeconds: w.raiseSeconds ?? balance.armRaise.raiseSeconds[type] ?? 0,
      windupSeconds: w.windupSeconds ?? balance.armRaise.windupSeconds?.[type] ?? 0 },
  };
}
function stepFake(arm, trigger, tick) {
  if (!arm) return;
  const w = arm.weapon;
  const R = balance.armRaise;
  if (trigger || arm.swingTimer >= 0) {
    arm.raiseIdle = 0;
    const r = w.raiseSeconds > 0 ? arm.raise + DT / w.raiseSeconds : 1;
    arm.raise = r >= 1 - 1e-6 ? 1 : r;
  } else {
    arm.raiseIdle += DT;
    if (arm.raise > 0 && arm.raiseIdle >= R.holdSeconds) arm.raise = Math.max(0, arm.raise - DT / R.lowerSeconds);
  }
  if (w.type === 'melee') {
    if (arm.cooldown > 0) arm.cooldown -= DT;
    const press = trigger && !arm.swingHeld;
    arm.swingHeld = trigger;
    if (arm.swingTimer < 0) { if (!press || arm.cooldown > 0) return; arm.swingTimer = w.windupSeconds; }
    else arm.swingTimer = Math.max(0, arm.swingTimer - DT);
    if (arm.swingTimer > 0 || arm.raise < 1) return;
    arm.swingTimer = -1; arm.firedTick = tick; arm.cooldown = w.fireInterval;
  } else if (w.type === 'laser') {
    arm.beamOn = trigger && arm.raise >= 1;
    if (arm.beamOn) arm.firedTick = tick;
  } else {
    arm.cooldown -= DT;
    if (!trigger || arm.raise < 1) { if (arm.cooldown < 0) arm.cooldown = 0; return; }
    if (arm.cooldown <= 0) { arm.firedTick = tick; arm.cooldown += w.fireInterval; }
  }
}

// ---- state --------------------------------------------------------------------------------------------------------
const state = {
  model: null, animator: null, lib: null, models: null, catalog: null, buildTicket: 0,   // [C62] catalog / async build guard
  arms: { armL: null, armR: null },
  hold: { armL: false, armR: false }, tapTicks: { armL: 0, armR: 0 },
  trackers: { armL: new ArmTracker(), armR: new ArmTracker() },
  inputs: { armL: createArmInput(), armR: createArmInput() },
  tick: 0, acc: 0, slow: 1, scrub: false, head: false, dragging: false,
};
const side = () => $('side').value;

/**
 * How far the head mesh reaches in front of the head node (m, rest pose): the head view camera sits just in front of it
 * (at the node origin it was inside the head, QA C57). C58 can take the same rule for the cockpit eye.
 */
function headReach(model) {
  if (!model.head) return 0;
  model.root.updateMatrixWorld(true);
  const p = model.head.getWorldPosition(new THREE.Vector3());
  const box = new THREE.Box3().setFromObject(model.head);
  return box.isEmpty() ? 0 : Math.max(0, p.z - box.min.z);   // the model faces -Z in the lab (rest root rotation)
}

/**
 * [C58] Eye check: rays from the cockpit eye (rest pose, head straight) over the view (COCKPIT_ARMS.anim.eyeCheck) against
 * the torso meshes - head subtree and glass materials skipped (the cabin itself). Front hits = own torso in view; a back
 * face first = the eye is INSIDE a mesh. Returns a text line (also in the console).
 */
function eyeCheck(model, eyeLocalPos) {
  const C = COCKPIT_ARMS.anim.eyeCheck;
  model.root.updateMatrixWorld(true);
  const meshes = [];
  const skipHead = new Set();
  model.head?.traverse((o) => skipHead.add(o));
  for (const c of model.torsoLean.children) {
    if (c === model.armL || c === model.armR) continue;
    c.traverse((o) => { if (o.isMesh && !skipHead.has(o) && !C.skipMaterial.test(o.material?.name ?? '')) meshes.push(o); });
  }
  const sides = meshes.map((m) => m.material.side);
  for (const m of meshes) m.material.side = THREE.DoubleSide;   // shared library materials: restored below
  const eye = eyeLocalPos.clone().applyMatrix4(model.torsoLean.matrixWorld);
  const q = model.torsoLean.getWorldQuaternion(new THREE.Quaternion());
  const tanV = Math.tan((C.fovDeg * DEG) / 2), tanW = tanV * C.aspect;
  const ray = new THREE.Raycaster();
  let front = 0, inside = 0, nearest = Infinity;
  const names = new Set();
  for (let j = 0; j < C.rows; j++) {
    for (let i = 0; i < C.cols; i++) {
      const dir = new THREE.Vector3((2 * i / (C.cols - 1) - 1) * tanW, (2 * j / (C.rows - 1) - 1) * tanV, -1).normalize().applyQuaternion(q);
      ray.set(eye, dir);
      const hit = ray.intersectObjects(meshes, false)[0];
      if (!hit) continue;
      names.add(hit.object.name);
      nearest = Math.min(nearest, hit.distance);
      const n = hit.face.normal.clone().transformDirection(hit.object.matrixWorld);
      if (n.dot(dir) > 0) inside++; else front++;
    }
  }
  meshes.forEach((m, k) => { m.material.side = sides[k]; });
  const total = C.rows * C.cols;
  const text = `eye ${eye.toArray().map((v) => v.toFixed(2)).join(', ')} m: ${total - front - inside}/${total} rays free, `
    + `${front} hit the torso, ${inside} from INSIDE${names.size ? ` (${[...names].join(', ')}, nearest ${nearest.toFixed(2)} m)` : ''}`;
  console.info(`[anim-lab] ${model.mechType.id} ${text}`);
  return text;
}

/** [C62] Fills the V2 part selects of the chosen type's faction (part ids with their own V2 file; Basic first) */
function fillParts() {
  const v2 = state.models.v2Data;
  const fac = state.catalog?.mechTypes?.[$('type').value]?.v2;
  const opt = v2PartOptions(v2, fac);
  const fill = (id, list) => {
    const sel = $(id);
    sel.length = 0;
    for (const p of list) sel.add(new Option(p.replace(/\.(legs|torso|arm)$/, ''), p));
  };
  fill('partLegs', opt.legs); fill('partTorso', opt.torso); fill('partArmL', opt.arm); fill('partArmR', opt.arm);
}

/** [C62] Model key of the selects (type + V2 parts), loaded on demand */
const selectedKey = () => mechModelKey($('type').value,
  { legs: $('partLegs').value, torso: $('partTorso').value, armL: $('partArmL').value, armR: $('partArmR').value });

async function buildMech() {
  const key = selectedKey();
  const ticket = ++state.buildTicket;
  info.textContent = `loading ${key}…`;
  await state.models.loadMech(key);   // [C62] only the four files of the selection
  if (ticket !== state.buildTicket) return;   // a newer selection came in meanwhile
  if (state.animator) { state.animator.dispose(); state.animator = null; }
  if (state.model) { state.model.dispose(); state.model = null; }
  const model = state.models.createMech(key, ANIM_DEV.teamColor);
  if (!model) { info.textContent = `${key}: not loaded (see console)`; return; }
  const v2w = model.mechType.v2?.warnings ?? [];
  if (v2w.length) console.warn(`[anim-lab] ${key}: V2 warnings`, v2w);
  scene.add(model.root);
  state.model = model;
  state.headReach = headReach(model);
  state.eye = eyeLocal(model.mechType, COCKPIT_ARMS.anim.eyeFallback, new THREE.Vector3());   // [C58]
  state.eyeReport = eyeCheck(model, state.eye);
  state.animator = state.lib.createAnimator(model);
  setWeapons();
  const b = state.lib.bindingFor(model);
  console.info(`[anim-lab] ${key}: unbound nodes`, b.unbound);
}

/** [C71] Arm set of a side: the select, or '(model)' = the set of the V2 arm the model draws (as the game) */
const MODEL_SET = 'model';
const setOf = (s) => {
  const v = $(s === 'armL' ? 'setL' : 'setR').value;
  return v === MODEL_SET ? armSetOf(state.model?.mechType, s) : v;
};
/** [C71] Where the side's clips come from, as text: set -> clip set (source, measured / auto sections) */
function attackText(s) {
  const a = state.animator?.attackInfo(s);
  if (!a) return `${s}: -`;
  const dest = a.source === 'type' ? `weapons.${state.animator.arms[s].type}.${s}` : a.source === 'none' ? '-' : `sets.${a.clipSet}.${s}`;
  return `${s}: set ${setOf(s) ?? '?'} -> ${a.clipSet ?? '-'} (${a.source}, ${a.sections ?? 'no'} sections) = ${dest}`;
}

function setWeapons() {
  const wl = $('weaponL').value, wr = $('weaponR').value;
  state.animator.setWeapons(wl === 'none' ? null : wl, wr === 'none' ? null : wr, setOf('armL'), setOf('armR'));
  state.arms.armL = fakeArm(wl);
  state.arms.armR = fakeArm(wr);
  for (const s of ['armL', 'armR']) state.trackers[s].reset();
  state.tick = 0;
  buildMarkFields();
}

// ---- marks editor / time line -------------------------------------------------------------------------------------
function buildMarkFields() {
  const box = $('marks');
  box.textContent = '';
  const mark = state.animator?.mark(side());
  if (!mark) { $('json').value = '(no clip on this side)'; return; }
  for (const k of MARKS) {
    const label = document.createElement('label');
    label.innerHTML = `<span style="min-width:0;color:${MARK_COLORS[k]}">${k}</span>`;
    const input = document.createElement('input');
    input.type = 'number'; input.step = '0.01'; input.min = '0'; input.value = String(mark[k]);
    const set = (v) => { mark[k] = v; mark.sections = sectionsFromMarks(mark, !!mark.sections?.windup); showJson(); };
    input.addEventListener('input', () => { const v = Number(input.value); if (Number.isFinite(v)) set(v); });
    // re-measure: scrub the time line to the pose, then take its time for this mark
    const take = document.createElement('button');
    take.textContent = '← scrub';
    take.title = 'set this mark to the scrubbed clip time';
    take.addEventListener('click', () => {
      const t = state.animator?.scrub[side()];
      if (!(t >= 0)) return;
      const v = Number(t.toFixed(ANIM_SOURCE.sectionDecimals));
      input.value = String(v);
      set(v);
    });
    label.appendChild(input);
    label.appendChild(take);
    box.appendChild(label);
  }
  showJson();
}
/**
 * The side's clip entry as it belongs into data/animation.json weapons.<type>.<side>[i] or [C71] sets.<Set>.<side>[i]
 * (destination: the info line "clips"); an automatic entry loses origin.auto (pasted = measured)
 */
function showJson() {
  const mark = state.animator?.mark(side());
  if (!mark) { $('json').value = ''; return; }
  const entry = { clip: mark.clip, sections: sectionsFromMarks(mark, !!mark.sections?.windup) };
  if (mark.origin) {
    const { auto, ...origin } = mark.origin;
    entry.origin = origin;
  }
  $('json').value = JSON.stringify(entry);
}
/** Re-measures the source reference of every used clip from the loaded skeleton (new data.clips) + the load warnings */
function showSources() {
  const lib = state.lib;
  const names = new Set(['stand', 'walk', 'run'].map((k) => lib.data.locomotion[k]));
  for (const { entry } of clipEntries(lib.data)) names.add(entry.clip);   // [C71] weapons + measured sets
  // [C71] + the clips the current sides play (an automatic set has no reference yet: measure it, then paste both)
  for (const s of ['armL', 'armR']) for (const e of state.animator?.attackInfo(s)?.entries ?? []) names.add(e.clip);
  const clips = {};
  for (const n of names) {
    const c = lib.clips.get(n);
    clips[n] = c ? roundFingerprint(clipFingerprint(c), lib.data.skeleton) : 'MISSING in the skeleton';
  }
  const lines = Object.entries(clips).map(([n, v]) => `    ${JSON.stringify(n)}: ${JSON.stringify(v)}`);
  const warn = lib.sourceWarnings.length ? lib.sourceWarnings.map((w) => `// ${w}`).join('\n') : '// load: every clip matches its reference';
  $('json').value = `${warn}\n  "clips": {\n${lines.join(',\n')}\n  }`;
}
function drawTimeline() {
  const tl = $('timeline');
  const g = tl.getContext('2d');
  const W = tl.width, H = tl.height;
  g.clearRect(0, 0, W, H);
  const a = state.animator;
  const mark = a?.mark(side());
  const dur = a?.clipDuration(side()) ?? 0;
  if (!mark || dur <= 0) return;
  const x = (t) => (t / dur) * W;
  g.fillStyle = '#33373b';
  g.fillRect(x(mark.raiseFrom), 0, x(mark.ready) - x(mark.raiseFrom), H);
  g.fillStyle = '#3d3530';
  g.fillRect(x(mark.hit), 0, x(mark.end) - x(mark.hit), H);
  for (const k of MARKS) {
    g.fillStyle = MARK_COLORS[k];
    g.fillRect(x(mark[k]) - 1, 0, 2, H);
  }
  const pose = a.pose(side());
  g.fillStyle = '#ffffff';
  g.fillRect(x(pose.timeA) - 1.5, H * 0.35, 3, H * 0.65);
  if (pose.mixB > 0) { g.fillStyle = `rgba(255,255,255,${pose.mixB})`; g.fillRect(x(pose.timeB) - 1.5, H * 0.35, 3, H * 0.65); }
  g.fillStyle = '#c8ccd0';
  g.font = `${Math.round(H * 0.28)}px ui-monospace, monospace`;
  g.fillText(`${dur.toFixed(2)} s`, W - H * 1.6, H * 0.3);
}
function timelinePick(e) {
  const tl = $('timeline');
  const r = tl.getBoundingClientRect();
  const dur = state.animator?.clipDuration(side()) ?? 0;
  const t = Math.max(0, Math.min(dur, ((e.clientX - r.left) / r.width) * dur));
  state.animator.scrub[side()] = t;
}

// ---- UI -----------------------------------------------------------------------------------------------------------
function toggle(btn, on) { btn.classList.toggle('on', on); }
function wire() {
  $('type').addEventListener('change', () => { fillParts(); buildMech(); });
  for (const id of ['partLegs', 'partTorso', 'partArmL', 'partArmR']) $(id).addEventListener('change', buildMech);   // [C62]
  $('weaponL').addEventListener('change', setWeapons);
  $('weaponR').addEventListener('change', setWeapons);
  $('setL').addEventListener('change', setWeapons);   // [C71]
  $('setR').addEventListener('change', setWeapons);
  $('side').addEventListener('change', buildMarkFields);
  for (const id of ['speed', 'pitch', 'twist']) {
    $(id).addEventListener('input', () => { $(`${id}V`).textContent = id === 'speed' ? $(id).value : `${$(id).value}°`; });
  }
  $('hold').addEventListener('click', () => { const s = side(); state.hold[s] = !state.hold[s]; toggle($('hold'), state.hold[s]); });
  $('tap').addEventListener('click', () => { state.tapTicks[side()] = 2; });
  $('both').addEventListener('click', () => {
    const on = !(state.hold.armL && state.hold.armR);
    state.hold.armL = state.hold.armR = on;
    toggle($('both'), on); toggle($('hold'), on);
  });
  $('scrub').addEventListener('click', () => {
    state.scrub = !state.scrub;
    toggle($('scrub'), state.scrub);
    if (!state.scrub) { state.animator.scrub.armL = -1; state.animator.scrub.armR = -1; }
    else state.animator.scrub[side()] = state.animator.mark(side())?.ready ?? 0;
  });
  $('variant').addEventListener('click', () => {
    const a = state.animator;
    a.setVariant(side(), a.variantIndex(side()) + 1);
    buildMarkFields();
  });
  $('sources').addEventListener('click', showSources);
  $('headView').addEventListener('click', () => { state.head = !state.head; toggle($('headView'), state.head); });
  $('slow').addEventListener('click', () => { state.slow = state.slow === 1 ? ANIM_DEV.slowFactor : 1; toggle($('slow'), state.slow !== 1); });
  const tl = $('timeline');
  tl.addEventListener('pointerdown', (e) => { if (!state.scrub) return; state.dragging = true; tl.setPointerCapture(e.pointerId); timelinePick(e); });
  tl.addEventListener('pointermove', (e) => { if (state.dragging) timelinePick(e); });
  tl.addEventListener('pointerup', () => { state.dragging = false; });
}

// ---- loop ---------------------------------------------------------------------------------------------------------
const _head = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _q = new THREE.Quaternion();
let last = performance.now();
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(ANIM_DEV.maxFrameDt, (now - last) / 1000) * state.slow;
  last = now;
  const a = state.animator;
  const model = state.model;
  if (a && model) {
    state.acc += dt;
    while (state.acc >= DT) {
      state.acc -= DT;
      state.tick++;
      for (const s of ['armL', 'armR']) {
        const trig = state.hold[s] || state.tapTicks[s] > 0;
        if (state.tapTicks[s] > 0) state.tapTicks[s]--;
        stepFake(state.arms[s], trig, state.tick);
        state.trackers[s].observe(state.arms[s], state.tick);
      }
    }
    const alpha = state.acc / DT;
    for (const s of ['armL', 'armR']) state.trackers[s].fill(state.inputs[s], alpha, DT);
    model.setYaw(0, Number($('twist').value) * DEG);
    a.update(dt, Number($('speed').value), Number($('pitch').value) * DEG, state.inputs.armL, state.inputs.armR);
    // let the mech walk on the spot: the grid moves under it (the clips do not move the root)
    grid.position.z = (grid.position.z + Number($('speed').value) * dt) % (ANIM_DEV.groundSize / ANIM_DEV.gridDivisions);
    drawTimeline();
    const lines = [];
    for (const s of ['armL', 'armR']) {
      const p = a.pose(s);
      const arm = state.arms[s];
      lines.push(`${s} ${arm ? arm.weapon.id : '-'} v${a.variantIndex(s) + 1}/${a.variantCount(s)}  ${PHASE_NAMES[p.phase]}`
        + `  w ${p.weight.toFixed(2)}  t ${p.timeA.toFixed(3)}${p.mixB > 0 ? ` -> ${p.timeB.toFixed(3)} (${p.mixB.toFixed(2)})` : ''}`
        + (arm ? `\n   raise ${arm.raise.toFixed(2)} swing ${arm.swingTimer.toFixed(2)} fired ${arm.firedTick} beam ${arm.beamOn}` : ''));
    }
    lines.push(`clips ${attackText('armL')}\n      ${attackText('armR')}`);   // [C71]
    const w = a.locoW;
    lines.push(`stand ${w[0].toFixed(2)} walk ${w[1].toFixed(2)} run ${w[2].toFixed(2)}  cycle ${a.phase.toFixed(2)}`);
    if (state.eyeReport) lines.push(state.eyeReport);   // [C58]
    info.textContent = lines.join('\n');
  }
  controls.update();
  if (state.head && model) {
    // [C58] the cockpit eye of the type (data/models.json eye, as AnimArms), riding the animated torso (cabinMotion 1)
    model.root.updateMatrixWorld(true);
    _head.copy(state.eye).applyMatrix4(model.torsoLean.matrixWorld);
    model.torsoLean.getWorldQuaternion(_q);
    headCamera.position.copy(_head);
    headCamera.quaternion.copy(_q);
    if (model.head) model.head.visible = false;   // [C58 QA] the eye sits inside the head (hidden in the game too)
    renderer.render(scene, headCamera);
    if (model.head) model.head.visible = true;
  } else {
    renderer.render(scene, camera);
  }
}

async function main() {
  balance = await fetch('../data/balance.json').then((r) => r.json());
  state.models = new ModelLibrary();
  // [C62] only the catalog + V2 data up front; each selection loads its four part files (buildMech)
  const [catalog, , lib] = await Promise.all([state.models.loadCatalog(), state.models.loadV2Data(), loadAnimLibrary()]);
  if (!lib) { info.textContent = 'animation library failed to load (see console)'; return; }
  state.lib = lib;
  state.catalog = catalog;
  for (const id of Object.keys(catalog?.mechTypes ?? {})) $('type').add(new Option(id, id));
  fillParts();
  const weapons = ['none', ...Object.keys(lib.data.weapons).filter((k) => !k.startsWith('_'))];
  for (const id of ['weaponL', 'weaponR']) for (const w of weapons) $(id).add(new Option(w, w));
  // [C71] arm sets: '(model)' first, then every set with clips in the skeleton or an arm part in data/rts/stats.json
  const sets = new Set();
  for (const n of lib.clips.keys()) {
    if (n.startsWith(ANIM_SETS.clipPrefix)) sets.add(n.slice(ANIM_SETS.clipPrefix.length, n.indexOf('_')));
  }
  for (const [s, p] of Object.entries(lib.stats?.parts ?? {})) if (p?.arm) sets.add(s);
  for (const id of ['setL', 'setR']) {
    $(id).add(new Option('(model)', MODEL_SET));
    for (const s of [...sets].sort()) $(id).add(new Option(s, s));
  }
  $('weaponL').value = 'rapid';
  $('weaponR').value = 'melee';
  wire();
  resize();
  buildMech();
  window.steelMenCrew = { ...(window.steelMenCrew ?? {}), animLab: { state, lib, scene } };
  requestAnimationFrame(frame);
}

main().catch((err) => { info.textContent = String(err?.stack ?? err); console.error(err); });
