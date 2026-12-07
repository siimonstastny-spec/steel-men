// STEEL MEN: Crew - pilot rewards of a Defense game (block C26). Pure and deterministic: the arena result (Arena.js
// roundResult with result.defense) and the cleaned data/progression.json come in, XP and credits go out.
//
//   result.defense = { wave, wavesCleared, kills, bossKills, killsByType: { typeId: n }, monsterXp, monsterCredits,
//                      damage, deaths, rewards }   (rewards = data/defense.json rewards, raw)
//
// XP = (monster XP of the pilot's own kills + the wave bonus) x the difficulty multiplier (progression.json difficulty;
// network games pass the lobby's difficulty). Credits = monster credits of the own kills + the wave bonus, settled like
// the C22 round credits (net = max(0, gross - repair)). Paid whenever the game ends for the pilot - leaving included -
// so there is no outcome: the C22 win / loss credits are never paid in Defense (roundCredits delegates here).
// A cleared wave w gives rewards.waveXp + waveXpPerWave x (w - 1) (credits the same way); the bonus is shared (every
// defender gets the full amount).
//
//   isDefenseResult(result)                        // -> true for a Defense round result
//   defenseXp(progression, result)                 // -> { total, multiplier, lines: [{ key, count, xp }] }
//   defenseCredits(progression, result)            // -> { outcome: 'defense', gross, repair, net, lines: [{ key, count, credits }] }
//   defenseSummary(result)                         // -> { wave, wavesCleared, kills, bossKills, killsByType, damage, deaths }
//   defenseGameAward(progression, result, { xp, faction, catalog })   // -> { award, credits, summary, games } of every game
//                                                  //    of the arena visit (result.earlierRounds = games before restarts)
import { PROGRESSION_LIMITS } from '../config/progression.js';
import { PROGRESS_LIMITS } from '../config/loadout.js';
import { applyXp, difficultyMultiplier, unlocksBetween } from './progression.js';
import { repairCost, settleCredits } from './credits.js';

/** Outcome key of Defense credits (PilotXpSummary: roundCredits.defense) */
export const DEFENSE_OUTCOME = 'defense';
/** Summary line keys (xp.line.<key>, roundCredits.line.<key>) */
export const DEFENSE_LINE = Object.freeze({ kill: 'defenseKill', wave: 'defenseWave' });
/** data/defense.json rewards keys */
const REWARD_KEYS = Object.freeze(['waveXp', 'waveXpPerWave', 'waveCredits', 'waveCreditsPerWave']);

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
/** Non-negative integer up to max (garbage = 0) */
const count = (v, max = PROGRESS_LIMITS.maxCount) => (Number.isFinite(v) && v > 0 ? Math.min(Math.floor(v), max) : 0);
/** Non-negative number up to max (garbage = 0) */
const amount = (v, max) => (Number.isFinite(v) && v > 0 ? Math.min(v, max) : 0);

/** Is this the result of a Defense round (Arena.js roundResult with a defense section)? */
export const isDefenseResult = (result) => isObj(result) && isObj(result.defense);

/** data/defense.json rewards made safe: every key a non-negative number (missing / broken = 0) */
export function cleanDefenseRewards(raw) {
  const r = isObj(raw) ? raw : {};
  const out = {};
  for (const key of REWARD_KEYS) out[key] = amount(r[key], PROGRESSION_LIMITS.maxXpPerSource);
  return out;
}

/** Sum of base + perWave x (w - 1) over the cleared waves w = 1..n */
const waveSum = (base, perWave, n) => base * n + (perWave * n * (n - 1)) / 2;

/** Wave bonus of `wavesCleared` cleared waves: { xp, credits } (before the difficulty multiplier) */
export function waveBonus(rewards, wavesCleared) {
  const r = cleanDefenseRewards(rewards);
  const n = count(wavesCleared);
  return { xp: waveSum(r.waveXp, r.waveXpPerWave, n), credits: waveSum(r.waveCredits, r.waveCreditsPerWave, n) };
}

/** The Defense numbers of a result, cleaned (garbage = 0; killsByType keeps plain ids with counts > 0) */
export function defenseSummary(result) {
  const d = isDefenseResult(result) ? result.defense : {};
  const killsByType = {};
  if (isObj(d.killsByType)) {
    for (const [id, n] of Object.entries(d.killsByType)) {
      if (PROGRESS_LIMITS.idPattern.test(id) && count(n) > 0) killsByType[id] = count(n);
    }
  }
  const wave = count(d.wave);
  return {
    wave,
    wavesCleared: Math.min(count(d.wavesCleared), wave),
    kills: count(d.kills),
    bossKills: count(d.bossKills),
    killsByType,
    damage: count(d.damage, Number.MAX_SAFE_INTEGER),
    deaths: count(d.deaths),
  };
}

/**
 * XP of a Defense round: own kills (monster XP) + the wave bonus, x the difficulty multiplier. Each line rounded on its
 * own, total = the sum. Never negative.
 * @returns {{ total: number, multiplier: number, lines: Array<{ key: string, count: number, xp: number }> }}
 */
export function defenseXp(data, result) {
  const mult = difficultyMultiplier(data, typeof result?.difficulty === 'string' ? result.difficulty : null);
  const s = defenseSummary(result);
  const d = isDefenseResult(result) ? result.defense : {};
  const lines = [];
  let total = 0;
  const add = (key, n, raw) => {
    const xp = Math.round(amount(raw, PROGRESSION_LIMITS.maxXp) * mult);
    if (xp <= 0) return;
    lines.push({ key, count: n, xp });
    total += xp;
  };
  add(DEFENSE_LINE.kill, s.kills, d.monsterXp);
  add(DEFENSE_LINE.wave, s.wavesCleared, waveBonus(d.rewards, s.wavesCleared).xp);
  return { total, multiplier: mult, lines };
}

/**
 * Credits of a Defense round: own kills (monster credits) + the wave bonus, settled (repair, never below 0). Never the
 * C22 win / loss credits.
 * @returns {{ outcome: 'defense', gross: number, repair: number, net: number, lines: Array<{ key, count, credits }> }}
 */
export function defenseCredits(data, result) {
  const s = defenseSummary(result);
  const d = isDefenseResult(result) ? result.defense : {};
  const lines = [];
  let gross = 0;
  const add = (key, n, raw) => {
    const credits = Math.round(amount(raw, PROGRESS_LIMITS.maxCredits));
    if (credits <= 0) return;
    lines.push({ key, count: n, credits });
    gross += credits;
  };
  add(DEFENSE_LINE.kill, s.kills, d.monsterCredits);
  add(DEFENSE_LINE.wave, s.wavesCleared, waveBonus(d.rewards, s.wavesCleared).credits);
  return { outcome: DEFENSE_OUTCOME, ...settleCredits(gross, repairCost(data, result)), lines };
}

/**
 * The Defense games of one arena visit: result.earlierRounds (games before a restart, Arena.js) + the result itself.
 * Only Defense results; [] for anything else.
 */
export function defenseRounds(result) {
  if (!isDefenseResult(result)) return [];
  const earlier = Array.isArray(result.earlierRounds) ? result.earlierRounds.filter(isDefenseResult) : [];
  return [...earlier, result];
}

/** Lines of several rounds added up by key (count and the value field) */
function mergeLines(target, lines, field) {
  for (const l of lines) {
    const same = target.find((x) => x.key === l.key);
    if (same) { same.count += l.count; same[field] += l[field]; } else target.push({ ...l });
  }
}

/**
 * [C26] Everything a pilot gets for an arena visit in Defense (every game of it - restarts included - is paid once):
 *   award   = roundAward shape { xp: { total, multiplier, lines }, gain, unlocks } (gain from `xp`, the pilot's XP before)
 *   credits = { outcome: 'defense', gross, repair, net, lines } (each game settled on its own, then added up)
 *   summary = defenseSummary of the games added up (wave = the highest reached), games = how many
 * null when the result is not a Defense one.
 */
export function defenseGameAward(data, result, { xp = 0, faction = null, catalog = null } = {}) {
  const rounds = defenseRounds(result);
  if (!data || rounds.length === 0) return null;
  const xpLines = [];
  const creditLines = [];
  let total = 0, gross = 0, repair = 0, net = 0, multiplier = 1;
  const summary = { wave: 0, wavesCleared: 0, kills: 0, bossKills: 0, killsByType: {}, damage: 0, deaths: 0 };
  for (const r of rounds) {
    const x = defenseXp(data, r);
    total += x.total;
    multiplier = x.multiplier;
    mergeLines(xpLines, x.lines, 'xp');
    const c = defenseCredits(data, r);
    gross += c.gross; repair += c.repair; net += c.net;
    mergeLines(creditLines, c.lines, 'credits');
    const s = defenseSummary(r);
    summary.wave = Math.max(summary.wave, s.wave);
    summary.wavesCleared += s.wavesCleared; summary.kills += s.kills; summary.bossKills += s.bossKills;
    summary.damage += s.damage; summary.deaths += s.deaths;
    for (const [id, n] of Object.entries(s.killsByType)) summary.killsByType[id] = (summary.killsByType[id] ?? 0) + n;
  }
  const gain = applyXp(data, xp, total);
  const unlocks = gain.levelsGained > 0 && faction ? unlocksBetween(data, faction, gain.before.level, gain.after.level, catalog) : [];
  return {
    award: { xp: { total, multiplier, lines: xpLines }, gain, unlocks },
    credits: { outcome: DEFENSE_OUTCOME, gross, repair, net, lines: creditLines },
    summary,
    games: rounds.length,
  };
}
