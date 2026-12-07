// STEEL MEN: Crew - in-memory network for headless tests (block C7, dev/net-test.js): several channels in one page,
// deterministic loss / delay / jitter (own seeded Rng) and manual time - the test advances the clock itself, so a
// minute of play runs in milliseconds and always the same way. Same channel interface as the real transports.
// Reliable topics: delayed by the latency, never lost, in order. Fast: loss + latency + jitter (may reorder).
// Testing only: every message is copied (allocation is fine here).
//
//   const hub = new LoopbackHub({ drop: 0.1, latencyMs: 60, jitterMs: 30, seed: 1 });
//   const a = hub.join('host'), b = hub.join('client');
//   ... a.sendFast(bytes, 'client') ...;  hub.advance(16);   // delivers what is due

import { Rng } from '../../sim/Rng.js';
import { ChannelBase } from './channelBase.js';

class LoopbackChannel extends ChannelBase {
  constructor(hub, id) {
    super(id);
    this.hub = hub;
  }

  send(topic, data, target = null) {
    if (this.closed) return;
    const copy = data === undefined ? null : JSON.parse(JSON.stringify(data));
    this.hub.queue(this.selfId, target, 'msg', topic, copy, false);
  }

  sendFast(bytes, target = null) {
    if (this.closed || !bytes) return;
    this.stats.fastOut++;
    this.stats.fastBytesOut += bytes.byteLength;
    if (!this.hub.queue(this.selfId, target, 'fast', null, bytes.slice(), true)) this.stats.fastDropped++;
  }

  fastKind() { return 'loopback'; }

  peers() {
    const list = [this.selfPeer()];
    for (const ch of this.hub.channels.values()) if (ch !== this) list.push(this.peerEntry(ch.selfId, ch.presence, false));
    return list;
  }

  setPresence(obj) {
    if (this.closed) return;
    this.mergePresence(obj);
    for (const ch of this.hub.channels.values()) {
      ch.emitPeers([], [], [ch === this ? this.selfPeer() : ch.peerEntry(this.selfId, this.presence, false)]);
    }
  }

  leave() {
    if (this.closed) return;
    this.closed = true;
    this.hub.channels.delete(this.selfId);
    for (const ch of this.hub.channels.values()) ch.emitPeers([], [ch.peerEntry(this.selfId, this.presence, false)], []);
    this.clearHandlers();
  }
}

export class LoopbackHub {
  /** @param {{ drop?: number, latencyMs?: number, jitterMs?: number, seed?: number|string }} opts */
  constructor({ drop = 0, latencyMs = 0, jitterMs = 0, seed = 1 } = {}) {
    this.kind = 'loopback';
    this.drop = drop;
    this.latencyMs = latencyMs;
    this.jitterMs = jitterMs;
    this.rng = new Rng(seed);
    this.channels = new Map();
    this.now = 0;          // ms
    this.seq = 0;
    this.pending = [];     // { at, seq, from, to, kind, topic, data }
  }

  /** A transport-like object for one id (Lobby / sessions call transport.join(name)) */
  transport(id) {
    return { kind: 'loopback', selfId: id, join: async () => this.join(id), dispose: () => this.channels.get(id)?.leave() };
  }

  join(id) {
    if (this.channels.has(id)) return this.channels.get(id);
    const ch = new LoopbackChannel(this, id);
    for (const other of this.channels.values()) other.emitPeers([other.peerEntry(id, ch.presence, false)], [], []);
    this.channels.set(id, ch);
    return ch;
  }

  /** Queues a message; false when the simulated network lost it */
  queue(from, to, kind, topic, data, lossy) {
    if (lossy && this.drop > 0 && this.rng.next() < this.drop) return false;
    const delay = this.latencyMs + (lossy && this.jitterMs > 0 ? this.rng.next() * this.jitterMs : 0);
    this.pending.push({ at: this.now + delay, seq: this.seq++, from, to, kind, topic, data });
    return true;
  }

  /** Advances the clock by ms and delivers every message due (in time order, then send order) */
  advance(ms) {
    this.now += ms;
    const due = this.pending.filter((m) => m.at <= this.now).sort((a, b) => a.at - b.at || a.seq - b.seq);
    if (!due.length) return;
    this.pending = this.pending.filter((m) => m.at > this.now);
    for (const m of due) {
      for (const ch of this.channels.values()) {
        if (ch.selfId === m.from || (m.to && m.to !== ch.selfId)) continue;
        if (m.kind === 'fast') ch.emitFast(m.from, m.data);
        else ch.emitTopic(m.topic, m.from, m.data);
      }
    }
  }
}
