// STEEL MEN: Crew - checks of block C57 (mech animation from the RTS skeleton):
//   1. the pure arm phase (src/anim/armPhase.js) fed by ArmTracker from an emulated simulation arm (the rules of
//      src/sim/mech.js stepArmRaise + src/sim/weapons.js stepMelee / stepLaser, 30 ticks/s): the fist reaches `hit` exactly
//      when the drawn state reaches the tick of the blow, a shot after a shot restarts the section, raise 0 = weight 0,
//      the laser holds `hit`, no NaN over a sweep of inputs;
//   2. data/animation.json: every clip exists in the skeleton, sections ordered and inside the clip, every used clip
//      matches its source reference (file, duration, fingerprint) and a tampered reference is caught;
//   3. the skeleton loads, the three mech types bind (no arm node without a skeleton pair), an animated pose has no NaN,
//      a lowered arm sits in its rest pose and a raised gun arm reaches forward.
// Open dev/anim-test.html through the local server (port 8090). Output: ALL OK or the list of failures.
import * as THREE from 'three';
import { ANIM_DEV } from '../src/config/anim.js';
import { armPhase, createArmInput, createArmPose, shotSeconds, ARM_PHASE } from '../src/anim/armPhase.js';
import { ArmTracker } from '../src/anim/ArmTracker.js';
import { loadAnimLibrary } from '../src/anim/AnimLibrary.js';
import { applySections, verifySources, weaponEntries } from '../src/anim/source.js';
import { ModelLibrary } from '../src/view/assets/ModelLibrary.js';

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
    if (arm.swingTimer < 0) { if (!press || arm.cooldown > 0) return; arm.swingTimer = w.windupSeconds; }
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
  // shot after shot: autocannon held, every shot restarts the hit -> end section
  {
    const arm = fakeArm('rapid', balance);
    const mark = data.weapons.rapid.armR[0];
    const shot = shotSeconds(mark, arm.weapon.fireInterval, attack);
    let restarts = 0, shots = 0, prevSince = Infinity, lastTime = 0, inShot = 0;
    runScript(arm, 60, () => true, mark, attack, (f) => {
      const p = f.pose;
      const eff = p.mixB > 0.5 ? p.timeB : p.timeA;
      const since = f.input.sinceFire;
      // the frame a new shot becomes visible (since drops): the section starts again at `hit` (cross-fade target = timeB)
      if (since >= 0 && Number.isFinite(prevSince) && since < prevSince - EPS) {
        shots++;
        if (p.timeB <= lastTime + EPS && Math.abs(p.timeB - mark.hit) < 0.25 * (mark.end - mark.hit)) restarts++;
      }
      if (p.phase === ARM_PHASE.SHOT) inShot++;
      prevSince = since;
      lastTime = eff;
    });
    check(shots >= 5 && restarts === shots && inShot > 0 && shot > 0,
      'autocannon: a shot after a shot restarts the section from `hit` (short cross-fade)',
      `${restarts}/${shots} restarts, section ${shot.toFixed(3)} s for interval ${arm.weapon.fireInterval} s`);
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

function dataChecks(data, lib) {
  let missing = [], disorder = [];
  for (const [type, w] of Object.entries(data.weapons)) {
    if (typeof w !== 'object' || type.startsWith('_')) continue;
    for (const side of ['armL', 'armR']) {
      for (const m of w[side] ?? []) {
        const clip = lib.clips.get(m.clip);
        if (!clip) { missing.push(m.clip); continue; }
        if (!(m.raiseFrom <= m.ready && m.ready <= m.hit && m.hit <= m.end && m.end <= clip.duration + 1e-3)) {
          disorder.push(`${type}.${side} ${m.clip}`);
        }
      }
      if (!(w[side]?.length > 0)) missing.push(`${type}.${side} (no clip)`);
    }
  }
  for (const k of ['stand', 'walk', 'run']) if (!lib.clips.get(data.locomotion[k])) missing.push(data.locomotion[k]);
  check(missing.length === 0, 'data: every clip of data/animation.json is in the skeleton', missing.join(', '));
  check(disorder.length === 0, 'data: marks ordered raiseFrom <= ready <= hit <= end <= clip length', disorder.join(', '));
  const noRoot = Object.entries(data.roots).filter(([k, root]) => !k.startsWith('_') && !lib.skeleton.getObjectByName(root)).map(([k]) => k);
  check(noRoot.length === 0, 'data: segment roots exist in the skeleton', noRoot.join(', '));
  // source references: every used clip has file / duration / fingerprint in data.clips and they match the skeleton
  // (a FAIL here = RTS changed the clip: docs/anim/GUIDE.md section 6, re-measure in dev/anim-lab.html)
  const warnings = verifySources(structuredClone(data), (n) => lib.clips.get(n));
  check(warnings.length === 0, 'source: every used clip matches its reference (file, duration, tracks, keys, sum)',
    warnings.join('<br>     '));
  check(lib.sourceWarnings.length === 0, 'source: the library reported no warnings on load', `${lib.sourceWarnings.length}`);
  // the check really catches a change: a tampered reference must warn and name the sections cut from the clip
  const tampered = structuredClone(data);
  const melee0 = tampered.weapons.melee.armR[0].clip;
  tampered.clips[melee0].sum *= 1.01;   // 10x the tolerance (ANIM_SOURCE.sumRelEps)
  const tw = verifySources(tampered, (n) => lib.clips.get(n));
  check(tw.length === 1 && tw[0].includes(melee0) && tw[0].includes('shot'),
    'source: a changed fingerprint warns with the clip and its sections', tw.join(' | '));
}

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
    const b = lib.bindingFor(model);
    const armUnbound = b.unbound.filter((u) => u.startsWith('armL:') || u.startsWith('armR:'));
    const legsBound = (b.entries.legs.size >= 3);
    check(armUnbound.length === 0 && legsBound, `bind ${type.id}: every arm node has a skeleton pair, pelvis + legs bound`,
      `unbound: ${b.unbound.join(', ') || 'none'}; legs entries ${b.entries.legs.size}, torso ${b.entries.torso.size}, ` +
      `armL ${b.entries.armL.size}, armR ${b.entries.armR.size}`);
    const animator = lib.createAnimator(model);
    const restQ = model.animRoots.armR.quaternion.clone();
    const inL = createArmInput(), inR = createArmInput();
    // lowered arms standing still: the arm keeps its rest pose (stand = rest)
    animator.setWeapons('rapid', 'rapid');
    for (let i = 0; i < 20; i++) animator.update(1 / 60, 0, 0, inL, inR);
    const restOk = model.animRoots.armR.quaternion.angleTo(restQ) < 1e-3;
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
      animator.setWeapons(types5[i % types5.length], types5[(i + 2) % types5.length]);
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
    {
      animator.setWeapons('melee', 'melee');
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
          if (!first && ph !== ARM_PHASE.WINDUP && ph !== ARM_PHASE.SHOT) {
            const d = _v.distanceTo(prevPos);
            if (d > maxJump) { maxJump = d; jumpAt = `tick ${tick} a${alpha} phase ${ph}`; }
          }
          prevPos.copy(_v);
          first = false;
        }
      }
      const alternates = used.length === presses.length && used.every((v, i) => i === 0 || v !== used[i - 1]);
      check(alternates && maxJump <= ANIM_DEV.variantJumpMax,
        `fist variants ${type.id}: repeated blows alternate the variants, no jump of the fist when switching`,
        `variants per blow ${used.join(',')}, max fist step outside wind-up / blow ${maxJump.toFixed(3)} m (${jumpAt}), ` +
        `limit ${ANIM_DEV.variantJumpMax}`);
    }
    animator.dispose();
    model.dispose();
  }
  models.dispose();
}

async function main() {
  const [data, balance] = await Promise.all([
    fetch('../data/animation.json').then((r) => r.json()),
    fetch('../data/balance.json').then((r) => r.json()),
  ]);
  // sections (from / to of the original clips) -> marks raiseFrom / ready / hit / end, as AnimLibrary does on load
  const sectionProblems = [];
  for (const { type, side, index, entry } of weaponEntries(data)) sectionProblems.push(...applySections(entry, `${type}.${side}[${index}]`));
  log('<b>1. arm phase (pure)</b>');
  check(sectionProblems.length === 0, 'data: sections raise / windup / shot complete and joined', sectionProblems.join('; '));
  phaseChecks(data, balance);
  log('\n<b>2. skeleton + data</b>');
  const lib = await loadAnimLibrary();
  check(!!lib, 'skeleton loads', lib ? `${lib.clips.size} clips` : 'failed (see console)');
  if (lib) {
    dataChecks(data, lib);
    log('\n<b>3. binding the mech types</b>');
    await bindChecks(data, lib, balance);
  }
  log(`\n<b class="${failures ? 'bad' : 'ok'}">${failures ? `${failures} FAILED` : 'ALL OK'}</b>`);
  window.steelMenCrew = { ...(window.steelMenCrew ?? {}), animTest: { lib, data } };
}

main().catch((err) => { failures++; log(`<span class="bad">ERROR</span> ${err?.stack ?? err}`); log('\n<b class="bad">FAILED</b>'); });
