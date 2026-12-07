// STEEL MEN: Crew - local network transport: tabs of one browser talk over a BroadcastChannel (two-tab tests on
// localhost, no server, no relays). Taken from STEEL MEN (RTS) src/net/transports/BroadcastTransport.js and adapted:
// Crew channel interface (see index.js: reliable JSON topics + a "fast" binary path for commands / snapshots, targeted
// sends, positional callbacks), own broadcast prefix, artificial loss / delay only on the fast path (NET_DEBUG, URL
// ?netDrop=0.1&netLatency=80&netJitter=30). Reliable topics only get the latency (order kept), never loss.
// Testing transport: it copies every fast message (structured clone) - allocation is fine here.
import { NET, NET_DEBUG } from '../../config/net.js';
import { ChannelBase, debugConditions, randomId } from './channelBase.js';

class BroadcastChannelRoom extends ChannelBase {
  constructor(transport, name) {
    super(transport.selfId);
    this.transport = transport;
    this.name = name;
    this.bc = new BroadcastChannel(NET.broadcastPrefix + name);
    this.remote = new Map();          // peerId -> { presence, lastSeen }
    this.conditions = debugConditions(NET_DEBUG);
    this.bc.onmessage = (e) => this.#receive(e.data);
    this.heartbeat = setInterval(() => this.#tick(), NET.broadcastHeartbeatMs);
    this.#post({ k: 'hello', presence: this.presence });
  }

  // ---- channel interface ----

  send(topic, data, target = null) {
    if (this.closed) return;
    const msg = { k: 'msg', topic, data, to: target };
    const delay = this.conditions.latency;
    if (delay > 0) setTimeout(() => this.#post(msg), delay);
    else this.#post(msg);
  }

  sendFast(bytes, target = null) {
    if (this.closed || !bytes) return;
    const c = this.conditions;
    if (c.drop > 0 && Math.random() < c.drop) { this.stats.fastDropped++; return; }
    const msg = { k: 'fast', data: bytes.slice(), to: target };   // copy now: the caller reuses its buffer
    this.stats.fastOut++;
    this.stats.fastBytesOut += bytes.byteLength;
    const delay = c.latency + (c.jitter > 0 ? Math.random() * c.jitter : 0);
    if (delay > 0) setTimeout(() => this.#post(msg), delay);
    else this.#post(msg);
  }

  fastKind() { return 'broadcast'; }

  peers() {
    const list = [this.selfPeer()];
    for (const [id, p] of this.remote) list.push(this.peerEntry(id, p.presence, false));
    return list;
  }

  setPresence(obj) {
    if (this.closed) return;
    this.mergePresence(obj);
    this.#post({ k: 'presence', presence: this.presence });
    this.emitPeers([], [], [this.selfPeer()]);
  }

  leave() {
    if (this.closed) return;
    this.#post({ k: 'bye' });
    this.closed = true;
    clearInterval(this.heartbeat);
    this.bc.onmessage = null;
    this.bc.close();
    this.remote.clear();
    this.clearHandlers();
    this.transport.rooms.delete(this.name);
  }

  // ---- internals ----

  #post(msg) {
    if (this.closed) return;
    msg.from = this.selfId;
    try { this.bc.postMessage(msg); } catch (err) { console.warn('[net] broadcast send failed', err); }
  }

  #receive(msg) {
    if (this.closed || !msg || typeof msg.from !== 'string' || msg.from === this.selfId) return;
    if (msg.to && msg.to !== this.selfId) return;
    const from = msg.from;
    const now = Date.now();
    if (msg.k === 'fast') {
      this.#touch(from, null, now);
      this.emitFast(from, msg.data);
      return;
    }
    if (msg.k === 'msg') {
      this.#touch(from, null, now);
      this.emitTopic(msg.topic, from, msg.data);
      return;
    }
    if (msg.k === 'bye') {
      const p = this.remote.get(from);
      if (p) { this.remote.delete(from); this.emitPeers([], [this.peerEntry(from, p.presence, false)], []); }
      return;
    }
    if (msg.k === 'hello' || msg.k === 'presence') {
      const known = this.remote.has(from);
      this.#touch(from, msg.presence ?? {}, now);
      if (msg.k === 'hello' || !known) this.#post({ k: 'presence', presence: this.presence });
    }
  }

  #touch(id, presence, now) {
    let p = this.remote.get(id);
    const joined = !p;
    if (!p) { p = { presence: {}, lastSeen: now }; this.remote.set(id, p); }
    p.lastSeen = now;
    let updated = false;
    if (presence && typeof presence === 'object' && JSON.stringify(presence) !== JSON.stringify(p.presence)) {
      p.presence = presence;
      updated = true;
    }
    if (joined) this.emitPeers([this.peerEntry(id, p.presence, false)], [], []);
    else if (updated) this.emitPeers([], [], [this.peerEntry(id, p.presence, false)]);
  }

  #tick() {
    if (this.closed) return;
    this.#post({ k: 'presence', presence: this.presence });
    const now = Date.now();
    const left = [];
    for (const [id, p] of this.remote) {
      if (now - p.lastSeen > NET.broadcastPeerTimeoutMs) {
        this.remote.delete(id);
        left.push(this.peerEntry(id, p.presence, false));
      }
    }
    if (left.length) this.emitPeers([], left, []);
  }
}

export class BroadcastTransport {
  /** false when this browser has no BroadcastChannel */
  static available() { return typeof globalThis.BroadcastChannel === 'function'; }

  constructor() {
    this.kind = 'broadcast';
    this.selfId = randomId();
    this.rooms = new Map();
  }

  /** Joins the named room; a name already joined returns the same channel */
  async join(name) {
    if (this.rooms.has(name)) return this.rooms.get(name);
    const ch = new BroadcastChannelRoom(this, name);
    this.rooms.set(name, ch);
    return ch;
  }

  dispose() {
    for (const ch of [...this.rooms.values()]) ch.leave();
  }
}
