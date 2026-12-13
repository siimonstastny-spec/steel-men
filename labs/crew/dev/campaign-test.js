// STEEL MEN: Crew - checks of block C91 (the mercenary campaign): data/campaign.json against the part catalog, the arenas, the
// characters' images and the portraits; the cleaning of broken data (a mission marked bad, nothing throws); the progress
// (src/campaign/progress.js: gender -> portrait, missions in order, choices, effects at most 3 missions ahead and deterministic,
// chapter rewards, the finale, the ending, replay, reset); the campaign portraits (src/portraits, the shop, Profile ownership);
// the campaign achievements; the transfer code; a pilot reset keeps the campaign; i18n cs / en; the campaign screens (smoke).
// Open dev/campaign-test.html through the local server (port 8090). The page saves the real profile and restores it at the end.
import { PROFILE, PROFILE_TRANSFER } from '../src/config.js';
import { CAMPAIGN_DATA, CAMPAIGN_DIFFICULTY, CAMPAIGN_ERROR as E, CAMPAIGN_SAVE, CAMPAIGN_LIMITS, CAMPAIGN_MISSION_STATE as S, CAMPAIGN_PORTRAIT, CAMPAIGN_ROOT_URL } from '../src/config/campaign.js';
import { PORTRAITS_DATA, PORTRAITS_ROOT_URL, PORTRAIT_ERROR } from '../src/config/portraits.js';
import { LOADOUT_SLOTS, SLOT_SECTION } from '../src/config/loadout.js';
import { characterImagePath, cleanCampaign, getMission, rewardSource } from '../src/campaign/campaign.js';
import { campaignStarted, cleanCampaignState, emptyCampaign } from '../src/campaign/save.js';
import {
  applyMissionResult, campaignSummary, chapterDone, createMercenary, effectsFor, effectTotals, missionState, missionStates, nextMission,
  resetCampaign, setCampaignEnding, setMercenaryPortrait, knownToPlayer,
  allMissionsHard, bestDifficulty, setCampaignDifficulty,   // [C96]
} from '../src/campaign/progress.js';
import { loadCampaign, resetCampaignData } from '../src/campaign/data.js';
import { buildPortraitCatalog, getPortrait, portraitRulesOf, portraitsFor } from '../src/portraits/catalog.js';
import { t } from '../src/i18n/i18n.js';
import { SHOP_STATE, canAcquirePortrait, portraitShopEntries } from '../src/cosmetics/shop.js';
import { cleanAchievements, profileValues, syncFromProfile } from '../src/achievements/achievements.js';
import { loadAchievementData } from '../src/achievements/data.js';
import {
  applyTransferData, createPilot, getCampaign, getCosmetics, getOwnedPortraitIds, getPilotPortrait, getProfile, getTransferData,
  reloadProfile, resetPilot, setPilotFactions, setPilotPortrait, setPortraitRules, updateCampaign,
} from '../src/core/Profile.js';
import { decodeTransfer, encodeTransfer } from '../src/core/ProfileTransfer.js';
import { loadLoadoutData } from '../src/loadout/data.js';
import { PILOT_LIMITS } from '../src/config/pilots.js';
import cs from '../src/i18n/cs.js';
import en from '../src/i18n/en.js';
import { CampaignCreateScreen } from '../src/ui/CampaignCreateScreen.js';
import { CampaignScreen } from '../src/ui/CampaignScreen.js';
import { CampaignBriefingScreen } from '../src/ui/CampaignBriefingScreen.js';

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
const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);
async function waitFor(fn, ms = 3000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return true; await tick(); }
  return false;
}

const KEY = PROFILE.storageKey;
const BACKUP_KEY = PROFILE_TRANSFER.backupKey;
function loadRaw(data) {
  if (data === null) localStorage.removeItem(KEY); else localStorage.setItem(KEY, JSON.stringify(data));
  return reloadProfile();
}

const EXPECTED_ORDER = ['p1', 'p2', 'z1', 'z2', 'z3', 'z4', 'z5', 'r1', 'r2', 'r3', 'r4', 'r5', 'w1', 'w2', 'w3', 'w4', 'w5', 'v1', 'v2', 'v3', 'v4', 'v5'];
const EXPECTED_REWARDS = { prologue: null, earth: 'npc_wendt', mars: 'npc_dral', mercury: 'npc_kolar', venus: 'npc_mion' };
const SEED = 12345;

/** Plays the save through the given missions (first option of a choice unless `choices` names one) */
function playThrough(save, data, ids, choices = {}) {
  let s = save;
  const events = [];
  for (const id of ids) {
    const m = getMission(data, id);
    const choice = choices[id] ?? (m.choice ? data.choices[m.choice].options[0].id : undefined);
    const r = applyMissionResult(s, id, { success: true, choice }, data);
    if (!r.ok) return { save: s, events, error: `${id}: ${r.code}` };
    s = r.save;
    events.push(r.events);
  }
  return { save: s, events, error: null };
}

async function main() {
  const raw = await (await fetch(new URL(CAMPAIGN_DATA.file, CAMPAIGN_ROOT_URL))).json();
  const { catalog } = await loadLoadoutData();
  const portraitsRaw = await (await fetch(new URL(PORTRAITS_DATA.file, PORTRAITS_ROOT_URL))).json();
  const portraits = buildPortraitCatalog(portraitsRaw);
  const arenaIds = [...new Set(raw.missions.map((m) => m.arena))];
  const arenaOk = await Promise.all(arenaIds.map(async (id) => (await fetch(new URL(CAMPAIGN_DATA.arenaFile.replace('{id}', id), CAMPAIGN_ROOT_URL))).ok));
  const arenas = arenaIds.filter((_, i) => arenaOk[i]);

  // ---------------------------------------------------------------- data
  section('data/campaign.json');
  const data = cleanCampaign(raw, { catalog, arenas, portraits });
  check(data.problems.length === 0, 'the data cleans without problems (parts, arenas, characters, rewards, choices)', data.problems.join('; '));
  check(arenaOk.every(Boolean), 'every arena the missions name exists', arenaIds.filter((_, i) => !arenaOk[i]).join());
  check(data.missions.length === 22 && sameJson(data.missions.map((m) => m.id), EXPECTED_ORDER), '22 missions in the order of the outline (P1, P2, Z1-Z5, R1-R5, W1-W5, V1-V5)',
    data.missions.map((m) => m.id).join());
  check(data.missions.every((m) => !m.bad), 'no mission is bad', data.missions.filter((m) => m.bad).map((m) => m.id).join());
  check(sameJson(data.chapters.map((c) => c.id), Object.keys(EXPECTED_REWARDS)) && data.chapters.every((c) => c.reward === EXPECTED_REWARDS[c.id]),
    'chapters prologue / earth / mars / mercury / venus, reward = the client\'s portrait (prologue none)');
  check(data.chapters.map((c) => c.missions.length).join() === '2,5,5,5,5', '2 + 5 + 5 + 5 + 5 missions');
  check(data.finale.reward === 'npc_kowacz', 'finale reward = Kowacz');
  check(data.chapters.every((c) => data.characters[c.client]) && data.characters.wendt && data.characters.kowacz && data.characters.mion,
    'every chapter has a known client');
  const p1 = getMission(data, 'p1');
  check(p1.mech === null && p1.client === null && p1.conditions.includes('onFoot'), 'P1: on foot, nobody gives it');
  const mechs = data.missions.filter((m) => m.mech);
  check(mechs.length === 21 && mechs.every((m) => LOADOUT_SLOTS.every((s) => catalog.parts[m.mech[s]]?.section === SLOT_SECTION[s])),
    'every other mission has an employer mech of existing parts in the right slots');
  check(mechs.every((m) => m.mech.mixed || LOADOUT_SLOTS.every((s) => { const p = catalog.parts[m.mech[s]]; return p.factions === null || p.factions.includes(m.mech.faction); })),
    'the parts fit the employer faction (V5: mixed on purpose)');
  const partsUsed = new Set(mechs.flatMap((m) => LOADOUT_SLOTS.map((s) => m.mech[s])));
  info(`different parts used by the employers: ${partsUsed.size} of ${Object.keys(catalog.parts).length}`);
  check(sameJson(data.chapters.slice(1).map((c) => [...new Set(c.missions.map((id) => getMission(data, id).mech?.faction).filter(Boolean))].join()), ['earth', 'mars', 'mercury', 'venus']),
    'each chapter\'s mechs are of its employer\'s faction (earth, mars, mercury, venus)');
  const images = await Promise.all(data.characterList.filter((c) => c.image).map(async (c) => (await fetch(new URL(c.image, CAMPAIGN_ROOT_URL))).ok));
  // [C94 QA] 7 new characters (npc_*) + 3 RTS ones (rts_*, coordinator 2026-12-12); the P1 radio channels have none
  check(images.length === 10 && images.every(Boolean), 'the 7 new + 3 RTS characters have their image (data/image/characters/npc_* / rts_*.jpg)', String(images.length));
  check(['protector', 'selene', 'kaja'].every((id) => data.characters[id]?.protected === true) && !data.characters.dral.protected && !data.characters.kolar.protected,
    'RTS characters are protected, the new ones (revenge on Dral, Kolar) are not');
  check(Object.keys(data.choices).join() === 'warehouse,settlement,archive,dral,kolar' && data.ending?.options.join() === 'stay,fly',
    'choices Z3 / R2 / W3 / V3 / V5 + the ending stay / fly');
  const allEffects = Object.values(data.choices).flatMap((c) => c.options.flatMap((o) => (o.effects ?? o.variants.flat())));
  check(allEffects.length > 0 && allEffects.every((e) => e.delay + e.missions <= CAMPAIGN_LIMITS.maxAhead && e.min <= e.max), 'every effect: at most 3 missions ahead, min <= max');

  section('Broken data (marked bad, nothing throws)');
  const broken = structuredClone(raw);
  broken.missions[2].mech.legs = 'NoSuchLegs.legs';
  broken.missions[3].arena = 'no_such_arena';
  broken.missions[5].client = 'nobody';
  broken.missions[4].choice.options[0].effects[0].delay = 3;   // 3 + 2 missions = 5 ahead
  broken.missions[6].mech.armL = 'SprintLegs.legs';            // a legs part in an arm slot
  broken.missions.push({ id: 'x1', chapter: 'no_chapter', arena: 'duel' });
  broken.characters.push({ id: 'bad face', portrait: null });
  let bd = null;
  try { bd = cleanCampaign(broken, { catalog, arenas, portraits }); } catch (err) { check(false, 'cleanCampaign threw', String(err)); }
  check(bd && sameJson(bd.missions.filter((m) => m.bad).map((m) => m.id), ['z1', 'z2', 'z3', 'z4', 'z5']),
    'unknown part / arena / client, an effect 5 missions ahead, a part in the wrong slot -> those missions bad', bd?.missions.filter((m) => m.bad).map((m) => m.id).join());
  check(bd && !getMission(bd, 'x1') && bd.problems.length >= 7 && !bd.characters['bad face'], 'a mission of an unknown chapter / a bad character is dropped, problem lines', String(bd?.problems.length));
  check(cleanCampaign(null).problems.length === 1 && cleanCampaign({ missions: 'x' }).missions.length === 0, 'no data: empty campaign, one problem line');
  const shapeOnly = cleanCampaign(raw);
  check(shapeOnly.problems.length === 0 && shapeOnly.missions.length === 22, 'without catalog / arenas / portraits: shape checks only');

  // ---------------------------------------------------------------- progress (pure)
  section('Mercenary: gender first, then a portrait');
  const owned = [];
  check(createMercenary(emptyCampaign(), { gender: 'x', portrait: 'merc_m1' }, { portraits, owned }).code === E.GENDER, 'unknown gender refused');
  check(createMercenary(emptyCampaign(), { gender: 'f', portrait: 'merc_m1' }, { portraits, owned }).code === E.PORTRAIT, 'a portrait of the other gender refused');
  check(createMercenary(emptyCampaign(), { gender: 'f', portrait: 'merc_x_f1' }, { portraits, owned }).code === E.PORTRAIT, 'a locked cosmetic portrait refused');
  check(createMercenary(emptyCampaign(), { gender: 'f', portrait: 'npc_wendt' }, { portraits, owned }).code === E.PORTRAIT, 'a campaign portrait not earned yet refused');
  const made = createMercenary(emptyCampaign(), { gender: 'f', portrait: 'merc_f2', seed: SEED }, { portraits, owned });
  check(made.ok && campaignStarted(made.save) && made.save.gender === 'f' && made.save.seed === SEED, 'f + merc_f2 -> a mercenary');
  check(createMercenary(made.save, { gender: 'm', portrait: 'merc_m1' }, { portraits, owned }).code === E.STARTED, 'a second mercenary refused');
  check(setMercenaryPortrait(made.save, 'merc_f5', { portraits, owned }).save.portrait === 'merc_f5'
    && setMercenaryPortrait(made.save, 'merc_m5', { portraits, owned }).code === E.PORTRAIT, 'the portrait can change, the gender stays');
  check(sameJson(cleanCampaignState(made.save), made.save) && sameJson(cleanCampaignState(cleanCampaignState({ junk: 1, done: ['p1', 'p1', 'BAD'] })), cleanCampaignState({ done: ['p1'] })),
    'the save is clean and cleaning is idempotent');

  section('Missions in order');
  let s = made.save;
  check(missionState(s, data, 'p1') === S.OPEN && missionStates(s, data).filter((x) => x.state === S.LOCKED).length === 21, 'P1 open, the rest locked');
  check(applyMissionResult(s, 'z1', { success: true }, data).code === E.LOCKED, 'a locked mission refused');
  check(applyMissionResult(emptyCampaign(), 'p1', { success: true }, data).code === E.NOT_STARTED, 'no mercenary: refused');
  check(applyMissionResult(s, 'nope', { success: true }, data).code === E.UNKNOWN, 'unknown mission refused');
  const failed = applyMissionResult(s, 'p1', { success: false }, data);
  check(failed.ok && sameJson(failed.save, s) && !failed.events.first, 'a failed mission changes nothing');
  let r = playThrough(s, data, ['p1', 'p2']);
  check(!r.error && r.events[1].chapters.join() === 'prologue' && r.events[1].rewards.length === 0 && chapterDone(r.save, data, 'prologue'), 'P1 + P2 -> prologue done (no reward)');
  s = r.save;
  check(nextMission(s, data).id === 'z1' && missionState(s, data, 'p2') === S.DONE, 'Z1 is next, P2 done');
  const k0 = knownToPlayer(made.save, data);
  const k2 = knownToPlayer(s, data);
  check([...k0.missions].join() === 'p1' && k0.clients.size === 0 && [...k0.chapters].join() === 'prologue',
    'knownToPlayer, new mercenary: P1 only, no client yet, the prologue');
  check([...k2.missions].join() === 'p1,p2,z1' && [...k2.clients].sort().join() === 'kowacz,wendt' && [...k2.chapters].join() === 'prologue,earth',
    'knownToPlayer after the prologue: + Z1, clients Kowacz + Wendt (Dral not yet), chapters prologue + earth');
  const replay = applyMissionResult(s, 'p1', { success: true }, data);
  check(replay.ok && sameJson(replay.save, s) && !replay.events.first, 'a done mission again (replay): nothing changes');

  section('Choices and their effects (at most 3 missions, deterministic)');
  r = playThrough(s, data, ['z1', 'z2']);
  s = r.save;
  check(applyMissionResult(s, 'z3', { success: true }, data).code === E.CHOICE && applyMissionResult(s, 'z3', { success: true, choice: 'maybe' }, data).code === E.CHOICE,
    'Z3 needs a known option of its choice');
  const obey = applyMissionResult(s, 'z3', { success: true, choice: 'obey' }, data);
  const z4 = effectsFor(obey.save, 'z4');
  const z5 = effectsFor(obey.save, 'z5');
  check(obey.ok && obey.save.choices.warehouse === 'obey' && z4.length === 1 && z4[0].key === 'enemies' && z4[0].value >= 1 && z4[0].value <= 2,
    'obey -> Z4: enemies +1..+2', JSON.stringify(z4));
  check(z5.length === 1 && z5[0].key === 'tanks' && z5[0].value === 1 && effectsFor(obey.save, 'r1').length === 0, 'obey -> Z5: one more tank (delay 1), nothing after');
  check(sameJson(applyMissionResult(s, 'z3', { success: true, choice: 'obey' }, data).save, obey.save), 'the same seed rolls the same strengths');
  const release = applyMissionResult(s, 'z3', { success: true, choice: 'release' }, data);
  const t4 = effectTotals(effectsFor(release.save, 'z4'));
  check(t4.allies <= -1 && t4.allies >= -2 && t4.calm === 1 && effectTotals(effectsFor(release.save, 'z5')).allies === t4.allies && !('calm' in effectTotals(effectsFor(release.save, 'z5'))),
    'release -> Z4 + Z5 fewer allies, Z4 the rioters stay out', JSON.stringify(t4));
  s = obey.save;
  r = playThrough(s, data, ['z4']);
  check(effectsFor(r.save, 'z4').length === 0 && r.save.effects.length === 1 && r.save.effects[0].missions.join() === 'z5', 'Z4 done: its effect is used up, the tank effect waits for Z5');
  r = playThrough(r.save, data, ['z5']);
  check(r.events[0].chapters.join() === 'earth' && r.events[0].rewards.join() === 'npc_wendt' && r.save.rewards.includes('npc_wendt') && r.save.effects.length === 0,
    'Z5 done: chapter Earth, reward Wendt, no effect left');
  s = r.save;
  // every option of every choice, with several seeds: effects reach at most 3 missions ahead
  let maxAhead = 0;
  for (const seed of [1, 2, 3, 99, 4242]) {
    for (const ch of Object.values(data.choices)) {
      const m = getMission(data, ch.mission);
      const before = { ...emptyCampaign(), gender: 'm', portrait: 'merc_m1', seed, done: data.missions.slice(0, m.index).map((x) => x.id) };
      for (const o of ch.options) {
        const rr = applyMissionResult(before, m.id, { success: true, choice: o.id }, data);
        for (const e of rr.save.effects) for (const id of e.missions) maxAhead = Math.max(maxAhead, getMission(data, id).index - m.index);
      }
    }
  }
  check(maxAhead > 0 && maxAhead <= CAMPAIGN_LIMITS.maxAhead, `effects of every option (5 seeds) reach at most ${CAMPAIGN_LIMITS.maxAhead} missions ahead`, String(maxAhead));
  const v3 = getMission(data, 'v3');
  const v3Before = (seed) => ({ ...emptyCampaign(), gender: 'm', portrait: 'merc_m1', seed, done: data.missions.slice(0, v3.index).map((x) => x.id) });
  const variants = new Set([1, 2, 3, 4, 5, 6, 7, 8].map((seed) => applyMissionResult(v3Before(seed), 'v3', { success: true, choice: 'execute' }, data).save.effects[0]?.missions.length));
  check(variants.size === 2, 'V3 execute: either of the two variants is rolled (by the seed)', [...variants].join());

  section('To the end: rewards, finale, ending');
  r = playThrough(s, data, EXPECTED_ORDER.slice(7, 21));
  check(!r.error && r.save.chapters.join() === 'prologue,earth,mars,mercury' && r.save.rewards.join() === 'npc_wendt,npc_dral,npc_kolar', 'Mars and Mercury done: Dral, Kolar', r.error ?? '');
  s = r.save;
  check(applyMissionResult(s, 'v5', { success: true, choice: 'kill', ending: 'nowhere' }, data).code === E.ENDING, 'an unknown ending refused');
  const last = applyMissionResult(s, 'v5', { success: true, choice: 'capture', ending: 'fly' }, data);
  check(last.ok && last.events.finished && last.events.chapters.join() === 'venus' && last.events.rewards.join() === 'npc_mion,npc_kowacz' && last.save.ending === 'fly',
    'V5: Venus done -> Mion, finale -> Kowacz, ending fly', JSON.stringify(last.events));
  check(campaignSummary(last.save, data).finished && campaignSummary(last.save, data).done === 22 && nextMission(last.save, data) === null, 'summary: 22 / 22, finished');
  check(setCampaignEnding(last.save, data, 'stay').save.ending === 'stay' && setCampaignEnding(made.save, data, 'stay').code === E.LOCKED, 'the ending can be set once everything is done');
  const fresh = resetCampaign(last.save);
  check(!campaignStarted(fresh) && fresh.done.length === 0 && fresh.rewards.length === 5, 'reset: no mercenary, nothing done, the 5 earned portraits stay');
  check(rewardSource(data, 'npc_kowacz') === CAMPAIGN_PORTRAIT.finale && rewardSource(data, 'npc_dral') === 'mars' && rewardSource(data, 'merc_m1') === null, 'rewardSource');

  // ---------------------------------------------------------------- [C96] difficulty: choice, record, allHard, migration
  section('[C96] Difficulty: choice, hardest record, allHard, migration');
  check(CAMPAIGN_DIFFICULTY.ids.join() === 'easy,normal,hard' && CAMPAIGN_DIFFICULTY.default === 'normal', 'ids easy / normal / hard, default normal');
  check(emptyCampaign().difficulty === 'normal' && sameJson(emptyCampaign().best, {}) && emptyCampaign().allHard === false, 'an empty save: normal, no records');
  check(made.save.difficulty === 'normal', 'a mercenary made without a choice: normal');
  const madeHard = createMercenary(emptyCampaign(), { gender: 'f', portrait: 'merc_f2', seed: SEED, difficulty: 'hard' }, { portraits, owned });
  check(madeHard.ok && madeHard.save.difficulty === 'hard', 'createMercenary with difficulty hard');
  check(createMercenary(emptyCampaign(), { gender: 'f', portrait: 'merc_f2', difficulty: 'insane' }, { portraits, owned }).code === E.DIFFICULTY, 'an unknown difficulty refused');
  check(setCampaignDifficulty(made.save, 'easy').save.difficulty === 'easy' && setCampaignDifficulty(made.save, 'x').code === E.DIFFICULTY, 'setCampaignDifficulty');
  // migration: an old save (no difficulty / best / allHard) = normal, done missions count as done on normal
  const old = { gender: 'f', portrait: 'merc_f2', seed: SEED, done: ['p1', 'p2'], choices: {}, effects: [], chapters: ['prologue'], rewards: [], ending: null };
  const mig = cleanCampaignState(old);
  check(mig.difficulty === 'normal' && sameJson(mig.best, {}) && mig.allHard === false && sameJson(cleanCampaignState(mig), mig), 'old save: normal, {} , false (idempotent)');
  check(bestDifficulty(mig, 'p1') === 'normal' && bestDifficulty(mig, 'z1') === null, 'bestDifficulty: done before C96 = normal, not done = null');
  check(cleanCampaignState({ ...old, difficulty: 'nope', best: { p1: 'hard', p2: 'weird', BAD: 'hard' }, allHard: 'yes' }).best.p1 === 'hard'
    && cleanCampaignState({ ...old, difficulty: 'nope', best: { p2: 'weird' } }).difficulty === 'normal'
    && Object.keys(cleanCampaignState({ ...old, best: { p2: 'weird', BAD: 'hard' } }).best).length === 0
    && cleanCampaignState({ ...old, allHard: 'yes' }).allHard === false, 'broken difficulty / best / allHard cleaned');
  // the record: the difficulty played (save's or result.difficulty), never lowered
  let d1 = applyMissionResult(made.save, 'p1', { success: true }, data);
  check(d1.ok && d1.save.best.p1 === 'normal' && d1.events.difficulty === 'normal' && d1.events.best === 'normal', 'P1 on the save\'s difficulty (normal) -> best normal');
  let d2 = applyMissionResult(setCampaignDifficulty(made.save, 'easy').save, 'p1', { success: true }, data);
  check(d2.save.best.p1 === 'easy', 'first completion on easy -> best easy (not the implied normal)');
  d2 = applyMissionResult(d2.save, 'p1', { success: true, difficulty: 'hard' }, data);
  check(d2.ok && !d2.events.first && d2.save.best.p1 === 'hard' && d2.save.done.join() === 'p1', 'replay on hard raises the record (nothing else changes)');
  const d3 = applyMissionResult(d2.save, 'p1', { success: true, difficulty: 'easy' }, data);
  check(d3.save.best.p1 === 'hard' && d3.events.best === 'hard', 'a replay on easy after hard never lowers it');
  check(applyMissionResult(d2.save, 'p1', { success: false, difficulty: 'easy' }, data).save.best.p1 === 'hard', 'a failure changes nothing');
  check(applyMissionResult(d2.save, 'p1', { success: true, difficulty: 'mythic' }, data).code === E.DIFFICULTY, 'an unknown played difficulty refused');
  check(applyMissionResult(mig, 'p1', { success: true, difficulty: 'easy' }, data).save.best.p1 === 'normal', 'old done mission replayed on easy: stays normal');
  // allHard: every mission on hard (the difficulty may change between missions; the hardest completion counts)
  const playOn = (save, ids, diff) => {
    let st = save;
    for (const id of ids) {
      const m = getMission(data, id);
      const rr = applyMissionResult(st, id, { success: true, choice: m.choice ? data.choices[m.choice].options[0].id : undefined, difficulty: diff }, data);
      if (!rr.ok) return { save: st, error: `${id}: ${rr.code}`, last: rr };
      st = rr.save;
    }
    return { save: st, error: null };
  };
  const mostHard = playOn(made.save, EXPECTED_ORDER.slice(0, 21), 'hard');
  check(!mostHard.error && !mostHard.save.allHard && !allMissionsHard(mostHard.save, data), '21 of 22 on hard: no allHard', mostHard.error ?? '');
  const lastEasy = playOn(mostHard.save, ['v5'], 'easy');
  check(!lastEasy.save.allHard && lastEasy.save.best.v5 === 'easy', 'the last one on easy: still no allHard');
  const lastHard = applyMissionResult(lastEasy.save, 'v5', { success: true, difficulty: 'hard' }, data);
  check(lastHard.ok && lastHard.save.allHard && lastHard.events.allHard && allMissionsHard(lastHard.save, data), 'replaying V5 on hard -> allHard (events.allHard)');
  check(applyMissionResult(lastHard.save, 'z1', { success: true, difficulty: 'easy' }, data).save.allHard === true, 'a later replay on easy keeps allHard');
  const mixed = playOn(playOn(made.save, EXPECTED_ORDER.slice(0, 11), 'hard').save, EXPECTED_ORDER.slice(11), 'normal').save;
  const fixed = playOn(mixed, EXPECTED_ORDER.slice(11), 'hard').save;
  check(!mixed.allHard && fixed.allHard, 'changing the difficulty mid-campaign is allowed: replays on hard complete it');
  check(resetCampaign(lastHard.save).allHard === false && sameJson(resetCampaign(lastHard.save).best, {}) && resetCampaign(setCampaignDifficulty(lastHard.save, 'hard').save).difficulty === 'hard',
    'reset: records gone, the difficulty choice stays');

  // ---------------------------------------------------------------- portraits
  section('Campaign portraits');
  const camp = portraits.list.filter((it) => it.set === CAMPAIGN_PORTRAIT.set);
  check(camp.map((it) => it.id).join() === 'npc_wendt,npc_dral,npc_kolar,npc_mion,npc_kowacz', '5 campaign portraits (Tesa and Oren are no rewards)');
  check(camp.every((it) => it.image === characterImagePath(it.id)), 'their images are the characters\' images (data/image/characters, not moved)');
  check(camp.every((it) => rewardSource(data, it.id) === it.campaign), 'portraits.json `campaign` = the chapter of data/campaign.json that gives it (or finale)');
  // [C91] no spoilers (user 2026-12-12): a campaign portrait not earned is hidden everywhere (shop, pickers), not shown locked
  const se = portraitShopEntries(portraits, { owned: [] }, { earned: ['npc_dral'] });
  const seCamp = se.filter((e) => e.item.set === CAMPAIGN_PORTRAIT.set);
  check(seCamp.length === 1 && seCamp[0].item.id === 'npc_dral' && seCamp[0].state === SHOP_STATE.OWNED
    && !portraitShopEntries(portraits, { owned: [] }).some((e) => e.item.set === CAMPAIGN_PORTRAIT.set),
    'shop: a campaign portrait is not listed until earned, then owned');
  const pf = portraitsFor(portraits, { owned: ['npc_wendt'] }).filter((e) => e.item.set === CAMPAIGN_PORTRAIT.set);
  check(pf.length === 1 && pf[0].item.id === 'npc_wendt' && pf[0].owned, 'pickers (portraitsFor): only the earned campaign portrait, never a locked one');
  check(canAcquirePortrait({ owned: [] }, portraits, 'npc_wendt').code === CAMPAIGN_PORTRAIT.errorCode, 'a campaign portrait cannot be got in the shop');
  check(getPortrait(portraits, 'merc_x_f1').campaign === null, 'other sets have campaign null');

  // ---------------------------------------------------------------- achievements
  section('Campaign achievements');
  const ach = cleanAchievements(await loadAchievementData({ fresh: true }));
  const campIds = ach.achievements.filter((a) => a.group === 'campaign').map((a) => a.id);
  check(ach.problems.length === 0 && campIds.join() === 'campaign_prologue,campaign_earth,campaign_mars,campaign_mercury,campaign_finale,campaign_hard,workshop_collector',
    '7 in the campaign group (5 chapters + [C96] campaign_hard + workshop_collector)', campIds.join());
  // [C96] campaign_hard: profile.campaign.allHard (retroactive state value campaignAllHard)
  const hardProfile = (allHard) => ({ pilots: { slots: [] }, campaign: { chapters: [], allHard } });
  check(profileValues(hardProfile(true)).campaignAllHard === 1 && profileValues(hardProfile(false)).campaignAllHard === 0, '[C96] profileValues.campaignAllHard = allHard');
  const uh = syncFromProfile({ unlocked: {}, counters: {} }, ach, hardProfile(true));
  check(uh.unlocked.join() === 'campaign_hard', '[C96] allHard -> campaign_hard', uh.unlocked.join());
  check(syncFromProfile({ unlocked: {}, counters: {} }, ach, hardProfile(false)).unlocked.length === 0, '[C96] not allHard -> nothing');
  check(syncFromProfile(uh.state, ach, hardProfile(false)).state.unlocked.campaign_hard !== undefined, '[C96] a campaign reset never locks campaign_hard again');
  info(`[C96] achievement groups: ${['campaign', 'mp', 'defense'].map((g) => `${g} ${ach.achievements.filter((a) => a.group === g).length}`).join(' / ')} of ${ach.achievements.length} (C33: 25 % campaign)`);
  check(ach.achievements.filter((a) => a.value === 'campaignChapter').every((a) => data.chapterIndex[a.arg] !== undefined), 'every campaignChapter arg is a chapter of the data');
  const profileAt = (chapters) => ({ pilots: { slots: [] }, campaign: { chapters } });
  check(profileValues(profileAt(['earth'])).campaignChapter.has('earth'), 'profileValues.campaignChapter = the chapters done');
  const u1 = syncFromProfile({ unlocked: {}, counters: {} }, ach, profileAt(['prologue', 'earth']), { now: '2026-12-12T10:00:00.000Z' });
  check(u1.unlocked.join() === 'campaign_prologue,campaign_earth', 'prologue + earth done -> 2 achievements (retroactive)', u1.unlocked.join());
  const u2 = syncFromProfile(u1.state, ach, profileAt(last.save.chapters));
  check(u2.unlocked.join() === 'campaign_mars,campaign_mercury,campaign_finale', 'the whole campaign -> the rest, the finale too', u2.unlocked.join());
  check(syncFromProfile(u2.state, ach, profileAt([])).state.unlocked.campaign_finale !== undefined, 'a campaign reset never locks them again');

  // ---------------------------------------------------------------- i18n
  section('i18n cs / en');
  const keys = [
    ...data.characterList.map((c) => `campaign.character.${c.id}.name`),
    ...data.chapters.flatMap((c) => [`campaign.chapter.${c.id}.name`, `campaign.chapter.${c.id}.desc`]),
    ...data.missions.flatMap((m) => [`campaign.mission.${m.id}.name`, `campaign.mission.${m.id}.desc`, ...m.objectives.map((o) => `campaign.objective.${o}`),
      ...m.conditions.map((c) => `campaign.condition.${c}`), ...(m.variant ? [`campaign.variant.${m.variant}`] : [])]),
    ...Object.values(data.choices).flatMap((c) => [`campaign.choice.${c.id}.title`, ...c.options.flatMap((o) => [`campaign.choice.${c.id}.${o.id}.name`, `campaign.choice.${c.id}.${o.id}.line`])]),
    ...data.ending.options.map((o) => `campaign.ending.${o}.name`),
    ...[...new Set(allEffects.map((e) => e.key))].map((k) => `campaign.effect.${k}`),
    ...camp.map((it) => `portrait.${it.id}.name`),
    ...ach.achievements.flatMap((a) => [`achievement.${a.id}.name`, `achievement.${a.id}.desc`]),
    ...Object.values(E).map((c) => `campaign.error.${c}`),
    ...Object.values(S).map((st) => `campaign.state.${st}`),
    'campaign.gender.m', 'campaign.gender.f', 'portrait.campaignLock', 'portrait.campaignHint', 'cosmetics.error.campaign',
    // [C96] difficulty
    ...CAMPAIGN_DIFFICULTY.ids.flatMap((id) => [`campaign.difficulty.${id}`, `campaign.difficulty.${id}Hint`]),
    'campaign.difficulty.label', 'campaign.difficulty.anyTime', 'campaign.difficulty.doneOn', 'campaign.result.allHard',
  ];
  const missing = keys.filter((k) => typeof cs[k] !== 'string' || typeof en[k] !== 'string');
  check(missing.length === 0, `every campaign text exists in cs and en (${keys.length} keys)`, missing.join(', '));
  check(Object.keys(cs).length === Object.keys(en).length && Object.keys(cs).every((k) => k in en), 'cs and en have the same keys');

  // ---------------------------------------------------------------- profile: storage, ownership, pilot reset, transfer
  const backup = localStorage.getItem(KEY);
  const backupOfBackup = localStorage.getItem(BACKUP_KEY);
  try {
    section('Profile: campaign outside the pilots');
    loadRaw(null);
    localStorage.removeItem(BACKUP_KEY);
    setPilotFactions(catalog.factionIds, catalog.config.start.faction);
    setPortraitRules(portraitRulesOf(portraits, PILOT_LIMITS.slots));
    check(sameJson(getCampaign(), emptyCampaign()), 'a new profile has an empty campaign');
    check(createPilot(0, { name: 'Camp Pilot', faction: catalog.factionIds[0] }).ok, 'a pilot');
    check(setPilotPortrait(0, 'npc_wendt').code === PORTRAIT_ERROR.LOCKED, 'Wendt not earned: the pilot cannot wear it');
    updateCampaign(() => playThrough(made.save, data, EXPECTED_ORDER.slice(0, 7)).save);
    check(getCampaign().rewards.join() === 'npc_wendt' && getOwnedPortraitIds().includes('npc_wendt'), 'Earth done: Wendt owned (getOwnedPortraitIds)');
    check(setPilotPortrait(0, 'npc_wendt').ok && getPilotPortrait(0) === 'npc_wendt', 'the pilot can wear the earned portrait');
    const stored = JSON.parse(localStorage.getItem(KEY));
    check(stored.campaign?.done.length === 7 && !('campaign' in stored.pilots.slots[0]) && !('campaign' in stored.pilots.slots[0].progress), 'saved as profile.campaign, not inside a pilot');
    check(sameJson(reloadProfile().campaign, getCampaign()), 'a reload reads it back');
    const before = structuredClone(getCampaign());
    resetPilot(0);
    check(sameJson(getCampaign(), before), 'a pilot reset keeps the campaign');

    section('Transfer code');
    const td = getTransferData();
    check(sameJson(td.campaign, before), 'getTransferData carries the campaign');
    const code = await encodeTransfer(td);
    const dec = await decodeTransfer(code);
    check(dec.ok && sameJson(dec.data.campaign, before), 'the code carries it');
    loadRaw(null);
    setPilotFactions(catalog.factionIds, catalog.config.start.faction);
    check(applyTransferData(dec.data) && sameJson(getCampaign(), before), 'import on an empty device: the campaign arrives');
    const older = structuredClone(dec.data);
    delete older.campaign;
    updateCampaign((c) => { c.ending = 'stay'; });
    check(applyTransferData(older) && getCampaign().ending === 'stay', 'a code without the campaign (older) keeps this device\'s campaign');
    const junk = structuredClone(dec.data);
    junk.campaign.done = ['p1', 42];
    check(!applyTransferData(junk), 'a code whose campaign the cleaning would change is refused (nothing lost quietly)');
    // [C96] the difficulty travels; a code from before C96 (no difficulty / best / allHard) still imports
    updateCampaign((c) => { c.difficulty = 'hard'; c.best = { p1: 'hard', p2: 'easy' }; c.allHard = false; });
    const withDiff = structuredClone(getCampaign());
    const dcode = await decodeTransfer(await encodeTransfer(getTransferData()));
    loadRaw(null);
    setPilotFactions(catalog.factionIds, catalog.config.start.faction);
    check(dcode.ok && applyTransferData(dcode.data) && sameJson(getCampaign(), withDiff), '[C96] the code carries difficulty + best records');
    const preC96 = structuredClone(dcode.data);
    for (const k of CAMPAIGN_SAVE.addedKeys) delete preC96.campaign[k];
    check(applyTransferData(preC96) && getCampaign().difficulty === 'normal' && sameJson(getCampaign().best, {}) && getCampaign().done.length === withDiff.done.length,
      '[C96] a code from before C96 imports: normal, no records, the missions stay done');
    const badDiff = structuredClone(dcode.data);
    badDiff.campaign.best = { p1: 'nightmare' };
    check(!applyTransferData(badDiff), '[C96] a code with a broken record is refused');

    // ---------------------------------------------------------------- screens (smoke)
    section('Campaign screens (smoke)');
    resetCampaignData();
    updateCampaign(() => emptyCampaign());
    const host = document.getElementById('ui-host');
    const create = document.createElement('section');
    host.appendChild(create);
    let went = null;
    const cs1 = new CampaignCreateScreen(create, { navigate: (x) => { went = x; } });
    cs1.open();
    await waitFor(() => create.querySelectorAll('[data-cmp-gender]').length === 2 && cs1.portraits);
    check(create.querySelectorAll('[data-cmp-gender]').length === 2 && create.querySelector('[data-cmp="create"]').disabled, 'New mercenary: two genders, Start disabled');
    create.querySelector('[data-cmp-gender="m"]').click();
    await waitFor(() => create.querySelectorAll('[data-pt]').length > 0);
    const faces = [...create.querySelectorAll('[data-pt]')];
    check(faces.length > 0 && faces.every((f) => getPortrait(portraits, f.dataset.pt).gender === 'm' && !f.classList.contains('locked')),
      'after the gender: only owned portraits of that gender', String(faces.length));
    // [C96] difficulty on the create screen: three buttons, normal checked; hard picked -> the mercenary's difficulty
    const diffBtns = () => [...create.querySelectorAll('[data-cmp-difficulty]')];
    check(diffBtns().map((b) => b.dataset.cmpDifficulty).join() === 'easy,normal,hard'
      && create.querySelector('[data-cmp-difficulty="normal"]').getAttribute('aria-checked') === 'true', '[C96] New mercenary: 3 difficulties, normal checked');
    create.querySelector('[data-cmp-difficulty="hard"]').click();
    check(create.querySelector('[data-cmp-difficulty="hard"]').getAttribute('aria-checked') === 'true' && !create.querySelector('[data-cmp="create"]').disabled,
      '[C96] hard picked, the portrait stays chosen');
    create.querySelector('[data-cmp="create"]').click();
    check(getCampaign().difficulty === 'hard', '[C96] the mercenary starts on hard');
    check(campaignStarted(getCampaign()) && getCampaign().gender === 'm' && went === 'campaign', 'Start -> a mercenary, the map');
    cs1.dispose();
    create.remove();

    // [C91] no spoilers (user 2026-12-12): only done / open missions, known clients, earned rewards
    const mapEl = document.createElement('section');
    host.appendChild(mapEl);
    let opened = null;
    const map = new CampaignScreen(mapEl, { navigate: (x) => { went = x; }, openBriefing: (id) => { opened = id; } });
    map.open();
    const missionIds = () => [...mapEl.querySelectorAll('[data-cmp-mission]')].map((b) => b.dataset.cmpMission).join();
    await waitFor(() => mapEl.querySelectorAll('[data-cmp-mission]').length > 0);
    check(missionIds() === 'p1' && mapEl.querySelectorAll('.cmp-chapter').length === 1 && !mapEl.querySelector('.cmp-reward'),
      'new mercenary: the map shows only P1 (no locked missions, no later chapter, no reward)', missionIds());
    check(!mapEl.textContent.includes(cs['campaign.character.kowacz.name']) && !mapEl.textContent.includes(en['campaign.character.kowacz.name'])
      && !mapEl.querySelector('.cmp-chapter-head img'), 'P1 has no client: Kowacz is not named yet');
    mapEl.querySelector('[data-cmp-mission="p1"]').click();
    check(opened === 'p1', 'a tap opens the briefing');
    const playTo = (n, choices = {}) => updateCampaign(() => playThrough({ ...getCampaign(), done: [], choices: {}, effects: [], chapters: [] }, data,
      EXPECTED_ORDER.slice(0, n), choices).save);
    playTo(2);
    await tick();
    check(missionIds() === 'p1,p2,z1' && mapEl.querySelectorAll('.cmp-chapter').length === 2 && !mapEl.querySelector('.cmp-reward'),
      'prologue done: P1, P2 done + Z1 open, Earth chapter appears; no reward shown before it is earned', missionIds());
    check(!mapEl.textContent.includes(cs['campaign.character.dral.name']) && !mapEl.textContent.includes(en['campaign.character.dral.name']),
      'the client of a later chapter (Dral) is not named');
    check(mapEl.querySelectorAll('[data-cmp-mission] .cmp-diff').length === 2 && mapEl.querySelector('[data-cmp-mission="p1"] .cmp-diff-hard')
      && !mapEl.querySelector('[data-cmp-mission="z1"] .cmp-diff'), '[C96] the map marks the done missions with their difficulty (hard), not the open one');
    playTo(5, { z3: 'obey' });
    await tick();
    const fx = mapEl.querySelector('.cmp-effects')?.textContent ?? '';
    check(fx.includes(t('campaign.effectLater')) && !fx.includes('Z5'), 'a consequence that starts later: "in a later mission", the mission not named', fx.trim());
    playTo(7);
    await tick();
    check(missionIds().endsWith('z5,r1') && mapEl.querySelectorAll('.cmp-reward').length === 1 && !mapEl.querySelector('[data-cmp-mission="r2"]'),
      'Earth done: its reward (Wendt) appears, Mars shows only R1', missionIds());
    map.dispose();
    mapEl.remove();

    const brEl = document.createElement('section');
    host.appendChild(brEl);
    const br = new CampaignBriefingScreen(brEl, { navigate: (x) => { went = x; } });
    br.setMission('r3');
    br.open();
    await waitFor(() => !!br.ctx);
    await tick();
    check(brEl.querySelectorAll('.pilot-kit-row').length === 0 && !brEl.querySelector('img') && !brEl.textContent.includes(cs['campaign.mission.r3.name']),
      'briefing of a locked mission (R3): nothing of it is shown');
    br.close();
    br.setMission('r1');
    br.open();
    await waitFor(() => brEl.querySelectorAll('.pilot-kit-row').length === 4);
    check(brEl.querySelectorAll('.pilot-kit-row').length === 4 && brEl.querySelector('img'), 'briefing of the open R1: client face (Dral), 4 mech parts');
    // [C96] the briefing shows and changes the difficulty (saved at once, redrawn)
    check(brEl.querySelectorAll('[data-cmp-difficulty]').length === 3
      && brEl.querySelector(`[data-cmp-difficulty="${getCampaign().difficulty}"]`).getAttribute('aria-checked') === 'true', '[C96] briefing: the difficulty choice, the save\'s checked');
    brEl.querySelector('[data-cmp-difficulty="easy"]').click();
    await tick();
    check(getCampaign().difficulty === 'easy' && brEl.querySelector('[data-cmp-difficulty="easy"]').getAttribute('aria-checked') === 'true', '[C96] briefing: easy picked -> saved');
    // [C96 + C101] the script is checked again in the new branch (key carries the difficulty), Start follows that result
    check(String(br.scriptKey).includes('"difficulty":"easy"'), '[C96] briefing: the difficulty change re-runs the script check (new key)', br.scriptKey);
    await waitFor(() => br.scriptDone);
    const startBtn = brEl.querySelector('[data-cmp="start"]');
    check(!!startBtn && (!!br.script?.ok && !!br.ctx?.catalog) === !startBtn.disabled, '[C96] briefing: Start follows the new check', `ok ${br.script?.ok}, disabled ${startBtn?.disabled}`);
    br.close();
    br.setMission('p1');
    br.open();
    await waitFor(() => !!brEl.querySelector('.cmp-diff'));
    check(!!brEl.querySelector('.cmp-diff-hard'), '[C96] briefing of a done mission: the difficulty it was done on (hard)');
    brEl.querySelector('[data-cmp="back"]').click();
    check(went === 'campaign', 'Back -> the map');
    br.dispose();
    brEl.remove();
    const loaded = await loadCampaign();
    check(loaded.missions.length === 22, 'loadCampaign (shape only) loads the data');
    info(`profile keys: ${Object.keys(getProfile()).join(', ')}; cosmetics owned ${getCosmetics().owned.length}`);
  } catch (err) {
    check(false, 'campaign test run', String(err?.stack ?? err));
  } finally {
    if (backup === null) localStorage.removeItem(KEY); else localStorage.setItem(KEY, backup);
    if (backupOfBackup === null) localStorage.removeItem(BACKUP_KEY); else localStorage.setItem(BACKUP_KEY, backupOfBackup);
    reloadProfile();
  }

  log(`\n${failures === 0 ? '<span class="ok">ALL OK</span>' : `<span class="bad">${failures} FAILED</span>`}`);
}

main().catch((err) => { check(false, 'test run', String(err?.stack ?? err)); });
