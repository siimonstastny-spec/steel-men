// Steel Men – tester mode [TM1] (docs/notes/tm1-tester.md): one singleton `tester` that main.js calls and the UI reads.
//   tester.begin({ world, game })                    after startSimulation(seed) in startGame
//   tester.onTick(world.tick)                        after every simulation tick (once)
//   tester.onFrame(tx, tz, dist, paused, ms, ticks)  every rendered frame
//   await tester.end()                               leaving the match (quit): closes the record, waits for the writes
//   tester.recoverAbandoned()                        page start: games left open by a crash / closed tab → 'abandoned'
//   tester.setFeedback({ rating, note }) / await tester.download() / await tester.exportAll() / await tester.clearAll()
//   await tester.stats() / await tester.measure()    Settings count + size / size of the layers (console)
// Never throws into the game; off (Settings) = begin() returns at once: no listener, no sampling, no database.
// The record only READS the simulation (Recorder); real time and DOM live here (UI layer).
import { TESTER, SAVE, SIM, GAME_VERSION, SIM_VERSION } from '../config.js';
import { getSettings } from '../core/Profile.js';
import { getLanguage } from '../i18n/i18n.js';
import { commandBus } from '../game/commands/CommandBus.js';
import { testerMatchInfo, testerEndState, isRestoring } from '../game/SaveGame.js';
import { currentFingerprint } from '../core/SaveStore.js';
import { allianceOf } from '../game/Alliances.js';
import { Recorder } from './Recorder.js';
import { testStore } from './TestStore.js';
import { mergeChunks, packFile, fileName, bundleName, buildBundle, downloadBlob, newId } from './Format.js';

const MS_PER_SECOND = 1000;
const CAM_FIELDS = ['tick', 'x', 'z', 'dist'];
const CAM_STRIDE = CAM_FIELDS.length;
const DPR_DECIMALS = 100;

const clone = (v) => JSON.parse(JSON.stringify(v ?? null));
const lsGet = (key) => { try { return window.localStorage.getItem(key); } catch { return null; } };
const lsSet = (key, value) => { try { if (value === null) window.localStorage.removeItem(key); else window.localStorage.setItem(key, value); } catch { /* no storage */ } };

function detectInput() {
  try {
    if (navigator.getGamepads && Array.from(navigator.getGamepads()).some(Boolean)) return 'gamepad';
    if (window.matchMedia?.('(pointer: coarse)').matches && navigator.maxTouchPoints > 0) return 'touch';
  } catch { /* keep mouse */ }
  return 'mouse';
}

const openIds = () => { try { return JSON.parse(lsGet(TESTER.openKey) ?? '[]'); } catch { return []; } };
const setOpenIds = (ids) => lsSet(TESTER.openKey, ids.length ? JSON.stringify(ids) : null);

/** The file header (everything but the layers) of a started game */
function buildHeader(id, startedAt, info) {
  const s = info.settings;
  const players = info.players.map((p) => ({
    slot: p.team, team: allianceOf(p.team) ?? p.team, name: p.name, faction: p.race,
    kind: p.seat === 'ai' || p.seat === 'script' ? 'ai' : 'human', difficulty: s.aiDifficulty?.[p.team] ?? null, local: p.team === (s.localTeam ?? 0),
  }));
  const settings = clone(s);
  for (const k of TESTER.settingsKeys) delete settings[k];
  const mode = s.campaign ? 'campaign' : info.multiplayer ? 'mp' : 'skirmish';
  let graphics = null;
  try { graphics = clone(getSettings().graphics); } catch { /* no profile */ }
  return {
    format: TESTER.format, formatVersion: TESTER.formatVersion, game: TESTER.game,
    gameVersion: GAME_VERSION, simVersion: SIM_VERSION, fingerprint: '',
    id, startedAt, endedAt: null, end: null,
    player: { name: String(getSettings().nickname ?? ''), locale: getLanguage() },
    env: {
      ua: navigator.userAgent, screen: [window.screen?.width ?? 0, window.screen?.height ?? 0],
      dpr: Math.round((window.devicePixelRatio || 1) * DPR_DECIMALS) / DPR_DECIMALS, input: detectInput(),
      graphics, viewport: [window.innerWidth, window.innerHeight],
    },
    match: {
      mode, map: info.mapId, mapName: info.mapName, seed: s.seed ?? null, tickRate: SIM.tickRate, durationTicks: 0,
      ...(s.campaign ? { campaign: { campaignId: s.campaign.campaignId ?? null, missionId: s.campaign.missionId ?? null, difficulty: s.campaign.difficulty ?? null } } : {}),
      players, settings, result: null,
    },
  };
}

/** Result of the match as the file keeps it (the final per-team statistics included) */
function resultOf(r) {
  if (!r) return null;
  return { winner: r.winner ?? null, winners: clone(r.winners ?? []), reason: r.reason ?? null, scenario: clone(r.scenario ?? null), stats: clone(r.stats ?? null) };
}

/**
 * The finished .smtest object from the stored header (rec.meta) and the merged pieces.
 * @param {object} rec games record { meta, replayInfo }
 * @param {object} m   mergeChunks result
 * @param {{ end: string, endTick: number, result: object|null, endState: object|null, feedback: object }} x
 */
function compose(rec, m, x) {
  const h = rec.meta;
  const teams = Object.keys(m.seriesByTeam).map((id) => ({ id: Number(id), series: m.seriesByTeam[id] }));
  const ri = rec.replayInfo;
  return {
    ...h,
    endedAt: new Date().toISOString(),
    end: x.end,
    match: { ...h.match, durationTicks: x.endTick, result: x.result },
    summary: { sampleTicks: TESTER.sampleTicks, teams, types: m.types, counts: m.counts, events: m.events },
    ui: {
      camera: { stride: CAM_STRIDE, fields: CAM_FIELDS, data: m.cam },
      counters: m.counters, rejected: m.rejected, pauses: m.pauses, speeds: m.speeds, perf: m.perf ?? {}, errors: m.errors,
    },
    replay: ri ? {
      verified: false, saveFormat: SAVE.format, saveFormatVersion: SAVE.formatVersion,
      settings: ri.settings, liveTeams: ri.liveTeams, commands: m.cmds, pending: [], checkpoints: m.cps, end: x.endState,
    } : null,
    feedback: { rating: x.feedback?.rating ?? null, note: x.feedback?.note ?? '' },
  };
}

/** games record meta of a finished file: the header without the layers */
function metaOf(file) {
  const { summary, ui, replay, ...meta } = file; // eslint-disable-line no-unused-vars
  return meta;
}

class Tester {
  constructor() {
    this.recorder = new Recorder();
    this.session = null;          // latest session (open or closed); panels read it
    this.chain = Promise.resolve(); // store writes run one after another
    this.statsCache = null;       // { at, value } of stats()
    this.flushTimer = 0;
    this.feedbackTimer = 0;
    this.onHidden = () => { if (document.visibilityState === 'hidden') this.flush(); };
    this.onPageHide = () => this.flush(); // reload / closed tab: the piece is handed to IndexedDB before the page goes (best effort)
  }

  /** Is tester mode on in the settings? */
  enabled() { return getSettings().ui?.testerMode === true; }

  /** Is a game being recorded right now? */
  get recording() { return Boolean(this.session && !this.session.ended); }

  #enqueue(fn) {
    this.chain = this.chain.then(fn).catch((err) => console.warn('[Tester]', err));
    return this.chain;
  }

  // ---------- match start ----------

  /** Starts the record of the match that just started (after startSimulation). Closes the previous record. */
  begin({ world, game }) {
    try {
      const prev = this.session;
      if (prev && !prev.closing) this.close(prev.ended ? 'finished' : 'quit', prev); // the previous record first (its last piece is flushed synchronously)
      this.session = null; // a match that is not recorded must not show the previous game's rating panel
      if (!this.enabled() || isRestoring()) return;
      const info = testerMatchInfo();
      if (!info || info.testScene) return;
      const id = newId();
      const startedAt = new Date().toISOString();
      const header = buildHeader(id, startedAt, info);
      const recordReplay = commandBus.recording;
      const rec = {
        id, startedAt, open: true, size: 0, meta: header,
        replayInfo: recordReplay ? { settings: info.settings, liveTeams: info.liveTeams } : null,
      };
      this.session = {
        id, rec, game, ended: false, closing: false, closed: false, feedback: { rating: null, note: '' },
        endTick: 0, matchResult: null, endState: null, file: null, bytes: null,
      };
      this.recorder.begin({ world, game, commandBus, recordReplay });
      this.flushTimer = setInterval(() => this.flush(), TESTER.flushSeconds * MS_PER_SECOND);
      document.addEventListener('visibilitychange', this.onHidden);
      window.addEventListener('pagehide', this.onPageHide);
      lsSet(TESTER.usedKey, '1');
      setOpenIds([...openIds().filter((i) => i !== id), id]);
      this.#enqueue(async () => {
        await testStore.putGame(rec);
        try { header.fingerprint = await currentFingerprint(info.mapId); await testStore.putGame(rec); } catch { /* no fingerprint */ }
      });
    } catch (err) { console.warn('[Tester] begin', err); this.session = null; }
  }

  // ---------- running ----------

  onTick(tick) {
    const s = this.session;
    if (!s || s.ended) return;
    try {
      this.recorder.onTick(tick);
      const r = s.game?.match?.result;
      if (r) this.#matchEnded(s, tick, r);
    } catch (err) { console.warn('[Tester] tick', err); }
  }

  onFrame(tx, tz, dist, paused, tickMsSum, ticks) {
    const s = this.session;
    if (!s || s.ended) return;
    this.recorder.onFrame(tx, tz, dist, paused, tickMsSum, ticks);
  }

  /** The match result appeared in this tick: end state is read now (the world stands exactly here), the record closes right after the tick */
  #matchEnded(s, tick, result) {
    s.ended = true;
    s.endTick = tick;
    s.matchResult = resultOf(result);
    try { s.endState = testerEndState(); } catch (err) { console.warn('[Tester] end state', err); }
    this.recorder.events.push([tick, 'end', result.winner ?? -1, result.reason ?? '']);
    this.recorder.stop();
    setTimeout(() => this.close('finished', s), 0); // only this record (a new match may have begun meanwhile)
  }

  /** A new piece of the open game goes to the store (timer every flushSeconds, tab hidden, end) */
  flush() {
    const s = this.session;
    if (!s || s.closing || !this.recorder.world) return;
    try {
      const chunk = this.recorder.flush();
      const now = Date.now();
      if (chunk) { chunk.id = s.id; chunk.at = now; this.#enqueue(() => testStore.addChunk(chunk)); }
      // heartbeat even without new data (a paused game): another tab must not close it as abandoned
      s.rec.lastSeenAt = now;
      this.#enqueue(async () => { if (!s.closing) await testStore.putGame(s.rec); });
    } catch (err) { console.warn('[Tester] flush', err); }
  }

  // ---------- close ----------

  /**
   * Closes the record: last piece, then one gzip .smtest in the store, limits enforced. Safe to call twice.
   * @param {'finished'|'quit'} kind
   * @param {object} [s] the record to close (default: the latest)
   */
  close(kind, s = this.session) {
    if (!s) return this.chain;
    if (s.closing) return this.chain;
    s.closing = true;
    try {
      clearInterval(this.flushTimer);
      this.flushTimer = 0;
      document.removeEventListener('visibilitychange', this.onHidden);
      window.removeEventListener('pagehide', this.onPageHide);
      if (!s.ended) { // left the match without a result: end state of the world as it is
        s.ended = true;
        s.endTick = this.recorder.lastRecordedTick;
        try { s.endState = testerEndState(); } catch (err) { console.warn('[Tester] end state', err); }
        s.matchResult = resultOf(s.game?.match?.result);
        this.recorder.stop();
      }
      const chunk = this.recorder.flush();
      if (chunk) { chunk.id = s.id; chunk.at = Date.now(); this.#enqueue(() => testStore.addChunk(chunk)); }
    } catch (err) { console.warn('[Tester] close', err); }
    return this.#enqueue(() => this.#finalize(s, kind));
  }

  async #finalize(s, kind) {
    this.statsCache = null;
    const cur = await testStore.getGame(s.id);
    if (cur && !cur.open) { // closed meanwhile by another tab (abandoned): keep that file, drop the late pieces
      await testStore.deleteChunks(s.id);
      setOpenIds(openIds().filter((i) => i !== s.id));
      s.closed = true;
      return;
    }
    const chunks = await testStore.readChunks(s.id);
    const m = mergeChunks(chunks, {});
    if (!(s.endTick || m.lastTick)) { // no tick ever ran (loading screen, harness): nothing worth keeping
      await testStore.removeGame(s.id);
      setOpenIds(openIds().filter((i) => i !== s.id));
      s.closed = true;
      s.discarded = true;
      return;
    }
    const file = compose(s.rec, m, { end: kind, endTick: s.endTick || m.lastTick, result: s.matchResult, endState: s.endState, feedback: s.feedback });
    const bytes = await packFile(file);
    s.file = file;
    s.bytes = bytes;
    await testStore.putFile(s.id, bytes);
    await testStore.putGame({ id: s.id, startedAt: s.rec.startedAt, open: false, size: bytes.length, meta: metaOf(file) });
    await testStore.deleteChunks(s.id);
    setOpenIds(openIds().filter((i) => i !== s.id));
    s.closed = true;
    await this.#enforceLimits(s.id);
  }

  /** Oldest closed games go while there are more than maxGames or more than maxBytes (the game just closed stays) */
  async #enforceLimits(keepId) {
    const closed = (await testStore.listGames()).filter((g) => !g.open);
    let total = closed.reduce((n, g) => n + (g.size ?? 0), 0);
    while (closed.length > 1 && (closed.length > TESTER.maxGames || total > TESTER.maxBytes) && closed[0].id !== keepId) {
      const old = closed.shift();
      total -= old.size ?? 0;
      await testStore.removeGame(old.id);
    }
  }

  /** Leaving the match (main.js quit, before the reload): closes the record and waits until everything is written */
  async end() {
    try {
      if (!this.session) return;
      if (this.feedbackTimer) { clearTimeout(this.feedbackTimer); this.feedbackTimer = 0; this.#persistFeedback(this.session); }
      await this.close(this.session.ended ? 'finished' : 'quit');
    } catch (err) { console.warn('[Tester] end', err); }
  }

  // ---------- page start ----------

  /** Games left open (crash, closed tab) become 'abandoned' files. Touches the database only when a game was left open. */
  recoverAbandoned() {
    try {
      const ids = openIds().filter((i) => i !== this.session?.id);
      if (!ids.length) return Promise.resolve();
      return this.#enqueue(async () => {
        const stale = Date.now() - TESTER.abandonedAfterSeconds * MS_PER_SECOND;
        const keep = [];
        for (const rec of (await testStore.listGames()).filter((g) => g.open && g.id !== this.session?.id)) {
          const chunks = await testStore.readChunks(rec.id);
          const last = Math.max(Date.parse(rec.startedAt) || 0, rec.lastSeenAt ?? 0, ...chunks.map((c) => c.at ?? 0));
          if (last > stale) { keep.push(rec.id); continue; } // another tab still plays it
          const m = mergeChunks(chunks, {});
          if (!m.lastTick) { await testStore.removeGame(rec.id); continue; } // no tick ever ran: dropped
          this.statsCache = null;
          const file = compose(rec, m, { end: 'abandoned', endTick: m.lastTick, result: null, endState: null, feedback: rec.feedback });
          const bytes = await packFile(file);
          await testStore.putFile(rec.id, bytes);
          await testStore.putGame({ id: rec.id, startedAt: rec.startedAt, open: false, size: bytes.length, meta: metaOf(file) });
          await testStore.deleteChunks(rec.id);
          await this.#enforceLimits(rec.id);
        }
        const mine = this.session && !this.session.closed ? [this.session.id] : [];
        setOpenIds([...keep, ...mine]);
      });
    } catch (err) { console.warn('[Tester] recover', err); return Promise.resolve(); }
  }

  // ---------- feedback, download ----------

  /** Rating 1..ratingMax (or null) and a note of the latest game; written to the stored file a moment later */
  setFeedback({ rating, note } = {}) {
    const s = this.session;
    if (!s) return;
    if (rating !== undefined) s.feedback.rating = Number.isInteger(rating) && rating >= 1 && rating <= TESTER.ratingMax ? rating : null;
    if (note !== undefined) s.feedback.note = String(note).slice(0, TESTER.noteMaxChars);
    clearTimeout(this.feedbackTimer);
    this.feedbackTimer = setTimeout(() => { this.feedbackTimer = 0; this.#persistFeedback(s); }, TESTER.feedbackSaveDelayMs);
  }

  get feedback() { return this.session?.feedback ?? { rating: null, note: '' }; }

  /** Writes the feedback into the stored file once the game is closed (before that the closing includes it) */
  #persistFeedback(s) {
    this.#enqueue(async () => {
      if (!s.closed || !s.file) return;
      s.file.feedback = { rating: s.feedback.rating, note: s.feedback.note };
      s.bytes = await packFile(s.file);
      await testStore.putFile(s.id, s.bytes);
      await testStore.putGame({ id: s.id, startedAt: s.rec.startedAt, open: false, size: s.bytes.length, meta: metaOf(s.file) });
    });
  }

  /** A snapshot file of the game that is still open (closes nothing) */
  async #snapshot(s) {
    this.flush();
    await this.chain;
    const m = mergeChunks(await testStore.readChunks(s.id), {});
    return compose(s.rec, m, { end: 'quit', endTick: this.recorder.lastRecordedTick, result: resultOf(s.game?.match?.result), endState: null, feedback: s.feedback });
  }

  /** Downloads the latest game as one .smtest (also while it still runs) */
  async download() {
    try {
      const s = this.session;
      if (!s || s.discarded) return false;
      if (this.feedbackTimer) { clearTimeout(this.feedbackTimer); this.feedbackTimer = 0; this.#persistFeedback(s); }
      await this.chain;
      let file; let bytes;
      if (s.closed && s.file) { file = s.file; bytes = s.bytes; } else { file = await this.#snapshot(s); bytes = await packFile(file); }
      downloadBlob(new Blob([bytes], { type: TESTER.fileMime }), fileName(file));
      return true;
    } catch (err) { console.warn('[Tester] download', err); return false; }
  }

  // ---------- Settings ----------

  /** { count, bytes, persistent } of the stored games ({0, 0} without touching the database when it was never used) */
  async stats() {
    if (!lsGet(TESTER.usedKey)) return { count: 0, bytes: 0, persistent: true }; // never used: the database is not even created
    const c = this.statsCache;
    if (c && Date.now() - c.at < TESTER.statsCacheMs) return c.value; // Settings re-renders often; reset by close / clear / recover
    const games = (await testStore.listGames()).filter((g) => !g.open);
    const value = { count: games.length, bytes: games.reduce((n, g) => n + (g.size ?? 0), 0), persistent: await testStore.isPersistent() };
    this.statsCache = { at: Date.now(), value };
    return value;
  }

  /** One .smtests bundle of every closed game (the files are copied as they are stored). Resolves the number of games. */
  async exportAll() {
    await this.chain;
    const games = (await testStore.listGames()).filter((g) => !g.open);
    const parts = [];
    for (const g of games) { const bytes = await testStore.getFile(g.id); if (bytes) parts.push(bytes); }
    if (!parts.length) return 0;
    downloadBlob(buildBundle(parts), bundleName(parts.length));
    return parts.length;
  }

  /** Deletes every stored game (the open one keeps its pieces and is stored again when it closes) */
  async clearAll() {
    await this.chain;
    this.statsCache = null;
    await testStore.clearAll();
    setOpenIds(this.session && !this.session.closed ? [this.session.id] : []);
  }

  /** Console: size of every layer of the running (or last) game, JSON characters and gzip bytes */
  async measure() {
    const s = this.session;
    if (!s) return null;
    await this.chain;
    const file = s.closed && s.file ? s.file : await this.#snapshot(s);
    const out = {};
    for (const key of ['match', 'summary', 'ui', 'replay']) {
      const json = JSON.stringify(file[key] ?? null);
      out[key] = { json: json.length, gzip: (await packFile(file[key] ?? null)).length };
    }
    const whole = JSON.stringify(file);
    out.whole = { json: whole.length, gzip: (await packFile(file)).length };
    out.ticks = file.match.durationTicks;
    out.commands = file.replay?.commands?.length ?? 0;
    out.samples = file.summary.teams[0]?.series?.[Object.keys(file.summary.teams[0].series)[0]]?.length ?? 0;
    return out;
  }

  dispose() {
    clearInterval(this.flushTimer);
    clearTimeout(this.feedbackTimer);
    document.removeEventListener('visibilitychange', this.onHidden);
    window.removeEventListener('pagehide', this.onPageHide);
    this.recorder.dispose();
  }
}

export const tester = new Tester();
