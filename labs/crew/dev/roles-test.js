// STEEL MEN: Crew - checks of block C66: role badges (src/loadout/roles.js + data/loadout.json `roles`) of the start kits, the mode
// mechs of balance.json and edge loadouts; the core rule on synthetic metrics (order, ties, cap, fallback, NaN); determinism; named
// slots (cleanSlotName / saveSlot / renameSlot); migration of an old profile 3 -> 6 slots; the transfer code with 6 named slots and
// an old code with 3; a smoke test of the workshop (6 slots, name field renames, badges). Prints ALL OK at the end.
// Open dev/roles-test.html through the local server (port 8090). The real profile (and its transfer backup) is saved and restored.
import { PROFILE, PROFILE_TRANSFER } from '../src/config.js';
import { LOADOUT_DATA, LOADOUT_ROOT_URL, PROGRESS_LIMITS } from '../src/config/loadout.js';
import { buildCatalog, startKit } from '../src/loadout/catalog.js';
import { validateLoadout } from '../src/loadout/loadout.js';
import { ensureStarted, renameSlot, saveSlot, cleanSlotName } from '../src/loadout/progress.js';
import { ROLE_METRICS, loadoutMetrics, loadoutRoles, mechMetrics, mechRoles, primaryRole, roleIcon, roleIds, rolesFromMetrics } from '../src/loadout/roles.js';
import { loadLoadoutData } from '../src/loadout/data.js';
import { applyTransferData, createPilot, getProgress, getTransferData, previewTransferData, reloadProfile, updateProgress } from '../src/core/Profile.js';
import { decodeTransfer, encodeTransfer } from '../src/core/ProfileTransfer.js';
import { WorkshopScreen } from '../src/ui/WorkshopScreen.js';
import { roleBadgesHtml, roleName, roleText, savedLoadoutName } from '../src/ui/HangarFormat.js';
import { t } from '../src/i18n/i18n.js';

const out = document.getElementById('out');
const tables = document.getElementById('tables');
const lines = [];
let failures = 0;
const log = (s) => { lines.push(s); out.innerHTML = lines.join('\n'); };
const check = (ok, label, detail = '') => {
  if (!ok) failures++;
  log(`<span class="${ok ? 'ok' : 'bad'}">${ok ? 'OK  ' : 'FAIL'}</span> ${label}${detail ? ` - ${detail}` : ''}`);
};
const section = (title) => log(`\n<b>${title}</b>`);
const fetchJson = async (path) => (await fetch(new URL(path, LOADOUT_ROOT_URL))).json();
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const fmt = (v) => (Number.isFinite(v) ? (Math.round(v * 100) / 100).toString() : '-');

/** Table of loadouts / mechs -> metrics + badges (also the list for docs/notes/c66-loadout-names.md) */
function table(title, rows) {
  const head = ['name', ...ROLE_METRICS, 'badges'];
  const html = rows.map((r) => `<tr><td>${r.name}</td>${ROLE_METRICS.map((m) => `<td>${fmt(r.metrics?.[m])}</td>`).join('')}<td>${r.badges.join(' · ') || '(none)'}</td></tr>`).join('');
  tables.insertAdjacentHTML('beforeend', `<h3>${title}</h3><table><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr>${html}</table>`);
}

async function main() {
  const [stats, loadoutData, balance, models] = await Promise.all([
    fetchJson(LOADOUT_DATA.stats), fetchJson(LOADOUT_DATA.loadout), fetchJson(LOADOUT_DATA.balance), fetchJson(LOADOUT_DATA.models),
  ]);
  const catalog = buildCatalog({ stats, loadout: loadoutData, balance, models });
  const R = catalog.config.roles;

  // ---- data ----
  section('Roles data (data/loadout.json roles)');
  check(!!R && Array.isArray(R.list) && R.list.length > 0, 'roles section present');
  const ids = roleIds(catalog);
  check(same(ids, ['brawler', 'sniper', 'cannon', 'tank', 'scout', 'artillery', 'allround']), 'the roles of the brief + cannon (user 2026-12-11), in order', ids.join(', '));
  check(ids.includes(R.fallback) && (R.list.find((r) => r.id === R.fallback).conditions ?? []).length === 0, 'fallback role has no conditions');
  const badMetric = R.list.flatMap((r) => r.conditions ?? []).filter((c) => !ROLE_METRICS.includes(c.metric) || !(Number.isFinite(c.min) || Number.isFinite(c.max)));
  check(badMetric.length === 0, 'every condition uses a known metric with min or max', JSON.stringify(badMetric));
  check(ids.every((id) => roleIcon(catalog, id).length > 0), 'every role has an icon');
  check(ids.every((id) => t(`role.${id}`) !== `role.${id}` && t(`role.${id}.hint`) !== `role.${id}.hint`), 'i18n role.<id> and role.<id>.hint exist (current language)');

  // ---- start kits ----
  section('Start kits of the factions');
  // venus: CannonPlasma = a cannon; [C146 round 3] + brawler: the bridge's melee boost lifts its HandElectric to 97 DPS
  // (> CannonPlasma 55.9), so the kit earns the brawler badge too (the role thresholds stay)
  const expectedStart = { earth: ['artillery'], mars: ['brawler'], venus: ['brawler', 'cannon'], mercury: ['brawler'] };
  const startRows = [];
  for (const f of catalog.factionIds) {
    const kit = startKit(catalog, f).loadout;
    const badges = loadoutRoles(catalog, kit);
    startRows.push({ name: `${f}: ${kit.armL} + ${kit.armR}`, metrics: loadoutMetrics(catalog, kit), badges });
    check(badges.length >= 1 && badges.length <= R.maxBadges, `${f}: 1..${R.maxBadges} badges`, badges.join(', '));
    if (expectedStart[f]) check(same(badges, expectedStart[f]), `${f}: badges as designed (note c66)`, `${badges.join(', ')} (expected ${expectedStart[f].join(', ')})`);
  }
  table('Start kits', startRows);

  // ---- mode mechs ----
  section('Mode mechs of balance.json (mechRoles)');
  const expectedMechs = { standard: ['artillery'], gunner: ['cannon'], brawler: ['brawler'], lancer: ['artillery', 'sniper'] };
  const mechRows = [];
  for (const [id, mech] of Object.entries(balance.mechs ?? {})) {
    const badges = mechRoles(catalog, mech);
    mechRows.push({ name: id, metrics: mechMetrics(catalog, mech), badges });
    if (expectedMechs[id]) check(same(badges, expectedMechs[id]), `${id}: badges as designed`, `${badges.join(', ')} (expected ${expectedMechs[id].join(', ')})`);
  }
  check(near(mechMetrics(catalog, balance.mechs.standard).hpRatio, 1) && near(mechMetrics(catalog, balance.mechs.standard).speedFactor, 1), 'the reference mech has hpRatio 1 and speedFactor 1');
  table('Mode mechs', mechRows);

  // ---- edge loadouts ----
  section('Edge loadouts');
  const L = (faction, legs, torso, armL, armR) => ({ faction, legs, torso, armL, armR });
  const edges = [
    { name: '2x melee (earth Katana)', lo: L('earth', 'Basic.legs', 'Basic.torso', 'SwordKatana.arm', 'SwordKatana.arm'), primary: 'brawler', has: ['brawler'] },
    { name: '2x rockets (earth RocketVolley)', lo: L('earth', 'Basic.legs', 'Basic.torso', 'RocketVolley.arm', 'RocketVolley.arm'), primary: 'artillery', has: ['artillery'] },
    { name: 'heavy, 2 shields (mars Armor + Shield)', lo: L('mars', 'Armor.legs', 'Armor.torso', 'Shield.arm', 'Shield.arm'), primary: 'tank', exact: ['tank'] },
    { name: 'fast light (venus Speed + Lightened)', lo: L('venus', 'Speed.legs', 'Lightened.torso', 'HandElectric.arm', 'BladePlasma.arm'), has: ['scout'] },
    { name: 'sniper laser (mercury SniperLaser + Repeater)', lo: L('mercury', 'Basic.legs', 'Basic.torso', 'SniperLaser.arm', 'RepeaterLaser.arm'), primary: 'sniper', exact: ['sniper'] },
    // [C149] the plasma sniper is a hitscan sniper shot now (was a cannon): sniper badge first; its CannonPlasma may add cannon.
    // [C149 round 3] torso Camo (venus campaign v1 / v4, carries 40 x 0.9 = 36 >= CannonPlasma 28); Lightened (25 -> 22.5) cannot
    { name: 'plasma sniper (venus Armor + Camo: CannonPlasma + SniperPlasma)', lo: L('venus', 'Armor.legs', 'Camo.torso', 'CannonPlasma.arm', 'SniperPlasma.arm'), primary: 'sniper', has: ['sniper'] },
    { name: 'tank cannon (earth CannonTank + Katana)', lo: L('earth', 'Basic.legs', 'Basic.torso', 'CannonTank.arm', 'SwordKatana.arm'), primary: 'cannon', has: ['cannon'], not: ['sniper'] },
    { name: '2x cannon (earth CannonTank)', lo: L('earth', 'Basic.legs', 'Basic.torso', 'CannonTank.arm', 'CannonTank.arm'), exact: ['cannon'] },
    { name: 'basic arms only (earth Basic x2)', lo: L('earth', 'Basic.legs', 'Basic.torso', 'Basic.arm', 'Basic.arm'), primary: 'brawler', has: ['brawler'] },
  ];
  const edgeRows = [];
  for (const e of edges) {
    const v = validateLoadout(catalog, e.lo);
    if (!v.ok) { check(false, `${e.name}: loadout is valid`, v.errors.map((x) => `${x.code}:${x.slot}`).join(', ')); continue; }
    const badges = loadoutRoles(catalog, e.lo);
    edgeRows.push({ name: e.name, metrics: loadoutMetrics(catalog, e.lo), badges });
    if (e.primary) check(primaryRole(catalog, e.lo) === e.primary, `${e.name}: main role ${e.primary}`, badges.join(', '));
    if (e.has) check(e.has.every((id) => badges.includes(id)), `${e.name}: has ${e.has.join(', ')}`, badges.join(', '));
    if (e.not) check(e.not.every((id) => !badges.includes(id)), `${e.name}: not ${e.not.join(', ')}`, badges.join(', '));
    if (e.exact) check(same(badges, e.exact), `${e.name}: exactly ${e.exact.join(', ')}`, badges.join(', '));
  }
  table('Edge loadouts', edgeRows);
  check(same(loadoutRoles(catalog, L('earth', 'Nope.legs', 'Basic.torso', 'Basic.arm', 'Basic.arm')), []) && primaryRole(catalog, null) === null, 'unknown loadout = no badge, primary null');

  // ---- core rule ----
  section('Core rule (rolesFromMetrics, synthetic data)');
  const rd = {
    maxBadges: 2, scoreMax: 2, fallback: 'c',
    list: [
      { id: 'a', mode: 'all', conditions: [{ metric: 'hpRatio', min: 1 }] },
      { id: 'b', mode: 'any', conditions: [{ metric: 'speedFactor', min: 1 }, { metric: 'meleeShare', max: 0.5 }] },
      { id: 'd', mode: 'all', conditions: [{ metric: 'lockShare', min: 0.5 }] },
      { id: 'c' },
    ],
  };
  const m = (o) => ({ hpRatio: NaN, speedFactor: NaN, meleeShare: NaN, lockShare: NaN, maxOptimalRange: NaN, maxDirectRange: NaN, ...o });
  check(same(rolesFromMetrics(rd, m({})).map((r) => r.id), ['c']), 'nothing holds -> fallback only (NaN never holds)');
  check(same(rolesFromMetrics(rd, m({ hpRatio: 1.5, speedFactor: 1.2 })).map((r) => r.id), ['a', 'b']), 'stronger score first (1.5 > 1.2)');
  check(same(rolesFromMetrics(rd, m({ hpRatio: 1.2, speedFactor: 1.2 })).map((r) => r.id), ['a', 'b']), 'tie -> data order');
  check(same(rolesFromMetrics(rd, m({ hpRatio: 9, speedFactor: 1.5 })).map((r) => r.score), [2, 1.5]), 'score capped at scoreMax');
  check(same(rolesFromMetrics(rd, m({ hpRatio: 1.1, speedFactor: 1.3, lockShare: 1 })).map((r) => r.id), ['d', 'b']), 'at most maxBadges (the weakest drops)');
  check(same(rolesFromMetrics(rd, m({ meleeShare: 0.25 })).map((r) => r.id), ['b']), "mode 'any': one holding condition is enough; max condition score = max / value");
  check(rolesFromMetrics(rd, m({ hpRatio: 1.1 })).every((r) => r.id !== 'c'), 'fallback is not added when a role holds');

  // ---- determinism ----
  section('Determinism');
  const catalog2 = buildCatalog({ stats: structuredClone(stats), loadout: structuredClone(loadoutData), balance: structuredClone(balance), models });
  const all = [...catalog.factionIds.map((f) => startKit(catalog, f).loadout), ...edges.map((e) => e.lo)];
  check(all.every((lo) => same(loadoutRoles(catalog, lo), loadoutRoles(catalog2, structuredClone(lo))) && same(loadoutRoles(catalog, lo), loadoutRoles(catalog, lo))),
    'same loadout = same badges (again, on a copy, with a rebuilt catalog)');
  check(all.every((lo) => same(loadoutMetrics(catalog, lo), loadoutMetrics(catalog2, lo))), 'same metrics with a rebuilt catalog');

  // ---- names ----
  section('Slot names (progress.js)');
  check(cleanSlotName('Heavy one') === 'Heavy one' && cleanSlotName('  Rváč  ') === 'Rváč' && cleanSlotName('') === '', 'valid names (trimmed, diacritics ok, empty ok)');
  check(cleanSlotName('<b>bold</b>') === null && cleanSlotName('a>b') === null && cleanSlotName('x'.repeat(25)) === null && cleanSlotName(5) === null,
    'refused: < >, more than 24 characters, not a string');
  check(cleanSlotName('x'.repeat(PROGRESS_LIMITS.nameMaxLength)) !== null && PROGRESS_LIMITS.nameMaxLength === 24, 'nameMaxLength = 24 = the pattern limit');
  const p = { active: startKit(catalog, 'earth').loadout, slots: Array(PROGRESS_LIMITS.saveSlots).fill(null) };
  check(PROGRESS_LIMITS.saveSlots === 6, 'six saved slots');
  check(saveSlot(p, 5, 'Last').ok && p.slots[5].name === 'Last' && !saveSlot(p, 6).ok, 'slot 6 (index 5) saves, index 6 is refused');
  check(saveSlot(p, 5).ok && p.slots[5].name === 'Last', 'saving over a named slot keeps its name');
  check(saveSlot(p, 4, '<x>').ok && !('name' in p.slots[4]), 'saving with an invalid name = no name');
  check(renameSlot(p, 5, 'Heavy').ok && p.slots[5].name === 'Heavy', 'rename without saving again');
  const r1 = renameSlot(p, 5, 'bad<name');
  check(!r1.ok && r1.code === 'invalid' && p.slots[5].name === 'Heavy', 'a refused name keeps the old one');
  check(renameSlot(p, 5, '   ').ok && !('name' in p.slots[5]), 'empty name removes it');
  check(!renameSlot(p, 0, 'x').ok && !renameSlot(p, 9, 'x').ok, 'empty or unknown slot cannot be renamed');
  const primary0 = primaryRole(catalog, p.slots[5]);
  check(savedLoadoutName(catalog, p.slots[5], 5) === t('workshop.slotNameDefault', { role: roleName(primary0), n: 6 }) && !('name' in p.slots[5]),
    'default name = main role + slot number, only shown (not saved)', savedLoadoutName(catalog, p.slots[5], 5));
  check(savedLoadoutName(catalog, { ...p.slots[5], name: 'Mine' }, 5) === 'Mine' && savedLoadoutName(catalog, null, 0) === '', 'own name wins; empty slot = empty text');
  check(roleText(catalog, ['tank', 'brawler']) === `${roleIcon(catalog, 'tank')} ${roleName('tank')} · ${roleIcon(catalog, 'brawler')} ${roleName('brawler')}`, 'roleText format');
  check(/class="role-badge"/.test(roleBadgesHtml(catalog, ['sniper'])) && !/<script/.test(roleBadgesHtml(catalog, ['<script>'])), 'roleBadgesHtml escapes');

  // ---- storage: migration, transfer, workshop ----
  const KEY = PROFILE.storageKey;
  const BKEY = PROFILE_TRANSFER.backupKey;
  const backup = localStorage.getItem(KEY);
  const backupB = localStorage.getItem(BKEY);
  let workshop = null;
  try {
    section('Migration 3 -> 6 slots');
    localStorage.removeItem(KEY);
    reloadProfile();
    createPilot(0, { name: 'Roles', faction: 'earth' });
    updateProgress((d) => { ensureStarted(d, catalog, 'earth'); });
    updateProgress((d) => { saveSlot(d, 0, 'Old one'); saveSlot(d, 2); });
    const stored = JSON.parse(localStorage.getItem(KEY));
    stored.pilots.slots[0].progress.slots = stored.pilots.slots[0].progress.slots.slice(0, 3);   // a profile of the 3-slot version
    localStorage.setItem(KEY, JSON.stringify(stored));
    reloadProfile();
    const mig = getProgress().slots;
    check(mig.length === 6 && mig[0]?.name === 'Old one' && mig[2] !== null && mig.slice(3).every((s) => s === null), 'pilot profile with 3 slots -> 6, nothing lost', `length ${mig.length}`);
    // a pre-pilot profile (block C6 shape) with 3 slots
    localStorage.setItem(KEY, JSON.stringify({ version: 1, settings: {}, progress: { initialized: true, credits: 10, owned: ['Basic.legs'], slots: [{ ...startKit(catalog, 'earth').loadout, name: 'Ancient' }, null, null], active: null } }));
    reloadProfile();
    const old = getProgress().slots;
    check(old.length === 6 && old[0]?.name === 'Ancient' && old.slice(1).every((s) => s === null), 'old progress without pilots with 3 slots -> 6');

    section('Transfer code with 6 named slots');
    localStorage.removeItem(KEY);
    reloadProfile();
    createPilot(0, { name: 'Code', faction: 'mars' });
    updateProgress((d) => { ensureStarted(d, catalog, 'mars'); for (let i = 0; i < 6; i++) saveSlot(d, i, `Save ${i + 1} ěščř`); });
    const code = await encodeTransfer(getTransferData());
    const dec = await decodeTransfer(code);
    const decSlots = dec.ok ? dec.data.pilots.slots[0].progress.slots : [];
    check(dec.ok && decSlots.length === 6 && decSlots.every((s, i) => s?.name === `Save ${i + 1} ěščř`), 'code carries 6 named slots', `${code.length} characters`);
    check(dec.ok && previewTransferData(dec.data).ok && applyTransferData(dec.data), 'the code imports');
    const oldCode = structuredClone(getTransferData());
    oldCode.pilots.slots[0].progress.slots = oldCode.pilots.slots[0].progress.slots.slice(0, 3);
    check(previewTransferData(oldCode).ok && applyTransferData(oldCode), 'an old code with 3 slots still imports (padded, Profile.js padSavedSlots)');
    reloadProfile();
    check(getProgress().slots.length === 6 && getProgress().slots[2]?.name === 'Save 3 ěščř' && getProgress().slots[3] === null, 'after the old code: 3 slots + 3 empty');
    const tooMany = structuredClone(getTransferData());
    tooMany.pilots.slots[0].progress.slots.push(null);
    check(!previewTransferData(tooMany).ok, 'a code with more slots than this version is refused (nothing lost quietly)');

    section('Workshop (smoke)');
    localStorage.removeItem(KEY);
    reloadProfile();
    createPilot(0, { name: 'Shop', faction: 'earth' });
    const data = await loadLoadoutData({ fresh: true });
    updateProgress((d) => { ensureStarted(d, data.catalog, 'earth'); saveSlot(d, 1); d.slots[2] = { ...d.active, armL: 'SwordKatana.arm' }; });   // slot 3 = other arms
    const wEl = document.getElementById('ui-workshop');
    workshop = new WorkshopScreen(wEl, { navigate: () => {} });
    workshop.open();
    await new Promise((r) => setTimeout(r, 200));
    // [C66 QA] compact bar: 6 chips + the buttons of the selected slot; the name is edited in a dialog
    const chip = (i) => wEl.querySelector(`[data-save-sel="${i}"]`);
    const label = (i) => chip(i)?.querySelector('.ws-save-label')?.textContent;
    const want = savedLoadoutName(data.catalog, getProgress().slots[1], 1);
    check(wEl.querySelectorAll('[data-save-sel]').length === 6 && wEl.querySelectorAll('[data-save]').length === 1 && wEl.querySelectorAll('[data-load]').length === 0,
      'six slot chips, one Save (of the selected slot), no Load button (a tap loads)');
    check(wEl.querySelector('.ws-saves').offsetHeight < 60, 'the saves bar is one row (900 px wide)', `${wEl.querySelector('.ws-saves').offsetHeight} px`);
    check(chip(1)?.classList.contains('sel') && chip(1).classList.contains('on') && chip(1).classList.contains('dflt') && label(1) === want,
      'the slot equal to the active loadout is selected and shows the default role name', label(1));
    check(wEl.querySelector('.ws-roles-live .role-badge') !== null && (chip(1)?.querySelector('i')?.textContent ?? '').length > 0, 'live badge of the active loadout, role icons on the chip');
    const activeBefore = JSON.stringify(getProgress().active);
    chip(0).click();
    check(chip(0).classList.contains('sel') && wEl.querySelector('[data-save="0"]') && wEl.querySelector('[data-ws="rename"]').disabled
      && JSON.stringify(getProgress().active) === activeBefore, 'an empty slot is only selected: Save to it, no Name, the active loadout stays');
    // [C66, user 2026-12-11] a tap on a saved slot loads it at once
    const tick = () => new Promise((r) => setTimeout(r, 0));
    chip(2).click();
    await tick();
    check(getProgress().active.armL === 'SwordKatana.arm' && chip(2).classList.contains('sel') && chip(2).classList.contains('on') && !document.querySelector('.confirm-backdrop'),
      'tap on a saved slot loads its parts at once (no question: the active loadout was saved in slot 2)');
    updateProgress((p) => { p.active = { ...p.active, armL: 'Basic.arm' }; });   // a change saved nowhere
    const confirmBtn = (k) => document.querySelectorAll('.confirm-backdrop:not(.ws-name-backdrop) .confirm-buttons button')[k];
    chip(1).click();
    await tick();
    check(!!confirmBtn(1) && getProgress().active.armL === 'Basic.arm', 'unsaved active loadout: a confirmation comes first');
    confirmBtn(0)?.click();
    await tick();
    check(getProgress().active.armL === 'Basic.arm' && !document.querySelector('.confirm-backdrop'), 'Cancel keeps the unsaved loadout');
    chip(1).click();
    await tick();
    confirmBtn(1)?.click();
    await tick();
    check(getProgress().active.armL === 'RocketVolley.arm' && chip(1).classList.contains('sel'), 'Load in the confirmation loads slot 2');
    // [C66 QA B1] same parts, other cosmetics: the tap still loads the slot (its cosmetics) and the preview camera shows the whole mech
    updateProgress((p) => { p.active = { ...p.active, cosmetics: { head: 'qa_other_head' } }; });
    workshop.cosFocus = 'head';   // as after picking a head cosmetic
    chip(1).click();
    await tick();
    check(!getProgress().active.cosmetics?.head && !document.querySelector('.confirm-backdrop') && workshop.cosFocus === null,
      'same parts + other cosmetics: tap loads the slot cosmetics (no question), camera back on the whole mech', JSON.stringify(getProgress().active.cosmetics ?? null));
    wEl.querySelector('[data-ws="rename"]').click();
    let input = document.querySelector('.ws-name-dialog input[data-name="1"]');
    check(!!input && input.value === '' && input.placeholder === want, 'Name opens the dialog: empty field, placeholder = default role name', input?.placeholder);
    input.value = 'Brick';
    document.querySelector('.ws-name-dialog [data-name-act="ok"]').click();
    check(getProgress().slots[1]?.name === 'Brick' && label(1) === 'Brick' && !document.querySelector('.ws-name-backdrop'), 'OK renames the slot (no new save) and closes the dialog');
    wEl.querySelector('[data-ws="rename"]').click();
    input = document.querySelector('.ws-name-dialog input');
    input.value = 'a<b';
    document.querySelector('.ws-name-dialog [data-name-act="ok"]').click();
    check(getProgress().slots[1]?.name === 'Brick' && !!document.querySelector('.ws-name-backdrop'), 'an invalid name is refused (the slot keeps its name, the dialog stays)');
    const esc = new KeyboardEvent('keydown', { code: 'Escape', key: 'Escape', bubbles: true, cancelable: true });
    input.dispatchEvent(esc);
    check(!document.querySelector('.ws-name-backdrop') && esc.defaultPrevented && getProgress().slots[1]?.name === 'Brick', 'Esc closes the dialog (handled: the menu does not go back)');
    wEl.querySelector('[data-save="1"]').click();
    check(getProgress().slots[1]?.name === 'Brick', 'Save over the named slot keeps the name');
    wEl.querySelector('[data-ws="rename"]').click();
    workshop.close();
    check(!document.querySelector('.ws-name-backdrop'), 'closing the workshop closes an open name dialog');
  } catch (err) {
    check(false, 'storage / workshop tests ran without an exception', err?.stack ?? String(err));
  } finally {
    workshop?.dispose();
    if (backup === null) localStorage.removeItem(KEY); else localStorage.setItem(KEY, backup);
    if (backupB === null) localStorage.removeItem(BKEY); else localStorage.setItem(BKEY, backupB);
    reloadProfile();
  }

  log(`\n<b class="${failures ? 'bad' : 'ok'}">${failures ? `${failures} FAILED` : 'ALL OK'}</b>`);
}

const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;

main().catch((err) => {
  failures++;
  log(`<span class="bad">FAIL</span> exception: ${err?.stack ?? err}`);
  log(`\n<b class="bad">${failures} FAILED</b>`);
});
