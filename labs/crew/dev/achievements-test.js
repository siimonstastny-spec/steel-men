// STEEL MEN: Crew - checks of block C33 (achievements): the shipped data, every kind of condition (state / count / round), network
// play counts only with another person (a bot-only round never), network Defense counts for Defense only, the games before a restart
// count, retroactive unlocks from the profile, nothing unlocks twice and nothing locks again, broken data and a broken saved state,
// the simulation counters partsLost and monsterKillsMelee (deterministic), the profile section and the C34 transfer code, smoke of
// the Achievements screen and the toast. Open dev/achievements-test.html through the local server (port 8090).
// The page saves the real profile (localStorage steelMenCrew.profile + steelMenCrew.profileBackup) and restores it at the end.
import { ARENA_RULES, PROFILE, PROFILE_TRANSFER } from '../src/config.js';
import { ACHIEVEMENT_LIMITS, ACHIEVEMENT_REMOVED_IDS, ACHIEVEMENT_TOAST } from '../src/config/achievements.js';
import {
  achievementSummary, applyRound, cleanAchievements, profileValues, progressOf, roundFacts, roundsOf, syncFromProfile,
} from '../src/achievements/achievements.js';
import { cleanAchievementsState, mergeAchievementsState } from '../src/achievements/state.js';
import { loadProgressionData } from '../src/progression/data.js';   // [QA] earlier network rounds do not change XP / credits
import { roundAward } from '../src/progression/award.js';
import { roundCredits } from '../src/progression/credits.js';
import { defenseRounds } from '../src/progression/defense.js';
import { loadAchievementData, loadAchievements } from '../src/achievements/data.js';
import {
  applyTransferData, createPilot, getAchievements, getTransferData, onAchievementsChange, previewTransferData, reloadProfile,
  restoreProfileBackup, resetPilot, setPilotFactions, updateAchievements,
} from '../src/core/Profile.js';
import { decodeTransfer, encodeTransfer } from '../src/core/ProfileTransfer.js';
import { ArenaSim } from '../src/sim/ArenaSim.js';
import { RESULT, resolveMatch } from '../src/sim/match.js';
import { createBrain } from '../src/ai/MechBrain.js';
import { damageMech } from '../src/sim/damage.js';
import { resetMechStats } from '../src/sim/mech.js';
import { damageMonster, spawnMonster } from '../src/sim/monsters.js';
import { WEAPON_KIND } from '../src/sim/world.js';
import { loadLoadoutData } from '../src/loadout/data.js';
import { AchievementsScreen } from '../src/ui/AchievementsScreen.js';
import { AchievementToast } from '../src/ui/AchievementToast.js';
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
async function waitFor(fn, ms = 4000) {
  const end = performance.now() + ms;
  let v = fn();
  while (!v && performance.now() < end) { await tick(20); v = fn(); }
  return v;
}
const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const same = (a, b) => sameJson([...a].sort(), [...b].sort());

const KEY = PROFILE.storageKey;
const BACKUP_KEY = PROFILE_TRANSFER.backupKey;
function loadRaw(data) {
  if (data === null) localStorage.removeItem(KEY); else localStorage.setItem(KEY, typeof data === 'string' ? data : JSON.stringify(data));
  return reloadProfile();
}

const NOW = '2026-12-07T10:00:00.000Z';
const LATER = '2026-12-08T10:00:00.000Z';
const EMPTY = { unlocked: {}, counters: {} };
const ACH_TOTAL = 25;   // [C90] 24 - the 5 removed campaign_* achievements; [C91] + 5 of the mercenary campaign; [C96] + campaign_hard

// ---- round results shaped like Arena.js roundResult ----
const baseStats = (s) => ({ kills: 0, partsDestroyed: 0, damageDealt: 0, damageTaken: 0, shots: 0, hits: 0, mechKills: 0, targetsDestroyed: 0,
  partsLegs: 0, partsTorso: 0, partsArm: 0, partsLost: 1, ...s });
const netRound = ({ result = RESULT.WIN, humans = 2, format = 'teams', mechCount = 2, teamSize = 1, mode = 'duel', seconds = 90, stats = {} } = {}) => ({
  result, mode, seconds, net: true, difficulty: null, humans, format, mechCount, teamSize, stats: baseStats(stats) });
const freeRound = ({ result = RESULT.WIN, mode = 'duel', seconds = 90, stats = {} } = {}) => ({
  result, mode, seconds, net: false, difficulty: 'easy', humans: 1, format: mode === 'duel' ? 'teams' : null, mechCount: 2, teamSize: 1, stats: baseStats(stats) });
const defenseRound = ({ net = false, humans = 1, wave = 3, kills = 10, bossKills = 0, meleeKills = 0 } = {}) => ({
  result: RESULT.LOSE, mode: 'defense', seconds: 300, net, difficulty: 'normal', humans, format: 'coop', mechCount: 4, teamSize: 4,
  stats: baseStats({ shots: 100, hits: 90, mechKills: 5 }),
  defense: { wave, wavesCleared: wave - 1, kills, bossKills, killsByType: {}, monsterXp: 0, monsterCredits: 0, damage: 0, deaths: 0, meleeKills, rewards: null } });

/** A profile-shaped object (only what profileValues reads; [C90] no missions) */
const fakeProfile = (...pilots) => ({ pilots: { active: 0, slots: pilots.map((p) => (p ? { progress: {
  owned: Array.from({ length: p.owned ?? 0 }, (_, i) => `part_${i}`), defense: { bestWave: p.wave ?? 0 } } } : null)) } });

/** Applies rounds one after another; returns { state, unlocked: every id unlocked, in order } */
function play(data, state, rounds, ctx = {}) {
  let s = state;
  const got = [];
  for (const r of rounds) {
    const a = applyRound(s, data, r, { now: NOW, ...ctx });
    s = a.state;
    got.push(...a.unlocked);
  }
  return { state: s, unlocked: got };
}

async function main() {
  const backup = localStorage.getItem(KEY);
  const backupOfBackup = localStorage.getItem(BACKUP_KEY);
  try {
    // ---- shipped data ----
    section('data/achievements.json');
    const raw = await loadAchievementData({ fresh: true });
    const data = cleanAchievements(raw);
    const ids = data.achievements.map((a) => a.id);
    check(data.problems.length === 0, 'the data cleans without problems', data.problems.join('; '));
    const byGroup = (g) => data.achievements.filter((a) => a.group === g).length;
    check(data.achievements.length === ACH_TOTAL && byGroup('campaign') === 7 && byGroup('mp') === 12 && byGroup('defense') === 6,
      `${ACH_TOTAL} achievements: 7 campaign ([C91] 5 chapters + [C96] campaign_hard + workshop_collector) / 12 network / 6 Defense`,
      `${byGroup('campaign')} / ${byGroup('mp')} / ${byGroup('defense')}`);
    check(ACHIEVEMENT_REMOVED_IDS.every((id) => !ids.includes(id)) && ACHIEVEMENT_REMOVED_IDS.length === 5,
      '[C90] the removed campaign ids are not in the data', ACHIEVEMENT_REMOVED_IDS.join(', '));
    check(sameJson(data.groups, ['campaign', 'mp', 'defense']) && new Set(ids).size === ids.length && ids.every((id) => ACHIEVEMENT_LIMITS.idPattern.test(id)),
      'groups in order, ids unique and of the stable id shape');
    check(data.achievements.every((a) => sameJson(a.platform, { steam: null, play: null })), 'every achievement has platform { steam: null, play: null }');
    check(ids.includes('defense_melee_500') && !ids.includes('defense_flawless_10'), 'defense_melee_500 replaced defense_flawless_10 (user 2026-12-07)');
    const missingText = ids.filter((id) => t(`achievement.${id}.name`) === `achievement.${id}.name` || t(`achievement.${id}.desc`) === `achievement.${id}.desc`);
    check(missingText.length === 0, 'every achievement has an i18n name and description (keys of docs/notes/c33-achievements.md)', missingText.join(', '));
    const loaded = await loadAchievements({ fresh: true });
    check(loaded.achievements.length === ACH_TOTAL, 'loadAchievements gives the cleaned data');

    // ---- facts ----
    section('Facts of a round');
    check(roundFacts(defenseRound({ net: true })).scope === 'defense' && roundFacts(netRound()).scope === 'net'
      && roundFacts(freeRound(), { mission: 'scout' }).scope === 'free' && roundFacts(freeRound()).scope === 'free',
    'scope: Defense (also over the network) / net / free ([C90] no mission scope: an old mission id is ignored)');
    const f = roundFacts(netRound({ stats: { shots: 40, hits: 30 } }));
    check(f.outcome === 'win' && f.accuracy === 0.75 && f.humans === 2 && f.stats.partsLost === 1, 'outcome, accuracy = hits / shots, humans, stats');
    const noHumans = netRound();
    delete noHumans.humans;
    check(roundFacts(noHumans).humans === 1 && roundFacts({ ...netRound(), humans: -3 }).humans === 1 && roundFacts(null).scope === 'free',
      'a result without / with a broken humans counts 1 person (never network play); garbage = an empty free round');
    check(roundsOf({ earlierRounds: [{ a: 1 }, null, { b: 2 }], c: 3 }).length === 3 && roundsOf(null).length === 0,
      'roundsOf: the earlier games (objects only) + the last one');

    // ---- kind state (retroactive) ----
    section('Kind "state" (from the profile, retroactive)');
    const p1 = fakeProfile({ owned: 20, wave: 10 });
    const s1 = syncFromProfile(EMPTY, data, p1, { now: NOW });
    check(same(s1.unlocked, ['workshop_collector', 'defense_wave_10']),
      '20 parts + wave 10 -> unlocked at once', s1.unlocked.join());
    check(s1.state.unlocked.workshop_collector === NOW, 'the unlock time is ctx.now');
    check(syncFromProfile(EMPTY, data, fakeProfile({ owned: 12 }, { owned: 12 })).unlocked.length === 0,
      'parts are counted per pilot (the best pilot): 12 + 12 -> not "20 parts"');
    check(same(syncFromProfile(EMPTY, data, fakeProfile(null, { owned: 19, wave: 25 })).unlocked,
      ['defense_wave_10', 'defense_wave_25']), 'wave 25 (second slot) (19 parts: no collector)');
    const values = profileValues(fakeProfile({ owned: 7, wave: 4 }, { owned: 12, wave: 2 }));
    check(values.partsOwned === 12 && values.bestWave === 4 && !('missionsDone' in values) && !('missionDone' in values),
      'profileValues: the best pilot per value ([C90] no missionsDone / missionDone)');
    check(syncFromProfile(s1.state, data, p1, { now: LATER }).unlocked.length === 0 && syncFromProfile(s1.state, data, p1).state.unlocked.workshop_collector === NOW,
      'a second sync unlocks nothing and keeps the first time');
    check(syncFromProfile(s1.state, data, fakeProfile()).state.unlocked.defense_wave_10 === NOW, 'a reset profile never locks them again');

    // ---- kind count ----
    section('Kind "count" (counters over rounds)');
    const w9 = play(data, EMPTY, Array.from({ length: 9 }, () => netRound()));
    check(w9.state.counters.mpWins === 9 && w9.state.counters.mpGames === 9 && w9.unlocked.includes('mp_first_win') && w9.unlocked.includes('mp_first_game')
      && !w9.unlocked.includes('mp_wins_10'), '9 network wins: first game, first win, not 10 yet');
    const w10 = applyRound(w9.state, data, netRound(), { now: NOW });
    check(w10.unlocked.includes('mp_wins_10') && !w10.unlocked.includes('mp_first_win'), 'the 10th win unlocks mp_wins_10 (and nothing twice)');
    const lost = applyRound(w10.state, data, netRound({ result: RESULT.LOSE }));
    const left = applyRound(lost.state, data, netRound({ result: RESULT.NONE }));
    check(lost.state.counters.mpGames === 11 && lost.state.counters.mpWins === 10 && left.state.counters.mpGames === 11,
      'a loss counts as a played game, a round left undecided does not');
    const k = play(data, EMPTY, [40, 40, 19].map((n) => netRound({ result: RESULT.LOSE, stats: { mechKills: n } })));
    check(k.state.counters.mpKills === 99 && !k.unlocked.includes('mp_kills_100')
      && applyRound(k.state, data, netRound({ stats: { mechKills: 1 } })).unlocked.includes('mp_kills_100'), '100 mechs in network play (99 -> 100)');
    const m = play(data, EMPTY, [defenseRound({ kills: 999, meleeKills: 499 }), defenseRound({ kills: 1, meleeKills: 1 })]);
    check(m.state.counters.monsters === 1000 && m.state.counters.meleeKills === 500 && m.unlocked.includes('defense_monsters_1000')
      && m.unlocked.includes('defense_melee_500'), '1000 monsters, 500 of them with melee weapons');
    const e = applyRound(EMPTY, data, { ...defenseRound({ kills: 300 }), earlierRounds: [defenseRound({ kills: 400 }), defenseRound({ kills: 400 })] });
    check(e.state.counters.monsters === 1100 && e.unlocked.includes('defense_monsters_1000'), 'the games before a restart (earlierRounds) count too');
    // [QA] network rounds decided before a restart / host reset (Arena.js keeps them in earlierRounds since the QA fix)
    const netEarlier = applyRound(EMPTY, data, { ...netRound(), earlierRounds: [netRound(), netRound({ result: RESULT.LOSE })] });
    check(netEarlier.state.counters.mpGames === 3 && netEarlier.state.counters.mpWins === 2,
      '[QA] network earlierRounds count (3 games, 2 wins)', JSON.stringify(netEarlier.state.counters));
    check(applyRound({ unlocked: {}, counters: { monsters: ACHIEVEMENT_LIMITS.maxCount - 1 } }, data, defenseRound({ kills: 50 })).state.counters.monsters === ACHIEVEMENT_LIMITS.maxCount,
      'a counter stops at maxCount');

    // ---- kind round ----
    section('Kind "round" (one round)');
    const got = (r, ctx) => applyRound(EMPTY, data, r, { now: NOW, ...ctx }).unlocked;
    check(got(netRound({ stats: { mechKills: 3 }, result: RESULT.LOSE })).includes('mp_triple') && !got(netRound({ stats: { mechKills: 2 } })).includes('mp_triple'),
      'mp_triple: 3 mechs in one network round (even lost), 2 are not enough');
    check(got(netRound({ stats: { partsLost: 0 } })).includes('mp_untouched') && !got(netRound({ stats: { partsLost: 1 } })).includes('mp_untouched')
      && !got(netRound({ result: RESULT.LOSE, stats: { partsLost: 0 } })).includes('mp_untouched'), 'mp_untouched: a win without a lost part');
    check(got(netRound({ stats: { shots: 30, hits: 18 } })).includes('mp_sharpshooter') && !got(netRound({ stats: { shots: 29, hits: 29 } })).includes('mp_sharpshooter')
      && !got(netRound({ stats: { shots: 40, hits: 23 } })).includes('mp_sharpshooter')
      && !got(netRound({ result: RESULT.NONE, stats: { shots: 30, hits: 30 } })).includes('mp_sharpshooter'), 'mp_sharpshooter: 60 % of at least 30 shots, a decided round');
    check(got(netRound({ mechCount: 2, humans: 2 })).includes('mp_duel_human') && !got(netRound({ mechCount: 3, humans: 2 })).includes('mp_duel_human')
      && !got(netRound({ mechCount: 2, humans: 1 })).includes('mp_duel_human'), 'mp_duel_human: 1 v 1 against a person');
    check(got(netRound({ format: 'ffa', mode: 'ffa', mechCount: 4 })).includes('mp_ffa_win') && !got(netRound({ format: 'ffa', mode: 'ffa', mechCount: 3 })).includes('mp_ffa_win')
      && !got(netRound({ format: 'teams', mechCount: 6 })).includes('mp_ffa_win'), 'mp_ffa_win: free for all with at least 4 mechs');
    check(got(netRound({ teamSize: 4, mechCount: 8 })).includes('mp_team_4v4') && !got(netRound({ teamSize: 4, mechCount: 7 })).includes('mp_team_4v4')
      && !got(netRound({ teamSize: 3, mechCount: 6 })).includes('mp_team_4v4'), 'mp_team_4v4: a 4 v 4 team round');
    check(got(freeRound({ seconds: 30, stats: { partsLost: 0 } }), { mission: 'scout' }).length === 0,
      '[C90] an old mission round (fast, untouched) unlocks nothing any more');
    check(got(defenseRound({ bossKills: 1 })).includes('defense_boss') && !got(defenseRound()).includes('defense_boss'), 'defense_boss: the last hit on a boss');
    check(got(defenseRound({ net: true, humans: 2, wave: 10 })).includes('defense_coop_10') && !got(defenseRound({ humans: 1, wave: 14 })).includes('defense_coop_10')
      && !got(defenseRound({ net: true, humans: 2, wave: 9 })).includes('defense_coop_10'), 'defense_coop_10: wave 10 with another person');

    // ---- network play only with people ----
    section('Network play counts only with another person');
    const bots = applyRound(EMPTY, data, netRound({ humans: 1, mechCount: 8, teamSize: 4, stats: { mechKills: 5, shots: 50, hits: 40, partsLost: 0 } }));
    check(bots.unlocked.length === 0 && Object.keys(bots.state.counters).length === 0, 'a network round with bots only: nothing unlocked, no counter moved');
    const botsMissing = netRound({ stats: { mechKills: 4 } });
    delete botsMissing.humans;
    check(applyRound(EMPTY, data, botsMissing).unlocked.length === 0, 'a network result without humans: nothing');
    const offline = applyRound(EMPTY, data, freeRound({ stats: { mechKills: 4, partsLost: 0, shots: 40, hits: 40 } }));
    check(offline.unlocked.length === 0 && Object.keys(offline.state.counters).length === 0, 'a free battle against bots: nothing (no network, no mission)');
    const netDef = applyRound(EMPTY, data, defenseRound({ net: true, humans: 2, wave: 10, kills: 20, meleeKills: 3 }), { now: NOW });
    check(netDef.state.counters.monsters === 20 && netDef.state.counters.meleeKills === 3 && netDef.state.counters.mpGames === undefined
      && netDef.unlocked.every((id) => !id.startsWith('mp_')), 'network Defense counts for Defense only (no network game / win)', netDef.unlocked.join());

    // ---- nothing twice / never locked ----
    section('Nothing twice, nothing locked again');
    const once = applyRound(EMPTY, data, netRound({ stats: { mechKills: 3 } }), { now: NOW });
    const twice = applyRound(once.state, data, netRound({ stats: { mechKills: 3 } }), { now: LATER });
    check(once.unlocked.includes('mp_triple') && twice.unlocked.length === 0 && twice.state.unlocked.mp_triple === NOW, 'the same round again: nothing new, the first time stays');
    const future = { unlocked: { future_thing: NOW, mp_triple: '' }, counters: { futureCounter: 5 } };
    const kept = applyRound(future, data, netRound({ result: RESULT.NONE }));
    check(kept.state.unlocked.future_thing === NOW && kept.state.unlocked.mp_triple === '' && kept.state.counters.futureCounter === 5,
      'ids / counters unknown to the data (a newer game) stay; an unknown time stays');
    check(applyRound(once.state, data, netRound({ result: RESULT.LOSE })).state.unlocked.mp_triple === NOW, 'a later bad round never locks it');
    const input = structuredClone(once.state);
    applyRound(input, data, netRound());
    syncFromProfile(input, data, p1);
    check(sameJson(input, once.state), 'the input state is never changed (a new state comes back)');
    check(sameJson(achievementSummary(twice.state, data), { unlocked: twice.unlocked.length + once.unlocked.length, total: ACH_TOTAL })
      && achievementSummary(future, data).unlocked === 1, 'achievementSummary counts only the data\'s achievements');
    const pr = progressOf(data.achievements[data.index.mp_wins_10], w9.state, null);
    const ps = progressOf(data.achievements[data.index.workshop_collector], EMPTY, profileValues(fakeProfile({ owned: 7 })));
    check(pr.current === 9 && pr.target === 10 && !pr.unlocked && ps.current === 7 && ps.target === 20
      && progressOf(data.achievements[data.index.mp_triple], once.state).at === NOW, 'progressOf: counter 9 / 10, profile value 7 / 20, unlock time');

    // ---- broken data ----
    section('Broken data');
    const none = cleanAchievements(null);
    check(none.achievements.length === 0 && none.problems.length === 1 && applyRound(EMPTY, none, netRound()).unlocked.length === 0, 'no data: nothing, one problem line');
    const broken = cleanAchievements({
      version: 1, groups: ['g', 'G!', 'g'],
      counters: { ok: { filter: { scope: 'net' }, add: 1 }, bad: { add: 'banana' }, neg: { add: -1 }, 'bad name': { add: 1 }, frac: { add: 'stats.mechKills' } },
      achievements: [
        { id: 'good_round', group: 'g', kind: 'round', filter: { scope: 'net', humans: { min: 2 } }, need: { 'stats.mechKills': { min: 1 } } },
        { id: 'good_count', group: 'g', kind: 'count', counter: 'ok', target: 2 },
        { id: 'Bad Id', group: 'g', kind: 'round', need: { scope: 'net' } },
        { id: 'no_group', group: 'x', kind: 'round', need: { scope: 'net' } },
        { id: 'no_kind', group: 'g', kind: 'magic', need: { scope: 'net' } },
        { id: 'lost_counter', group: 'g', kind: 'count', counter: 'bad', target: 1 },
        { id: 'zero_target', group: 'g', kind: 'count', counter: 'ok', target: 0 },
        { id: 'no_arg', group: 'g', kind: 'state', value: 'missionDone', target: 1 },   // [C90] a removed value -> dropped
        { id: 'bad_value', group: 'g', kind: 'state', value: 'credits', target: 1 },
        { id: 'bad_fact', group: 'g', kind: 'round', need: { banana: 1 } },
        { id: 'deep_fact', group: 'g', kind: 'round', need: { 'stats.a.b': 1 } },
        { id: 'min_max', group: 'g', kind: 'round', need: { seconds: { min: 5, max: 1 } } },
        { id: 'extra_key', group: 'g', kind: 'round', need: { seconds: { min: 1, gt: 2 } } },
        { id: 'empty_list', group: 'g', kind: 'round', need: { mode: [] } },
        { id: 'no_condition', group: 'g', kind: 'round' },
        { id: 'good_round', group: 'g', kind: 'round', need: { scope: 'free' } },
        'not an object',
      ],
    });
    check(sameJson(broken.achievements.map((a) => a.id), ['good_round', 'good_count']) && sameJson(broken.groups, ['g'])
      && sameJson(Object.keys(broken.counters), ['ok', 'frac']), 'only the valid entries / counters / groups stay', broken.achievements.map((a) => a.id).join());
    check(broken.problems.length >= 17, 'every dropped entry leaves a problem line', `${broken.problems.length} lines`);
    const br = play(broken, EMPTY, [netRound({ stats: { mechKills: 1 } }), netRound({ humans: 1, stats: { mechKills: 5 } }), netRound()]);
    check(same(br.unlocked, ['good_round', 'good_count']) && br.state.counters.ok === 3 && br.state.counters.frac === 6, 'the valid rest works');
    check(cleanAchievements({ version: 99, achievements: [] }).problems.some((p) => p.includes('newer')), 'a newer data version is reported');
    let threw = null;
    try {
      applyRound(EMPTY, data, 'garbage'); applyRound(null, data, { stats: 'x', defense: 5, result: 'win' }); applyRound(EMPTY, null, netRound());
      syncFromProfile('x', data, null); syncFromProfile(EMPTY, data, { pilots: { slots: [{ progress: { missions: 5, owned: 'x', defense: null } }] } });
      roundFacts({ stats: { shots: Infinity, hits: NaN }, humans: 1.5 });
    } catch (err) { threw = err; }
    check(!threw, 'garbage results / states / profiles never throw', String(threw ?? ''));

    // ---- saved state ----
    section('Saved state (profile.achievements)');
    const dirty = { unlocked: { ok_id: NOW, 'Bad Id': NOW, bad_time: 'yesterday', blank: '', long_time: `${NOW}${' '.repeat(50)}`, num: 5 },
      counters: { a: 3, b: 1.5, c: -1, 'bad name': 2, d: ACHIEVEMENT_LIMITS.maxCount + 1, e: '7' } };
    const clean = cleanAchievementsState(dirty);
    check(sameJson(clean, { unlocked: { ok_id: NOW, blank: '' }, counters: { a: 3 } }), 'bad ids / times / counters are dropped (never rounded)', JSON.stringify(clean));
    check(sameJson(cleanAchievementsState(clean), clean) && sameJson(cleanAchievementsState(null), EMPTY) && sameJson(cleanAchievementsState([1]), EMPTY),
      'cleaning is stable; garbage = empty');
    const oldSaved = { unlocked: { campaign_first_steps: NOW, campaign_half: '', campaign_all: NOW, campaign_untouched: NOW, campaign_fast: '', mp_triple: NOW },
      counters: { mpWins: 2 } };
    check(sameJson(cleanAchievementsState(oldSaved), { unlocked: { mp_triple: NOW }, counters: { mpWins: 2 } }),
      '[C90] saved unlocks of the removed campaign_* ids are dropped without an error, the rest stays');
    const many = { unlocked: Object.fromEntries(Array.from({ length: ACHIEVEMENT_LIMITS.maxUnlocked + 5 }, (_, i) => [`id_${i}`, ''])), counters: {} };
    check(Object.keys(cleanAchievementsState(many).unlocked).length === ACHIEVEMENT_LIMITS.maxUnlocked, 'at most maxUnlocked ids are kept');
    // [QA] merge (import / backup restore): unlocked = union with the earlier time, counters = max
    const EARLY = '2026-11-01T09:00:00.000Z';
    const mineState = { unlocked: { both_known: NOW, only_mine: NOW, mine_unknown: '', theirs_unknown: EARLY }, counters: { a: 5, b: 1 } };
    const theirState = { unlocked: { both_known: EARLY, only_theirs: EARLY, mine_unknown: EARLY, theirs_unknown: '' }, counters: { a: 2, b: 9, c: 4 } };
    const merged = mergeAchievementsState(mineState, theirState);
    check(merged.unlocked.both_known === EARLY && merged.unlocked.only_mine === NOW && merged.unlocked.only_theirs === EARLY,
      '[QA] merge: union of unlocked, the earlier time wins', JSON.stringify(merged.unlocked));
    check(merged.unlocked.mine_unknown === EARLY && merged.unlocked.theirs_unknown === EARLY, '[QA] merge: a known time beats an unknown one (\'\')');
    check(sameJson(merged.counters, { a: 5, b: 9, c: 4 }), '[QA] merge: counters = the larger value', JSON.stringify(merged.counters));
    check(sameJson(mergeAchievementsState(theirState, mineState).unlocked.both_known, EARLY)
      && sameJson(mergeAchievementsState(merged, merged), merged) && sameJson(mergeAchievementsState(mineState, null), cleanAchievementsState(mineState))
      && sameJson(mergeAchievementsState('x', theirState), cleanAchievementsState(theirState)) && mineState.counters.a === 5 && theirState.counters.a === 2,
    '[QA] merge: either order, idempotent, garbage = nothing to add, the inputs stay');

    // ---- simulation counters ----
    section('Simulation: partsLost, monsterKillsMelee');
    const load = async (p) => (await fetch(p)).json();
    const balance = await load('../data/balance.json');
    const duelArena = await load('../data/arenas/duel.json');
    const duel = new ArenaSim({ balance, arena: duelArena, match: resolveMatch(balance, 'duel', { enemies: 1 }), rules: ARENA_RULES, seed: 7 });
    const me = duel.player, foe = duel.mechs[1];
    const destroy = (mech, partId, shooter) => {
      mech.shield = 0;
      const pi = mech.def.parts.findIndex((p) => p.id === partId);
      return damageMech(duel, mech, pi, mech.partHp[pi] + 1, shooter, mech.x, mech.z, mech.x, mech.def.parts[pi].cy, mech.z);
    };
    const armId = me.def.parts.find((p) => p.role === 'arm')?.id;
    destroy(me, armId, 1);
    check(me.stats.partsLost === 1 && foe.stats.partsDestroyed === 1 && foe.stats.partsLost === 0, 'an own part shot off: partsLost 1 (the shooter: partsDestroyed 1)');
    const foeArm = foe.def.parts.find((p) => p.role === 'arm')?.id;
    destroy(foe, foeArm, 0);
    check(me.stats.partsLost === 1 && foe.stats.partsLost === 1, 'a part of the enemy: its partsLost, not mine');
    destroy(me, me.def.parts[me.def.corePart].id, -1);
    check(me.stats.partsLost === 2 && !me.alive, 'the core counts too (unknown shooter as well)');
    resetMechStats(me.stats);
    check(me.stats.partsLost === 0 && me.stats.monsterKillsMelee === 0, 'resetMechStats zeroes the new counters');

    const defenseData = await load('../data/defense.json');
    const defenseArena = await load('../data/arenas/defense.json');
    const isolated = structuredClone(defenseData);
    isolated.core.hp = 1e9;
    isolated.waves.firstBreak = 1e9;
    const db = { ...balance, defense: isolated };
    const ds = new ArenaSim({ balance: db, arena: defenseArena, match: resolveMatch(db, 'defense', { allies: 0, playerWeapons: ['fist', 'autocannon'] }),
      rules: ARENA_RULES, seed: 41 });
    const p = ds.player;
    p.x = p.prevX = 0; p.z = p.prevZ = 80; p.legYaw = p.prevLegYaw = 0; p.twist = p.prevTwist = 0;
    const fist = p.arms.find((a) => a.weapon.kind === WEAPON_KIND.melee);
    const gun = p.arms.find((a) => a.weapon.kind !== WEAPON_KIND.melee);
    check(!!fist && fist.weapon.type === 'melee' && !!gun, 'the test mech has a fist (data type melee) and a gun');
    const def = ds.world.defense;
    const ty = def.types[0];
    const near = ARENA_RULES.mech.radius + ty.radius + fist.weapon.reach / 2;
    const kill = (dz, fistTick, gunTick) => {
      const slot = spawnMonster(ds, 0, 0, 0, 80 - dz, Math.PI, -1);
      fist.firedTick = fistTick; gun.firedTick = gunTick;
      const m = ds.monsters.list[slot];
      return damageMonster(ds, slot, m.hp * 10 + 1e6, 0, m.x, 1, m.z);
    };
    const k0 = p.stats.monsterKills;
    check(kill(near, ds.tick, -1) && p.stats.monsterKills === k0 + 1 && p.stats.monsterKillsMelee === 1, 'killed in reach by a fist strike of this tick: a melee kill');
    check(kill(40, ds.tick, ds.tick) && p.stats.monsterKillsMelee === 1, 'killed 40 m away in a tick the fist swung (a shell): not melee');
    check(kill(near, ds.tick - 1, ds.tick) && p.stats.monsterKillsMelee === 1, 'killed in reach when only the gun fired this tick: not melee');
    check(p.stats.monsterKills === k0 + 3, 'every kill counts as a monster kill');

    // determinism with AI: the same seed gives the same hashes and counters
    const runDefense = () => {
      const s = new ArenaSim({ balance: { ...balance, defense: defenseData }, arena: defenseArena,
        match: resolveMatch({ ...balance, defense: defenseData }, 'defense', { allies: 3 }), rules: ARENA_RULES, seed: 'c33', createBrain, autoPlayer: true });
      for (let i = 0; i < 1800; i++) s.step(null);
      return { hash: s.stateHash(), melee: s.mechs.map((m) => m.stats.monsterKillsMelee).join(), lost: s.mechs.map((m) => m.stats.partsLost).join(),
        kills: s.mechs.reduce((n, m) => n + m.stats.monsterKills, 0) };
    };
    const ra = runDefense();
    const rb = runDefense();
    check(ra.hash === rb.hash && ra.melee === rb.melee && ra.lost === rb.lost, 'Defense AI, same seed: same hash, same melee kills / lost parts',
      `kills ${ra.kills}, melee ${ra.melee}, lost ${ra.lost}`);

    // ---- [QA] earlier network rounds: XP / credits unchanged ----
    section('Earlier rounds and rewards (QA)');
    const { catalog } = await loadLoadoutData({ fresh: true });
    const { data: pdata } = await loadProgressionData({ catalog });
    const lastNet = netRound({ stats: { kills: 2, mechKills: 1, partsDestroyed: 3, hits: 30, shots: 40 } });
    const withEarlier = { ...lastNet, earlierRounds: [netRound({ stats: { mechKills: 4 } }), netRound({ result: RESULT.LOSE })] };
    check(pdata && sameJson(roundAward(pdata, withEarlier), roundAward(pdata, lastNet)) && sameJson(roundCredits(pdata, withEarlier), roundCredits(pdata, lastNet)),
      'network earlierRounds add no XP and no credits (only the last round pays)');
    const lastDef = defenseRound({ kills: 20 });
    const defMixed = { ...lastDef, earlierRounds: [netRound(), defenseRound({ kills: 5 })] };
    check(defenseRounds(defMixed).length === 2 && defenseRounds(netRound()).length === 0
      && sameJson(roundCredits(pdata, defMixed), roundCredits(pdata, { ...lastDef, earlierRounds: [defenseRound({ kills: 5 })] })),
    'Defense rewards read only the Defense earlierRounds (a non-Defense entry is ignored)');

    // ---- profile ----
    section('Profile (profile.achievements)');
    setPilotFactions(catalog.factionIds, catalog.config.start.faction);
    loadRaw(null);
    localStorage.removeItem(BACKUP_KEY);
    check(sameJson(getAchievements(), EMPTY), 'a new profile has { unlocked: {}, counters: {} }');
    let events = 0;
    const off = onAchievementsChange(() => { events++; });
    const r1 = updateAchievements((s) => applyRound(s, data, netRound({ stats: { mechKills: 3 } }), { now: NOW }).state);
    check(events === 1 && getAchievements().unlocked.mp_triple === NOW && getAchievements().counters.mpKills === 3 && r1.unlocked.mp_triple === NOW,
      'updateAchievements takes a replacement state, saves, calls the listener');
    updateAchievements((d) => { d.counters.mpWins = 2.5; d.unlocked['Bad Id'] = NOW; });
    check(getAchievements().counters.mpWins === undefined && !('Bad Id' in getAchievements().unlocked) && events === 2, '... or a changed draft, cleaned');
    reloadProfile();
    check(getAchievements().unlocked.mp_triple === NOW && getAchievements().counters.mpKills === 3, 'achievements survive a reload');
    createPilot(0, { name: 'Ach', faction: catalog.factionIds[0] });
    resetPilot(0);
    check(getAchievements().unlocked.mp_triple === NOW, 'resetting a pilot keeps the achievements (they belong to the device)');
    loadRaw({ version: 1, achievements: { unlocked: { ok_one: NOW, 'x y': 1 }, counters: { n: -4, m: 2 } } });
    check(sameJson(getAchievements(), { unlocked: { ok_one: NOW }, counters: { m: 2 } }), 'a broken saved state is cleaned on load');
    loadRaw('{ not json');
    check(sameJson(getAchievements(), EMPTY), 'unreadable storage: empty achievements');

    // ---- transfer code (C34) ----
    section('Transfer code (C34)');
    check(PROFILE_TRANSFER.keys.includes('achievements'), "PROFILE_TRANSFER.keys has 'achievements'");
    loadRaw(null);
    createPilot(0, { name: 'Sender', faction: catalog.factionIds[0] });
    updateAchievements(() => ({ unlocked: { mp_triple: NOW, workshop_collector: '' }, counters: { mpWins: 7, monsters: 123 } }));
    const sent = getTransferData();
    check(sameJson(sent.achievements, getAchievements()), 'getTransferData carries the achievements');
    const code = await encodeTransfer(sent);
    loadRaw(null);
    createPilot(0, { name: 'Receiver', faction: catalog.factionIds[0] });
    const EARLIER = '2026-12-01T10:00:00.000Z';   // [QA] the receiver unlocked mp_triple earlier: its time stays
    updateAchievements(() => ({ unlocked: { mp_first_game: NOW, mp_triple: EARLIER }, counters: { mpGames: 1, mpWins: 9 } }));
    const dec = await decodeTransfer(code);
    check(dec.ok && sameJson(dec.data.achievements, sent.achievements), 'the code decodes with the achievements');
    const pv = previewTransferData(dec.data);
    check(pv.ok && !pv.summary.same, 'preview: valid, not the same as this device');
    let got2 = 0;
    const off2 = onAchievementsChange(() => { got2++; });
    const gotAch = () => getAchievements();
    check(applyTransferData(dec.data) && got2 >= 1 && gotAch().unlocked.mp_first_game === NOW && gotAch().unlocked.mp_triple === EARLIER
      && gotAch().unlocked.workshop_collector === '' && gotAch().counters.mpWins === 9 && gotAch().counters.mpGames === 1 && gotAch().counters.monsters === 123,
    '[QA] import: achievements merged (both sets, the earlier time, counters max), listener called', JSON.stringify(gotAch()));
    const afterImport = structuredClone(getAchievements());
    check(previewTransferData(dec.data).summary.same === true, '[QA] preview of the same code again: same (its achievements are already merged in)');
    check(restoreProfileBackup() && sameJson(getAchievements(), afterImport), '[QA] backup restore: the merged achievements stay (nothing locks again)');
    const own = getTransferData();
    check(previewTransferData(own).summary.same === true, 'preview of the own data: same (a merge adds nothing)');
    const ownPlusOld = { ...own, achievements: { unlocked: { mp_first_game: '' }, counters: { mpGames: 0 } } };
    check(previewTransferData(ownPlusOld).summary.same === true, '[QA] preview: incoming achievements already covered by this device -> same');
    off2();
    const bad = structuredClone(dec.data);
    bad.achievements.counters.mpWins = 7.5;
    check(previewTransferData(bad).error === 'invalid', 'achievements the cleaning would change -> invalid');
    off();
  } catch (err) {
    check(false, 'achievements test run', String(err?.stack ?? err));
  } finally {
    if (backup === null) localStorage.removeItem(KEY); else localStorage.setItem(KEY, backup);
    if (backupOfBackup === null) localStorage.removeItem(BACKUP_KEY); else localStorage.setItem(BACKUP_KEY, backupOfBackup);
    reloadProfile();
  }

  // ---- UI smoke (restores the profile again at the end) ----
  section('Achievements screen and toast (smoke)');
  const backup2 = localStorage.getItem(KEY);
  try {
    loadRaw(null);
    updateAchievements(() => ({ unlocked: { mp_first_win: NOW }, counters: { mpWins: 7 } }));
    const host = document.getElementById('ui-ach');
    let navigated = null;
    const screen = new AchievementsScreen(host, { navigate: (s) => { navigated = s; } });
    try {
      screen.open();
      await waitFor(() => host.querySelectorAll('.ach-item').length === ACH_TOTAL);
      const items = host.querySelectorAll('.ach-item');
      const groups = host.querySelectorAll('.ach-group');
      check(items.length === ACH_TOTAL && groups.length === 3, `3 groups, ${ACH_TOTAL} rows`);
      check([...groups].some((g) => g.querySelectorAll('.ach-item').length === 6), '[C91] the campaign group renders its 6 achievements');
      check(host.querySelectorAll('.ach-item.on').length === 1 && host.querySelectorAll('.ach-item.locked').length === ACH_TOTAL - 1,
        `one unlocked, ${ACH_TOTAL - 1} locked`);
      const prog = t('achievements.progress', { n: 7, target: 10 });
      check([...items].some((li) => li.classList.contains('locked') && li.textContent.includes(prog)), 'a locked counter shows its progress', prog);
      updateAchievements((d) => { d.unlocked.mp_triple = NOW; });
      check(host.querySelectorAll('.ach-item.on').length === 2, 'an unlock while open refreshes the list');
      host.querySelector('[data-ach="back"]').click();
      check(navigated === 'home', 'Back navigates home');
      screen.close();
      updateAchievements((d) => { d.unlocked.mp_ffa_win = NOW; });
      check(host.querySelectorAll('.ach-item.on').length === 2, 'closed: no refresh (listeners gone)');
    } finally {
      screen.dispose();
    }

    const toastHost = document.getElementById('ui-toast');
    let opened = 0;
    const toast = new AchievementToast({ host: toastHost, onOpen: () => { opened++; } });
    try {
      toast.push(['mp_first_win', 'mp_triple', 'mp_wins_10', 'workshop_collector']);
      await tick((ACHIEVEMENT_TOAST.gapSeconds * 4 + 0.3) * 1000);
      const shown = toastHost.querySelectorAll('.ach-toast').length;
      check(shown === ACHIEVEMENT_TOAST.maxVisible, `at most ${ACHIEVEMENT_TOAST.maxVisible} toasts at once, the rest wait`, `${shown}`);
      check(toastHost.querySelector('.ach-toast b')?.textContent === t('achievement.mp_first_win.name'), 'the toast names the achievement');
      toastHost.querySelector('.ach-toast').click();
      check(opened === 1, 'a click on a toast opens the screen (onOpen)');
      toast.setPaused(true);
      check(toast.root.hidden, 'paused (a match): the stack is hidden');
      toast.setPaused(false);
      const root = toast.root;
      toast.dispose();
      check(!root.isConnected && toast.timers.size === 0, 'dispose removes the stack and its timers');
    } finally {
      toast.dispose();
    }
  } catch (err) {
    check(false, 'UI smoke', String(err?.stack ?? err));
  } finally {
    if (backup2 === null) localStorage.removeItem(KEY); else localStorage.setItem(KEY, backup2);
    reloadProfile();
  }

  info(`limits: maxCount ${ACHIEVEMENT_LIMITS.maxCount}, maxUnlocked ${ACHIEVEMENT_LIMITS.maxUnlocked}`);
  log(`\n${failures === 0 ? '<span class="ok">ALL OK</span>' : `<span class="bad">${failures} FAILED</span>`}`);
}

main().catch((err) => { check(false, 'test run', String(err?.stack ?? err)); });
