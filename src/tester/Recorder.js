// Steel Men – tester mode recorder [TM1]. Collects the three layers of tester-format.md into small in-memory buffers that
// flush() turns into one piece for the store (Tester calls it every TESTER.flushSeconds, outside the tick):
//   A summary  – per team snapshot every TESTER.sampleTicks (columns), sparse unit / building counts by type, events
//   B UI trace – camera 2×/s, command counters (by type and device), rejected commands, pauses / speed, perf, JS errors
//   C replay   – new rows of commandBus.recorded / commandBus.checkpoints (what a save is made of)
// READ ONLY: the recorder never submits a command, never touches world.rng or any simulation object. Reads run once per tick
// (onTick: a few integer compares; a snapshot every sampleTicks) and once per frame (onFrame). No allocation per tick or
// frame (typed arrays / counters grow in blocks; flush() allocates once a minute). Real time lives here only (UI layer).
// Layers are named in docs/notes/tm1-tester.md.
import { TESTER, SIM } from '../config.js';
import { localTeam } from '../core/LocalPlayer.js';
import { gameSpeed } from '../game/GameSpeed.js';

const PERCENT_LOW = 0.01;          // "worst 1 %" of the frames
const MS_PER_SECOND = 1000;
const POS_SCALE = 10;              // camera positions to 0.1
const CAM_STRIDE = 4;              // tick, x, z, distance
const FPS_DECIMALS = 10;           // fps to 0.1
const TICK_MS_DECIMALS = 100;      // tick ms to 0.01
const FLAG_UNKNOWN = -1;           // population cap = none
const DEFAULT_TYPE_CAP = 32;

const finiteOr = (v, d) => (Number.isFinite(v) ? v : d);
const cut = (s) => String(s ?? '').slice(0, TESTER.errorMaxChars);

/** Sum of the numbers of a cost object { ore: 1, energy: 2 } (no allocation) */
function costSum(cost) {
  let n = 0;
  if (cost) for (const k in cost) n += Number(cost[k]) || 0;
  return n;
}

export class Recorder {
  constructor() {
    this.active = false;
    this.world = null;
    this.game = null;
    this.bus = null;
    this.teams = [];
    this.resources = [];
    this.names = [];                 // series names (per team)
    this.local = null;               // local team
    this.lists = [null, null, null, null]; // unit lists of one sample (reused)
    // counter keys of command types: { all, key, mouse, other, rejected } (a string is built once per type)
    this.counterKeys = new Map();
    this.onError = (e) => this.#noteError(e);
    this.onRejection = (e) => this.#noteError(e);
    this.onKey = () => { this.lastKeyAt = performance.now(); };
    this.onPointer = () => { this.lastPointerAt = performance.now(); };
    this.onSubmitCmd = (cmd) => this.#noteSubmit(cmd);
    this.onRejectedCmd = (tick, cmd) => this.#noteRejected(tick, cmd);
  }

  /**
   * Starts recording the running match (call after startSimulation: the command record is empty then).
   * @param {{ world: object, game: object, commandBus: object, recordReplay: boolean }} ctx
   */
  begin({ world, game, commandBus, recordReplay }) {
    this.dispose();
    this.world = world;
    this.game = game;
    this.bus = commandBus;
    this.recordReplay = recordReplay;
    this.match = game.match;
    this.teams = [...(this.match?.teams ?? Array.from({ length: game.playerCount ?? 2 }, (_, i) => i))];
    const eco = world.economy;
    this.resources = [...(eco?.resources ?? ['ore', 'energy'])];
    this.names = [
      ...this.resources, 'pop', 'popCap', 'mechs', 'vehicles', 'aircraft', 'crews', 'structures', 'army',
      ...this.resources.map((r) => `gathered.${r}`), ...this.resources.map((r) => `spent.${r}`),
      'killsU', 'killsS', 'lost', 'research', 'crewsInMechs', // crews = squads outside mechs; crewsInMechs = squads operating a mech
    ];
    this.local = localTeam();
    const sampleSeconds = TESTER.sampleTicks / SIM.tickRate;
    // sample window: one flush interval of samples (the buffer grows in blocks when the game runs faster than real time)
    this.sampleCap = Math.ceil(TESTER.flushSeconds / sampleSeconds) + TESTER.bufferBlock;
    this.series = new Float64Array(this.sampleCap * this.teams.length * this.names.length);
    this.n = 0;
    this.sampleIndex = 0;
    // sparse counts by type
    this.types = [];                 // dictionary: type id → index
    this.typesSent = 0;
    this.unitTypeIndex = new Map();  // unitId → index (units)
    this.structTypeIndex = new Map();// unitId → index (buildings, key 's:<id>')
    this.typeCap = DEFAULT_TYPE_CAP;
    this.cur = this.teams.map(() => new Int32Array(this.typeCap));
    this.prev = this.teams.map(() => new Int32Array(this.typeCap));
    this.countRows = [];
    // events: team out, research (per tick compare, no allocation)
    this.events = [];
    this.outCount = this.match?.eliminated?.size ?? 0;
    this.outSeen = new Set(this.match?.eliminated ?? []);
    const rt0 = world.research?.teams;
    this.researchSeen = this.teams.map((team) => rt0?.[team]?.completed?.size ?? 0);
    this.researchKnown = this.teams.map((team) => new Set(rt0?.[team]?.completed ?? [])); // start research is not an event
    // UI trace
    this.cam = new Float64Array(TESTER.bufferBlock * CAM_STRIDE);
    this.camN = 0;
    this.camSent = 0;
    this.lastCamMs = -Infinity;
    this.lastCx = NaN; this.lastCz = NaN; this.lastCd = NaN;
    this.counters = {};
    this.counterKeys.clear();
    this.rejected = [];
    this.rejectedKept = 0;
    this.rejectedTotal = 0;
    this.pauses = [];
    this.pauseTick = -1;
    this.pauseStartMs = 0;
    this.speeds = [[0, gameSpeed.value]];
    this.lastSpeed = gameSpeed.value;
    this.errors = [];
    this.errorsKept = 0;
    this.errorsTotal = 0;
    this.lastFlushFrames = -1;
    this.lastKeyAt = -Infinity;
    this.lastPointerAt = -Infinity;
    this.frameHist = new Uint32Array(TESTER.perf.bins);
    this.frames = 0;
    this.frameMs = 0;
    this.lastFrameMs = 0;
    this.tickMsTotal = 0;
    this.tickCount = 0;
    this.tickMsMax = 0;
    // replay
    this.cmdSent = 0;
    this.cpSent = 0;
    this.seq = 0;
    this.lastTick = 0;
    this.active = true;
    // observers (passive; removed in dispose)
    window.addEventListener('error', this.onError);
    window.addEventListener('unhandledrejection', this.onRejection);
    window.addEventListener('keydown', this.onKey, { capture: true, passive: true });
    window.addEventListener('pointerdown', this.onPointer, { capture: true, passive: true });
    window.addEventListener('pointerup', this.onPointer, { capture: true, passive: true });
    this.bus.onSubmit = this.onSubmitCmd;
    this.bus.onRejected = this.onRejectedCmd;
  }

  /** Stops observing (listeners, bus hooks); buffered data stays for a last flush() */
  stop() {
    if (!this.active) return;
    this.active = false;
    this.#closePause();
    window.removeEventListener('error', this.onError);
    window.removeEventListener('unhandledrejection', this.onRejection);
    window.removeEventListener('keydown', this.onKey, { capture: true });
    window.removeEventListener('pointerdown', this.onPointer, { capture: true });
    window.removeEventListener('pointerup', this.onPointer, { capture: true });
    if (this.bus) {
      if (this.bus.onSubmit === this.onSubmitCmd) this.bus.onSubmit = null;
      if (this.bus.onRejected === this.onRejectedCmd) this.bus.onRejected = null;
    }
  }

  dispose() {
    this.stop();
    this.world = this.game = this.bus = this.match = null;
    this.series = null;
  }

  // ---------- once per tick ----------

  /** After every simulation tick (main.js simTick): events and, every sampleTicks, the summary snapshot */
  onTick(tick) {
    if (!this.active) return;
    this.lastTick = tick;
    const match = this.match;
    if (match?.eliminated && match.eliminated.size !== this.outCount) this.#noteOut(tick);
    const rt = this.world.research?.teams;
    if (rt) {
      for (let i = 0; i < this.teams.length; i++) {
        const size = rt[this.teams[i]]?.completed?.size ?? 0;
        if (size !== this.researchSeen[i]) this.#noteResearch(tick, i, rt[this.teams[i]].completed);
      }
    }
    if (tick % TESTER.sampleTicks === 0) this.#sample();
  }

  #noteOut(tick) {
    const m = this.match;
    this.outCount = m.eliminated.size;
    for (const team of m.eliminated) {
      if (this.outSeen.has(team)) continue;
      this.outSeen.add(team);
      this.events.push([tick, 'out', team, m.surrendered?.has(team) ? 1 : 0]);
    }
  }

  #noteResearch(tick, i, completed) {
    this.researchSeen[i] = completed.size;
    const known = this.researchKnown[i];
    for (const id of completed) {
      if (known.has(id)) continue;
      known.add(id);
      this.events.push([tick, 'research', this.teams[i], id]);
    }
  }

  #typeIndex(map, id, isStruct) {
    let idx = map.get(id);
    if (idx === undefined) {
      idx = this.types.length;
      this.types.push(isStruct ? `s:${id}` : id);
      map.set(id, idx);
      if (idx >= this.typeCap) this.#growTypes();
    }
    return idx;
  }

  #growTypes() {
    this.typeCap *= 2;
    const grow = (a) => { const b = new Int32Array(this.typeCap); b.set(a); return b; };
    this.cur = this.cur.map(grow);
    this.prev = this.prev.map(grow);
  }

  #sample() {
    const world = this.world;
    const eco = world.economy;
    const stats = this.match?.stats?.teams;
    const nTeams = this.teams.length;
    const nSeries = this.names.length;
    if (this.n >= this.sampleCap) this.#growSeries();
    const base = this.n * nTeams * nSeries;
    for (let ti = 0; ti < nTeams; ti++) this.cur[ti].fill(0);
    // one pass over the unit lists; per team accumulators are written straight into the column buffer
    const R = this.resources.length;
    const iMechs = R + 2; const iVeh = R + 3; const iAir = R + 4; const iCrew = R + 5; const iStruct = R + 6; const iArmy = R + 7;
    this.series.fill(0, base, base + nTeams * nSeries);
    const lists = this.lists;
    lists[0] = world.mechs; lists[1] = world.crews; lists[2] = world.vehicles; lists[3] = world.structures;
    for (let li = 0; li < lists.length; li++) {
      const list = lists[li];
      for (let i = 0; i < list.length; i++) {
        const u = list[i];
        if (u.destroyed || u.dead || u.removed) continue;
        const ti = this.#teamSlot(u.team);
        if (ti < 0) continue;
        const o = base + ti * nSeries;
        let col; let idx;
        if (li === 0) { col = iMechs; idx = this.#typeIndex(this.unitTypeIndex, 'mech', false); }
        else if (li === 1) { col = u.mech ? nSeries - 1 : iCrew; idx = this.#typeIndex(this.unitTypeIndex, 'crew', false); }
        else if (li === 2) { col = 'altitude' in u ? iAir : iVeh; idx = this.#typeIndex(this.unitTypeIndex, u.unitId ?? 'vehicle', false); }
        else {
          if (!u.complete) continue; // a building under construction is not counted
          col = iStruct; idx = this.#typeIndex(this.structTypeIndex, u.unitId ?? 'structure', true);
        }
        this.series[o + col] += 1;
        this.cur[ti][idx] += 1;
        if (li !== 3 && (u.weapons?.length ?? 0) > 0) this.series[o + iArmy] += costSum(u.stats?.cost);
      }
    }
    for (let ti = 0; ti < nTeams; ti++) {
      const team = this.teams[ti];
      const o = base + ti * nSeries;
      for (let r = 0; r < R; r++) this.series[o + r] = Math.round(eco?.amount?.(team, this.resources[r]) ?? 0);
      this.series[o + R] = eco?.populationUsed?.(team) ?? 0;
      this.series[o + R + 1] = finiteOr(eco?.populationCap?.(team), FLAG_UNKNOWN);
      this.series[o + iArmy] = Math.round(this.series[o + iArmy]);
      const st = stats?.[team];
      let c = iArmy + 1;
      for (let r = 0; r < R; r++) this.series[o + c++] = Math.round(st?.gathered?.[this.resources[r]] ?? 0);
      for (let r = 0; r < R; r++) this.series[o + c++] = Math.round(st?.spent?.[this.resources[r]] ?? 0);
      this.series[o + c++] = st?.kills?.units ?? 0;
      this.series[o + c++] = st?.kills?.structures ?? 0;
      let lost = 0;
      if (st?.lost) for (const k in st.lost) lost += st.lost[k];
      this.series[o + c++] = lost;
      this.series[o + c] = this.world.research?.teams?.[team]?.completed?.size ?? 0;
    }
    // sparse counts: a row [sampleIdx, team, idx, n, idx, n …] only when the vector changed since the last sample
    const typesNow = this.types.length;
    for (let ti = 0; ti < nTeams; ti++) {
      const a = this.cur[ti]; const b = this.prev[ti];
      let changed = false;
      for (let k = 0; k < typesNow; k++) if (a[k] !== b[k]) { changed = true; break; }
      if (!changed) continue;
      const row = [this.sampleIndex, this.teams[ti]];
      for (let k = 0; k < typesNow; k++) if (a[k]) row.push(k, a[k]);
      this.countRows.push(row);
      b.set(a);
    }
    this.n++;
    this.sampleIndex++;
  }

  #teamSlot(team) {
    for (let i = 0; i < this.teams.length; i++) if (this.teams[i] === team) return i;
    return -1;
  }

  #growSeries() {
    this.sampleCap += TESTER.bufferBlock;
    const bigger = new Float64Array(this.sampleCap * this.teams.length * this.names.length);
    bigger.set(this.series);
    this.series = bigger;
  }

  // ---------- once per frame ----------

  /**
   * Every rendered frame (main.js loop): camera (2×/s), pause / speed changes, frame times.
   * @param {number} tx camera target x  @param {number} tz  @param {number} dist camera distance
   * @param {boolean} paused game stands (menu pause, multiplayer pause)
   * @param {number} tickMsSum ms the frame's ticks took (0 = none)  @param {number} ticks ticks run this frame
   */
  onFrame(tx, tz, dist, paused, tickMsSum, ticks) {
    if (!this.active) return;
    const now = performance.now();
    const tick = this.lastTick;
    if (paused) {
      if (this.pauseTick < 0) { this.pauseTick = tick; this.pauseStartMs = now; }
    } else if (this.pauseTick >= 0) this.#closePause();
    if (gameSpeed.value !== this.lastSpeed) { this.lastSpeed = gameSpeed.value; this.speeds.push([tick, this.lastSpeed]); }
    if (!paused && this.lastFrameMs > 0) {
      const dt = now - this.lastFrameMs;
      if (dt <= TESTER.perf.maxFrameMs) {
        const bin = Math.min(TESTER.perf.bins - 1, Math.floor(dt / TESTER.perf.binMs));
        this.frameHist[bin]++;
        this.frames++;
        this.frameMs += dt;
      }
    }
    this.lastFrameMs = now;
    if (ticks > 0 && tickMsSum >= 0) {
      this.tickMsTotal += tickMsSum;
      this.tickCount += ticks;
      const per = tickMsSum / ticks;
      if (per > this.tickMsMax) this.tickMsMax = per;
    }
    if (now - this.lastCamMs >= TESTER.cameraEveryMs) {
      this.lastCamMs = now;
      const x = Math.round(tx * POS_SCALE) / POS_SCALE;
      const z = Math.round(tz * POS_SCALE) / POS_SCALE;
      const d = Math.round(dist * POS_SCALE) / POS_SCALE;
      if (x !== this.lastCx || z !== this.lastCz || d !== this.lastCd) {
        this.lastCx = x; this.lastCz = z; this.lastCd = d;
        if ((this.camN + 1) * CAM_STRIDE > this.cam.length) {
          const bigger = new Float64Array(this.cam.length + TESTER.bufferBlock * CAM_STRIDE);
          bigger.set(this.cam);
          this.cam = bigger;
        }
        const o = this.camN * CAM_STRIDE;
        this.cam[o] = tick; this.cam[o + 1] = x; this.cam[o + 2] = z; this.cam[o + 3] = d;
        this.camN++;
      }
    }
  }

  #closePause() {
    if (this.pauseTick < 0) return;
    this.pauses.push([this.pauseTick, Math.round(performance.now() - this.pauseStartMs)]);
    this.pauseTick = -1;
  }

  // ---------- counters, errors ----------

  #keysOf(type) {
    let k = this.counterKeys.get(type);
    if (!k) {
      k = { all: `cmd.${type}`, key: `cmd.${type}.key`, mouse: `cmd.${type}.mouse`, other: `cmd.${type}.other`, rejected: `rejected.${type}` };
      this.counterKeys.set(type, k);
    }
    return k;
  }

  #bump(name) { this.counters[name] = (this.counters[name] ?? 0) + 1; }

  /** A command the local human submitted (bus.onSubmit): counted by type and by device (the last key / pointer event) */
  #noteSubmit(cmd) {
    try { // never let the recorder cancel a game command
      if (!this.active || cmd.team !== this.local || this.bus.liveTeams.includes(cmd.team)) return;
      const k = this.#keysOf(cmd.type);
      const now = performance.now();
      const last = Math.max(this.lastKeyAt, this.lastPointerAt);
      const dev = now - last > TESTER.sourceWindowMs ? k.other : this.lastKeyAt >= this.lastPointerAt ? k.key : k.mouse;
      this.#bump(k.all);
      this.#bump(dev);
    } catch (err) { console.warn('[Tester]', err); }
  }

  #noteRejected(tick, cmd) {
    try {
      if (!this.active) return;
      this.#bump(this.#keysOf(cmd.type).rejected);
      this.rejectedTotal++;
      if (this.rejectedKept < TESTER.maxRejected) { this.rejectedKept++; this.rejected.push([tick, cmd.type]); }
    } catch (err) { console.warn('[Tester]', err); }
  }

  #noteError(e) {
    if (!this.active) return;
    this.errorsTotal++;
    if (this.errorsKept >= TESTER.maxErrors) return;
    this.errorsKept++;
    const reason = e.reason;
    const msg = e.message ?? (reason && (reason.message ?? String(reason)));
    const src = e.filename ? `${e.filename}:${e.lineno ?? 0}` : String(reason?.stack ?? '').split('\n')[1]?.trim() ?? '';
    this.errors.push({ t: this.lastTick, msg: cut(msg), src: cut(src) });
  }

  // ---------- flush ----------

  /**
   * Takes everything new since the last flush as one piece for the store (null when nothing is new). Allocates (once a
   * minute / at the end). The piece format is documented in Format.mergeChunks.
   */
  flush() {
    if (!this.world) return null;
    const bus = this.bus;
    const nTeams = this.teams.length;
    const nSeries = this.names.length;
    const chunk = { seq: this.seq, tick: this.lastTick, types: this.types.slice(this.typesSent) };
    let any = chunk.types.length > 0;
    this.typesSent = this.types.length;
    if (this.n > 0) {
      const teams = {};
      for (let ti = 0; ti < nTeams; ti++) {
        const cols = {};
        for (let k = 0; k < nSeries; k++) {
          const arr = new Array(this.n);
          for (let i = 0; i < this.n; i++) arr[i] = this.series[(i * nTeams + ti) * nSeries + k];
          cols[this.names[k]] = arr;
        }
        teams[this.teams[ti]] = cols;
      }
      chunk.samples = { n: this.n, teams };
      this.n = 0;
      any = true;
    }
    if (this.countRows.length) { chunk.counts = this.countRows; this.countRows = []; any = true; }
    if (this.events.length) { chunk.events = this.events; this.events = []; any = true; }
    if (this.camN > this.camSent) {
      chunk.cam = Array.from(this.cam.subarray(this.camSent * CAM_STRIDE, this.camN * CAM_STRIDE));
      this.camSent = this.camN;
      any = true;
    }
    if (this.rejected.length) { chunk.rejected = this.rejected; this.rejected = []; any = true; }
    if (this.pauses.length) { chunk.pauses = this.pauses; this.pauses = []; any = true; }
    if (this.speeds.length) { chunk.speeds = this.speeds; this.speeds = []; any = true; }
    if (this.errors.length) { chunk.errors = this.errors; this.errors = []; any = true; }
    if (this.recordReplay && bus) {
      if (bus.recorded.length > this.cmdSent) { chunk.cmds = bus.recorded.slice(this.cmdSent); this.cmdSent = bus.recorded.length; any = true; }
      if (bus.checkpoints.length > this.cpSent) { chunk.cps = bus.checkpoints.slice(this.cpSent); this.cpSent = bus.checkpoints.length; any = true; }
    }
    chunk.counters = { ...this.counters, rejectedTotal: this.rejectedTotal, errorsTotal: this.errorsTotal };
    chunk.perf = this.perfSnapshot();
    if (!any && this.frames === this.lastFlushFrames) return null; // nothing happened (the game stands)
    this.lastFlushFrames = this.frames;
    this.seq++;
    return chunk;
  }

  /** Frame / tick statistics so far */
  perfSnapshot() {
    const { bins, binMs } = TESTER.perf;
    let fpsLow1 = 0;
    if (this.frames > 0) {
      const need = Math.max(1, Math.ceil(this.frames * PERCENT_LOW));
      let acc = 0;
      let slowBin = 0;
      for (let i = bins - 1; i >= 0; i--) { acc += this.frameHist[i]; if (acc >= need) { slowBin = i; break; } }
      fpsLow1 = Math.round((MS_PER_SECOND / ((slowBin + 1) * binMs)) * FPS_DECIMALS) / FPS_DECIMALS;
    }
    return {
      frames: this.frames,
      fpsAvg: this.frameMs > 0 ? Math.round((this.frames * MS_PER_SECOND / this.frameMs) * FPS_DECIMALS) / FPS_DECIMALS : 0,
      fpsLow1,
      tickMsAvg: this.tickCount ? Math.round((this.tickMsTotal / this.tickCount) * TICK_MS_DECIMALS) / TICK_MS_DECIMALS : 0,
      tickMsMax: Math.round(this.tickMsMax * TICK_MS_DECIMALS) / TICK_MS_DECIMALS,
    };
  }

  get lastRecordedTick() { return this.lastTick; }
}
