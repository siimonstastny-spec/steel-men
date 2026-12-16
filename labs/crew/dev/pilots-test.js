// STEEL MEN: Crew - checks of block C14 (pilots): migration of an old profile (progress without pilots), create / switch / reset of
// a pilot, the start kit of every faction is a valid loadout of the catalog, the progress of two pilots is independent, the faction
// of a pilot stays fixed, damaged data is cleaned, everything survives a reload of the profile; a smoke test of the Pilots and New
// pilot screens (incl. the double confirmation of a reset). Open dev/pilots-test.html through the local server (port 8090).
// The page saves the real profile (localStorage steelMenCrew.profile) and restores it at the end.
import { PROFILE } from '../src/config.js';
import { PILOT_LIMITS } from '../src/config/pilots.js';
import { LOADOUT_SLOTS } from '../src/config/loadout.js';
import {
  cleanPilotName, createPilot, getActivePilot, getPilots, getProfile, getProgress, onPilotChange, onProgressChange, reloadProfile,
  resetPilot, setActivePilot, setPilotFactions, updatePilot, updateProgress,
} from '../src/core/Profile.js';
import { availableTo, getPart, startKit } from '../src/loadout/catalog.js';
import { levelGate } from '../src/progression/progression.js';   // [C90] the start kit has no level gate
import { validateLoadout } from '../src/loadout/loadout.js';
import { ensureStarted, loadSlot, saveSlot } from '../src/loadout/progress.js';
import { loadLoadoutData } from '../src/loadout/data.js';
import { ensureHangarData } from '../src/ui/HangarContext.js';
import { PilotsScreen } from '../src/ui/PilotsScreen.js';
import { PilotCreateScreen } from '../src/ui/PilotCreateScreen.js';

const out = document.getElementById('out');
const lines = [];
let failures = 0;
const log = (s) => { lines.push(s); out.innerHTML = lines.join('\n'); };
const check = (ok, label, detail = '') => {
  if (!ok) failures++;
  log(`<span class="${ok ? 'ok' : 'bad'}">${ok ? 'OK  ' : 'FAIL'}</span> ${label}${detail ? ` - ${detail}` : ''}`);
};
const section = (title) => log(`\n<b>${title}</b>`);
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));

const KEY = PROFILE.storageKey;
const stored = () => { try { return JSON.parse(localStorage.getItem(KEY)); } catch { return null; } };
/** Puts raw data into the storage and reads the profile again */
function loadRaw(data) {
  if (data === null) localStorage.removeItem(KEY); else localStorage.setItem(KEY, typeof data === 'string' ? data : JSON.stringify(data));
  return reloadProfile();
}

async function main() {
  const { catalog, progression } = await loadLoadoutData({ fresh: true });
  const start = catalog.config.start;
  const ids = catalog.factionIds;

  // ---- start kit per faction (pure) ----
  section('Start kit per faction');
  for (const f of ids) {
    const kit = startKit(catalog, f);
    const p = { initialized: false, credits: 0, owned: [], slots: [null, null, null], active: null };
    ensureStarted(p, catalog, f);
    const v = validateLoadout(catalog, p.active, { owned: p.owned });
    const arms = start.byFaction[f];
    const allT1 = Object.values(arms).every((id) => levelGate(progression, id, f) === null);   // [C90] no level gate (was: tier 1)
    check(v.ok && p.active.faction === f && p.faction === f && p.credits === start.credits
      && p.active[start.armSlots.ranged] === arms.ranged && p.active[start.armSlots.melee] === arms.melee
      && p.active.legs === start.loadout.legs && p.active.torso === start.loadout.torso
      && kit.owned.every((id) => p.owned.includes(id) && availableTo(getPart(catalog, id), f)) && allT1,
    `faction ${f}: valid start loadout of the catalog (Basic legs / torso / arm + melee & ranged T1 of the faction)`,
    `${p.active.armL} / ${p.active.armR}${v.warnings.length ? `, warnings: ${v.warnings.map((w) => w.code).join()}` : ''}`);
  }
  check(ids.every((f) => start.byFaction[f]), 'every faction of the catalog has a start kit in data/loadout.json');
  check(startKit(catalog, 'Q').faction === start.faction, 'unknown faction -> the default faction kit');

  // ---- names ----
  section('Names');
  check(cleanPilotName('  Žluťoučký   kůň ') === 'Žluťoučký kůň' && cleanPilotName('Ace_7-b') === 'Ace_7-b', 'valid names (diacritics, digits, space, - and _), trimmed');
  check([null, 5, 'a', ' ', '<b>x</b>', 'x'.repeat(PILOT_LIMITS.nameMax + 1), 'Neo!', 'a.b'].every((n) => cleanPilotName(n) === null), 'invalid names refused');

  const backup = localStorage.getItem(KEY);
  try {
    // ---- migration ----
    section('Migration of an old profile');
    // [C133] faction ids are planet ids (the FN1 conversion of old one-letter keys is gone: such a profile is not converted)
    const oldSlot = { faction: 'earth', legs: 'Basic.legs', torso: 'Basic.torso', armL: 'Basic.arm', armR: 'Basic.arm', name: 'Old Earth' };
    const oldActive = { faction: 'mars', legs: 'Basic.legs', torso: 'Basic.torso', armL: 'GunMini.arm', armR: 'Basic.arm' };
    loadRaw({ version: 1, settings: { language: 'cs' }, progress: {
      initialized: true, credits: 777, tier: 2, owned: ['Basic.legs', 'Basic.torso', 'Basic.arm', 'GunMini.arm'],
      missions: { first_steps: { done: true, plays: 2, wins: 1, bestSeconds: 40 } }, slots: [oldSlot, null, null], active: oldActive } });
    const m = getActivePilot();
    check(m && m.name === PILOT_LIMITS.migratedName && m.faction === 'mars' && m.xp === 0 && Object.keys(m.skills).length === 0
      && getPilots().active === 0 && getPilots().slots[1] === null, 'old progress -> pilot 1 (name, faction of the active loadout = mars, xp 0)');
    check(getProgress().credits === 777 && getProgress().owned.includes('GunMini.arm'), 'credits and parts are kept');
    check(!('tier' in getProgress()) && !('missions' in getProgress()), '[C90] the old tier and missions are dropped');
    check(getProgress().slots[0]?.faction === 'mars' && getProgress().slots[0]?.name === 'Old Earth', 'a saved loadout of another faction gets the pilot\'s faction');
    check(!('progress' in getProfile()), 'the old progress key is gone from the profile');
    updateProgress((p) => { ensureStarted(p, catalog); });
    check(stored()?.pilots && !('progress' in stored()), 'after the next save the storage holds pilots, no progress');
    const lr = updateProgress((p) => loadSlot(p, catalog, 0));
    check(lr.ok && getProgress().active.faction === 'mars' && validateLoadout(catalog, getProgress().active, { owned: getProgress().owned }).ok,
      'loading that saved loadout repairs it to the pilot\'s faction');

    loadRaw({ version: 1, settings: {}, progress: { initialized: false, credits: 0 } });
    check(getActivePilot() === null && getPilots().slots.every((s) => s === null), 'an old progress that never started -> no pilot (New pilot opens)');

    loadRaw({ version: 1, settings: {}, progress: { initialized: true, credits: 50, slots: 'x', active: 7 } });
    check(getActivePilot() === null, '[C133] old progress without any faction -> no pilot, no default faction (New pilot opens)');
    setPilotFactions(ids, start.faction);
    // [C133] user 2026-12-16: an old / unknown faction gets no faction; the player chooses again as with a new profile
    loadRaw({ version: 3, settings: {}, pilots: { active: 0, slots: [{ name: 'Old Zed', faction: 'zz', xp: 5, progress: { initialized: true, credits: 9 } }, null] } });
    check(getActivePilot() === null && getPilots().slots.every((s) => s === null), 'a pilot of an unknown faction is dropped (no default faction)');
    loadRaw({ version: 3, settings: {}, pilots: { active: 0, slots: [{ name: 'Old Null', faction: null, xp: 5, progress: { initialized: true, credits: 9 } }, null] } });
    check(getActivePilot() === null, 'a pilot without a faction is dropped once the data is known (no default faction)');
    loadRaw({ version: 1, settings: {}, progress: { initialized: true, credits: 50, slots: [{ faction: 'Z', legs: 'Basic.legs' }], active: { faction: 'Z' } } });
    check(getActivePilot() === null, 'old progress with an old one-letter faction -> no pilot');

    // ---- create / switch / reset ----
    section('Create, switch, reset');
    loadRaw(null);
    check(getActivePilot() === null && getProgress().initialized === false, 'empty storage: no pilot, an unsaved new progress');
    updateProgress((p) => { p.credits = 99; });
    check(stored() === null || !stored().progress, 'progress without a pilot is never saved');
    check(createPilot(0, { name: 'a', faction: 'earth' }).code === 'name' && createPilot(0, { name: 'Alpha', faction: 'Q' }).code === 'faction'
      && createPilot(5, { name: 'Alpha', faction: 'earth' }).code === 'slot', 'createPilot refuses a bad name / unknown faction / slot');
    let pilotEvents = 0;
    let progressEvents = 0;
    const offA = onPilotChange(() => { pilotEvents++; });
    const offB = onProgressChange(() => { progressEvents++; });
    const r0 = createPilot(0, { name: 'Alpha', faction: ids[0] });
    updateProgress((p) => { ensureStarted(p, catalog, ids[0]); });
    const r1 = createPilot(1, { name: 'Bravo', faction: ids[1] });
    updateProgress((p) => { ensureStarted(p, catalog, ids[1]); });
    check(r0.ok && r1.ok && getPilots().active === 1 && getActivePilot().name === 'Bravo' && pilotEvents >= 2 && progressEvents >= 2,
      'two pilots created, the new one is active, listeners called');
    check(createPilot(0, { name: 'Again', faction: ids[0] }).code === 'slot', 'an occupied slot is refused');
    check(getProgress().active.faction === ids[1] && getProgress().owned.includes(start.byFaction[ids[1]].melee), 'pilot 2 has the start kit of its faction');
    updateProgress((p) => { p.credits = 1234; });
    updatePilot((d) => { d.xp = 50; d.skills = { armor: 2 }; d.faction = ids[0]; d.name = '<bad>'; });
    check(getActivePilot().xp === 50 && getActivePilot().skills.armor === 2 && getActivePilot().faction === ids[1] && getActivePilot().name === 'Bravo',
      'updatePilot: xp / skills saved, faction fixed, an invalid name keeps the old one');
    updateProgress((p) => { p.active.faction = ids[0]; p.faction = ids[0]; });
    check(getProgress().active.faction === ids[1] && getProgress().faction === ids[1], 'updateProgress cannot change the pilot\'s faction');
    check(setActivePilot(0) && getActivePilot().name === 'Alpha' && getProgress().credits === start.credits && getProgress().active.faction === ids[0],
      'switching to pilot 1: its own progress (credits untouched by pilot 2)');
    updateProgress((p) => { p.credits = 5; saveSlot(p, 2, 'A-save'); });
    check(setActivePilot(1) && getProgress().credits === 1234 && getProgress().slots[2] === null, 'pilot 2 keeps its credits, pilot 1\'s save is not there');
    check(!setActivePilot(7) && getPilots().active === 1, 'switching to a bad slot is refused');

    reloadProfile();
    const pl = getPilots();
    check(pl.active === 1 && pl.slots[0]?.name === 'Alpha' && pl.slots[0].progress.credits === 5 && pl.slots[0].progress.slots[2]?.name === 'A-save'
      && pl.slots[1]?.progress.credits === 1234 && pl.slots[1].xp === 50 && pl.slots[1].skills.armor === 2, 'everything survives a reload');

    resetPilot(1);
    check(getPilots().slots[1] === null && getPilots().active === 0 && getActivePilot().name === 'Alpha' && getProgress().credits === 5,
      'reset clears the slot completely, the other pilot becomes active');
    check(createPilot(1, { name: 'Charlie', faction: ids[2] ?? ids[0] }).ok && getActivePilot().xp === 0 && getProgress().initialized === false
      && getProgress().credits === 0, 'a new pilot in the reset slot starts from nothing (new faction choice)');
    resetPilot(0);
    resetPilot(1);
    check(getActivePilot() === null && getPilots().active === 0, 'both reset: no pilot');
    offA();
    offB();

    // ---- damaged data ----
    section('Damaged data');
    loadRaw({ version: 1, settings: {}, pilots: { active: 5, slots: [
      { name: 'x', faction: 'Q' },
      { name: 'Ok', faction: ids[0], xp: -5, skills: { a: 3.6, 'bad id!': 2, b: -1, c: 'x' }, progress: { credits: 'no', owned: 'x', active: { faction: 'Q' } } },
      { name: 'Third', faction: 'Q' },
    ] } });
    const g = getPilots();
    const ok = g.slots[1];
    check(g.slots.length === PILOT_LIMITS.slots && g.slots[0] === null && g.active === 1 && ok?.xp === 0 && ok.skills.a === 4 && ok.skills.b === 0
      && !('bad id!' in ok.skills) && !('c' in ok.skills) && ok.progress.credits === 0 && ok.progress.owned.length === 0 && ok.progress.active === null,
    'bad pilots dropped, active moved to a pilot, numbers clamped, skills cleaned', JSON.stringify(ok?.skills));
    loadRaw({ version: 1, settings: {}, pilots: { active: 0, slots: [{ name: 'Qq', faction: 'Q' }, null] } });
    check(getActivePilot() === null, 'a pilot of an unknown faction is dropped');
    loadRaw({ version: 1, settings: {}, pilots: 'garbage' });
    check(getActivePilot() === null && getPilots().slots.every((s) => s === null), 'garbage pilots -> empty slots');
    loadRaw('{not json');
    check(getActivePilot() === null && getProgress().credits === 0, 'broken storage -> no pilot');

    // ---- screens (smoke) ----
    section('Screens (smoke test)');
    loadRaw(null);
    await ensureHangarData();   // the screens read the shared hangar data (no pilot now: its start goes to the unsaved progress)
    const nav = [];
    const created = [];
    const createEl = document.getElementById('ui-create');
    const pilotsEl = document.getElementById('ui-pilots');
    const createScreen = new PilotCreateScreen(createEl, { navigate: (s) => nav.push(s) });
    const pilotsScreen = new PilotsScreen(pilotsEl, { navigate: (s) => nav.push(s), onCreate: (slot) => created.push(slot) });
    try {
      createScreen.setSlot(0);
      createScreen.open();
      await tick(150);
      check(createEl.querySelectorAll('[data-faction]').length === ids.length && createEl.querySelectorAll('.pilot-kit-row').length === ids.length * LOADOUT_SLOTS.length,
        'New pilot: a card per faction with the 4 start parts');
      check(createEl.querySelector('[data-pc="back"]').hidden && createEl.querySelector('[data-pc="create"]').disabled, 'no pilot yet: no Back, Create waits for a faction');
      const input = createEl.querySelector('[data-role="name"]');
      input.value = 'Echo One';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      createEl.querySelector(`[data-faction="${ids[1]}"]`).click();
      createEl.querySelector('[data-pc="create"]').click();
      check(getActivePilot()?.name === 'Echo One' && getActivePilot().faction === ids[1] && getProgress().initialized
        && getProgress().active?.faction === ids[1] && nav.at(-1) === 'home', 'Create: pilot made with the start kit, active, back home');
      createScreen.close();

      createPilot(1, { name: 'Foxtrot', faction: ids[0] });
      updateProgress((p) => { ensureStarted(p, catalog, ids[0]); });
      pilotsScreen.open();
      check(pilotsEl.querySelectorAll('.pilot-slot').length === 2 && pilotsEl.querySelectorAll('.pilot-slot.on').length === 1 && pilotsEl.querySelectorAll('[data-reset]').length === 2,
        'Pilots: two slots, one active, reset buttons');
      pilotsEl.querySelector('[data-select="0"]').click();
      check(getPilots().active === 0 && pilotsEl.querySelector('[data-select="0"]').disabled, 'Select makes the pilot active (the screen redraws)');
      pilotsEl.querySelector('[data-reset="0"]').click();
      await tick();
      document.querySelector('.confirm-backdrop button:not(.danger)')?.click();   // cancel the first question
      await tick();
      check(getPilots().slots[0]?.name === 'Echo One' && created.length === 0, 'cancelling the reset keeps the pilot');
      pilotsEl.querySelector('[data-reset="0"]').click();
      await tick();
      document.querySelector('.confirm-backdrop button.danger')?.click();
      await tick();
      check(getPilots().slots[0] !== null, 'one confirmation is not enough');
      document.querySelector('.confirm-backdrop button.danger')?.click();
      await tick();
      check(getPilots().slots[0] === null && created.at(-1) === 0 && getActivePilot()?.name === 'Foxtrot', 'second confirmation: slot cleared, New pilot asked for slot 0');
      pilotsEl.querySelector('[data-create="0"]').click();
      check(created.length === 2 && created.at(-1) === 0, 'an empty slot offers New pilot');
      createScreen.setSlot(0);
      createScreen.open();
      await tick(50);
      check(!createEl.querySelector('[data-pc="back"]').hidden, 'with a pilot New pilot has Back');
      createEl.querySelector('[data-pc="back"]').click();
      check(nav.at(-1) === 'pilots' && getPilots().slots[0] === null, 'Back leaves the slot empty');
    } finally {
      pilotsScreen.dispose();
      createScreen.dispose();
      document.querySelectorAll('.confirm-backdrop').forEach((b) => b.remove());
    }
  } catch (err) {
    check(false, 'pilots test run', String(err?.stack ?? err));
  } finally {
    if (backup === null) localStorage.removeItem(KEY); else localStorage.setItem(KEY, backup);
    reloadProfile();
  }

  log(`\n${failures === 0 ? '<span class="ok">ALL OK</span>' : `<span class="bad">${failures} FAILED</span>`}`);
}

main().catch((err) => { check(false, 'test run', String(err?.stack ?? err)); });
