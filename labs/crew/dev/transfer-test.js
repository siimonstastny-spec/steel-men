// STEEL MEN: Crew - checks of block C34 (profile transfer code): encode -> decode round trip with and without compression, a code
// wrapped by a messenger (spaces, line breaks, quotes), a changed character -> checksum, another prefix -> format, a newer version ->
// version, broken data -> corrupt, a pilot of an unknown faction -> invalid, the import keeps the settings, makes a backup, calls
// the listeners, the backup comes back (and swaps); a smoke test of the Settings -> Profile panel (refused code, cancel, confirm,
// restore). Typical code lengths are printed (info lines). Open dev/transfer-test.html through the local server (port 8090).
// The page saves the real profile (localStorage steelMenCrew.profile + steelMenCrew.profileBackup) and restores it at the end.
import { INGAME_SETTINGS, PROFILE, PROFILE_TRANSFER, SETTINGS_TABS } from '../src/config.js';
import {
  applyTransferData, createPilot, getActivePilot, getCosmetics, getProfileBackupInfo, getSettings, getTransferData, onCosmeticsChange,
  onPilotChange, onProgressChange, previewTransferData, reloadProfile, restoreProfileBackup, setActivePilot, setPilotFactions,
  updateCosmetics, updatePilot, updateProgress, updateSettings,
  getAchievements, onAchievementsChange, updateAchievements,   // [C33] achievements travel too
} from '../src/core/Profile.js';
import {
  TRANSFER_ERROR, checksumOf, compareSavedAt, compressionSupported, decodeTransfer, encodeTransfer, normalizeTransferText,
} from '../src/core/ProfileTransfer.js';
import { ensureStarted, saveSlot } from '../src/loadout/progress.js';
import { LEGACY_FACTION_IDS } from '../src/core/FactionIds.js';   // [FN1] old faction letters
import { loadLoadoutData } from '../src/loadout/data.js';
import { ensureHangarData } from '../src/ui/HangarContext.js';
import { SettingsProfile } from '../src/ui/SettingsProfile.js';
import { SettingsScreen } from '../src/ui/SettingsScreen.js';
import { t } from '../src/i18n/i18n.js';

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
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));
/** Waits until fn() is truthy (or the time is up); returns its last value */
async function waitFor(fn, ms = 4000) {
  const end = performance.now() + ms;
  let v = fn();
  while (!v && performance.now() < end) { await tick(20); v = fn(); }
  return v;
}

const KEY = PROFILE.storageKey;
const BACKUP_KEY = PROFILE_TRANSFER.backupKey;
function loadRaw(data) {
  if (data === null) localStorage.removeItem(KEY); else localStorage.setItem(KEY, typeof data === 'string' ? data : JSON.stringify(data));
  return reloadProfile();
}
const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);
// [C33] achievements are merged on import / restore (not replaced): compare them key-order free, and the rest without them
const sortedKeys = (o) => Object.fromEntries(Object.keys(o ?? {}).sort().map((k) => [k, o[k]]));
const sameAch = (a, b) => sameJson(sortedKeys(a?.unlocked), sortedKeys(b?.unlocked)) && sameJson(sortedKeys(a?.counters), sortedKeys(b?.counters));
const noAch = (d) => { const { achievements, ...rest } = d; return rest; };
const sameButAch = (a, b) => sameJson(noAch(a), noAch(b));
/** The settings as load() cleans them (reload from storage first), so a later compare does not trip over keys the cleaning adds */
function cleanedSettings() {
  reloadProfile();
  return structuredClone(getSettings());
}
/** Runs fn while localStorage refuses to write `key` (a full quota); returns fn's result */
function withRefusedWrite(key, fn) {
  const original = Storage.prototype.setItem;
  Storage.prototype.setItem = function setItem(k, v) {
    if (k === key) throw new DOMException('quota (test)', 'QuotaExceededError');
    return original.call(this, k, v);
  };
  try {
    return fn();
  } finally {
    Storage.prototype.setItem = original;
  }
}
/** base64url of a UTF-8 string (hand-made codes) */
const b64url = (s) => btoa(String.fromCharCode(...new TextEncoder().encode(s))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
/** A code with a valid checksum around any body text */
const signed = (body) => `${body}.${checksumOf(body)}`;
/** Replaces the character at i by another base64url character */
const flipChar = (s, i) => s.slice(0, i) + (s[i] === 'A' ? 'B' : 'A') + s.slice(i + 1);

/** One started pilot in slot `slot` */
function makePilot(catalog, slot, name, faction) {
  const r = createPilot(slot, { name, faction });
  updateProgress((p) => { ensureStarted(p, catalog, faction); });
  return r.ok;
}

async function main() {
  const { catalog } = await loadLoadoutData({ fresh: true });
  const ids = catalog.factionIds;
  const start = catalog.config.start;

  const backup = localStorage.getItem(KEY);
  const backupOfBackup = localStorage.getItem(BACKUP_KEY);
  try {
    loadRaw(null);
    localStorage.removeItem(BACKUP_KEY);
    setPilotFactions(ids, start.faction);
    await ensureHangarData();   // loaded once here (the panel waits for it before a check)

    // ---- config ----
    section('Config');
    check(PROFILE_TRANSFER.keys.includes('pilots') && PROFILE_TRANSFER.keys.includes('cosmetics') && !PROFILE_TRANSFER.keys.includes('settings'),
      'PROFILE_TRANSFER.keys has pilots + cosmetics (settings never travel)', PROFILE_TRANSFER.keys.join());
    check(PROFILE_TRANSFER.keys.includes('achievements'), '[C33] PROFILE_TRANSFER.keys has achievements');
    check(BACKUP_KEY.startsWith('steelMenCrew.'), 'the backup key has the storage prefix', BACKUP_KEY);
    check(SETTINGS_TABS.includes('profile') && INGAME_SETTINGS.hiddenTabs.includes('profile'), 'Profile tab in Settings, hidden in the pause menu');

    // ---- text clean-up ----
    section('Pasted text');
    check(normalizeTransferText(' „SMC1.ab\n cd  ef.0123abcd“ ') === 'SMC1.abcdef.0123abcd'
      && normalizeTransferText('"\'SMC1.x.y\'"') === 'SMC1.x.y' && normalizeTransferText('a​b\r\n\tc') === 'abc',
    'spaces, line breaks, no-break / zero-width spaces and quotes around the code are removed');

    // ---- round trip ----
    section('Encode / decode');
    makePilot(catalog, 0, 'Alpha', ids[0]);
    updatePilot((d) => { d.xp = 345; d.skills = { armor: 2 }; });
    updateProgress((p) => { p.credits = 4321; });
    updateCosmetics((c) => { c.owned.push('test_hat', 'test_cape'); });
    const achA = { unlocked: { mp_triple: '2026-12-01T08:00:00.000Z', workshop_collector: '' }, counters: { mpWins: 4, monsters: 321 } };   // [C33]
    updateAchievements(() => achA);
    const dataA = getTransferData();
    check(sameJson(dataA.achievements, achA), '[C33] getTransferData carries the achievements');
    // [C91] + 'campaign' (the mercenary, in PROFILE_TRANSFER.keys)
    check(PROFILE_TRANSFER.keys.includes('campaign'), '[C91] PROFILE_TRANSFER.keys has campaign');
    check(Object.keys(dataA).every((k) => PROFILE_TRANSFER.keys.includes(k)) && 'pilots' in dataA && 'cosmetics' in dataA
      && 'campaign' in dataA && !('settings' in dataA), 'getTransferData has only the transferred keys ([C91] campaign too)');
    check(dataA.pilots !== getActivePilot() && dataA.pilots.slots[0].name === 'Alpha' && dataA.cosmetics.owned.length === 2, 'a copy, not the live profile');
    const savedAt = '2026-12-07T10:20:30.000Z';
    const plain = await encodeTransfer(dataA, { savedAt, compress: false });
    check(plain.startsWith(`${PROFILE_TRANSFER.prefix}${PROFILE_TRANSFER.formatVersion}${PROFILE_TRANSFER.encodings.plain}.`) && /\.[0-9a-f]{8}$/.test(plain),
      'plain code: SMC1p.<data>.<8 hex>', plain.slice(0, 16));
    const dp = await decodeTransfer(plain);
    check(dp.ok && dp.encoding === 'plain' && dp.savedAt === savedAt && dp.v === PROFILE.version && sameJson(dp.data, dataA), 'plain code decodes to the same data');
    const zipOk = compressionSupported();
    info(`CompressionStream('${PROFILE_TRANSFER.compression}') in this browser: ${zipOk ? 'yes' : 'no'}`);
    const zip = await encodeTransfer(dataA, { savedAt });
    const dz = await decodeTransfer(zip);
    if (zipOk) {
      check(zip.startsWith('SMC1.') && zip.length < plain.length, 'compressed code: SMC1.<data>.<crc>, shorter than plain', `${zip.length} < ${plain.length}`);
      check(dz.ok && dz.encoding === 'deflate' && sameJson(dz.data, dataA), 'compressed code decodes to the same data');
    } else {
      check(zip.startsWith('SMC1p.') && dz.ok && sameJson(dz.data, dataA), 'no compression in this browser: a plain code is made and decodes');
    }
    const wrapped = `  "${zip.match(/.{1,20}/g).join('\n ')}"\n`;
    const dw = await decodeTransfer(wrapped);
    check(dw.ok && sameJson(dw.data, dataA), 'a wrapped code with spaces, line breaks and quotes decodes');
    const nowCode = await decodeTransfer(await encodeTransfer(dataA));
    check(nowCode.ok && Math.abs(Date.parse(nowCode.savedAt) - Date.now()) < 60_000, 'savedAt defaults to now');

    // ---- refused codes ----
    section('Refused codes');
    check((await decodeTransfer('')).error === TRANSFER_ERROR.EMPTY && (await decodeTransfer('  \n "" ')).error === TRANSFER_ERROR.EMPTY
      && (await decodeTransfer(null)).error === TRANSFER_ERROR.EMPTY, 'empty -> empty');
    check((await decodeTransfer('x'.repeat(PROFILE_TRANSFER.maxInputLength + 1))).error === TRANSFER_ERROR.TOO_LONG, 'too long -> tooLong (not decoded)');
    const mid = Math.floor(zip.length / 2);
    check((await decodeTransfer(flipChar(zip, mid))).error === TRANSFER_ERROR.CHECKSUM, 'one changed character -> checksum');
    check((await decodeTransfer(zip.slice(0, mid) + zip.slice(mid + 3))).error === TRANSFER_ERROR.CHECKSUM, 'a part missing -> checksum');
    check((await decodeTransfer(zip.replace(/\.[0-9a-f]{8}$/, '.00000000'))).error === TRANSFER_ERROR.CHECKSUM || zip.endsWith('.00000000'), 'wrong checksum -> checksum');
    check((await decodeTransfer(plain.replace('SMC1p.', 'SMC1.'))).error === TRANSFER_ERROR.CHECKSUM, 'a changed encoding flag -> checksum (the flag is covered)');
    check((await decodeTransfer(signed(`XYZ1.${b64url('{}')}`))).error === TRANSFER_ERROR.FORMAT
      && (await decodeTransfer('hello world')).error === TRANSFER_ERROR.FORMAT
      && (await decodeTransfer('SMC1.abc')).error === TRANSFER_ERROR.FORMAT
      && (await decodeTransfer('SMC.abc.12345678')).error === TRANSFER_ERROR.FORMAT
      && (await decodeTransfer(signed(`SMC1q.${b64url('{}')}`))).error === TRANSFER_ERROR.FORMAT, 'another prefix / shape / unknown flag -> format');
    const newer = signed(`SMC${PROFILE_TRANSFER.formatVersion + 1}.${b64url('whatever')}`);
    check((await decodeTransfer(newer)).error === TRANSFER_ERROR.VERSION, 'a newer format version -> version');
    const json = (o) => signed(`SMC1p.${b64url(JSON.stringify(o))}`);
    check((await decodeTransfer(json({ v: PROFILE.version + 1, savedAt, data: {} }))).error === TRANSFER_ERROR.VERSION, 'profile data of a newer game version -> version');
    check((await decodeTransfer(signed(`SMC1p.${b64url('not json')}`))).error === TRANSFER_ERROR.CORRUPT
      && (await decodeTransfer(json({ v: 1, savedAt: 'yesterday', data: {} }))).error === TRANSFER_ERROR.CORRUPT
      && (await decodeTransfer(json({ v: 1, savedAt, data: [] }))).error === TRANSFER_ERROR.CORRUPT
      && (await decodeTransfer(json([1, 2]))).error === TRANSFER_ERROR.CORRUPT, 'checksum fits but broken JSON / shape -> corrupt');
    check((await decodeTransfer(signed(`SMC1.${b64url('this is not deflate data at all')}`))).error === (zipOk ? TRANSFER_ERROR.CORRUPT : TRANSFER_ERROR.UNSUPPORTED),
      'broken compressed data -> corrupt');
    if (zipOk) {
      const saved = globalThis.DecompressionStream;
      try {
        globalThis.DecompressionStream = undefined;
        check((await decodeTransfer(zip)).error === TRANSFER_ERROR.UNSUPPORTED && (await decodeTransfer(plain)).ok,
          'without DecompressionStream: compressed -> unsupported, plain still decodes');
      } finally {
        globalThis.DecompressionStream = saved;
      }
    }
    check(compareSavedAt('2026-12-07T10:00:00Z', '2026-12-06T10:00:00Z') === 1 && compareSavedAt(savedAt, savedAt) === 0
      && compareSavedAt('x', savedAt) === -1, 'compareSavedAt: newer / same / invalid is the oldest');

    // ---- preview ----
    section('Preview (nothing saved)');
    const pv = previewTransferData(dataA, { savedAt });
    check(pv.ok && pv.summary.same && pv.summary.savedAt === savedAt && pv.summary.pilots.length === 1 && pv.summary.pilots[0].name === 'Alpha'
      && pv.summary.pilots[0].credits === 4321 && pv.summary.pilots[0].xp === 345 && pv.summary.pilots[0].faction === ids[0]
      && pv.summary.pilots[0].active && pv.summary.cosmetics === 2, 'summary of this device\'s data: same, pilot, credits, xp, cosmetics count', JSON.stringify(pv.summary));
    const badFaction = structuredClone(dataA);
    badFaction.pilots.slots[0].faction = 'Q';
    badFaction.pilots.slots[0].progress.faction = 'Q';
    check(previewTransferData(badFaction).error === 'invalid', 'a pilot of an unknown faction -> invalid (it would vanish)');
    const badCode = await decodeTransfer(await encodeTransfer(badFaction));
    check(badCode.ok && previewTransferData(badCode.data).error === 'invalid', '... also through a whole code');
    const badPart = structuredClone(dataA);
    badPart.pilots.slots[0].progress.owned.push('bad id!');
    const badSkill = structuredClone(dataA);
    badSkill.pilots.slots[0].skills.armor = 99999;
    const badSlots = structuredClone(dataA);
    badSlots.pilots.slots.push(structuredClone(dataA.pilots.slots[0]));
    check(previewTransferData(badPart).error === 'invalid' && previewTransferData(badSkill).error === 'invalid' && previewTransferData(badSlots).error === 'invalid',
      'anything the cleaning would drop or clamp -> invalid (a bad part id, a skill level, a third slot)');
    const badAch = structuredClone(dataA);   // [C33]
    badAch.achievements.counters.mpWins = 4.5;
    const badAchId = structuredClone(dataA);
    badAchId.achievements.unlocked['Not An Id'] = '';
    check(previewTransferData(badAch).error === 'invalid' && previewTransferData(badAchId).error === 'invalid',
      '[C33] achievements the cleaning would change -> invalid (a fractional counter, a bad id)');
    check(previewTransferData(null).error === 'invalid' && previewTransferData({}).error === 'invalid' && previewTransferData({ settings: {} }).error === 'invalid',
      'no transferred key -> invalid');
    check(getActivePilot().name === 'Alpha' && getActivePilot().progress.credits === 4321 && localStorage.getItem(BACKUP_KEY) === null,
      'preview changed nothing, no backup');

    // ---- apply / backup ----
    section('Import, backup, restore');
    // the "other device": Bravo + Charlie, other cosmetics
    loadRaw(null);
    makePilot(catalog, 0, 'Bravo', ids[1] ?? ids[0]);
    makePilot(catalog, 1, 'Charlie', ids[2] ?? ids[0]);
    updateProgress((p) => { p.credits = 99; });
    updateCosmetics((c) => { c.owned.push('test_boots'); });
    const achB = { unlocked: { defense_boss: '2026-11-30T20:00:00.000Z' }, counters: { meleeKills: 12 } };   // [C33]
    updateAchievements(() => achB);
    updateSettings({ language: 'en', audio: { master: 0.3 } });
    const settingsBefore = cleanedSettings();
    const dataB = getTransferData();
    let pilotEvents = 0;
    let progressEvents = 0;
    let cosmeticsEvents = 0;
    let achievementEvents = 0;   // [C33]
    const offs = [onPilotChange(() => { pilotEvents++; }), onProgressChange(() => { progressEvents++; }), onCosmeticsChange(() => { cosmeticsEvents++; }),
      onAchievementsChange(() => { achievementEvents++; })];
    check(applyTransferData(badFaction) === false && getActivePilot().name === 'Charlie' && localStorage.getItem(BACKUP_KEY) === null,
      'invalid data: applyTransferData false, nothing changed, no backup');
    const eventsBefore = pilotEvents + progressEvents + cosmeticsEvents;
    check(withRefusedWrite(KEY, () => applyTransferData(dz.data)) === false && getActivePilot()?.name === 'Charlie' && sameJson(getTransferData(), dataB)
      && localStorage.getItem(BACKUP_KEY) === null && pilotEvents + progressEvents + cosmeticsEvents === eventsBefore,
    'profile write refused (full quota): false, profile unchanged, the old backup (none) kept, no listeners');
    check(withRefusedWrite(BACKUP_KEY, () => applyTransferData(dz.data)) === false && getActivePilot()?.name === 'Charlie' && sameJson(getTransferData(), dataB),
      'backup write refused: false, nothing changed');
    reloadProfile();
    check(getActivePilot()?.name === 'Charlie' && sameJson(getTransferData(), dataB), '... and the storage still holds the old profile');
    check(applyTransferData(dz.data) === true, 'applyTransferData true');
    offs.forEach((off) => off());
    check(getActivePilot()?.name === 'Alpha' && getActivePilot().progress.credits === 4321 && getActivePilot().xp === 345
      && getActivePilot().skills.armor === 2 && sameButAch(getTransferData(), dataA), 'pilots and progress replaced by the imported ones');
    check(sameJson(getCosmetics().owned, ['test_hat', 'test_cape']), 'cosmetics replaced');
    // [C33] merged: unlocked = union of both devices, counters = max of each
    const achAB = { unlocked: { defense_boss: '2026-11-30T20:00:00.000Z', mp_triple: '2026-12-01T08:00:00.000Z', workshop_collector: '' },
      counters: { meleeKills: 12, mpWins: 4, monsters: 321 } };
    check(sameAch(getAchievements(), achAB) && achievementEvents >= 1, '[C33] achievements merged with the imported ones (union, max), their listeners called',
      `${JSON.stringify(getAchievements())}, ${achievementEvents} event(s)`);
    check(sameJson(getSettings(), settingsBefore) && getSettings().language === 'en' && getSettings().audio.master === 0.3, 'settings unchanged');
    check(pilotEvents >= 1 && progressEvents >= 1 && cosmeticsEvents >= 1, 'listeners called (pilots, progress, cosmetics)', `${pilotEvents} / ${progressEvents} / ${cosmeticsEvents}`);
    reloadProfile();
    check(getActivePilot()?.name === 'Alpha' && sameJson(getSettings(), settingsBefore), 'the import survives a reload');
    const b = JSON.parse(localStorage.getItem(BACKUP_KEY) ?? 'null');
    check(b && b.profile?.pilots?.slots?.[1]?.name === 'Charlie' && Number.isFinite(Date.parse(b.backedUpAt)) && getProfileBackupInfo()?.backedUpAt === b.backedUpAt,
      'the backup holds the profile before the import (with its time)');

    updateSettings({ audio: { master: 0.6 } });
    const settingsNow = cleanedSettings();
    const rawBackup = localStorage.getItem(BACKUP_KEY);
    check(withRefusedWrite(KEY, () => restoreProfileBackup()) === false && localStorage.getItem(BACKUP_KEY) === rawBackup
      && getActivePilot()?.name === 'Alpha' && sameButAch(getTransferData(), dataA) && sameAch(getAchievements(), achAB),
    'restore with the profile write refused: false, the old backup put back, profile unchanged');
    check(restoreProfileBackup() && sameButAch(getTransferData(), dataB) && getActivePilot()?.name === 'Charlie', 'restoreProfileBackup brings Bravo + Charlie back');
    check(sameAch(getAchievements(), achAB), '[C33] ... the achievements stay merged (a restore never locks one again)', JSON.stringify(getAchievements()));
    check(sameJson(getSettings(), settingsNow), 'restore keeps the current settings');
    check(restoreProfileBackup() && sameButAch(getTransferData(), dataA) && sameAch(getAchievements(), achAB), 'a second restore swaps back to the import');
    restoreProfileBackup();
    localStorage.removeItem(BACKUP_KEY);
    check(getProfileBackupInfo() === null && restoreProfileBackup() === false, 'no backup: info null, restore false');
    // a key missing in the code stays as on this device (an older code before a new key, e.g. C33 achievements)
    const ownBefore = structuredClone(getCosmetics().owned);
    const achBefore = structuredClone(getAchievements());   // [C33] a code made before C33 has no achievements
    check(applyTransferData({ pilots: dataA.pilots }) && sameJson(getCosmetics().owned, ownBefore) && getActivePilot()?.name === 'Alpha'
      && sameJson(getAchievements(), achBefore), 'a key missing in the data stays as on this device (cosmetics, [C33] achievements)');

    // ---- typical code lengths ----
    section('Typical code length');
    const lengthOf = async (data) => `${(await encodeTransfer(data)).length} (plain ${(await encodeTransfer(data, { compress: false })).length})`;
    loadRaw(null);
    makePilot(catalog, 0, 'Pilot One', ids[0]);
    info(`1 new pilot (start kit): ${await lengthOf(getTransferData())} characters`);
    makePilot(catalog, 1, 'Pilot Two', ids[1] ?? ids[0]);
    info(`2 new pilots (start kit): ${await lengthOf(getTransferData())} characters`);
    // a long played pilot: every part of its faction, all saved loadouts
    const heavy = (p) => {
      p.owned = [...new Set([...p.owned, ...Object.keys(catalog.parts)])];
      p.slots = p.slots.map((s, i) => ({ ...p.active, name: `Save ${i + 1}` }));
      p.credits = 987654;
    };
    setActivePilot(0); updateProgress(heavy); updatePilot((d) => { d.xp = 99999; d.skills = { armor: 5, speed: 4, aim: 3 }; });
    setActivePilot(1); updateProgress(heavy); updatePilot((d) => { d.xp = 55555; });
    updateCosmetics((c) => { for (let i = 0; i < 40; i++) c.owned.push(`item_${i}`); });
    const heavyPlain = await encodeTransfer(getTransferData(), { compress: false });
    info(`2 long played pilots (${Object.keys(catalog.parts).length} parts, 40 cosmetics): ${await lengthOf(getTransferData())} characters`);
    check(heavyPlain.length < PROFILE_TRANSFER.maxInputLength && (await decodeTransfer(heavyPlain)).ok, 'even a big plain code fits maxInputLength and decodes');

    // ---- [C90] an old code (before C90): missions, tier and removed campaign achievements ----
    section('[C90] Old code with missions');
    loadRaw(null);
    makePilot(catalog, 0, 'Oldie', ids[0]);
    updateProgress((p) => { p.credits = 777; p.owned.push(...Object.keys(catalog.parts).slice(0, 2)); });
    const fresh = getTransferData();
    const legacy = structuredClone(fresh);
    for (const s of legacy.pilots.slots) {
      if (!s?.progress) continue;
      s.progress.tier = 2;
      s.progress.missions = { m1_first_steps: { done: true, plays: 3, wins: 1, bestSeconds: 61.5 } };
    }
    legacy.achievements = { unlocked: { campaign_first_steps: '2026-11-01T10:00:00.000Z', campaign_fast: '', mp_triple: '' },
      counters: { mpWins: 2 } };
    const legacyCode = await encodeTransfer(legacy, { savedAt: '2026-11-01T10:00:00.000Z' });
    const legacyDecoded = await decodeTransfer(legacyCode);
    check(legacyDecoded.ok, 'an old code with missions decodes', legacyDecoded.error ?? '');
    check(legacyDecoded.ok && !previewTransferData(legacyDecoded.data).error, 'its preview is not refused (missions / tier / removed achievements)',
      legacyDecoded.ok ? previewTransferData(legacyDecoded.data).error ?? '' : '');
    loadRaw(null);
    check(legacyDecoded.ok && applyTransferData(legacyDecoded.data) === true, 'the old code imports');
    const imported = getActivePilot()?.progress;
    check(getActivePilot()?.name === 'Oldie' && imported?.credits === 777 && sameJson(imported?.owned, fresh.pilots.slots[0].progress.owned),
      'name, credits and owned parts are kept');
    check(imported && !('tier' in imported) && !('missions' in imported), 'tier and missions are dropped');
    const achNow = getAchievements();
    check(!('campaign_first_steps' in achNow.unlocked) && !('campaign_fast' in achNow.unlocked) && 'mp_triple' in achNow.unlocked,
      'removed campaign achievements dropped, the others kept', JSON.stringify(achNow.unlocked));

    // ---- [FN1] an old code (profile version 2): faction letters X / Y / Z / W instead of planet ids ----
    section('[FN1] Old code with faction letters');
    loadRaw(null);
    makePilot(catalog, 0, 'Lettered', ids[1]);
    updateProgress((p) => { p.credits = 555; saveSlot(p, 1, 'Old save'); });
    const fnFresh = getTransferData();
    const letterOf = Object.fromEntries(Object.entries(LEGACY_FACTION_IDS).map(([letter, id]) => [id, letter]));
    const fnOld = structuredClone(fnFresh);
    const toLetter = (r) => { if (r && typeof r.faction === 'string') r.faction = letterOf[r.faction] ?? r.faction; };
    for (const s of fnOld.pilots.slots) {
      if (!s) continue;
      toLetter(s);
      toLetter(s.progress);
      toLetter(s.progress?.active);
      for (const r of s.progress?.slots ?? []) toLetter(r);
    }
    check(fnOld.pilots.slots[0].faction !== fnFresh.pilots.slots[0].faction && fnOld.pilots.slots[0].faction.length === 1,
      'the test code carries a faction letter', fnOld.pilots.slots[0].faction);
    const fnCode = await encodeTransfer(fnOld, { savedAt: '2026-12-01T10:00:00.000Z' });
    const fnDecoded = await decodeTransfer(fnCode);
    check(fnDecoded.ok && !previewTransferData(fnDecoded.data).error && previewTransferData(fnDecoded.data).summary.pilots[0].faction === ids[1],
      'its preview is not refused and shows the planet id', fnDecoded.ok ? JSON.stringify(previewTransferData(fnDecoded.data).summary?.pilots ?? null) : '');
    loadRaw(null);
    check(fnDecoded.ok && applyTransferData(fnDecoded.data) === true, 'the old code imports');
    const fnPilot = getActivePilot();
    check(fnPilot?.faction === ids[1] && fnPilot.progress.faction === ids[1] && fnPilot.progress.active?.faction === ids[1]
      && fnPilot.progress.slots[1]?.faction === ids[1] && fnPilot.progress.credits === 555, 'every faction of the pilot is the planet id, credits kept',
      JSON.stringify({ f: fnPilot?.faction, p: fnPilot?.progress.faction, a: fnPilot?.progress.active?.faction, s: fnPilot?.progress.slots[1]?.faction }));

    // ---- Settings -> Profile panel (smoke) ----
    section('Settings -> Profile panel (smoke test)');
    loadRaw(null);
    makePilot(catalog, 0, 'Delta', ids[0]);
    const codeDelta = await encodeTransfer(getTransferData());
    loadRaw(null);
    localStorage.removeItem(BACKUP_KEY);
    makePilot(catalog, 0, 'Echo', ids[1] ?? ids[0]);
    const host = document.getElementById('ui-profile');
    const panel = new SettingsProfile();
    try {
      panel.invalidate();
      panel.mount(host);
      const field = () => host.querySelector('[data-role="profile-code"]');
      const msg = () => host.querySelector('[data-role="profile-message"]');
      const btn = (a) => host.querySelector(`[data-profile="${a}"]`);
      const own = await waitFor(() => field()?.value);
      const ownDecoded = own ? await decodeTransfer(own) : null;
      check(!!own && ownDecoded?.ok && ownDecoded.data.pilots.slots[0]?.name === 'Echo' && !btn('load').disabled, 'the field shows this device\'s code (Echo)');
      check(field().getAttribute('spellcheck') === 'false' && !field().readOnly && !btn('restore'), 'field editable, no spellcheck; no backup -> no restore button');

      field().value = 'garbage';
      btn('load').click();
      await waitFor(() => !msg().hidden);
      check(field().value === own && !msg().hidden && msg().textContent === t('settings.profile.error.format'), 'a bad code: field back to the own code + reason');

      field().value = own;
      btn('load').click();
      await waitFor(() => !msg().hidden && msg().textContent === t('settings.profile.same'));
      check(msg().textContent === t('settings.profile.same') && !document.querySelector('.confirm-backdrop'), 'the own code: "this device\'s code", no dialog');

      field().value = `"${codeDelta.slice(0, 30)}\n${codeDelta.slice(30)}"`;
      btn('load').click();
      await waitFor(() => document.querySelector('.confirm-backdrop'));
      const dialogText = document.querySelector('.confirm-backdrop p')?.textContent ?? '';
      check(dialogText.includes('Delta'), 'a good code: a confirmation with the summary (pilot name)', dialogText);
      document.querySelector('.confirm-backdrop button:not(.danger)')?.click();   // cancel
      await waitFor(() => !document.querySelector('.confirm-backdrop') && !btn('load').disabled);
      check(field().value === own && getActivePilot()?.name === 'Echo', 'cancel: field back, nothing imported');

      field().value = codeDelta;
      btn('load').click();
      await waitFor(() => document.querySelector('.confirm-backdrop'));
      document.querySelector('.confirm-backdrop button.danger')?.click();   // confirm
      await waitFor(() => getActivePilot()?.name === 'Delta' && field()?.value && field().value !== own && btn('restore'));
      check(getActivePilot()?.name === 'Delta' && msg().textContent === t('settings.profile.loaded'), 'confirm: progress imported, "loaded" message');
      check(!!field()?.value && field().value !== own && !!btn('restore'), 'the field holds the new code, the restore button appears');

      btn('restore').click();
      await waitFor(() => document.querySelector('.confirm-backdrop'));
      document.querySelector('.confirm-backdrop button.danger')?.click();
      await waitFor(() => getActivePilot()?.name === 'Echo' && msg().textContent === t('settings.profile.restored'));
      check(getActivePilot()?.name === 'Echo' && msg().textContent === t('settings.profile.restored'), 'restore with confirmation: Echo is back');
    } finally {
      panel.dispose();
      document.querySelectorAll('.confirm-backdrop').forEach((el) => el.remove());
    }

    // the panel inside the Settings screen
    const settingsEl = document.getElementById('ui-settings');
    const screen = new SettingsScreen(settingsEl, {});
    try {
      check(!!settingsEl.querySelector('[data-tab="profile"]'), 'Settings has the Profile tab');
      settingsEl.querySelector('[data-tab="profile"]').click();
      const code = await waitFor(() => settingsEl.querySelector('[data-role="profile-code"]')?.value);
      check(!!code && (await decodeTransfer(code)).ok && settingsEl.querySelector('[data-action="save"]').disabled,
        'opening the tab generates the code; Save stays off (not a settings change)');
      settingsEl.querySelector('[data-tab="audio"]').click();
      check(!settingsEl.querySelector('[data-role="profile-code"]'), 'another tab: the panel is gone');
    } finally {
      screen.dispose();
    }
  } catch (err) {
    check(false, 'transfer test run', String(err?.stack ?? err));
  } finally {
    if (backup === null) localStorage.removeItem(KEY); else localStorage.setItem(KEY, backup);
    if (backupOfBackup === null) localStorage.removeItem(BACKUP_KEY); else localStorage.setItem(BACKUP_KEY, backupOfBackup);
    reloadProfile();
  }

  log(`\n${failures === 0 ? '<span class="ok">ALL OK</span>' : `<span class="bad">${failures} FAILED</span>`}`);
}

main().catch((err) => { check(false, 'test run', String(err?.stack ?? err)); });
