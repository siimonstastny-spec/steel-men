// Steel Men – co-op campaign session [K7-net] (docs/notes/k7-net.md, docs/blocks/K7-rozhodnuti.md §1–5).
// Network side of the two-player campaign on top of Lobby in mode 'coop' and the ordinary lockstep. The UI
// (src/ui/campaign/CoopLobby.js) and main.js build against this API:
//
//   const s = await CoopSession.host({ transport, name, avatarImg, gameName, visibility, password, code?, continueFrom?, signal? })
//   const s = await CoopSession.join(code, { transport, name, avatarImg, password, signal? })
//   CoopSession.pendingResume() → null | { role, code, choice, name, gen, gameName, password }  (sessionStorage, after the
//     Next / Retry reload; host() / join() with that code resume by themselves: retries, same choice, ready cleared)
//   CoopSession.clearResume()
//   s.role 'host'|'guest' (network role), s.code, s.selfId, s.lobby
//   s.state { phase: 'lobby'|'briefing'|'starting'|'playing', partner: {name, playerId}|null, choice: {campaignId, missionId,
//     difficulty, tutorial?}|null, ready: {host, guest}, versionOk: bool|null, hostProgress, isContinue, error: i18nKey|null }
//   [UPR2b] choice.tutorial (bool) = the host's tutorial switch, a start choice like the difficulty → campaign.tutorial
//     (needs Lobby.cleanCoopChoice to keep the field; without it both clients start with the tutorial off – still in sync)
//   host: setChoice(choice), setHostProgress(obj), canStart() → null|i18nKey, await start(), requestNext(missionId), requestRetry()
//   both: setReady(bool), onChange(fn(state)) / onStart(fn(info)) / onError(fn(key)) → unsubscribe, await leave()
//   onStart info = Lobby onStart info + info.coop = { role, gen, choice, session, campaign: { campaignId, missionId, mission, difficulty, coop: true, tutorial } }
//     info.coop.role = the co-op SEAT this client plays: 'host' = side A (lobby seat 0), 'guest' = side B (seat 1). Equal to
//     the network role, except in a continue lobby where the host swapped the seats (moveSeat). Each client loads the
//     mission JSON itself (the data fingerprint guarantees the same file); a continued match takes it from the save.
//   coopMatchInfo(info, def) → { lockstep: { players, localTeam, aiTeams, hostId, dropPolicy, startTick }, settings }
//   loadCoopDef(mission) → validated MissionDef ({ coop: true }) for coopMatchInfo
// Next / Retry (K7 decision 1): the host sends { op: 'coopGo', gen, choice } on the 'lobby' topic (unused by the lockstep)
// until the guest acknowledges ({ op: 'coopAck', gen }) or COOP_GO_TIMEOUT_MS passes; both store the resume and reload.
// The host re-creates the lobby under the same code with generation gen; the guest's join ignores states of other
// generations (the old host tab may still be listed).
import { Lobby, cleanCoopChoice, cleanCoopProgress, normalizeCode } from './Lobby.js';
import { t } from '../i18n/i18n.js';
import { coopTeams } from '../game/scenario/coop/coopSeats.js'; // [K7 W3] pure functions over a MissionDef
import { COOP } from '../config.js';

// Constants: config.js COOP
const RESUME_KEY = COOP.resumeKey;               // sessionStorage key of the reload resume
const RESUME_MAX_AGE_MS = COOP.resumeMaxAgeMs;   // an older resume is ignored (stale tab)
const RESUME_TIMEOUT_MS = COOP.resumeTimeoutMs;  // reconnect attempts after the reload give up after this
const RESUME_RETRY_MS = COOP.resumeRetryMs;      // pause between two reconnect attempts
const GO_REPEAT_MS = COOP.goRepeatMs;            // the host's Next / Retry notice is re-sent this often…
const GO_TIMEOUT_MS = COOP.goTimeoutMs;          // …until the guest acknowledges or this passes (then the host reloads anyway)
const RELOAD_DELAY_MS = COOP.reloadDelayMs;      // the guest's acknowledgement gets out before its reload
const ACK_REPEAT = COOP.ackRepeat;               // acknowledgements sent by the guest
const GO_TOPIC = 'lobby';          // existing topic; nobody listens to it during the match except this session
const ROLE_SEAT = { host: 0, guest: 1 }; // lobby seat of a co-op side (A / B)
const PASSWORD_MAX = COOP.resumePasswordMax;     // longest password kept for the resume
/** join() failures a retry cannot fix */
const FATAL_JOIN_KEYS = new Set(['lobby.error.badCode', 'lobby.error.simVersion', 'lobby.error.dataVersion', 'lobby.error.wrongMode', 'lobby.error.kicked', 'lobby.error.full', 'lobby.error.passwordOrGone']);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const keyError = (key) => Object.assign(new Error(t(key)), { key });
const keyOf = (err, fallback = 'lobby.error.generic') => (typeof err?.key === 'string' ? err.key : fallback);

function storage() {
  try { return globalThis.sessionStorage ?? null; } catch { return null; }
}

function storeResume(r) {
  try { storage()?.setItem(RESUME_KEY, JSON.stringify({ ...r, at: Date.now() })); } catch { /* the players re-join by hand */ }
}

/** Resume of this role for this code (or null) */
function matchResume(role, code) {
  const r = CoopSession.pendingResume();
  return r && r.role === role && normalizeCode(r.code) === normalizeCode(code) ? r : null;
}

/** Repeats attempt() until it succeeds, a fatal error, the signal or RESUME_TIMEOUT_MS */
async function withRetry(attempt, signal) {
  const until = Date.now() + RESUME_TIMEOUT_MS;
  for (;;) {
    if (signal?.aborted) throw keyError('net.continue.error.cancelled');
    try {
      return await attempt();
    } catch (err) {
      if (FATAL_JOIN_KEYS.has(err?.key)) throw err;
      if (Date.now() + RESUME_RETRY_MS >= until) throw keyError('coop.error.resumeTimeout');
      await sleep(RESUME_RETRY_MS);
    }
  }
}

/** Mission JSON of a choice: the campaign's `file` for the mission id, else the id itself */
async function loadCoopMission({ campaignId, missionId }) {
  const { loadCampaign, loadMissionJson } = await import('../game/scenario/MissionLoader.js');
  let file = missionId;
  if (campaignId) {
    const c = await loadCampaign(campaignId);
    const m = Array.isArray(c?.missions) ? c.missions.find((x) => x?.id === missionId) : null;
    if (typeof m?.file === 'string' && m.file) file = m.file;
  }
  return (await loadMissionJson(file)) ?? (file !== missionId ? loadMissionJson(missionId) : null);
}

export class CoopSession {
  /** @private use CoopSession.host / CoopSession.join */
  constructor(lobby, { role, name = '', password = '', gameName = '' }) {
    this.lobby = lobby;
    this.role = role;
    this.code = lobby.state?.code ?? null;
    this.name = name;
    this.password = typeof password === 'string' ? password.slice(0, PASSWORD_MAX) : '';
    this.gameName = typeof gameName === 'string' ? gameName : '';
    this.gen = lobby.coopGen ?? 0;
    this.state = { phase: 'lobby', partner: null, choice: null, ready: { host: false, guest: false }, versionOk: role === 'guest' ? true : null, hostProgress: null, isContinue: false, error: null };
    this.info = null;            // onStart info once the match started
    this.starting = false;
    this.started = false;
    this.closed = false;
    this.going = false;          // Next / Retry in progress (reload pending)
    this.goAcked = false;
    this.goGen = null;           // host: generation of the Next / Retry notice
    this.goTimer = null;
    this.reloadTimer = null;
    this.goUnsub = null;
    this.changeListeners = new Set();
    this.startListeners = new Set();
    this.errorListeners = new Set();
    this.unsubs = [
      lobby.onChange(() => this.#refresh()),
      lobby.onStart((info) => { this.#onLobbyStart(info); }),
    ];
    if (lobby.isHost) this.unsubs.push(lobby.channel?.onPeers?.(() => this.#refresh()) ?? (() => {})); // a misfit peer: versionOk
    this.#refresh();
  }

  // ---------- creation ----------

  /** Host: new co-op lobby (or the same code again after Next / Retry, or a saved co-op mission: continueFrom) */
  static async host({ transport, name, avatarImg, gameName, visibility, password, code = null, continueFrom = null, choice = null, signal = null } = {}) {
    const resume = code ? matchResume('host', code) : null;
    const create = async () => {
      const lobby = new Lobby(transport);
      try {
        await lobby.create({
          name, avatarImg, gameName, visibility, password, continueFrom, mode: 'coop', code: code ?? null,
          coop: { choice: resume?.choice ?? choice, gen: resume?.gen ?? 0 },
        });
      } catch (err) {
        await lobby.leave().catch(() => {});
        throw err;
      }
      return lobby;
    };
    const lobby = resume ? await withRetry(create, signal) : await create();
    if (resume) CoopSession.clearResume();
    return new CoopSession(lobby, { role: 'host', name, password, gameName });
  }

  /** Guest: joins a co-op lobby; after Next / Retry (pending resume of this code) it retries until the host is back */
  static async join(code, { transport, name, avatarImg, password, signal = null } = {}) {
    const resume = matchResume('guest', code);
    const attempt = async () => {
      const lobby = new Lobby(transport);
      await lobby.join(code, { name, avatarImg, password, mode: 'coop', gen: resume?.gen ?? null }); // leaves by itself on failure
      return lobby;
    };
    const lobby = resume ? await withRetry(attempt, signal) : await attempt();
    if (resume) CoopSession.clearResume();
    return new CoopSession(lobby, { role: 'guest', name, password });
  }

  /** Resume stored by Next / Retry before the reload (this tab only, at most RESUME_MAX_AGE_MS old) */
  static pendingResume() {
    let r = null;
    try { r = JSON.parse(storage()?.getItem(RESUME_KEY) ?? 'null'); } catch { r = null; }
    if (!r || typeof r !== 'object') return null;
    const fresh = Number.isFinite(r.at) && Date.now() - r.at <= RESUME_MAX_AGE_MS;
    if (!fresh || (r.role !== 'host' && r.role !== 'guest') || !normalizeCode(r.code)) { CoopSession.clearResume(); return null; }
    return {
      role: r.role, code: normalizeCode(r.code), choice: cleanCoopChoice(r.choice), name: typeof r.name === 'string' ? r.name : '',
      gen: Number.isInteger(r.gen) ? r.gen : 0, gameName: typeof r.gameName === 'string' ? r.gameName : '',
      password: typeof r.password === 'string' ? r.password : '',
    };
  }

  static clearResume() {
    try { storage()?.removeItem(RESUME_KEY); } catch { /* nothing stored */ }
  }

  // ---------- API ----------

  get selfId() { return this.lobby?.selfId ?? null; }

  onChange(fn) { this.changeListeners.add(fn); return () => this.changeListeners.delete(fn); }
  onStart(fn) { this.startListeners.add(fn); return () => this.startListeners.delete(fn); }
  onError(fn) { this.errorListeners.add(fn); return () => this.errorListeners.delete(fn); }

  /** Host: mission + difficulty; clears both ready flags (phase 'briefing') */
  setChoice(choice) {
    if (this.role !== 'host' || this.started) return Promise.resolve();
    return this.lobby.setCoopChoice(choice);
  }

  /** Host: own CampaignProgress ({ [campaignId]: progress(c) }) for the mission map both see */
  setHostProgress(obj) {
    if (this.role !== 'host' || this.started) return;
    this.lobby.setCoopProgress(obj);
  }

  setReady(ready) {
    if (this.started) return Promise.resolve();
    return this.lobby.setReady(!!ready);
  }

  /** Host: null when the game can start, else the i18n key of the reason */
  canStart() {
    if (this.role !== 'host') return 'lobby.error.hostOnly';
    if (this.started || this.starting) return 'lobby.status.waiting';
    return this.lobby.startProblem();
  }

  /** Host: starts the mission for both (onStart on both clients once the mission JSON is loaded) */
  async start() {
    const problem = this.canStart();
    if (problem) throw keyError(problem);
    this.starting = true;
    this.#refresh();
    try {
      await this.lobby.start();
    } catch (err) {
      this.starting = false;
      this.#fail(keyOf(err, 'net.continue.error.generic'));
      throw err?.key ? err : Object.assign(err ?? new Error(), { key: keyOf(err, 'net.continue.error.generic') });
    }
  }

  /** Host, after a mission: both reload into the same lobby with the next mission chosen. false = not possible now */
  requestNext(missionId) {
    const c = this.#currentChoice();
    return c ? this.#go({ ...c, missionId }) : false;
  }

  /** Host, after a mission: both reload into the same lobby with the same mission chosen */
  requestRetry() {
    const c = this.#currentChoice();
    return c ? this.#go(c) : false;
  }

  /** Leaves the lobby (after the start: only stops listening, the match keeps the channel) */
  async leave() {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.goTimer);
    clearTimeout(this.reloadTimer);
    this.goTimer = null;
    this.reloadTimer = null;
    for (const u of this.unsubs) { try { u(); } catch { /* gone */ } }
    this.unsubs = [];
    try { this.goUnsub?.(); } catch { /* gone */ }
    this.goUnsub = null;
    this.changeListeners.clear();
    this.startListeners.clear();
    this.errorListeners.clear();
    await this.lobby?.leave();
  }

  // ---------- internals ----------

  #emit(set, value) {
    for (const fn of [...set]) { try { fn(value); } catch (err) { console.error('[coop] listener failed', err); } }
  }

  #fail(key) {
    this.state = { ...this.state, error: key };
    this.#emit(this.changeListeners, this.state);
    this.#emit(this.errorListeners, key);
  }

  /** Lobby state → session state (onChange only when something changed) */
  #refresh() {
    if (this.closed) return;
    const lobby = this.lobby;
    const st = lobby.state;
    if (!st) return;
    const co = st.settings?.coop ?? {};
    const me = this.selfId;
    const partnerSeat = st.seats.slice(0, ROLE_SEAT.guest + 1).find((s) => s.controller === 'human' && s.playerId && s.playerId !== me);
    let versionOk = this.state.versionOk;
    if (this.role === 'host') {
      if (partnerSeat) versionOk = true;
      else {
        // a co-op peer that is not seated because of other data / game version
        // (generation: a joiner that never accepted our state has none yet; an old tab of an earlier page has another)
        const misfit = (lobby.channel?.peers?.() ?? []).some((p) => p.id !== me && p.presence?.mode === 'coop' && (p.presence?.gen ?? st.coopGen) === st.coopGen
          && (p.presence?.fp !== st.dataFp || p.presence?.sim !== st.simVersion));
        versionOk = misfit ? false : null;
      }
    }
    let error = this.state.error;
    if (st.hostLeft && !this.started) error = 'net.continue.error.hostLeft';
    else if (st.kicked === true) error = 'lobby.error.kicked';
    // [QA-K7 1] a misfit peer (other data) is shown by versionOk === false only: never an error, the host's lobby stays
    const choice = co.choice ?? null;
    const next = {
      phase: this.started ? 'playing' : this.starting ? 'starting' : choice ? 'briefing' : 'lobby',
      // [QA-K7 5] avatarImg = the partner's thumbnail from its presence ('' = silhouette)
      partner: partnerSeat ? { name: partnerSeat.nickname ?? '', playerId: partnerSeat.playerId, avatarImg: lobby.avatarOf(partnerSeat.playerId) } : null,
      choice,
      ready: { host: !!co.ready?.host, guest: !!co.ready?.guest },
      versionOk,
      hostProgress: co.hostProgress ?? null,
      isContinue: lobby.isContinue,
      error,
    };
    if (JSON.stringify(next) === JSON.stringify(this.state)) return;
    const was = this.state.error;
    this.state = next;
    this.#emit(this.changeListeners, next);
    if (next.error && next.error !== was) this.#emit(this.errorListeners, next.error);
  }

  /** Lobby started: mission JSON (own load, or from the save), info.coop, then onStart */
  async #onLobbyStart(info) {
    this.starting = true;
    this.#refresh();
    const mySeat = info.seats.find((s) => s.controller === 'human' && s.playerId === info.selfId)?.team;
    const role = mySeat === ROLE_SEAT.guest ? 'guest' : 'host';
    const gen = Number.isInteger(info.coop?.gen) ? info.coop.gen : this.gen;
    let campaign = null;
    try {
      if (info.continue) {
        const c = info.continue.save?.settings?.campaign;
        // [UPR2b] tutorial: the saved start choice
        if (c?.mission) campaign = { campaignId: c.campaignId ?? null, missionId: c.missionId, mission: c.mission, difficulty: c.difficulty, coop: true, tutorial: c.tutorial === true };
      } else {
        const choice = cleanCoopChoice(info.coop?.choice);
        const mission = choice ? await loadCoopMission(choice) : null;
        // [UPR2b] tutorial: the host's published choice (both clients read the same lobby state → the same simulation)
        if (mission) campaign = { ...choice, mission, coop: true, tutorial: choice.tutorial === true };
      }
    } catch (err) {
      console.error('[coop] mission load failed', err);
    }
    if (this.closed) return;
    if (!campaign) { this.starting = false; this.#fail('coop.error.mission'); return; }
    const choice = { campaignId: campaign.campaignId, missionId: campaign.missionId, difficulty: campaign.difficulty, tutorial: campaign.tutorial === true };
    info.coop = { role, gen, choice, campaign, session: this }; // session: main.js calls requestNext / requestRetry on it
    this.info = info;
    this.gen = gen;
    this.hostId = info.hostId;
    this.channel = info.channel;
    this.goUnsub = info.channel?.on?.(GO_TOPIC, (m) => this.#onGoMessage(m)) ?? null;
    this.started = true;
    this.starting = false;
    this.#refresh();
    // [QA-K7 12] the lobby is over: its listeners (state, start, the host's peer watch) go; only goUnsub stays for Next / Retry
    for (const u of this.unsubs) { try { u(); } catch { /* gone */ } }
    this.unsubs = [];
    this.#emit(this.startListeners, info);
  }

  #currentChoice() {
    if (this.role !== 'host' || !this.info || this.going || this.closed) return null;
    return cleanCoopChoice(this.info.coop?.choice);
  }

  #resumeOf(role, choice, gen) {
    return { role, code: this.code, choice, gen, name: this.name, gameName: this.gameName, password: this.password };
  }

  /** Host: Next / Retry – store the resume, tell the guest until it acknowledges (or time is up), reload */
  #go(choice) {
    const c = cleanCoopChoice(choice);
    if (!c || !this.channel) return false;
    this.going = true;
    const gen = this.gen + 1;
    storeResume(this.#resumeOf('host', c, gen));
    const msg = { op: 'coopGo', gen, choice: c };
    const startedAt = Date.now();
    const send = () => { try { this.channel.send(GO_TOPIC, msg); } catch { /* the reload still happens */ } };
    this.goGen = gen;
    send();
    this.goTimer = setInterval(() => {
      if (this.goAcked || Date.now() - startedAt >= GO_TIMEOUT_MS) this.#reload();
      else send();
    }, GO_REPEAT_MS);
    return true;
  }

  #onGoMessage({ from, data }) {
    if (this.closed || !data || typeof data !== 'object') return;
    if (this.role === 'host') {
      if (this.going && data.op === 'coopAck' && data.gen === this.goGen && from !== this.selfId) { this.goAcked = true; this.#reload(); }
      return;
    }
    if (data.op !== 'coopGo' || from !== this.hostId || !Number.isInteger(data.gen) || data.gen <= this.gen) return;
    const c = cleanCoopChoice(data.choice);
    if (!c) return;
    for (let i = 0; i < ACK_REPEAT; i++) { try { this.channel.send(GO_TOPIC, { op: 'coopAck', gen: data.gen }); } catch { /* host reloads on its timeout */ } }
    if (this.going) return;
    this.going = true;
    storeResume(this.#resumeOf('guest', c, data.gen));
    this.reloadTimer = setTimeout(() => this.#reload(), RELOAD_DELAY_MS);
  }

  #reload() {
    clearInterval(this.goTimer);
    this.goTimer = null;
    globalThis.location?.reload?.();
  }
}

// ---------- match setup (main.js) ----------

/** Teams of the two co-op sides: A = the human player side, B = the side with coopOf (W3 coopTeams; same rule as fallback) */
export function coopTeamsOf(def) {
  const w3 = coopTeams(def);
  if (w3) return w3;
  const sides = def?.sides ?? [];
  const human = (s) => s.seat === 'human' || s.controller === 'human';
  const a = sides.find((s) => s.role === 'player' && human(s) && !s.coopOf) ?? sides.find((s) => human(s) && !s.coopOf);
  const b = sides.find((s) => s.coopOf && (!a || s.coopOf === a.id)) ?? sides.find((s) => human(s) && s !== a);
  return { a: a?.team ?? null, b: b?.team ?? null };
}

/** Validated co-op MissionDef of a mission JSON (same registrations as main.js prepareCampaign) */
export async function loadCoopDef(mission) {
  const [{ loadCampaignData, validateMission }] = await Promise.all([
    import('../game/scenario/MissionLoader.js'),
    import('../game/scenario/k3b/index.js'),
    import('../game/scenario/k3a/index.js'),
    import('../game/scenario/k5/index.js'), // [K6] the same registrations as main.js prepareCampaign (k5 was missing)
    import('../game/scenario/k6/index.js'),
    import('../game/scenario/k9/index.js'),
    import('../game/scenario/k10/index.js'),
    import('../game/scenario/k8/index.js'),
  ]);
  const { def, errors } = validateMission(mission, await loadCampaignData(), { coop: true });
  if (!def) throw Object.assign(new Error(errors.join('; ')), { key: 'coop.error.mission' });
  if (!coopTeams(def)) throw Object.assign(new Error('co-op sides missing'), { key: 'coop.error.mission' }); // [QA-K7 11] no A/B pair
  if (errors.length) console.warn('[coop] mission warnings', errors);
  return def;
}

/**
 * Lockstep options and startGame settings of a co-op match. Lobby seat 0 plays side A, seat 1 side B (mission teams
 * from `def`); the AI seats of the mission run on the network host only; nobody is ever dropped.
 * @param {object} info  CoopSession onStart info
 * @param {object} def   loadCoopDef(info.coop.campaign.mission)
 */
export function coopMatchInfo(info, def) {
  const { a, b } = coopTeamsOf(def);
  const teamOfSeat = (seat) => (seat === ROLE_SEAT.guest ? b : a);
  const humans = (info.seats ?? []).filter((s) => s?.controller === 'human' && s.playerId);
  const players = humans.map((s) => ({ team: teamOfSeat(s.team), playerId: s.playerId, name: s.nickname ?? '' }));
  const mine = humans.find((s) => s.playerId === info.selfId);
  const localTeam = mine ? teamOfSeat(mine.team) : null;
  const aiTeams = (def?.sides ?? []).filter((s) => s.seat === 'ai').map((s) => s.team);
  const count = def?.sides?.length ?? 0;
  const avatarImgs = Array.from({ length: count }, () => '');
  humans.forEach((s) => { const team = teamOfSeat(s.team); if (Number.isInteger(team) && team < count) avatarImgs[team] = info.avatarImgs?.[s.team] ?? ''; });
  const isHost = info.selfId === info.hostId;
  return {
    lockstep: { players, localTeam, aiTeams, hostId: info.hostId, dropPolicy: 'never', startTick: info.continue ? info.continue.tick : 0 },
    settings: {
      multiplayer: true,
      campaign: info.coop.campaign,
      coopRole: info.coop.role,
      seed: info.seed,
      isHost,
      localTeam,
      avatarImgs,
    },
  };
}

export { cleanCoopChoice, cleanCoopProgress };
