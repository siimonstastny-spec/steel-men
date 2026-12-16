// STEEL MEN: Crew - the tester recorder of ONE round (block TM2). It only reads the simulation (never writes it) and is
// driven by hooks in src/game/Arena.js; without a recorder (tester mode off) the game does not touch this module's work.
//   const rec = new Recorder(store); rec.start(ctx);
//   rec.command(cmd)        a command the arena filled for the own mech (single player / client; the host reads sim.commands)
//   rec.tick(sim)           right after every simulation tick (events, samples, track, controls of a host, hash checkpoints)
//   rec.frame(dt, runMs)    per drawn frame (performance), rec.pause() / rec.resume()
//   handle = await rec.end('finished' | 'quit', sim)   closes the game: log object + .smtest bytes (also stored)
// Layers of the shared format (../steel-mans/docs/roadmap/tester-format.md): A summary (series of human mechs per
// TESTER.sampleTicks, events, stats), B ui (track of all mechs, counters, perf, errors), C replay (seed, match, rule patch
// of the balance, human inputs per tick + control timeline + state hash checkpoints). Parts are written to the store every
// TESTER.flushSeconds (crash recovery); the full parts also stay in memory and make the final log.
import { CREW_VERSION, NET_QUANT, TESTER, TESTER_COUNTERS, TESTER_END, TESTER_MODE, TESTER_SERIES, TESTER_TRACK } from '../config.js';
import { EV, EV_FLAG } from '../sim/events.js';
import { PHASE } from '../sim/ArenaSim.js';
import { RESULT } from '../sim/match.js';
import { CONTROL } from '../net/protocol.js';
import { GrowBytes, GrowInts } from './GrowBuffer.js';
import { InputEncoder } from './InputCodec.js';
import { assembleLog, balancePatchFor, colKey, dataFingerprint, encodeLog, logFileName, newGameId, toBase64 } from './format.js';

export const PAGE_SESSION = newGameId();   // one per page load: an open game of another session is a candidate for "abandoned"

const KIND = Object.freeze({ SOLO: 'solo', HOST: 'host', CLIENT: 'client' });
export { KIND as RECORDER_KIND };
const DEVICES = Object.freeze(['mouse', 'touch', 'gamepad']);
const C = Object.freeze(Object.fromEntries(TESTER_COUNTERS.map((n, i) => [n, i])));
const BEAM_HIT_EVERY = 10;   // a laser beam hits every tick: one in this many is kept in the event list
const MS = 1000;
const STAT_KEYS = Object.freeze(['shots', 'hits', 'kills', 'damageTaken', 'damageDealt', 'partsDestroyed', 'targetsDestroyed',
  'deaths', 'monsterKills', 'bossKills', 'monsterDamage']);

// [C123] Steelfront's own mode label (TESTER_MODE in src/config/tester.js is not this block's file: the coordinator may move
// it there as TESTER_MODE.STEELFRONT; the value stays 'steelfront')
const STEELFRONT_LABEL = 'steelfront';

/** Game mode label of the shared format (Crew: arena | teams | defense | hunter | mission | [C123] steelfront) */
export function testerMode(match) {
  if (match.steelfront === true) return STEELFRONT_LABEL;   // [C123] before teams (it is a team mode too)
  if (match.coop) return match.hunter === true ? TESTER_MODE.HUNTER : TESTER_MODE.DEFENSE;   // [C105] Monster Hunter
  if (match.goalKills > 0 && !match.teamMatch) return TESTER_MODE.MISSION;
  return match.teamMatch && !match.ffa ? TESTER_MODE.TEAMS : TESTER_MODE.ARENA;
}

const roundTo = (v, k) => Math.round(v * k);
const isoNow = () => new Date().toISOString();

export class Recorder {
  constructor(store) {
    this.store = store;
    this.active = false;
    this.disposed = false;
    this.ended = false;
    this.id = '';
    this.kind = KIND.SOLO;
    this.chain = Promise.resolve();
    this.memParts = [];
    this.seq = 0;
    this.timer = 0;
    this.onError = (e) => this.#noteError(e.message ?? String(e), `${e.filename ?? ''}:${e.lineno ?? 0}`);
    this.onRejection = (e) => this.#noteError(e.reason?.message ?? String(e.reason), 'promise');
    this.onHide = () => { if (document.visibilityState === 'hidden') this.flush(); };
    this.onPageHide = () => this.flush();
  }

  // ------------------------------------------------------------ start

  /**
   * @param {{ kind: string, sim: object, balance: object, arenaData: object, names?: string[], bots?: boolean[],
   *   driver?: object, player: { name: string, locale: string, faction?: string|null }, controls: object, loadouts?: any,
   *   deviceOf?: () => number, env: object, graphics: object }} ctx
   */
  start(ctx) {
    const sim = ctx.sim;
    const match = sim.match;
    this.sim = sim;
    this.kind = ctx.kind;
    this.driver = ctx.driver ?? null;
    this.deviceOf = ctx.deviceOf ?? null;
    this.id = newGameId();
    this.startedAt = isoNow();
    this.t0 = performance.now();
    const n = sim.mechs.length;
    this.n = n;
    // who is a human: single player = mech 0; host / client = the lobby's non-bot slots
    this.human = new Uint8Array(n);
    if (this.kind === KIND.SOLO) this.human[sim.playerIndex] = 1;
    else for (let i = 0; i < n; i++) this.human[i] = ctx.bots?.[i] === false ? 1 : 0;
    this.local = sim.playerIndex;
    this.human[this.local] = 1;
    this.humanList = [];
    for (let i = 0; i < n; i++) if (this.human[i]) this.humanList.push(i);

    // types: the weapons of the roster + two pseudo types for melee / monster kills
    const types = [];
    const typeOf = new Map();
    const typeIdx = (id) => { let k = typeOf.get(id); if (k === undefined) { k = types.length; types.push(id); typeOf.set(id, k); } return k; };
    this.armType = sim.mechs.map((m) => m.arms.map((a) => typeIdx(a.weapon?.id ?? `arm${a.index}`)));
    this.typeMelee = typeIdx('_melee');
    this.typeMonster = typeIdx('_monster');
    this.typeTurret = typeIdx('_turret');   // a destroyed mech killed by a target / turret (killer -1 outside Defense)
    this.defenseRound = !!sim.defense;
    this.lastWeapon = new Int16Array(n).fill(-1);
    const counterNames = TESTER_COUNTERS.slice();
    this.shotCounter = this.armType.map((list) => list.map((k) => { const name = `shots.${types[k]}`; let i = counterNames.indexOf(name); if (i < 0) { i = counterNames.length; counterNames.push(name); } return i; }));
    this.counterNames = counterNames;
    this.counters = new Float64Array(counterNames.length);

    // columns
    this.cols = [];
    const col = () => new GrowInts();
    this.serCols = new Array(n).fill(null);
    for (const h of this.humanList) this.serCols[h] = TESTER_SERIES.map((name) => { const b = col(); this.cols.push({ key: colKey('s', h, name), buf: b }); return b; });
    this.trkCols = [];
    for (let i = 0; i < n; i++) this.trkCols.push(TESTER_TRACK.map((name) => { const b = col(); this.cols.push({ key: colKey('t', i, name), buf: b }); return b; }));

    // events, rejected, pauses, errors, hashes, controls, inputs
    this.events = []; this.evCount = 0; this.evFlushed = 0;
    this.rejected = []; this.rejFlushed = 0;
    this.pauses = []; this.pauseFlushed = 0;
    this.errors = []; this.errorsDirty = false;
    this.hashes = []; this.hashFlushed = 0;
    this.controlLog = []; this.ctlFlushed = 0;
    this.encoders = new Array(n).fill(null);
    this.replayable = this.kind !== KIND.CLIENT;
    if (this.kind === KIND.CLIENT) this.encoders[this.local] = new InputEncoder(new GrowBytes());
    else for (const h of this.humanList) this.encoders[h] = new InputEncoder(new GrowBytes());
    this.lastCtl = new Int8Array(n).fill(-1);
    this.ownTicks = 0;            // client: commands recorded so far (its own tick counter)
    this.lastTick = -1;
    this.tickN = 0;
    this.pausedAt = 0; this.pausedTick = 0;

    // perf
    this.perf = { frames: 0, sumMs: 0, hist: new Array(TESTER.perfBins).fill(0), overflowSum: 0, overflowCount: 0, tickMs: 0, tickCount: 0, tickMsMax: 0 };
    this.ticksSinceFrame = 0;

    const controls = ctx.controls ?? {};
    const mode = testerMode(match);
    const players = sim.mechs.map((m, i) => ({
      slot: i, team: m.team, name: ctx.names?.[i] || (i === this.local ? ctx.player.name : ''),
      faction: i === this.local ? (ctx.player.faction ?? null) : (ctx.balance.mechs?.[match.mechs[i]?.mech]?.faction ?? null),
      kind: this.human[i] ? 'human' : 'ai', difficulty: this.human[i] ? null : (match.difficulty ?? null), local: i === this.local,
    }));
    const roster = match.mechs.map((e) => ({ mech: e.mech, weapons: e.weapons ?? null }));
    const settings = {
      simMode: match.mode, format: match.format ?? null, difficulty: match.difficulty ?? null, roundTimeLimit: match.roundTimeLimit ?? 0,
      goalKills: match.goalKills ?? 0, role: this.kind, net: this.kind !== KIND.SOLO, roster, loadouts: ctx.loadouts ?? null,
    };
    const hostControls = this.kind === KIND.HOST ? Array.from(ctx.driver.host.controls) : null;
    const head = {
      id: this.id, startedAt: this.startedAt, gameVersion: CREW_VERSION, simVersion: NET_QUANT.version,
      fingerprint: dataFingerprint(ctx.balance, ctx.arenaData, match),
      player: { name: ctx.player.name, locale: ctx.player.locale },
      env: { ...ctx.env, input: DEVICES[this.deviceOf?.() ?? 0] ?? DEVICES[0], graphics: ctx.graphics },
      match: { mode, map: match.arena, seed: this.kind === KIND.CLIENT ? null : sim.seed, tickRate: sim.hz, players, settings },
      mechs: players.map((p, i) => ({ name: p.name, human: this.human[i] === 1, local: p.local, mech: match.mechs[i]?.mech ?? null, faction: p.faction, team: p.team })),
      types, counterNames,
      controls: { aimAssist: controls.aimAssist, hudLevel: controls.hudLevel, legsMode: controls.legsMode, mouseSensX: controls.mouseSensX,
        mouseSensY: controls.mouseSensY, touchSens: controls.touchSens, gyroSens: controls.gyroSens, invertY: controls.invertY,
        leftHanded: controls.leftHanded, gyroMode: controls.gyroMode, gyroTarget: controls.gyroTarget },
      replay: this.kind === KIND.CLIENT
        ? { version: TESTER.replayVersion, kind: this.kind, local: this.local, note: 'client: own inputs only, no replay' }
        : { version: TESTER.replayVersion, kind: this.kind, seed: sim.seed, matchSeed: sim.matchSeed,   // [C85 fix] bot slot sets
          local: this.local, tickRate: sim.hz, match,
          patch: balancePatchFor(ctx.balance, match), defense: match.coop === true, hunter: match.hunter === true, humans: this.humanList,
          // [C123] Steelfront: a replay needs data/steelfront.json as balance.steelfront (the start kit mechs are in patch)
          steelfront: match.steelfront === true,
          controlsStart: hostControls, hashEvery: TESTER.hashTicks },
    };
    this.mode = mode;
    this.meta = { id: this.id, startedAt: this.startedAt, mode, map: match.arena, game: TESTER.game, end: null };
    this.memParts.push({ head });
    this.chain = this.store.begin(this.meta, PAGE_SESSION, { head }).catch((err) => console.warn('[crew] tester: cannot start the log', err));
    this.active = true;
    this.#noteStart(sim);
    this.timer = setInterval(() => this.flush(), TESTER.flushSeconds * MS);
    window.addEventListener('error', this.onError);
    window.addEventListener('unhandledrejection', this.onRejection);
    document.addEventListener('visibilitychange', this.onHide);
    window.addEventListener('pagehide', this.onPageHide);
  }

  #noteStart(sim) {
    this.lastTick = sim.tick;
    if (this.kind === KIND.HOST) { const c = this.driver.host.controls; for (let i = 0; i < this.n; i++) this.lastCtl[i] = c[i]; }
  }

  // ------------------------------------------------------------ hooks

  /** The own command the arena filled for one tick (single player: before sim.step; client: when the session asked for it) */
  command(cmd) {
    if (!this.active) return;
    if (this.kind === KIND.SOLO) {
      const sim = this.sim;
      if (sim.phase !== PHASE.PLAYING) return;
      this.#push(this.local, sim.tick + 1, cmd);
    } else if (this.kind === KIND.CLIENT) {
      this.#push(this.local, ++this.ownTicks, cmd);
    }
  }

  #push(mech, tick, cmd) {
    const r = this.encoders[mech]?.push(tick, cmd) ?? 0;
    if (r === 3) this.counters[C['energy.change']]++;
  }

  /** After a simulation tick (client: after a command tick of the mirror) */
  tick(sim) {
    if (!this.active) return;
    const client = this.kind === KIND.CLIENT;
    if (!client && sim.tick === this.lastTick) return;   // a decided round keeps being "stepped": nothing new
    this.lastTick = sim.tick;
    this.tickN++;
    this.ticksSinceFrame++;
    const tick = sim.tick;
    if (this.kind === KIND.HOST) this.#hostInputs(sim, tick);
    this.#events(sim, tick);
    if (this.tickN % TESTER.trackTicks === 0) this.#track(sim);
    if (this.tickN % TESTER.sampleTicks === 0) this.#sample(sim);
    if (this.replayable && tick % TESTER.hashTicks === 0) this.hashes.push([tick, sim.stateHash()]);
  }

  /** Host: commands of the mechs the session lets humans drive (as the simulation got them) and changes of control */
  #hostInputs(sim, tick) {
    const ctl = this.driver.host.controls;
    for (let i = 0; i < this.n; i++) {
      const c = ctl[i];
      if (c !== this.lastCtl[i]) { this.controlLog.push([tick, i, c]); this.lastCtl[i] = c; }
      if ((c === CONTROL.LOCAL || c === CONTROL.REMOTE) && this.encoders[i]) this.#push(i, tick, sim.commands[i]);
    }
  }

  #track(sim) {
    const mechs = sim.mechs;
    for (let i = 0; i < this.n; i++) {
      const m = mechs[i], c = this.trkCols[i];
      c[0].push(roundTo(m.x, TESTER.posScale));
      c[1].push(roundTo(m.z, TESTER.posScale));
      c[2].push(roundTo(m.legYaw + m.twist, TESTER.yawScale));
    }
  }

  #sample(sim) {
    for (let k = 0; k < this.humanList.length; k++) {
      const h = this.humanList[k], m = sim.mechs[h], c = this.serCols[h];
      c[0].push(Math.round(m.hp));
      c[1].push(roundTo(m.heat, TESTER.heatScale));
      c[2].push(roundTo(m.energy.shield, TESTER.shareScale));
      c[3].push(roundTo(m.energy.weapons, TESTER.shareScale));
      c[4].push(roundTo(m.energy.move, TESTER.shareScale));
    }
    if (this.deviceOf) this.counters[C[`dev.${DEVICES[this.deviceOf()] ?? DEVICES[0]}`]] += 1;
  }

  #addEvent(e) {
    if (this.evCount >= TESTER.maxEvents) return;
    this.events.push(e);
    this.evCount++;
  }

  #events(sim, tick) {
    const ev = sim.events;
    const human = this.human;
    const n = this.n;
    for (let i = 0; i < ev.count; i++) {
      const e = ev.list[i];
      switch (e.type) {
        case EV.FIRE: {
          const m = e.b;
          if (m >= 0 && m < n) {
            const k = this.armType[m][e.a];
            if (k !== undefined) this.lastWeapon[m] = k;
            const ci = this.shotCounter[m][e.a];
            if (human[m] && ci !== undefined) this.counters[ci]++;
          }
          break;
        }
        case EV.HIT_MECH: {
          const t = e.a, s = e.d;
          if (!(human[t] || (s >= 0 && human[s]))) break;
          if ((e.f & EV_FLAG.BEAM) && tick % BEAM_HIT_EVERY !== 0) break;
          this.#addEvent([tick, 'hit', t, s, Math.round(e.c), e.b]);
          break;
        }
        case EV.MONSTER_ATTACK:
          if (e.b >= 0 && e.b < n && human[e.b] && e.c > 0) this.#addEvent([tick, 'hit', e.b, -2, Math.round(e.c), -1]);
          break;
        case EV.MECH_DESTROYED: {
          const k = e.d >= 0 ? this.lastWeapon[e.d] : (this.defenseRound ? this.typeMonster : this.typeTurret);
          this.#addEvent([tick, 'kill', e.a, e.d, roundTo(e.x, TESTER.posScale), roundTo(e.z, TESTER.posScale), k]);
          break;
        }
        case EV.PART_DESTROYED: if (human[e.a]) this.#addEvent([tick, 'part', e.a, e.b, e.d]); break;
        case EV.MELEE_HIT: if (e.b >= 0 && e.b < n) { this.lastWeapon[e.b] = this.typeMelee; if (human[e.b]) this.counters[C['melee.hit']]++; } break;
        case EV.OVERHEAT: if (human[e.b]) { this.counters[C.overheat]++; this.#addEvent([tick, 'overheat', e.b]); } break;
        case EV.DRY_FIRE:
          if (human[e.b]) { this.counters[C['dry.fire']]++; if (this.rejected.length < TESTER.maxRejected) this.rejected.push([tick, 'dryFire', e.b, e.a]); }
          break;
        case EV.LOCK_START: if (human[e.b]) this.counters[C['lock.start']]++; break;
        case EV.LOCK_ACQUIRED: if (human[e.b]) this.counters[C['lock.acquired']]++; break;
        case EV.LOCK_FAILED:
          if (human[e.b]) { this.counters[C['lock.failed']]++; if (this.rejected.length < TESTER.maxRejected) this.rejected.push([tick, 'lockFailed', e.b]); }
          break;
        case EV.SHIELD_HIT: if (human[e.b]) this.counters[C['shield.hit']]++; break;
        case EV.SHIELD_DOWN: if (human[e.b]) { this.counters[C['shield.down']]++; this.#addEvent([tick, 'shieldDown', e.b]); } break;
        case EV.ENERGY_OVERLOAD: if (human[e.b]) this.#addEvent([tick, 'overload', e.b, e.a]); break;
        case EV.WAVE_START: this.#addEvent([tick, 'wave', e.a, e.b, e.c]); break;
        case EV.WAVE_CLEARED: this.#addEvent([tick, 'waveClear', e.a]); break;
        case EV.BOSS_SPAWN: this.#addEvent([tick, 'boss', e.b, e.c]); break;
        case EV.CORE_DESTROYED: this.#addEvent([tick, 'core', e.a]); break;
        case EV.MECH_RESPAWN: this.#addEvent([tick, 'respawn', e.a]); break;
        case EV.ROUND_END: this.#addEvent([tick, 'end', e.a, e.b, e.c]); break;
        default: break;
      }
    }
  }

  frame(dt, runMs) {
    if (!this.active || !(dt > 0)) return;
    const p = this.perf;
    const ms = dt * MS;
    p.frames++;
    p.sumMs += ms;
    const bin = Math.floor(ms);
    if (bin >= p.hist.length - 1) { p.hist[p.hist.length - 1]++; p.overflowSum += ms; p.overflowCount++; } else p.hist[bin]++;
    const t = this.ticksSinceFrame;
    if (t > 0) {
      p.tickMs += runMs;
      p.tickCount += t;
      if (runMs / t > p.tickMsMax) p.tickMsMax = runMs / t;
      this.ticksSinceFrame = 0;
    }
  }

  pause() {
    if (!this.active || this.pausedAt) return;
    this.pausedAt = performance.now();
    this.pausedTick = this.sim.tick;
    this.counters[C.pause]++;
  }

  resume() {
    if (!this.active || !this.pausedAt) return;
    if (this.pauses.length < TESTER.maxPauses) this.pauses.push([this.pausedTick, Math.round(performance.now() - this.pausedAt)]);
    this.pausedAt = 0;
  }

  #noteError(msg, src) {
    if (!this.active || this.errors.length >= TESTER.maxErrors) return;
    this.errors.push({ t: Math.round(performance.now() - this.t0), msg: String(msg).slice(0, TESTER.errorMsgChars), src: String(src).slice(0, TESTER.errorMsgChars) });
    this.errorsDirty = true;
  }

  // ------------------------------------------------------------ parts / end

  #delta(final = false) {
    const d = { cols: {}, inp: {} };
    for (const { key, buf } of this.cols) { const a = buf.drain(); if (a) d.cols[key] = a; }
    if (this.evFlushed < this.events.length) { d.ev = this.events.slice(this.evFlushed); this.evFlushed = this.events.length; }
    if (this.rejFlushed < this.rejected.length) { d.rej = this.rejected.slice(this.rejFlushed); this.rejFlushed = this.rejected.length; }
    if (this.pauseFlushed < this.pauses.length) { d.pauses = this.pauses.slice(this.pauseFlushed); this.pauseFlushed = this.pauses.length; }
    if (this.hashFlushed < this.hashes.length) { d.hashes = this.hashes.slice(this.hashFlushed); this.hashFlushed = this.hashes.length; }
    if (this.ctlFlushed < this.controlLog.length) { d.ctl = this.controlLog.slice(this.ctlFlushed); this.ctlFlushed = this.controlLog.length; }
    for (let i = 0; i < this.n; i++) {
      const bytes = this.encoders[i]?.bytes.drain(final);
      if (bytes) d.inp[i] = toBase64(bytes);
    }
    d.cnt = Array.from(this.counters);
    const p = this.perf;
    d.perf = { frames: p.frames, sumMs: p.sumMs, hist: p.hist.slice(), overflowMs: p.overflowCount > 0 ? p.overflowSum / p.overflowCount : 0,
      tickMs: p.tickMs, tickCount: p.tickCount, tickMsMax: p.tickMsMax };
    if (this.errorsDirty) { d.errors = this.errors.slice(); this.errorsDirty = false; }
    return d;
  }

  /** Writes the delta since the last flush into the store (also called every TESTER.flushSeconds and when the page hides) */
  flush() {
    if (!this.active) return this.chain;
    const d = this.#delta();
    this.memParts.push(d);
    const seq = ++this.seq;
    this.chain = this.chain.then(() => this.store.addPart(this.id, seq, d)).catch((err) => console.warn('[crew] tester: flush failed', err));
    return this.chain;
  }

  #stopListening() {
    clearInterval(this.timer);
    this.timer = 0;
    window.removeEventListener('error', this.onError);
    window.removeEventListener('unhandledrejection', this.onRejection);
    document.removeEventListener('visibilitychange', this.onHide);
    window.removeEventListener('pagehide', this.onPageHide);
  }

  /**
   * Closes the game. `reason` TESTER_END.FINISHED (the round was decided) or QUIT. Resolves to a handle
   * { id, log, bytes, name } or null when it fails (never rejects).
   */
  async end(reason, sim = this.sim) {
    if (!this.active || this.ended) return null;
    this.resume();
    this.ended = true;
    this.active = false;   // the hooks stop recording from here on
    this.#stopListening();
    const endedAt = isoNow();
    const stats = sim.mechs.map((m) => { const o = {}; for (const k of STAT_KEYS) o[k] = Math.round(m.stats[k] ?? 0); return o; });
    const resultName = sim.result === RESULT.WIN ? 'win' : sim.result === RESULT.LOSE ? 'lose' : 'none';
    const result = { result: resultName, winnerTeam: sim.winnerTeam, timedOut: sim.timedOut === true, over: sim.phase === PHASE.OVER,
      wave: sim.defense?.wave ?? null, seconds: Math.round(sim.tick / sim.hz) };
    const last = this.replayable ? [sim.tick, sim.stateHash()] : null;
    const d = this.#delta(true);
    d.tail = { end: reason, endedAt, result, stats, durationTicks: sim.tick, finalHash: last };
    this.memParts.push(d);
    if (last && this.memParts[0].head.replay) this.memParts[0].head.replay.finalHash = last;
    try {
      const log = assembleLog(this.memParts);
      if (last && log.replay) log.replay.finalHash = last;
      const bytes = await encodeLog(log);
      const meta = { ...this.meta, end: reason, endedAt, bytes: bytes.length };
      await this.chain;
      await this.store.close(this.id, meta, bytes);
      this.memParts = [];
      return { id: this.id, log, bytes, name: logFileName({ ...meta, startedAt: this.startedAt }), meta };
    } catch (err) {
      console.warn('[crew] tester: closing the log failed', err);
      return null;
    }
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.#stopListening();
    this.active = false;
    this.memParts = [];
  }
}
