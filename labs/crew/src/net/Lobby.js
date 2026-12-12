// STEEL MEN: Crew - room / lobby of a network match (block C7). The host creates a room with a short readable code,
// players join with the code; presence carries name, ready and the preferred team; the host owns the slots (1..8,
// two teams; active free slots = bots), publishes the lobby state and finally sends 'start' (seed, arena, mode,
// slots, data fingerprint). The lobby keeps the channel for the match: HostSession / ClientSession use lobby.channel.
// Not simulation code: real timers and the browser clock are fine here. Text for the UI only as i18n keys.
//
//   const lobby = await Lobby.host(transport, { name, mode, difficulty, sizes: [1, 1], loadout });   // lobby.code
//   const lobby = await Lobby.join(transport, code, { name, loadout });   // loadout = active workshop loadout or null
//   lobby.on('state', (state) => ...)    // { code, hostId, mode, difficulty, sizes, slots: [{ slot, peerId, name, ready }] }
//   lobby.on('start', (payload) => ...)  // matchSetup.readStartPayload shape (clients and host)
//   lobby.on('error', (i18nKey) => ...); lobby.on('left', (peerId) => ...)
//   lobby.setReady(true); lobby.setName('Pilot'); lobby.setTeam(1); lobby.setLoadout(loadout);
//   host: lobby.setOptions({ mode, difficulty, sizes }); lobby.assignSlot(peerId, slot);
//         lobby.start({ balance, arenaData, catalog })   // catalog: workshop loadouts (block C7c), null = default mechs
//   lobby.dispose();
// Security: the host accepts only 'hello' (and presence) from clients, size / rate limited and validated; clients
// accept 'lobby' / 'start' only from the pinned host.
// Block C7d: the lobby's messages prove only the reliable channel - the match runs over the fast path. The host
// probes every player there (LinkProbe); slots carry linked / ping / via (direct | relay) and Start refuses a player
// whose probe answers do not come (LOBBY_ERROR.unlinked).
// Block C20: the state also carries format ('teams' | 'ffa' = the mode's format; the host's menu sets it with the
// mode), players (free for all: slots 1..players active, no teams) and bots (false = only the humans play):
//   Lobby.host(transport, { mode: 'ffa', format: 'ffa', players: 6, bots: false }); lobby.setOptions({ players: 4, bots: true })
// Block C29a: the state carries `arena` = the host's map choice (RANDOM_ARENA or an arena id of the mode; clients show it).
// At start the host decides it to a concrete id (start({ arena })), which goes out in the start payload's `arena`:
//   lobby.setOptions({ arena: 'district7' }); lobby.start({ balance, arenaData: <data of that id>, arena: 'district7' })
// Block C16 (protocol v11): presence carries the pilot { name, level, skills } (Lobby.host / join option `pilot`,
// lobby.setPilot(pilot)); the state's slots show pilotName + level (0 = none) and the state carries pilotBonus (host option
// "no pilot bonuses" = false; default true). Start: lobby.start({ ..., progression }) - the host checks every pilot (planMatch).
//   Lobby.host(transport, { pilot, pilotBonus: true }); lobby.setOptions({ pilotBonus: false })
// Block C87: the pilot also carries `portrait` (id; presence and the state's slots, '' = none) - an optional JSON field, no
// protocol version change (an older peer ignores it, a newer one shows the silhouette without it).
// Block C78 (protocol v18): the state carries the host's Defense options defenseBuild, defenseDeathWipe,
// defenseRespawnBetweenWaves (matchSetup DEFENSE_OPTION_KEYS; missing = on); planMatch puts them into the match / start:
//   Lobby.host(transport, { defense: { defenseBuild: true, ... } }); lobby.setOptions({ defenseDeathWipe: false })
// Block C45: after a match the host calls lobby.reopen() as soon as its match ends; a client calls lobby.backFromMatch()
// and shows "waiting for the host" while lobby.waitingForHost (cleared by the first state with started === false).

import { NET, NET_LOBBY, NET_QUANT, NET_LIMITS, NET_LINK } from '../config/net.js';
import { RateLimiter, cleanId, cleanInt, cleanName, cleanPeerId, jsonLength, plainObject } from './security.js';
import { cleanFormat, cleanNetLoadout, cleanNetLoadouts, cleanNetPilot, dataFingerprint, isSlotList, lobbySlotActive, planMatch, readStartPayload,
  slotTeam, startPayload, DEFENSE_OPTION_KEYS, defenseOptionsOf } from './matchSetup.js';
import { PROGRESSION_LIMITS } from '../config/progression.js';   // [C16] pilot level shown in a slot
import { cleanPortraitId } from '../portraits/shape.js';          // [C87] pilot portrait id shown in a slot
import { MATCH_FORMAT, COOP_MIN_MECHS, RANDOM_ARENA } from '../sim/match.js';

// [C26] co-op (Defense) may be played alone: 1..slots (a free for all below its 2 is refused by planMatch)
const cleanPlayers = (v, fallback) => cleanInt(v, COOP_MIN_MECHS, NET_LOBBY.slots, fallback);
import { LinkProbe } from './LinkProbe.js';

/** i18n keys of lobby errors */
export const LOBBY_ERROR = Object.freeze({
  badCode: 'net.error.badCode',
  hostNotFound: 'net.error.hostNotFound',
  version: 'net.error.version',
  codeInUse: 'net.error.codeInUse',
  notReady: 'net.error.notReady',
  hostLeft: 'net.error.hostLeft',
  full: 'net.error.full',
  startTooBig: 'net.error.startTooBig',
  plan: 'net.error.mode',
  unlinked: 'net.error.unlinked',     // [C7d] a player's fast path does not answer (the match could not reach it)
});

const ROLE = Object.freeze({ HOST: 'host', CLIENT: 'client' });

/** A random room code from NET.codeAlphabet */
export function randomCode() {
  const bytes = new Uint8Array(NET.codeLength);
  globalThis.crypto.getRandomValues(bytes);
  let s = '';
  for (const b of bytes) s += NET.codeAlphabet[b % NET.codeAlphabet.length];
  return s;
}

/** Code typed by a player -> canonical code or null (case-insensitive, spaces / dashes ignored) */
export function normalizeCode(text) {
  if (typeof text !== 'string') return null;
  const s = text.toUpperCase().replace(/[\s-]/g, '');
  if (s.length !== NET.codeLength) return null;
  for (const ch of s) if (!NET.codeAlphabet.includes(ch)) return null;
  return s;
}

const roomName = (code) => NET.roomPrefix + code.toLowerCase();

/** Random match seed (hex) */
export function randomSeed() {
  const b = new Uint32Array(2);
  globalThis.crypto.getRandomValues(b);
  return b[0].toString(16) + b[1].toString(16);
}

/** [C7d] Link fields of a slot: linked = the fast path answers, ping in ms (-1 = none), via 'direct' | 'relay' | '' */
const noLink = () => ({ linked: false, ping: -1, via: '' });

function emptySlots() {
  const slots = [];
  for (let i = 1; i <= NET_LOBBY.slots; i++) slots.push({ slot: i, peerId: null, name: '', ready: false, ...noLink(), ...noPilot() });
  return slots;
}

/** [C16] Pilot fields of a slot: pilotName ('' = none), level (0 = no pilot); [C87] portrait id ('' = none: silhouette) */
const noPilot = () => ({ pilotName: '', level: 0, portrait: '' });

/** [C16] Copies a (cleaned) pilot's name / level ([C87] / portrait) into a slot (null = none) */
function setSlotPilot(s, pilot) {
  s.pilotName = pilot ? pilot.name : '';
  s.level = pilot ? pilot.level : 0;
  s.portrait = pilot ? pilot.portrait ?? '' : '';
}

/** Client: validates the host's lobby state; null = garbage / other version */
function readLobbyState(msg, code) {
  if (!plainObject(msg) || msg.v !== NET_QUANT.version || msg.app !== NET.p2p.appId || msg.code !== code) return null;
  const hostId = cleanPeerId(msg.hostId);
  const mode = cleanId(msg.mode);
  const difficulty = msg.difficulty === null ? null : cleanId(msg.difficulty);
  if (!hostId || !mode || (msg.difficulty !== null && !difficulty)) return null;
  if (!Array.isArray(msg.sizes) || msg.sizes.length !== 2 || !Array.isArray(msg.slots) || msg.slots.length !== NET_LOBBY.slots) return null;
  const sizes = [cleanInt(msg.sizes[0], 1, NET_LOBBY.maxTeamSize, 0), cleanInt(msg.sizes[1], 1, NET_LOBBY.maxTeamSize, 0)];
  if (!sizes[0] || !sizes[1]) return null;
  const format = cleanFormat(msg.format);   // [C20]
  const players = cleanPlayers(msg.players, 0);
  if (!format || !players || typeof msg.bots !== 'boolean') return null;
  if (typeof msg.pilotBonus !== 'boolean') return null;   // [C16]
  for (const k of DEFENSE_OPTION_KEYS) if (msg[k] !== undefined && typeof msg[k] !== 'boolean') return null;   // [C78]
  const slots = [];
  for (let i = 0; i < NET_LOBBY.slots; i++) {
    const s = msg.slots[i];
    if (!plainObject(s)) return null;
    const peerId = s.peerId === null ? null : cleanPeerId(s.peerId);
    if (s.peerId !== null && !peerId) return null;
    slots.push({ slot: i + 1, peerId, name: peerId ? cleanName(s.name) : '', ready: s.ready === true,
      linked: !!peerId && s.linked === true, ping: peerId ? cleanInt(s.ping, -1, NET_LINK.maxPingMs, -1) : -1,
      via: s.via === 'relay' || s.via === 'direct' ? s.via : '',
      // [C16] the pilot shown in the slot
      pilotName: peerId ? cleanName(s.pilotName) : '', level: peerId ? cleanInt(s.level, 0, PROGRESSION_LIMITS.maxLevelCap, 0) : 0,
      portrait: peerId ? cleanPortraitId(s.portrait) : '' });   // [C87] optional (a host without it: '' = silhouette)
  }
  const arena = cleanId(msg.arena);   // [C29a] the host's map choice (RANDOM_ARENA or an arena id)
  if (!arena) return null;
  return { v: msg.v, app: msg.app, code, hostId, mode, difficulty, sizes, format, players, bots: msg.bots,
    pilotBonus: msg.pilotBonus, ...defenseOptionsOf(msg), arena, slots, started: msg.started === true };   // [C78] Defense options
}

export class Lobby {
  /** Host: creates a room with a fresh code (retries when the code is in use); [C20] format / players / bots see the header */
  static async host(transport, { name = '', mode = NET_LOBBY.netModes[0], difficulty = null, sizes = null, loadout = null,
    format = MATCH_FORMAT.TEAMS, players = NET_LOBBY.defaultPlayers, bots = NET_LOBBY.defaultBots, arena = RANDOM_ARENA,
    pilot = null, pilotBonus = true, defense = null } = {}) {   // [C16]; [C78] defense = Defense options (defenseOptionsOf)
    for (let i = 0; i < NET_LOBBY.createTries; i++) {
      const code = randomCode();
      const channel = await transport.join(roomName(code));
      const taken = await new Promise((resolve) => {
        const off = channel.on('lobby', () => { off(); clearTimeout(timer); resolve(true); });
        const timer = setTimeout(() => { off(); resolve(false); }, NET_LOBBY.createProbeMs);
      });
      if (!taken) {
        const lobby = new Lobby(transport, channel, code, true, name, loadout, pilot);
        lobby.#initHost(mode, difficulty, sizes, { format, players, bots, arena, pilotBonus, defense });
        return lobby;
      }
      channel.leave();
    }
    throw Object.assign(new Error(LOBBY_ERROR.codeInUse), { i18nKey: LOBBY_ERROR.codeInUse });
  }

  /** Client: joins the room of a code; resolves once the host's lobby state arrived */
  static async join(transport, codeText, { name = '', loadout = null, pilot = null } = {}) {   // [C16] pilot
    const code = normalizeCode(codeText);
    if (!code) throw Object.assign(new Error(LOBBY_ERROR.badCode), { i18nKey: LOBBY_ERROR.badCode });
    const channel = await transport.join(roomName(code));
    const lobby = new Lobby(transport, channel, code, false, name, loadout, pilot);
    const timeout = transport.joinTimeoutMs ?? NET_LOBBY.joinTimeoutMs;
    await lobby.#waitForHost(timeout);
    return lobby;
  }

  constructor(transport, channel, code, isHost, name, loadout = null, pilot = null) {
    this.transport = transport;
    this.channel = channel;
    this.code = code;
    this.isHost = isHost;
    this.selfId = channel.selfId;
    this.hostId = isHost ? this.selfId : null;
    this.name = cleanName(name);
    this.ready = isHost;
    this.team = 0;
    this.loadout = cleanNetLoadout(loadout);   // active workshop loadout (presence); the host validates it at start
    this.pilot = cleanNetPilot(pilot);         // [C16] { name, level, skills } | null (presence); the host checks it at start
    this.loadouts = [];                        // [C67] saved loadouts (presence; team deathmatch choices, setLoadouts)
    this.state = null;
    this.startedRound = 0;
    this.waitingForHost = false;   // [C45] client back from a match: the host has not reopened the lobby yet (backFromMatch)
    this.listeners = new Map();   // event -> [fn]
    this.timers = new Set();
    this.unsubs = [];
    this.limiter = new RateLimiter(NET_LIMITS.jsonPerSec, NET_LIMITS.jsonBurst);
    this.disposed = false;
    this.hostGone = false;     // client: hostLeft already reported (bye and peer-left both say it)
    this.probe = new LinkProbe({ channel, isHost, hostId: this.hostId });   // [C7d] fast path check
    this.unsubs.push(channel.onFast((from, data) => this.probe.receive(from, data, performance.now())));
    channel.setPresence({ v: NET_QUANT.version, role: isHost ? ROLE.HOST : ROLE.CLIENT, name: this.name,
      ready: this.ready, team: this.team, loadout: this.loadout, pilot: this.pilot, loadouts: this.loadouts });
  }

  on(event, fn) {
    if (!this.listeners.has(event)) this.listeners.set(event, []);
    const list = this.listeners.get(event);
    list.push(fn);
    return () => { const i = list.indexOf(fn); if (i >= 0) list.splice(i, 1); };
  }

  #emit(event, arg) {
    const list = this.listeners.get(event);
    if (!list) return;
    for (const fn of list.slice()) { try { fn(arg); } catch (err) { console.error('[net] lobby listener failed', event, err); } }
  }

  #interval(fn, ms) { const id = setInterval(fn, ms); this.timers.add(id); return id; }
  #clearTimer(id) { clearInterval(id); clearTimeout(id); this.timers.delete(id); }

  // ---------------------------------------------------------------- presence (everyone)

  setName(name) {
    this.name = cleanName(name);
    this.channel.setPresence({ name: this.name });
    if (this.isHost) this.#refreshHost();
  }

  setReady(ready) {
    this.ready = ready === true;
    this.channel.setPresence({ ready: this.ready });
    if (this.isHost) this.#refreshHost();
  }

  /** Preferred team (0 = A, 1 = B); the host moves the player when a slot is free there */
  setTeam(team) {
    this.team = team === 1 ? 1 : 0;
    this.channel.setPresence({ team: this.team });
    if (this.isHost) this.#refreshHost();
  }

  /** Workshop loadout to bring to the match (null = the mode's default mech); checked by the host at start */
  setLoadout(loadout) {
    this.loadout = cleanNetLoadout(loadout);
    this.channel.setPresence({ loadout: this.loadout });
  }

  /**
   * [C67] Saved workshop loadouts to bring (team deathmatch: picked at every respawn; at most NET_LOADOUT.maxChoices,
   * empty / invalid slots left out by the caller or dropped here); the host checks each one at start
   */
  setLoadouts(list) {
    this.loadouts = cleanNetLoadouts(list);
    this.channel.setPresence({ loadouts: this.loadouts });
  }

  /** [C16] Pilot to bring ({ name, level, skills } | null): its name / level show in the slot, the host checks the skills at start */
  setPilot(pilot) {
    this.pilot = cleanNetPilot(pilot);
    this.channel.setPresence({ pilot: this.pilot });
    if (this.isHost) this.#refreshHost();
  }

  // ---------------------------------------------------------------- host

  #initHost(mode, difficulty, sizes, { format, players, bots, arena, pilotBonus = true, defense = null }) {
    this.state = {
      v: NET_QUANT.version, app: NET.p2p.appId, code: this.code, hostId: this.selfId,
      mode: cleanId(mode) ?? NET_LOBBY.netModes[0], difficulty: difficulty === null ? null : cleanId(difficulty),
      sizes: sizes ? [cleanInt(sizes[0], 1, NET_LOBBY.maxTeamSize, 1), cleanInt(sizes[1], 1, NET_LOBBY.maxTeamSize, 1)]
        : [NET_LOBBY.defaultTeamSize, NET_LOBBY.defaultTeamSize],
      format: cleanFormat(format) ?? MATCH_FORMAT.TEAMS,                  // [C20]
      players: cleanPlayers(players, NET_LOBBY.defaultPlayers),
      bots: typeof bots === 'boolean' ? bots : NET_LOBBY.defaultBots,
      arena: cleanId(arena) ?? RANDOM_ARENA,                              // [C29a] map choice
      pilotBonus: pilotBonus !== false,                                   // [C16] false = "no pilot bonuses"
      ...defenseOptionsOf(defense),   // [C78] defenseBuild / defenseDeathWipe / defenseRespawnBetweenWaves (missing = on)
      slots: emptySlots(),
      started: false,
    };
    this.state.slots[0].peerId = this.selfId;
    this.unsubs.push(this.channel.on('hello', (from, msg) => this.#onHello(from, msg)));
    this.unsubs.push(this.channel.on('bye', (from) => this.#peerGone(from)));
    this.unsubs.push(this.channel.onPeers((ch) => {
      for (const p of ch.left) this.#peerGone(p.id);
      // presence changes are rate limited per peer like messages (a flooding peer must not make us re-publish)
      let changed = false;
      const now = performance.now();
      for (const p of ch.joined) if (p.isMe || this.limiter.allow(p.id, now)) changed = true;
      for (const p of ch.updated) if (p.isMe || this.limiter.allow(p.id, now)) changed = true;
      if (changed) this.#refreshHost();
    }));
    this.#interval(() => this.#refreshHost(), NET_LOBBY.publishMs);   // also picks up rate-limited presence changes
    this.#interval(() => this.#probeTick(), NET_LINK.pingMs);
    this.#refreshHost();
  }

  #onHello(from, msg) {
    if (this.disposed || !this.limiter.allow(from, performance.now())) return;
    if (!plainObject(msg) || msg.v !== NET_QUANT.version) return;   // other build: the client sees the version in the state
    this.#refreshHost();
  }

  #peerGone(peerId) {
    if (!this.isHost || peerId === this.selfId) return;
    const s = this.state.slots.find((x) => x.peerId === peerId);
    if (s) { s.peerId = null; s.name = ''; s.ready = false; setSlotPilot(s, null); }
    this.limiter.forget(peerId);
    this.#emit('left', peerId);
    this.#publish();
  }

  /** Re-reads presence (names, ready, teams), assigns newcomers to slots, publishes */
  #refreshHost() {
    if (!this.isHost || this.disposed) return;
    const st = this.state;
    const peers = this.channel.peers();
    const byId = new Map();
    for (const p of peers) {
      if (p.isMe) continue;
      const pr = p.presence ?? {};
      if (pr.role !== ROLE.CLIENT || pr.v !== NET_QUANT.version) continue;
      byId.set(p.id, pr);
    }
    // keep slots of present players, drop the rest; inactive slots (team sizes shrank) are emptied
    for (const s of st.slots) {
      if (!s.peerId || s.peerId === this.selfId) continue;
      if (!byId.has(s.peerId) || (!lobbySlotActive(st, s.slot) && !st.started)) { s.peerId = null; s.name = ''; s.ready = false; }
    }
    // the host keeps its slot if active, else takes the first free active one
    const hostSlot = st.slots.find((s) => s.peerId === this.selfId);
    if (!hostSlot || !lobbySlotActive(st, hostSlot.slot)) {
      if (hostSlot) hostSlot.peerId = null;
      this.#placeInFreeSlot(this.selfId, this.team);
    }
    // newcomers
    if (!st.started) {
      for (const [id, pr] of byId) {
        if (st.slots.some((s) => s.peerId === id)) continue;
        this.#placeInFreeSlot(id, pr.team === 1 ? 1 : 0);
      }
    }
    for (const s of st.slots) {
      if (!s.peerId) { setSlotPilot(s, null); continue; }   // [C16] an emptied slot shows no pilot
      if (s.peerId === this.selfId) { s.name = this.name; s.ready = true; setSlotPilot(s, this.pilot); continue; }
      const pr = byId.get(s.peerId);
      s.name = cleanName(pr?.name);
      s.ready = pr?.ready === true;
      setSlotPilot(s, cleanNetPilot(pr?.pilot));   // [C16] name / level shown (the skills are checked at start)
    }
    this.#applyLinks(performance.now());
    this.#publish();
  }

  /** [C7d] Host: pings the players over the fast path while the lobby waits; publishes when a link changed */
  #probeTick() {
    if (!this.isHost || this.disposed || this.state.started) return;
    const now = performance.now();
    const ids = [];
    for (const s of this.state.slots) if (s.peerId && s.peerId !== this.selfId) ids.push(s.peerId);
    this.probe.update(now, ids);
    if (this.#applyLinks(now)) this.#publish();
  }

  /** [C7d] Copies the probe's results into the slots; true when something shown changed */
  #applyLinks(now) {
    let changed = false;
    for (const s of this.state.slots) {
      let linked = false, ping = -1, via = '';
      if (s.peerId === this.selfId) { linked = true; ping = 0; }
      else if (s.peerId) {
        const l = this.probe.status(s.peerId, now);
        linked = l.ok; ping = l.ok ? Math.min(l.pingMs, NET_LINK.maxPingMs) : -1; via = l.kind === 'relay' || l.kind === 'direct' ? l.kind : '';
      }
      if (s.linked !== linked || s.ping !== ping || s.via !== via) { s.linked = linked; s.ping = ping; s.via = via; changed = true; }
    }
    return changed;
  }

  #placeInFreeSlot(peerId, team) {
    const st = this.state;
    // [C20] free for all: the first free active slot (no teams)
    const free = (t) => st.slots.find((s) => !s.peerId && (isSlotList(st) || slotTeam(s.slot) === t) && lobbySlotActive(st, s.slot));
    const s = free(team) ?? free(1 - team);
    if (s) s.peerId = peerId;   // no free slot: the player waits (sees no slot of its own -> 'full')
    return !!s;
  }

  #publish() {
    if (!this.isHost || this.disposed) return;
    this.channel.send('lobby', this.state);
    this.#emit('state', this.state);
  }

  /**
   * Host: match options (validated); players in slots that become inactive are moved or wait.
   * [C20] format must be the mode's format (the menu passes both from modeLimits; planMatch refuses a mismatch),
   * players = free-for-all slot count, bots = fill free active slots with bots.
   */
  setOptions({ mode, difficulty, sizes, format, players, bots, arena, pilotBonus, ...rest } = {}) {
    if (!this.isHost || this.state.started) return;
    const st = this.state;
    if (mode !== undefined && NET_LOBBY.netModes.includes(mode)) st.mode = mode;
    if (difficulty !== undefined) st.difficulty = difficulty === null ? null : (cleanId(difficulty) ?? st.difficulty);
    if (Array.isArray(sizes)) {
      st.sizes = [cleanInt(sizes[0], 1, NET_LOBBY.maxTeamSize, st.sizes[0]), cleanInt(sizes[1], 1, NET_LOBBY.maxTeamSize, st.sizes[1])];
    }
    if (format !== undefined) st.format = cleanFormat(format) ?? st.format;
    if (players !== undefined) st.players = cleanPlayers(players, st.players);
    if (typeof bots === 'boolean') st.bots = bots;
    if (arena !== undefined) st.arena = cleanId(arena) ?? st.arena;   // [C29a] RANDOM_ARENA or an arena id (planMatch checks the mode has it)
    if (typeof pilotBonus === 'boolean') st.pilotBonus = pilotBonus;   // [C16] "no pilot bonuses" = false
    for (const k of DEFENSE_OPTION_KEYS) if (typeof rest[k] === 'boolean') st[k] = rest[k];   // [C78] Defense options
    this.#refreshHost();
  }

  /** Host: moves a player (or itself) to a slot; an occupied target slot swaps */
  assignSlot(peerId, slot) {
    if (!this.isHost || this.state.started) return false;
    const st = this.state;
    const to = st.slots[slot - 1];
    const from = st.slots.find((s) => s.peerId === peerId);
    if (!to || !from || !lobbySlotActive(st, slot)) return false;
    const other = to.peerId;
    to.peerId = peerId;
    from.peerId = other;
    this.#refreshHost();
    return true;
  }

  /**
   * Host: starts the match. Needs the game data (the plan and the fingerprint) and the workshop catalog (players'
   * loadouts from presence, validated; null = everyone gets the default mech). All players in slots must be ready.
   * Returns { payload, plan } or { error: i18nKey }. 'start' is sent NET_LOBBY.startRepeat times; the host also gets
   * the 'start' event.
   */
  start({ balance, arenaData, catalog = null, seed = randomSeed(), round = 1, arena = null, progression = null }) {   // [C29a] arena: this round's map id; [C16] progression: pilot skills
    if (!this.isHost) return { error: LOBBY_ERROR.notReady };
    this.#refreshHost();
    const st = this.state;
    if (st.slots.some((s) => s.peerId && !s.ready)) return { error: LOBBY_ERROR.notReady };
    if (!this.mySlot) return { error: LOBBY_ERROR.full };   // the host plays mech 0: it needs an active slot
    if (st.slots.some((s) => s.peerId && s.peerId !== this.selfId && !s.linked)) return { error: LOBBY_ERROR.unlinked };
    let plan;
    try {
      plan = planMatch(balance, arenaData, st, this.selfId, { catalog, loadoutOf: (id) => this.#loadoutOf(id), arena,
        pilotOf: (id) => this.#pilotOf(id), progression,   // [C16]
        loadoutsOf: (id) => this.#loadoutsOf(id) });        // [C67]
    } catch (err) {   // never let one player's data block the start
      console.error('[net] planMatch failed', err);
      return { error: LOBBY_ERROR.plan };
    }
    if (!plan.ok) return { error: plan.error };
    const payload = startPayload({ seed, round, lobby: st, plan, dataHash: dataFingerprint(plan.balance, arenaData),
      hostId: this.selfId });
    if (jsonLength(payload) > NET_LIMITS.maxJsonChars) return { error: LOBBY_ERROR.startTooBig };   // transport would drop it
    st.started = true;
    this.#publish();
    let n = 0;
    const send = () => { if (!this.disposed) this.channel.send('start', payload); };
    send();
    const id = this.#interval(() => { send(); if (++n >= NET_LOBBY.startRepeat - 1) this.#clearTimer(id); }, NET_LOBBY.startRepeatMs);
    this.startedRound = round;
    this.#emit('start', readStartPayload(payload));
    return { payload, plan };
  }

  /** Raw loadout of a player: own, else from its presence (validated by planMatch) */
  #loadoutOf(peerId) {
    if (peerId === this.selfId) return this.loadout;
    return this.channel.peers().find((p) => p.id === peerId)?.presence?.loadout ?? null;
  }

  /** [C67] Raw saved loadouts of a player: own, else from its presence (checked by planMatch) */
  #loadoutsOf(peerId) {
    if (peerId === this.selfId) return this.loadouts;
    return this.channel.peers().find((p) => p.id === peerId)?.presence?.loadouts ?? null;
  }

  /** [C16] Raw pilot of a player: own, else from its presence (checked by planMatch) */
  #pilotOf(peerId) {
    if (peerId === this.selfId) return this.pilot;
    return this.channel.peers().find((p) => p.id === peerId)?.presence?.pilot ?? null;
  }

  /** Host: back to the lobby after a match (slots kept); [C45] also called as soon as the host's match ends (NetScreen) */
  reopen() {
    if (!this.isHost) return;
    this.state.started = false;
    this.#refreshHost();
  }

  /**
   * [C45] Client: back from a match. The state it holds may be the match's last picture (started, old slots) until the
   * host reopens the lobby: waitingForHost stays true until a state with started === false arrives (the screen shows
   * "waiting for the host" meanwhile). A state already reopened (the host was back first) needs no wait.
   */
  backFromMatch() {
    if (this.isHost) return;
    this.waitingForHost = this.state?.started !== false;
  }

  // ---------------------------------------------------------------- client

  #waitForHost(timeoutMs) {
    return new Promise((resolve, reject) => {
      const hello = () => this.channel.send('hello', { v: NET_QUANT.version, name: this.name });
      hello();
      const helloTimer = this.#interval(hello, NET_LOBBY.helloResendMs);
      const timeout = setTimeout(() => {
        this.#clearTimer(helloTimer);
        offLobby();
        reject(Object.assign(new Error(LOBBY_ERROR.hostNotFound), { i18nKey: LOBBY_ERROR.hostNotFound }));
      }, timeoutMs);
      this.timers.add(timeout);
      const offLobby = this.channel.on('lobby', (from, msg) => {
        if (this.hostId && from !== this.hostId) return;
        if (plainObject(msg) && msg.code === this.code && msg.hostId === from && msg.v !== NET_QUANT.version) {
          this.#clearTimer(helloTimer); this.#clearTimer(timeout); offLobby();
          reject(Object.assign(new Error(LOBBY_ERROR.version), { i18nKey: LOBBY_ERROR.version }));
          return;
        }
        const state = readLobbyState(msg, this.code);
        if (!state || state.hostId !== from) return;
        if (!this.hostId) {
          this.hostId = from;   // pinned: nobody else may speak for the host from now on
          this.probe.hostId = from;   // [C7d] answer this host's link probes
          this.#clearTimer(helloTimer); this.#clearTimer(timeout);
          this.#initClient();
          resolve();
        }
        this.#acceptState(state);
      });
      this.unsubs.push(offLobby);
    });
  }

  #initClient() {
    this.unsubs.push(this.channel.on('start', (from, msg) => {
      if (from !== this.hostId || !this.limiter.allow(from, performance.now())) return;
      const p = readStartPayload(msg);
      if (!p || p.hostId !== this.hostId || p.round === this.startedRound) return;   // garbage / repeat
      this.startedRound = p.round;
      this.waitingForHost = false;   // [C45] a new match: nothing to wait for
      this.#emit('start', p);
    }));
    // the host's dispose() says 'bye' at once; the transport's peer-left comes seconds later (fallback): once only
    const hostGone = () => {
      if (this.hostGone) return;
      this.hostGone = true;
      this.#emit('error', LOBBY_ERROR.hostLeft);
    };
    this.unsubs.push(this.channel.on('bye', (from) => { if (from === this.hostId) hostGone(); }));
    this.unsubs.push(this.channel.onPeers((ch) => {
      if (ch.left.some((p) => p.id === this.hostId)) hostGone();
    }));
  }

  #acceptState(state) {
    this.state = state;
    if (state.started === false) this.waitingForHost = false;   // [C45] the host reopened the lobby
    this.#emit('state', state);
    if (!state.slots.some((s) => s.peerId === this.selfId) && !state.started) this.#emit('error', LOBBY_ERROR.full);
  }

  // ---------------------------------------------------------------- both

  /** [C7d] Client: ms since the host's last link probe arrived (-1 = none yet: the fast path host -> me is unproven) */
  hostLinkMs() { return this.probe.hostHeardMs(performance.now()); }

  /** My slot (1..8) or 0 */
  get mySlot() { return this.state?.slots.find((s) => s.peerId === this.selfId)?.slot ?? 0; }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    try { this.channel.send('bye', { v: NET_QUANT.version }); } catch { /* channel gone */ }
    for (const id of this.timers) { clearInterval(id); clearTimeout(id); }
    this.timers.clear();
    for (const u of this.unsubs) u();
    this.unsubs.length = 0;
    this.probe.dispose();
    this.listeners.clear();
    this.channel.leave();
  }
}
