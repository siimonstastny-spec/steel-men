// STEEL MEN: Crew - common part of the network channels (block C7): listener lists, presence, peer change events,
// traffic counters. Every transport's channel has the same interface (see index.js):
//   channel.selfId
//   channel.send(topic, json, targetId?)        reliable, ordered (lobby, hello, start, bye)
//   channel.on(topic, fn(from, data)) -> unsubscribe
//   channel.sendFast(bytes: Uint8Array, targetId?)  commands / snapshots: unreliable + unordered where possible
//   channel.onFast(fn(from, data: ArrayBuffer | Uint8Array)) -> unsubscribe
//   channel.fastKind(peerId) -> 'unreliable' | 'reliable' | 'broadcast' | 'loopback'
//   channel.peers() -> [{ id, presence, isMe }];  channel.onPeers(fn({ peers, joined, left, updated })) -> unsubscribe
//   channel.setPresence(obj)  (null value deletes a key);  channel.leave()
//   channel.stats { fastOut, fastIn, fastBytesOut, fastBytesIn, fastDropped }
// Callbacks get positional arguments (no wrapper object per message). Listener lists are arrays (no iterator
// allocation per message).

export function randomId() {
  const bytes = new Uint8Array(8);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(36).padStart(2, '0')).join('').slice(0, 12);
}

/** Artificial network conditions: config defaults, overridden by URL ?netDrop=&netLatency=&netJitter= */
export function debugConditions(cfg) {
  const out = { drop: cfg.dropRate, latency: cfg.latencyMs, jitter: cfg.jitterMs };
  try {
    const q = new URLSearchParams(globalThis.location?.search ?? '');
    const num = (k) => (q.has(k) && Number.isFinite(Number(q.get(k))) ? Number(q.get(k)) : null);
    out.drop = num('netDrop') ?? out.drop;
    out.latency = num('netLatency') ?? out.latency;
    out.jitter = num('netJitter') ?? out.jitter;
  } catch { /* no location: config values */ }
  return out;
}

const removeFrom = (list, fn) => () => {
  const i = list.indexOf(fn);
  if (i >= 0) list.splice(i, 1);
};

export class ChannelBase {
  constructor(selfId) {
    this.selfId = selfId;
    this.presence = {};
    this.topicHandlers = new Map();   // topic -> [fn]
    this.fastHandlers = [];
    this.peerHandlers = [];
    this.closed = false;
    this.stats = { fastOut: 0, fastIn: 0, fastBytesOut: 0, fastBytesIn: 0, fastDropped: 0 };
  }

  on(topic, fn) {
    let list = this.topicHandlers.get(topic);
    if (!list) { list = []; this.topicHandlers.set(topic, list); }
    list.push(fn);
    return removeFrom(list, fn);
  }

  onFast(fn) {
    this.fastHandlers.push(fn);
    return removeFrom(this.fastHandlers, fn);
  }

  /** First delivery presents the peers so far as joined (on a microtask), like the RTS channels */
  onPeers(fn) {
    this.peerHandlers.push(fn);
    queueMicrotask(() => {
      if (this.closed || !this.peerHandlers.includes(fn)) return;
      const all = this.peers();
      try { fn({ peers: all, joined: all, left: [], updated: [] }); } catch (err) { console.error('[net] peers handler failed', err); }
    });
    return removeFrom(this.peerHandlers, fn);
  }

  peerEntry(id, presence, isMe) { return Object.freeze({ id, presence: Object.freeze({ ...presence }), isMe }); }

  selfPeer() { return this.peerEntry(this.selfId, this.presence, true); }

  mergePresence(obj) {
    for (const [k, v] of Object.entries(obj ?? {})) {
      if (v === null) delete this.presence[k];
      else this.presence[k] = v;
    }
  }

  emitTopic(topic, from, data) {
    const list = this.topicHandlers.get(topic);
    if (!list) return;
    for (let i = 0; i < list.length; i++) {
      try { list[i](from, data); } catch (err) { console.error('[net] handler failed', topic, err); }
    }
  }

  emitFast(from, data) {
    const st = this.stats;
    st.fastIn++;
    st.fastBytesIn += data?.byteLength ?? 0;
    const list = this.fastHandlers;
    for (let i = 0; i < list.length; i++) {
      try { list[i](from, data); } catch (err) { console.error('[net] fast handler failed', err); }
    }
  }

  emitPeers(joined, left, updated) {
    const change = { peers: this.peers(), joined, left, updated };
    const list = this.peerHandlers.slice();
    for (let i = 0; i < list.length; i++) {
      try { list[i](change); } catch (err) { console.error('[net] peers handler failed', err); }
    }
  }

  clearHandlers() {
    this.topicHandlers.clear();
    this.fastHandlers.length = 0;
    this.peerHandlers.length = 0;
  }
}
