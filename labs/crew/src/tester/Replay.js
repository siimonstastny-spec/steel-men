// STEEL MEN: Crew - headless replay of a tester log (block TM2, replay layer C): rebuilds the round from the log (shipped data +
// the log's balance patch, resolved match, seed), feeds the recorded commands of the human-controlled mechs tick by tick and
// compares ArenaSim.stateHash() with the checkpoints the game wrote (every TESTER.hashTicks ticks + the final tick).
// No rendering, no DOM; used by dev/testlog-test.html and the later analysis tools. Not part of the game itself.
//   const report = await replayLog(log, { loadJson: (path) => fetch(`../data/${path}`).then((r) => r.json()) });
//   report = { ok, reason?, ticks, checked, mismatches: [{ tick, expected, got }], finalOk, fingerprintOk }
// Single player: mech 0 gets the recorded command, the rest are the AI brains of the data. Host: like the host session, every mech
// has a slot brain that follows the recorded control timeline (LOCAL / REMOTE = recorded command, AI / DROPPED = the AI brain).
import { ARENA_RULES, TESTER } from '../config.js';
import { ArenaSim } from '../sim/ArenaSim.js';
import { attachMapCollision, MODEL_COLLISION } from '../sim/mapShapes.js';   // [C138]
import { clearCommand, createCommand } from '../sim/mech.js';
import { createBrain } from '../ai/MechBrain.js';
import { CONTROL } from '../net/protocol.js';
import { InputDecoder } from './InputCodec.js';
import { dataFingerprint, fromBase64 } from './format.js';

/** Brain of one mech of a replayed host round: same decisions as the host's SlotBrain (src/net/HostSession.js), same hash */
class ReplayBrain {
  constructor(ctx, mech, inner) { this.ctx = ctx; this.mech = mech; this.inner = inner; this.wasHuman = false; }

  reset(sim) { this.wasHuman = false; this.inner?.reset(sim); }

  think(sim, cmd, dt) {
    const i = this.mech.index;
    const ctl = this.ctx.controls[i];
    if (ctl === CONTROL.LOCAL || ctl === CONTROL.REMOTE) {
      this.wasHuman = true;
      const dec = this.ctx.decoders[i];
      if (dec) dec.advanceTo(sim.tick, cmd); else clearCommand(cmd);
      return;
    }
    if (!this.inner) { clearCommand(cmd); return; }
    if (this.wasHuman) { this.inner.reset(sim); this.wasHuman = false; }
    this.inner.think(sim, cmd, dt);
  }

  hash(add) {
    add(this.ctx.controls[this.mech.index]);
    this.inner?.hash(add);
  }
}

const yieldToPage = () => new Promise((resolve) => setTimeout(resolve));

/** Shipped balance + the log's patch (+ Defense data) = the balance the round ran on */
async function buildBalance(replay, loadJson) {
  const base = await loadJson('balance.json');
  let balance = { ...base, mechs: { ...base.mechs, ...replay.patch?.mechs }, weapons: { ...base.weapons, ...replay.patch?.weapons } };
  // [C105] a Monster Hunter round (replay.hunter, Recorder) ran on data/hunter.json as its Defense data
  if (replay.defense) balance = { ...balance, defense: await loadJson(replay.hunter === true ? 'hunter.json' : 'defense.json') };
  return balance;
}

/**
 * @param {object} log   decoded .smtest
 * @param {{ loadJson: (path: string) => Promise<object>, onProgress?: (tick: number, total: number) => void }} o
 *   loadJson paths: 'balance.json', 'defense.json' ([C105] or 'hunter.json'), 'arenas/<id>.json' (relative to the data folder)
 */
export async function replayLog(log, { loadJson, onProgress = null, onTick = null }) {   // onTick(sim, tick): after every step (diagnostics)
  const replay = log?.replay;
  const fail = (reason) => ({ ok: false, reason, ticks: 0, checked: 0, mismatches: [], finalOk: false, fingerprintOk: false });
  if (!replay || (replay.kind !== 'solo' && replay.kind !== 'host')) return fail('no-replay');
  // [C85] older versions decode with today's InputCodec (append-only flags; see its header)
  if (!(replay.version >= TESTER.replayMinVersion && replay.version <= TESTER.replayVersion)) return fail('replay-version');
  const match = replay.match;
  const balance = await buildBalance(replay, loadJson);
  const arena = await loadJson(`arenas/${match.arena}.json`);
  // [C138] a "model" collision arena: composed from the catalog + shapes like the game did (src/game/mapCollision.js)
  if (arena?.collision === MODEL_COLLISION) attachMapCollision(arena, await loadJson('mapPieces.json'), await loadJson('mapPieceShapes.json'));
  const fingerprintOk = dataFingerprint(balance, arena, match) === log.fingerprint;

  const host = replay.kind === 'host';
  const n = match.mechs.length;
  const decoders = new Array(n).fill(null);
  for (const [m, text] of Object.entries(replay.inputs ?? {})) decoders[Number(m)] = new InputDecoder(fromBase64(text));
  const controls = new Int8Array(n).fill(CONTROL.AI);
  const ctx = { controls, decoders };
  let sim;
  // [C85 fix] the bots' slot sets: rolled with the match's first seed (later rounds reset with others); a v1 log was
  // recorded before bots had slot sets; [C86] a log below v3 was recorded before bots had active-ability sets
  const aux = { matchSeed: replay.matchSeed ?? replay.seed, auxBots: replay.version >= 2, activeBots: replay.version >= 3 };
  if (host) {
    for (let i = 0; i < n; i++) controls[i] = replay.controlsStart?.[i] ?? CONTROL.AI;
    sim = new ArenaSim({ balance, arena, match, rules: ARENA_RULES, seed: replay.seed, autoPlayer: true, ...aux,
      createBrain: (s, mech) => new ReplayBrain(ctx, mech, createBrain(s, mech)) });
  } else {
    sim = new ArenaSim({ balance, arena, match, rules: ARENA_RULES, seed: replay.seed, createBrain, ...aux });
  }
  const timeline = (replay.controls ?? []).slice().sort((a, b) => a[0] - b[0]);
  let tl = 0;
  const expected = new Map((replay.hashes ?? []).map(([t, h]) => [t, h]));
  const total = log.match?.durationTicks || (replay.hashes?.length ? replay.hashes[replay.hashes.length - 1][0] : 0);
  const mismatches = [];
  let checked = 0;
  const cmd = createCommand();
  const local = replay.local ?? 0;
  for (let t = 1; t <= total; t++) {
    if (host) {
      while (tl < timeline.length && timeline[tl][0] <= t) { controls[timeline[tl][1]] = timeline[tl][2]; tl++; }
      sim.step(null);
    } else {
      decoders[local]?.advanceTo(t, cmd);
      sim.step(cmd);
    }
    onTick?.(sim, t);
    const want = expected.get(t);
    if (want !== undefined) {
      checked++;
      const got = sim.stateHash();
      if (got !== want) { mismatches.push({ tick: t, expected: want, got }); break; }   // the rest would only follow the first difference
    }
    if (t % TESTER.chunkTicks === 0) { onProgress?.(t, total); await yieldToPage(); }
  }
  let finalOk = false;
  if (mismatches.length === 0 && replay.finalHash && sim.tick === replay.finalHash[0]) {
    const got = sim.stateHash();
    finalOk = got === replay.finalHash[1];
    if (!finalOk) mismatches.push({ tick: sim.tick, expected: replay.finalHash[1], got });
  }
  return { ok: mismatches.length === 0 && (finalOk || checked > 0), ticks: sim.tick, checked, mismatches, finalOk, fingerprintOk };
}
