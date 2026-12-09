// STEEL MEN: Crew - checks of block C15 (pilot XP, levels, parts unlocked by level), no rendering: data/progression.json
// cleans without problems against the part catalog; the level curve (level 2 at 100 XP, level 10 ~ 9 200 XP, cap 30);
// XP from model statistics (difficulty, success, first clear, a lost round keeps its XP); level gates and parts unlocked
// between two levels; broken data never throws; the simulation keeps targets apart from mech kills and counts parts by role;
// the targets mission still ends at its goal; determinism (2 runs = the same stateHash and the same XP).
// [C26] Defense rewards: XP / credits for kills and waves, x difficulty, paid when left and when the building falls,
// no C22 50 / 10, never negative, the highest-wave record, restarted games paid once each, the summary dialog.
// [C16] Pilot skills: 9 skills in 3 branches, validation (level, maxRank, requires, budget), multipliers, points, respec for
// credits, broken skill data, and a duel with pilotMods on the player mech (2 runs = same stateHash; all-1 = as before).
// Open dev/progression-test.html through the local server; results print on the page. Prints "ALL OK" at the end.
import { ArenaSim, PHASE, RESULT } from '../src/sim/ArenaSim.js';
import { resolveMatch } from '../src/sim/match.js';
import { createCommand } from '../src/sim/mech.js';
import { createHit } from '../src/sim/raycast.js';
import { SURFACE } from '../src/sim/events.js';
import { createBrain } from '../src/ai/MechBrain.js';
import { ARENA_RULES, SKILL_FORMAT } from '../src/config.js';
import { loadLoadoutData } from '../src/loadout/data.js';
import { buildSession } from '../src/loadout/missions.js';
import { PROGRESSION_DATA, PROGRESSION_ROOT_URL, PROGRESSION_LIMITS } from '../src/config/progression.js';
import {
  applyXp, cleanProgression, computeXp, difficultyMultiplier, levelFromXp, levelGate, levelGateMet, pointsForLevel,
  unlocksBetween, xpForLevel,
} from '../src/progression/progression.js';
import { loadProgressionData, resetProgressionData } from '../src/progression/data.js';
import { roundAward, roundXpStats } from '../src/progression/award.js';                 // [C15 B]
import { ROUND_RESULT, PROGRESS_LIMITS } from '../src/config/loadout.js';
import { addRoundCredits, applyMissionResult, buyPart, canBuy, recordDefenseWave } from '../src/loadout/progress.js';
import {
  DEFENSE_LINE, cleanDefenseRewards, defenseCredits, defenseGameAward, defenseRounds, defenseSummary, defenseXp, isDefenseResult,
  waveBonus,
} from '../src/progression/defense.js';   // [C26]
import { repairCost, roundCredits, settleCredits } from '../src/progression/credits.js';   // [C22]
import { awardWorthShowing, multText, xpSummaryHtml } from '../src/ui/PilotXpSummary.js';
import { pilotXpInfo, skillPercentText } from '../src/ui/PilotFormat.js';
import { compareHtml, money, partName, sectionName } from '../src/ui/HangarFormat.js';
import { compareSummaries } from '../src/loadout/loadout.js';
import { getLanguage, t } from '../src/i18n/i18n.js';
import {
  SKILL_BRANCHES, SKILL_ERROR, SKILL_LIMITS, addPoint, cleanSkillData, freePoints, pilotMods, pilotSkillState, respec, skillPercent,
  skillsByBranch, validateSkills,
} from '../src/progression/skills.js';                                                   // [C16]
import { NEUTRAL_PILOT, PILOT_MOD_KEYS, PILOT_MOD_RANGE, pilotOf, preparePilotMods } from '../src/sim/pilot.js';
import { energyDamageFactor } from '../src/sim/weapons.js';
import { mergeBalancePatch, withDefaultMechPilot, withPilotMods } from '../src/loadout/convert.js';
import { startKit } from '../src/loadout/catalog.js';
import { LOADOUT_IDS } from '../src/config/loadout.js';

const DUEL_TICKS = 3600;         // 2 min of AI vs. AI at 30 Hz
const GOAL_TICKS = 3600;
const REAL_FIRE_GOAL = 2;        // targets destroyed by real fire in the determinism run
const HASH_EVERY = 30;
const FORBIDDEN = /Math\.random|Date\.now|performance\.now|new Date\b|\bdocument\b|\bwindow\b|requestAnimationFrame|from\s+['"]three['"]|\bfetch\s*\(|localStorage|navigator\./;

const out = document.getElementById('out');
const lines = [];
let failures = 0;
const log = (s) => { lines.push(s); out.innerHTML = lines.join('\n'); };
const check = (ok, label, detail = '') => {
  if (!ok) failures++;
  log(`<span class="${ok ? 'ok' : 'bad'}">${ok ? 'OK  ' : 'FAIL'}</span> ${label}${detail ? ` - ${detail}` : ''}`);
};
const section = (title) => log(`\n<b>${title}</b>`);
const fetchJson = async (path) => (await fetch(new URL(path, PROGRESSION_ROOT_URL))).json();
const rules = ARENA_RULES;

// ---------------------------------------------------------------------------------------------------------------- pure

function dataChecks(raw, catalog) {
  section('data/progression.json');
  const { data, problems } = cleanProgression(raw, catalog);
  check(problems.length === 0, 'cleans without problems against the catalog', problems.join('; '));
  const ids = Object.keys(raw.levelUnlocks).filter((k) => !k.startsWith('_'));
  check(Object.keys(data.levelUnlocks).length === ids.length, 'every levelUnlocks entry kept', `${ids.length} parts`);
  const weaponArms = Object.keys(data.levelUnlocks).filter((id) => catalog.parts[id]?.section === 'arm' && catalog.parts[id].weapon);
  check(weaponArms.length === 0, 'proposal rule: no arm with a weapon is gated by level (weapons = missions / tier)',
    weaponArms.join(', '));
  return data;
}

function curveChecks(data) {
  section('level curve');
  const t = data.levels.thresholds;
  check(levelFromXp(data, 0).level === 1 && levelFromXp(data, 99).level === 1 && levelFromXp(data, 100).level === 2,
    'level 1 at 0 XP, level 2 at 100 XP (not at 99)');
  const l10 = xpForLevel(data, 10);
  check(l10 >= 9000 && l10 <= 9400, 'level 10 ~ 9 200 XP', `${l10} XP`);
  check(levelFromXp(data, l10).level === 10 && levelFromXp(data, l10 - 1).level === 9, 'levelFromXp matches the thresholds');
  const top = levelFromXp(data, 1e12);
  check(data.levels.maxLevel === 30 && top.level === 30 && top.maxed && top.xpForNext === 0,
    'cap: level 30, maxed, nothing for the next', `level 30 at ${xpForLevel(data, 30)} XP`);
  const mid = levelFromXp(data, 150);
  check(mid.level === 2 && mid.xpInLevel === 50 && mid.xpForNext === t[3] - t[2] && !mid.maxed,
    'xpInLevel / xpForNext inside a level', `150 XP: ${mid.xpInLevel} / ${mid.xpForNext}`);
  let mono = true;
  for (let lv = 2; lv < t.length; lv++) if (!(t[lv] > t[lv - 1])) mono = false;
  check(mono && t.length === data.levels.maxLevel + 1, 'thresholds strictly rising, one per level');
  check(levelFromXp(data, -5).level === 1 && levelFromXp(data, NaN).level === 1 && levelFromXp(data, 'x').level === 1,
    'garbage XP = level 1');
  check(pointsForLevel(1) === 0 && pointsForLevel(2) === 1 && pointsForLevel(30) === 29 && pointsForLevel(0) === 0
    && pointsForLevel(2.5) === 0, '1 level = 1 point (level - 1)');
  const steps = [2, 5, 10, 15, 20, 25, 30].map((lv) => `${lv}: ${xpForLevel(data, lv)}`).join(', ');
  log(`     total XP per level - ${steps}`);
}

function xpChecks(data) {
  section('XP of a round');
  const stats = { partsLegs: 2, partsArm: 1, partsTorso: 1, kills: 1, targetsDestroyed: 0, partsDestroyed: 4 };
  const won = computeXp(data, { stats, success: true, firstClear: true, difficulty: 'hard' });
  // each line x 1.5 rounded on its own: legs 2 x 10, arm 10, torso 15, kill 40, win 25; + firstClear 50 (not scaled) = 216
  const wonExpected = [20, 10, 15, 40, 25].reduce((a, v) => a + Math.round(v * 1.5), 0) + 50;
  const byKey = Object.fromEntries(won.lines.map((l) => [l.key, l]));
  check(won.total === wonExpected && wonExpected === 216 && byKey.partLegs.count === 2 && byKey.partLegs.xp === 30 && byKey.firstClear.xp === 50
    && byKey.win.xp === Math.round(25 * 1.5) && !byKey.target,
  'hard win + first clear: every source x 1.5 except firstClear, no line for 0 targets', `${won.total} XP`);
  check(won.lines.map((l) => l.key).join() === 'partLegs,partArm,partTorso,mechKill,win,firstClear', 'lines in summary order');
  const lost = computeXp(data, { stats, success: false, firstClear: true, difficulty: 'medium' });
  check(lost.total === 85 && !lost.lines.some((l) => l.key === 'win' || l.key === 'firstClear'),
    'lost round keeps part / kill XP, no win / first clear', `${lost.total} XP`);
  const easy = computeXp(data, { stats: { targetsDestroyed: 6 }, success: true, difficulty: 'easy' });
  check(easy.total === Math.round(18 * 0.75) + Math.round(25 * 0.75) && easy.multiplier === 0.75, 'easy x 0.75, targets 3 XP each',
    `${easy.total} XP`);
  check(difficultyMultiplier(data, null) === 1 && difficultyMultiplier(data, 'nope') === 1
    && computeXp(data, { stats, difficulty: null }).total === lost.total,
  'network / unknown difficulty = defaultDifficulty (x 1)');
  const junk = computeXp(data, { stats: { partsLegs: -3, kills: 'many', partsArm: NaN, partsTorso: 2.7 } });
  check(junk.total === 30 && computeXp(data).total === 0 && computeXp(data, { stats: null, success: 'yes' }).total === 0,
    'garbage stats = 0 (fractions floored), no throw, success only when === true', `${junk.total} XP`);
  const kill = computeXp(data, { stats: { partsTorso: 1, kills: 1 } });
  log(`     model rounds: one mech kill (torso + kill) ${kill.total} XP, hard win above ${won.total} XP, `
    + `level 2 after ${Math.ceil(100 / kill.total)} kills, level 10 after ~${Math.ceil(xpForLevel(data, 10) / (kill.total + 25))} won duels`);

  const gain = applyXp(data, 90, 30);
  check(gain.xp === 120 && gain.before.level === 1 && gain.after.level === 2 && gain.levelsGained === 1 && gain.pointsGained === 1,
    'applyXp: 90 + 30 -> level 2, +1 point');
  const big = applyXp(data, 0, xpForLevel(data, 5));
  check(big.after.level === 5 && big.levelsGained === 4 && big.pointsGained === 4, 'applyXp: several levels at once');
  const capped = applyXp(data, PROGRESSION_LIMITS.maxXp, 1000);
  check(capped.xp === PROGRESSION_LIMITS.maxXp && capped.levelsGained === 0 && applyXp(data, 'x', -50).xp === 0,
    'applyXp: capped, garbage = 0, never negative');
}

function gateChecks(data, catalog) {
  section('level gates (buying)');
  check(levelGate(data, 'Armor.legs', 'Y') === 3 && levelGate(data, 'Armor.legs', 'X') === 9 && levelGate(data, 'Armor.legs', 'Z') === 15,
    'per-faction map: Armor.legs Y 3 / X 9 / Z 15');
  check(levelGate(data, 'Armor.legs', 'W') === 15, 'map without the faction = its highest value (like tierFor)');
  check(levelGate(data, 'Recon.legs', 'W') === 8 && levelGate(data, 'Shield.arm', 'X') === 4, 'plain number for every faction');
  check(levelGate(data, 'Basic.legs', 'X') === null && levelGate(data, 'Nope.legs', 'X') === null && levelGate(data, null, 'X') === null,
    'part not listed = null (tier rule)');
  check(levelGateMet(data, 'Armor.legs', 'Y', 3) && !levelGateMet(data, 'Armor.legs', 'Y', 2) && levelGateMet(data, 'Basic.legs', 'Y', 1),
    'levelGateMet: level >= gate, no gate = true');
  const x = unlocksBetween(data, 'X', 1, 5, catalog).map((u) => u.id);
  check(x.join() === 'DrunkMissile.legs,Shield.arm,SelfRepair.torso', 'X, level 1 -> 5: own parts only, sorted by level',
    x.join(', '));
  const y = unlocksBetween(data, 'Y', 2, 3, catalog).map((u) => u.id);
  check(y.join() === 'Armor.legs', 'Y, level 2 -> 3: Armor.legs', y.join(', '));
  const none = unlocksBetween(data, 'Z', 5, 5, catalog);
  check(none.length === 0, 'no new level = nothing unlocked');
  const noCat = unlocksBetween(data, 'X', 1, 9).map((u) => u.id);
  check(noCat.includes('Armor.legs') && noCat.includes('HighSpeed.legs') && !noCat.includes('Armor.torso'),
    'without a catalog: numbers for all, maps only with the faction', `${noCat.length} parts`);
  for (const f of catalog.factionIds) {
    const all = unlocksBetween(data, f, 1, data.levels.maxLevel, catalog);
    log(`     ${f}: ${all.length} parts unlocked by level (${all.map((u) => `${u.id} ${u.level}`).join(', ')})`);
  }
}

function cleanChecks(catalog) {
  section('broken data');
  let threw = false;
  let r;
  try {
    r = [cleanProgression(null), cleanProgression('x'), cleanProgression({ xp: [], levels: 5, levelUnlocks: 7 })];
  } catch (err) { threw = err; }
  check(!threw && r.every((x) => x.problems.length > 0 && x.data.levels.maxLevel >= 1 && computeXp(x.data, { stats: { kills: 3 } }).total === 0),
    'no data / garbage: no throw, problems, neutral curve, no XP', threw ? String(threw) : '');
  const bad = cleanProgression({
    xp: { partLegs: -1, partArm: 10, partTorso: 'a', mechKill: 40, target: 3, win: 25, firstClear: 50, bogus: 5 },
    difficulty: { easy: 0, medium: 1, hard: 2 },
    defaultDifficulty: 'normal',
    levels: { base: 100, exponent: 1.4, maxLevel: 500 },
    levelUnlocks: { 'Nope.legs': 5, 'Recon.legs': 999, 'Armor.legs': { Y: 2.4, Q: 3 }, 'Flak.torso': 'x', 'Armor.torso': {} },
  }, catalog);
  const d = bad.data;
  const has = (s) => bad.problems.some((p) => p.includes(s));
  check(d.xp.partLegs === 0 && d.xp.partTorso === 0 && d.xp.partArm === 10 && has('xp.partLegs') && has('unknown xp.bogus'),
    'bad xp values -> 0 with a problem, unknown key reported');
  check(!('easy' in d.difficulty) && d.defaultDifficulty === null && difficultyMultiplier(d, 'easy') === 1
    && difficultyMultiplier(d, 'hard') === 2 && has('defaultDifficulty'), 'bad multiplier dropped, unknown default -> x 1');
  check(d.levels.maxLevel === PROGRESSION_LIMITS.maxLevelCap && has('maxLevel'), 'maxLevel clamped to the cap');
  check(!('Nope.legs' in d.levelUnlocks) && has('Nope.legs') && d.levelUnlocks['Recon.legs'] === PROGRESSION_LIMITS.maxLevelCap
    && d.levelUnlocks['Armor.legs'].Y === 2 && !('Q' in d.levelUnlocks['Armor.legs']) && has('unknown faction "Q"')
    && !('Flak.torso' in d.levelUnlocks) && !('Armor.torso' in d.levelUnlocks),
  'levelUnlocks: unknown id / faction dropped, values rounded / clamped, empty map and junk dropped', bad.problems.length + ' problems');
}

// ---------------------------------------------------------------------------------------------------------------- simulation

/** Mech 0 destroys the first living target through the projectile path (resolveHit on its critical zone) */
function killTarget(sim, hit) {
  const t = sim.targets.find((x) => x.alive);
  if (!t) return false;
  const zone = t.kind.shape.zones.findIndex((z) => z.critical);
  hit.surface = SURFACE.TARGET; hit.index = t.index; hit.zone = zone; hit.x = t.x; hit.y = 1; hit.z = t.z;
  sim.resolveHit(0, t.zoneHp[zone] + 1, sim.player.x, sim.player.z, hit, true, false);
  return true;
}

/** The targets mission as the game builds it (buildSession -> resolveMatch); extra = option overrides (tests) */
function missionSim(balance, arena, catalog, mission, seed, extra = null) {
  const session = buildSession(catalog, { mission });
  const match = resolveMatch(balance, session.arenaMode, { ...session.arenaOptions, ...extra });
  return new ArenaSim({ balance, arena, match, rules, seed });
}

/**
 * Scripted fire at the nearest living target (real projectiles) until the round is over; hashes every HASH_EVERY ticks.
 * The 'gunner' (autocannon + cannon fire without a lock) and a short goal, like dev/sim-test.js goalRun.
 */
function targetRun(balance, arena, catalog, mission, seed) {
  const sim = missionSim(balance, arena, catalog, mission, seed, { playerMech: 'gunner', goal: { kills: REAL_FIRE_GOAL } });
  const cmd = createCommand();
  const hashes = [];
  for (let i = 0; i < GOAL_TICKS && sim.phase !== PHASE.OVER; i++) {
    const p = sim.player;
    let best = null, bestD = Infinity;
    for (const t of sim.targets) {
      const dd = Math.hypot(t.x - p.x, t.z - p.z);
      if (t.alive && dd < bestD) { best = t; bestD = dd; }
    }
    if (best) cmd.aimYaw = Math.atan2(-(best.x - p.x), -(best.z - p.z));
    cmd.aimPitch = -0.05;
    cmd.fireLeft = cmd.fireRight = !!best;
    sim.step(cmd);
    if (i % HASH_EVERY === 0) hashes.push(sim.stateHash());
  }
  hashes.push(sim.stateHash());
  return { sim, hashes };
}

/** AI vs. AI duel (mech 0 driven by a brain too) for DUEL_TICKS or until the round is over */
function duelRun(balance, arena, seed) {
  const sim = new ArenaSim({
    balance, arena, match: resolveMatch(balance, 'duel', { enemies: 2, difficulty: 'hard' }), rules, seed, createBrain, autoPlayer: true,
  });
  const hashes = [];
  for (let i = 0; i < DUEL_TICKS && sim.phase !== PHASE.OVER; i++) {
    sim.step(null);
    if (i % HASH_EVERY === 0) hashes.push(sim.stateHash());
  }
  hashes.push(sim.stateHash());
  return { sim, hashes };
}

function simChecks(balance, arenas, catalog, missions, data) {
  section('simulation statistics');
  const mission = missions.find((m) => m.mode === 'targets' && m.goal.kills > 0);
  check(!!mission, 'data/missions.json has a targets mission with a kill goal', mission?.id ?? '');
  if (!mission) return;
  const goal = mission.goal.kills;
  const s = missionSim(balance, arenas.targets, catalog, mission, 3);
  const hit = createHit();
  let decidedAt = -1;
  for (let i = 0; i < goal + 2; i++) {
    killTarget(s, hit);
    if (decidedAt < 0 && s.result !== RESULT.NONE) decidedAt = i + 1;
    s.step(createCommand());
    for (const t of s.targets) t.respawnTimer = Math.min(t.respawnTimer, 0);   // respawn at once
  }
  const st = s.player.stats;
  check(s.match.goalKills === goal && decidedAt === goal && s.result === RESULT.WIN,
    `targets mission "${mission.id}": won exactly at target ${goal} (as before C15)`, `decided at target ${decidedAt}`);
  check(st.targetsDestroyed === goal && st.kills === 0 && st.partsDestroyed === 0,
    'targets go to targetsDestroyed, not to kills / partsDestroyed; a decided round keeps its score',
    `targets ${st.targetsDestroyed}, kills ${st.kills}`);
  const xp = computeXp(data, { stats: st, success: true, firstClear: true, difficulty: mission.difficulty });
  log(`     XP of "${mission.id}" (first clear): ${xp.total} (${xp.lines.map((l) => `${l.key} ${l.count} = ${l.xp}`).join(', ')})`);

  section('determinism');
  const ta = targetRun(balance, arenas.targets, catalog, mission, 21);
  const tb = targetRun(balance, arenas.targets, catalog, mission, 21);
  const tdiff = ta.hashes.length === tb.hashes.length ? ta.hashes.findIndex((h, i) => h !== tb.hashes[i]) : 0;
  const ts = ta.sim.player.stats;
  check(tdiff === -1 && ta.sim.result === RESULT.WIN && ts.targetsDestroyed === REAL_FIRE_GOAL && ts.kills === 0,
    `targets by real fire (goal ${REAL_FIRE_GOAL}): 2 runs = same hashes, won at the goal, no mech kills`,
    tdiff === -1 ? `final ${ta.hashes.at(-1).toString(16)}, ${ta.sim.tick} ticks` : `first difference at sample ${tdiff}`);

  const da = duelRun(balance, arenas.duel, 7);
  const db = duelRun(balance, arenas.duel, 7);
  const ddiff = da.hashes.length === db.hashes.length ? da.hashes.findIndex((h, i) => h !== db.hashes[i]) : 0;
  check(ddiff === -1, 'AI vs. AI duel (1 v 2): 2 runs = same stateHash',
    ddiff === -1 ? `final ${da.hashes.at(-1).toString(16)}` : `first difference at sample ${ddiff}`);
  let sumOk = true, parts = 0, kills = 0, targets = 0;
  for (const m of da.sim.mechs) {
    const q = m.stats;
    if (q.partsDestroyed !== q.partsLegs + q.partsTorso + q.partsArm) sumOk = false;
    parts += q.partsDestroyed; kills += q.kills; targets += q.targetsDestroyed;
  }
  let destroyed = 0;
  for (const m of da.sim.mechs) if (!m.alive) destroyed++;
  check(sumOk && parts > 0 && targets === 0 && kills <= destroyed,
    'duel: partsDestroyed = legs + torso + arm for every mech, kills <= wrecks, no targets',
    `parts ${parts}, kills ${kills}, wrecks ${destroyed}, result ${da.sim.result}`);
  const xa = computeXp(data, { stats: da.sim.player.stats, success: da.sim.result === RESULT.WIN, difficulty: 'hard' });
  const xb = computeXp(data, { stats: db.sim.player.stats, success: db.sim.result === RESULT.WIN, difficulty: 'hard' });
  check(xa.total === xb.total && JSON.stringify(xa.lines) === JSON.stringify(xb.lines), 'same round = same XP',
    `${xa.total} XP (${xa.lines.map((l) => `${l.key} ${l.count}`).join(', ') || 'none'})`);
}

// ---------------------------------------------------------------------------------------------------------------- phase B

/** Block C15 phase B: XP of an arena result (Arena.js roundResult), the level gate of buying, first clear, summary HTML */
function phaseBChecks(data, catalog, missions, rawData) {
  section('phase B: round award');
  // an arena result as Arena.js roundResult builds it: kills = mechs + targets (missions.js), mechKills = mechs only
  const result = {
    result: ROUND_RESULT.WIN, mode: 'duel', seconds: 60, net: false, difficulty: 'hard',
    stats: { kills: 2, mechKills: 2, targetsDestroyed: 0, partsLegs: 1, partsTorso: 2, partsArm: 0, partsDestroyed: 3 },
  };
  const s = roundXpStats(result);
  check(s.kills === 2 && s.partsTorso === 2 && roundXpStats({ stats: { kills: 7, targetsDestroyed: 6 } }).kills === 7
    && roundXpStats({ stats: { kills: 7, mechKills: 1 } }).kills === 1, 'roundXpStats: mechKills preferred, old result -> kills');
  const a = roundAward(data, result, { xp: 0, faction: 'Y', catalog });
  const exp = Math.round(10 * 1.5) + Math.round(30 * 1.5) + Math.round(80 * 1.5) + Math.round(25 * 1.5);
  check(a && a.xp.total === exp && a.xp.multiplier === 1.5 && a.gain.xp === exp && a.gain.after.level === levelFromXp(data, exp).level,
    'won hard duel: parts + kills + win x 1.5, default success = won', `${a?.xp.total} XP, level ${a?.gain.after.level}`);
  const tg = roundAward(data, { result: ROUND_RESULT.WIN, mode: 'targets', difficulty: 'medium', stats: { kills: 6, mechKills: 0, targetsDestroyed: 6 } },
    { mission: true, success: true, firstClear: true });
  check(tg.xp.total === 6 * 3 + 25 + 50 && !tg.xp.lines.some((l) => l.key === 'mechKill'),
    'targets mission (first clear): targets are not mech kills', `${tg.xp.total} XP`);
  const net = roundAward(data, { result: ROUND_RESULT.LOSE, net: true, difficulty: null, stats: { mechKills: 1, partsTorso: 1 } });
  check(net.xp.total === 55 && net.xp.multiplier === 1 && !net.xp.lines.some((l) => l.key === 'win'),
    'network game lost: default difficulty x 1, kill XP kept, no win');
  check(roundAward(data, undefined) === null && roundAward(data, null) === null && roundAward(null, result) === null,
    'no result (arena never started) / no data = no award');
  // free targets play (Battle -> Targets, no mission) is training: no XP while freeTargetsXp is false; target missions give XP
  const freeTargets = { result: ROUND_RESULT.NONE, mode: 'targets', difficulty: 'medium', stats: { kills: 40, mechKills: 0, targetsDestroyed: 40 } };
  const targetsMission = { ...freeTargets, result: ROUND_RESULT.WIN, stats: { kills: 6, mechKills: 0, targetsDestroyed: 6 } };
  check(data.freeTargetsXp === false && roundAward(data, freeTargets, { xp: 0 }) === null && !awardWorthShowing(roundAward(data, freeTargets)),
    'free targets play: no award, no summary (freeTargetsXp false)');
  const tm = roundAward(data, targetsMission, { mission: true, success: true });
  check(tm && tm.xp.total === 6 * 3 + 25, 'targets mission (mission: true): XP as before', `${tm?.xp.total} XP`);
  const allowed = roundAward({ ...data, freeTargetsXp: true }, freeTargets);
  check(allowed && allowed.xp.total === 40 * 3, 'freeTargetsXp true: free targets play gives target XP');
  const ft = (v) => cleanProgression({ ...rawData, freeTargetsXp: v }, catalog);
  check(ft(true).data.freeTargetsXp === true && ft(false).problems.length === 0 && ft(undefined).data.freeTargetsXp === false
    && ft(undefined).problems.some((p) => p.includes('freeTargetsXp')) && ft('yes').data.freeTargetsXp === false,
  'cleaning: freeTargetsXp only true when true; missing / garbage = false with a problem');
  const nearL3 = xpForLevel(data, 3) - 10;
  const up = roundAward(data, { result: ROUND_RESULT.LOSE, stats: { mechKills: 1, partsTorso: 1 } }, { xp: nearL3, faction: 'Y', catalog });
  check(up.gain.levelsGained === 1 && up.gain.pointsGained === 1 && up.gain.after.level === 3
    && up.unlocks.map((u) => u.id).join() === 'Armor.legs', 'level up 2 -> 3 (Y): +1 point, Armor.legs unlocked',
  up.unlocks.map((u) => u.id).join(', '));
  check(awardWorthShowing(up) && !awardWorthShowing(roundAward(data, { result: ROUND_RESULT.LOSE, stats: {} })) && !awardWorthShowing(null),
    'summary only when XP was gained or a level reached');
  const html = xpSummaryHtml(up, catalog);
  const armorName = partName(catalog.parts['Armor.legs']);
  check(html.includes('xp-levelup') && html.includes('pilot-xp') && html.includes(armorName)
    && html.includes(`<span>${armorName}</span><b>${sectionName('legs')}</b>`),
    'summary HTML: level-up note, XP bar, unlocked part name (texts through i18n)');
  // [C15 polish] multiplier in the number format of the language; several unlocked parts = one row each with the section
  const lang = getLanguage();
  const sep = new Intl.NumberFormat(lang).format(1.5).charAt(1);
  check(multText(1.5) === `×1${sep}5` && multText(0.75) === `×0${sep}75` && multText(1) === '×1'
    && (lang !== 'cs' || multText(1.5) === '×1,5') && (lang !== 'en' || multText(1.5) === '×1.5'),
  `difficulty multiplier formatted for the language (${lang})`, `${multText(1.5)}, ${multText(0.75)}`);
  check(sectionName('arm') !== 'loadout.section.arm' && sectionName('legs') === t('loadout.slot.legs'),
    'section names: legs / torso = slot names, arm = loadout.section.arm (humanized until the key exists)', sectionName('arm'));
  const many = roundAward(data, { result: ROUND_RESULT.LOSE, stats: {} }, { xp: 0, faction: 'X', catalog });
  many.gain = applyXp(data, 0, xpForLevel(data, 5));
  many.unlocks = unlocksBetween(data, 'X', 1, 5, catalog);
  const manyHtml = xpSummaryHtml({ ...many, xp: { ...many.xp, total: many.gain.gained } }, catalog);
  const rowsOk = many.unlocks.every((u) => manyHtml.includes(`<span>${partName(catalog.parts[u.id])}</span><b>${sectionName(catalog.parts[u.id].section)}</b>`));
  check(many.unlocks.length === 3 && rowsOk, 'several unlocked parts: one row each (name + section)',
    many.unlocks.map((u) => `${partName(catalog.parts[u.id])} – ${sectionName(catalog.parts[u.id].section)}`).join(', '));
  const info = pilotXpInfo({ xp: 150 }, data);
  const loading = pilotXpInfo({ xp: 150 }, null);
  check(info.level === 2 && info.share > 0 && info.share < 1 && loading.level === 1 && loading.share === 0,
    'pilot card: level and bar share from XP; 1 / empty while the data loads');

  section('phase B: buying by pilot level');
  const prog = { credits: 99999, tier: 1, owned: [], missions: {} };
  const gate = (level) => ({ progression: data, level });
  const c2 = canBuy(prog, catalog, 'Armor.legs', 'Y', gate(2));
  check(!c2.ok && c2.code === 'level' && c2.need.kind === 'level' && c2.need.value === 3, 'Armor.legs (Y) at level 2: code level, needs 3');
  check(canBuy(prog, catalog, 'Armor.legs', 'Y', gate(3)).ok, 'Armor.legs (Y) at level 3: can buy (tier ignored for level parts)');
  const tierPart = canBuy(prog, catalog, 'TankCannon.arm', 'X', gate(30));
  check(!tierPart.ok && tierPart.code === 'tier' && tierPart.need.kind === 'tier', 'a weapon arm keeps the tier rule even at level 30');
  check(canBuy(prog, catalog, 'Armor.legs', 'Y').ok && canBuy(prog, catalog, 'Armor.legs', 'Y').need.kind === 'tier',
    'without a gate (old callers): the tier rule for every part');
  check(canBuy({ ...prog, credits: 0 }, catalog, 'Armor.legs', 'Y', gate(5)).code === 'credits'
    && canBuy(prog, catalog, 'Armor.legs', 'X', gate(5)).code === 'level', 'credits checked after the level; per-faction level (X 9)');
  const bp = { credits: 99999, tier: 1, owned: [], missions: {} };
  const refused = buyPart(bp, catalog, 'DrunkMissile.legs', 'X', gate(2));
  const bought = buyPart(bp, catalog, 'DrunkMissile.legs', 'X', gate(3));
  check(!refused.ok && refused.code === 'level' && bought.ok && bp.owned.includes('DrunkMissile.legs'), 'buyPart follows the gate');

  section('workshop comparison (C6 fix)');
  const sum = (load, capacity = 90) => ({ hpTotal: 500, walk: 10, turn: 50, dps: 20, range: 100, capacity, load, power: 100 });
  const rowOf = (a, b) => compareSummaries(a, b).find((r) => r.key === 'margin');
  const neg = rowOf(sum(92), sum(52));     // margin -2 -> 38 (the C6 bug showed +2000 %)
  const zero = rowOf(sum(90), sum(80));    // margin 0 -> 10
  const pos = rowOf(sum(80), sum(70));     // margin 10 -> 20
  const same = rowOf(sum(92), sum(92));
  check(neg.pct === null && neg.delta === 40 && neg.better === 1 && zero.pct === null && zero.better === 1
    && pos.pct === 100 && pos.better === 1 && same.better === 0,
  'margin from a base <= 0: no percentage (pct null), the change still green / red; positive base keeps %');
  const negHtml = compareHtml([neg]);
  check(negHtml.includes('(+40)') && !negHtml.includes('%') && compareHtml([pos]).includes('(+100%)') && !compareHtml([same]).includes('<small>'),
    'compareHtml: "-2 → 38 (+40)" without %, "(+100%)" from a positive base, nothing for no change', negHtml.replace(/<[^>]+>/g, ' ').trim());

  section('phase B: first clear');
  const first = missions[0];
  const mp = { credits: 0, tier: 1, owned: [], missions: {} };
  const win = { result: ROUND_RESULT.WIN, seconds: 50, stats: { kills: first.goal.kills ?? 1, partsDestroyed: 0 } };
  const r1 = applyMissionResult(mp, first, win);
  const r2 = applyMissionResult(mp, first, win);
  const r3 = applyMissionResult({ credits: 0, tier: 1, owned: [], missions: {} }, first, { ...win, result: ROUND_RESULT.LOSE });
  check(r1.success && r1.firstClear === true && r2.success && r2.firstClear === false && r3.firstClear === false,
    'applyMissionResult: firstClear only on the first success');
}

// ---------------------------------------------------------------------------------------------------------------- C22

/** Block C22: credits of a round outside a mission (win 50 / loss 10), never negative, missions unchanged */
function creditChecks(data, rawData, missions) {
  section('C22: round credits');
  check(data.roundCredits.win === 50 && data.roundCredits.loss === 10, 'data: roundCredits win 50 / loss 10');
  const r = (result, extra = {}) => ({ result, mode: 'duel', seconds: 90, net: false, difficulty: 'medium', stats: { mechKills: 1 }, ...extra });
  const win = roundCredits(data, r(ROUND_RESULT.WIN));
  const loss = roundCredits(data, r(ROUND_RESULT.LOSE));
  check(win && win.outcome === 'win' && win.gross === 50 && win.repair === 0 && win.net === 50, 'free battle won: +50 (repair 0)');
  check(loss && loss.outcome === 'loss' && loss.net === 10, 'free battle lost: +10');
  check(roundCredits(data, r(ROUND_RESULT.NONE)) === null, 'round left before it was decided: nothing');
  check(roundCredits(data, undefined) === null && roundCredits(data, null) === null, 'no result (arena never started): nothing');
  check(roundCredits(data, r(ROUND_RESULT.NONE, { draw: true }))?.net === 10, 'a draw (result.draw) counts as a loss');
  const client = roundCredits(data, r(ROUND_RESULT.WIN, { net: true, difficulty: null, mode: 'ffa' }));
  const host = roundCredits(data, r(ROUND_RESULT.LOSE, { net: true, difficulty: null }));
  check(client?.net === 50 && host?.net === 10, 'network game (client FFA win / host team loss): 50 / 10');
  check(roundCredits(data, r(ROUND_RESULT.WIN, { mode: 'targets' })) === null
    && roundCredits(data, r(ROUND_RESULT.NONE, { mode: 'targets' })) === null, 'free targets play: nothing');
  check(roundCredits(data, r(ROUND_RESULT.WIN), { mission: true }) === null, 'a mission round: nothing here (missions.js pays its own reward)');
  // missions unchanged: the reward of the first mission is still computeReward's (no 50 / 10 added by applyMissionResult)
  const first = missions[0];
  const mp = { credits: 0, tier: 1, owned: [], missions: {} };
  const rew = applyMissionResult(mp, first, { result: ROUND_RESULT.WIN, seconds: 50, stats: { kills: first.goal.kills ?? 1 } });
  check(rew.success && mp.credits === rew.gross && typeof rew.outcome !== 'string',   // outcome = cleaned mission result (object), never the C22 'win' / 'loss'
    'missions keep computeReward (credits = gross of the mission reward)', `${rew.gross} credits`);
  // never negative: repairs above the gross end at 0
  const s1 = settleCredits(50, 80), s2 = settleCredits(10, 3), s3 = settleCredits(-5, NaN);
  check(s1.net === 0 && s1.repair === 80 && s2.net === 7 && s3.net === 0 && s3.gross === 0 && repairCost(data, r(ROUND_RESULT.WIN)) === 0,
    'gross - repair = net, never below 0; repairCost 0 for now');
  // adding to the pilot's progress: capped, never taking credits away
  const p = { credits: 100 };
  const add = addRoundCredits(p, 50);
  const capped = { credits: PROGRESS_LIMITS.maxCredits - 5 };
  const addCap = addRoundCredits(capped, 50);
  check(add.added === 50 && p.credits === 150 && addCap.added === 5 && capped.credits === PROGRESS_LIMITS.maxCredits
    && addRoundCredits(p, -40).added === 0 && addRoundCredits(p, NaN).added === 0 && p.credits === 150,
  'addRoundCredits: adds, capped at maxCredits, negative / garbage = nothing');
  // cleaning: broken / missing = 0 credits with a problem
  const cr = (v) => cleanProgression({ ...rawData, roundCredits: v });
  const bad = cr({ win: -3, loss: 'x' });
  check(bad.data.roundCredits.win === 0 && bad.data.roundCredits.loss === 0 && bad.problems.some((q) => q.includes('roundCredits.win'))
    && cr(undefined).data.roundCredits.win === 0 && cr(undefined).problems.some((q) => q.includes('roundCredits'))
    && cr({ win: 50.4, loss: 1e12 }).data.roundCredits.win === 50 && cr({ win: 1, loss: 1e12 }).data.roundCredits.loss === PROGRESS_LIMITS.maxCredits,
  'cleaning: invalid -> 0 + problem, rounded, capped');
  // the summary shows the credits next to the XP; a round with credits but no XP still has something to show
  const award = roundAward(data, r(ROUND_RESULT.LOSE, { stats: {} }));
  const html = xpSummaryHtml(award, null, loss);
  check(html.includes('xp-credits') && html.includes('+10') && html.includes(t('roundCredits.loss')) && !awardWorthShowing(award),
    'summary: credits row (+10, loss) above the XP; shown even with 0 XP (MainMenu checks credits)');
  check(xpSummaryHtml(null, null, win).includes('+50') && xpSummaryHtml(null, null, null) === '', 'summary with credits only / nothing');
}

// ---------------------------------------------------------------------------------------------------------------- C26

/**
 * Block C26: Defense rewards - XP / credits per kill (the result's monster XP / credits) and per cleared wave
 * (data/defense.json rewards), x difficulty for XP, paid when left and when the building falls, never the C22 50 / 10,
 * never negative; the highest-wave record; several games of one visit (restarts) paid once each.
 */
function defenseChecks(data, rawDefense) {
  section('C26: Defense rewards');
  const rw = cleanDefenseRewards(rawDefense.rewards);
  check(rw.waveXp > 0 && rw.waveCredits > 0 && rw.waveXpPerWave >= 0 && rw.waveCreditsPerWave >= 0
    && rw.waveXp === rawDefense.rewards.waveXp && rw.waveCredits === rawDefense.rewards.waveCredits,
  'data/defense.json rewards clean (wave XP / credits > 0)', JSON.stringify(rw));
  const types = rawDefense.monsters;
  const thrall = types.thrall, brute = types.brute;
  // the result as Arena.js builds it (own kills: 4 thralls + 1 brute of tier 1, reward 1)
  const kills = { monsterXp: 4 * thrall.xp + brute.xp, monsterCredits: 4 * thrall.credits + brute.credits };
  const res = (result, def = {}, extra = {}) => ({
    result, mode: 'defense', seconds: 300, net: false, difficulty: 'medium', stats: { mechKills: 0, kills: 0 },
    defense: { wave: 4, wavesCleared: 3, kills: 5, bossKills: 0, killsByType: { thrall: 4, brute: 1 }, ...kills,
      damage: 900, deaths: 1, rewards: rawDefense.rewards, ...def }, ...extra,
  });
  const waveSum = (base, per, n) => base * n + (per * n * (n - 1)) / 2;
  const bonusXp = waveSum(rw.waveXp, rw.waveXpPerWave, 3), bonusCr = waveSum(rw.waveCredits, rw.waveCreditsPerWave, 3);
  check(waveBonus(rawDefense.rewards, 3).xp === bonusXp && waveBonus(rawDefense.rewards, 3).credits === bonusCr
    && waveBonus(rawDefense.rewards, 0).xp === 0 && waveBonus(rawDefense.rewards, -2).credits === 0,
  'wave bonus: sum of base + perWave x (w - 1) over the cleared waves', `3 waves: ${bonusXp} XP, ${bonusCr} credits`);
  const fell = res(ROUND_RESULT.LOSE);
  const x = defenseXp(data, fell);
  const killLine = x.lines.find((l) => l.key === DEFENSE_LINE.kill), waveLine = x.lines.find((l) => l.key === DEFENSE_LINE.wave);
  check(killLine?.xp === Math.round(kills.monsterXp) && killLine.count === 5 && waveLine?.xp === Math.round(bonusXp) && waveLine.count === 3
    && x.total === killLine.xp + waveLine.xp && x.multiplier === 1,
  'XP: own kills (monster XP) + cleared waves, medium x1', `${x.total} XP`);
  const hard = defenseXp(data, res(ROUND_RESULT.LOSE, {}, { difficulty: 'hard', net: true }));
  check(hard.multiplier === data.difficulty.hard && hard.total === Math.round(kills.monsterXp * data.difficulty.hard) + Math.round(bonusXp * data.difficulty.hard),
    'XP x the difficulty multiplier (network Defense passes the lobby difficulty: hard x1.5)', `${hard.total} XP`);
  const award = roundAward(data, fell);
  check(award && award.xp.total === x.total && !award.xp.lines.some((l) => l.key === 'win' || l.key === 'mechKill'),
    'roundAward of a Defense result = the Defense XP (no win / mech kill XP)');
  // credits: kills + waves, outcome 'defense'; never the C22 win / loss credits
  const cr = roundCredits(data, fell);
  check(cr && cr.outcome === 'defense' && cr.gross === Math.round(kills.monsterCredits) + Math.round(bonusCr) && cr.repair === 0 && cr.net === cr.gross
    && cr.lines.length === 2, 'credits: own kills + cleared waves (outcome defense, repair 0)', `${cr?.net} credits`);
  const nothing = res(ROUND_RESULT.LOSE, { kills: 0, killsByType: {}, monsterXp: 0, monsterCredits: 0, wave: 1, wavesCleared: 0 });
  const won = roundCredits(data, { ...nothing, result: ROUND_RESULT.WIN });
  check(roundCredits(data, nothing)?.net === 0 && won?.net === 0 && won.outcome === 'defense'
    && roundAward(data, nothing).xp.total === 0, 'no C22 50 / 10 in Defense: a game without kills / waves pays 0 (lost or "won")');
  // paid when left (round not decided) and when the building falls - the same numbers
  const left = res(ROUND_RESULT.NONE);
  check(roundCredits(data, left)?.net === cr.net && roundAward(data, left)?.xp.total === x.total,
    'paid when the pilot leaves (undecided) exactly as when the building falls', `${cr.net} credits, ${x.total} XP`);
  check(roundCredits(data, left, { mission: true }) === null, 'a mission flag still pays nothing here');
  // never negative / garbage
  const junk = res(ROUND_RESULT.LOSE, { monsterXp: -50, monsterCredits: NaN, kills: -3, wavesCleared: -2, wave: 'x', killsByType: { '<b>': 3, ok: -1 }, rewards: { waveXp: -5, waveCredits: 'x' } });
  const jx = defenseXp(data, junk), jc = defenseCredits(data, junk), js = defenseSummary(junk);
  check(jx.total === 0 && jc.net === 0 && jc.gross === 0 && js.kills === 0 && js.wave === 0 && Object.keys(js.killsByType).length === 0,
    'garbage numbers -> 0, never negative, bad type ids dropped');
  check(defenseSummary(res(ROUND_RESULT.LOSE, { wave: 2, wavesCleared: 9 })).wavesCleared === 2 && !isDefenseResult({ result: 1 })
    && isDefenseResult(fell), 'waves cleared never above the wave reached; results without a defense part are not Defense');
  // the record
  const p = { credits: 0 };
  const r1 = recordDefenseWave(p, 5), r2 = recordDefenseWave(p, 3), r3 = recordDefenseWave(p, 7.8), r4 = recordDefenseWave(p, NaN);
  check(r1.isRecord && r1.best === 5 && r1.previous === 0 && !r2.isRecord && r2.best === 5 && r3.isRecord && r3.best === 7 && r3.previous === 5
    && !r4.isRecord && p.defense.bestWave === 7 && !recordDefenseWave({ credits: 0 }, 0).isRecord,
  'record: the highest wave stays, "Nový rekord!" only when beaten (wave 0 / garbage never)', `best ${p.defense.bestWave}`);
  // several games of one visit (a restart after the building fell): each paid once, the record from the best one
  const second = res(ROUND_RESULT.LOSE, { wave: 6, wavesCleared: 5 });
  const visit = { ...second, earlierRounds: [fell] };
  const got = defenseGameAward(data, visit, { xp: 0, faction: null, catalog: null });
  const expectXp = x.total + defenseXp(data, second).total;
  const expectCr = cr.net + defenseCredits(data, second).net;
  check(got && got.games === 2 && got.award.xp.total === expectXp && got.credits.net === expectCr && got.summary.wave === 6
    && got.summary.kills === 10 && got.summary.killsByType.thrall === 8 && got.award.gain.xp === expectXp,
  'restarted games: every game paid once (XP / credits added up), summary wave = the best', `${expectXp} XP, ${expectCr} credits`);
  check(defenseGameAward(data, { result: 1, mode: 'duel' }) === null && defenseRounds({ result: 1 }).length === 0, 'not Defense: no Defense award');
  // the summary dialog: Defense block (wave, record, kills by type) + credit lines
  const html = xpSummaryHtml(got.award, null, got.credits, { summary: got.summary, record: { best: 6, previous: 5, isRecord: true }, games: 2 });
  check(html.includes('xp-defense') && html.includes(t('defense.summary.newRecord')) && html.includes(t('roundCredits.defenseKill'))
    && html.includes(t('xp.line.defenseWave')) && !html.includes(t('roundCredits.loss')),
  'summary: Defense block with the new record, kill / wave lines, no win / loss credits');
}

// ---------------------------------------------------------------------------------------------------------------- C16 skills

/** A synthetic skill entry (cleaned shape) for rule checks that the file does not exercise (requires) */
const synthSkill = (id, branch, mod, requires = [], maxRank = 3, perRank = 0.01) => ({ id, branch, maxRank, requires, effect: { mod, perRank } });

/** AI vs. AI duel with the player's own loadout (crew_player, buildSession) and optional pilotMods on it */
function pilotDuelRun(balance, arena, catalog, mods, seed, ticks = DUEL_TICKS) {
  const kit = startKit(catalog, catalog.config.start.faction);
  const session = buildSession(catalog, { loadout: kit.loadout, setup: { mode: 'duel', enemies: 2, difficulty: 'hard' } });
  const patched = mergeBalancePatch(balance, withPilotMods(session.arenaOptions.balancePatch, LOADOUT_IDS.playerMech, mods));
  const sim = new ArenaSim({
    balance: patched, arena, match: resolveMatch(patched, session.arenaMode, session.arenaOptions), rules, seed, createBrain, autoPlayer: true,
  });
  const hashes = [];
  for (let i = 0; i < ticks && sim.phase !== PHASE.OVER; i++) {
    sim.step(null);
    if (i % HASH_EVERY === 0) hashes.push(sim.stateHash());
  }
  hashes.push(sim.stateHash());
  return { sim, hashes, patched };
}

const sameHashes = (a, b) => (a.length === b.length ? a.findIndex((h, i) => h !== b[i]) : 0);

/** Block C16: data/progression.json skills, validation, multipliers, points, respec, the simulation with pilotMods */
function skillChecks(data, raw, catalog, balance, arenas) {
  section('C16: skill data');
  const byBranch = skillsByBranch(data);
  check(data.skills.length === 9 && SKILL_BRANCHES.every((b) => byBranch[b].length === 3), '9 skills, 3 per branch (power / defense / speed)',
    SKILL_BRANCHES.map((b) => `${b}: ${byBranch[b].map((s) => s.id).join(', ')}`).join('; '));
  check(data.respecCost === 1000 && raw.respecCost === 1000, 'respecCost 1000 credits');
  const perRankOk = data.skills.every((s) => s.maxRank === 10 && s.requires.length === 0
    && s.effect.perRank === (s.id === 'lockTime' ? 0.01 : 0.005) && PILOT_MOD_KEYS.includes(s.effect.mod));
  check(perRankOk, 'every skill: maxRank 10, no requires, +0.5 % per point (lock 1 %), a known simulation key');
  check(new Set(data.skills.map((s) => s.effect.mod)).size === PILOT_MOD_KEYS.length,
    'every simulation key (src/sim/pilot.js PILOT_MOD_KEYS) has exactly one skill');

  section('C16: validateSkills');
  const v1 = validateSkills(data, 1, { damage: 3 });
  check(v1.points === 0 && v1.spent === 0 && Object.keys(v1.skills).length === 0 && v1.changed, 'level 1: no point, a stored point dropped');
  const v11 = validateSkills(data, 11, { damage: 8, fireRate: 5, walkSpeed: 2 });
  check(v11.points === 10 && v11.spent === 10 && v11.skills.damage === 8 && v11.skills.fireRate === 2 && !('walkSpeed' in v11.skills) && v11.changed,
    'level 11 = 10 points: an overspent pilot is cut in data order', JSON.stringify(v11.skills));
  const vMax = validateSkills(data, 30, { damage: 15, bogus: 3, shield: 'x', partHp: -2, cooling: 2.7 });
  check(vMax.skills.damage === 10 && !('bogus' in vMax.skills) && !('shield' in vMax.skills) && !('partHp' in vMax.skills)
    && vMax.skills.cooling === 2 && vMax.changed, 'rank cut to maxRank, unknown id / garbage dropped, fractions floored', JSON.stringify(vMax.skills));
  const vOk = validateSkills(data, 6, { lockTime: 2, legsTurn: 3 });
  check(!vOk.changed && vOk.free === 0 && vOk.spent === 5, 'a valid pilot stays unchanged (changed = false)');
  check(validateSkills(data, 'x', null).points === 0 && validateSkills(null, 5, { damage: 1 }).spent === 0, 'garbage level / data: no throw, nothing');
  const tree = { ...data, skills: [synthSkill('a', 'power', 'damage'), synthSkill('b', 'power', 'fireRate', ['a']), synthSkill('c', 'speed', 'walkSpeed', ['b'])] };
  const vt = validateSkills(tree, 30, { b: 2, c: 1 });
  check(Object.keys(vt.skills).length === 0, 'requires (synthetic tree): skills without their required skill are dropped, in a chain');
  check(validateSkills(tree, 30, { a: 1, b: 2, c: 1 }).spent === 4, 'requires met: every point kept');
  // dependant first in data order: the budget keeps b and cuts a, then b (whose requirement is gone) is dropped too
  const tree2 = { ...data, skills: [synthSkill('b', 'power', 'fireRate', ['a']), synthSkill('a', 'power', 'damage')] };
  const vt2 = validateSkills(tree2, 2, { a: 1, b: 1 });
  check(Object.keys(vt2.skills).length === 0 && vt2.free === 1, 'budget cut that empties a required skill drops its dependants too', JSON.stringify(vt2.skills));

  section('C16: pilotMods');
  const m1 = pilotMods(data, { damage: 5, walkSpeed: 2 });
  check(JSON.stringify(m1) === JSON.stringify({ damage: 1.025, walkSpeed: 1.01 }), '{ damage 5, walkSpeed 2 } -> damage 1.025, walkSpeed 1.01', JSON.stringify(m1));
  check(pilotMods(data, { lockTime: 10 }).lockTime === 1.1, 'lockTime 10 points -> x 1.1 (1 % per point)');
  check(Object.keys(pilotMods(data, {})).length === 0 && Object.keys(pilotMods(data, null)).length === 0, 'no skills -> no multipliers ({})');
  check(pilotMods(data, { damage: 50 }).damage === 1.05, 'pilotMods cuts ranks to maxRank too');
  const st = pilotSkillState(data, { xp: xpForLevel(data, 11), skills: { partHp: 4, shield: 20 } });
  check(st.level === 11 && st.skills.partHp === 4 && st.skills.shield === 6 && st.mods.partHp === 1.02 && st.mods.shield === 1.03,
    'pilotSkillState: level from XP, validated skills, their multipliers', JSON.stringify(st));
  check(pilotSkillState(data, null).level === 1 && Object.keys(pilotSkillState(null, { xp: 999 }).mods).length === 0, 'pilotSkillState without a pilot / data = neutral');
  check(skillPercent(data.skills[0], 5) === 2.5 && skillPercent(data.skills.find((s) => s.id === 'lockTime'), 3) === 3, 'skillPercent: 5 x 0.5 % = 2.5, 3 x 1 % = 3');
  // [C16 review] one rounding rule in the config (SKILL_FORMAT) for the multipliers and the shown percent
  const third = { effect: { perRank: 1 / 3 } };
  const pSep = new Intl.NumberFormat(getLanguage()).format(1.5).charAt(1);
  check(SKILL_FORMAT.percentDecimals === 1 && SKILL_FORMAT.modScale === 1e6 && skillPercent(third, 1) === 33.3
    && skillPercentText(2.5) === t('skill.percent', { n: `2${pSep}5` }) && skillPercentText(33.3) === t('skill.percent', { n: `33${pSep}3` }),
  'SKILL_FORMAT (config): skillPercent rounds to percentDecimals and the UI shows the same decimals in the language format',
    `${skillPercent(third, 1)} -> ${skillPercentText(skillPercent(third, 1))}`);
  // [C16 QA] credits never wrap inside a button ("1 000" with a no-break space); the repeat reward share "×0,5" per language
  check(money(1000) === '1 000' && money(1234567) === '1 234 567' && money(999) === '999' && money(-2500) === '-2 500'
    && multText(0.5) === `×0${pSep}5`,
  'money(): no-break space between digit groups; multText(0.5) in the language format', `${JSON.stringify(money(1234567))}, ${multText(0.5)}`);

  section('C16: points and respec');
  check(freePoints(data, 11, { damage: 4 }) === 6 && freePoints(data, 1, {}) === 0, 'freePoints = level - 1 - spent');
  const a1 = addPoint(data, 3, {}, 'damage');
  check(a1.ok && a1.skills.damage === 1 && a1.code === null, 'addPoint: +1 into a free skill');
  check(addPoint(data, 3, {}, 'bogus').code === SKILL_ERROR.UNKNOWN, 'addPoint: unknown skill refused (unknown)');
  check(addPoint(data, 30, { damage: 10 }, 'damage').code === SKILL_ERROR.MAX_RANK, 'addPoint: a full skill refused (maxRank)');
  check(addPoint(data, 3, { damage: 2 }, 'shield').code === SKILL_ERROR.POINTS, 'addPoint: no free point refused (points)');
  check(addPoint(tree, 30, {}, 'b').code === SKILL_ERROR.REQUIRES, 'addPoint: required skill without a point refused (requires)');
  const r0 = respec(data, { skills: {}, credits: 5000 });
  check(!r0.ok && r0.code === SKILL_ERROR.EMPTY && r0.credits === 5000, 'respec with nothing spent refused (empty), credits kept');
  const rPoor = respec(data, { skills: { damage: 3 }, credits: 999 });
  check(!rPoor.ok && rPoor.code === SKILL_ERROR.CREDITS && rPoor.credits === 999 && rPoor.skills.damage === 3, 'respec with 999 credits refused (credits), nothing lost');
  const rOk = respec(data, { skills: { damage: 3, walkSpeed: 1 }, credits: 2500 });
  check(rOk.ok && rOk.credits === 1500 && rOk.cost === 1000 && Object.keys(rOk.skills).length === 0, 'respec: every point back, credits - 1000');

  section('C16: broken skill data');
  const probs = [];
  const bad = cleanSkillData([
    { id: 'damage', branch: 'power', maxRank: 10, effect: { mod: 'damage', perRank: 0.005 } },
    { id: 'damage', branch: 'power', maxRank: 10, effect: { mod: 'damage', perRank: 0.005 } },
    { id: 'x', branch: 'magic', maxRank: 3, effect: { mod: 'damage', perRank: 0.01 } },
    { id: 'y', branch: 'speed', maxRank: 3, effect: { mod: 'teleport', perRank: 0.01 } },
    { id: 'z', branch: 'speed', maxRank: SKILL_LIMITS.maxRank + 5, requires: ['nope'], effect: { mod: 'walkSpeed', perRank: 0.5 } },
    'junk', null,
  ], -5, probs);
  const z = bad.skills.find((s) => s.id === 'z');
  check(bad.skills.length === 2 && z && z.maxRank === SKILL_LIMITS.maxRank && z.effect.perRank === SKILL_LIMITS.maxPerRank
    && z.requires.length === 0 && bad.respecCost === 1000 && probs.length >= 7,
  'duplicate / unknown branch / unknown mod / junk dropped, ranks and perRank clamped, unknown requires dropped, bad respecCost -> 1000',
  `${probs.length} problems`);
  const none = [];
  const empty = cleanSkillData(undefined, 1000, none);
  check(empty.skills.length === 0 && none.some((p) => p.includes('skills missing')), 'missing skills -> [] with a problem');
  check(Object.isFrozen(data.skills) && Object.isFrozen(data.skills[0]), 'cleaned skills are frozen');

  section('C16: simulation with pilotMods');
  check(preparePilotMods(undefined) === NEUTRAL_PILOT && preparePilotMods({ damage: 1, walkSpeed: 'x' }) === NEUTRAL_PILOT,
    'no / neutral / garbage pilotMods -> NEUTRAL_PILOT (all 1)');
  const clamp = preparePilotMods({ damage: 9, shield: 0.01 });
  check(clamp.damage === PILOT_MOD_RANGE.max && clamp.shield === PILOT_MOD_RANGE.min && clamp.walkSpeed === 1, 'out-of-range multipliers clamped');
  const patch = { mechs: { a: { parts: {}, weapons: [] } }, weapons: {} };
  check(withPilotMods(patch, 'a', {}) === patch && withPilotMods(patch, 'b', { damage: 1.1 }) === patch && withPilotMods(null, 'a', { damage: 1.1 }) === null,
    'withPilotMods: no mods / unknown mech -> the same patch');
  const wp = withPilotMods(patch, 'a', { damage: 1.1 });
  check(wp !== patch && wp.mechs.a.pilotMods.damage === 1.1 && patch.mechs.a.pilotMods === undefined, 'withPilotMods copies, the input patch is untouched');

  const mods = pilotMods(data, { damage: 10, partHp: 5, walkSpeed: 5 });
  const pa = pilotDuelRun(balance, arenas.duel, catalog, mods, 11);
  const pb = pilotDuelRun(balance, arenas.duel, catalog, mods, 11);
  const pd = sameHashes(pa.hashes, pb.hashes);
  check(pd === -1, 'duel with pilotMods on the player mech: 2 runs = same stateHash',
    pd === -1 ? `final ${pa.hashes.at(-1).toString(16)}, ${pa.sim.tick} ticks` : `first difference at sample ${pd}`);
  const plain = pilotDuelRun(balance, arenas.duel, catalog, null, 11);
  check(sameHashes(pa.hashes, plain.hashes) !== -1, 'pilotMods change the match (hashes differ from the run without them)');
  const neutral = pilotDuelRun(balance, arenas.duel, catalog, { damage: 1, walkSpeed: 1 }, 11);
  check(sameHashes(neutral.hashes, plain.hashes) === -1, 'a mech without (or with all-1) pilotMods plays exactly as before: same stateHash');
  const defP = pa.sim.mechs[0].def;
  const defN = plain.sim.mechs[0].def;
  const hpOk = defP.parts.every((p, i) => Math.abs(p.hp - defN.parts[i].hp * 1.025) < 1e-9);
  check(defP.pilot.damage === 1.05 && defP.pilot.partHp === 1.025 && defP.pilot.walkSpeed === 1.025 && defN.pilot === NEUTRAL_PILOT,
    'player def.pilot = the multipliers, bots / no bonus = NEUTRAL_PILOT', JSON.stringify(defP.pilot));
  check(hpOk && Math.abs(defP.walkSpeed - defN.walkSpeed * 1.025) < 1e-9 && defP.twistRate === defN.twistRate,
    'part HP and walk speed x the multiplier, untouched keys unchanged');
  check(pa.sim.mechs.slice(1).every((m) => m.def.pilot === NEUTRAL_PILOT), 'enemy bots get no pilot bonus');
  const wOk = Object.keys(plain.sim.world.weapons).every((id) => pa.sim.world.weapons[id].damage === plain.sim.world.weapons[id].damage);
  check(wOk && pa.patched.weapons && JSON.stringify(pa.patched.weapons) === JSON.stringify(plain.patched.weapons),
    'shared weapon records unchanged (the bonus lives on the mech, not on w_<Set>)');

  // [C16 coordinator] fireRate speeds up cadence / reloads only: melee / laser damage take the energy part of fireRateFactor
  section('C16: fireRate = cadence only');
  const rateMods = pilotMods(data, { fireRate: 10 });
  const fr = pilotDuelRun(balance, arenas.duel, catalog, rateMods, 13, 1);
  const fr0 = pilotDuelRun(balance, arenas.duel, catalog, null, 13, 1);
  const pr = fr.sim.mechs[0], pr0 = fr0.sim.mechs[0];
  const close = (a, b) => Math.abs(a - b) < 1e-12;
  check(rateMods.fireRate === 1.05 && close(pr.fireRateFactor, pr0.fireRateFactor * 1.05),
    'fireRateFactor (cooldowns, reloads) = energy x 1.05', `${pr.fireRateFactor} vs ${pr0.fireRateFactor}`);
  check(close(energyDamageFactor(pr, pilotOf(pr)), pr0.fireRateFactor) && energyDamageFactor(pr0, pilotOf(pr0)) === pr0.fireRateFactor,
    'melee / laser damage factor = the energy only (the pilot fireRate divided out; x 1 exact without a bonus)');
  const fake = { fireRateFactor: 1.3 * 1.05 };
  check(close(energyDamageFactor(fake, { fireRate: 1.05 }), 1.3) && energyDamageFactor({ fireRateFactor: 1.3 }, NEUTRAL_PILOT) === 1.3,
    'energyDamageFactor: weapons energy 1.3 + pilot fireRate 1.05 -> damage x 1.3');

  // [C16 coordinator] the data's default mech (no workshop loadout) gets the bonus through a copy, bots keep the default
  section('C16: default mech with the pilot bonus');
  const dMods = pilotMods(data, { walkSpeed: 6, damage: 2 });
  const baseMatch = resolveMatch(balance, 'duel', { enemies: 2, difficulty: 'hard' });
  const defId = baseMatch.mechs[0].mech;
  const dm = withDefaultMechPilot(balance, baseMatch, LOADOUT_IDS.playerMech, dMods);
  const { pilotMods: cMods, ...cRest } = dm.balance.mechs[LOADOUT_IDS.playerMech] ?? {};
  check(defId !== LOADOUT_IDS.playerMech && dm.match.mechs[0].mech === LOADOUT_IDS.playerMech && dm.match.playerMech === LOADOUT_IDS.playerMech
    && JSON.stringify(cRest) === JSON.stringify(balance.mechs[defId]) && cMods?.walkSpeed === 1.03
    && dm.match.mechs.slice(1).every((e, i) => e.mech === baseMatch.mechs[i + 1].mech) && !balance.mechs[LOADOUT_IDS.playerMech]
    && baseMatch.mechs[0].mech === defId,
  'the player plays a copy of the default mech with pilotMods; enemies, the base balance and the input match unchanged', `${defId} -> ${LOADOUT_IDS.playerMech}`);
  const same = withDefaultMechPilot(balance, baseMatch, LOADOUT_IDS.playerMech, {});
  check(same.balance === balance && same.match === baseMatch, 'no mods -> the same balance and match (default mech as before)');
  const withLoadout = { ...balance, mechs: { ...balance.mechs, [LOADOUT_IDS.playerMech]: balance.mechs[defId] } };
  const kept = withDefaultMechPilot(withLoadout, baseMatch, LOADOUT_IDS.playerMech, dMods);
  check(kept.balance === withLoadout && kept.match === baseMatch, 'a balance that already has the player mech id (a workshop loadout) is left alone');
  const ds = new ArenaSim({ balance: dm.balance, arena: arenas.duel, match: dm.match, rules, seed: 5, createBrain, autoPlayer: true });
  const d0 = new ArenaSim({ balance, arena: arenas.duel, match: baseMatch, rules, seed: 5, createBrain, autoPlayer: true });
  check(ds.mechs[0].def.pilot.walkSpeed === 1.03 && ds.mechs[0].def.pilot.damage === 1.01 && close(ds.mechs[0].def.walkSpeed, d0.mechs[0].def.walkSpeed * 1.03)
    && ds.mechs.slice(1).every((m) => m.def.pilot === NEUTRAL_PILOT) && d0.mechs[0].def.pilot === NEUTRAL_PILOT,
  'simulation: the default-mech player has def.pilot, walk speed x 1.03; the bots (same default mech) none');
}

// ---------------------------------------------------------------------------------------------------------------- main

async function main() {
  const raw = await fetchJson(PROGRESSION_DATA.file);
  const { catalog, missions, balance } = await loadLoadoutData();
  const arenas = { targets: await fetchJson('data/arenas/targets.json'), duel: await fetchJson('data/arenas/duel.json') };

  const data = dataChecks(raw, catalog);
  resetProgressionData();
  const loaded = await loadProgressionData({ catalog });
  check(loaded.problems.length === 0 && JSON.stringify(loaded.data) === JSON.stringify(data), 'loadProgressionData = cleanProgression of the file');
  curveChecks(data);
  xpChecks(data);
  gateChecks(data, catalog);
  cleanChecks(catalog);
  simChecks(balance, arenas, catalog, missions, data);
  phaseBChecks(data, catalog, missions, raw);
  creditChecks(data, raw, missions);
  defenseChecks(data, await fetchJson('data/defense.json'));   // [C26]
  skillChecks(data, raw, catalog, balance, arenas);            // [C16]
  const all = await loadLoadoutData();
  check(all.progression && JSON.stringify(all.progression) === JSON.stringify(data) && !all.problems.some((p) => p.startsWith('progression')),
    'loadLoadoutData carries the cleaned progression (hangarDataNow().progression)');

  section('source scan');
  // [C26] the Defense rewards are pure too; [C16] skills, skill data and the simulation's pilot multipliers
  for (const file of ['progression/progression.js', 'progression/defense.js', 'progression/skills.js', 'progression/skillData.js', 'sim/pilot.js']) {
    const src = await (await fetch(`../src/${file}`)).text();
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    const m = code.match(FORBIDDEN);
    check(!m, `src/${file} uses no forbidden API (pure)`, m ? `found "${m[0]}"` : '');
  }

  log(failures ? `\n<span class="bad">${failures} check(s) failed</span>` : '\n<span class="ok">ALL OK</span>');
}

main().catch((err) => { console.error(err); log(`<span class="bad">ERROR</span> ${err?.stack || err}`); });
