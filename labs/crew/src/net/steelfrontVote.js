// STEEL MEN: Crew - Steelfront faction vote (block C128): pure logic of the vote before a Steelfront match. Every player of a
// team votes for one faction of data/steelfront.json `vote.factions` (the code knows no faction names); the team plays the
// faction with the most votes, a tie (also "nobody voted" = all candidates tied) is decided by lot among the tied factions
// (user 2026-12-15: 'rozhodne náhoda mezi těma co zbyli v remíze'). Both teams may end on the same faction ('ano smí').
// Free slots are bots; they vote by the data rule `vote.bots` (majority | random | none).
// Deterministic: every random pick comes from one Rng seeded with the match seed (the network host decides, the result
// goes to everybody) - no Math.random, no clock. No DOM, no three.js: usable by the lobby, the menu and the tests.
//
//   const rules = voteRules(balance.steelfront);           // { seconds, resultSeconds, factions, bots }
//   const r = voteResult([{ votes: ['mars', null], bots: 2 }, { votes: [], bots: 4 }], rules, seed);
//   // r.factions = ['mars', 'venus'], r.tie = [false, true], r.teams[t] = { faction, tie, noVotes, votes, counts }
//   const b = withFactions(balance, r.factions);           // balance.steelfront.factions.default = the result (see below)
//
// How the result reaches the match (C128): withFactions() writes it into balance.steelfront.factions.default - the only
// place every Steelfront consumer already falls back to (steelfrontKit / steelfrontShopData / steelfrontKitLoadout in
// src/net/matchSetup.js, createSteelfront in src/sim/steelfrontWorld.js, the waves). The network start payload carries
// `factions` (Lobby.js) and every client applies the same withFactions() before startBalance, so the data fingerprint
// covers the vote. Single player passes arenaOptions.factions (match.factions, src/sim/match.js cleanFactions).

import { Rng, seedFrom } from '../sim/Rng.js';
import { STEELFRONT_VOTE } from '../config/steelfront.js';

/** How the bots of a team vote (data/steelfront.json vote.bots) */
export const VOTE_BOT_RULE = Object.freeze({
  MAJORITY: 'majority',   // the faction most humans of its team voted for (a tie among them: by lot among those); none = random
  RANDOM: 'random',       // always a random candidate
  NONE: 'none',           // bots do not vote
});

/** Phase of a running vote (lobby state vote.phase) */
export const VOTE_PHASE = Object.freeze({ VOTE: 'vote', RESULT: 'result' });

const ID_RE = /^[a-z][a-z0-9_]{0,31}$/;   // the same shape as src/sim/match.js faction ids

/**
 * Cleaned vote rules of the mode's data (balance.steelfront = data/steelfront.json); missing / bad values = STEELFRONT_VOTE
 * fallbacks. factions: unique ids in data order (at least 1; empty data = the data's factions.default).
 */
export function voteRules(sf) {
  const v = sf && typeof sf.vote === 'object' && sf.vote ? sf.vote : {};
  const F = STEELFRONT_VOTE;
  const num = (x, min, max, fb) => (typeof x === 'number' && Number.isFinite(x) ? Math.min(max, Math.max(min, x)) : fb);
  const ids = (list) => (Array.isArray(list) ? [...new Set(list.filter((s) => typeof s === 'string' && ID_RE.test(s)))] : []);
  let factions = ids(v.factions).slice(0, F.maxFactions);
  if (factions.length === 0) factions = ids(sf?.factions?.default);
  const bots = Object.values(VOTE_BOT_RULE).includes(v.bots) ? v.bots : VOTE_BOT_RULE.MAJORITY;
  return {
    seconds: num(v.seconds, F.minSeconds, F.maxSeconds, F.defaultSeconds),
    resultSeconds: num(v.resultSeconds, 0, F.maxResultSeconds, F.defaultResultSeconds),
    factions,
    bots,
  };
}

/** A faction id when it is one of the candidates, else null */
export const cleanVote = (v, factions) => (typeof v === 'string' && factions.includes(v) ? v : null);

/** [team A, team B] faction ids of a start payload / options (ID shape only; null = garbage / missing) */
export function cleanFactionPair(v) {
  if (!Array.isArray(v) || v.length !== 2) return null;
  const ok = (s) => typeof s === 'string' && ID_RE.test(s);
  return ok(v[0]) && ok(v[1]) ? [v[0], v[1]] : null;
}

/** Votes per candidate (same order as factions; votes outside the candidates / null do not count) */
export function tally(votes, factions) {
  const counts = factions.map(() => 0);
  for (const v of votes) {
    const i = factions.indexOf(v);
    if (i >= 0) counts[i]++;
  }
  return counts;
}

/** The candidates with the highest count (data order); all of them when nobody voted */
function leaders(counts, factions) {
  let max = 0;
  for (const c of counts) if (c > max) max = c;
  return factions.filter((_, i) => counts[i] === max);
}

/** Votes of `n` bots of a team by the rule (rng draws only where a choice is random) */
export function botVotes(humanVotes, n, rules, rng) {
  const out = [];
  if (rules.bots === VOTE_BOT_RULE.NONE || n <= 0) return out;
  const F = rules.factions;
  const pickFrom = (list) => list[rng.int(list.length)];
  const humanCounts = tally(humanVotes, F);
  const anyHuman = humanCounts.some((c) => c > 0);
  const pool = rules.bots === VOTE_BOT_RULE.MAJORITY && anyHuman ? leaders(humanCounts, F) : F;
  for (let k = 0; k < n; k++) out.push(pool.length === 1 ? pool[0] : pickFrom(pool));
  return out;
}

/**
 * One team: { faction, tie (decided by lot among >= 2 tied factions), noVotes (nobody voted: lot among all), votes (humans
 * cleaned, then the bots' votes), counts (per candidate) }. Draws: the bots' votes first, then the tie.
 */
export function teamResult(humanVotes, botCount, rules, rng) {
  const F = rules.factions;
  const humans = humanVotes.map((v) => cleanVote(v, F));
  const votes = [...humans, ...botVotes(humans, botCount, rules, rng)];
  const counts = tally(votes, F);
  const top = leaders(counts, F);
  const noVotes = !counts.some((c) => c > 0);
  const faction = top.length === 1 ? top[0] : top[rng.int(top.length)];
  return { faction, tie: top.length > 1, noVotes, votes, counts };
}

/**
 * The vote of both teams. teams = [{ votes: [faction|null per human], bots: n }, {...}] (team A, team B); seed = the match
 * seed (string / number). Same input = same result on every machine. Returns { factions: [a, b], tie: [bool, bool],
 * teams: [teamResult, teamResult] }; factions null when the rules have no candidate.
 */
export function voteResult(teams, rules, seed) {
  if (!rules?.factions?.length) return { factions: null, tie: [false, false], teams: [] };
  const rng = new Rng((seedFrom(seed) ^ STEELFRONT_VOTE.seedSalt) >>> 0);
  const res = [0, 1].map((t) => {
    const team = teams?.[t] ?? {};
    const bots = Number.isInteger(team.bots) && team.bots > 0 ? team.bots : 0;
    return teamResult(Array.isArray(team.votes) ? team.votes : [], bots, rules, rng);
  });
  return { factions: [res[0].faction, res[1].faction], tie: [res[0].tie, res[1].tie], teams: res };
}

/**
 * The balance a voted Steelfront match runs on: balance.steelfront.factions.default = factions (copies, the input is not
 * changed). Anything else (not a Steelfront balance, no factions) = the balance as it is.
 */
export function withFactions(balance, factions) {
  const pair = cleanFactionPair(factions);
  const sf = balance?.steelfront;
  if (!pair || !sf) return balance;
  return { ...balance, steelfront: { ...sf, factions: { ...(sf.factions ?? {}), default: pair } } };
}
