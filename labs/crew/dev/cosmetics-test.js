// STEEL MEN: Crew - checks of block C18 (cosmetics): data/cosmetics.json and its cleaning, shape checks of stored / received data,
// repair of worn items (unknown, other slot, other faction, not owned), the shop rules (free = get, premium = soon), ownership
// shared by two pilots (a pilot reset keeps it), a loadout with cosmetics survives mount / save / load / reload, the enemy of a
// mission wears its cosmetics, the network start payload carries them both ways (host <-> client) without changing the data
// fingerprint, a match with cosmetics has the same stateHash as without, and the arena view (MechsView) draws them on an enemy.
// Open dev/cosmetics-test.html through the local server (port 8090). The page saves the real profile and restores it at the end.
import * as THREE from 'three';
import { ArenaSim } from '../src/sim/ArenaSim.js';
import { resolveMatch } from '../src/sim/match.js';
import { Rng } from '../src/sim/Rng.js';
import { createBrain } from '../src/ai/MechBrain.js';
import { ARENA_SIM, ARENA_AI, MECH_SHAPE, MECH_VIEW, TARGET_SHAPES, PROFILE, NET_LOBBY } from '../src/config.js';
import { LOADOUT_IDS, LOADOUT_ROOT_URL } from '../src/config/loadout.js';
import { COSMETIC_LIMITS, COSMETICS_DATA } from '../src/config/cosmetics.js';
import { buildCosmeticCatalog, cosmeticFit, getCosmetic, usedCosmeticSlots } from '../src/cosmetics/catalog.js';
import { cleanCosmeticsShape, cleanCosmeticsState, sameCosmetics } from '../src/cosmetics/shape.js';
import { COSMETIC_ERROR, canWearCosmetic, mountCosmetic, repairCosmetics, repairProgressCosmetics } from '../src/cosmetics/loadout.js';
import { SHOP_STATE, acquireCosmetic, canAcquire, shopEntries } from '../src/cosmetics/shop.js';
import { matchCosmeticsFor, mechCosmeticsList, setMatchCosmetics } from '../src/cosmetics/matchCosmetics.js';
import { CosmeticLibrary } from '../src/cosmetics/CosmeticLibrary.js';
import { loadLoadoutData } from '../src/loadout/data.js';
import { startKit } from '../src/loadout/catalog.js';
import { copyLoadout, repairLoadout } from '../src/loadout/loadout.js';
import { enemyMechId, mergeBalancePatch } from '../src/loadout/convert.js';
import { buildSession } from '../src/loadout/missions.js';
import { ensureStarted, loadSlot, mountPart, saveSlot } from '../src/loadout/progress.js';
import {
  createPilot, getActivePilot, getCosmetics, getProgress, reloadProfile, resetPilot, setActivePilot, setPilotFactions, updateCosmetics,
  updateProgress,
} from '../src/core/Profile.js';
import { cleanNetLoadout, dataFingerprint, matchFromStart, netCosmetics, netMechId, planMatch, readStartPayload, startBalance, startPayload } from '../src/net/matchSetup.js';
import { ModelLibrary } from '../src/view/assets/ModelLibrary.js';
import { MechsView } from '../src/view/MechsView.js';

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
const fetchJson = async (path) => (await fetch(new URL(path, LOADOUT_ROOT_URL))).json();
const rules = { sim: ARENA_SIM, mech: MECH_SHAPE, targets: TARGET_SHAPES, ai: ARENA_AI };
const EARS = 'bunny_ears';
const SIM_TICKS = 900;
const HASH_EVERY = 30;

const KEY = PROFILE.storageKey;
const stored = () => { try { return JSON.parse(localStorage.getItem(KEY)); } catch { return null; } };
function loadRaw(data) {
  if (data === null) localStorage.removeItem(KEY); else localStorage.setItem(KEY, JSON.stringify(data));
  return reloadProfile();
}

/** A match of a session, run headless: state hashes every HASH_EVERY ticks */
function runHashes(balance, arena, session) {
  const b = mergeBalancePatch(balance, session.arenaOptions.balancePatch);
  const sim = new ArenaSim({ balance: b, arena, match: resolveMatch(b, session.arenaMode, session.arenaOptions), rules, seed: 11, createBrain, autoPlayer: true });
  const hashes = [];
  for (let i = 0; i < SIM_TICKS; i++) {
    sim.step(null);
    if (i % HASH_EVERY === 0) hashes.push(sim.stateHash());
  }
  hashes.push(sim.stateHash());
  return hashes;
}

const lobbyOf = (sizes, slotPeers) => {
  const slots = [];
  for (let i = 1; i <= NET_LOBBY.slots; i++) slots.push({ slot: i, peerId: slotPeers[i] ?? null, name: slotPeers[i] ? `P${i}` : '', ready: true });
  return { mode: 'duel', difficulty: 'medium', sizes, slots };
};

async function main() {
  const { catalog, missions, balance } = await loadLoadoutData({ fresh: true });
  const duel = await fetchJson('data/arenas/duel.json');
  const raw = await fetchJson(COSMETICS_DATA.file);
  const ids = catalog.factionIds;

  // ---- data ----
  section('Data (data/cosmetics.json)');
  const cat = buildCosmeticCatalog(raw, { factionIds: ids });
  const ears = getCosmetic(cat, EARS);
  check(cat.problems.length === 0, 'the data has no problems', cat.problems.join('; '));
  check(['head', 'back', 'shoulderL', 'shoulderR'].every((s) => cat.slots.includes(s)) && usedCosmeticSlots(cat).join() === 'head',
    'slots head / back / shoulderL / shoulderR; only head has items now');
  check(!!ears && ears.slot === 'head' && ears.factions === null && ears.price.currency === 'free' && ears.price.amount === 0
    && ears.model === 'models/cosmetics/bunny_ears.glb' && ears.placeholder === 'bunnyEars', 'bunny ears: head, all factions, free, GLB + placeholder');
  check(['earth', 'mars', 'mercury'].every((t) => cosmeticFit(cat, t, 'head').scale > 0) && cosmeticFit(cat, 'nope', 'head').offset.join() === '0,0,0',
    'fit per model type (defaults for an unknown type)');
  const synth = buildCosmeticCatalog({
    slots: ['head', 'back', 'bad slot!'],
    items: [
      { id: 'y_horns', slot: 'head', placeholder: 'bunnyEars', factions: ['Y'], price: { currency: 'free', amount: 0 } },
      { id: 'gold_crown', slot: 'head', placeholder: 'bunnyEars', factions: null, price: { currency: 'premium', amount: 199 } },
      { id: 'cape', slot: 'back', placeholder: 'bunnyEars', factions: null, price: { currency: 'free', amount: 0 } },
      { id: 'Bad Id', slot: 'head', placeholder: 'x', price: { currency: 'free' } },
      { id: 'nowhere', slot: 'feet', placeholder: 'x', price: { currency: 'free' } },
      { id: 'no_price', slot: 'head', placeholder: 'x' },
      { id: 'alien', slot: 'head', placeholder: 'x', factions: ['Q'], price: { currency: 'free' } },
      { id: 'no_look', slot: 'head', price: { currency: 'free' } },
      { id: 'y_horns', slot: 'head', placeholder: 'x', price: { currency: 'free' } },
    ],
    fit: { earth: { head: { offset: [0, 1, 'x'], scale: -2 } } },
  }, { factionIds: ids });
  check(synth.list.map((i) => i.id).join() === 'y_horns,gold_crown,cape' && synth.problems.length === 6 && !synth.slots.includes('bad slot!'),
    'broken items are dropped with a problem line (id, slot, price, faction, look, repeat)', synth.problems.join('; '));
  check(cosmeticFit(synth, 'earth', 'head').offset.join() === '0,0,0' && cosmeticFit(synth, 'earth', 'head').scale === 1, 'a broken fit falls back to the defaults');
  check(buildCosmeticCatalog(null).list.length === 0 && buildCosmeticCatalog('x').problems.length === 1, 'no data = an empty catalog');

  // ---- shape ----
  section('Shape of stored / received cosmetics');
  check(cleanCosmeticsShape({ head: EARS, back: null }).head === EARS && Object.keys(cleanCosmeticsShape({ head: EARS, back: null })).length === 1,
    'empty slots are left out');
  check([null, 5, 'x', [EARS], {}, { head: 7 }, { 'bad slot': EARS }, { head: 'Bad Id' }, { head: 'x'.repeat(40) }].every((v) => cleanCosmeticsShape(v) === null),
    'garbage shapes give nothing');
  const many = Object.fromEntries(Array.from({ length: COSMETIC_LIMITS.maxSlots + 5 }, (_, i) => [`s${String.fromCharCode(97 + i)}`, EARS]));
  check(Object.keys(cleanCosmeticsShape(many)).length === COSMETIC_LIMITS.maxSlots, 'at most maxSlots slots');
  check(cleanCosmeticsState({ owned: [EARS, EARS, 'Bad', 7] }).owned.join() === EARS && cleanCosmeticsState(null).owned.length === 0, 'owned: unique valid ids');
  check(sameCosmetics({ head: EARS }, { head: EARS, back: null }) && !sameCosmetics({ head: EARS }, null) && sameCosmetics(null, {}), 'sameCosmetics');

  // ---- repair / wear ----
  section('Wearing and repair');
  const rep = repairCosmetics(synth, { head: 'nope', back: 'y_horns' }, { faction: 'Y' });
  check(rep.cosmetics === null && rep.dropped.length === 2, 'unknown id and an item in the wrong slot are dropped');
  check(repairCosmetics(synth, { head: 'y_horns' }, { faction: 'X' }).cosmetics === null && repairCosmetics(synth, { head: 'y_horns' }, { faction: 'Y' }).cosmetics?.head === 'y_horns',
    'an item of another faction is dropped');
  check(repairCosmetics(synth, { back: 'cape' }, { owned: [] }).cosmetics === null && repairCosmetics(synth, { back: 'cape' }, { owned: ['cape'] }).cosmetics?.back === 'cape',
    'an item that is not owned is dropped (when ownership is checked)');
  const loX = { ...startKit(catalog, 'X').loadout, faction: 'X' };
  check(canWearCosmetic(synth, loX, 'head', 'y_horns', ['y_horns']).code === COSMETIC_ERROR.FACTION
    && canWearCosmetic(synth, loX, 'head', 'cape', ['cape']).code === COSMETIC_ERROR.SLOT
    && canWearCosmetic(synth, loX, 'back', 'cape', []).code === COSMETIC_ERROR.NOT_OWNED
    && canWearCosmetic(synth, loX, 'feet', null, []).code === COSMETIC_ERROR.SLOT
    && canWearCosmetic(synth, loX, 'back', null, []).ok, 'canWearCosmetic: faction / slot / ownership; "None" is always fine');

  // ---- shop ----
  section('Shop');
  const st = { owned: [] };
  check(canAcquire(st, synth, 'gold_crown').code === COSMETIC_ERROR.SOON && canAcquire(st, synth, 'nope').code === COSMETIC_ERROR.UNKNOWN, 'premium = soon, unknown = refused');
  check(acquireCosmetic(st, synth, 'cape').ok && st.owned.join() === 'cape' && acquireCosmetic(st, synth, 'cape').code === COSMETIC_ERROR.OWNED, 'a free item is acquired once');
  const cards = shopEntries(synth, st, { faction: 'X' });
  check(cards.length === 3 && cards.find((c) => c.item.id === 'cape').state === SHOP_STATE.OWNED && cards.find((c) => c.item.id === 'gold_crown').state === SHOP_STATE.SOON
    && cards.find((c) => c.item.id === 'y_horns').fits === false && shopEntries(synth, st, { faction: 'X', onlyFaction: true }).length === 2
    && shopEntries(synth, st, { slot: 'back' }).length === 1, 'cards: states, faction filter, slot filter');

  // ---- profile: shared ownership, loadouts ----
  const backup = localStorage.getItem(KEY);
  try {
    section('Profile: ownership shared by the pilots, loadouts');
    loadRaw(null);
    setPilotFactions(ids, catalog.config.start.faction);
    createPilot(0, { name: 'Ears X', faction: 'X' });
    updateProgress((p) => { ensureStarted(p, catalog); });
    const got = updateCosmetics((d) => acquireCosmetic(d, cat, EARS));
    check(got.ok && getCosmetics().owned.includes(EARS) && stored()?.cosmetics?.owned?.includes(EARS), 'acquired bunny ears are saved in profile.cosmetics');
    createPilot(1, { name: 'Ears Y', faction: 'Y' });
    updateProgress((p) => { ensureStarted(p, catalog); });
    check(getActivePilot().faction === 'Y' && getCosmetics().owned.includes(EARS), 'the second pilot owns them too (shared by the device)');
    const wearY = updateProgress((p) => mountCosmetic(p, cat, 'head', EARS, getCosmetics().owned));
    check(wearY.ok && getProgress().active.cosmetics?.head === EARS, 'pilot 2 wears the ears');
    setActivePilot(0);
    check(!getProgress().active.cosmetics, 'pilot 1 has its own loadout (wears nothing yet)');
    updateProgress((p) => mountCosmetic(p, cat, 'head', EARS, getCosmetics().owned));
    updateProgress((p) => saveSlot(p, 0, 'Bunny'));
    const s = stored();
    const p0 = s?.pilots?.slots?.[0]?.progress;
    check(p0?.active?.cosmetics?.head === EARS && p0?.slots?.[0]?.cosmetics?.head === EARS, 'active and saved loadout carry the cosmetics in the storage');
    // mounting a part keeps the cosmetics
    const armR = getProgress().active.armR;
    const basic = catalog.config.start.owned.find((id) => catalog.parts[id]?.section === 'arm');   // the basic arm fits every torso
    const other = basic && basic !== armR ? basic : getProgress().owned.find((id) => id !== armR && catalog.parts[id]?.section === 'arm');
    if (other) {
      const m = updateProgress((p) => mountPart(p, catalog, 'armR', other));
      check(m.ok && getProgress().active.cosmetics?.head === EARS, 'mounting a part keeps the worn cosmetics', other);
    }
    updateProgress((p) => mountCosmetic(p, cat, 'head', null, getCosmetics().owned));
    check(!getProgress().active.cosmetics, '"None" takes the ears off');
    reloadProfile();
    const loaded = updateProgress((p) => loadSlot(p, catalog, 0, { catalog: cat, owned: getCosmetics().owned }));
    check(loaded.ok && getProgress().active.cosmetics?.head === EARS && getActivePilot().name === 'Ears X', 'after a reload the saved loadout loads with its cosmetics');
    resetPilot(1);
    check(getCosmetics().owned.includes(EARS) && reloadProfile().cosmetics.owned.includes(EARS), 'resetting a pilot keeps the cosmetics of the device');
    // garbage in the storage
    const g = stored();
    g.cosmetics = { owned: [EARS, 'Bad Id', 9] };
    g.pilots.slots[0].progress.active.cosmetics = { head: 'Bad Id', back: EARS, 'x y': EARS };
    loadRaw(g);
    check(getCosmetics().owned.join() === EARS && JSON.stringify(getProgress().active.cosmetics) === JSON.stringify({ back: EARS }),
      'garbage in the storage is cleaned (shape)');
    updateProgress((p) => repairProgressCosmetics(p, cat, getCosmetics().owned));
    check(!getProgress().active.cosmetics, 'the repair against the catalog drops an item worn in the wrong slot');
  } finally {
    if (backup === null) localStorage.removeItem(KEY); else localStorage.setItem(KEY, backup);
    reloadProfile();
  }

  // ---- loadout helpers (pure) ----
  section('Loadout helpers');
  const withEars = { ...loX, cosmetics: { head: EARS } };
  check(copyLoadout(withEars).cosmetics?.head === EARS && !('cosmetics' in copyLoadout(loX)), 'copyLoadout keeps the cosmetics (no key when none)');
  check(repairLoadout(catalog, withEars, null)?.cosmetics?.head === EARS, 'repairLoadout keeps the cosmetics');
  const pY = { initialized: false, credits: 0, tier: 1, owned: [], missions: {}, slots: [null, null, null], active: null };
  ensureStarted(pY, catalog, 'X');
  pY.slots[1] = { ...copyLoadout(pY.active), cosmetics: { head: 'y_horns' } };
  const ly = loadSlot(pY, catalog, 1, { catalog: synth, owned: ['y_horns'] });
  check(ly.ok && ly.repaired && !pY.active.cosmetics, 'loading a slot drops an item of another faction (repaired)');

  // ---- missions ----
  section('Missions: enemies wear cosmetics');
  const scout = missions.find((m) => m.enemies.some((e) => e.cosmetics?.head === EARS));
  check(!!scout, 'a mission has an enemy in bunny ears', scout?.id ?? 'none');
  if (scout) {
    const enemyIdx = scout.enemies.findIndex((e) => e.cosmetics?.head === EARS);
    const session = buildSession(catalog, { mission: scout, loadout: withEars, cosmetics: cat });
    const enemyId = enemyMechId(scout.id, enemyIdx);
    check(session.arenaOptions.cosmetics?.[enemyId]?.head === EARS && session.arenaOptions.cosmetics?.[LOADOUT_IDS.playerMech]?.head === EARS,
      'arenaOptions.cosmetics: the enemy and the player by balance mech id', JSON.stringify(session.arenaOptions.cosmetics));
    const plain = buildSession(catalog, { mission: { ...scout, enemies: scout.enemies.map(({ cosmetics, ...e }) => e) }, loadout: loX });
    check(JSON.stringify(plain.arenaOptions.balancePatch) === JSON.stringify(session.arenaOptions.balancePatch) && !plain.arenaOptions.cosmetics,
      'the balance patch is the same with and without cosmetics');
    const a = runHashes(balance, duel, session);
    const b = runHashes(balance, duel, plain);
    check(a.length === b.length && a.every((h, i) => h === b[i]), 'stateHash of a match with cosmetics = without', `${a.length} hashes`);
    // the arena view draws the enemy's ears (MechsView + the round's table, as MainMenu sets it)
    section('Arena view: the enemy wears the ears');
    setMatchCosmetics(session.arenaOptions.cosmetics);
    const merged = mergeBalancePatch(balance, session.arenaOptions.balancePatch);
    const sim = new ArenaSim({ balance: merged, arena: duel, match: resolveMatch(merged, session.arenaMode, session.arenaOptions), rules, seed: 3, createBrain, autoPlayer: true });
    sim.step(null);   // one tick: the interpolation fields are set as in the arena
    const list = mechCosmeticsList(sim);
    check(list[sim.playerIndex]?.head === EARS && list.some((c, i) => i !== sim.playerIndex && c?.head === EARS), 'mechCosmeticsList finds the worn items by mech index');
    const library = new ModelLibrary();
    await library.loadMechs();
    const types = sim.mechs.map((m, i) => (i === sim.playerIndex ? null : merged.mechs[m.def.id]?.model ?? null));
    const scene = new THREE.Scene();
    const view = new MechsView(scene, sim, MECH_VIEW, MECH_SHAPE, new Rng(1), { library, types });
    view.update(1 / 60, 1);
    await view.cosmeticLibrary?.request(EARS);
    await tick();
    view.update(1 / 60, 1);
    const enemySlot = view.slots.findIndex((mi) => mi !== sim.playerIndex && list[mi]?.head === EARS);
    const model = view.models[enemySlot];
    check(!!model && model.hasCosmetics, 'the enemy model wears a piece', model ? '' : `types ${types.join()} / failed ${[...library.failed].join()}`);
    if (model) {
      scene.updateMatrixWorld(true);
      const box = new THREE.Box3();
      model.torso.traverse((o) => { if (o.isMesh && o.parent?.name?.startsWith('cosmetic:')) box.expandByObject(o); });
      const h = model.info.height;
      check(!box.isEmpty() && box.min.y > h * 0.6 && box.max.y > h && box.max.y < h * 1.8, 'the ears sit on top of the head',
        `mech height ${h.toFixed(2)} m, ears ${box.min.y.toFixed(2)} .. ${box.max.y.toFixed(2)} m`);
      const piece = view.cosmeticLibrary.piece(EARS);
      log(`     piece: ${piece?.relative ? 'placeholder (no GLB yet)' : 'GLB'}, ${piece?.parts.length} parts`);
    }
    view.dispose();
    check(view.cosmeticLibrary === null && scene.children.length === 0, 'MechsView.dispose removes the models and frees the cosmetic library');
    library.dispose();
    setMatchCosmetics(null);
    check(matchCosmeticsFor(enemyId) === null, 'a new round replaces the table');
  }

  // ---- placeholder fallback ----
  section('Placeholder');
  const ph = new CosmeticLibrary({ catalog: cat, placeholdersOnly: true });
  const piece = await ph.request(EARS);
  check(!!piece && piece.relative && piece.parts.length > 0 && piece.parts.some((p) => p.material.name === 'team'), 'placeholder ears: parts with a team material');
  check((await ph.request('nope')) === null && ph.isFailed('nope'), 'an unknown item gives no piece (no error)');
  const teamSrc = piece.parts.find((p) => p.material.name === 'team').material;
  const bodySrc = piece.parts.find((p) => p.material.name === 'body').material;
  const red = ph.teamMaterial(teamSrc, 0xc8302c);
  check(red !== teamSrc && red === ph.teamMaterial(teamSrc, 0xc8302c) && ph.teamMaterial(teamSrc, 0x3ea6ff) !== red && ph.teamMaterial(bodySrc, 0xc8302c) === bodySrc,
    'team material painted once per colour; body stays shared');
  ph.dispose();

  // ---- network ----
  section('Network: cosmetics travel with the lobby loadout');
  const kitX = startKit(catalog, 'X').loadout;
  const kitY = startKit(catalog, 'Y').loadout;
  const garbage = cleanNetLoadout({ ...kitX, cosmetics: { head: 'Bad Id', 'x y': EARS } });
  check(!!garbage && !garbage.cosmetics && cleanNetLoadout({ ...kitX, cosmetics: { head: EARS } }).cosmetics.head === EARS,
    'presence: garbage cosmetics are dropped, the loadout stays');
  const clientSlot = NET_LOBBY.teamSlots + 1;
  const lobby = lobbyOf([1, 1], { 1: 'host', [clientSlot]: 'c1' });
  const rawLo = { host: { ...kitX, cosmetics: { head: EARS } }, c1: { ...kitY, cosmetics: { head: EARS } } };
  const plan = planMatch(balance, duel, lobby, 'host', { catalog, loadoutOf: (id) => rawLo[id] ?? null });
  const planPlain = planMatch(balance, duel, lobby, 'host', { catalog, loadoutOf: (id) => (rawLo[id] ? { ...rawLo[id], cosmetics: undefined } : null) });
  check(plan.ok && planPlain.ok && plan.mechs.every((m) => m.loadout?.cosmetics?.head === EARS), 'host plan: both loadouts keep their cosmetics');
  const hash = dataFingerprint(plan.balance, duel);
  check(hash === dataFingerprint(planPlain.balance, duel), 'data fingerprint is the same with and without cosmetics');
  const payload = startPayload({ seed: 'c18', lobby, plan, dataHash: hash, hostId: 'host' });
  const back = readStartPayload(JSON.parse(JSON.stringify(payload)));
  check(!!back && back.mechs.every((m) => m.loadout?.cosmetics?.head === EARS), 'the start payload carries them to the client');
  const worn = back ? netCosmetics(back, cat) : {};
  const balance2 = back ? startBalance(balance, catalog, back) : null;
  const match2 = balance2 ? matchFromStart(balance2, back) : null;
  check(!!match2 && dataFingerprint(balance2, duel) === hash && match2.mechs.every((e, i) => e.mech === netMechId(i) && worn[e.mech]?.head === EARS),
    "client: the host's mech (0) and its own (1) wear the ears; the host sees the client's mech the same way", JSON.stringify(worn));
  const evil = { ...back, mechs: back.mechs.map((m) => ({ ...m, loadout: { ...m.loadout, cosmetics: { head: 'nope' } } })) };
  check(Object.keys(netCosmetics(evil, cat)).length === 0, 'unknown items from the network are dropped');

  log(`\n<b class="${failures ? 'bad' : 'ok'}">${failures ? `${failures} FAILED` : 'ALL OK'}</b>`);
  window.steelMenCrewCosmeticsTest = { failures };
}

main().catch((err) => {
  failures++;
  log(`<span class="bad">CRASH</span> ${err?.stack ?? err}`);
});
