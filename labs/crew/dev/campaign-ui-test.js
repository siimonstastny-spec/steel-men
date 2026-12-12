// STEEL MEN: Crew - checks of block C93 (campaign story UI): the radio (src/view/campaign/Radio.js), the choice / ending screen
// (src/ui/CampaignChoice.js), the cutscene data and player (src/view/campaign/cutsceneData.js, CutscenePlayer.js) and the i18n
// keys of the block. Open dev/campaign-ui-test.html through the local server. The saved profile is not changed: the radio gets
// stubbed settings, the choice screens their own save object. Ends with ALL OK or the number of failures.
import * as THREE from 'three';
import { CAMPAIGN_RADIO, CAMPAIGN_CHOICE, CAMPAIGN_CUTSCENE, CAMPAIGN_SUBTITLE_SCALE } from '../src/config/campaignUi.js';
import { AUDIO_DEFAULTS, SUBTITLE_SIZES } from '../src/config/audio.js';
import { loadCampaign, loadCampaignData } from '../src/campaign/data.js';
import { loadPortraitCatalog } from '../src/portraits/data.js';
import { LANGUAGES } from '../src/i18n/i18n.js';
import cs from '../src/i18n/cs.js';
import en from '../src/i18n/en.js';
import { Radio, radioEventSink } from '../src/view/campaign/Radio.js';
import { messageSeconds, resolveSpeaker, setVoicePlayer, speakerText } from '../src/view/campaign/speakers.js';
import { bakeCutscene, cleanCutscene, loadCutscene, sampleCutscene } from '../src/view/campaign/cutsceneData.js';
import { CutscenePlayer, playCutscene } from '../src/view/campaign/CutscenePlayer.js';
import { routeHitsObstacle } from '../src/view/IntroFlyover.js';
import { choiceSpeakersOf, showCampaignChoice, showCampaignEnding } from '../src/ui/CampaignChoice.js';

const out = document.getElementById('out');
const stage = document.getElementById('stage');
const lines = [];
let failures = 0;
const log = (s) => { lines.push(s); out.innerHTML = lines.join('\n'); };
const check = (ok, label, detail = '') => {
  if (!ok) failures++;
  log(`<span class="${ok ? 'ok' : 'bad'}">${ok ? 'OK  ' : 'FAIL'}</span> ${label}${detail ? ` - ${detail}` : ''}`);
};
const info = (s) => log(`<span class="info">INFO</span> ${s}`);
const section = (title) => log(`\n<b>${title}</b>`);
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms = 3000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return true; await tick(); }
  return !!fn();
}
const near = (a, b, eps = 1e-3) => Math.abs(a - b) <= eps;
const key = (code, type = 'keydown', extra = {}) => window.dispatchEvent(new KeyboardEvent(type, { code, bubbles: true, cancelable: true, ...extra }));

// test-only texts (added to both languages for the run, removed at the end): the radio works without the block's i18n
const TEST_TEXTS = {
  'test.c93.short': 'Krátce.',
  // [QA] long enough for any constants: at least maxSeconds / secondsPerChar characters + a margin
  'test.c93.long': 'Dlouhá rádiová zpráva bez konce. '.repeat(Math.ceil((CAMPAIGN_RADIO.maxSeconds / CAMPAIGN_RADIO.secondsPerChar + 20) / 33)),
  'test.c93.merc': 'Viděl(a) jsem horší.',
  'test.c93.merc.m': 'Viděl jsem horší.',
  'test.c93.merc.f': 'Viděla jsem horší.',
};
for (const lang of Object.values(LANGUAGES)) Object.assign(lang, TEST_TEXTS);
const removeTestTexts = () => { for (const lang of Object.values(LANGUAGES)) for (const k of Object.keys(TEST_TEXTS)) delete lang[k]; };

// ------------------------------------------------------------------------------------------------ shared data

const [data, raw, portraits] = await Promise.all([loadCampaign(), loadCampaignData(), loadPortraitCatalog()]);
const firstOf = (g) => portraits?.list?.find((it) => it.gender === g)?.id ?? null;
const saveM = { gender: 'm', portrait: firstOf('m') };
const saveF = { gender: 'f', portrait: firstOf('f') };
let audio = { ...AUDIO_DEFAULTS };
const getAudio = () => audio;

// ------------------------------------------------------------------------------------------------ i18n of the block

section('i18n (the block\'s keys - inserted by the coordinator from docs/notes/c93-campaign-story-ui.md)');
const NEEDED = [
  'campaign.cutscene.skipHold', 'campaign.cutscene.skipConfirm', 'campaign.choice.prompt', 'campaign.choice.hint',
  'campaign.endingChoice.kicker', 'campaign.endingChoice.title', 'campaign.endingChoice.situation', 'campaign.endingChoice.reward',
  'campaign.endingChoice.continue', 'settings.audio.radio', 'settings.audio.radioNote', 'settings.audio.subtitleSize',
  ...SUBTITLE_SIZES.map((s) => `settings.audio.subtitleSize.${s}`),
  ...Object.keys(data.choices).map((id) => `campaign.choice.${id}.situation`),
  ...(data.ending?.options ?? []).map((o) => `campaign.ending.${o}.epilogue`),
];
const cut = cleanCutscene(await (await fetch('../data/campaign/cutscenes/r1_intro.json')).json()).cutscene;
for (const s of cut?.subtitles ?? []) NEEDED.push(s.key);
for (const [name, dict] of [['cs', cs], ['en', en]]) {
  const missing = NEEDED.filter((k) => typeof dict[k] !== 'string');
  check(missing.length === 0, `${name}: ${NEEDED.length} keys of the block`, missing.slice(0, 8).join(', ') + (missing.length > 8 ? ' …' : ''));
}

// ------------------------------------------------------------------------------------------------ radio

section('Radio');
{
  const C = CAMPAIGN_RADIO;
  check(messageSeconds('', null) === C.minSeconds, 'empty text = minSeconds');
  check(messageSeconds(TEST_TEXTS['test.c93.short'], null) === C.minSeconds, 'short text = minSeconds');
  check(messageSeconds(TEST_TEXTS['test.c93.long'], null) === C.maxSeconds, 'long text = maxSeconds');
  const mid = 'x'.repeat(Math.round((C.minSeconds + C.maxSeconds) / 2 / C.secondsPerChar));
  check(near(messageSeconds(mid, null), mid.length * C.secondsPerChar), 'middle text = characters x secondsPerChar');
  check(messageSeconds('abc', 4.5) === 4.5, 'explicit duration wins');

  const unknown = resolveSpeaker(data, saveM, 'nobody_here', { base: '../' });
  check(!unknown.known && unknown.name === 'Nobody here' && unknown.faceHtml.includes('pt-none'), 'unknown speaker: readable name + silhouette', unknown.name);
  const dral = resolveSpeaker(data, saveM, 'dral', { base: '../' });
  check(dral.known && dral.faceHtml.includes('../data/image/characters/npc_dral.jpg'), 'known speaker: portrait image');
  // [C94 QA] the RTS characters have their images now (coordinator 2026-12-12); a known speaker without one = the P1 radio channels
  const kaja = resolveSpeaker(data, saveM, 'kaja', { base: '../' });
  check(kaja.known && kaja.faceHtml.includes('../data/image/characters/rts_kaja.jpg'), 'RTS character: its RTS image');
  const channel = resolveSpeaker(data, saveM, 'directive_broadcast', { base: '../' });
  check(channel.known && channel.faceHtml.includes('pt-none'), 'known speaker without image (P1 radio channel): silhouette');
  const merc = resolveSpeaker(data, saveF, CAMPAIGN_RADIO.merc, { base: '../' });
  check(merc.merc && (saveF.portrait === null || merc.faceHtml.includes('<img')), 'mercenary: portrait of the save', saveF.portrait ?? 'no f portrait');
  check(speakerText('test.c93.merc', 'merc', saveM) === TEST_TEXTS['test.c93.merc.m'], 'mercenary m: .m text');
  check(speakerText('test.c93.merc', 'merc', saveF) === TEST_TEXTS['test.c93.merc.f'], 'mercenary f: .f text');
  check(speakerText('test.c93.merc', 'dral', saveF) === TEST_TEXTS['test.c93.merc'], 'another speaker: the plain text');
  check(speakerText('test.c93.short', 'merc', saveF) === TEST_TEXTS['test.c93.short'], 'mercenary without .f: the plain text');

  const radio = new Radio({ root: stage, data, save: saveM, base: '../', getAudio });
  const layer = stage.querySelector('.smc-radio');
  check(!!layer && layer.style.opacity === '0', 'window created, hidden while idle');
  check(radio.push({ speaker: 'dral', key: 'test.c93.short' }) && radio.push({ speaker: 'merc', key: 'test.c93.merc' })
    && radio.push({ speaker: 'nobody_here', key: 'test.c93.long' }), 'three messages queued');
  check(!radio.push({ speaker: 'Bad Id', key: 'x' }) && !radio.push({ speaker: 'dral', key: '' }) && !radio.push(null), 'bad messages refused');
  check(!radio.receive({ kind: 'kill', speaker: 'dral', key: 'x' }) && radioEventSink(radio)({ kind: 'radio', speaker: 'kowacz', key: 'test.c93.short', duration: 1 }),
    'receive: only kind radio');
  check(radio.current?.speaker === 'dral' && radio.pending === 3, 'first on screen, 3 waiting', `${radio.current?.speaker} / ${radio.pending}`);
  check(layer.querySelector('.smc-radio-name').textContent === dral.name && layer.querySelector('.smc-radio-text').textContent === TEST_TEXTS['test.c93.short'],
    'name + subtitle shown');
  radio.update(C.fadeSeconds / 2);
  check(Number(layer.style.opacity) > 0 && Number(layer.style.opacity) < 1, 'fades in', layer.style.opacity);
  radio.update(1);
  check(layer.style.opacity === '1', 'fully shown');
  const order = [];
  for (let i = 0; i < 400 && radio.busy; i++) {
    if (radio.current && order[order.length - 1] !== radio.current.key + radio.current.speaker) order.push(radio.current.key + radio.current.speaker);
    radio.update(0.1);
  }
  check(order.join(',') === ['test.c93.shortdral', 'test.c93.mercmerc', 'test.c93.longnobody_here', 'test.c93.shortkowacz'].join(','), 'queue order kept', order.join(','));
  check(!radio.busy && layer.style.opacity === '0', 'idle and hidden after the queue');

  // timing of one message: min duration + gap before the next
  radio.push({ speaker: 'dral', key: 'test.c93.short' });
  radio.push({ speaker: 'dral', key: 'test.c93.long' });
  radio.update(C.minSeconds - 0.05);
  check(radio.current?.key === 'test.c93.short', 'short message still on just before minSeconds');
  radio.update(0.1);
  check(radio.current?.key === 'test.c93.short' && layer.style.opacity === '0', 'gap after it (window hidden)');
  radio.update(C.gapSeconds);
  check(radio.current?.key === 'test.c93.long' && near(radio.current.duration, C.maxSeconds), 'next one after the gap, long = maxSeconds');
  radio.clear();
  check(!radio.busy && layer.style.opacity === '0', 'clear(): empty and hidden');

  // a full queue drops the oldest waiting message
  for (let i = 0; i < C.maxQueue + 3; i++) radio.push({ speaker: 'dral', key: `test.c93.q${i}` });
  check(radio.pending === C.maxQueue && radio.current?.key === 'test.c93.q0', `queue capped at ${C.maxQueue}`, `${radio.pending}`);
  radio.clear();

  // settings: off = no window (the queue runs), size = scale
  audio = { ...audio, radio: false };
  radio.applySettings();
  radio.push({ speaker: 'dral', key: 'test.c93.short' });
  radio.update(1);
  check(radio.busy && layer.style.opacity === '0', 'radio off: message runs, window stays hidden');
  audio = { ...audio, radio: true, subtitleSize: 'large' };
  radio.applySettings();
  radio.update(0.01);
  check(layer.style.opacity !== '0' && layer.style.getPropertyValue('--smc-radio-s') === String(CAMPAIGN_SUBTITLE_SCALE.large), 'radio on again, size large');
  audio = { ...audio, subtitleSize: 'bogus' };
  radio.applySettings();
  check(layer.style.getPropertyValue('--smc-radio-s') === String(CAMPAIGN_SUBTITLE_SCALE.medium), 'unknown size = medium');
  audio = { ...AUDIO_DEFAULTS };
  radio.applySettings();
  radio.clear();

  // voice hook: nothing installed = text timing; a player's clip length wins when longer
  const heard = [];
  setVoicePlayer((k, inf) => { heard.push(`${k}/${inf.speaker}/${inf.gender}`); return 7; });
  radio.push({ speaker: 'merc', key: 'test.c93.short' });
  check(heard[0] === 'test.c93.short/merc/m' && near(radio.current.duration, 7), 'voice hook called, clip length used', heard.join(','));
  setVoicePlayer(null);
  radio.clear();

  radio.dispose();
  check(!stage.querySelector('.smc-radio') && radio.layer === null, 'dispose(): window removed');
  check(!radio.push({ speaker: 'dral', key: 'x' }), 'disposed radio refuses messages');
}

// ------------------------------------------------------------------------------------------------ choice

section('Choice / ending screen');
{
  const host = document.getElementById('ui-host');
  const sp = choiceSpeakersOf(raw, 'warehouse');
  check(sp.speaker === 'wendt', 'raw data: speaker of the warehouse choice', String(sp.speaker));
  const missingSpeaker = Object.keys(data.choices).filter((id) => !choiceSpeakersOf(raw, id).speaker || !data.characters[choiceSpeakersOf(raw, id).speaker]);
  check(missingSpeaker.length === 0, `every choice (${Object.keys(data.choices).length}) has a known speaker`, missingSpeaker.join(', '));
  const es = choiceSpeakersOf(raw, data.ending?.id);
  check(!!es.speaker && (data.ending?.options ?? []).every((o) => data.characters[es.options[o]]), 'ending: speaker + option speakers known');

  const ctx = { data, save: saveF, base: '../', root: host };
  const screen = () => host.querySelector('.cmp-choice-backdrop');

  // mission without a choice
  check(await showCampaignChoice('z1', ctx) === null, 'mission without a choice resolves null');

  // keyboard: Esc does nothing, early confirm ignored, arrow + Enter after the delay
  let result;
  showCampaignChoice('z3', ctx).then((id) => { result = id; });
  await waitFor(() => !!screen());
  const s1 = screen();
  check(!!s1 && s1.querySelectorAll('.cmp-choice-opt').length === 2, 'z3: screen with 2 options');
  check(s1?.querySelector('.cmp-choice-who')?.textContent.includes(resolveSpeaker(data, saveF, 'wendt').name), 'speaker shown (Wendt)');
  check(s1?.querySelector('.cmp-choice-line')?.textContent.length > 0, 'option shows the mercenary\'s line');
  key('Escape');
  s1.querySelector('.cmp-choice-backdrop, .cmp-choice')?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  s1.querySelectorAll('.cmp-choice-opt')[0].click();   // before openDelaySeconds: ignored
  await tick(50);
  check(!!screen() && result === undefined, 'Esc / early click do not close it');
  await tick(CAMPAIGN_CHOICE.openDelaySeconds * 1000 + 50);
  key('ArrowRight');
  check(document.activeElement === s1.querySelectorAll('.cmp-choice-opt')[1], 'arrow moves the focus');
  key('Enter');
  await waitFor(() => result !== undefined);
  check(result === 'obey' && !screen(), 'Enter chose the 2nd option (obey), screen gone', String(result));

  // click
  result = undefined;
  showCampaignChoice(data.missions.find((m) => m.choice === 'dral'), ctx).then((id) => { result = id; });
  await waitFor(() => !!screen());
  await tick(CAMPAIGN_CHOICE.openDelaySeconds * 1000 + 50);
  screen().querySelector('[data-option="spare"]').click();
  await waitFor(() => result !== undefined);
  check(result === 'spare' && !screen(), 'click chose "spare" (V3)', String(result));

  // gamepad (stubbed navigator.getGamepads): a held A at the start does nothing, then d-pad right + A
  const pad = { connected: true, buttons: Array.from({ length: 17 }, () => ({ pressed: false })), axes: [0, 0, 0, 0] };
  let stubbed = false;
  try { Object.defineProperty(navigator, 'getGamepads', { configurable: true, value: () => [pad] }); stubbed = true; } catch { /* read-only */ }
  if (!stubbed) info('gamepad: navigator.getGamepads cannot be stubbed here - skipped');
  else {
    result = undefined;
    pad.buttons[CAMPAIGN_CHOICE.pad.confirm].pressed = true;   // held from the mission
    showCampaignChoice('r2', ctx).then((id) => { result = id; });
    await waitFor(() => !!screen());
    await tick(CAMPAIGN_CHOICE.openDelaySeconds * 1000 + 150);
    check(result === undefined, 'pad: A held from before the screen does not choose');
    pad.buttons[CAMPAIGN_CHOICE.pad.confirm].pressed = false;
    await tick(80);
    pad.buttons[CAMPAIGN_CHOICE.pad.next[1]].pressed = true;   // d-pad right
    await tick(80);
    pad.buttons[CAMPAIGN_CHOICE.pad.next[1]].pressed = false;
    await tick(80);
    pad.buttons[CAMPAIGN_CHOICE.pad.confirm].pressed = true;
    const ok = await waitFor(() => result !== undefined, 2000);
    pad.buttons[CAMPAIGN_CHOICE.pad.confirm].pressed = false;
    if (!ok) { info('pad: no animation frames (hidden tab?) - closing by click'); screen()?.querySelector('.cmp-choice-opt')?.click(); await waitFor(() => result !== undefined); }
    else check(result === 'burn' && !screen(), 'pad: d-pad right + A chose "burn" (R2)', String(result));
    delete navigator.getGamepads;
  }

  // ending: choice + epilogue
  result = undefined;
  showCampaignEnding(ctx).then((id) => { result = id; });
  await waitFor(() => !!screen());
  await tick(CAMPAIGN_CHOICE.openDelaySeconds * 1000 + 50);
  const e1 = screen();
  check(e1?.querySelectorAll('.cmp-choice-opt .pt-face').length === 2, 'ending: both options show their speaker');
  e1.querySelector('[data-option="fly"]').click();
  await waitFor(() => !!host.querySelector('.cmp-epilogue'));
  check(!!host.querySelector('.cmp-epilogue') && result === undefined, 'epilogue card after the ending choice');
  check(!!host.querySelector('.cmp-epilogue-reward img'), 'epilogue shows the finale reward portrait');
  await tick(CAMPAIGN_CHOICE.openDelaySeconds * 1000 + 50);
  key('Escape');
  await tick(30);
  check(!!host.querySelector('.cmp-epilogue'), 'Esc does not close the epilogue');
  host.querySelector('.cmp-epilogue [data-action="continue"]').click();
  await waitFor(() => result !== undefined);
  check(result === 'fly' && !screen(), 'ending resolves "fly" after Continue', String(result));
}

// ------------------------------------------------------------------------------------------------ cutscene data

section('Cutscene data');
const arena = await (await fetch('../data/arenas/red_mine.json')).json();
{
  const res = await loadCutscene('r1_intro', { rootUrl: new URL('../', location.href).href });
  check(!!res.cutscene && res.problems.length === 0, 'r1_intro.json loads clean', res.problems.join('; '));
  const c = res.cutscene;
  check(c?.arena === 'red_mine' && c.units === 'arena' && c.seconds > 10 && c.subtitles.length >= 2 && c.subtitles.length <= 4,
    'r1_intro: red_mine, arena units, 2-4 subtitles', `${c?.seconds} s, ${c?.subtitles.length} subtitles`);
  check(c?.subtitles.every((s) => s.speaker === CAMPAIGN_RADIO.merc || data.characters[s.speaker]), 'r1_intro: every speaker known');
  const missionR1 = data.missions.find((m) => m.id === 'r1');
  check(missionR1?.arena === c?.arena, 'r1_intro arena = mission R1 arena');
  const route = bakeCutscene(c, { half: arena.size / 2, samplesPerSecond: 30 });
  const s = { px: 0, py: 0, pz: 0, lx: 0, ly: 0, lz: 0, fov: 0 };
  sampleCutscene(route, 0, s);
  const k0 = c.keys[0], kl = c.keys[c.keys.length - 1];
  check(near(s.px, k0.pos[0] * arena.size / 2, 0.01) && near(s.py, k0.pos[1], 0.01) && near(s.fov, k0.fov, 0.01), 'path starts at key 0 (scaled)');
  sampleCutscene(route, c.seconds, s);
  check(near(s.pz, kl.pos[2] * arena.size / 2, 0.01) && near(s.ly, kl.look[1], 0.01), 'path ends at the last key');
  const boxes = arena.obstacles.map((o) => ({ minX: o.x - o.w / 2, maxX: o.x + o.w / 2, minY: 0, maxY: o.h, minZ: o.z - o.d / 2, maxZ: o.z + o.d / 2 }));
  const hit = routeHitsObstacle(route, boxes);
  check(hit < 0, `r1_intro path clear of the ${boxes.length} red_mine obstacles`, hit >= 0 ? `segment ${hit} at ${(hit / (route.n - 1) * c.seconds).toFixed(1)} s` : '');
  const minY = Math.min(...Array.from({ length: route.n }, (_, i) => route.pos[i * 3 + 1]));
  check(minY > 1, 'camera never below the ground', `${minY.toFixed(1)} m`);

  const base = { id: 'x', keys: [{ t: 0, pos: [0, 5, 0], look: [0, 0, 10] }, { t: 2, pos: [5, 5, 0], look: [0, 0, 10] }] };
  check(!!cleanCutscene(base).cutscene, 'minimal cutscene accepted');
  check(!cleanCutscene({ ...base, keys: base.keys.slice(0, 1) }).cutscene, 'one key refused');
  check(!cleanCutscene({ ...base, keys: [base.keys[0], { ...base.keys[1], t: 0 }] }).cutscene, 'time not rising refused');
  check(!cleanCutscene({ ...base, keys: [{ ...base.keys[0], t: 1 }, base.keys[1]] }).cutscene, 'first key not at 0 refused');
  check(!cleanCutscene({ ...base, units: 'feet' }).cutscene, 'unknown units refused');
  check(!cleanCutscene({ ...base, keys: [{ t: 0, pos: [1, 1, 1], look: [1, 1, 1] }, base.keys[1]] }).cutscene, 'look = pos refused');
  check(!cleanCutscene({ ...base, id: 'Bad Id' }).cutscene && !cleanCutscene(null).cutscene, 'bad id / not an object refused');
  const sub = cleanCutscene({ ...base, subtitles: [{ at: 1, speaker: 'dral', key: 'a.b' }, { at: 9, speaker: 'dral', key: 'a.b' }, { at: 0.5, speaker: 'X', key: 'a' }] });
  check(sub.cutscene?.subtitles.length === 1 && sub.problems.length === 2, 'bad subtitles dropped (after the end, bad speaker), the rest kept');
  const missing = await loadCutscene('no_such_cutscene');
  check(!missing.cutscene && missing.problems.length === 1, 'missing file: null + a problem');
}

// ------------------------------------------------------------------------------------------------ cutscene player

section('Cutscene player');
const three = (() => {
  const renderer = new THREE.WebGLRenderer({ antialias: false });
  renderer.setPixelRatio(1);
  const w = stage.clientWidth || 640, h = stage.clientHeight || 360;
  renderer.setSize(w, h, false);
  stage.prepend(renderer.domElement);
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x3a2418);
  scene.add(new THREE.HemisphereLight(0xffe2c8, 0x40251a, 1.4));
  const sun = new THREE.DirectionalLight(0xffffff, 1.2);
  sun.position.set(100, 200, 50);
  scene.add(sun);
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(arena.size, arena.size), new THREE.MeshLambertMaterial({ color: 0x8a4a2c }));
  ground.rotation.x = -Math.PI / 2;
  scene.add(ground);
  const boxGeo = new THREE.BoxGeometry(1, 1, 1);
  const boxMat = new THREE.MeshLambertMaterial({ color: 0x9a948c });
  for (const o of arena.obstacles) {
    const m = new THREE.Mesh(boxGeo, boxMat);
    m.scale.set(o.w, o.h, o.d);
    m.position.set(o.x, o.h / 2, o.z);
    scene.add(m);
  }
  const camera = new THREE.PerspectiveCamera(60, w / h, 0.5, 3000);
  return { renderer, scene, camera, render: () => renderer.render(scene, camera) };
})();
let hudHidden = 0, hudShown = 0;
const ctxManual = () => {
  let driver = null;
  return {
    ctx: { root: stage, camera: three.camera, arena: { id: 'red_mine', size: arena.size }, data, save: saveM, base: '../',
      hideHud: () => { hudHidden++; return () => { hudShown++; }; },
      frames: (cb) => { driver = cb; return () => { driver = null; }; } },
    step: (dt) => { driver?.(dt); three.render(); },
    get driving() { return !!driver; },
  };
};
{
  const r1 = (await loadCutscene('r1_intro')).cutscene;
  // play to the end with a manual frame driver (host loop)
  const m = ctxManual();
  let player = null, res = null;
  const p = playCutscene('r1_intro', m.ctx, { cutscene: r1, onStart: (pl) => { player = pl; } }).then((r) => { res = r; });
  check(!!player && player.active && m.driving, 'started, host frames hooked');
  check(stage.classList.contains(CAMPAIGN_CUTSCENE.hudHiddenClass) && hudHidden === 1, 'HUD hidden (class + hideHud)');
  check(!!stage.querySelector('.smc-cut .smc-radio-cutscene'), 'own subtitle radio in the cutscene layer');
  const fade0 = Number(stage.querySelector('.smc-cut-fade').style.opacity);
  check(fade0 > 0.9, 'starts black (fade in)', String(fade0));
  const fovs = new Set();
  let shownSubs = new Set();
  for (let i = 0; i < 2000 && !res; i++) {
    m.step(1 / 30);
    fovs.add(Math.round(three.camera.fov));
    if (player.radio?.current) shownSubs.add(player.radio.current.key);
    await (i % 60 === 0 ? tick(0) : null);
  }
  await p;
  check(res?.played === true && res.skipped === false, 'resolves { played, not skipped } at the end');
  check(shownSubs.size === r1.subtitles.length, `all ${r1.subtitles.length} subtitles shown`, [...shownSubs].join(', '));
  check(fovs.size > 1, 'fov follows the keys', [...fovs].join(','));
  check(!stage.querySelector('.smc-cut') && !stage.classList.contains(CAMPAIGN_CUTSCENE.hudHiddenClass) && hudShown === 1 && !m.driving,
    'dispose: layer, class, frame hook gone, HUD restored');

  // skip: hold a key
  const m2 = ctxManual();
  let pl2 = null, res2 = null;
  playCutscene('r1_intro', m2.ctx, { cutscene: r1, onStart: (pl) => { pl2 = pl; } }).then((r) => { res2 = r; });
  for (let i = 0; i < 30; i++) m2.step(1 / 30);
  key('Space');
  for (let i = 0; i < Math.floor(CAMPAIGN_CUTSCENE.skipHoldSeconds * 30) - 3; i++) m2.step(1 / 30);
  check(pl2.skipAt < 0, 'holding less than skipHoldSeconds does not skip');
  key('Space', 'keyup');
  for (let i = 0; i < 20; i++) m2.step(1 / 30);
  check(pl2.skipAt < 0 && pl2.hold === 0, 'release resets the hold');
  key('Space');
  for (let i = 0; i < Math.ceil(CAMPAIGN_CUTSCENE.skipHoldSeconds * 30) + 2; i++) m2.step(1 / 30);
  key('Space', 'keyup');
  check(pl2.skipAt >= 0, 'holding skipHoldSeconds skips');
  for (let i = 0; i < 60 && !res2; i++) { m2.step(1 / 30); await tick(0); }
  check(res2?.skipped === true && !stage.querySelector('.smc-cut'), 'skip: fade, resolves skipped, cleaned up');

  // skip: tap + confirm
  const m3 = ctxManual();
  let pl3 = null, res3 = null;
  playCutscene('r1_intro', m3.ctx, { cutscene: r1, onStart: (pl) => { pl3 = pl; } }).then((r) => { res3 = r; });
  const layer3 = stage.querySelector('.smc-cut');
  layer3.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'touch' }));
  m3.step(1 / 30);
  check(pl3.skipAt < 0 && stage.querySelector('.smc-cut-skip').classList.contains('confirm'), 'first tap: "tap again" shown, no skip');
  for (let i = 0; i < Math.ceil(CAMPAIGN_CUTSCENE.touchConfirmSeconds * 30) + 5; i++) m3.step(1 / 30);
  check(!stage.querySelector('.smc-cut-skip').classList.contains('confirm'), 'confirm hint goes away after touchConfirmSeconds');
  layer3.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'touch' }));
  m3.step(1 / 30);
  layer3.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'touch' }));
  m3.step(1 / 30);
  check(pl3.skipAt >= 0, 'two taps within the window skip');
  for (let i = 0; i < 60 && !res3; i++) { m3.step(1 / 30); await tick(0); }
  check(res3?.skipped === true, 'tap skip resolves skipped');

  // dispose from outside (arena torn down mid-cutscene)
  const m4 = ctxManual();
  let pl4 = null, res4 = null;
  playCutscene('r1_intro', m4.ctx, { cutscene: r1, onStart: (pl) => { pl4 = pl; } }).then((r) => { res4 = r; });
  m4.step(1 / 30);
  pl4.dispose();
  await tick(0);
  check(res4?.skipped === true && !stage.querySelector('.smc-cut') && !m4.driving, 'dispose() mid-way resolves and cleans up');

  // own loop (requestAnimationFrame, fps cap of the graphics settings): a 1.5 s cutscene
  const short = cleanCutscene({ id: 'short_test', fadeIn: 0.3, fadeOut: 0.3,
    keys: [{ t: 0, pos: [0, 60, 200], look: [0, 0, 0] }, { t: 1.5, pos: [150, 40, 0], look: [0, 10, 0] }],
    subtitles: [{ at: 0.2, speaker: 'dral', key: 'test.c93.short' }] }).cutscene;
  let res5 = null;
  const t0 = performance.now();
  playCutscene('short_test', { root: stage, camera: three.camera, scene: three.scene, renderer: three.renderer, arena: { id: 'red_mine', size: arena.size }, base: '../' },
    { cutscene: short }).then((r) => { res5 = r; });
  const ok = await waitFor(() => !!res5, 6000);
  if (ok) check(res5.played && !res5.skipped, 'own loop: plays and resolves', `${((performance.now() - t0) / 1000).toFixed(2)} s`);
  else info('own loop: no animation frames (hidden tab?) - not checked');

  // bad / missing id: resolves at once, nothing created
  const r6 = await playCutscene('no_such_cutscene', { root: stage, camera: three.camera });
  check(r6.played === false && !stage.querySelector('.smc-cut'), 'missing cutscene resolves { played: false } at once');
}

removeTestTexts();
log(`\n<b class="${failures ? 'bad' : 'ok'}">${failures ? `${failures} FAILED` : 'ALL OK'}</b>`);

// ------------------------------------------------------------------------------------------------ by hand

let manualRadio = null;
const genderSave = () => (document.querySelector('[data-role="gender"]').value === 'f' ? saveF : saveM);
const sizeOf = () => document.querySelector('[data-role="size"]').value;
let lastFrame = performance.now();
const radioLoop = (now) => {   // one loop for the page: updates whichever manual radio exists
  manualRadio?.update(Math.min(0.1, (now - lastFrame) / 1000));
  lastFrame = now;
  requestAnimationFrame(radioLoop);
};
requestAnimationFrame(radioLoop);
function ensureRadio() {
  if (manualRadio) manualRadio.dispose();
  manualRadio = new Radio({ root: stage, data, save: genderSave(), base: '../', getAudio: () => ({ ...AUDIO_DEFAULTS, subtitleSize: sizeOf() }) });
  return manualRadio;
}
const subs = (await loadCutscene('r1_intro')).cutscene?.subtitles ?? [];
document.querySelector('.tools').addEventListener('click', async (e) => {
  const what = e.target?.dataset?.show;
  if (!what) return;
  if (what === 'radio') {
    const r = ensureRadio();
    for (const s of subs) r.push(s);
  } else if (what === 'radio-burst') {
    const r = ensureRadio();
    const speakers = ['wendt', 'kowacz', 'merc', 'kaja', 'nobody_here', 'mion'];
    for (const sp of speakers) r.push({ speaker: sp, key: subs[0]?.key ?? 'campaign.mercenary' });
  } else if (what === 'choice' || what === 'choice-v3') {
    const id = await showCampaignChoice(what === 'choice' ? 'z3' : 'v3', { data, save: genderSave(), base: '../' });
    info(`chosen: ${id}`);
  } else if (what === 'ending') {
    const id = await showCampaignEnding({ data, save: genderSave(), base: '../' });
    info(`ending: ${id}`);
  } else if (what === 'cutscene') {
    manualRadio?.dispose();
    manualRadio = null;
    const r = await playCutscene('r1_intro', { root: stage, camera: three.camera, scene: three.scene, renderer: three.renderer,
      arena: { id: 'red_mine', size: arena.size }, data, save: genderSave(), base: '../' });
    info(`cutscene: ${JSON.stringify(r)}`);
  }
});
window.steelMenCrewC93 = { data, Radio, CutscenePlayer, showCampaignChoice, showCampaignEnding, playCutscene, three };
