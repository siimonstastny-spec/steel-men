// STEEL MEN: Crew - host loop of a network match (block C7). The host runs the authoritative simulation (ArenaSim, the
// future server module) at its fixed rate, applies each client's commands by tick (a missing tick repeats the last
// command), lets the AI drive bots and mechs whose player left or went silent, and sends every client a snapshot
// NET_SESSION.snapshotHz times a second. No three.js, no DOM, no clock: time comes only from update(dt), so it also
// runs headless (tests, a future dedicated server). The channel is owned by the lobby; the session only listens.
//
//   const host = new HostSession({ balance, arena, match, rules, createBrain, seed, mechs: plan.mechs, channel,
//                                  selfId, localCommand });
//   host.update(dt);            // every frame (or a timer when headless)
//   // or, when the caller steps itself (the arena, phase B): host.advance(dt) per frame + host.step() per tick
//   host.sim                    // read the state (host's own view / HUD)
//   host.stats()                // per-client traffic, missing / late commands
//   host.restart(seed);         // new round, same slots
//   host.dispose();
//
// Control of each mech (sim brains): every mech gets a SlotBrain (ArenaSim autoPlayer, step(null)) that asks the
// session where its command comes from - LOCAL (the host's own input, localCommand callback), REMOTE (the client's
// command buffer) or AI (a src/ai brain: bots, players who left; it takes over from the mech's current state).

import { ArenaSim, PHASE } from '../sim/ArenaSim.js';
import { clearCommand } from '../sim/mech.js';
import { seedFrom } from '../sim/Rng.js';
import { NET_SESSION, NET_LIMITS, NET_LOBBY } from '../config/net.js';
import {
  CONTROL, EventHistory, PacketReader, copyCommand, createCommandPacket, createNetCommand, createPacketWriter,
  decodeCommands, encodeSnapshot, isProbePacket,
} from './protocol.js';
import { RateLimiter } from './security.js';

/** Brain wrapper of one mech: the session decides who controls it (see header) */
class SlotBrain {
  constructor(host, mech, inner) {
    this.host = host;
    this.mech = mech;
    this.inner = inner;        // src/ai brain or null
    this.wasHuman = false;
  }

  reset(sim) {
    this.wasHuman = false;
    this.inner?.reset(sim);
  }

  think(sim, cmd, dt) {
    const i = this.mech.index;
    const ctl = this.host.controls[i];
    // [C79 QA] cmd.aiDriven: the AI drives this mech now (a bot, a player who left / went silent - CONTROL AI / DROPPED);
    // the simulation leaves such a mech out of 'everyone ready' (defense.js stepReady). A command field, so the rule
    // stays inside the simulation's inputs (the controls are hashed by hash() below as well).
    if (ctl === CONTROL.LOCAL) {
      this.wasHuman = true;
      if (this.host.localCommand) this.host.localCommand(cmd, sim.tick, i);
      else clearCommand(cmd);
      cmd.aiDriven = false;
      return;
    }
    if (ctl === CONTROL.REMOTE) {
      this.wasHuman = true;
      this.host.remoteCommand(i, cmd, sim.tick);
      cmd.aiDriven = false;
      return;
    }
    cmd.aiDriven = true;
    if (!this.inner) { clearCommand(cmd); return; }
    if (this.wasHuman) { this.inner.reset(sim); this.wasHuman = false; }   // AI takes over from the current state
    this.inner.think(sim, cmd, dt);
  }

  hash(add) {
    add(this.host.controls[this.mech.index]);
    this.inner?.hash(add);
  }
}

function createClient(peerId, mechIndex) {
  const ring = [];
  for (let i = 0; i < NET_SESSION.cmdBufferTicks; i++) { const c = createNetCommand(); c.tick = -1; ring.push(c); }
  return {
    peerId,
    mechIndex,
    connected: true,
    ring,
    newestTick: 0,          // highest command tick received (= ackCmdTick in snapshots)
    started: false,         // has sent at least one valid packet
    firstTick: -1,          // lowest command tick of its first packet: ticks before it are not "missing" (the stream
                            // had not begun - the client aims its first commands ahead of the host)
    last: createNetCommand(),   // command applied last (repeated when a tick is missing)
    ackSnapTick: 0,
    ackEventTick: 0,
    echoStamp: 0,
    stampAt: 0,             // host time (s) when echoStamp arrived
    heardAt: 0,             // host time (s) of the last valid packet
    // per-client snapshot header (reused)
    header: { mechIndex, ackCmdTick: 0, ackEventTick: 0, echoStamp: 0, holdMs: 0 },
    stats: {
      packetsIn: 0, bytesIn: 0, cmdsIn: 0, duplicate: 0, late: 0, missing: 0, invalid: 0, refused: 0,
      snapshotsOut: 0, bytesOut: 0, oversize: 0,
    },
    rate: { bytesIn: 0, bytesOut: 0, packetsIn: 0 },   // per second over the last stats period
    windowStart: { bytesIn: 0, bytesOut: 0, packetsIn: 0 },
  };
}

export class HostSession {
  /**
   * @param {object} o
   * @param {object} o.balance, o.arena, o.match, o.rules  as for ArenaSim
   * @param {(sim, mech) => object} [o.createBrain]  AI factory (src/ai/MechBrain.js createBrain) for bots
   * @param {number|string} o.seed
   * @param {Array<{ mech, peerId: string|null }>} o.mechs  planMatch(...).mechs (mech index -> player)
   * @param {object} [o.channel]   network channel (null = headless: no clients)
   * @param {string} [o.selfId]    the host's own peer id (its mech is LOCAL)
   * @param {(cmd, tick, mechIndex) => void} [o.localCommand]  fills the host player's command for a tick
   * @param {number} [o.round]     round number (wraps at 256)
   */
  constructor({ balance, arena, match, rules, createBrain = null, seed, mechs, channel = null, selfId = null,
    localCommand = null, round = 1 }) {
    this.channel = channel;
    this.selfId = selfId ?? channel?.selfId ?? null;
    this.localCommand = localCommand;
    this.round = round & 255;
    this.time = 0;
    this.acc = 0;
    this.loopTicks = 0;
    this.clients = new Map();       // peerId -> client (lookup)
    this.clientList = [];           // the same clients (allocation-free loops)
    this.controls = [];             // mech index -> CONTROL.*
    this.mechClient = [];           // mech index -> client | null
    for (const m of mechs) {
      if (m.peerId && m.peerId === this.selfId) this.controls[m.mech] = CONTROL.LOCAL;
      else if (m.peerId) {
        const c = createClient(m.peerId, m.mech);
        this.clients.set(m.peerId, c);
        this.clientList.push(c);
        this.mechClient[m.mech] = c;
        this.controls[m.mech] = CONTROL.REMOTE;
      } else this.controls[m.mech] = CONTROL.AI;
    }
    const wrap = (sim, mech) => new SlotBrain(this, mech, createBrain ? createBrain(sim, mech) : null);
    this.sim = new ArenaSim({ balance, arena, match, rules, seed, createBrain: wrap, autoPlayer: true });
    this.roundSeed = seedFrom(seed);   // [C45] the round's seed as uint32 in every snapshot (the client's mirror resets with it)
    if (this.sim.mechs.length !== mechs.length || this.sim.brains.some((b) => !b)) {
      throw new Error('net host: the match does not fit the slots (mech count / AI difficulty missing)');
    }
    for (let i = 0; i < this.sim.mechs.length; i++) {
      this.controls[i] ??= CONTROL.AI;
      this.mechClient[i] ??= null;
    }
    this.dt = this.sim.dt;
    this.snapEvery = Math.max(1, Math.round(this.sim.hz / NET_SESSION.snapshotHz));
    this.events = new EventHistory();
    this.writer = createPacketWriter();
    this.reader = new PacketReader();
    this.packet = createCommandPacket();
    this.limiter = new RateLimiter(NET_LIMITS.fastPerSec, NET_LIMITS.fastBurst);
    this.unknownPackets = 0;
    this.statsAt = 0;
    this.unsubs = [];
    if (channel) {
      this.unsubs.push(channel.onFast((from, data) => this.receive(from, data)));
      this.unsubs.push(channel.onPeers((ch) => { for (const p of ch.left) this.peerLeft(p.id); }));
      this.unsubs.push(channel.on('bye', (from) => this.peerLeft(from)));
    }
  }

  /**
   * Advances only the host clock (silence checks, rate limits, stats), no ticks: for a caller that steps the
   * simulation itself with step() (the arena: one host command per tick, events to the view after each tick)
   */
  advance(dt) {
    if (!(dt > 0)) return;
    this.time += dt;
    if (this.time - this.statsAt >= NET_SESSION.statsWindowMs / 1000) this.#rollStats();
  }

  /** Advances real time; steps the simulation at its rate and sends snapshots */
  update(dt) {
    if (!(dt > 0)) return;
    this.time += dt;
    this.acc += dt;
    let steps = 0;
    while (this.acc >= this.dt && steps < NET_SESSION.maxTicksPerUpdate) {
      this.acc -= this.dt;
      steps++;
      this.step();
    }
    if (this.acc >= this.dt) this.acc = 0;   // stalled: drop the rest (clients re-sync to the host tick)
    if (this.time - this.statsAt >= NET_SESSION.statsWindowMs / 1000) this.#rollStats();
  }

  /** One fixed tick (also callable directly by headless tests) */
  step() {
    this.#checkSilence();
    this.sim.step(null);
    if (this.sim.phase === PHASE.PLAYING || this.sim.events.count > 0) this.events.record(this.sim);
    this.loopTicks++;
    if (this.loopTicks % this.snapEvery === 0) this.sendSnapshots();
  }

  /** Command of a REMOTE mech for the tick being simulated (called from its SlotBrain) */
  remoteCommand(mechIndex, cmd, tick) {
    const c = this.mechClient[mechIndex];
    if (!c) { clearCommand(cmd); return; }
    const slot = c.ring[tick % c.ring.length];
    if (slot.tick === tick) copyCommand(slot, c.last);
    else if (c.firstTick >= 0 && tick > c.firstTick) c.stats.missing++;   // repeat the last command
    copyCommand(c.last, cmd);
  }

  /** A fast (binary) packet from a peer: only command packets from known clients are accepted */
  receive(from, data) {
    const c = this.clients.get(from);
    if (!c || !c.connected) { this.unknownPackets++; return; }
    const st = c.stats;
    const bytes = data?.byteLength ?? 0;
    if (bytes > NET_LIMITS.maxCmdPacketBytes) { st.invalid++; return; }
    if (!this.limiter.allow(from, this.time * 1000)) { st.refused++; return; }
    const r = this.reader;
    const p = this.packet;
    if (!r.attach(data)) { st.invalid++; return; }
    if (isProbePacket(r)) return;   // the lobby's link probe (LinkProbe) answers it
    if (!decodeCommands(r, p)) { st.invalid++; return; }
    if (p.round !== this.round) return;   // straggler of another round
    st.packetsIn++;
    st.bytesIn += bytes;
    const now = this.sim.tick;
    c.heardAt = this.time;
    c.started = true;
    if (this.controls[c.mechIndex] === CONTROL.DROPPED) this.controls[c.mechIndex] = CONTROL.REMOTE;   // back from silence
    if (p.ackSnapTick <= now && p.ackSnapTick > c.ackSnapTick) c.ackSnapTick = p.ackSnapTick;
    if (p.ackEventTick <= now && p.ackEventTick > c.ackEventTick) c.ackEventTick = p.ackEventTick;
    c.echoStamp = p.stamp;
    c.stampAt = this.time;
    if (this.sim.phase !== PHASE.PLAYING) return;     // round over: host tick frozen, commands are pointless
    if (c.firstTick < 0 && p.firstTick <= now + NET_LIMITS.maxTickAhead) c.firstTick = p.firstTick;   // its ticks are
                                                        // consecutive from p.firstTick (decodeCommands)
    const size = c.ring.length;
    for (let i = 0; i < p.count; i++) {
      const cmd = p.cmds[i];
      const t = cmd.tick;
      if (t > now + NET_LIMITS.maxTickAhead) { st.invalid++; return; }
      if (t >= now + size) continue;                       // too far ahead for the buffer
      const slot = c.ring[t % size];
      if (slot.tick === t) { st.duplicate++; continue; }
      if (t <= now) { st.late++; continue; }               // its tick was already simulated without it
      copyCommand(cmd, slot);
      slot.tick = t;
      st.cmdsIn++;
      if (t > c.newestTick) c.newestTick = t;
    }
  }

  /** A client left (channel peer left / 'bye'): the AI takes over its mech for the rest of the match */
  peerLeft(peerId) {
    const c = this.clients.get(peerId);
    if (!c || !c.connected) return;
    c.connected = false;
    this.controls[c.mechIndex] = CONTROL.AI;
    this.limiter.forget(peerId);
  }

  /** Sends every connected client its snapshot (also called by step()) */
  sendSnapshots() {
    if (!this.channel) return;
    const over = this.sim.phase === PHASE.OVER;
    for (let ci = 0; ci < this.clientList.length; ci++) {
      const c = this.clientList[ci];
      if (!c.connected) continue;
      const h = c.header;
      h.ackCmdTick = c.newestTick;
      h.ackEventTick = c.ackEventTick;
      h.echoStamp = c.echoStamp;
      h.holdMs = c.echoStamp ? Math.min(65535, Math.round((this.time - c.stampAt) * 1000)) : 0;
      const bytes = encodeSnapshot(this.writer, this.sim, h, this.controls, this.events, this.round, over, this.roundSeed);
      if (!bytes) { c.stats.oversize++; continue; }
      this.channel.sendFast(bytes, c.peerId);
      c.stats.snapshotsOut++;
      c.stats.bytesOut += bytes.byteLength;
    }
  }

  /** Builds one client's snapshot without sending it (codec tests, a local spectator) */
  encodeFor(peerId) {
    const c = this.clients.get(peerId);
    if (!c) return null;
    const h = c.header;
    h.ackCmdTick = c.newestTick; h.ackEventTick = c.ackEventTick; h.echoStamp = c.echoStamp; h.holdMs = 0;
    return encodeSnapshot(this.writer, this.sim, h, this.controls, this.events, this.round, this.sim.phase === PHASE.OVER,
      this.roundSeed);
  }

  /** New round with the same slots (clients reset when they see the new round number, with its seed - C45) */
  restart(seed) {
    this.round = (this.round + 1) & 255;
    this.sim.reset(seed);
    this.roundSeed = seedFrom(seed);
    this.events.clear();
    this.loopTicks = 0;
    for (let ci = 0; ci < this.clientList.length; ci++) {
      const c = this.clientList[ci];
      for (const s of c.ring) s.tick = -1;
      c.newestTick = 0; c.ackSnapTick = 0; c.ackEventTick = 0; c.started = false; c.firstTick = -1;
      clearCommand(c.last);   // last round's final command (throttle, triggers) must not drive the new round
      c.heardAt = this.time;
      if (c.connected) this.controls[c.mechIndex] = CONTROL.REMOTE;
    }
  }

  /** Per-client traffic and command statistics (rates per second over the last stats period) */
  stats() {
    const clients = [];
    for (let ci = 0; ci < this.clientList.length; ci++) {
      const c = this.clientList[ci];
      clients.push({ peerId: c.peerId, mech: c.mechIndex, connected: c.connected, control: this.controls[c.mechIndex],
        ...c.stats, rate: { ...c.rate }, newestTick: c.newestTick, ackEventTick: c.ackEventTick });
    }
    return { tick: this.sim.tick, round: this.round, unknownPackets: this.unknownPackets,
      refused: this.limiter.refused, events: this.events.count, clients };
  }

  dispose() {
    for (const u of this.unsubs) u();
    this.unsubs.length = 0;
    this.clients.clear();
    this.clientList.length = 0;
    this.channel = null;
  }

  // ---- internals ----

  #checkSilence() {
    const limit = NET_SESSION.dropAfterMs / 1000;
    const firstLimit = limit + NET_LOBBY.startDelayMs / 1000;   // a client still mounting its arena gets longer
    for (let ci = 0; ci < this.clientList.length; ci++) {
      const c = this.clientList[ci];
      const lim = c.started ? limit : firstLimit;
      if (c.connected && this.controls[c.mechIndex] === CONTROL.REMOTE && this.time - c.heardAt > lim) {
        this.controls[c.mechIndex] = CONTROL.DROPPED;   // AI drives until the client is heard again
      }
    }
  }

  #rollStats() {
    const span = this.time - this.statsAt;
    for (let ci = 0; ci < this.clientList.length; ci++) {
      const c = this.clientList[ci];
      const s = c.stats, w = c.windowStart, r = c.rate;
      r.bytesIn = (s.bytesIn - w.bytesIn) / span;
      r.bytesOut = (s.bytesOut - w.bytesOut) / span;
      r.packetsIn = (s.packetsIn - w.packetsIn) / span;
      w.bytesIn = s.bytesIn; w.bytesOut = s.bytesOut; w.packetsIn = s.packetsIn;
    }
    this.statsAt = this.time;
  }
}
