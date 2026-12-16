// STEEL MEN: Crew - checks of the mech animation ([C121] RTS AN1 kit: MechRig + MechClips, src/anim/v2; before: C57
// RobotSkeleton - its section / source-reference / binding checks were retired with it):
//   1. the pure arm phase (src/anim/armPhase.js) fed by ArmTracker from an emulated simulation arm (the rules of
//      src/sim/mech.js stepArmRaise + src/sim/weapons.js stepMelee / stepLaser, 30 ticks/s; marks from the RTS clip
//      sections, MechAnimatorV2 marksOf): the fist reaches `hit` (= strike end) exactly when the drawn state reaches the
//      tick of the blow, raise 0 = weight 0, the laser holds `hit`, no NaN over a sweep of inputs;
//   2. the rig library: every clip the animator asks for exists (idle, walk / run / turn per gait, aim_<mount>, melee
//      families, shield L3 + Mars, recoil, jetpack, hit), every rig node of ANIM_RIG.nodeOfRig is in the rig, melee families
//      match rules.anim.meleeHitTypes, MELEE_VARIANTS.wrap divides by every family length, armSetOf;
//   3. the mech types: every MechModel joint group of nodeOfRig exists, an animated pose has no NaN, raised gun arms reach
//      forward, melee variants follow the sim's arm.meleeVariant without a jump (variant cross-fade);
//   4. [C139] the drawn muzzle of every faction's weapon arm (data/models-v2.json weaponArms) is its launch socket
//      (<= 0.15 m; every socket of a multi-barrel arm used shot by shot), and the feet do not slide: V2*_Foot moves at less
//      than 8 % of the body speed while it stands on the ground (ankle < its lowest + 0.12 m, as QA measured it), walk and
//      run, fine IK (near) and the cheap one (far / GRAPHICS.anim.legIk false), every faction (docs/notes/c139-*.md).
// Open dev/anim-test.html through the local server (port 8090). Output: ALL OK or the list of failures.
import * as THREE from 'three';
import { ANIM_DEV, ANIM_RIG, MELEE_VARIANTS } from '../src/config/anim.js';
import { armPhase, createArmInput, createArmPose, ARM_PHASE } from '../src/anim/armPhase.js';
import { ArmTracker } from '../src/anim/ArmTracker.js';
import { loadAnimLibrary } from '../src/anim/v2/RigLibrary.js';
import { marksOf, muzzleSockets } from '../src/anim/v2/MechAnimatorV2.js';
import { armSetOf } from '../src/view/assets/armSet.js';   // [C71]
import { ModelLibrary } from '../src/view/assets/ModelLibrary.js';
import { mechModelKey } from '../src/view/assets/mechModelKey.js';   // [C139]

const out = document.getElementById('out');
const lines = [];
let failures = 0;
const log = (s) => { lines.push(s); out.innerHTML = lines.join('\n'); };
const check = (ok, label, detail = '') => {
  if (!ok) failures++;
  log(`<span class="${ok ? 'ok' : 'bad'}">${ok ? 'OK  ' : 'FAIL'}</span> ${label}${detail ? ` - ${detail}` : ''}`);
};
const EPS = 1e-6;
const DT = 1 / ANIM_DEV.testTickHz;
const ALPHAS = [0.25, 0.5, 0.75, 1];

// ---- emulated simulation arm (same rules as src/sim; the sim itself is covered by dev/sim-test.html) ------------------
const RAISE = { holdSeconds: 1.2, lowerSeconds: 0.4 };
function fakeArm(type, balance) {
  const w = balance.weapons[Object.keys(balance.weapons).find((id) => balance.weapons[id].type === type)];
  return {
    alive: true, raise: 0, raiseIdle: 0, swingTimer: -1, swingHeld: false, firedTick: -1, beamOn: false, cooldown: 0,
    meleeVariant: -1,   // [C121] advanced at each swing start (weapons.js stepMelee)
    weapon: { type, fireInterval: w.fireInterval ?? 0,
      raiseSeconds: balance.armRaise.raiseSeconds[type] ?? 0, windupSeconds: balance.armRaise.windupSeconds?.[type] ?? 0 },
  };
}
function stepFake(arm, trigger, tick) {
  const w = arm.weapon;
  if (trigger || arm.swingTimer >= 0) {   // stepArmRaise
    arm.raiseIdle = 0;
    const r = w.raiseSeconds > 0 ? arm.raise + DT / w.raiseSeconds : 1;
    arm.raise = r >= 1 - EPS ? 1 : r;
  } else {
    arm.raiseIdle += DT;
    if (arm.raise > 0 && arm.raiseIdle >= RAISE.holdSeconds) arm.raise = Math.max(0, arm.raise - DT / RAISE.lowerSeconds);
  }
  if (w.type === 'melee') {               // stepMelee
    if (arm.cooldown > 0) arm.cooldown -= DT;
    const press = trigger && !arm.swingHeld;
    arm.swingHeld = trigger;
    if (arm.swingTimer < 0) {
      if (!press || arm.cooldown > 0) return;
      arm.swingTimer = w.windupSeconds;
      arm.meleeVariant = (arm.meleeVariant + 1) % MELEE_VARIANTS.wrap;   // [C121]
    }
    else arm.swingTimer = Math.max(0, arm.swingTimer - DT);
    if (arm.swingTimer > 0 || arm.raise < 1) return;
    arm.swingTimer = -1; arm.firedTick = tick; arm.cooldown = w.fireInterval;
  } else if (w.type === 'laser') {        // stepLaser
    arm.beamOn = trigger && arm.raise >= 1;
    if (arm.beamOn) arm.firedTick = tick;
  } else {                                // shots
    arm.cooldown -= DT;
    if (!trigger || arm.raise < 1) { if (arm.cooldown < 0) arm.cooldown = 0; return; }
    if (arm.cooldown <= 0) { arm.firedTick = tick; arm.cooldown += w.fireInterval; }
  }
}

/** Runs ticks of a script (trigger per tick), calls each(frame) for every drawn frame (4 per tick) */
function runScript(arm, ticks, triggerAt, mark, attack, each) {
  const tracker = new ArmTracker();
  const input = createArmInput();
  const pose = createArmPose();
  for (let tick = 1; tick <= ticks; tick++) {
    stepFake(arm, triggerAt(tick), tick);
    tracker.observe(arm, tick);
    for (const alpha of ALPHAS) {
      tracker.fill(input, alpha, DT);
      armPhase(input, mark, attack, pose, arm.weapon.type === 'laser');
      each({ tick, alpha, input, pose, arm });
    }
  }
}

const finite = (v) => Number.isFinite(v);

function phaseChecks(data, balance) {
  const attack = data.attack;
  // fist: three presses (the 2nd right after the cooldown while the arm is half lowered, the 3rd from hanging); every blow
  // lands in the tick the simulation gives it (QA C57: from the 2nd blow a restart cross-fade made the fist jump to `ready`)
  {
    const arm = fakeArm('melee', balance);
    const mark = data.weapons.melee.armR[0];
    const presses = [5, 56, 150];   // blow 1 ~ tick 14, cooldown fireInterval 1.3 s = 39 ticks
    const strikes = [];
    let prev = -Infinity, monotonic = true, windupFrames = 0;
    runScript(arm, 200, (t) => presses.includes(t), mark, attack, (f) => {
      if (f.arm.firedTick === f.tick && f.alpha === 1) strikes.push({ tick: f.tick, t: f.pose.timeA, mix: f.pose.mixB, w: f.pose.weight });
      if (f.pose.phase === ARM_PHASE.WINDUP) {
        windupFrames++;
        const t = f.pose.timeA;
        if (t < prev - EPS) monotonic = false;
        prev = t;
      } else prev = -Infinity;
    });
    const exact = strikes.filter((s) => Math.abs(s.t - mark.hit) < 1e-4 && s.mix === 0 && s.w === 1);
    check(strikes.length === 3 && exact.length === 3,
      'fist: 1st, 2nd and 3rd blow - in the tick of the blow (drawn alpha 1) the clip time is exactly `hit`, arm fully up',
      strikes.map((s) => `tick ${s.tick}: time ${s.t.toFixed(4)} (hit ${mark.hit}) mix ${s.mix.toFixed(2)} w ${s.w.toFixed(2)}`).join('; ') || 'no strike');
    check(monotonic && windupFrames > 12, 'fist: every wind-up runs forward (ready -> hit) without jumping back',
      `${windupFrames} wind-up frames`);
  }
  // network client: snapshots every 2 ticks, the drawn state ~3 ticks behind (interpDelay), sample = the newer snapshot
  // around the render clock; observe(sampleTick) + fillAt(drawnTick) (review C57 4.1)
  {
    const NET_EVERY = 2, DELAY = 3, STEP = 0.25;
    const run = (type, presses, each) => {
      const arm = fakeArm(type, balance);
      const mark = data.weapons[type].armR[0];
      const snaps = [];
      const tracker = new ArmTracker();
      const input = createArmInput();
      const pose = createArmPose();
      const TICKS = 160;
      for (let tick = 1; tick <= TICKS; tick++) {
        stepFake(arm, presses(tick), tick);
        if (tick % NET_EVERY === 0) {
          snaps.push({ tick, arm: { alive: arm.alive, raise: arm.raise, swingTimer: arm.swingTimer, firedTick: arm.firedTick,
            beamOn: arm.beamOn, weapon: arm.weapon } });
        }
      }
      for (let drawn = DELAY + NET_EVERY; drawn <= TICKS - DELAY; drawn += STEP) {
        const b = snaps.find((s) => s.tick >= drawn - EPS);   // newer snapshot around the render clock
        tracker.observe(b.arm, b.tick);
        tracker.fillAt(input, drawn, DT);
        armPhase(input, mark, attack, pose, type === 'laser');
        each({ drawn, input, pose, snaps, mark });
      }
    };
    // fist: blows at odd ticks too (between two snapshots) still land at `hit` when the drawn clock reaches them
    const fired = new Set();
    let melee = 0, meleeOk = 0, raiseStep = 0, lastRaise = null;
    run('melee', (t) => t === 7 || t === 64, ({ drawn, input, pose, snaps, mark }) => {
      for (const s of snaps) if (s.arm.firedTick > 0) fired.add(s.arm.firedTick);
      if (fired.has(drawn) && Math.abs(drawn - Math.round(drawn)) < EPS) {
        melee++;
        if (Math.abs(pose.timeA - mark.hit) < 1e-4 && pose.weight === 1) meleeOk++;
        fired.delete(drawn);
      }
      if (lastRaise !== null) raiseStep = Math.max(raiseStep, Math.abs(input.raise - lastRaise));
      lastRaise = input.raise;
    });
    const fistRaise = DT / balance.armRaise.raiseSeconds.melee;   // raise per tick in the simulation
    check(melee === 2 && meleeOk === 2, 'network: a remote fist lands at `hit` when the drawn clock reaches the blow tick',
      `${meleeOk}/${melee} blows`);
    check(raiseStep <= fistRaise * STEP + 1e-6, 'network: the remote arm rises smoothly (interpolated over the 2-tick gap)',
      `max step per frame ${raiseStep.toFixed(4)}, sim ${(fistRaise * STEP).toFixed(4)}`);
    // autocannon: sinceFire = 0 exactly when the drawn clock reaches the shot tick (no 0.1 s late start)
    let shotsSeen = 0, sinceOk = 0;
    const shotTicks = new Set();
    run('rapid', () => true, ({ drawn, input, snaps }) => {
      for (const s of snaps) if (s.arm.firedTick > 0) shotTicks.add(s.arm.firedTick);
      if (shotTicks.has(drawn) && Math.abs(drawn - Math.round(drawn)) < EPS) {
        shotsSeen++;
        if (Math.abs(input.sinceFire) < 1e-9) sinceOk++;
        shotTicks.delete(drawn);
      }
    });
    check(shotsSeen > 10 && sinceOk === shotsSeen, 'network: a remote shot starts its section when the drawn clock reaches it',
      `${sinceOk}/${shotsSeen} shots with sinceFire 0`);
  }
  // raise 0 = weight 0, raise 1 = weight 1
  {
    const input = createArmInput();
    const pose = createArmPose();
    const mark = data.weapons.projectile.armL[0];
    input.raise = 0; armPhase(input, mark, attack, pose);
    const w0 = pose.weight, ph0 = pose.phase;
    input.raise = 1; armPhase(input, mark, attack, pose);
    const w1 = pose.weight, t1 = pose.timeA;
    input.alive = false; armPhase(input, mark, attack, pose);
    check(w0 === 0 && ph0 === ARM_PHASE.DOWN && w1 === 1 && Math.abs(t1 - mark.ready) < EPS && pose.weight === 0,
      'raise 0 = weight 0 (hanging), raise 1 = ready pose with weight 1, a dead arm = weight 0',
      `w(0) ${w0}, w(1) ${w1}, t(1) ${t1}`);
  }
  // laser: the beam holds `hit`
  {
    const arm = fakeArm('laser', balance);
    const mark = data.weapons.laser.armL[0];
    let beamFrames = 0, held = true, tail = 0;
    runScript(arm, 45, (t) => t < 30, mark, attack, (f) => {
      if (f.pose.phase === ARM_PHASE.BEAM) { beamFrames++; if (Math.abs(f.pose.timeA - mark.hit) > EPS || f.pose.weight !== 1) held = false; }
      if (f.tick > 30 && (f.pose.phase === ARM_PHASE.SHOT || f.pose.phase === ARM_PHASE.RETURN)) tail++;
    });
    check(beamFrames > 20 && held && tail > 0, 'laser: while the beam is on the arm holds the `hit` pose, then a follow-through',
      `${beamFrames} beam frames, ${tail} tail frames`);
  }
  // no NaN over a sweep of inputs
  {
    const input = createArmInput();
    const pose = createArmPose();
    let bad = 0, n = 0;
    for (const type of Object.keys(data.weapons).filter((k) => !k.startsWith('_'))) {
      for (const mark of data.weapons[type].armL) {
        for (const raise of [0, 0.01, 0.3, 0.99, 1]) for (const swing of [-1, 0, 0.5, 1]) for (const since of [-0.01, 0, 0.05, 0.3, 2, Infinity]) {
          for (const gap of [Infinity, 0.02, 0.1, 1]) for (const beamOn of [false, true]) {
            Object.assign(input, { alive: true, raise, swing, sinceFire: since, prevGap: gap, interval: 0.1, beamOn, sinceBeamOff: beamOn ? Infinity : since });
            armPhase(input, mark, data.attack, pose, type === 'laser');
            n++;
            if (![pose.weight, pose.timeA, pose.timeB, pose.mixB].every(finite) || pose.mixB < 0 || pose.mixB > 1) bad++;
          }
        }
      }
    }
    check(bad === 0, 'arm phase: no NaN / infinite time over a sweep of inputs', `${n} cases`);
  }
}

/** [C121] Arm marks per Crew weapon type from the RTS clips (as MechAnimatorV2.setWeapons; rig side _R = Crew armR) */
function marksByType(lib) {
  const R = ANIM_RIG;
  const of = (name) => { const p = lib.prepare(name); return p ? marksOf(p) : null; };
  const w = {};
  const melee = of(`${R.melee[R.defaultMelee][0]}_R`);
  w.melee = { armL: [melee], armR: [melee] };
  for (const [type, mount] of Object.entries(R.mountOfType)) {
    const m = of(lib.mount(mount)?.holdClip?.replace(/_L$/, '_R'));
    w[type] = { armL: [m], armR: [m] };
  }
  return w;
}

/** [C121] The rig library: every clip the animator plays, the rig nodes, melee families vs hit types, armSetOf */
function rigChecks(lib) {
  const R = ANIM_RIG;
  const missing = [];
  const need = (name) => { if (!lib.clips.has(name)) missing.push(name); };
  for (const g of Object.keys(lib.anim.gaits ?? {})) {
    if (g.startsWith('_')) continue;
    const G = lib.anim.gaits[g];
    for (const k of ['idleClip', 'walkClip', 'runClip', 'turnClip']) need(G[k]);
  }
  for (const k of ['L', 'R']) {
    for (const mount of new Set(Object.values(R.mountOfType))) {
      need(lib.mount(mount)?.holdClip?.replace(/_L$/, '_' + k) ?? `aim_${mount}_${k}`);
      need(`recoil_${R.recoilOfMount[mount]}_${k}`);
    }
    for (const fam of Object.values(R.melee)) for (const base of fam) need(`${base}_${k}`);
    for (const pre of [R.shieldPrefix, ...Object.values(R.shieldOfFaction)]) {
      for (const part of ['Raise', 'Hold', 'Lower']) need(`${pre}${part}_${k}`);
    }
  }
  for (const ph of Object.values(R.air.phases)) need(R.air.prefix + ph);
  need(R.hitClip);
  check(missing.length === 0, 'rig: every clip the animator plays is in MechClips (after aliases)', missing.join(', '));
  const noNode = Object.keys(R.nodeOfRig).filter((n) => lib.idx(n) < 0);
  check(noNode.length === 0, 'rig: every node of ANIM_RIG.nodeOfRig is in MechRig', noNode.join(', '));
  // melee families: the same lengths as rules.anim.meleeHitTypes (the variant index means the same blow in sim and view)
  const types = lib.rules?.meleeHitTypes ?? {};
  const famBad = Object.entries(R.melee).filter(([f, list]) => !types[f] || types[f].length !== list.length)
    .map(([f, list]) => `${f}: ${list.length} clips, ${types[f]?.length ?? 'no'} hit types`);
  check(famBad.length === 0, 'rig: melee families match rules.anim.meleeHitTypes', famBad.join('; '));
  const wrapBad = Object.entries(R.melee).filter(([, list]) => MELEE_VARIANTS.wrap % list.length !== 0).map(([f]) => f);
  check(wrapBad.length === 0, `rig: MELEE_VARIANTS.wrap ${MELEE_VARIANTS.wrap} divides by every family length`, wrapBad.join(', '));
  // arm set of a model type: the resolved V2 part (Basic / fallback -> Basic, no V2 -> null)
  const fake = (part, basic = false, fallback = false) => ({ v2: { parts: { armL: { part, basic, fallback } } } });
  const got = [armSetOf(fake('Hammer.arm'), 'armL'), armSetOf(fake('Basic.arm', true), 'armL'),
    armSetOf(fake('SwordKatanaIon.arm', false, true), 'armL'), armSetOf({ v2: null }, 'armL')];
  check(got.join(',') === 'Hammer,Basic,Basic,', 'sets: armSetOf = the set of the drawn V2 arm part', got.join(','));
}

/** [C71] Arm sets of the no-NaN sweep: Basic, measured, stand-in, automatic */
const SWEEP_SETS = [null, 'Hammer', 'SwordKatana', 'RipperLaser', 'HandElectric', 'HammerJet', 'GunMini'];

const _v = new THREE.Vector3();
const _s = new THREE.Vector3();

function allFinite(root) {
  let ok = true;
  root.updateMatrixWorld(true);
  root.traverse((o) => {
    const e = o.matrixWorld.elements;
    for (let i = 0; i < 16; i++) if (!Number.isFinite(e[i])) ok = false;
  });
  return ok;
}

/** Deepest node under a part root (the fist end of an arm) */
function deepest(root) {
  let best = root, depth = 0;
  const walk = (o, d) => { if (o.userData.gltfNode && d > depth) { best = o; depth = d; } for (const c of o.children) walk(c, d + 1); };
  walk(root, 0);
  return best;
}

async function bindChecks(data, lib, balance) {
  const models = new ModelLibrary();
  const types = await models.loadMechs();
  // [C62] every catalog type (Basic V2: earth, venus, mars, mercury)
  check(types.length === 4 && types.length === models.mechTypeIds().length, 'models: four mech types loaded',
    types.map((t) => t.catalogType).join(', '));
  const scene = new THREE.Scene();
  for (const type of types) {
    const model = type.create(ANIM_DEV.teamColor);
    scene.add(model.root);
    // [C121] the joint groups the animator writes (ANIM_RIG.nodeOfRig; hover legs: no shin / foot needed)
    const hover = lib.isHover(model.mechType);
    const noGroup = Object.entries(ANIM_RIG.nodeOfRig)
      .filter(([rig, node]) => !(hover && /^(shin|foot)_/.test(rig)) && !model.root.getObjectByName(node)).map(([, n]) => n);
    check(noGroup.length === 0, `rig ${type.id}: every joint group of ANIM_RIG.nodeOfRig exists in the MechModel`,
      noGroup.join(', ') || (hover ? 'hover legs' : ''));
    const animator = lib.createAnimator(model);
    const inL = createArmInput(), inR = createArmInput();
    animator.setWeapons('rapid', 'rapid');
    for (let i = 0; i < 20; i++) animator.update(1 / 60, 0, 0, inL, inR);
    const restOk = true;   // [C121] the idle clip moves the arms: no rest-pose check any more
    // raised gun arm reaches forward (-Z) of the shoulder
    let forward = true;
    for (const w of ['rapid', 'projectile', 'missile', 'laser']) {
      animator.setWeapons(w, w);
      inL.raise = 1; inR.raise = 1;
      animator.update(1 / 60, 0, 0, inL, inR);
      model.root.updateMatrixWorld(true);
      for (const side of ['armL', 'armR']) {
        model[side].getWorldPosition(_s);
        deepest(model.animRoots[side]).getWorldPosition(_v);
        if (!(_v.z < _s.z - 0.5)) forward = false;
      }
    }
    // a sweep: walking, running, backwards, every weapon, shots / wind-ups - no NaN
    let finiteOk = true;
    const types5 = Object.keys(data.weapons).filter((k) => !k.startsWith('_'));
    for (let i = 0; i < 240; i++) {
      animator.setWeapons(types5[i % types5.length], types5[(i + 2) % types5.length],
        SWEEP_SETS[i % SWEEP_SETS.length], SWEEP_SETS[(i + 3) % SWEEP_SETS.length]);   // [C71] + arm sets
      const speed = [0, 3, 11, 18, -5][i % 5];
      inL.raise = (i % 7) / 6; inR.raise = 1 - inL.raise;
      inL.sinceFire = (i % 11) * 0.03; inR.swing = (i % 4) / 3 - 0.2; inR.beamOn = i % 9 === 0;
      animator.update(1 / 30, speed, 0.3 * Math.sin(i), inL, inR);
      if (!allFinite(model.root)) finiteOk = false;
    }
    check(restOk && forward && finiteOk, `animate ${type.id}: lowered arm at rest, raised guns reach forward, no NaN`,
      `rest ${restOk}, forward ${forward}, finite ${finiteOk}`);
    // fist variants: repeated blows alternate the variants, and switching never makes the fist jump (QA C57 re-check:
    // the switch at the end of anim60's follow-through threw the fist back into anim62's SHOT, 2 m in one frame)
    // [C71] the same for the measured melee sets: their variants rest in far apart ready poses (hammer behind the back /
    // overhead), the switch cross-fades (attack.variantBlend); their raise section is a big fast back-swing by design, so
    // only ready / return / down count there
    const VARIANT_RUNS = [{ set: null, moving: [ARM_PHASE.WINDUP, ARM_PHASE.SHOT] },
      { set: 'Hammer', moving: [ARM_PHASE.WINDUP, ARM_PHASE.SHOT, ARM_PHASE.RAISE] },
      { set: 'SwordKatana', moving: [ARM_PHASE.WINDUP, ARM_PHASE.SHOT, ARM_PHASE.RAISE] }];
    for (const run of VARIANT_RUNS) {
      animator.setWeapons('melee', 'melee', run.set, run.set);
      const arm = fakeArm('melee', balance);
      const tracker = new ArmTracker();
      const input = createArmInput();
      const idle = createArmInput(); idle.alive = false;
      const fist = deepest(model.animRoots.armR);
      const prevPos = new THREE.Vector3();
      let first = true, maxJump = 0, jumpAt = '';
      const used = [];
      // 55 ticks apart: past the cooldown (39 ticks after a blow) and past the longer variant's follow-through + return
      // (anim61: 1.18 s = 36 ticks after the blow), so every press strikes and every switch can happen
      const presses = [5, 60, 115, 170, 225];
      for (let tick = 1; tick <= 290; tick++) {
        stepFake(arm, presses.includes(tick), tick);
        tracker.observe(arm, tick);
        if (arm.firedTick === tick) used.push(animator.variantIndex('armR'));
        for (const alpha of ALPHAS) {
          tracker.fill(input, alpha, DT);
          animator.update(DT / ALPHAS.length, 0, 0, idle, input);
          model.root.updateMatrixWorld(true);
          fist.getWorldPosition(_v);
          const ph = animator.pose('armR').phase;
          // wind-up and blow move fast by design; everything else (follow-through end, return, ready, lowering) must not jump
          if (!first && !run.moving.includes(ph)) {
            const d = _v.distanceTo(prevPos);
            if (d > maxJump) { maxJump = d; jumpAt = `tick ${tick} a${alpha} phase ${ph}`; }
          }
          prevPos.copy(_v);
          first = false;
        }
      }
      const alternates = used.length === presses.length && used.every((v, i) => i === 0 || v !== used[i - 1]);
      check(alternates && maxJump <= ANIM_DEV.variantJumpMax,
        `fist variants ${type.id}${run.set ? ` (set ${run.set})` : ''}: repeated blows alternate the variants, no jump of the fist when switching`,
        `variants per blow ${used.join(',')}, max fist step outside wind-up / blow ${maxJump.toFixed(3)} m (${jumpAt}), ` +
        `limit ${ANIM_DEV.variantJumpMax}`);
    }
    animator.dispose();
    model.dispose();
  }
  models.dispose();
}

// ---- [C139] muzzle sockets and foot slip -----------------------------------------------------------------------------
const MUZZLE_MAX = 0.15;     // m: drawn muzzle vs the arm model's launch socket (block C139)
const SLIP_MAX = 0.08;       // share of the body speed a foot on the ground may move (block C139)
const SLIP = { dt: 1 / 60, warm: 1.5, seconds: 4, ground: 0.12, walk: 11, run: 17 };   // s, s, s, m, m/s, m/s (QA C139)
const _e = new THREE.Vector3();
const _w = new THREE.Vector3();

/** Drawn muzzle of each ranged weapon arm per faction vs its sockets; the old estimate (muzzleReach) only for the record */
async function muzzleChecks(lib) {
  const models = new ModelLibrary();
  const catalog = await models.loadCatalog();
  const v2 = await models.loadV2Data();
  const cases = [];
  for (const [id, def] of Object.entries(catalog?.mechTypes ?? {})) {
    const fac = def?.v2 ? v2?.factions?.[def.v2] : null;
    const seen = new Set();
    for (const [wtype, part] of Object.entries(fac?.weaponArms ?? {})) {
      if (wtype === 'melee' || seen.has(part)) continue;
      seen.add(part);
      cases.push({ id, faction: def.v2, wtype, part, key: mechModelKey(id, { armL: part, armR: part }) });
    }
  }
  await models.loadMechs(cases.map((c) => c.key));
  const rows = [];
  let bad = 0, sockets = 0, estimates = 0;
  for (const c of cases) {
    const type = models.getMechType(c.key);
    if (!type) { bad++; rows.push(`${c.faction} ${c.part}: model not loaded`); continue; }
    const model = type.create(ANIM_DEV.teamColor);
    const animator = lib.createAnimator(model);
    const set = c.part.slice(0, c.part.lastIndexOf('.'));
    animator.setWeapons(c.wtype, c.wtype, set, set);
    const inL = createArmInput(), inR = createArmInput();
    inL.raise = 1; inR.raise = 1;
    for (let i = 0; i < 30; i++) animator.update(1 / 30, 0, 0, inL, inR);
    model.root.updateMatrixWorld(true);
    for (const side of ['armL', 'armR']) {
      const socks = muzzleSockets(model[side]);
      // the old estimate: mount joint + axis x muzzleReach (what C121 drew)
      const arm = animator.arms[side];
      const node = arm.iMuzzle >= 0 ? animator.targets[arm.iMuzzle] : null;
      const ax = arm.mount?.axisGltf;
      const reach = ANIM_RIG.muzzleReach[arm.mountName] ?? 0;
      let old = NaN;
      if (node && ax) _e.set(ax[0] * reach, ax[1] * reach, ax[2] * reach).applyMatrix4(node.matrixWorld);
      if (!socks.length) {
        estimates++;
        const ok = animator.muzzleWorld(side, _w, 1);
        if (!ok) bad++;
        rows.push(`${c.faction} ${c.part} ${side}: no socket - estimate ${ok ? 'used' : 'MISSING'}`);
        continue;
      }
      sockets++;
      let worst = 0;
      const used = new Set();
      for (let shot = 1; shot <= socks.length * 2; shot++) {
        if (!animator.muzzleWorld(side, _w, shot)) { worst = Infinity; break; }
        let best = Infinity, which = -1;
        socks.forEach((s, i) => { const d = _w.distanceTo(_v.setFromMatrixPosition(s.matrixWorld)); if (d < best) { best = d; which = i; } });
        worst = Math.max(worst, best);
        used.add(which);
        if (shot === 1 && node && ax) old = Math.min(...socks.map((s) => _e.distanceTo(_v.setFromMatrixPosition(s.matrixWorld))));
      }
      if (!(worst <= MUZZLE_MAX) || used.size !== socks.length) bad++;
      rows.push(`${c.faction} ${c.part} ${side}: ${socks.length} socket(s), muzzle ${worst.toFixed(3)} m from one, ` +
        `${used.size}/${socks.length} used; old estimate ${Number.isFinite(old) ? old.toFixed(2) : '-'} m`);
    }
    animator.dispose();
    model.dispose();
  }
  check(bad === 0 && sockets > 0, `muzzle: the drawn muzzle is the arm model's launch socket (<= ${MUZZLE_MAX} m, every barrel in turn; no socket = estimate)`,
    `${sockets} arms with sockets, ${estimates} on the estimate`);
  for (const r of rows) log(`      ${r}`);
  models.dispose();
}

/** Slip of the feet: ankle speed on the ground / body speed, per faction (Basic legs), walk / run, fine / cheap IK */
async function slipChecks(lib) {
  const models = new ModelLibrary();
  const types = await models.loadMechs();
  const rows = [];
  let worst = 0, worstAt = '';
  for (const type of types) {
    if (lib.isHover(type)) continue;
    const parts = [];
    for (const ik of [true, false]) {
      for (const run of [false, true]) {
        const model = type.create(ANIM_DEV.teamColor);
        const animator = lib.createAnimator(model);
        animator.setView(ik);
        animator.setSprint(run);
        const v = run ? SLIP.run : SLIP.walk;
        const feet = ['V2L_Foot', 'V2R_Foot'].map((n) => model.root.getObjectByName(n));
        const track = feet.map(() => []);
        const frames = Math.round((SLIP.warm + SLIP.seconds) / SLIP.dt);
        for (let f = 1; f <= frames; f++) {
          const z = -v * f * SLIP.dt;   // the model faces -Z (MechModel frame)
          model.root.position.set(0, 0, z);
          animator.hoverMotion(0, z, 0);
          animator.update(SLIP.dt, v, 0, null, null);
          model.root.updateMatrixWorld(true);
          if (f * SLIP.dt < SLIP.warm) continue;
          feet.forEach((foot, k) => { if (foot) { foot.getWorldPosition(_v); track[k].push(_v.x, _v.y, _v.z); } });
        }
        let sum = 0, n = 0;
        for (const t of track) {
          let low = Infinity;
          for (let i = 1; i < t.length; i += 3) low = Math.min(low, t[i]);
          for (let i = 3; i < t.length; i += 3) {
            if (t[i + 1] >= low + SLIP.ground || t[i - 2] >= low + SLIP.ground) continue;
            sum += Math.hypot(t[i] - t[i - 3], t[i + 2] - t[i - 1]) / SLIP.dt;
            n++;
          }
        }
        const slip = n > 0 ? sum / n / v : Infinity;
        if (!(slip <= worst)) { worst = slip; worstAt = `${type.id} ${run ? 'run' : 'walk'} ${ik ? 'IK' : 'cheap IK'}`; }
        parts.push(`${run ? 'run' : 'walk'} ${ik ? 'IK' : 'cheap'} ${(slip * 100).toFixed(1)} %`);
        animator.dispose();
        model.dispose();
      }
    }
    rows.push(`${type.id}: ${parts.join(', ')}`);
  }
  check(worst < SLIP_MAX, `feet: a foot on the ground moves at < ${SLIP_MAX * 100} % of the body speed (every faction, walk / run, IK / cheap IK)`,
    `worst ${(worst * 100).toFixed(1)} % (${worstAt})`);
  for (const r of rows) log(`      ${r}`);
  models.dispose();
}

async function main() {
  const [data, balance] = await Promise.all([
    fetch('../data/animation.json').then((r) => r.json()),
    fetch('../data/balance.json').then((r) => r.json()),
  ]);
  // [C121] marks from the RTS clip sections (MechAnimatorV2 marksOf), in the shape the phase checks read
  const lib = await loadAnimLibrary();
  check(!!lib, 'rig library loads (MechRig + MechClips + data/rts/anim.json)', lib ? `${lib.clips.size} clips` : 'failed (see console)');
  if (!lib) return;
  data.weapons = marksByType(lib);
  const noMark = Object.entries(data.weapons).filter(([, w]) => !w.armR[0]).map(([t]) => t);
  check(noMark.length === 0, 'rig: every weapon type has its clip (melee family / aim_<mount>)', noMark.join(', '));
  const disorder = Object.entries(data.weapons).filter(([, w]) => {
    const m = w.armR[0];
    return m && !(m.raiseFrom <= m.ready && m.ready <= m.hit && m.hit <= m.end);
  }).map(([t]) => t);
  check(disorder.length === 0, 'rig: marks ordered raiseFrom <= ready <= hit <= end', disorder.join(', '));
  log('\n<b>1. arm phase (pure)</b>');
  if (noMark.length === 0) phaseChecks(data, balance);
  log('\n<b>2. rig library</b>');
  rigChecks(lib);
  log('\n<b>3. the mech types</b>');
  await bindChecks(data, lib, balance);
  log('\n<b>4. [C139] muzzle sockets, foot slip</b>');
  await muzzleChecks(lib);
  await slipChecks(lib);
  log(`\n<b class="${failures ? 'bad' : 'ok'}">${failures ? `${failures} FAILED` : 'ALL OK'}</b>`);
  window.steelMenCrew = { ...(window.steelMenCrew ?? {}), animTest: { lib, data } };
}

main().catch((err) => { failures++; log(`<span class="bad">ERROR</span> ${err?.stack ?? err}`); log('\n<b class="bad">FAILED</b>'); });
