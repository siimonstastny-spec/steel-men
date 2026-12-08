// STEEL MEN: Crew - test page of block C9 (cockpit start-up): simulated loading (fast / slow / stuck step / failed step / network game),
// the shutdown (destroyed / round end / exit) and a deterministic self-test of BootSequence (no DOM, fake time). Open dev/boot.html
// through the local server (port 8090). Texts below are the proposed i18n texts (docs/notes/c9-boot.md); the real keys are added by the coordinator.
import { BOOT_DIAGNOSTICS, BOOT_PHASE, BOOT_SOUNDS, BOOT_STEPS, BOOT_TIMING, COCKPIT_LAYOUTS } from '../src/config.js';
import { BOOT_PART, BOOT_STATE, BootSequence } from '../src/game/BootSequence.js';
import { BootView } from '../src/view/BootView.js';

const TEXTS = {
  'boot.title': 'Start systémů kokpitu',
  'boot.step.reactor': 'Reaktor',
  'boot.step.diagnostics': 'Diagnostika dílů',
  'boot.step.sensors': 'Senzory a mapa',
  'boot.step.targets': 'Identifikace cílů',
  'boot.step.link': 'Spojení',
  'boot.energy.shield': 'Štít',
  'boot.energy.weapons': 'Zbraně',
  'boot.energy.move': 'Pohyb',
  'boot.ready': 'Systémy v provozu',
  'boot.degraded': 'Start s omezením: část systémů neodpovídá',
  'boot.stalled': 'Stabilizace systémů…',
  'boot.stalled2': 'Čekám na odezvu systému…',
  'boot.failed': 'Porucha: {step} {error}',
  'boot.skip': 'Ťuknutím přeskočíš',
  'boot.shutdown.destroyed': 'Mech zničen – systémy vypnuty',
  'boot.shutdown.roundEnd': 'Konec kola – vypínání systémů',
  'boot.shutdown.exit': 'Odchod – vypínání systémů',
  'loadout.slot.legs': 'Nohy',
  'loadout.slot.torso': 'Trup',
  'loadout.slot.armL': 'Levá ruka',
  'loadout.slot.armR': 'Pravá ruka',
};
const t = (key, params) => {
  let s = TEXTS[key] ?? key;
  if (params) for (const [k, v] of Object.entries(params)) s = s.replace(`{${k}}`, String(v));
  return s;
};

const DIAGNOSTICS = {
  parts: [
    { slot: 'legs', name: 'Basic legs', hp: 1 },
    { slot: 'torso', name: 'Assault torso', hp: 0.8 },
    { slot: 'armL', name: 'Cannon', hp: 0.45 },
    { slot: 'armR', name: 'Rocket pod', hp: 0 },
  ],
  energy: { shield: 0.3, weapons: 0.45, move: 0.25 },
};

const stage = document.getElementById('stage');
const bar = document.getElementById('bar');
const status = document.getElementById('status');
const logLines = [];
const log = (text, cls = '') => {
  logLines.push(cls ? `<span class="${cls}">${text}</span>` : text);
  if (logLines.length > 60) logLines.shift();
  status.innerHTML = logLines.join('\n');
  status.scrollTop = status.scrollHeight;
};

// [C19] stand-in for the arena view: setShutter(0 open .. 1 closed) / setCockpitPower(0..1), as BootView.attachScene drives them
let mock3d = false;
const mockPlates = stage.querySelectorAll('.mock3d');
const MOCK_SCENE = {
  setShutter(k) {
    mockPlates[0].style.transform = `translateY(${-(1 - k) * 100}%)`;
    mockPlates[1].style.transform = `translateY(${(1 - k) * 100}%)`;
  },
  setCockpitPower(k) { stage.style.setProperty('--mock-power', String(k)); },
  cockpitReady: true,      // [C39] the real cockpit model is laid out (false = still loading: the darkness stays)
  shutterSpec: null,       // [C39] shutter entry of the cockpit layout (null = BOOT_TIMING)
};

/** [C39] the cockpit model comes in only after `ms`: until then the dark DOM plates stay (then the 3D shutter, if still closed) */
function startLateCockpit(ms) {
  if (!mock3d) { log('pozdní kokpit: zapni nejdřív „3D clona“', 'bad'); return; }
  MOCK_SCENE.cockpitReady = false;
  start(`late cockpit ${ms} ms`, { plan: slow() });
  const mine = view;
  later(ms, () => {
    MOCK_SCENE.cockpitReady = true;
    if (mine !== view) return;
    log(`  cockpit ready -> sceneDrawn() = ${view.sceneDrawn()} (false = clona už se otevírá, tma se otevře jako DOM clona)`);
  });
}

// -------------------------------------------------------------------------------------------------- scenarios (simulated loading)

let boot = null;
let view = null;
let timers = [];
const later = (ms, fn) => { const id = setTimeout(fn, ms); timers.push(id); };

function stop() {
  timers.forEach(clearTimeout);
  timers = [];
  view?.dispose();
  boot?.dispose();
  view = null;
  boot = null;
}

/** plan: [{ id, ms (duration of the step), from (delay start), stuckAt, stuckMs, fail, failAt }] - a fake loader that reports progress in 10 steps */
function start(name, { net = false, plan }) {
  stop();
  if (!name.startsWith('late cockpit')) MOCK_SCENE.cockpitReady = true;   // [C39]
  log(`> ${name}`);
  boot = new BootSequence({ net, onSound: (id) => log(`  sound: ${id}`) });
  boot.setDiagnostics(DIAGNOSTICS);
  view = new BootView(stage, boot, { t, expectScene: mock3d });   // [C39] with the stand-in: dark plates until its cockpit is ready
  if (mock3d) view.attachScene(MOCK_SCENE, { drawn: true });   // [C19] the stand-in 3D shutter is the armour, the panel turns into corner text
  const mine = boot;
  boot.finish().then((ok) => log(`  finish() -> ${ok}`, ok ? 'ok' : ''), (e) => log(`  finish() rejected: ${e.message}`, 'bad'));
  for (const p of plan) {
    const slices = 10;
    let at = p.from ?? 0;
    for (let i = 1; i <= slices; i++) {
      const frac = i / slices;
      const stuck = p.stuckAt != null && frac > p.stuckAt ? (p.stuckMs ?? 0) : 0;
      const when = at + (p.ms * i) / slices + stuck;
      later(when, () => {
        if (mine !== boot) return;
        if (p.fail && frac >= (p.failAt ?? 0.5)) { mine.fail(p.id, new Error(p.fail)); return; }
        if (i === slices) mine.done(p.id); else mine.step(p.id, frac);
      });
      if (p.fail && frac >= (p.failAt ?? 0.5)) break;
    }
  }
}

const STEP_IDS = BOOT_STEPS.map((s) => s.id);
const fast = (extra = {}) => STEP_IDS.map((id) => ({ id, ms: 60, ...extra[id] }));
const slow = (extra = {}) => STEP_IDS.map((id, i) => ({ id, ms: 1500, from: i * 400, ...extra[id] }));

const SCENARIOS = [
  ['Rychlé načítání (min. 2 s)', () => start('fast', { plan: fast() })],
  ['Pomalé (~8 s)', () => start('slow', { plan: slow() })],
  ['Zasekne se 5 s (stabilizace)', () => start('stuck', { plan: slow({ sensors: { stuckAt: 0.4, stuckMs: 5000 } }) })],
  ['Chyba kroku (kritický)', () => start('critical failure', { plan: slow({ sensors: { fail: 'arena.json 404', failAt: 0.4 } }) })],
  ['Chyba kroku (nekritický)', () => start('soft failure', { plan: slow({ targets: { fail: 'model missing', failAt: 0.6 } }) })],
  ['Síťová hra (spojení 6 s)', () => start('network', { net: true, plan: slow({ link: { ms: 6000, from: 800 } }) })],
  ['Pozdní kokpit 1,5 s (C39)', () => startLateCockpit(1500)],
  ['Kokpit až po otevření (C39)', () => startLateCockpit(12000)],
];

const SHUTDOWNS = [['Vypnout: zničen', 'destroyed'], ['Vypnout: konec kola', 'roundEnd'], ['Vypnout: odchod', 'exit']];

function shutdown(reason) {
  if (!boot || !view) { log('shutdown: spusť nejdřív načítání', 'bad'); return; }
  if (boot.phase !== BOOT_PHASE.OPEN) { log(`shutdown: načítání ještě běží (${boot.phase})`, 'bad'); return; }
  log(`> shutdown(${reason})`);
  boot.shutdown(reason).then(() => log('  shutdown resolved (clona zavřena)', 'ok'));
}

for (const [label, fn] of SCENARIOS) addButton(label, fn);
bar.appendChild(Object.assign(document.createElement('span'), { className: 'sep' }));
for (const [label, reason] of SHUTDOWNS) addButton(label, () => shutdown(reason));
bar.appendChild(Object.assign(document.createElement('span'), { className: 'sep' }));
addButton('3D clona: vyp', (e) => {   // [C19] the next start uses the stand-in 3D shutter
  mock3d = !mock3d;
  stage.classList.toggle('mock3d-on', mock3d);
  e.currentTarget.textContent = mock3d ? '3D clona: zap' : '3D clona: vyp';
  log(`> 3D clona ${mock3d ? 'zapnuta' : 'vypnuta'} (platí od dalšího spuštění)`);
});
addButton('Samotest logiky', () => runSelfTest());
addButton('Uklidit (dispose)', () => { stop(); log('> dispose: overlay a posluchači pryč'); });

function addButton(label, fn) {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = label;
  b.addEventListener('click', fn);
  bar.appendChild(b);
}

// -------------------------------------------------------------------------------------------------- self-test (fake time, no DOM)

const FRAME = 1 / 60;
function run(seq, seconds, until = null) {
  const n = Math.round(seconds / FRAME);
  let used = 0;
  for (let i = 0; i < n; i++) { seq.update(FRAME); used += FRAME; if (until && until()) break; }
  return used;
}

async function runSelfTest() {
  let pass = 0;
  let fail = 0;
  const check = (name, cond, detail = '') => {
    if (cond) { pass++; } else { fail++; log(`  FAIL ${name} ${detail}`, 'bad'); }
  };
  const T = BOOT_TIMING;
  log('> samotest BootSequence');

  // 1. fast loading: lasts at least minSeconds, adds only the hold + shutter on top (nothing else)
  {
    const s = new BootSequence();
    STEP_IDS.filter((id) => id !== 'link').forEach((id) => s.done(id));
    const p = s.finish();
    const used = run(s, 10, () => s.phase === BOOT_PHASE.OPEN);
    check('fast: opens', s.phase === BOOT_PHASE.OPEN);
    check('fast: not shorter than minSeconds', used >= T.minSeconds, `used=${used.toFixed(2)}`);
    check('fast: nothing prolonged', used <= T.minSeconds + T.readyHoldSeconds + T.shutterSeconds + 0.2, `used=${used.toFixed(2)}`);
    check('fast: finish() = true', (await p) === true);
  }
  // 2. the bar never runs ahead of the real loading
  {
    const s = new BootSequence();
    s.step('reactor', 0.5);
    run(s, 5);
    const weight = BOOT_STEPS.filter((x) => !x.netOnly).reduce((a, x) => a + x.weight, 0);
    check('bar <= real progress', s.model.progress <= (BOOT_STEPS[0].weight * 0.5) / weight + 1e-6, `bar=${s.model.progress.toFixed(3)}`);
    check('stalled after waiting', s.model.stalled && s.model.stallCycles >= 1);
    check('not skippable while loading', !s.skip());
    check('step list marks the first as active', s.model.steps[0].state === BOOT_STATE.ACTIVE);
  }
  // 3. skip: only when everything is loaded; the shutter then opens fast
  {
    const s = new BootSequence();
    STEP_IDS.filter((id) => id !== 'link').forEach((id) => s.done(id));
    s.update(FRAME);
    check('skippable when loaded', s.skippable);
    s.skip();
    const used = run(s, 3, () => s.phase === BOOT_PHASE.OPEN);
    check('skip: opens within the short shutter time', s.phase === BOOT_PHASE.OPEN && used <= T.skipShutterSeconds + 0.1, `used=${used.toFixed(2)}`);
  }
  // 4. critical failure: finish() rejects, the sequence stays on the failed step
  {
    const s = new BootSequence();
    const p = s.finish();
    s.fail('sensors', new Error('boom'));
    s.update(FRAME);
    let msg = null;
    try { await p; } catch (e) { msg = e.message; }
    check('critical: rejects', msg === 'boom');
    check('critical: phase failed, step marked', s.phase === BOOT_PHASE.FAILED && s.model.errorStep === 'sensors');
  }
  // 5. non-critical failure: orange step, the start goes on
  {
    const s = new BootSequence();
    const p = s.finish();
    STEP_IDS.filter((id) => id !== 'link' && id !== 'targets').forEach((id) => s.done(id));
    s.fail('targets', new Error('missing model'));
    run(s, 10, () => s.phase === BOOT_PHASE.OPEN);
    check('soft: opens', s.phase === BOOT_PHASE.OPEN && (await p) === true);
    check('soft: step is warn', s.model.steps.find((x) => x.id === 'targets').state === BOOT_STATE.WARN);
  }
  // 6. network: the link step exists only in a network game
  {
    const a = new BootSequence({ net: false });
    const b = new BootSequence({ net: true });
    check('steps: no link offline', !a.model.steps.some((x) => x.id === 'link'));
    check('steps: link online', b.model.steps.some((x) => x.id === 'link'));
  }
  // 7. diagnostics states from hp
  {
    const s = new BootSequence();
    s.setDiagnostics(DIAGNOSTICS);
    STEP_IDS.filter((id) => id !== 'link').forEach((id) => s.done(id));
    run(s, 10, () => s.phase === BOOT_PHASE.OPEN);
    const st = s.model.parts.map((p) => p.state).join(',');
    check('diagnostics: ok,ok,warn,bad', st === [BOOT_PART.OK, BOOT_PART.OK, BOOT_PART.WARN, BOOT_PART.BAD].join(','), st);
    check('diagnostics: thresholds from config', DIAGNOSTICS.parts[1].hp >= BOOT_DIAGNOSTICS.okShare);
  }
  // 8. shutdown: lights go out, alarm only when destroyed, sounds, the promise resolves after the shutter closes
  for (const reason of ['destroyed', 'roundEnd']) {
    const sounds = [];
    const s = new BootSequence({ onSound: (id) => sounds.push(id) });
    s.setDiagnostics(DIAGNOSTICS);
    STEP_IDS.filter((id) => id !== 'link').forEach((id) => s.done(id));
    run(s, 10, () => s.phase === BOOT_PHASE.OPEN);
    let closed = false;
    const p = s.shutdown(reason).then(() => { closed = true; });
    s.update(FRAME);
    check(`shutdown ${reason}: alarm flag`, s.model.alarm === (reason === 'destroyed'));
    run(s, T.shutdownSeconds + T.shutterCloseSeconds + 1, () => s.phase === BOOT_PHASE.OFF);
    await p;
    check(`shutdown ${reason}: off, dark, closed`, closed && s.phase === BOOT_PHASE.OFF && s.model.lights === 0 && s.model.shutter === 0);
    check(`shutdown ${reason}: sounds`, sounds.includes(BOOT_SOUNDS.shutdown) && sounds.includes(BOOT_SOUNDS.shutterClose)
      && sounds.includes(BOOT_SOUNDS.alarm) === (reason === 'destroyed') && sounds.filter((x) => x === BOOT_SOUNDS.shutterClose).length === 1);
  }
  // 9. dispose before the end: finish() resolves false
  {
    const s = new BootSequence();
    const p = s.finish();
    s.dispose();
    check('dispose: finish() = false', (await p) === false);
  }
  // 10. long frame (hidden tab) does not jump
  {
    const s = new BootSequence();
    s.update(5);
    check('maxDt: a huge frame counts as maxDt', s.model.time <= T.maxDt + 1e-9);
  }
  // 11. [C39] order: dark -> closed 3D shutter drawn -> opening (HUD from here) -> open; never the map / HUD earlier
  {
    const pushed = [];
    const target = { cockpitReady: false, shutterSpec: null, setShutter: (k) => pushed.push(k), setCockpitPower() {} };
    const s = new BootSequence();
    const box = document.createElement('div');
    const v = new BootView(box, s, { t, expectScene: true });
    const order = [];
    const note = (x) => { if (order[order.length - 1] !== x) order.push(x); };
    const stateOf = () => {
      if (s.phase === BOOT_PHASE.OPEN) return 'open';
      if (s.phase === BOOT_PHASE.OPENING) return 'opening';
      return v.root.classList.contains('smb-3d') ? 'closed3d' : 'dark';
    };
    note(stateOf());
    check('order: dark plates first', v.root.classList.contains('smb-dark') && !v.root.classList.contains('smb-3d'));
    v.attachScene(target, { drawn: true });   // the arena view exists, its cockpit model is still loading
    check('order: no 3D before the cockpit model', !v.root.classList.contains('smb-3d'));
    check('order: the 3D shutter is pushed closed at once', pushed[0] === 1, `pushed=${pushed.join(',')}`);
    target.cockpitReady = true;
    check('order: 3D takes over once the closed cockpit is drawn', v.sceneDrawn() === true);
    note(stateOf());
    STEP_IDS.filter((id) => id !== 'link').forEach((id) => s.done(id));
    let early = false;   // HUD visible / shutter open before the opening phase
    const n = Math.round(10 / FRAME);
    for (let i = 0; i < n && s.phase !== BOOT_PHASE.OPEN; i++) {
      s.update(FRAME);
      const opening = s.phase === BOOT_PHASE.OPENING || s.phase === BOOT_PHASE.OPEN;
      if (!opening && (s.hudVisible || s.model.shutter > 0)) early = true;
      if (s.phase === BOOT_PHASE.OPENING && !s.hudVisible) early = true;
      note(stateOf());
    }
    check('order: dark -> closed3d -> opening -> open', order.join('>') === 'dark>closed3d>opening>open', order.join('>'));
    check('order: HUD / open shutter never before the opening', !early);
    check('order: HUD on when open', s.hudVisible);
    v.dispose();
    // a cockpit that comes only while the shutter opens: the darkness stays (opens as the DOM shutter)
    const s2 = new BootSequence();
    const v2 = new BootView(box, s2, { t, expectScene: true });
    const late = { cockpitReady: false, shutterSpec: null, setShutter() {}, setCockpitPower() {} };
    v2.attachScene(late);
    STEP_IDS.filter((id) => id !== 'link').forEach((id) => s2.done(id));
    run(s2, 10, () => s2.phase === BOOT_PHASE.OPENING);
    s2.update(FRAME);
    late.cockpitReady = true;
    check('order: no 3D switch once the shutter opens', v2.sceneDrawn() === false && !v2.root.classList.contains('smb-3d'));
    v2.dispose();
    // shutdown: the HUD hides when the shutter starts to close
    run(s, FRAME);
    s.shutdown('roundEnd');
    s.update(FRAME);
    check('hud: still on while the lights go out', s.hudVisible);
    run(s, T.shutdownSeconds + FRAME * 3);
    check('hud: off once the shutter closes', !s.hudVisible);
  }
  // 12. [C39] shutter times per cockpit layout
  {
    const s = new BootSequence();
    for (const [key, l] of Object.entries(COCKPIT_LAYOUTS)) {
      check(`layout ${key}: has a shutter kind`, typeof l.shutter?.kind === 'string');
      s.setShutterTiming(l.shutter);
      // [C44 QA] a layout may set its own times (Mars openSeconds 1.2); the others keep today's
      const sh = l.shutter ?? {};
      check(`layout ${key}: its times (else today's)`, s.timing.shutterSeconds === (sh.openSeconds ?? T.shutterSeconds)
        && s.timing.skipShutterSeconds === (sh.skipSeconds ?? T.skipShutterSeconds)
        && s.timing.shutterCloseSeconds === (sh.closeSeconds ?? T.shutterCloseSeconds),
      `open ${s.timing.shutterSeconds}, skip ${s.timing.skipShutterSeconds}, close ${s.timing.shutterCloseSeconds}`);
    }
    s.setShutterTiming({ kind: 'test', openSeconds: 0.5 });
    STEP_IDS.filter((id) => id !== 'link').forEach((id) => s.done(id));
    run(s, 10, () => s.phase === BOOT_PHASE.OPENING);
    s.setShutterTiming({ openSeconds: 3 });   // ignored while opening
    const used = run(s, 5, () => s.phase === BOOT_PHASE.OPEN);
    check('layout times: opening follows openSeconds', s.phase === BOOT_PHASE.OPEN && used <= 0.5 + 0.05 && used >= 0.5 - 0.05, `used=${used.toFixed(2)}`);
    s.setShutterTiming(null);
    check('layout times: null = base timing', s.timing.shutterSeconds === T.shutterSeconds);
  }
  log(`  samotest: ${pass} OK, ${fail} FAIL`, fail ? 'bad' : 'ok');
}

log('Dev stránka C9. Vyber scénář nahoře; po otevření clony zkus „Vypnout…“. Ťuknutí / klávesa přeskočí animaci, když je vše načteno.');
log(`Kroky: ${STEP_IDS.join(' → ')}; minimum ${BOOT_TIMING.minSeconds} s. Hustotu efektů přepneš v nastavení grafiky (efekty 100 % / 50 % / nízké).`);
window.steelMenCrewBoot = { start, stop, runSelfTest, get boot() { return boot; } };
runSelfTest();
