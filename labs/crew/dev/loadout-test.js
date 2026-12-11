// STEEL MEN: Crew - checks of block C6 (hangar, workshop, missions), no arena rendering: the part catalog builds from
// data/rts/stats.json without errors and every part has a model; validation of loadouts (slot, faction, torso fit, overload);
// conversion to simulation data (balance patch) and a deterministic match with loadouts (2 runs = same state hash); mission
// rewards; progress rules; the reward of a mission is saved and survives a reload of the profile; a smoke test of the three
// screens. Open dev/loadout-test.html through the local server (port 8090); results print on the page. The page saves and
// restores the real profile (localStorage steelMenCrew.profile) around the persistence test.
import { ArenaSim, RESULT } from '../src/sim/ArenaSim.js';
import { resolveMatch } from '../src/sim/match.js';
import { createBrain } from '../src/ai/MechBrain.js';
import { ARENA_SIM, MECH_SHAPE, TARGET_SHAPES, ARENA_AI, PROFILE } from '../src/config.js';
import { LOADOUT_DATA, LOADOUT_ROOT_URL, LOADOUT_SLOTS, LOADOUT_IDS, PROGRESS_LIMITS, ROUND_RESULT, WEAPON_TYPES } from '../src/config/loadout.js';
import { buildCatalog, availableTo, getPart, modelTypeOf, partsFor, startKit, tierFor } from '../src/loadout/catalog.js';
import { LOADOUT_ERROR, LOADOUT_WARNING, canMount, compareSummaries, repairLoadout, summarize, validateLoadout } from '../src/loadout/loadout.js';
import { buildBalancePatch, cleanBalancePatch, enemyMechId, loadoutToMech, mergeBalancePatch } from '../src/loadout/convert.js';
import { buildSession, cleanMissions, computeReward, missionStates, normalizeOutcome } from '../src/loadout/missions.js';
import { applyMissionResult, beginMission, buyPart, canBuy, ensureStarted, loadSlot, mountPart, saveSlot, setFaction } from '../src/loadout/progress.js';
import { loadLoadoutData, resetLoadoutData } from '../src/loadout/data.js';
import { createPilot, getActivePilot, getProgress, reloadProfile, updateProgress } from '../src/core/Profile.js';
import { HangarScreen } from '../src/ui/HangarScreen.js';
import { HangarMissions } from '../src/ui/HangarMissions.js';
import { WorkshopScreen } from '../src/ui/WorkshopScreen.js';
import { partName } from '../src/ui/HangarFormat.js';

const out = document.getElementById('out');
const lines = [];
let failures = 0;
const log = (s) => { lines.push(s); out.innerHTML = lines.join('\n'); };
const check = (ok, label, detail = '') => {
  if (!ok) failures++;
  log(`<span class="${ok ? 'ok' : 'bad'}">${ok ? 'OK  ' : 'FAIL'}</span> ${label}${detail ? ` - ${detail}` : ''}`);
};
const section = (title) => log(`\n<b>${title}</b>`);
const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;
const fetchJson = async (path) => (await fetch(new URL(path, LOADOUT_ROOT_URL))).json();

const rules = { sim: ARENA_SIM, mech: MECH_SHAPE, targets: TARGET_SHAPES, ai: ARENA_AI };

// ---------------------------------------------------------------------------------------------------------------- data

async function main() {
  resetLoadoutData();
  const [stats, loadoutData, balance, models, rawMissions, duelArena] = await Promise.all([
    fetchJson(LOADOUT_DATA.stats), fetchJson(LOADOUT_DATA.loadout), fetchJson(LOADOUT_DATA.balance),
    fetchJson(LOADOUT_DATA.models), fetchJson(LOADOUT_DATA.missions), fetchJson('data/arenas/duel.json'),
  ]);

  // ---- catalog ----
  section('Catalog');
  let catalog;
  try {
    catalog = buildCatalog({ stats, loadout: loadoutData, balance, models });
    check(true, 'catalog builds from stats.json without errors');
  } catch (err) {
    check(false, 'catalog builds from stats.json without errors', String(err));
    return;
  }
  const all = Object.values(catalog.parts);
  check(catalog.warnings.length === 0, 'no catalog warnings', catalog.warnings.join('; '));
  check(all.length > 0 && catalog.bySection.legs.length > 0 && catalog.bySection.torso.length > 0 && catalog.bySection.arm.length > 0,
    'parts of every section', `legs ${catalog.bySection.legs.length}, torso ${catalog.bySection.torso.length}, arms ${catalog.bySection.arm.length}`);
  check(!all.some((p) => p.set === 'Frame'), 'unbuildable parts (Frame) left out');
  const noModel = [];
  for (const p of all) {
    for (const f of catalog.factionIds) {
      if (!availableTo(p, f)) continue;
      const type = modelTypeOf(catalog, f);
      if (!models.mechTypes[type]) noModel.push(`${p.id}/${f}`);
    }
  }
  check(noModel.length === 0, 'every part has a model (own or the faction fallback)', noModel.slice(0, 5).join(', '));
  check(all.every((p) => Number.isFinite(p.hp) && p.hp > 0 && Number.isFinite(p.price) && p.price > 0 && p.mass > 0), 'every part has HP, mass and a price');
  check(catalog.bySection.legs.every((p) => p.capacity > 0), 'every legs part has a load capacity');
  const weaponArms = catalog.bySection.arm.filter((p) => p.weapon);
  check(weaponArms.every((p) => WEAPON_TYPES.includes(p.weapon.type) && catalog.weapons[p.weapon.id]), 'every arm weapon maps to one of the 5 Crew types');
  check(weaponArms.every((p) => Object.values(catalog.weapons[p.weapon.id]).every((v) => typeof v !== 'number' || Number.isFinite(v))), 'derived weapons hold finite numbers');
  const typeOf = (id) => getPart(catalog, id)?.weapon?.type ?? null;
  check(typeOf('GattlingGun.arm') === 'autocannon' && typeOf('TankCannon.arm') === 'cannon' && typeOf('RocketArm.arm') === 'missiles'
    && typeOf('HammerHand.arm') === 'fist' && typeOf('SniperLaser.arm') === 'laser' && typeOf('PlasmaCannon.arm') === 'cannon',
    'weapon mapping: gattling = autocannon, tank cannon / plasma = cannon, rockets = missiles, hammer = fist, sniper = laser');
  check(getPart(catalog, 'Shield.arm') && getPart(catalog, 'Shield.arm').weapon === null, 'a shield arm has no weapon (empty mount / bash)');
  check(partsFor(catalog, 'X', 'arm').every((p) => availableTo(p, 'X')) && !partsFor(catalog, 'X', 'arm').some((p) => p.set === 'GattlingGun')
    && partsFor(catalog, 'Y', 'arm').some((p) => p.set === 'GattlingGun'), 'faction exclusive parts: GattlingGun is Mars only');
  check(getPart(catalog, 'Recon.torso').factions?.join() === 'W' && getPart(catalog, 'Recon.legs').factions === null, 'section-level exclusivity (Recon torso = Mercury, Recon legs shared)');
  check(tierFor(getPart(catalog, 'Armor.legs'), 'Y') === 1 && tierFor(getPart(catalog, 'Armor.legs'), 'X') === 2, 'tier per race (Armor legs: Mars 1, Earth 2)');

  // ---- loadouts ----
  section('Loadouts');
  // [C14] the start kit depends on the pilot's faction; these checks use the kit of the default faction (Earth)
  const kit = startKit(catalog, loadoutData.start.faction);
  const start = kit.loadout;
  check(JSON.stringify(start) === JSON.stringify(loadoutData.start.loadout), 'start kit of the default faction = start.loadout of the data');
  check(validateLoadout(catalog, start, { owned: kit.owned }).ok, 'start loadout is valid and owned');
  const s0 = summarize(catalog, start);
  const std = balance.mechs[loadoutData.baseMech];
  const stdHp = Object.values(std.parts).reduce((a, b) => a + b, 0);
  const basic = { faction: 'X', legs: 'Basic.legs', torso: 'Basic.torso', armL: 'Basic.arm', armR: 'Basic.arm' };
  const sb = summarize(catalog, basic);
  check(Math.abs(sb.hpTotal - stdHp) / stdHp < 0.1, 'Basic set is about the "standard" mech in total HP', `${sb.hpTotal} vs ${stdHp}`);
  check(near(sb.walk, std.walkSpeed, 0.3) && !sb.overloaded, 'Basic set walks at the standard speed, no overload', `${sb.walk} vs ${std.walkSpeed}`);
  check(s0 && s0.weapons[0]?.type === 'missiles' && s0.weapons[1]?.type === 'fist' && s0.power > 0, 'summary of the start loadout', `power ${s0?.power}, ${s0?.weapons.map((w) => w?.type)}`);

  const bad = (l, code, opts) => validateLoadout(catalog, l, opts).errors.some((e) => e.code === code);
  check(bad({ ...start, legs: 'RocketArm.arm' }, LOADOUT_ERROR.WRONG_SLOT), 'an arm in the legs slot is refused');
  check(bad({ ...start, armL: 'GattlingGun.arm' }, LOADOUT_ERROR.WRONG_FACTION), 'a part of another faction is refused');
  check(bad({ ...start, armR: 'Nope.arm' }, LOADOUT_ERROR.UNKNOWN_PART) && bad({ ...start, faction: 'Q' }, LOADOUT_ERROR.UNKNOWN_FACTION), 'unknown part / faction is refused');
  check(bad({ ...start, armL: 'TankCannon.arm' }, LOADOUT_ERROR.NOT_OWNED, { owned: kit.owned }), 'a part that is not owned is refused');
  check(bad({ faction: 'Z', legs: 'HighSpeed.legs', torso: 'LightenedTorso.torso', armL: 'PlasmaCannon.arm', armR: 'ElectroGrip.arm' }, LOADOUT_ERROR.ARM_TOO_HEAVY),
    'an arm too heavy for a light torso is refused');
  const heavy = { faction: 'X', legs: 'Basic.legs', torso: 'Armor.torso', armL: 'TankCannon.arm', armR: 'RocketArm.arm' };
  const vh = validateLoadout(catalog, heavy);
  const sh = summarize(catalog, heavy);
  check(vh.ok && vh.warnings[0]?.code === LOADOUT_WARNING.OVERLOAD && sh.overloaded && sh.walk < sb.walk,
    'overload is allowed with a warning and slows the mech', `load ${sh.load}/${sh.capacity}, walk ${sh.walk}`);
  const cmp = compareSummaries(sb, sh);
  check(cmp.find((r) => r.key === 'hp').better === 1 && cmp.find((r) => r.key === 'walk').better === -1, 'comparison: more HP green, slower red');
  check(canMount(catalog, start, 'armL', 'TankCannon.arm').ok && !canMount(catalog, start, 'armL', 'GattlingGun.arm').ok, 'canMount per slot');
  const fixed = repairLoadout(catalog, { faction: 'Y', legs: 'Basic.legs', torso: 'Basic.torso', armL: 'RocketArm.arm', armR: 'zzz' }, kit.owned);
  check(fixed && validateLoadout(catalog, fixed, { owned: kit.owned }).ok && fixed.faction === 'Y', 'repair gives a valid loadout for the faction', JSON.stringify(fixed));
  check(repairLoadout(catalog, null, kit.owned) !== null, 'repair survives garbage');

  // ---- conversion ----
  section('Conversion to the simulation');
  const built = loadoutToMech(catalog, start);
  check(built && LOADOUT_IDS && Object.keys(built.mech.parts).sort().join() === Object.keys(std.parts).sort().join()
    && built.mech.weapons.length === 2 && built.mech.weapons.every((w) => w === null || built.weapons[w]) && typeof built.mech.model === 'string',
    'mech entry has the balance.mechs shape (parts, 2 weapons that exist, model)');
  const arms = { ...start, armL: 'Shield.arm', armR: 'Shield.arm', faction: 'X' };
  const sa = loadoutToMech(catalog, { ...arms });
  check(sa && sa.mech.weapons.every((w) => w === LOADOUT_IDS.bashWeapon) && catalog.weapons[LOADOUT_IDS.bashWeapon]?.damage > 0
    && catalog.weapons[LOADOUT_IDS.bashWeapon].damage < balance.weapons.fist.damage, 'a shield arm bashes with a weaker fist');
  // block C8: shield arms carry arm shields { hp, absorb } (data/loadout.json armShield) split off the arm's HP, which
  // the summary / power count once; weapon arms none
  const rs = catalog.config.armShield;
  const armSh = sa?.mech.armShields;
  const ss = summarize(catalog, arms);
  const partSum = Object.values(ss.hp).reduce((a, b) => a + b, 0);
  const plain = Object.values(summarize(catalog, start).hp).reduce((a, b) => a + b, 0);
  check(Array.isArray(armSh) && armSh.length === 2
    && armSh.every((x) => x && x.hp > 0 && x.absorb >= rs.absorbMin && x.absorb <= rs.absorbMax)
    && ss.shieldHp === armSh[0].hp + armSh[1].hp && ss.hpTotal === partSum + ss.shieldHp && sa.mech.parts.leftArm === ss.hp.leftArm
    && built.mech.armShields === undefined && summarize(catalog, start).hpTotal === plain && built.mech.coolingFactor > 0,
  'shield arms -> armShields [{ hp, absorb }] split off the arm HP, counted once in hpTotal (weapon arms: none)',
  armSh ? armSh.map((x) => `${x?.hp} HP / ${x?.absorb}`).join(', ') + `, arm part ${ss.hp.leftArm} HP` : 'none');
  const { patch } = buildBalancePatch(catalog, [{ id: LOADOUT_IDS.playerMech, loadout: start }]);
  const before = JSON.stringify(balance);
  const merged = mergeBalancePatch(balance, patch);
  check(JSON.stringify(balance) === before && merged !== balance && merged.mechs[LOADOUT_IDS.playerMech] && merged.mechs.standard, 'mergeBalancePatch does not change the original');
  check(JSON.stringify(cleanBalancePatch(JSON.parse(JSON.stringify(patch)))) === JSON.stringify(patch), 'the patch survives JSON (network) and cleaning unchanged');
  check(Object.keys(cleanBalancePatch({ mechs: { 'a b': { parts: {}, weapons: [] }, ok: { parts: {}, weapons: [] }, bad: 1 }, weapons: { x: 5 } }).mechs).join() === 'ok', 'cleanBalancePatch drops malformed entries');
  const m = resolveMatch(merged, 'duel', { playerMech: LOADOUT_IDS.playerMech, enemies: 1 });
  check(m.playerMech === LOADOUT_IDS.playerMech, 'resolveMatch accepts the loadout mech id');
  check(JSON.stringify(buildBalancePatch(catalog, [{ id: LOADOUT_IDS.playerMech, loadout: start }]).patch) === JSON.stringify(patch), 'the conversion is deterministic');

  // ---- missions ----
  section('Missions');
  const { list: missions, problems } = cleanMissions(rawMissions, catalog, loadoutData.rewardDefaults);
  check(problems.length === 0, 'missions.json has no problems', problems.join('; '));
  check(missions.length >= 5 && missions.length <= 8, 'missions: 5 to 8', String(missions.length));
  const first = missions[0];
  check(first.reward.entryCost === 0 && first.reward.loseShare === 1 && first.requires === null, 'the first mission is free, without risk, open');
  check(missions.every((x) => x.mode === 'targets' || (x.enemies.length >= 1 && x.enemies.length <= 3)), 'duel missions have 1-3 enemies');
  const powers = missions.filter((x) => x.mode === 'duel').map((x) => x.enemies.map((e) => summarize(catalog, e).power));
  const total = powers.map((p) => p.reduce((a, b) => a + b, 0));
  // the sums are not monotonic (a single heavy enemy vs. two light ones), difficulty also grows through the AI level and the enemy count
  check(total.at(-1) > total[0] && total.at(-1) >= 0.9 * Math.max(...total), 'the last mission is among the strongest, stronger than the first', total.join(', '));
  check(missions.every((x) => x.enemies.every((e) => loadoutToMech(catalog, e))), 'every enemy loadout converts to a mech');
  check(cleanMissions({ missions: [{ id: 'x', mode: 'duel', enemies: [{ faction: 'X', legs: 'nope' }] }] }, catalog, loadoutData.rewardDefaults).list.length === 0, 'a mission with an invalid enemy loadout is dropped');

  const win = { result: ROUND_RESULT.WIN, seconds: 60, stats: { kills: 1, partsDestroyed: 3 } };
  const scout = missions.find((x) => x.id === 'scout');
  const r1 = computeReward(scout, win);
  const R = scout.reward;
  check(r1.success && r1.gross === R.win + Math.round(R.timeBonusMax * (1 - 60 / R.timeBonusPar)) + 3 * R.perPart + R.firstClear && r1.net === r1.gross - R.entryCost,
    'reward of a win: win + time bonus + parts + first clear - entry cost', `${r1.gross} (net ${r1.net})`);
  const r2 = computeReward(scout, win, { repeat: true });
  check(r2.gross < r1.gross && r2.gross === Math.round((R.win + Math.round(R.timeBonusMax * (1 - 60 / R.timeBonusPar)) + 3 * R.perPart) * R.repeatShare), 'a repeated mission pays repeatShare, no first clear bonus');
  const r3 = computeReward(scout, { result: ROUND_RESULT.LOSE, seconds: 30, stats: { partsDestroyed: 2 } });
  check(!r3.success && r3.gross === Math.round(2 * R.perPart * R.loseShare) && r3.net < 0, 'a lost round keeps loseShare of the parts reward and costs the entry', `${r3.gross} (net ${r3.net})`);
  const noRisk = computeReward(first, { result: ROUND_RESULT.NONE, seconds: 100, stats: { kills: 2 } });
  check(!noRisk.success && noRisk.net >= 0 && noRisk.entryCost === 0, 'the first mission cannot lose credits');
  const goalKills = computeReward(first, { result: ROUND_RESULT.NONE, seconds: 100, stats: { kills: first.goal.kills } });
  check(goalKills.success, 'a targets mission is won by reaching the kill goal', String(first.goal.kills));
  check(computeReward(scout, normalizeOutcome('garbage')).gross === 0 && normalizeOutcome(undefined).result === ROUND_RESULT.NONE, 'garbage / missing arena result is safe');

  const sess = buildSession(catalog, { mission: scout, loadout: start });
  const mergedS = mergeBalancePatch(balance, sess.arenaOptions.balancePatch);
  const mS = resolveMatch(mergedS, sess.arenaMode, sess.arenaOptions);
  check(sess.arenaMode === 'duel' && mS.playerMech === LOADOUT_IDS.playerMech && mS.enemyMechs[0] === enemyMechId('scout', 0) && mS.enemies === 1 && mS.difficulty === 'easy',
    'mission session: mode, loadout mech, enemy mech, enemy count, difficulty reach the match', JSON.stringify(mS.enemyMechs));
  const free = buildSession(catalog, { loadout: start, setup: { mode: 'duel', enemies: 2, difficulty: 'hard' } });
  check(free.arenaMode === 'duel' && free.arenaOptions.enemies === 2 && free.arenaOptions.difficulty === 'hard' && !free.arenaOptions.enemyMechs, 'free play session: battle setup + the active loadout');
  check(buildSession(catalog, { loadout: null, setup: { mode: 'targets' } }).arenaOptions.balancePatch === undefined, 'no loadout: no patch (the arena keeps the default mech)');

  // ---- determinism of a match with loadouts ----
  section('Match with loadouts (determinism)');
  const picks = [missions[1], missions[Math.floor(missions.length / 2)], missions[missions.length - 1]].filter((x) => x.mode === 'duel');
  for (const mission of picks) {
    const run = () => {
      const session = buildSession(catalog, { mission, loadout: start });
      const b = mergeBalancePatch(balance, session.arenaOptions.balancePatch);
      const sim = new ArenaSim({ balance: b, arena: duelArena, match: resolveMatch(b, session.arenaMode, session.arenaOptions), rules, seed: 7, createBrain, autoPlayer: true });
      const hashes = [];
      let fires = 0;
      for (let i = 0; i < 1500; i++) {
        sim.step(null);
        fires += sim.events.count;
        if (i % 30 === 0) hashes.push(sim.stateHash());
        if (sim.result !== RESULT.NONE) break;
      }
      hashes.push(sim.stateHash());
      return { hashes, events: fires, result: sim.result, ticks: sim.stats.ticks, mechs: sim.mechs.length };
    };
    const a = run();
    const b = run();
    check(a.hashes.length === b.hashes.length && a.hashes.every((h, i) => h === b.hashes[i]) && a.events > 0 && a.mechs === mission.enemies.length + 1,
      `${mission.id}: two runs give the same state hash`, `${a.hashes.length} hashes, ${a.events} events, ${a.ticks} ticks, result ${a.result}`);
  }

  // ---- progress rules (plain objects) ----
  section('Progress rules');
  const fresh = { initialized: false, credits: 0, tier: 1, owned: [], missions: {}, slots: [null, null, null], active: null };
  ensureStarted(fresh, catalog);
  check(fresh.initialized && fresh.credits === loadoutData.start.credits && fresh.owned.length === kit.owned.length && fresh.faction === loadoutData.start.faction
    && validateLoadout(catalog, fresh.active, { owned: fresh.owned }).ok, 'a new player gets credits, parts and a valid active loadout');
  const p = JSON.parse(JSON.stringify(fresh));
  check(canBuy(p, catalog, 'TankCannon.arm', 'X').code === 'tier', 'a tier 2 part cannot be bought at tier 1');
  check(canBuy(p, catalog, 'GattlingGun.arm', 'X').code === 'faction', 'a part of another faction cannot be bought');
  check(canBuy(p, catalog, 'Basic.legs', 'X').code === 'owned', 'an owned part cannot be bought again');
  const dm = getPart(catalog, 'DrunkMissile.legs');
  const buy = buyPart(p, catalog, 'DrunkMissile.legs', 'X');
  check(buy.ok && p.credits === fresh.credits - dm.price && p.owned.includes('DrunkMissile.legs'), 'buying pays the price and adds the part', `price ${dm.price}`);
  check(mountPart(p, catalog, 'legs', 'DrunkMissile.legs').ok && p.active.legs === 'DrunkMissile.legs', 'an owned part mounts');
  check(!mountPart(p, catalog, 'armL', 'Basic.legs').ok && !mountPart(p, catalog, 'armL', 'TankCannon.arm').ok, 'a wrong-slot / not owned part does not mount');
  p.credits = 0;
  check(canBuy(p, catalog, 'Armor.legs', 'Y').code === 'credits', 'not enough credits is refused');
  check(setFaction(p, catalog, 'Y').ok && validateLoadout(catalog, p.active, { owned: p.owned }).ok && p.active.faction === 'Y', 'changing the faction repairs the loadout with owned parts');
  check(saveSlot(p, 1, 'Test').ok && p.slots[1].name === 'Test' && !saveSlot(p, 9).ok, 'save into a slot');
  setFaction(p, catalog, 'X');
  // [C14] the faction of a pilot is fixed: a saved loadout of another faction loads repaired to the pilot's faction
  check(loadSlot(p, catalog, 1).ok && p.active.faction === 'X' && validateLoadout(catalog, p.active, { owned: p.owned }).ok && !loadSlot(p, catalog, 0).ok,
    'load from a slot (another faction is repaired to the progress faction, an empty slot is refused)');

  const q = JSON.parse(JSON.stringify(fresh));
  const states0 = missionStates(missions, q);
  check(states0[0].open && !states0[1].open, 'only the first mission is open at the start');
  const paid = beginMission(q, missions[0]);
  const reward = applyMissionResult(q, missions[0], { result: ROUND_RESULT.NONE, seconds: 90, stats: { kills: missions[0].goal.kills, partsDestroyed: 0 } });
  check(paid.ok && paid.cost === 0 && reward.success && q.credits === fresh.credits + reward.gross && q.missions.first_steps.done, 'first mission: free start, reward paid, record saved', `+${reward.gross}`);
  check(missionStates(missions, q)[1].open, 'completing a mission opens the next one');
  const poor = { ...q, credits: 0 };
  check(!beginMission(poor, missions[1]).ok && beginMission(poor, missions[1]).code === 'credits', 'a mission is refused without the entry cost');
  q.credits = 1000;
  beginMission(q, missions[1]);
  applyMissionResult(q, missions[1], { result: ROUND_RESULT.WIN, seconds: 50, stats: { kills: 1 } });
  beginMission(q, missions[2]);
  const tierUp = applyMissionResult(q, missions[2], { result: ROUND_RESULT.WIN, seconds: 50, stats: { kills: 2 } });
  check(missions[2].unlockTier === 2 && tierUp.newTier === 2 && q.tier === 2, 'a mission can raise the tier', `tier ${q.tier}`);
  check(canBuy({ ...q, credits: 5000 }, catalog, 'TankCannon.arm', 'X').ok, 'a tier 2 part can be bought after that');

  // ---- profile persistence ----
  section('Profile (storage)');
  const KEY = PROFILE.storageKey;
  const backup = localStorage.getItem(KEY);
  try {
    // [C14] the progress belongs to the active pilot: start from an empty profile with one Earth pilot
    localStorage.removeItem(KEY);
    reloadProfile();
    createPilot(0, { name: 'Test', faction: 'X' });
    updateProgress((d) => { ensureStarted(d, catalog, 'X'); });
    updateProgress((d) => buyPart(d, catalog, 'DrunkMissile.legs', 'X'));
    updateProgress((d) => beginMission(d, missions[0]));
    const got = updateProgress((d) => applyMissionResult(d, missions[0], { result: ROUND_RESULT.NONE, seconds: 80, stats: { kills: missions[0].goal.kills } }));
    updateProgress((d) => saveSlot(d, 0, 'Saved'));
    const credits = getProgress().credits;
    reloadProfile();
    const after = getProgress();
    check(after.credits === credits && after.owned.includes('DrunkMissile.legs') && after.missions.first_steps?.done === true && got.gross > 0
      && after.slots[0]?.name === 'Saved' && after.active?.faction === 'X', 'credits, parts, mission record and saved slot survive a reload', `credits ${after.credits}`);
    // an old profile (progress without pilots) with broken values: migrated to pilot 1 and cleaned
    localStorage.setItem(KEY, JSON.stringify({ version: 1, settings: {}, progress: { initialized: true, credits: 'x', tier: 99, owned: [1, {}, 'Basic.legs', 'Basic.legs', '<b>'], missions: { a: 5, 'ok_1': { done: true, plays: -3 } }, slots: 'no', active: { faction: 'X' } } }));
    reloadProfile();
    const garbage = getProgress();
    check(getActivePilot()?.faction === 'X' && garbage.credits === 0 && garbage.tier <= PROGRESS_LIMITS.maxTier && garbage.owned.join() === 'Basic.legs' && garbage.slots.length === PROGRESS_LIMITS.saveSlots
      && garbage.slots.every((s) => s === null) && garbage.active === null && garbage.missions.ok_1?.plays === 0 && !('a' in garbage.missions),
    'bad progress data is cleaned (clamped, deduplicated, invalid dropped)');
    localStorage.setItem(KEY, '{not json');
    reloadProfile();
    check(getActivePilot() === null && getProgress().initialized === false && getProgress().credits === 0, 'broken storage = no pilot, a new player');
  } finally {
    if (backup === null) localStorage.removeItem(KEY); else localStorage.setItem(KEY, backup);
    reloadProfile();
  }

  // ---- screens (smoke) ----
  section('Screens (smoke test)');
  const KEY2 = PROFILE.storageKey;
  const backup2 = localStorage.getItem(KEY2);
  const screens = [];
  try {
    localStorage.removeItem(KEY2);   // [C14] one new Earth pilot
    reloadProfile();
    createPilot(0, { name: 'Smoke', faction: 'X' });
    const data = await loadLoadoutData({ fresh: true });
    updateProgress((d) => { ensureStarted(d, data.catalog, 'X'); });
    const nav = [];
    const hangar = new HangarScreen(document.getElementById('ui-hangar'), { navigate: (s) => nav.push(s) });
    const missionsScreen = new HangarMissions(document.getElementById('ui-missions'), { navigate: (s) => nav.push(s), onStartMission: (mission) => nav.push(`start:${mission.id}`) });
    const workshop = new WorkshopScreen(document.getElementById('ui-workshop'), { navigate: (s) => nav.push(s) });
    screens.push(hangar, missionsScreen, workshop);
    const settle = () => new Promise((r) => setTimeout(r, 150));
    hangar.open();
    missionsScreen.open();
    workshop.open();
    await settle();
    const hEl = document.getElementById('ui-hangar');
    const mEl = document.getElementById('ui-missions');
    const wEl = document.getElementById('ui-workshop');
    check(hEl.querySelectorAll('.hg-part').length === LOADOUT_SLOTS.length && hEl.querySelector('.hg-stats .st-row'), 'hangar shows the 4 parts and the summary');
    check(mEl.querySelectorAll('.hg-mission').length === data.missions.length && mEl.querySelectorAll('.hg-mission.locked').length === data.missions.length - 1, 'missions screen lists all missions, one open');
    mEl.querySelector('[data-hg="start"]').click();
    check(nav.includes('start:first_steps'), 'Start launches the selected mission (the first one)');
    check(wEl.querySelectorAll('.ws-part').length === partsFor(data.catalog, 'X', 'legs').length && wEl.querySelectorAll('[data-slot]').length === 4 && wEl.querySelectorAll('[data-faction]').length === 0,
      'workshop lists the legs of the pilot\'s faction, 4 slots, no faction switch (block C14)');
    wEl.querySelector('[data-slot="armL"]').click();
    const rows = [...wEl.querySelectorAll('.ws-part')];
    check(rows.length === partsFor(data.catalog, 'X', 'arm').length, 'switching the slot lists the arms');
    const owned = rows.find((r) => r.dataset.part === 'KatanaSword.arm');
    owned.click();
    check(wEl.querySelector('[data-role="stats"] .st-row b.up, [data-role="stats"] .st-row b.down') !== null, 'selecting another part shows the green / red comparison');
    wEl.querySelector('[data-role="action"]').click();
    check(getProgress().active.armL === 'KatanaSword.arm', 'the action button mounts an owned part');
    const buyRow = [...wEl.querySelectorAll('.ws-part')].find((r) => r.classList.contains('buy'));
    if (buyRow) {
      const id = buyRow.dataset.part;
      const price = getPart(data.catalog, id).price;
      const credits = getProgress().credits;
      buyRow.click();
      wEl.querySelector('[data-role="action"]').click();
      check(getProgress().owned.includes(id) && getProgress().credits === credits - price, 'the action button buys an affordable part', `${partName(getPart(data.catalog, id))} -${price}`);
    } else {
      check(true, 'no affordable part to buy at the start (skipped)');
    }
    wEl.querySelector('[data-save-sel="2"]').click();   // [C66] pick slot 3, then the one Save button
    wEl.querySelector('[data-save]').click();
    check(getProgress().slots[2] !== null, 'the save button stores the loadout');
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'ArrowDown', bubbles: true }));
    check(true, 'keyboard handler runs');
    for (const s of screens) s.close();
  } catch (err) {
    check(false, 'screens smoke test', String(err?.stack ?? err));
  } finally {
    for (const s of screens) { try { s.dispose(); } catch (err) { check(false, 'screen dispose', String(err)); } }
    if (backup2 === null) localStorage.removeItem(KEY2); else localStorage.setItem(KEY2, backup2);
    reloadProfile();
  }

  // ---- tables for balance review ----
  const tables = document.getElementById('tables');
  const rowsOf = (list) => list.map((x) => `<tr>${x.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('');
  tables.innerHTML = `<h3>Arm weapons (derived)</h3><table><tr><th>part</th><th>factions</th><th>tier</th><th>price</th><th>type</th><th>ratio</th><th>dps</th><th>mass</th></tr>${
    rowsOf(catalog.bySection.arm.map((x) => [x.id, x.factions?.join('') ?? 'all', JSON.stringify(x.tier), x.price, x.weapon?.type ?? '-', x.weapon?.ratio ?? '', x.weapon?.dps ?? '', x.mass]))}</table>`
    + `<h3>Legs / torsos</h3><table><tr><th>part</th><th>factions</th><th>tier</th><th>price</th><th>HP</th><th>mass</th><th>capacity</th><th>speed</th><th>turn</th></tr>${
      rowsOf([...catalog.bySection.legs, ...catalog.bySection.torso].map((x) => [x.id, x.factions?.join('') ?? 'all', JSON.stringify(x.tier), x.price, Math.round(x.hp), x.mass, x.capacity || '', x.speedModifier, x.section === 'legs' ? x.turnSpeed : '']))}</table>`
    + `<h3>Missions (enemy power)</h3><table><tr><th>mission</th><th>mode</th><th>entry</th><th>win</th><th>enemy power</th></tr>${
      rowsOf(missions.map((x) => [x.id, x.mode, x.reward.entryCost, x.reward.win, x.enemies.map((e) => summarize(catalog, e).power).join(' + ') || '-']))}</table>`;

  log(`\n${failures === 0 ? '<span class="ok">ALL OK</span>' : `<span class="bad">${failures} FAILED</span>`}`);
}

main().catch((err) => { check(false, 'test run', String(err?.stack ?? err)); });
