// STEEL MEN: Crew - checks of block C18 (cosmetics): data/cosmetics.json and its cleaning, shape checks of stored / received data,
// repair of worn items (unknown, other slot, other faction, not owned), the shop rules (free = get, premium = soon), ownership
// shared by two pilots (a pilot reset keeps it), a loadout with cosmetics survives mount / save / load / reload, a workshop-built
// enemy ([C90] the campaign way, missions are gone) wears its cosmetics, the network start payload carries them both ways (host <-> client) without changing the data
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
import { buildCosmeticCatalog, cosmeticFit, cosmeticFitsFaction, cosmeticVariant, getCosmetic, usedCosmeticSlots } from '../src/cosmetics/catalog.js';
import { cleanCosmeticsShape, cleanCosmeticsState, sameCosmetics } from '../src/cosmetics/shape.js';
import { COSMETIC_ERROR, canWearCosmetic, mountCosmetic, repairCosmetics, repairProgressCosmetics } from '../src/cosmetics/loadout.js';
import { SHOP_STATE, acquireCosmetic, canAcquire, shopEntries } from '../src/cosmetics/shop.js';
import { matchCosmeticsFor, mechCosmeticsList, setMatchCosmetics } from '../src/cosmetics/matchCosmetics.js';
import { CosmeticLibrary } from '../src/cosmetics/CosmeticLibrary.js';
import { loadLoadoutData } from '../src/loadout/data.js';
import { startKit } from '../src/loadout/catalog.js';
import { copyLoadout, repairLoadout } from '../src/loadout/loadout.js';
import { buildBalancePatch, enemyMechId, mergeBalancePatch } from '../src/loadout/convert.js';
import { buildSession } from '../src/loadout/session.js';   // [C90] free play only
import { ensureStarted, loadSlot, mountPart, saveSlot } from '../src/loadout/progress.js';
import {
  createPilot, getActivePilot, getCosmetics, getProgress, reloadProfile, resetPilot, setActivePilot, setPilotFactions, updateCosmetics,
  updateProgress,
} from '../src/core/Profile.js';
import { cleanNetLoadout, dataFingerprint, matchFromStart, netCosmetics, netMechId, planMatch, readStartPayload, startBalance, startPayload } from '../src/net/matchSetup.js';
import { ModelLibrary } from '../src/view/assets/ModelLibrary.js';
import { MechsView } from '../src/view/MechsView.js';
import { mechModelKey, modelPartsOfEntry } from '../src/view/assets/mechModelKey.js';   // [C62], [C63] mechModelKey
import { modelTypeOf } from '../src/loadout/catalog.js';                                // [C63]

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
  const { catalog, balance } = await loadLoadoutData({ fresh: true });
  const duel = await fetchJson('data/arenas/duel.json');
  const raw = await fetchJson(COSMETICS_DATA.file);
  const ids = catalog.factionIds;

  // ---- data ----
  section('Data (data/cosmetics.json)');
  const cat = buildCosmeticCatalog(raw, { factionIds: ids });
  const ears = getCosmetic(cat, EARS);
  check(cat.problems.length === 0, 'the data has no problems', cat.problems.join('; '));
  check(['head', 'headSkin', 'back', 'shoulderL', 'shoulderR'].every((s) => cat.slots.includes(s)) && usedCosmeticSlots(cat).join() === 'head,headSkin',
    'slots head / headSkin / back / shoulderL / shoulderR; head and [C63] headSkin have items now');
  check(!!ears && ears.slot === 'head' && ears.factions === null && ears.price.currency === 'free' && ears.price.amount === 0
    && ears.model === 'models/cosmetics/bunny_ears.glb' && ears.placeholder === 'bunnyEars', 'bunny ears: head, all factions, free, GLB + placeholder');
  check(['earth', 'venus', 'mars', 'mercury'].every((t) => !!raw.fit?.[t]?.head && cosmeticFit(cat, t, 'head').scale > 0) && cosmeticFit(cat, 'nope', 'head').offset.join() === '0,0,0',
    'fit per model type, [C63] all four V2 types incl. venus (defaults for an unknown type)');
  const synth = buildCosmeticCatalog({
    slots: ['head', 'back', 'bad slot!'],
    items: [
      { id: 'y_horns', slot: 'head', placeholder: 'bunnyEars', factions: ['mars'], price: { currency: 'free', amount: 0 } },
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
  const rep = repairCosmetics(synth, { head: 'nope', back: 'y_horns' }, { faction: 'mars' });
  check(rep.cosmetics === null && rep.dropped.length === 2, 'unknown id and an item in the wrong slot are dropped');
  check(repairCosmetics(synth, { head: 'y_horns' }, { faction: 'earth' }).cosmetics === null && repairCosmetics(synth, { head: 'y_horns' }, { faction: 'mars' }).cosmetics?.head === 'y_horns',
    'an item of another faction is dropped');
  check(repairCosmetics(synth, { back: 'cape' }, { owned: [] }).cosmetics === null && repairCosmetics(synth, { back: 'cape' }, { owned: ['cape'] }).cosmetics?.back === 'cape',
    'an item that is not owned is dropped (when ownership is checked)');
  const loX = { ...startKit(catalog, 'earth').loadout, faction: 'earth' };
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
  const cards = shopEntries(synth, st, { faction: 'earth' });
  check(cards.length === 3 && cards.find((c) => c.item.id === 'cape').state === SHOP_STATE.OWNED && cards.find((c) => c.item.id === 'gold_crown').state === SHOP_STATE.SOON
    && cards.find((c) => c.item.id === 'y_horns').fits === false && shopEntries(synth, st, { faction: 'earth', onlyFaction: true }).length === 2
    && shopEntries(synth, st, { slot: 'back' }).length === 1, 'cards: states, faction filter, slot filter');

  // ---- profile: shared ownership, loadouts ----
  const backup = localStorage.getItem(KEY);
  try {
    section('Profile: ownership shared by the pilots, loadouts');
    loadRaw(null);
    setPilotFactions(ids, catalog.config.start.faction);
    createPilot(0, { name: 'Ears Earth', faction: 'earth' });
    updateProgress((p) => { ensureStarted(p, catalog); });
    const got = updateCosmetics((d) => acquireCosmetic(d, cat, EARS));
    check(got.ok && getCosmetics().owned.includes(EARS) && stored()?.cosmetics?.owned?.includes(EARS), 'acquired bunny ears are saved in profile.cosmetics');
    createPilot(1, { name: 'Ears Mars', faction: 'mars' });
    updateProgress((p) => { ensureStarted(p, catalog); });
    check(getActivePilot().faction === 'mars' && getCosmetics().owned.includes(EARS), 'the second pilot owns them too (shared by the device)');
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
    check(loaded.ok && getProgress().active.cosmetics?.head === EARS && getActivePilot().name === 'Ears Earth', 'after a reload the saved loadout loads with its cosmetics');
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
  const pY = { initialized: false, credits: 0, owned: [], slots: [null, null, null], active: null };
  ensureStarted(pY, catalog, 'earth');
  pY.slots[1] = { ...copyLoadout(pY.active), cosmetics: { head: 'y_horns' } };
  const ly = loadSlot(pY, catalog, 1, { catalog: synth, owned: ['y_horns'] });
  check(ly.ok && ly.repaired && !pY.active.cosmetics, 'loading a slot drops an item of another faction (repaired)');

  // ---- a workshop-built enemy wears cosmetics ([C90] the missions are gone: the session is built by hand the way a
  // campaign will build it - free play session of the player + an enemy mech from a loadout under enemyMechId) ----
  section('Workshop-built enemy wears cosmetics');
  const freeSession = buildSession(catalog, { loadout: withEars, setup: { mode: 'duel', enemies: 1, difficulty: 'easy' }, cosmetics: cat });
  check(freeSession.arenaOptions.cosmetics?.[LOADOUT_IDS.playerMech]?.head === EARS, 'free play session: arenaOptions.cosmetics of the player by balance mech id',
    JSON.stringify(freeSession.arenaOptions.cosmetics));
  {
    const enemyId = enemyMechId('campaign', 0);
    const enemyLoadout = { faction: 'mars', legs: 'Basic.legs', torso: 'Basic.torso', armL: 'Basic.arm', armR: 'GunMini.arm' };
    const sessionWith = (wear) => {
      const { patch } = buildBalancePatch(catalog, [{ id: LOADOUT_IDS.playerMech, loadout: wear ? withEars : loX }, { id: enemyId, loadout: enemyLoadout }]);
      const arenaOptions = { enemies: 1, difficulty: 'easy', playerMech: LOADOUT_IDS.playerMech, enemyMechs: [enemyId], balancePatch: patch };
      if (wear) arenaOptions.cosmetics = { [LOADOUT_IDS.playerMech]: { head: EARS }, [enemyId]: { head: EARS } };
      return { arenaMode: 'duel', arenaOptions };
    };
    const session = sessionWith(true);
    const plain = sessionWith(false);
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
    const types = sim.mechs.map((m, i) => (i === sim.playerIndex ? null : merged.mechs[m.def.id]?.model ?? null));
    const parts = sim.mechs.map((m) => modelPartsOfEntry(merged.mechs[m.def.id]));   // [C62] V2 parts of the loadouts
    const scene = new THREE.Scene();
    const view = new MechsView(scene, sim, MECH_VIEW, MECH_SHAPE, new Rng(1), { library, types, parts });
    await library.loadMechs();   // [C62] after the view: it requests the keys of its mechs (lazy V2 loading)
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
  const kitX = startKit(catalog, 'earth').loadout;
  const kitY = startKit(catalog, 'mars').loadout;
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

  await skullChecks(catalog, raw);   // [C63]

  log(`\n<b class="${failures ? 'bad' : 'ok'}">${failures ? `${failures} FAILED` : 'ALL OK'}</b>`);
  window.steelMenCrewCosmeticsTest = { failures };
}

// ---- [C63] the skull (slot headSkin): variants per V2 model type, skin shells on the head group ----
const SKULL = 'skull';
const V2_TYPES = ['earth', 'venus', 'mars', 'mercury'];
const MARS_REPLACES = ['Y2_H_Helmet', 'Y2_H_Visor', 'Y2_H_Band', 'Y2_H_Chin'];
// torso variants whose head meshes have other names (Venus Camo) / other plates under the skull (Mercury Lightbending)
const VARIANT_KEYS = [mechModelKey('venus', { torso: 'Camo.torso' }), mechModelKey('mercury', { torso: 'Lightbending.torso' }),
  mechModelKey('mars', { torso: 'Armor.torso' })];

/** World box of the meshes under a node (visible ones only when asked) */
function worldBox(node, visibleOnly = false) {
  const box = new THREE.Box3();
  node.updateWorldMatrix(true, true);   // parents too (a fresh model has stale parent matrices: C1 of verify-final-v2)
  node.traverse((o) => {
    if (!o.isMesh) return;
    if (visibleOnly) { for (let p = o; p; p = p.parent) if (!p.visible) return; }   // hidden by any ancestor = not drawn
    box.expandByObject(o);
  });
  return box;
}
const groupOf = (node, name) => { let g = null; node?.traverse((o) => { if (!g && o.name === name) g = o; }); return g; };

async function skullChecks(catalog, raw) {
  section('[C63] Data: the skull item (headSkin, variants per V2 model type)');
  const factionModels = Object.fromEntries(catalog.factionIds.map((f) => [f, modelTypeOf(catalog, f)]));
  const cat = buildCosmeticCatalog(raw, { factionIds: catalog.factionIds, factionModels });
  const skull = getCosmetic(cat, SKULL);
  check(cat.problems.length === 0, 'the data has no problems with factionModels', cat.problems.join('; '));
  check(!!skull && skull.slot === 'headSkin' && skull.kind === 'shell' && skull.model === null && skull.price.currency === 'free'
    && V2_TYPES.every((t) => cosmeticVariant(skull, t)?.model === `models/cosmetics/skull_${t}.glb` && cosmeticVariant(skull, t).modelSet === 'v2'),
    'skull: headSkin, shell, free, one GLB per V2 type (modelSet v2)');
  const mars = cosmeticVariant(skull, 'mars');
  check(mars?.kind === 'replace' && mars.replaces.join() === MARS_REPLACES.join() && mars.emissive
    && cosmeticVariant(skull, 'venus').emissive && !cosmeticVariant(skull, 'mercury').emissive && !cosmeticVariant(skull, 'earth').emissive
    && cosmeticVariant(skull, 'earth').kind === 'shell', 'mars replaces its 4 head pieces; emissive venus + mars, not mercury (variant A) / earth');
  check(cosmeticVariant(skull, 'nope') === null && cosmeticVariant(getCosmetic(cat, EARS), 'mars')?.model === getCosmetic(cat, EARS).model,
    'a type without a variant draws nothing; an item without variants gives its own model');
  check(catalog.factionIds.every((f) => cosmeticFitsFaction(skull, f) === V2_TYPES.includes(factionModels[f])),
    'every faction with a V2 type may wear it', JSON.stringify(factionModels));
  const synth = buildCosmeticCatalog({
    slots: ['headSkin'],
    items: [
      { id: 'only_mars', slot: 'headSkin', kind: 'shell', variants: { mars: { model: 'm.glb' }, 'Bad Type': { model: 'x.glb' } }, factions: null, price: { currency: 'free' } },
      { id: 'no_variant', slot: 'headSkin', variants: { venus: { model: 'v.glb' } }, factions: ['earth'], price: { currency: 'free' } },
      { id: 'bad_replace', slot: 'headSkin', variants: { mars: { model: 'm.glb', kind: 'replace', replaces: [] } }, price: { currency: 'free' } },
    ],
  }, { factionIds: ['earth', 'mars'], factionModels: { earth: 'earth', mars: 'mars' } });
  check(synth.list.map((i) => i.id).join() === 'only_mars' && getCosmetic(synth, 'only_mars').factions.join() === 'mars' && synth.problems.length === 4,
    'variants: the factions are cut to the types with a variant; a bad variant / no faction / a replace without names is a problem', synth.problems.join('; '));

  section('[C63] Drawing: skull + ears on the V2 mechs');
  const library = new ModelLibrary();
  const cos = new CosmeticLibrary({ catalog: cat });
  const keys = [...V2_TYPES, ...VARIANT_KEYS];
  const types = await library.loadMechs(keys);
  check(types.length === keys.length, 'the V2 types and torso variants load', [...library.failed].join());
  for (const key of keys) {
    const type = library.getMechType(key);
    if (!type) continue;
    const mt = type.catalogType;
    await cos.request(SKULL, mt);
    await cos.request(EARS, mt);
    const model = library.createMech(key, 0x3ea6ff);
    model.root.updateMatrixWorld(true);   // before measuring the head (verify-final-v2 C1)
    const head = model.head;
    const headBox = worldBox(head);
    const kidsBefore = head.children.length;
    model.setCosmetics({ head: EARS, headSkin: SKULL }, cos);
    const shell = groupOf(head, 'cosmetic:headSkin');
    const ears = groupOf(model.torso, 'cosmetic:head');
    const shellBox = shell ? worldBox(shell) : new THREE.Box3();
    const hh = headBox.max.y - headBox.min.y;
    const near = !shellBox.isEmpty() && shellBox.intersectsBox(headBox) && Math.abs(shellBox.max.y - headBox.max.y) < 0.15 * hh
      && Math.abs((shellBox.min.x + shellBox.max.x) / 2) < 0.05 * hh;
    check(!!shell && shell.children.length > 0 && near, `${key}: the skull sits on the head group`,
      `head y ${headBox.min.y.toFixed(2)}..${headBox.max.y.toFixed(2)}, skull y ${shellBox.min.y.toFixed(2)}..${shellBox.max.y.toFixed(2)} m`);
    const earBox = ears ? worldBox(ears) : new THREE.Box3();
    check(!!ears && !earBox.isEmpty() && earBox.min.y > headBox.max.y - 0.35 * hh && earBox.max.y > headBox.max.y + 0.5 * hh,
      `${key}: the ears stand on top of the head together with the skull`, `ears y ${earBox.min.y.toFixed(2)}..${earBox.max.y.toFixed(2)} m`);
    if (mt === 'mars') {
      const pieces = MARS_REPLACES.map((n) => head.getObjectByName(n));
      check(pieces.every((p) => p && !p.visible), `${key}: the replaced head pieces are hidden`);
      model.setCosmeticsVisible(false);
      check(pieces.every((p) => p.visible) && !shell.visible, `${key}: hidden cosmetics (far LOD) show the original head again`);
      model.setCosmeticsVisible(true);
      check(pieces.every((p) => !p.visible) && shell.visible, `${key}: shown again`);
      model.setCosmetics({ head: EARS }, cos);
      check(pieces.every((p) => p.visible) && !groupOf(head, 'cosmetic:headSkin') && head.children.length === kidsBefore,
        `${key}: taking the skull off brings the original head back`);
      model.setCosmetics({ head: EARS, headSkin: SKULL }, cos);
    }
    model.setDamage('torso', 0.8);
    model.setFlash('torso', 1);
    const sm = groupOf(head, 'cosmetic:headSkin')?.children[0];
    check(!!sm && sm.material !== cos.piece(SKULL, mt).parts[0].material, `${key}: the skull flashes / darkens with the torso (own material copy)`);
    model.setDamage('torso', 0);
    model.setFlash('torso', 0);
    check(sm.material === cos.piece(SKULL, mt).parts[0].material, `${key}: back to the shared material`);
    const shellNow = groupOf(head, 'cosmetic:headSkin');
    head.visible = false;   // the own cockpit view hides the head group
    check(!!shellNow && worldBox(shellNow, true).isEmpty(), `${key}: hiding the head group (own cockpit view) hides the skull`);
    head.visible = true;
    model.dispose();
    check(model.root.parent === null && !model.hasCosmetics, `${key}: dispose removes the pieces`);
  }
  cos.dispose();
  library.dispose();

  section('[C63] Graphics: no glow on low settings');
  const lit = new CosmeticLibrary({ catalog: cat, glow: true });
  const dim = new CosmeticLibrary({ catalog: cat, glow: false });
  const pl = await lit.request(SKULL, 'venus');
  const pd = await dim.request(SKULL, 'venus');
  check(!!pl && pl.parts.some((p) => p.material.emissiveMap), 'venus skull glows (emission texture) on normal graphics');
  check(!!pd && pd.parts.every((p) => !p.material.emissiveMap && p.material.emissiveIntensity === 0), 'low graphics: no emission');
  const pm = await lit.request(SKULL, 'mercury');
  check(!!pm && pm.parts.every((p) => !p.material.emissiveMap), 'mercury skull (variant A) has no emission texture');
  check((await lit.request(SKULL, 'nope')) === null && lit.isFailed(SKULL, 'nope') && !lit.isFailed(SKULL, 'venus'), 'a type without a variant: no piece, no error');
  lit.dispose();
  dim.dispose();
}

main().catch((err) => {
  failures++;
  log(`<span class="bad">CRASH</span> ${err?.stack ?? err}`);
});
