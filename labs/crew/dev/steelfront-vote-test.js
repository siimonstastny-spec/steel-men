// STEEL MEN: Crew - headless checks of the Steelfront faction vote (block C128, src/net/steelfrontVote.js): the data rules,
// majority, a 2:2 tie (only the tied factions, both come up over seeds), the same seed = the same result, nobody voted (lot
// among all), the bot rules (majority / random / none), unknown votes ignored, both teams on the same faction, withFactions
// (input untouched) and the result reaching the match (plan balance: start kit + assembly offer of the voted factions, the
// simulation's factions, the start payload round trip with the same fingerprint), the forbidden APIs.
// The lobby part (a client's vote reaches the host, the result reaches everybody, a player leaving) is in dev/net-test.html
// (testSteelfrontVote). Open dev/steelfront-vote-test.html through the local server (port 8090). Output: ALL OK or failures.
import { VOTE_BOT_RULE, voteRules, voteResult, teamResult, botVotes, tally, cleanVote, cleanFactionPair, withFactions }
  from '../src/net/steelfrontVote.js';
import { Rng } from '../src/sim/Rng.js';
import { ArenaSim } from '../src/sim/ArenaSim.js';
import { planMatch, startPayload, readStartPayload, startBalance, matchFromStart, dataFingerprint } from '../src/net/matchSetup.js';
import { loadLoadoutData } from '../src/loadout/data.js';
import { ARENA_RULES } from '../src/config.js';
import { NET_LOBBY } from '../src/config/net.js';
import { STEELFRONT_VOTE } from '../src/config/steelfront.js';

const FORBIDDEN = /Math\.random|Date\.now|performance\.now|new Date\b|\bdocument\b|\bwindow\b|requestAnimationFrame|from\s+['"]three['"]|\bfetch\s*\(|localStorage/;
const SEEDS = 200;   // seeds tried where a lot must come up with every allowed answer

const out = document.getElementById('out');
const lines = [];
let failures = 0;
const log = (s) => { lines.push(s); out.innerHTML = lines.join('\n'); };
const check = (ok, label, detail = '') => {
  if (!ok) failures++;
  log(`<span class="${ok ? 'ok' : 'bad'}">${ok ? 'OK  ' : 'FAIL'}</span> ${label}${detail ? ` - ${detail}` : ''}`);
};
const load = async (url) => (await fetch(url)).json();
const data = { balance: null, steelfront: null, map: null, catalog: null };

const rulesWith = (over) => ({ ...voteRules(data.steelfront), ...over });
const one = (votes, bots, rules, seed) => voteResult([{ votes, bots }, { votes: [], bots: 0 }], rules, seed).teams[0];
/** Set of team-A results over SEEDS seeds */
function outcomes(votes, bots, rules) {
  const seen = new Set();
  for (let s = 0; s < SEEDS; s++) seen.add(one(votes, bots, rules, `seed-${s}`).faction);
  return seen;
}
const sameSet = (a, b) => a.size === b.length && b.every((x) => a.has(x));

function testRules() {
  const r = voteRules(data.steelfront);
  check(r.seconds === 20 && r.factions.length === 4 && r.bots === VOTE_BOT_RULE.MAJORITY && r.resultSeconds > 0,
    'data: vote.seconds 20, four candidate factions, bots = majority, a result screen', JSON.stringify(r));
  const wf = data.steelfront.waves?.byFaction ?? {};
  const known = data.catalog ? r.factions.every((f) => Object.hasOwn(data.catalog.factions, f)) : true;
  check(r.factions.every((f) => Object.hasOwn(wf, f)) && known, 'data: every candidate is a workshop faction and has wave tanks',
    r.factions.join(', '));
  const broken = voteRules({ vote: { seconds: 'x', factions: ['', 'Bad', 7], bots: 'maybe' }, factions: { default: ['earth', 'mars'] } });
  check(broken.seconds === STEELFRONT_VOTE.defaultSeconds && broken.bots === VOTE_BOT_RULE.MAJORITY
    && broken.factions.join() === 'earth,mars', 'broken vote data: fallbacks (seconds, bots) and factions.default as candidates',
    JSON.stringify(broken));
  const capped = voteRules({ vote: { seconds: 9999, factions: ['earth', 'earth', 'mars'] } });
  check(capped.seconds === STEELFRONT_VOTE.maxSeconds && capped.factions.join() === 'earth,mars', 'seconds capped, duplicates dropped');
}

function testMajority() {
  const r = rulesWith({ bots: VOTE_BOT_RULE.NONE });
  const t = one(['mars', 'mars', 'venus'], 0, r, 'm');
  check(t.faction === 'mars' && !t.tie && !t.noVotes, 'majority 2:1 wins, no lot', JSON.stringify(t));
  const u = one(['pluto', 'mars', null], 0, r, 'm');
  check(u.faction === 'mars' && !u.tie && cleanVote('pluto', r.factions) === null, 'a vote outside the candidates / no vote does not count');
  check(tally(['earth', 'earth', 'x', null], r.factions).join() === [2, 0, 0, 0].join(), 'tally per candidate in data order');
}

function testTie() {
  const r = rulesWith({ bots: VOTE_BOT_RULE.NONE });
  const t = one(['mars', 'venus', 'mars', 'venus'], 0, r, 'tie');
  check(t.tie && (t.faction === 'mars' || t.faction === 'venus'), 'tie 2:2: decided by lot, flagged as a tie', JSON.stringify(t));
  const seen = outcomes(['mars', 'venus', 'mars', 'venus'], 0, r);
  check(sameSet(seen, ['mars', 'venus']), `tie 2:2 over ${SEEDS} seeds: only the tied factions, both come up`, [...seen].join(', '));
  const a = voteResult([{ votes: ['mars', 'venus'], bots: 2 }, { votes: [null], bots: 3 }], rulesWith({}), 'same-seed');
  const b = voteResult([{ votes: ['mars', 'venus'], bots: 2 }, { votes: [null], bots: 3 }], rulesWith({}), 'same-seed');
  check(JSON.stringify(a) === JSON.stringify(b), 'the same seed = the same result (bots and lots included)');
  let differs = false;
  for (let s = 0; s < SEEDS && !differs; s++) {
    const c = voteResult([{ votes: ['mars', 'venus'], bots: 2 }, { votes: [null], bots: 3 }], rulesWith({}), `other-${s}`);
    differs = JSON.stringify(c.factions) !== JSON.stringify(a.factions);
  }
  check(differs, 'another seed can give another result (the seed really drives the lot)');
}

function testNobody() {
  const r = rulesWith({ bots: VOTE_BOT_RULE.NONE });
  const t = one([null, null], 4, r, 'none');
  check(t.noVotes && t.tie && r.factions.includes(t.faction), 'nobody voted: lot among all candidates', JSON.stringify(t));
  const seen = outcomes([], 0, r);
  check(sameSet(seen, r.factions), `nobody voted over ${SEEDS} seeds: every candidate comes up`, [...seen].join(', '));
}

function testBots() {
  const maj = rulesWith({ bots: VOTE_BOT_RULE.MAJORITY });
  const t = one(['earth'], 3, maj, 'b1');
  check(t.votes.join() === 'earth,earth,earth,earth' && t.faction === 'earth' && !t.tie, 'bots (majority) follow the only human vote',
    t.votes.join());
  let ok = true;
  for (let s = 0; s < SEEDS; s++) {
    const u = one(['mars', 'venus'], 2, maj, `b2-${s}`);
    if (!u.votes.slice(2).every((v) => v === 'mars' || v === 'venus') || !(u.faction === 'mars' || u.faction === 'venus')) ok = false;
  }
  check(ok, 'bots (majority) with a human tie vote only for the tied factions');
  const noHuman = outcomes([], 4, maj);
  check(sameSet(noHuman, maj.factions), 'bots (majority) without a human vote: random (every candidate comes up)', [...noHuman].join(', '));
  const rnd = rulesWith({ bots: VOTE_BOT_RULE.RANDOM });
  const seenR = new Set();
  for (let s = 0; s < SEEDS; s++) for (const v of botVotes(['earth', 'earth'], 2, rnd, new Rng(s))) seenR.add(v);
  check(sameSet(seenR, rnd.factions), 'bots (random) ignore the humans: every candidate gets bot votes', [...seenR].join(', '));
  const none = rulesWith({ bots: VOTE_BOT_RULE.NONE });
  const n = one(['venus'], 3, none, 'b3');
  check(n.votes.length === 1 && n.faction === 'venus', 'bots (none) do not vote', n.votes.join());
  const tr = teamResult(['mars'], 0, none, new Rng(1));
  check(tr.faction === 'mars' && tr.counts.reduce((a, b) => a + b, 0) === 1, 'teamResult alone (counts add up)');
}

function testTeams() {
  const r = rulesWith({ bots: VOTE_BOT_RULE.MAJORITY });
  const both = voteResult([{ votes: ['mars', 'mars'], bots: 2 }, { votes: ['mars'], bots: 3 }], r, 'same');
  check(both.factions.join() === 'mars,mars', 'both teams may end on the same faction', both.factions.join());
  check(voteResult([], { factions: [] }, 'x').factions === null, 'no candidates = no result (the lobby cancels the vote)');
  check(cleanFactionPair(['earth', 'mars'])?.join() === 'earth,mars' && cleanFactionPair(['earth']) === null
    && cleanFactionPair(['earth', 'Mars!']) === null, 'cleanFactionPair: two id-shaped strings only');
  const B = { ...data.balance, steelfront: data.steelfront };
  const before = JSON.stringify(B.steelfront.factions);
  const W = withFactions(B, ['venus', 'venus']);
  check(W.steelfront.factions.default.join() === 'venus,venus' && JSON.stringify(B.steelfront.factions) === before
    && W.steelfront.waves === B.steelfront.waves, 'withFactions: the copy carries the result, the input is untouched');
  check(withFactions(data.balance, ['venus', 'mars']) === data.balance && withFactions(B, null) === B,
    'withFactions: not a Steelfront balance / no result = the balance as it is');
}

/** The result in the match: plan (host) and the start payload (client) with the voted factions */
function testMatch() {
  if (!data.catalog || !data.map) { check(false, 'catalog / steelfront1 for the match check'); return; }
  const factions = ['venus', 'mercury'];
  const B = withFactions({ ...data.balance, steelfront: data.steelfront }, factions);
  const slots = [];
  for (let i = 1; i <= NET_LOBBY.slots; i++) slots.push({ slot: i, peerId: i === 1 ? 'h' : i === 5 ? 'c' : null, name: i === 1 ? 'H' : i === 5 ? 'C' : '', ready: true });
  const lobby = { mode: 'steelfront', difficulty: 'medium', sizes: [4, 4], format: 'teams', players: 8, bots: true, slots };
  const plan = planMatch(B, data.map, lobby, 'h', { catalog: data.catalog });
  if (!plan.ok) { check(false, 'steelfront plan with the voted factions', plan.error); return; }
  const items = plan.balance.steelfront.shop?.items ?? {};
  check(factions.every((f) => Array.isArray(items[f]) && items[f].length > 0), 'plan: the assembly offers the voted factions',
    Object.keys(items).join(', '));
  const sim = new ArenaSim({ balance: plan.balance, arena: data.map, match: plan.match, rules: ARENA_RULES, seed: 'vote-match' });
  // [C128 round 3] the factions live in the prepared world (steelfrontWorld.js prepareSteelfront -> sim.world.steelfront)
  check(sim.world.steelfront?.factions?.join() === factions.join() && sim.shop?.teams?.map((T) => T.faction).join() === factions.join(),
    'simulation: the teams play the voted factions (world + assembly)', `${sim.world.steelfront?.factions} / ${sim.shop?.teams?.map((T) => T.faction)}`);
  const payload = startPayload({ seed: 'vote', lobby, plan, dataHash: dataFingerprint(plan.balance, data.map), hostId: 'h' });
  payload.factions = factions;   // Lobby.start adds it
  const raw = JSON.parse(JSON.stringify(payload));
  const start = readStartPayload(raw);
  const clientBalance = start ? startBalance(withFactions({ ...data.balance, steelfront: data.steelfront }, cleanFactionPair(raw.factions)),
    data.catalog, start) : null;
  check(!!clientBalance && dataFingerprint(clientBalance, data.map) === payload.dataHash && !!matchFromStart(clientBalance, start),
    'client: start.factions -> withFactions -> the same fingerprint and match as the host');
  // [C128 round 2] every pair of the four candidates (same faction on both sides included): kit + assembly offer of both teams
  const bad = [];
  for (const fa of voteRules(data.steelfront).factions) {
    for (const fb of voteRules(data.steelfront).factions) {
      const p = planMatch(withFactions({ ...data.balance, steelfront: data.steelfront }, [fa, fb]), data.map, lobby, 'h', { catalog: data.catalog });
      const it = p.ok ? p.balance.steelfront.shop?.items ?? {} : {};
      const kits = p.ok ? p.match.teamMechs ?? p.balance.mechs : null;
      if (!p.ok || !Array.isArray(it[fa]) || !it[fa].length || !Array.isArray(it[fb]) || !it[fb].length || !kits
        || p.balance.steelfront.factions.default.join() !== `${fa},${fb}`) bad.push(`${fa}/${fb}`);
    }
  }
  check(bad.length === 0, 'every faction pair (16): plan with the kit and both teams\' assembly offers', bad.join(', '));
  const wrong = start ? startBalance({ ...data.balance, steelfront: data.steelfront }, data.catalog, start) : null;
  check(!!wrong && dataFingerprint(wrong, data.map) !== payload.dataHash, 'client without the vote result = a data mismatch (the vote is covered)');
}

async function testForbidden() {
  const src = await (await fetch('../src/net/steelfrontVote.js')).text();
  const code = src.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
  const m = code.match(FORBIDDEN);
  check(!m, 'steelfrontVote.js: no Math.random / clock / DOM / three.js / fetch', m ? m[0] : '');
}

async function main() {
  data.balance = await load('../data/balance.json');
  data.steelfront = await load('../data/steelfront.json');
  data.map = await load('../data/arenas/steelfront1.json');
  try { data.catalog = (await loadLoadoutData()).catalog; } catch (e) { console.error('workshop data', e); }
  for (const step of [testRules, testMajority, testTie, testNobody, testBots, testTeams, testMatch, testForbidden]) {
    try { await step(); } catch (e) { check(false, step.name, `${e?.message ?? e}`); console.error(e); }
  }
  log(failures === 0 ? '<span class="ok">ALL OK</span>' : `<span class="bad">${failures} FAILED</span>`);
}

main();
