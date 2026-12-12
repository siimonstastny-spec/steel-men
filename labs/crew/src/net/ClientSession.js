// STEEL MEN: Crew - client side of a network match (block C7). Sends one command per simulation tick (the last
// NET_SESSION.cmdRedundancy commands in every packet, against loss), keeps a ring of decoded snapshots and gives the
// view an interpolated state NET_SESSION.interpDelayMs behind the newest snapshot, plus the received events at the
// render clock. Also tracks the RTT and the host-acknowledged command tick (for the prediction of phase B).
// No three.js, no DOM, no clock: time comes from update(dt) (the client's own time, also the RTT stamps).
//
//   const client = new ClientSession({ channel, hostId, hz, round, commandSource: (cmd, tick) => { ...fill... } });
//   client.update(dt);                 // every frame: render clock, commands at hz
//   client.sample(state);              // state = createInterpState(): interpolated mechs / projectiles / monsters (C26)
//   client.drainEvents((e) => ...);    // events whose tick the render clock has passed (in order, once)
//   client.latest                      // newest snapshot (discrete state: HP, heat, ammo, result...)
//   client.roundSeed                   // [C45] uint32 seed of the current round (-1 before its first snapshot)
//   client.stats()                     // rtt, B/s, lost events, stale / invalid snapshots
//   client.dispose();
// Snapshots and commands are recycled objects; the only per-packet allocation is the DataView of a received message.

import { angleDiff, clamp, lerp, lerpAngle } from '../sim/math.js';
import { NET_SESSION, NET_LIMITS } from '../config/net.js';
import {
  CommandHistory, PacketReader, createPacketWriter, createSnapshot, decodeSnapshot, encodeCommands, isProbePacket,
} from './protocol.js';

/** Interpolated state for the view (filled by ClientSession.sample) */
export function createInterpState() {
  const mechs = [];
  for (let i = 0; i < NET_SESSION.maxMechs; i++) {
    mechs.push({ x: 0, z: 0, legYaw: 0, twist: 0, pitch: 0, speed: 0, strafeSpeed: 0, alt: 0, snap: null });   // [C86] alt
  }
  const projectiles = [];
  for (let i = 0; i < NET_SESSION.maxSnapshotProjectiles; i++) {
    projectiles.push({ id: 0, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, kind: 0, owner: -1, team: 0 });
  }
  // [C26] Defense: monsters by host pool slot (active = in the pool), the newer snapshot's Defense section
  const monsters = [];
  for (let i = 0; i < NET_SESSION.maxMonsters; i++) {
    monsters.push({ active: false, id: 0, x: 0, z: 0, yaw: 0, state: 0, timer: 0, snap: null });
  }
  return {
    // tick = render clock in ticks (fractional); sampleTick = [C57] tick of the snapshot the discrete fields (o.snap: arms...)
    // come from (read-only for the view: animation of other mechs, src/anim/ArmTracker.js)
    valid: false, time: 0, tick: 0, sampleTick: 0, extrapolated: false, mechCount: 0, mechs, projCount: 0, projectiles,
    monsterCount: 0, monsters, defense: null,
  };
}

function createEventRecord() { return { tick: 0, type: 0, a: 0, b: 0, c: 0, d: -1, x: 0, y: 0, z: 0, u: 0, v: 0, f: 0 }; }

export class ClientSession {
  /**
   * @param {object} o
   * @param {object} o.channel        network channel (lobby's)
   * @param {string} o.hostId         snapshots are accepted only from this peer
   * @param {number} o.hz             simulation rate (ARENA_SIM.hz)
   * @param {number} [o.round]        round of the start message
   * @param {(cmd, tick) => void} o.commandSource  fills the net command (createNetCommand shape) for a tick
   * @param {() => void} [o.onHostLost]
   */
  constructor({ channel, hostId, hz, round = 1, commandSource, onHostLost = null }) {
    this.channel = channel;
    this.hostId = hostId;
    this.dtSim = 1 / hz;
    this.round = round & 255;
    this.roundSeed = -1;         // [C45] uint32 seed of the current round from its snapshots (-1 = none yet)
    this.commandSource = commandSource;
    this.onHostLost = onHostLost;
    this.time = 0;
    this.acc = 0;
    this.started = false;
    this.hostLost = false;
    this.cmdTick = 0;
    this.history = new CommandHistory(NET_SESSION.cmdHistoryTicks);
    this.cmdHeader = { round: this.round, ackSnapTick: 0, ackEventTick: 0, stamp: 0 };
    this.writer = createPacketWriter();
    this.reader = new PacketReader();
    this.ring = [];
    for (let i = 0; i < NET_SESSION.snapshotBuffer; i++) this.ring.push(createSnapshot());
    this.scratch = createSnapshot();
    this.newest = -1;            // ring index of the newest snapshot
    this.snapshotSeq = 0;        // +1 per accepted (newer) snapshot: the prediction reconciles when it changes
    this.count = 0;
    this.renderTime = 0;         // host time (s) being shown
    this.rtt = 0;                // s (smoothed)
    this.rttSamples = 0;
    this.rttDev = 0;             // s: smoothed |sample - rtt| (network jitter; widens the command lead)
    this.lastEventTick = 0;      // events delivered into the queue through this tick
    this.queue = [];
    for (let i = 0; i < NET_SESSION.clientEventQueue; i++) this.queue.push(createEventRecord());
    this.qStart = 0;
    this.qCount = 0;
    this.st = {
      snapshotsIn: 0, bytesIn: 0, invalid: 0, stale: 0, foreign: 0, oversize: 0,
      packetsOut: 0, bytesOut: 0, eventTicksLost: 0, eventsDropped: 0, resyncs: 0, extrapolated: 0,
    };
    this.rate = { bytesIn: 0, bytesOut: 0, snapshotsIn: 0 };
    this.windowStart = { bytesIn: 0, bytesOut: 0, snapshotsIn: 0, at: 0 };
    this.unsubs = [
      channel.onFast((from, data) => this.receive(from, data)),
      channel.onPeers((ch) => {
        for (const p of ch.left) {
          if (p.id === this.hostId && !this.hostLost) { this.hostLost = true; this.onHostLost?.(); }
        }
      }),
    ];
  }

  /** Newest snapshot or null */
  get latest() { return this.newest >= 0 ? this.ring[this.newest] : null; }

  /** Ticks our commands run ahead of the newest snapshot (≈ RTT + lead) */
  get leadTicks() { return this.latest ? this.cmdTick - this.latest.tick : 0; }

  /** How far (0..1) the client clock is past its last command tick (interpolation of the predicted own mech) */
  get tickAlpha() { return this.started ? Math.min(1, this.acc / this.dtSim) : 0; }

  /** Our own command of a tick (the prediction replays them after a snapshot) or null */
  commandAt(tick) { return this.history.at(tick); }

  /** Is the client running (first snapshot of the round received, host present)? */
  get running() { return this.started && !this.hostLost; }

  // ---------------------------------------------------------------- receive

  receive(from, data) {
    if (from !== this.hostId) { this.st.foreign++; return; }
    const bytes = data?.byteLength ?? 0;
    if (bytes > NET_LIMITS.maxPacketBytes) { this.st.oversize++; return; }
    const r = this.reader;
    const s = this.scratch;
    if (!r.attach(data)) { this.st.invalid++; return; }
    if (isProbePacket(r)) return;   // the lobby's link probe (LinkProbe) answers it
    if (!decodeSnapshot(r, s)) { this.st.invalid++; return; }
    if (s.round !== this.round) {
      const ahead = (s.round - this.round) & 255;
      if (ahead === 0 || ahead >= 128) return;   // a straggler of an older round
      this.#newRound(s.round);
    }
    this.roundSeed = s.roundSeed;   // [C45] NetMirror resets a new round with it
    this.st.snapshotsIn++;
    this.st.bytesIn += bytes;
    this.#measureRtt(s);
    this.#takeEvents(s);
    const newest = this.latest;
    if (newest && s.tick <= newest.tick) { this.st.stale++; return; }   // late / duplicate: events taken, state not
    // swap the scratch into the ring (no copy)
    const idx = (this.newest + 1) % this.ring.length;
    this.scratch = this.ring[idx];
    this.ring[idx] = s;
    s.receivedAt = this.time;
    this.newest = idx;
    this.snapshotSeq++;
    if (this.count < this.ring.length) this.count++;
    this.cmdHeader.ackSnapTick = s.tick;
    if (!this.started) {
      this.started = true;
      this.cmdTick = this.#targetTick();
      this.renderTime = s.tick * this.dtSim - NET_SESSION.interpDelayMs / 1000;
    }
  }

  #newRound(round) {
    this.round = round;
    this.cmdHeader.round = round;
    this.cmdHeader.ackSnapTick = 0;
    this.cmdHeader.ackEventTick = 0;
    this.newest = -1;
    this.count = 0;
    this.started = false;
    this.lastEventTick = 0;
    this.qStart = 0;
    this.qCount = 0;
    this.history.clear();
  }

  #measureRtt(s) {
    if (!s.echoStamp) return;
    const now = (Math.round(this.time * 1000) >>> 0);
    const sample = ((now - s.echoStamp) >>> 0) - s.holdMs;
    if (sample < 0 || sample > NET_SESSION.maxRttMs) return;
    const v = sample / 1000;
    if (this.rttSamples === 0) this.rtt = v;
    else {
      this.rttDev = lerp(this.rttDev, Math.abs(v - this.rtt), NET_SESSION.rttSmoothing);
      this.rtt = lerp(this.rtt, v, NET_SESSION.rttSmoothing);
    }
    this.rttSamples++;
  }

  #takeEvents(s) {
    if (s.eventsFrom > this.lastEventTick) this.st.eventTicksLost += s.eventsFrom - this.lastEventTick;
    for (let i = 0; i < s.eventCount; i++) {
      const e = s.events[i];
      if (e.tick <= this.lastEventTick) continue;   // already delivered (resent until acknowledged)
      this.#enqueue(e);
    }
    if (s.eventsThrough > this.lastEventTick) this.lastEventTick = s.eventsThrough;
    this.cmdHeader.ackEventTick = this.lastEventTick;
  }

  #enqueue(src) {
    const q = this.queue;
    if (this.qCount >= q.length) { this.qStart = (this.qStart + 1) % q.length; this.qCount--; this.st.eventsDropped++; }
    const e = q[(this.qStart + this.qCount) % q.length];
    this.qCount++;
    e.tick = src.tick; e.type = src.type; e.a = src.a; e.b = src.b; e.c = src.c; e.d = src.d;
    e.x = src.x; e.y = src.y; e.z = src.z; e.u = src.u; e.v = src.v; e.f = src.f;
  }

  // ---------------------------------------------------------------- update / send

  /** Advances the client clock: render clock, then one command per simulation tick */
  update(dt) {
    if (!(dt > 0)) return;
    this.time += dt;
    if (this.time - this.windowStart.at >= NET_SESSION.statsWindowMs / 1000) this.#rollStats();
    if (!this.started || this.hostLost) return;
    this.#advanceRenderClock(dt);
    this.acc += dt;
    let steps = 0;
    while (this.acc >= this.dtSim && steps < NET_SESSION.maxTicksPerUpdate) {
      this.acc -= this.dtSim;
      steps++;
      this.#tick();
    }
    if (this.acc >= this.dtSim) this.acc = 0;
  }

  /**
   * Host tick our next command should be for. The newest snapshot was already one network leg old when it arrived,
   * and the command needs another leg: snapshot tick + time since it arrived + full RTT + lead. The lead covers one
   * lost packet (the next one carries the command again, NET_SESSION.cmdRedundancy) plus the measured jitter; before
   * the first RTT sample a conservative guess (early commands just wait in the host's buffer, late ones are lost).
   * Round over (host tick frozen): just past the last tick.
   */
  #targetTick() {
    const s = this.latest;
    if (s.phase) return s.tick + 1;
    const rtt = this.rttSamples > 0 ? this.rtt : NET_SESSION.initialRttMs / 1000;
    const jitter = Math.min(NET_SESSION.jitterLeadFactor * this.rttDev, NET_SESSION.maxJitterLeadMs / 1000);
    const ahead = (this.time - s.receivedAt) + rtt + NET_SESSION.commandLeadMs / 1000 + jitter;
    return s.tick + Math.ceil(ahead / this.dtSim);
  }

  #tick() {
    this.cmdTick++;
    const target = this.#targetTick();
    // behind the estimate = our commands would arrive late: catch up at once (the host gets the skipped ticks as
    // copies of the previous command); ahead only costs latency: re-sync only beyond the tolerance
    if (this.cmdTick < target || this.cmdTick > target + NET_SESSION.tickDriftTolerance) {
      this.cmdTick = target;
      this.st.resyncs++;
    }
    const tick = this.cmdTick;
    const cmd = this.history.slot(tick);
    cmd.tick = tick;
    this.commandSource(cmd, tick);
    const h = this.cmdHeader;
    h.stamp = (Math.round(this.time * 1000) >>> 0) || 1;   // 0 = "no stamp"
    const bytes = encodeCommands(this.writer, h, this.history, tick, NET_SESSION.cmdRedundancy);
    if (!bytes) return;
    this.channel.sendFast(bytes, this.hostId);
    this.st.packetsOut++;
    this.st.bytesOut += bytes.byteLength;
  }

  #advanceRenderClock(dt) {
    const s = this.latest;
    this.renderTime += dt;
    const target = s.tick * this.dtSim + (this.time - s.receivedAt) - NET_SESSION.interpDelayMs / 1000;
    const err = target - this.renderTime;
    if (Math.abs(err) * 1000 > NET_SESSION.clockSnapMs) this.renderTime = target;
    else this.renderTime += err * NET_SESSION.clockCorrection;
  }

  // ---------------------------------------------------------------- view

  /**
   * Fills `out` (createInterpState) with the state at the render clock: mechs and projectiles interpolated between
   * the two snapshots around it (extrapolated a little past the newest). out.mechs[i].snap = the newer snapshot's mech
   * (discrete fields: HP, heat, arms, alive...). Returns false before the first snapshot.
   */
  sample(out) {
    out.valid = false;
    if (this.count === 0) return false;
    const n = this.ring.length;
    const dtSim = this.dtSim;
    const rt = this.renderTime;
    const newest = this.ring[this.newest];
    let a = newest, b = newest;
    let alpha = 0;
    let extrap = false;          // at / past the newest snapshot: extrapolate from it and the one before
    let extra = 0;               // s past the newest snapshot
    if (rt >= newest.tick * dtSim) {
      extrap = true;
      if (this.count > 1) a = this.ring[(this.newest - 1 + n) % n];
      extra = Math.min(rt - newest.tick * dtSim, NET_SESSION.extrapolateMaxMs / 1000);
      if (extra > 0) this.st.extrapolated++;
    } else {
      // b = the oldest snapshot after rt, a = the one before it (none: rt is before the oldest -> hold the oldest)
      for (let k = 1; k < this.count; k++) {
        const prev = this.ring[(this.newest - k + n) % n];
        if (prev.tick * dtSim <= rt) { a = prev; break; }
        b = prev; a = prev;
      }
      const ta = a.tick * dtSim, tb = b.tick * dtSim;
      if (a !== b && tb > ta) alpha = clamp((rt - ta) / (tb - ta), 0, 1);
    }
    const tb = b.tick * dtSim;
    out.time = rt;
    out.tick = rt / dtSim;
    out.sampleTick = b.tick;     // [C57] read by the view only
    out.extrapolated = extra > 0;
    const nm = b.mechCount;
    out.mechCount = nm;
    for (let i = 0; i < nm; i++) {
      const mb = b.mechs[i];
      const ma = i < a.mechCount ? a.mechs[i] : mb;
      const o = out.mechs[i];
      o.snap = mb;
      if (ma.alive !== mb.alive) {
        // [C26] destroyed / respawned in between (Defense respawn at its spawn point): jump, do not slide across the map
        o.x = mb.x; o.z = mb.z; o.legYaw = mb.legYaw; o.twist = mb.twist; o.pitch = mb.pitch;
        o.speed = mb.speed; o.strafeSpeed = mb.strafeSpeed;
      } else if (extrap) {
        const span = (b.tick - a.tick) * dtSim;
        const f = span > 0 ? extra / span : 0;
        o.x = mb.x + (mb.x - ma.x) * f;
        o.z = mb.z + (mb.z - ma.z) * f;
        o.legYaw = mb.legYaw + angleDiff(ma.legYaw, mb.legYaw) * f;
        o.twist = mb.twist; o.pitch = mb.pitch; o.speed = mb.speed; o.strafeSpeed = mb.strafeSpeed;
      } else {
        o.x = lerp(ma.x, mb.x, alpha);
        o.z = lerp(ma.z, mb.z, alpha);
        o.legYaw = lerpAngle(ma.legYaw, mb.legYaw, alpha);
        o.twist = lerp(ma.twist, mb.twist, alpha);
        o.pitch = lerp(ma.pitch, mb.pitch, alpha);
        o.speed = lerp(ma.speed, mb.speed, alpha);
        o.strafeSpeed = lerp(ma.strafeSpeed, mb.strafeSpeed, alpha);
      }
      // [C86] height over the ground (a jump, a roof): interpolated; extrapolation / a respawn keep the newer value
      o.alt = ma.alive !== mb.alive || extrap ? mb.act.alt : lerp(ma.act.alt, mb.act.alt, alpha);
    }
    // projectiles: matched by id in both snapshots -> interpolated; only in the newer -> moved by its velocity
    const np = b.projCount;
    out.projCount = np;
    for (let i = 0; i < np; i++) {
      const pb = b.projectiles[i];
      const o = out.projectiles[i];
      o.id = pb.id; o.vx = pb.vx; o.vy = pb.vy; o.vz = pb.vz; o.kind = pb.kind; o.owner = pb.owner; o.team = pb.team;
      let pa = null;
      if (!extrap && a !== b) {
        for (let j = 0; j < a.projCount; j++) if (a.projectiles[j].id === pb.id) { pa = a.projectiles[j]; break; }
      }
      if (pa) {
        o.x = lerp(pa.x, pb.x, alpha); o.y = lerp(pa.y, pb.y, alpha); o.z = lerp(pa.z, pb.z, alpha);
      } else {
        const dtp = extrap ? extra : rt - tb;   // negative: before the snapshot that first showed it
        o.x = pb.x + pb.vx * dtp; o.y = pb.y + pb.vy * dtp; o.z = pb.z + pb.vz * dtp;
      }
    }
    this.#sampleMonsters(out, a, b, alpha, extrap, extra, rt - tb);
    out.valid = true;
    return true;
  }

  /**
   * [C26] Monsters: matched by slot + id in both snapshots -> interpolated (extrapolated past the newest); only in the
   * newer (just spawned / slot reused) -> its position. State and timer from the nearer snapshot (the timer counted on).
   */
  #sampleMonsters(out, a, b, alpha, extrap, extra, sinceB) {
    const db = b.defense;
    const list = out.monsters;
    if (!db.present) {
      out.defense = null;
      if (out.monsterCount > 0) for (let i = 0; i < out.monsterCount; i++) list[i].active = false;
      out.monsterCount = 0;
      return;
    }
    out.defense = db;
    const da = a.defense;
    const cap = Math.min(db.capacity, list.length);
    const span = (b.tick - a.tick) * this.dtSim;
    const f = extrap && span > 0 ? extra / span : 0;
    for (let i = cap; i < out.monsterCount; i++) list[i].active = false;
    out.monsterCount = cap;
    for (let i = 0; i < cap; i++) {
      const mb = db.monsters[i];
      const o = list[i];
      o.active = mb.active;
      o.snap = mb.active ? mb : null;
      if (!mb.active) continue;
      o.id = mb.id;
      const ma = da.present && i < da.capacity && da.monsters[i].active && da.monsters[i].id === mb.id ? da.monsters[i] : null;
      if (!ma || a === b) {
        o.x = mb.x; o.z = mb.z; o.yaw = mb.yaw; o.state = mb.state;
        o.timer = Math.max(0, mb.timer - Math.max(0, sinceB));
      } else if (extrap) {
        o.x = mb.x + (mb.x - ma.x) * f; o.z = mb.z + (mb.z - ma.z) * f;
        o.yaw = mb.yaw + angleDiff(ma.yaw, mb.yaw) * f;
        o.state = mb.state; o.timer = Math.max(0, mb.timer - extra);
      } else {
        o.x = lerp(ma.x, mb.x, alpha); o.z = lerp(ma.z, mb.z, alpha); o.yaw = lerpAngle(ma.yaw, mb.yaw, alpha);
        const near = alpha < 0.5 ? ma : mb;
        o.state = near.state;
        o.timer = near === ma ? Math.max(0, ma.timer - alpha * span) : mb.timer + (1 - alpha) * span;
      }
    }
  }

  /**
   * Calls fn(event) for every received event whose tick the render clock has reached, in order, once.
   * fn returning false stops the drain: that event and the rest stay queued (the caller's buffer is full).
   */
  drainEvents(fn) {
    const limit = this.renderTime / this.dtSim;
    const q = this.queue;
    while (this.qCount > 0) {
      const e = q[this.qStart];
      if (e.tick > limit) break;
      if (fn(e) === false) break;
      this.qStart = (this.qStart + 1) % q.length;
      this.qCount--;
    }
  }

  stats() {
    const s = this.latest;
    return {
      started: this.started, hostLost: this.hostLost, round: this.round, roundSeed: this.roundSeed,
      rttMs: Math.round(this.rtt * 1000), jitterMs: Math.round(this.rttDev * 1000), cmdTick: this.cmdTick, newestTick: s ? s.tick : 0,
      ackCmdTick: s ? s.ackCmdTick : 0, leadTicks: this.leadTicks, lastEventTick: this.lastEventTick,
      queuedEvents: this.qCount, ...this.st, rate: { ...this.rate },
    };
  }

  dispose() {
    for (const u of this.unsubs) u();
    this.unsubs.length = 0;
    this.channel = null;
  }

  #rollStats() {
    const w = this.windowStart;
    const span = this.time - w.at;
    if (span <= 0) return;
    this.rate.bytesIn = (this.st.bytesIn - w.bytesIn) / span;
    this.rate.bytesOut = (this.st.bytesOut - w.bytesOut) / span;
    this.rate.snapshotsIn = (this.st.snapshotsIn - w.snapshotsIn) / span;
    w.bytesIn = this.st.bytesIn; w.bytesOut = this.st.bytesOut; w.snapshotsIn = this.st.snapshotsIn; w.at = this.time;
  }
}
