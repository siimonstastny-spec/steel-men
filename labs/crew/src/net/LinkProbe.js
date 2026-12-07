// STEEL MEN: Crew - link check of the lobby (block C7d). The lobby's JSON messages and the match's commands /
// snapshots travel different paths: JSON over the transport's reliable channel, the match over the "fast" path (P2P:
// a second, unreliable data channel with a reliable fallback). A lobby that works therefore says nothing about the
// match. The host pings every player over the fast path itself and the player answers there too; a player whose
// answers stop counts as not connected (the lobby shows it, Start is blocked).
// Pure: no clock (the caller passes its time in ms), no randomness, no DOM; the lobby wires the channel and a timer.
//
//   const probe = new LinkProbe({ channel, isHost, hostId });
//   channel.onFast((from, data) => probe.receive(from, data, nowMs));
//   host, on a timer: probe.update(nowMs, peerIdsInSlots);   probe.status(peerId, nowMs) -> { ok, pingMs, kind }
//   client: probe.hostHeardMs(nowMs) -> ms since the host's last ping (-1 = never)
//   probe.dispose();

import { NET_LINK } from '../config/net.js';
import { PACKET, PacketReader, PacketWriter, decodeProbe, encodeProbe } from './protocol.js';

const PROBE_WRITER_BYTES = 64;
const U32 = 0x100000000;

/** Link state of one player as the host sees it */
function createRecord() {
  return { sentAt: -1, seq: 0, lastPongAt: -1, pingMs: -1, pongs: 0, kind: null, kindPending: false };
}

export class LinkProbe {
  /** @param {{ channel: object, isHost: boolean, hostId?: string|null }} o */
  constructor({ channel, isHost, hostId = null }) {
    this.channel = channel;
    this.isHost = isHost;
    this.hostId = hostId;
    this.writer = new PacketWriter(PROBE_WRITER_BYTES);
    this.reader = new PacketReader();
    this.msg = { type: 0, seq: 0, stamp: 0 };
    this.peers = new Map();       // host: peerId -> record
    this.hostPingAt = -1;         // client: time of the host's last ping
    this.lastPingRound = -1;      // host: time of the last ping round
    this.disposed = false;
  }

  /** Host: pings the given players (every NET_LINK.pingMs) and forgets players no longer listed */
  update(nowMs, peerIds) {
    if (!this.isHost || this.disposed) return;
    for (const id of this.peers.keys()) if (!peerIds.includes(id)) this.peers.delete(id);
    if (this.lastPingRound >= 0 && nowMs - this.lastPingRound < NET_LINK.pingMs) return;
    this.lastPingRound = nowMs;
    for (const id of peerIds) {
      let rec = this.peers.get(id);
      if (!rec) { rec = createRecord(); this.peers.set(id, rec); }
      rec.seq = (rec.seq + 1) >>> 0;
      rec.sentAt = nowMs;
      this.channel.sendFast(encodeProbe(this.writer, PACKET.PING, rec.seq, Math.floor(nowMs) % U32), id);
    }
  }

  /** A fast packet of the channel: probes are handled, everything else is ignored (sessions read it) */
  receive(from, data, nowMs) {
    if (this.disposed) return;
    const r = this.reader;
    if (!r.attach(data) || !decodeProbe(r, this.msg)) return;
    const m = this.msg;
    if (m.type === PACKET.PING) {
      if (this.isHost || from !== this.hostId) return;   // players answer only their host (no reflection for others)
      this.hostPingAt = nowMs;
      this.channel.sendFast(encodeProbe(this.writer, PACKET.PONG, m.seq, m.stamp), from);
      return;
    }
    if (!this.isHost) return;
    const rec = this.peers.get(from);
    if (!rec || m.seq !== rec.seq) return;   // only the answer to the newest ping counts
    const rtt = (Math.floor(nowMs) % U32 - m.stamp + U32) % U32;
    if (rtt > NET_LINK.maxPingMs) return;
    rec.lastPongAt = nowMs;
    rec.pingMs = rtt;
    if (rec.pongs++ % NET_LINK.kindEvery === 0) this.#readKind(from, rec);
  }

  /** Connection type of a player from the transport (P2P: direct / TURN relay), read now and then */
  #readKind(peerId, rec) {
    if (rec.kindPending || typeof this.channel.linkKind !== 'function') return;
    rec.kindPending = true;
    Promise.resolve(this.channel.linkKind(peerId))
      .then((kind) => { rec.kind = kind ?? rec.kind; })
      .catch(() => { /* unknown */ })
      .finally(() => { rec.kindPending = false; });
  }

  /**
   * Host: link of a player. ok = it answered within NET_LINK.lobbyOkMs; pingMs = last round trip (-1 = no answer
   * yet); kind = 'direct' | 'relay' | 'local' | null (unknown)
   */
  status(peerId, nowMs) {
    const rec = this.peers.get(peerId);
    if (!rec || rec.lastPongAt < 0) return { ok: false, pingMs: -1, kind: rec?.kind ?? null };
    return { ok: nowMs - rec.lastPongAt <= NET_LINK.lobbyOkMs, pingMs: rec.pingMs, kind: rec.kind };
  }

  /** Client: ms since the host's last ping (-1 = none yet): the host -> player half of the fast path works */
  hostHeardMs(nowMs) { return this.hostPingAt < 0 ? -1 : nowMs - this.hostPingAt; }

  dispose() {
    this.disposed = true;
    this.peers.clear();
  }
}
