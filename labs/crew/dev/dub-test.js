// STEEL MEN: Crew - checks of block C114 (campaign dub): sounds/crew/dub/index.json covers every radio line of the missions and
// every subtitle of their cutscenes for every voice they need (the mercenary: <key>.m and <key>.f), every index entry has its
// MP3, no extra entries; the pure parts of src/audio/CampaignVoice.js. Open dev/dub-test.html through the local server.
// The saved profile is not changed (the player and the radio get stubbed settings / save). Ends with ALL OK or the failures.
import { CAMPAIGN_VOICE } from '../src/config/campaignVoice.js';
import { CAMPAIGN_CUTSCENE } from '../src/config/campaignUi.js';
import { CampaignVoice, cleanVoiceIndex, voiceFileId } from '../src/audio/CampaignVoice.js';
import { Radio } from '../src/view/campaign/Radio.js';
import { playVoice, setVoicePlayer } from '../src/view/campaign/speakers.js';
import cs from '../src/i18n/cs.js';
import en from '../src/i18n/en.js';

const out = document.getElementById('out');
const lines = [];
let failures = 0;
const log = (s) => { lines.push(s); out.innerHTML = lines.join('\n'); };
const check = (ok, label, detail = '') => {
  if (!ok) failures++;
  log(`<span class="${ok ? 'ok' : 'bad'}">${ok ? 'OK  ' : 'FAIL'}</span> ${label}${detail ? ` - ${detail}` : ''}`);
};
const info = (s) => log(`<span class="info">INFO</span> ${s}`);
const section = (title) => log(`\n<b>${title}</b>`);
const getJson = (path) => fetch(`../${path}`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
const MERC = CAMPAIGN_VOICE.merc;

/** radio actions anywhere in a mission's actions (nested lists too) */
function radioActions(node, acc) {
  if (Array.isArray(node)) { for (const n of node) radioActions(n, acc); return acc; }
  if (!node || typeof node !== 'object') return acc;
  if (node.type === 'radio') acc.push(node);
  for (const [k, v] of Object.entries(node)) if (k !== 'on' && v && typeof v === 'object') radioActions(v, acc);
  return acc;
}

/** cutscene ids of a mission script (an id, or a list of { id, ifFlag }) */
function cutsceneIds(script) {
  const ids = [];
  for (const v of Object.values(script.cutscenes ?? {})) {
    if (typeof v === 'string') ids.push(v);
    else if (Array.isArray(v)) for (const e of v) if (e?.id) ids.push(e.id);
  }
  return ids;
}

/** files a line needs: the mercenary both genders */
const filesOf = (speaker, key) => (speaker === MERC ? CAMPAIGN_VOICE.genders.map((g) => voiceFileId(key, MERC, g)) : [key]);

const state = { index: null, folders: new Map() };   // folder -> [{ speaker, key }]

async function run() {
  section('index');
  const raw = await getJson(`${CAMPAIGN_VOICE.root}${CAMPAIGN_VOICE.indexFile}`);
  check(!!raw, 'index.json loads');
  const idx = cleanVoiceIndex(raw);
  state.index = idx;
  check(idx.problems.length === 0, 'index.json is valid', idx.problems.slice(0, 5).join('; '));
  check(idx.ext === '.mp3', 'files are MP3', idx.ext);

  section('coverage: missions and their cutscenes');
  const list = (await getJson('data/campaign/missions/index.json'))?.missions ?? [];
  check(list.length > 0, 'mission list', `${list.length}`);
  const want = new Map();   // folder -> Set(files)
  const need = (folder, speaker, key) => {
    if (!want.has(folder)) { want.set(folder, new Set()); state.folders.set(folder, []); }
    state.folders.get(folder).push({ speaker, key });
    for (const f of filesOf(speaker, key)) want.get(folder).add(f);
  };
  const cutscenes = new Set();
  for (const id of list) {
    const m = await getJson(`data/campaign/missions/${id}.json`);
    if (!m) { check(false, `mission ${id} loads`); continue; }
    for (const a of radioActions(m.triggers, [])) need(id, a.speaker, a.key);
    for (const c of cutsceneIds(m)) cutscenes.add(c);
  }
  for (const id of cutscenes) {
    const c = await getJson(`${CAMPAIGN_CUTSCENE.dir}${id}.json`);
    if (!c) { check(false, `cutscene ${id} loads`); continue; }
    for (const s of c.subtitles ?? []) need(id, s.speaker, s.key);
  }
  let total = 0, missing = [];
  for (const [folder, files] of want) {
    for (const f of files) {
      total++;
      if (!(idx.folders.get(folder)?.get(f) > 0)) missing.push(`${folder}/${f}`);
    }
  }
  info(`${want.size} folders (${list.length} missions, ${cutscenes.size} cutscenes), ${total} files needed`);
  check(missing.length === 0, 'every line has a file for every voice', missing.length ? `${missing.length} missing: ${missing.slice(0, 8).join(', ')}` : `${total}`);
  const extra = [];
  for (const [folder, files] of idx.folders) for (const f of files.keys()) if (!want.get(folder)?.has(f)) extra.push(`${folder}/${f}`);
  check(extra.length === 0, 'no extra index entries (stale lines)', extra.slice(0, 8).join(', '));
  // every key of a line has an EN text (the render source) and a cs subtitle
  const noText = [];
  for (const [, ls] of state.folders) for (const l of ls) if (!(l.key in en) || !(l.key in cs)) noText.push(l.key);
  check(noText.length === 0, 'every line has cs + en text', noText.slice(0, 5).join(', '));

  section('MP3 files');
  const urls = [];
  for (const [folder, files] of idx.folders) for (const f of files.keys()) urls.push(`../${CAMPAIGN_VOICE.root}${folder}/${f}${idx.ext}`);
  const bad = [];
  for (let i = 0; i < urls.length; i += 16) {
    const res = await Promise.all(urls.slice(i, i + 16).map((u) => fetch(u, { method: 'HEAD' }).then((r) => r.ok, () => false)));
    res.forEach((ok, k) => { if (!ok) bad.push(urls[i + k]); });
  }
  check(bad.length === 0, 'every index entry has its MP3', bad.length ? `${bad.length} missing: ${bad.slice(0, 5).join(', ')}` : `${urls.length}`);

  section('player (pure parts)');
  check(voiceFileId('a.b', MERC, 'f') === 'a.b.f' && voiceFileId('a.b', MERC, null) === `a.b.${CAMPAIGN_VOICE.defaultGender}`
    && voiceFileId('a.b', 'dral', 'f') === 'a.b', 'voiceFileId: mercenary by gender, others the key');
  const bogus = cleanVoiceIndex({ version: 1, folders: { r1: { ok: 2, bad: -1 }, 'Bad Folder': { x: 1 } } });
  check(bogus.folders.get('r1')?.get('ok') === 2 && !bogus.folders.get('r1')?.has('bad') && bogus.problems.length === 2, 'cleanVoiceIndex drops bad entries');
  check(cleanVoiceIndex({ version: 99 }).folders.size === 0, 'cleanVoiceIndex refuses another version');
  // a player with its own (suspended, no gesture yet) context: the hook answers null, never throws
  const settings = { dub: true, master: 1, alerts: 1 };
  const ctx = new AudioContext();
  const voice = new CampaignVoice({ ctx, getAudio: () => settings, getGender: () => 'f' }).install();
  await voice.ready;
  const firstFolder = [...idx.folders.keys()][0];
  const firstFile = firstFolder ? [...idx.folders.get(firstFolder).keys()][0] : null;
  if (ctx.state !== 'running') check(playVoice(firstFile ?? 'x', { speaker: 'dral' }) === null, 'locked audio: no voice, the subtitle alone');
  check(playVoice('campaign.no.such.key', { speaker: 'dral' }) === null, 'unknown key: null (one warning)');
  // [C114 QA] the switch itself (the hook's null above may come from the locked audio): voice.enabled follows settings.dub
  check(voice.enabled === true, 'dub on: the player is enabled');
  settings.dub = false;
  check(voice.enabled === false, 'dub switched off: the player is disabled');
  check(playVoice(firstFile ?? 'x', { speaker: 'dral' }) === null, 'dub switched off: null');
  settings.dub = true;
  // [C114 QA] setPaused / whenReady never throw; whenReady resolves within its time limit
  voice.setPaused(true); voice.setPaused(false);
  const t0 = performance.now();
  await voice.whenReady(firstFolder ?? 'x', 0.5);
  check(performance.now() - t0 < 1500, 'whenReady resolves (time limit)');
  voice.dispose();
  check(playVoice(firstFile ?? 'x', { speaker: 'dral' }) === null, 'disposed: the hook is gone');
  await ctx.close();

  log(`\n<b>${failures === 0 ? '<span class="ok">ALL OK</span>' : `<span class="bad">${failures} FAILED</span>`}</b>`);
  setupManual();
}

// ---------------------------------------------------------------------------------------------------------- manual part
function setupManual() {
  const $ = (s) => document.querySelector(s);
  const folderSel = $('[data-role="folder"]'), lineSel = $('[data-role="line"]'), genderSel = $('[data-role="gender"]');
  const dubBox = $('[data-role="dub"]');
  const settings = { dub: true, master: 1, alerts: 1, radio: true, subtitleSize: 'medium' };
  let ctx = null, voice = null, radio = null;
  const save = { gender: 'm', portrait: null };
  for (const f of state.folders.keys()) folderSel.add(new Option(f, f));
  const fillLines = () => {
    lineSel.length = 0;
    for (const l of state.folders.get(folderSel.value) ?? []) lineSel.add(new Option(`${l.speaker}: ${l.key}`, `${l.speaker}|${l.key}`));
  };
  folderSel.addEventListener('change', fillLines);
  fillLines();
  const ensure = async () => {
    if (!ctx) {
      ctx = new AudioContext();
      voice = new CampaignVoice({ ctx, getAudio: () => settings, getGender: () => save.gender }).install();
      radio = new Radio({ root: document.getElementById('stage'), save, getAudio: () => settings, base: '../' });
      const loop = (() => { let last = performance.now(); const f = (now) => { radio.update((now - last) / 1000); last = now; requestAnimationFrame(f); }; return f; })();
      requestAnimationFrame(loop);
    }
    if (ctx.state !== 'running') await ctx.resume();
    save.gender = genderSel.value;
    settings.dub = dubBox.checked;
    voice.preload([folderSel.value]);
    await voice.ready;
  };
  $('[data-act="play"]').addEventListener('click', async () => {
    await ensure();
    const [speaker, key] = lineSel.value.split('|');
    radio.clear();
    radio.push({ speaker, key });
    info(`play ${folderSel.value}/${key} (${speaker}) -> message ${radio.current?.duration?.toFixed(2)} s`);
  });
  $('[data-act="folder"]').addEventListener('click', async () => {
    await ensure();
    radio.clear();
    for (const l of state.folders.get(folderSel.value) ?? []) radio.push({ speaker: l.speaker, key: l.key });
    info(`queued ${radio.pending + 1} lines of ${folderSel.value}`);
  });
  $('[data-act="stop"]').addEventListener('click', () => radio?.clear());
  $('[data-act="announce"]').addEventListener('click', () => voice?.onAnnounce());
  // [C114 QA] off = the running line stops (in the game the profile's settings change does this)
  dubBox.addEventListener('change', () => { settings.dub = dubBox.checked; if (!settings.dub) voice?.stop(); });
  window.addEventListener('pagehide', () => { radio?.dispose(); voice?.dispose(); ctx?.close(); setVoicePlayer(null); });
}

run().catch((err) => { check(false, 'test crashed', err?.stack ?? String(err)); });
