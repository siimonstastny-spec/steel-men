// STEEL MEN: Crew - checks of block C87 (pilot portraits): data/portraits.json and its cleaning (genders, sets, defaults, an id
// that is a mech cosmetic too is dropped), portraitsFor with the gender filter (campaign mercenary), image URLs, the profile
// (an old profile without portraits gets the slot's default, an unknown id too, setPilotPortrait refuses unknown / locked),
// cosmetic portraits in the shop (free = get, premium = soon: a test item only here), ownership survives a pilot reset and
// travels in the transfer code together with the portrait, an old code without portraits still imports, the network pilot shape
// (cleanNetPilot keeps the id, acceptPilot drops it), and PortraitPicker (gender filter, lock, choice, dispose).
// Open dev/portraits-test.html through the local server (port 8090). The page saves the real profile and restores it at the end.
import { PROFILE, PROFILE_TRANSFER } from '../src/config.js';
import { PILOT_LIMITS } from '../src/config/pilots.js';
import { PORTRAIT_ERROR, PORTRAIT_GENDER, PORTRAIT_SET, PORTRAIT_UI, PORTRAITS_DATA, PORTRAITS_ROOT_URL } from '../src/config/portraits.js';
import {
  buildPortraitCatalog, defaultPortrait, getPortrait, portraitImageUrl, portraitOwned, portraitRulesOf, portraitsFor, resolvePortrait,
} from '../src/portraits/catalog.js';
import { loadPortraitCatalog, portraitCatalogNow, resetPortraitData } from '../src/portraits/data.js';
import { cleanPortraitId, validPortraitId } from '../src/portraits/shape.js';
import { portraitFaceHtml } from '../src/portraits/html.js';
import { SHOP_STATE, acquirePortrait, canAcquirePortrait, portraitShopEntries, shopEntries } from '../src/cosmetics/shop.js';
import { COSMETIC_ERROR } from '../src/cosmetics/loadout.js';
import { loadCosmeticCatalog } from '../src/cosmetics/data.js';
import {
  applyTransferData, createPilot, getActivePilot, getCampaign, getCosmetics, getPilotPortrait, getPilots, getTransferData, reloadProfile, resetPilot,
  setPilotFactions, setPilotPortrait, setPortraitRules, updateCosmetics, updatePilot,
} from '../src/core/Profile.js';
import { decodeTransfer, encodeTransfer } from '../src/core/ProfileTransfer.js';
import { acceptPilot, cleanNetPilot } from '../src/net/matchSetup.js';
import { loadLoadoutData } from '../src/loadout/data.js';
import { PortraitPicker } from '../src/ui/PortraitPicker.js';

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
const IMAGE_BASE = '../';   // this page sits in dev/

const KEY = PROFILE.storageKey;
const BACKUP_KEY = PROFILE_TRANSFER.backupKey;
function loadRaw(data) {
  if (data === null) localStorage.removeItem(KEY); else localStorage.setItem(KEY, JSON.stringify(data));
  return reloadProfile();
}

async function main() {
  const raw = await (await fetch(new URL(PORTRAITS_DATA.file, PORTRAITS_ROOT_URL))).json();
  const cosmetics = await loadCosmeticCatalog();
  const { catalog } = await loadLoadoutData();
  const factions = catalog.factionIds;

  // ---------------------------------------------------------------- data + catalog
  section('Data and catalog');
  const cat = buildPortraitCatalog(raw, { reservedIds: cosmetics.list.map((it) => it.id) });
  check(cat.problems.length === 0, 'data/portraits.json has no problems', cat.problems.join('; '));
  const base = cat.list.filter((it) => it.set === PORTRAIT_SET.BASE);
  const cosm = cat.list.filter((it) => it.set === PORTRAIT_SET.COSMETIC);
  check(base.length === 10 && cosm.length === 4, '10 base + 4 cosmetic portraits', `${base.length} + ${cosm.length}`);
  check(base.filter((it) => it.gender === PORTRAIT_GENDER.MALE).length === 5 && base.filter((it) => it.gender === PORTRAIT_GENDER.FEMALE).length === 5,
    '5 men + 5 women in the base set');
  check(cosm.every((it) => it.price.currency === 'free'), 'the 4 cosmetic portraits are free now');
  check(cat.list.every((it) => !cosmetics.items[it.id]), 'no portrait id is a mech cosmetic id');
  const images = await Promise.all(cat.list.map(async (it) => (await fetch(new URL(it.image, PORTRAITS_ROOT_URL))).ok));
  check(images.every(Boolean), 'every image of the data exists', cat.list.filter((_, i) => !images[i]).map((it) => it.id).join());
  check(portraitImageUrl(cat, 'merc_m1') === './data/image/portraits/merc_m1.jpg' && portraitImageUrl(cat, 'nope') === null,
    'image URL relative ./data/... (unknown id = null)', portraitImageUrl(cat, 'merc_m1'));
  check(defaultPortrait(cat, 0) === raw.defaults[0] && defaultPortrait(cat, 1) === raw.defaults[1], 'defaults per slot from the data',
    `${defaultPortrait(cat, 0)}, ${defaultPortrait(cat, 1)}`);
  check(defaultPortrait(cat, 0) === defaultPortrait(cat, 0) && getPortrait(cat, defaultPortrait(cat, 1))?.set === PORTRAIT_SET.BASE,
    'the default is deterministic and a base portrait');

  const bad = buildPortraitCatalog({
    defaults: ['merc_x_m1'],
    items: [
      { id: 'ok_a', gender: 'm', image: 'data/a.jpg', set: 'base' },
      { id: 'ok_a', gender: 'm', image: 'data/a.jpg', set: 'base' },
      { id: 'BadId', gender: 'm', image: 'data/b.jpg', set: 'base' },
      { id: 'no_gender', gender: 'x', image: 'data/c.jpg', set: 'base' },
      { id: 'bad_image', gender: 'f', image: '../../etc.jpg', set: 'base' },
      { id: 'bunny_ears', gender: 'f', image: 'data/d.jpg', set: 'cosmetic', price: { currency: 'free', amount: 0 } },
      { id: 'merc_x_m1', gender: 'm', image: 'data/e.jpg', set: 'cosmetic', price: { currency: 'gold', amount: 3 } },
    ],
  }, { reservedIds: ['bunny_ears'] });
  check(bad.list.length === 1 && bad.list[0].id === 'ok_a' && bad.problems.length >= 6,
    'bad items dropped: repeated / bad id, gender, image path, a mech cosmetic id, bad price', bad.problems.join('; '));
  check(bad.defaults[0] === 'ok_a', 'a default that is not a base portrait falls back to the base list', bad.defaults.join());

  // ---------------------------------------------------------------- gender filter (campaign mercenary)
  section('Gender filter');
  const all = portraitsFor(cat, { owned: [] });
  const women = portraitsFor(cat, { gender: PORTRAIT_GENDER.FEMALE, owned: [] });
  // [C91] no spoilers (user 2026-12-12): a campaign portrait not earned is not listed at all
  const listed = cat.list.filter((it) => it.set !== 'campaign');
  check(all.length === listed.length && all.map((e) => e.item.id).join() === listed.map((it) => it.id).join(), 'both genders, data order ([C91] unearned campaign portraits left out)');
  check(women.length === 7 && women.every((e) => e.item.gender === 'f'), 'gender f: 5 base + 2 cosmetic', String(women.length));
  check(all.filter((e) => !e.owned).length === 4, 'without ownership the 4 cosmetic portraits are locked');
  check(portraitsFor(cat, { owned: ['npc_mion'] }).filter((e) => e.item.set === 'campaign').map((e) => e.item.id).join() === 'npc_mion',
    '[C91] an earned campaign portrait is listed (owned)');
  check(portraitsFor(cat, { owned: ['merc_x_f1'], onlyOwned: true }).length === 11, 'onlyOwned: base + owned cosmetic');
  check(portraitOwned(getPortrait(cat, 'merc_m2'), null) && !portraitOwned(getPortrait(cat, 'merc_x_m2'), []), 'base always owned, cosmetic not');
  check(resolvePortrait(cat, 'merc_x_m2', { slot: 1, owned: [] }) === defaultPortrait(cat, 1) && resolvePortrait(cat, 'merc_f3', { slot: 1 }) === 'merc_f3',
    'resolvePortrait: a locked / unknown id -> the slot default');
  check(validPortraitId('merc_m1') && !validPortraitId('Merc M1') && cleanPortraitId(42) === '' && cleanPortraitId('<b>') === '', 'shape checks');
  check(/pt-none/.test(portraitFaceHtml('unknown', { cat })) && /<img/.test(portraitFaceHtml('merc_f2', { cat, base: IMAGE_BASE })),
    'face HTML: unknown id = silhouette, known = image');

  // ---------------------------------------------------------------- profile
  const backup = localStorage.getItem(KEY);
  const backupOfBackup = localStorage.getItem(BACKUP_KEY);
  try {
    loadRaw(null);
    localStorage.removeItem(BACKUP_KEY);
    setPilotFactions(factions, catalog.config.start.faction);
    resetPortraitData();
    const loaded = await loadPortraitCatalog();
    check(portraitCatalogNow() === loaded && loaded.list.length === cat.list.length, 'loadPortraitCatalog: shared catalog, rules applied');

    section('Profile');
    const old = {
      version: PROFILE.version,
      pilots: { active: 0, slots: [{ name: 'Old One', faction: factions[0], xp: 0, skills: {}, progress: {} },
        { name: 'Old Two', faction: factions[0], xp: 0, skills: {}, progress: {}, portrait: 'gone_face' }] },
      cosmetics: { owned: [] },
    };
    loadRaw(old);
    const slots = getPilots().slots;
    check(slots[0]?.portrait === defaultPortrait(cat, 0) && slots[1]?.portrait === defaultPortrait(cat, 1),
      'old profile without portraits / with an unknown id -> the slot defaults', `${slots[0]?.portrait}, ${slots[1]?.portrait}`);
    check(setPilotPortrait(0, 'merc_f4').ok && getPilotPortrait(0) === 'merc_f4' && reloadProfile().pilots.slots[0].portrait === 'merc_f4',
      'setPilotPortrait: a base portrait at any time, saved');
    check(setPilotPortrait(0, 'nope_face').code === PORTRAIT_ERROR.UNKNOWN && setPilotPortrait(0, 'merc_x_m1').code === PORTRAIT_ERROR.LOCKED
      && setPilotPortrait(5, 'merc_m1').code === PORTRAIT_ERROR.SLOT, 'refused: unknown / locked (not owned) / no pilot');
    updatePilot((p) => { p.xp = 10; });
    check(getActivePilot().portrait === 'merc_f4', 'updatePilot keeps the portrait');

    section('Shop (cosmetic portraits)');
    const entries = portraitShopEntries(cat, getCosmetics());
    check(entries.length === 4 && entries.filter((e) => e.state === SHOP_STATE.GET).length === 4,
      'Portraits tab: 4 cosmetic cards Get (free); [C91] unearned campaign portraits not listed');
    check(canAcquirePortrait(getCosmetics(), cat, 'merc_m1').code === COSMETIC_ERROR.OWNED, 'a base portrait counts as owned');
    const premium = buildPortraitCatalog({ items: [...raw.items,
      { id: 'test_premium_face', gender: 'f', image: 'data/image/portraits/merc_f1.jpg', set: 'cosmetic', price: { currency: 'premium', amount: 199 } }] });
    const pe = portraitShopEntries(premium, getCosmetics()).find((e) => e.item.id === 'test_premium_face');
    check(pe?.state === SHOP_STATE.SOON && canAcquirePortrait(getCosmetics(), premium, 'test_premium_face').code === COSMETIC_ERROR.SOON,
      'a premium test portrait shows Soon and cannot be got');
    const r = updateCosmetics((d) => acquirePortrait(d, cat, 'merc_x_f1'));
    check(r.ok && getCosmetics().owned.includes('merc_x_f1') && setPilotPortrait(0, 'merc_x_f1').ok, 'Get (free) -> owned -> the pilot can wear it');
    check(shopEntries(cosmetics, getCosmetics()).every((e) => !getPortrait(cat, e.item.id)), 'the mech cosmetics shop does not list portraits');

    section('Pilot reset keeps the ownership');
    resetPilot(0);
    check(getCosmetics().owned.includes('merc_x_f1'), 'reset pilot: cosmetic portrait still owned');
    check(createPilot(0, { name: 'Fresh', faction: factions[0] }).ok && getPilots().slots[0].portrait === defaultPortrait(cat, 0),
      'new pilot without a choice: the slot default');
    resetPilot(0);
    check(createPilot(0, { name: 'Chosen', faction: factions[0], portrait: 'merc_x_f1' }).ok && getPilots().slots[0].portrait === 'merc_x_f1',
      'new pilot with an owned cosmetic portrait');
    resetPilot(0);
    check(createPilot(0, { name: 'Locked', faction: factions[0], portrait: 'merc_x_m2' }).ok && getPilots().slots[0].portrait === defaultPortrait(cat, 0),
      'new pilot with a locked portrait: the default instead');
    setPilotPortrait(0, 'merc_x_f1');

    section('Transfer code');
    const data = getTransferData();
    const code = await encodeTransfer(data);
    const dec = await decodeTransfer(code);
    check(dec.ok && dec.data.pilots.slots[0].portrait === 'merc_x_f1' && dec.data.cosmetics.owned.includes('merc_x_f1'),
      'the code carries the portrait and its ownership');
    loadRaw(null);
    setPilotFactions(factions, catalog.config.start.faction);
    check(applyTransferData(dec.data) && getPilots().slots[0].portrait === 'merc_x_f1' && getPilotPortrait(0) === 'merc_x_f1'
      && getCosmetics().owned.includes('merc_x_f1'), 'import on an empty device: portrait + ownership arrive');
    const oldCode = structuredClone(dec.data);
    for (const s of oldCode.pilots.slots) if (s) delete s.portrait;
    check(applyTransferData(oldCode) && getPilots().slots[0].portrait === defaultPortrait(cat, 0), 'a code from before portraits imports (default)');
    const unknown = structuredClone(dec.data);
    unknown.pilots.slots[0].portrait = 'future_face';
    check(applyTransferData(unknown) && getPilots().slots[0].portrait === defaultPortrait(cat, 0), 'an unknown portrait id never blocks an import');
    const noOwn = structuredClone(dec.data);
    noOwn.cosmetics.owned = [];
    check(applyTransferData(noOwn) && getPilots().slots[0].portrait === 'merc_x_f1' && getPilotPortrait(0) === defaultPortrait(cat, 0),
      'a portrait no longer owned is kept but shown as the default');

    section('Network pilot shape');
    const np = cleanNetPilot({ name: 'A', level: 3, skills: {}, portrait: 'merc_m3' });
    check(np.portrait === 'merc_m3' && !('portrait' in cleanNetPilot({ name: 'A', level: 3, portrait: '<img>' })), 'cleanNetPilot keeps a valid id only');
    check(JSON.stringify(cleanNetPilot({ name: 'A', level: 3 })) === '{"name":"A","level":3,"skills":{}}',
      'a peer without portraits: the C16 shape unchanged (no key = silhouette)');
    check(!('portrait' in acceptPilot(null, np)), 'acceptPilot drops the portrait (never reaches the balance)');

    // ---------------------------------------------------------------- picker
    section('PortraitPicker');
    const host = document.createElement('div');
    document.body.appendChild(host);
    let picked = null;
    let locked = null;
    const picker = new PortraitPicker(host, { cat, owned: ['merc_x_m1'], selected: 'merc_m1', genderFilter: true, base: IMAGE_BASE,
      onPick: (id) => { picked = id; }, onLocked: (id) => { locked = id; } });
    const cells = () => host.querySelectorAll('[data-pt]');
    const earnedNow = getCampaign().rewards.length;   // [C91] earned campaign portraits are listed, the others hidden
    check(cells().length === 14 + earnedNow && host.querySelectorAll('[data-pt-gender]').length === 3, 'all 14 faces (+ earned campaign ones) + the All / Men / Women tabs', String(cells().length));
    check(host.querySelector('[data-pt="merc_m1"]').classList.contains('on'), 'the chosen face is highlighted');
    host.querySelector(`[data-pt-gender="${PORTRAIT_GENDER.FEMALE}"]`).click();
    check([...cells()].every((c) => getPortrait(cat, c.dataset.pt).gender === 'f')
      && [...cells()].filter((c) => getPortrait(cat, c.dataset.pt).set !== 'campaign').length === 7, 'tab Women: only women (7 + earned campaign ones)');
    host.querySelector('[data-pt="merc_x_f2"]').click();
    check(locked === 'merc_x_f2' && picked === null, 'a locked face is not chosen (onLocked)');
    host.querySelector('[data-pt="merc_f3"]').click();
    check(picked === 'merc_f3' && host.querySelector('[data-pt="merc_f3"]').getAttribute('aria-checked') === 'true', 'a face is chosen');
    host.querySelector(`[data-pt-gender="${PORTRAIT_UI.filterAll}"]`).click();
    check(cells().length === 14 + earnedNow && !host.querySelector('[data-pt="merc_x_m1"]').classList.contains('locked'), 'tab All; an owned cosmetic is unlocked');
    const g = new PortraitPicker(document.createElement('div'), { cat, gender: PORTRAIT_GENDER.MALE });
    const gCells = [...g.host.querySelectorAll('[data-pt]')];
    check(gCells.filter((c) => getPortrait(cat, c.dataset.pt).set !== 'campaign').length === 7 && !g.host.querySelector('[data-pt-gender]'),
      'gender m without the tabs (mercenary step 2; 5 base + 2 cosmetic, campaign ones only when earned)');
    g.dispose();
    picker.dispose();
    check(host.innerHTML === '' && picker.host === null, 'dispose empties the host');
    host.remove();
    info(`pilot slots: ${PILOT_LIMITS.slots}; rules ${JSON.stringify(portraitRulesOf(cat, PILOT_LIMITS.slots).defaults)}`);
    setPortraitRules(portraitRulesOf(cat, PILOT_LIMITS.slots));
  } catch (err) {
    check(false, 'portraits test run', String(err?.stack ?? err));
  } finally {
    if (backup === null) localStorage.removeItem(KEY); else localStorage.setItem(KEY, backup);
    if (backupOfBackup === null) localStorage.removeItem(BACKUP_KEY); else localStorage.setItem(BACKUP_KEY, backupOfBackup);
    reloadProfile();
  }

  // live demo (stays on the page)
  const demo = document.getElementById('picker-demo');
  const live = new PortraitPicker(demo, { cat, owned: getCosmetics().owned, selected: defaultPortrait(cat, 0), genderFilter: true, base: IMAGE_BASE,
    onPick: (id) => info(`demo: picked ${id}`), onLocked: (id) => info(`demo: ${id} is locked`) });
  await tick();
  live.focus();

  log(`\n${failures === 0 ? '<span class="ok">ALL OK</span>' : `<span class="bad">${failures} FAILED</span>`}`);
}

main().catch((err) => { check(false, 'test run', String(err?.stack ?? err)); });
