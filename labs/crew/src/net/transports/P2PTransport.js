// STEEL MEN: Crew - network transport for the static web: WebRTC data channels between the players, signalling over
// public Nostr relays (Trystero, vendor/trystero/). Taken from STEEL MEN (RTS) src/net/transports/P2PTransport.js and
// adapted for the Crew host model:
//   - own Trystero appId (NET.p2p.appId) - never meets the RTS; no room password / lobby directory (not needed yet);
//   - Crew channel interface (channelBase.js): reliable JSON topics + the "fast" binary path;
//   - fast path = a SECOND data channel per peer, unreliable and unordered (ordered: false, maxRetransmits: 0), created
//     as a negotiated channel (same id on both sides, no extra signalling) on Trystero's RTCPeerConnection
//     (room.getPeers()). Until it opens - or when it cannot be created - fast messages go over a reliable Trystero
//     binary action instead (NET.p2p.fastAction), so a match works either way (fastKind(peer) says which);
//   - errors carry an i18n key (err.i18nKey); the UI translates it (this module imports only config/net.js).
//   - block C7d: an "open" unreliable channel is not proof that it carries data (a negotiated channel opens on each end
//     by itself - if the two ends sit on different connections or one end never created it, everything sent on it is
//     lost without an error). It is trusted only while data arrives on it (NET_LINK.fastVerifyMs); until then every
//     fast message also goes over the reliable path (the receivers drop duplicates by tick / sequence);
//   - linkKind(peerId): 'direct' | 'relay' (TURN) from the connection's selected ICE candidate pair (lobby display).
// Facts kept from the RTS adapter: Trystero has no presence (we send it as an action on every change and to each new
// peer); Trystero never echoes our own messages; a peer joins (onPeerJoin) once its data channel is up; relay sockets
// are module-wide and stay open for the life of the page.
import { NET, NET_LIMITS, NET_LINK } from '../../config/net.js';
import { ChannelBase } from './channelBase.js';

const LIB_DIR = new URL('../../../vendor/trystero/', import.meta.url).href;
const PRESENCE_ACTION = '_pres';

/** i18n keys of P2P errors (err.i18nKey) */
export const P2P_ERROR = Object.freeze({
  relays: 'net.p2p.error.relays',     // no signalling relay reachable within NET.p2p.relayTimeoutMs
  join: 'net.p2p.error.join',         // Trystero refused the room
  closed: 'net.p2p.error.closed',     // the transport was disposed while joining
});

export class P2PError extends Error {
  constructor(key, detail) {
    super(key);
    this.name = 'P2PError';
    this.i18nKey = key;
    this.detail = detail ?? '';
  }
}

const swallow = (promise, what) => {
  Promise.resolve(promise).catch((e) => console.warn(`[net] p2p ${what} failed`, e?.message ?? e));
};

function iceServers() {
  const cfg = NET.p2p;
  const list = cfg.stunUrls.map((urls) => ({ urls }));
  for (const s of cfg.turnServers) if (s && s.urls) list.push({ ...s });
  return list;
}

function trysteroConfig() {
  const cfg = NET.p2p;
  const relayConfig = { redundancy: cfg.relayRedundancy, warnOnRelayFailure: cfg.warnOnRelayFailure };
  if (cfg.relayUrls.length) relayConfig.urls = [...cfg.relayUrls];
  const config = { appId: cfg.appId, relayConfig };
  const ice = iceServers();
  if (ice.length) config.rtcConfig = { iceServers: ice };
  return config;
}

function anyRelayOpen(lib) {
  try {
    const sockets = lib.getRelaySockets();
    for (const key in sockets) if (sockets[key]?.readyState === 1) return true;
  } catch { /* not initialised yet */ }
  return false;
}

function waitForRelay(lib, timeoutMs, isCancelled) {
  if (anyRelayOpen(lib)) return Promise.resolve(true);
  return new Promise((resolve) => {
    const started = Date.now();
    const timer = setInterval(() => {
      if (isCancelled()) { clearInterval(timer); resolve(false); return; }
      if (anyRelayOpen(lib)) { clearInterval(timer); resolve(true); return; }
      if (Date.now() - started >= timeoutMs) { clearInterval(timer); resolve(false); }
    }, NET.p2p.relayPollMs);
  });
}

/** [C7d] The unreliable channel of a peer carried data recently (only then is it trusted alone) */
const fastVerified = (p) => p.dcOpen && p.dcHeardAt >= 0 && Date.now() - p.dcHeardAt <= NET_LINK.fastVerifyMs;

class P2PChannel extends ChannelBase {
  constructor(transport, name, room, lib) {
    super(transport.selfId);
    this.transport = transport;
    this.name = name;
    this.room = room;
    this.lib = lib;
    this.actions = new Map();   // topic -> Trystero action
    this.remote = new Map();    // peerId -> { presence, dc: RTCDataChannel|null, dcOpen, dcTimer }
    this.outbox = [];
    this.presenceAction = room.makeAction(PRESENCE_ACTION);
    this.presenceAction.onMessage = (payload, meta) => this.#receivePresence(meta?.peerId, payload);
    for (const topic of NET.p2p.topics) this.#action(topic);
    this.fastAction = room.makeAction(NET.p2p.fastAction);
    this.fastAction.onMessage = (payload, meta) => this.#receiveFast(meta?.peerId, payload);
    room.onPeerLeave = (id) => this.#peerLeft(id);
    room.onPeerJoin = (id) => this.#peerJoined(id);   // the setter replays peers already connected
  }

  // ---- channel interface ----

  send(topic, data, target = null) {
    if (this.closed) return;
    if (!NET.p2p.topics.includes(topic)) { console.error('[net] unknown topic', topic); return; }
    if (data === undefined) data = null;
    let chars;
    try { chars = JSON.stringify(data).length; } catch { console.error('[net] message not serialisable', topic); return; }
    if (chars > NET_LIMITS.maxJsonChars) { console.error('[net] message too big', topic, chars); return; }
    if (this.remote.size === 0) { this.#queue(topic, data, target); return; }
    swallow(this.#action(topic).send(data, target ? { target } : undefined), `send ${topic}`);
  }

  sendFast(bytes, target = null) {
    if (this.closed || !bytes) return;
    if (bytes.byteLength > NET_LIMITS.maxPacketBytes) { this.stats.fastDropped++; return; }
    if (target) { this.#fastTo(target, bytes); return; }
    for (const id of this.remote.keys()) this.#fastTo(id, bytes);
  }

  fastKind(peerId) { const p = this.remote.get(peerId); return p && fastVerified(p) ? 'unreliable' : 'reliable'; }

  /** [C7d] 'direct' | 'relay' (TURN) | null: the connection's selected ICE candidate pair */
  async linkKind(peerId) {
    if (this.closed || typeof this.room.getPeers !== 'function') return null;
    const pc = this.room.getPeers()[peerId];
    if (!pc || typeof pc.getStats !== 'function') return null;
    const report = await pc.getStats();
    let pairId = null;
    report.forEach((s) => { if (s.type === 'transport' && s.selectedCandidatePairId) pairId = s.selectedCandidatePairId; });
    let pair = pairId ? report.get(pairId) : null;
    if (!pair) report.forEach((s) => { if (!pair && s.type === 'candidate-pair' && s.nominated && s.state === 'succeeded') pair = s; });
    if (!pair) return null;
    const local = report.get(pair.localCandidateId), remote = report.get(pair.remoteCandidateId);
    return local?.candidateType === 'relay' || remote?.candidateType === 'relay' ? 'relay' : 'direct';
  }

  peers() {
    const list = [this.selfPeer()];
    for (const [id, p] of this.remote) list.push(this.peerEntry(id, p.presence, false));
    return list;
  }

  setPresence(obj) {
    if (this.closed) return;
    this.mergePresence(obj);
    this.#sendPresence();
    this.emitPeers([], [], [this.selfPeer()]);
  }

  /** true while a signalling relay is reachable or at least one peer is connected */
  connected() { return !this.closed && (this.remote.size > 0 || anyRelayOpen(this.lib)); }

  leave() {
    if (this.closed) return Promise.resolve();
    this.closed = true;
    try {
      this.room.onPeerJoin = null;
      this.room.onPeerLeave = null;
      this.presenceAction.onMessage = null;
      this.fastAction.onMessage = null;
      for (const action of this.actions.values()) action.onMessage = null;
    } catch { /* room already torn down */ }
    for (const p of this.remote.values()) this.#closeFast(p);
    this.outbox.length = 0;
    this.actions.clear();
    this.remote.clear();
    this.clearHandlers();
    this.transport.rooms.delete(this.name);
    return Promise.resolve(this.room.leave()).catch((e) => console.warn('[net] p2p leave failed', e?.message ?? e));
  }

  // ---- fast path ----

  #fastTo(id, bytes) {
    const p = this.remote.get(id);
    if (!p) return;
    this.stats.fastOut++;
    this.stats.fastBytesOut += bytes.byteLength;
    if (p.dcOpen) {
      try { p.dc.send(bytes); } catch { p.dcOpen = false; }
      if (p.dcOpen && fastVerified(p)) return;   // [C7d] data arrives on it: no copy over the reliable path
    }
    // Trystero may send asynchronously: give it a copy (the caller reuses its buffer) - fallback path only
    swallow(this.fastAction.send(bytes.slice(), { target: id }), 'fast');
  }

  #openFast(id, p) {
    const cfg = NET.p2p.unreliable;
    if (!cfg.enabled || typeof this.room.getPeers !== 'function') return;
    try {
      const pc = this.room.getPeers()[id];
      if (!pc || typeof pc.createDataChannel !== 'function') return;
      const dc = pc.createDataChannel(cfg.label, { negotiated: true, id: cfg.id, ordered: false, maxRetransmits: 0 });
      dc.binaryType = 'arraybuffer';
      dc.onopen = () => { if (!this.closed) { p.dcOpen = true; clearTimeout(p.dcTimer); } };
      dc.onclose = () => { p.dcOpen = false; };
      dc.onerror = () => { p.dcOpen = false; };
      dc.onmessage = (e) => { p.dcHeardAt = Date.now(); this.#receiveFast(id, e.data); };
      p.dc = dc;
      if (dc.readyState === 'open') p.dcOpen = true;
      // never opened: stay on the reliable path (logged once)
      else p.dcTimer = setTimeout(() => { if (!p.dcOpen) console.warn('[net] unreliable channel did not open', id); }, cfg.openTimeoutMs);
    } catch (e) {
      console.warn('[net] unreliable channel unavailable, using the reliable path', e?.message ?? e);
    }
  }

  #closeFast(p) {
    clearTimeout(p.dcTimer);
    if (p.dc) {
      p.dc.onopen = p.dc.onclose = p.dc.onerror = p.dc.onmessage = null;
      try { p.dc.close(); } catch { /* gone */ }
    }
    p.dc = null;
    p.dcOpen = false;
    p.dcHeardAt = -1;
  }

  #receiveFast(from, data) {
    if (this.closed || typeof from !== 'string' || !this.remote.has(from)) return;
    if (!(data instanceof ArrayBuffer) && !ArrayBuffer.isView(data)) return;
    if (data.byteLength > NET_LIMITS.maxPacketBytes) return;
    this.emitFast(from, data);
  }

  // ---- reliable topics / presence ----

  #queue(topic, data, target) {
    const now = Date.now();
    const q = this.outbox;
    while (q.length && now - q[0].at > NET.p2p.outboxTtlMs) q.shift();
    if (q.length >= NET.p2p.outboxMax) q.shift();
    q.push({ topic, data, target, at: now });
  }

  #flushOutbox(peerId) {
    if (!this.outbox.length) return;
    const now = Date.now();
    const q = this.outbox.splice(0);
    for (const m of q) {
      if (now - m.at > NET.p2p.outboxTtlMs || (m.target && m.target !== peerId)) continue;
      swallow(this.#action(m.topic).send(m.data, { target: peerId }), `flush ${m.topic}`);
    }
  }

  #action(topic) {
    let action = this.actions.get(topic);
    if (!action) {
      action = this.room.makeAction(topic);
      action.onMessage = (payload, meta) => {
        const from = meta?.peerId;
        if (this.closed || typeof from !== 'string' || from === this.selfId) return;
        this.emitTopic(topic, from, payload);
      };
      this.actions.set(topic, action);
    }
    return action;
  }

  #sendPresence(target, ask = false) {
    if (this.closed || (!target && this.remote.size === 0)) return;
    const msg = ask ? { p: this.presence, ask: 1 } : { p: this.presence };
    swallow(this.presenceAction.send(msg, target ? { target } : undefined), 'presence');
  }

  #peerJoined(id) {
    if (this.closed || typeof id !== 'string' || id === this.selfId) return;
    this.#sendPresence(id, true);
    this.#flushOutbox(id);
    if (this.remote.has(id)) return;
    const p = { presence: {}, dc: null, dcOpen: false, dcTimer: 0, dcHeardAt: -1 };
    this.remote.set(id, p);
    this.#openFast(id, p);
    this.emitPeers([this.peerEntry(id, p.presence, false)], [], []);
  }

  #peerLeft(id) {
    if (this.closed) return;
    const p = this.remote.get(id);
    if (!p) return;
    this.#closeFast(p);
    this.remote.delete(id);
    this.emitPeers([], [this.peerEntry(id, p.presence, false)], []);
  }

  #receivePresence(id, msg) {
    if (this.closed || typeof id !== 'string' || id === this.selfId) return;
    const known = this.remote.get(id);
    if (msg?.ask && !known?.answered) {   // answered once per peer (an 'ask' flood must not make us echo)
      this.#sendPresence(id);
      if (known) known.answered = true;
    }
    const presence = msg?.p;
    const clean = presence && typeof presence === 'object' && !Array.isArray(presence)
      && JSON.stringify(presence).length <= NET_LIMITS.maxJsonChars ? presence : {};
    let p = this.remote.get(id);
    const joined = !p;
    if (joined) {
      p = { presence: {}, dc: null, dcOpen: false, dcTimer: 0, dcHeardAt: -1 };
      this.remote.set(id, p);
      this.#openFast(id, p);
    } else if (JSON.stringify(clean) === JSON.stringify(p.presence)) return;
    p.presence = clean;
    const peer = this.peerEntry(id, p.presence, false);
    if (joined) this.emitPeers([peer], [], []);
    else this.emitPeers([], [], [peer]);
  }
}

export class P2PTransport {
  /** false when this browser cannot do WebRTC + WebSocket + WebCrypto (crypto.subtle needs https or localhost) */
  static available() {
    return typeof globalThis.RTCPeerConnection === 'function' && typeof globalThis.WebSocket === 'function'
      && !!globalThis.crypto?.subtle && typeof globalThis.TextEncoder === 'function';
  }

  /** Loads Trystero on demand; resolves null when P2P is impossible here (P2PTransport.lastError says why) */
  static async create() {
    P2PTransport.lastError = '';
    if (!P2PTransport.available()) { P2PTransport.lastError = 'unsupported (WebRTC / WebSocket / crypto.subtle)'; return null; }
    let lib;
    try {
      lib = await import(`${LIB_DIR}${NET.p2p.strategy}.mjs`);
    } catch (e) {
      P2PTransport.lastError = `import: ${e?.message ?? e}`;
      return null;
    }
    if (typeof lib?.joinRoom !== 'function' || typeof lib.selfId !== 'string') { P2PTransport.lastError = 'bad library'; return null; }
    return new P2PTransport(lib);
  }

  static lastError = '';

  constructor(lib) {
    this.kind = 'p2p';
    this.lib = lib;
    this.selfId = lib.selfId;
    this.rooms = new Map();
    this.pending = new Map();
    this.joinTimeoutMs = NET.p2p.joinTimeoutMs;
    this.disposed = false;
  }

  /** Joins the named room; rejects with a P2PError (err.i18nKey) when no relay answers in time */
  join(name) {
    if (this.rooms.has(name)) return Promise.resolve(this.rooms.get(name));
    if (this.pending.has(name)) return this.pending.get(name);
    const promise = this.#join(name).finally(() => this.pending.delete(name));
    this.pending.set(name, promise);
    return promise;
  }

  dispose() {
    this.disposed = true;
    return Promise.all([...this.rooms.values()].map((ch) => ch.leave())).then(() => {});
  }

  async #join(name) {
    if (this.disposed) throw new P2PError(P2P_ERROR.closed);
    let room;
    try {
      room = this.lib.joinRoom(trysteroConfig(), name, {
        handshakeTimeoutMs: NET.p2p.handshakeTimeoutMs,
        onJoinError: (e) => console.warn('[net] p2p peer could not connect', e?.peerId ?? '', String(e?.error ?? e ?? '')),
      });
    } catch (e) {
      throw new P2PError(P2P_ERROR.join, e?.message ?? String(e));
    }
    const ch = new P2PChannel(this, name, room, this.lib);
    const ok = await waitForRelay(this.lib, NET.p2p.relayTimeoutMs, () => this.disposed || ch.closed);
    if (!ok || this.disposed || ch.closed) {
      await ch.leave();
      throw new P2PError(ok ? P2P_ERROR.closed : P2P_ERROR.relays);
    }
    this.rooms.set(name, ch);
    return ch;
  }
}
