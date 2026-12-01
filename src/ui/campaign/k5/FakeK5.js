// Steel Men – FakeK5: development events of the K5 mechanics WITHOUT the simulation (wraps a FakeScenario, never edits it).
//   const m = await import('./src/ui/campaign/k5/FakeK5.js');
//   const d = await m.startFakeK5();        // start a match first (the canvas is hidden behind the menu); { coop: true } for skip votes
//   d.scenario.play('sun' | 'front' | 'storm' | 'mechoff' [id] | 'cine' | 'launch');   // other names go to FakeScenario.play
// Adds to the scenario: `k5` (get / snapshot / sightMul), `k5cine` (snapshot), scenes above, and takes `skipVote` while a cutscene runs
// (solo 1 vote, coop every human team – the partner's vote: `d.scenario.skipVote(1)`).
import { LANGUAGES } from '../../../i18n/i18n.js';
import { startFakeDemo } from '../FakeScenario.js';
import { createFrameGate } from '../../../core/Graphics.js';

const DEV_TEXTS = {
  cs: { 'fake.k5.t1': 'Kolona míří k výhni. Nad rozpálenou pláni se chvěje vzduch.', 'fake.k5.t2': 'Za hřebenem se zvedá prachová stěna.', 'fake.k5.t3': 'Pozor – hranice žáru postupuje od západu.' },
  en: { 'fake.k5.t1': 'The convoy heads for the furnace. The air shimmers above the scorched plain.', 'fake.k5.t2': 'A dust wall rises beyond the ridge.', 'fake.k5.t3': 'Beware – the heat front advances from the west.' },
};
export const K5_SCENES = ['sun', 'front', 'storm', 'mechoff', 'cine', 'launch'];
const CINE_STEPS = [
  { x: 90, z: 60, zoom: 1, seconds: 4, titleKey: 'fake.k5.t1' },
  { x: -110, z: -50, zoom: 1.8, seconds: 4, titleKey: 'fake.k5.t2' },
  { x: 0, z: 0, zoom: 1, seconds: 4, titleKey: 'fake.k5.t3' },
];
const SUN_STEPS = [['calm', 3], ['warning', 5], ['burn', 6]];   // phase, seconds
const FRONT = { from: -240, band: 80, bands: 6, bandSeconds: 6 };
const STORM_STEPS = { clear: 2, warning: 4, storm: 10, rampMs: 1500 };
const LAUNCH_POINTS = [{ x: 60, z: 60 }, { x: 90, z: 75 }, { x: 120, z: 55 }];
const LAUNCH_GAP_MS = 1500;
const LAUNCH_SECONDS = 6;

/** Adds the fake `k5` / `k5cine` API and the K5 scenes to a FakeScenario instance (idempotent). Returns the scenario. */
export function attachFakeK5(sc) {
  if (sc.k5) return sc;
  for (const lang of Object.keys(DEV_TEXTS)) Object.assign((LANGUAGES[lang] ??= {}), DEV_TEXTS[lang]);
  const timers = new Set();
  const later = (ms, fn) => { const id = setTimeout(() => { timers.delete(id); fn(); }, ms); timers.add(id); return id; };
  let cine = null;
  const inst = {
    sun: { id: 'sun', on: false, phase: 'calm', p: { pulse: 30 /* ticks, like Sun.p.pulse */ }, shadeZones: [{ x0: -70, z0: -40, x1: -30, z1: 10 }, { x0: 40, z0: 20, x1: 90, z1: 60 }], endAt: 0, gen: 0 },
    front: { id: 'front', on: false, phase: 'advancing', line: { axis: 'x', dir: 1, pos: FRONT.from }, band: 0, bands: FRONT.bands, endAt: 0, gen: 0 },
    storm: { id: 'storm', on: false, phase: 'clear', intensity: 0, endAt: 0, gen: 0 },
  };
  const ui = (m) => (m.id === 'front' ? { band: m.band, bands: m.bands, line: { ...m.line } } : (m.id === 'storm' ? { intensity: m.intensity } : {}));
  const snap = (m) => ({
    id: m.id, on: m.on, phase: m.phase, secondsLeft: m.on && m.endAt > 0 ? Math.max(0, m.endAt - sc.simTime()) : null, ...ui(m),
  });
  sc.k5 = { get: (id) => inst[id] ?? null, sightMul: () => 1, snapshot: () => Object.values(inst).map(snap) };
  sc.k5cine = {
    snapshot: () => (cine ? { id: cine.id, index: Math.max(0, cine.index), skippable: true, letterbox: true, ...CINE_STEPS[Math.max(0, cine.index)],
      stepSecondsLeft: CINE_STEPS[Math.max(0, cine.index)].seconds, votes: [...cine.votes], needed: sc.humanTeams.length } : null),
  };

  const emitMech = (id, phase, seconds, on = true) => {
    const m = inst[id];
    m.on = on; m.phase = phase;
    m.endAt = on && seconds > 0 ? sc.simTime() + seconds : 0;
    sc.emit('mechanic', { ...snap(m), secondsLeft: on && seconds > 0 ? seconds : null });
  };
  const sun = () => {
    const m = inst.sun; const gen = ++m.gen;
    const run = (i) => {
      if (m.gen !== gen) return;
      const [phase, s] = SUN_STEPS[i % SUN_STEPS.length];
      emitMech('sun', phase, s);
      later(s * 1000, () => run(i + 1));
    };
    run(0);
  };
  const front = () => {
    const f = inst.front; const gen = ++f.gen;
    const step = (n) => {
      if (f.gen !== gen) return;
      f.band = n; f.line.pos = FRONT.from + FRONT.band * n;
      if (n >= FRONT.bands) { emitMech('front', 'done', 0); return; }
      emitMech('front', 'advancing', FRONT.bandSeconds);
      later(FRONT.bandSeconds * 1000, () => step(n + 1));
    };
    step(0);
  };
  const storm = () => {
    const s = inst.storm; const gen = ++s.gen;
    const alive = () => s.gen === gen;
    const ramp = (from, to) => { for (let i = 1; i <= 10; i++) later((STORM_STEPS.rampMs / 10) * i, () => { if (alive()) s.intensity = from + (to - from) * (i / 10); }); };
    const { clear, warning, storm: dur, rampMs } = STORM_STEPS;
    emitMech('storm', 'clear', clear);
    later(clear * 1000, () => { if (alive()) emitMech('storm', 'warning', warning); });
    later((clear + warning) * 1000, () => { if (alive()) { emitMech('storm', 'storm', dur); ramp(0, 1); } });
    later((clear + warning + dur) * 1000 - rampMs, () => { if (alive()) ramp(1, 0); });
    later((clear + warning + dur) * 1000, () => { if (alive()) emitMech('storm', 'clear', 0); });
  };
  const off = (id) => {
    for (const m of Object.values(inst)) {
      if (id && m.id !== id) continue;
      m.gen++;
      if (m.id === 'storm') m.intensity = 0;
      emitMech(m.id, m.phase, 0, false);
    }
  };
  const cineEnd = (skipped) => {
    const c = cine;
    if (!c) return;
    clearTimeout(c.timer); timers.delete(c.timer);
    cine = null;
    sc.emit('cinematic', { on: false, id: c.id, skipped, replaced: false });
  };
  const cineStart = () => {
    if (cine) return;
    const c = { id: 'fakeCine', index: -1, votes: [], timer: 0 };
    cine = c;
    sc.emit('cinematic', {
      on: true, id: c.id, seconds: CINE_STEPS.reduce((a, s) => a + s.seconds, 0), skippable: true, letterbox: true,
      steps: CINE_STEPS.map((s) => ({ ...s, speaker: null })),
    });
    sc.emit('skipVotes', { teams: [], needed: sc.humanTeams.length });
    const next = () => {
      if (cine !== c) return;
      c.index++;
      if (c.index >= CINE_STEPS.length) { cineEnd(false); return; }
      const s = CINE_STEPS[c.index];
      sc.emit('cinematicStep', { id: c.id, index: c.index, x: s.x, z: s.z, zoom: s.zoom, titleKey: s.titleKey, speaker: null, seconds: s.seconds });
      c.timer = later(s.seconds * 1000, next);
    };
    next();
  };
  const launch = () => LAUNCH_POINTS.forEach((p, i) => later(i * LAUNCH_GAP_MS, () => sc.emit('shipLaunch', { index: i, x: p.x, z: p.z, seconds: LAUNCH_SECONDS })));

  // wrap the scenario methods (instance properties shadow the prototype; nothing in FakeScenario.js changes)
  const play = sc.play.bind(sc);
  sc.play = (name, arg) => {
    switch (name) {
      case 'sun': sun(); break;
      case 'front': front(); break;
      case 'storm': storm(); break;
      case 'mechoff': off(arg); break;
      case 'cine': cineStart(); break;
      case 'launch': launch(); break;
      default: play(name, arg); if (!name) console.info(`[fake k5] K5 scenes: ${K5_SCENES.join(', ')}`); break;
    }
    return sc;
  };
  const skipVote = sc.skipVote.bind(sc);
  sc.skipVote = (team) => {
    const c = cine;
    if (!c) { skipVote(team); return; }
    if (!sc.humanTeams.includes(team)) return;
    if (!c.votes.includes(team)) c.votes.push(team);
    sc.emit('skipVotes', { teams: [...c.votes], needed: sc.humanTeams.length });
    if (c.votes.length >= sc.humanTeams.length) cineEnd(true);
  };
  const stop = sc.stop.bind(sc);
  sc.stop = () => { stop(); for (const id of timers) clearTimeout(id); timers.clear(); cine = null; };
  return sc;
}

/**
 * Fake scenario + CampaignHud + the K5 UI (mechanics HUD / effects / cutscene) on the RUNNING game scene (start a match first, e.g.
 * `steelMen.startMission('test_k5_sun')` or ?test=1). Own frame loop (k5.update). Returns { scenario, k5, hud, dispose } or null
 * without a scene; also `steelMen.fakeK5`.
 */
export async function startFakeK5({ coop = false, team = 0 } = {}) {
  const sm = window.steelMen;
  if (!sm?.scene || !sm?.camera || !sm?.controls) { console.warn('[fake k5] no scene: start a match first'); return null; }
  const { attachK5Ui } = await import('../k5Ui.js');
  const demo = startFakeDemo({ coop, team });
  const scenario = attachFakeK5(demo.scenario);   // before the K5 UI attaches (it needs scenario.k5)
  const world = {
    scenario, tick: 0, map: sm.world?.map,
    get paused() { return !!sm.world?.paused; },
    heightAt: (x, z) => sm.world?.heightAt?.(x, z) ?? 0,
  };
  const commandBus = { submit: (cmd) => { if (cmd.type === 'scnSkip') scenario.skipVote(cmd.team); else console.info('[fake] command', cmd); } };
  const k5 = attachK5Ui({ world, scene: sm.scene, camera: sm.camera, cameraCtl: { controls: sm.controls }, commandBus, localTeam: team });
  const gate = createFrameGate();   // [GFX1] FPS cap of the setting
  let raf = 0;
  const loop = (now) => { raf = requestAnimationFrame(loop); if (gate.shouldRender(now)) k5.update(Math.min(0.1, gate.dt)); };
  raf = requestAnimationFrame(loop);
  const handle = {
    scenario, k5, hud: demo.hud,
    dispose: () => { cancelAnimationFrame(raf); k5.dispose(); demo.dispose(); if (sm.fakeK5 === handle) delete sm.fakeK5; },
  };
  sm.fakeK5 = handle;
  return handle;
}
