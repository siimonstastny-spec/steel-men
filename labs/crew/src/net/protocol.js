// STEEL MEN: Crew - binary network protocol (block C7): command packets (client -> host), snapshots (host -> client),
// the host's event history and the decoded snapshot state. No three.js, no DOM: the host part runs without a window.
// Little-endian; every packet starts with  u8 version (NET_QUANT.version), u8 type (PACKET), u16 length (real bytes;
// the rest is padding, see packet.js). Full layout: docs/notes/c7-net.md, "Protokol".
//
//   encodeCommands(w, header, history, newestTick, count) -> Uint8Array | null
//   decodeCommands(r, out) -> true when the packet is a valid command packet (out filled)
//   encodeSnapshot(w, sim, client, controls, events, round, phaseOver) -> Uint8Array | null
//   decodeSnapshot(r, snap) -> true when valid (snap filled)
//   new EventHistory(capacity, ticks): record(sim) after every step; the host resends unacknowledged events

import { PacketReader, PacketWriter } from './packet.js';
import { NET_QUANT, NET_SESSION, NET_LIMITS } from '../config/net.js';
import { ENERGY_SHARES } from '../sim/energy.js';

export { PacketReader, PacketWriter };

/** Packet types (header byte 1) */
export const PACKET = Object.freeze({ COMMANDS: 1, SNAPSHOT: 2, PING: 3, PONG: 4 });   // PING / PONG: LinkProbe (C7d)

const HEADER_BYTES = 4;
const NONE_U8 = 255;          // "no value" in a uint8 field (your mech index: spectator; ticks-ago: never / long ago)
const Q = NET_QUANT;

// mech flag bits
const M_ALIVE = 1, M_OVERHEATED = 2, M_SPRINTING = 4, M_HUMAN = 8, M_DROPPED = 16;
// arm flag bits
const A_ALIVE = 1, A_TRIGGER = 2, A_RELOADING = 4, A_BEAM = 8, A_BEAM_HIT = 16, A_RAISE_SHOT = 32, A_SWING = 64;   // C13: raise

/** Controller of a mech as the snapshot reports it (host side) */
export const CONTROL = Object.freeze({ AI: 0, LOCAL: 1, REMOTE: 2, DROPPED: 3 });

// ---------------------------------------------------------------- commands

const EVEN = 1 / ENERGY_SHARES;

/**
 * A network command: the simulation's command shape (src/sim/mech.js createCommand: boolean flags incl. lockTarget,
 * lockIndex, energy { shield, weapons, move }) + tick
 */
export function createNetCommand() {
  const c = { tick: 0, throttle: 0, turn: 0, strafe: 0, aimYaw: 0, aimPitch: 0, lockIndex: Q.noTarget,
    energy: { shield: EVEN, weapons: EVEN, move: EVEN } };
  for (const f of Q.commandFlags) c[f] = false;
  return c;
}

const share = (v) => (typeof v === 'number' && v > 0 && Number.isFinite(v) ? v : 0);

/**
 * Copies a command (sim shape or net shape) into another; tick set separately. The energy object of dst is kept and
 * filled (never replaced: the simulation and the AI write into cmd.energy).
 */
export function copyCommand(src, dst) {
  dst.throttle = src.throttle; dst.turn = src.turn; dst.strafe = src.strafe;
  dst.aimYaw = src.aimYaw; dst.aimPitch = src.aimPitch;
  dst.lockIndex = Number.isInteger(src.lockIndex) ? src.lockIndex : Q.noTarget;
  const e = src.energy;
  if (!dst.energy || typeof dst.energy !== 'object') dst.energy = { shield: EVEN, weapons: EVEN, move: EVEN };
  if (e && typeof e === 'object') {
    dst.energy.shield = share(e.shield); dst.energy.weapons = share(e.weapons); dst.energy.move = share(e.move);
  } else {
    dst.energy.shield = EVEN; dst.energy.weapons = EVEN; dst.energy.move = EVEN;
  }
  const flags = Q.commandFlags;
  for (let i = 0; i < flags.length; i++) dst[flags[i]] = src[flags[i]] === true;
  return dst;
}

const axis = (v) => (typeof v === 'number' ? v * Q.axisScale : 0);

function writeCommand(w, c) {
  w.i8(axis(c.throttle)); w.i8(axis(c.turn)); w.i8(axis(c.strafe));
  w.angle(c.aimYaw || 0);
  w.angle(c.aimPitch || 0);
  let bits = 0;
  const flags = Q.commandFlags;
  for (let i = 0; i < flags.length; i++) if (c[flags[i]] === true) bits |= 1 << i;
  w.u8(bits);
  w.i8(Number.isInteger(c.lockIndex) ? c.lockIndex : Q.noTarget);
  // reactor split: normalised shares x energyScale (the simulation normalises again)
  const e = c.energy;
  const s = e ? share(e.shield) : EVEN, wp = e ? share(e.weapons) : EVEN, mv = e ? share(e.move) : EVEN;
  const sum = s + wp + mv;
  const k = sum > 0 ? Q.energyScale / sum : 0;
  if (k > 0) {
    // the three bytes sum to exactly energyScale (remainder to the largest): decode -> encode is then the identity,
    // so a command rounded by quantizeCommand (prediction) goes out unchanged
    let a = Math.round(s * k), b = Math.round(wp * k), c = Math.round(mv * k);
    const rest = Q.energyScale - (a + b + c);
    if (a >= b && a >= c) a += rest; else if (b >= c) b += rest; else c += rest;
    w.u8(a); w.u8(b); w.u8(c);
  } else { w.u8(0); w.u8(0); w.u8(0); }
}

function readCommand(r, c) {
  c.throttle = r.i8() / Q.axisScale; c.turn = r.i8() / Q.axisScale; c.strafe = r.i8() / Q.axisScale;
  if (c.throttle < -1) c.throttle = -1;   // int8 -128
  if (c.turn < -1) c.turn = -1;
  if (c.strafe < -1) c.strafe = -1;
  c.aimYaw = r.angle();
  c.aimPitch = r.angle();
  const bits = r.u8();
  const flags = Q.commandFlags;
  for (let i = 0; i < flags.length; i++) c[flags[i]] = (bits & (1 << i)) !== 0;
  c.lockIndex = r.i8();
  const s = r.u8(), wp = r.u8(), mv = r.u8();
  const sum = s + wp + mv;
  if (sum > 0) { c.energy.shield = s / sum; c.energy.weapons = wp / sum; c.energy.move = mv / sum; }
  else { c.energy.shield = EVEN; c.energy.weapons = EVEN; c.energy.move = EVEN; }
}

const quantWriter = new PacketWriter(HEADER_BYTES * 8);
const quantReader = new PacketReader();

/**
 * Rounds a command in place exactly as the wire does (write + read back): the client's prediction then steps with the
 * same values the host will apply. The result is a valid net / sim command.
 */
export function quantizeCommand(c) {
  quantWriter.reset();
  writeCommand(quantWriter, c);
  quantReader.rewind(quantWriter);
  readCommand(quantReader, c);
  return c;
}

/**
 * Ring of the client's own commands by tick (the last NET_SESSION.cmdRedundancy go into every packet).
 * at(tick) -> the stored command for that tick or null.
 */
export class CommandHistory {
  constructor(size) {
    this.size = size;
    this.list = new Array(size);
    for (let i = 0; i < size; i++) { this.list[i] = createNetCommand(); this.list[i].tick = -1; }
  }

  slot(tick) { return this.list[((tick % this.size) + this.size) % this.size]; }

  at(tick) {
    const c = this.slot(tick);
    return c.tick === tick ? c : null;
  }

  clear() { for (let i = 0; i < this.size; i++) this.list[i].tick = -1; }
}

/**
 * Command packet:  header | u8 round | u32 ackSnapTick | u32 ackEventTick | u32 stamp | u32 firstTick | u8 count |
 * count x command (consecutive ticks from firstTick). header = { round, ackSnapTick, ackEventTick, stamp }.
 * Commands missing from the history (a skipped tick) repeat the next older one that exists.
 */
export function encodeCommands(w, header, history, newestTick, count) {
  w.reset();
  w.u8(Q.version); w.u8(PACKET.COMMANDS); w.u16(0);
  w.u8(header.round);
  w.u32(header.ackSnapTick); w.u32(header.ackEventTick); w.u32(header.stamp);
  // only commands the history really has: skip leading ticks never written (start of the match, after a resync)
  let first = Math.max(0, newestTick - count + 1);
  while (first < newestTick && !history.at(first)) first++;
  w.u32(first);
  w.u8(newestTick - first + 1);
  let last = null;
  for (let t = first; t <= newestTick; t++) {
    const c = history.at(t) ?? last ?? history.at(newestTick);
    if (!c) return null;
    writeCommand(w, c);
    last = c;
  }
  w.patchU16(2, w.pos);
  return w.finish();
}

/** out: { round, ackSnapTick, ackEventTick, stamp, firstTick, count, cmds: [net command] (NET_LIMITS.maxCmdsPerPacket) } */
export function createCommandPacket() {
  const cmds = [];
  for (let i = 0; i < NET_LIMITS.maxCmdsPerPacket; i++) cmds.push(createNetCommand());
  return { round: 0, ackSnapTick: 0, ackEventTick: 0, stamp: 0, firstTick: 0, count: 0, cmds };
}

// ---------------------------------------------------------------- link probe (block C7d)

const PROBE_BYTES = HEADER_BYTES + 8;

/** Link probe packet (src/net/LinkProbe.js): header (PING / PONG) | u32 seq | u32 stamp (the pinger's ms, echoed back) */
export function encodeProbe(w, type, seq, stamp) {
  w.reset();
  w.u8(Q.version); w.u8(type); w.u16(PROBE_BYTES);
  w.u32(seq); w.u32(stamp);
  return w.finish();
}

/** Decodes a probe (r attached) into out { type, seq, stamp }; false = not a probe of this version */
export function decodeProbe(r, out) {
  if (!r.ok || r.remaining < PROBE_BYTES) return false;
  const v = r.u8(), type = r.u8(), len = r.u16();
  if (v !== Q.version || (type !== PACKET.PING && type !== PACKET.PONG) || len !== PROBE_BYTES) return false;
  out.type = type;
  out.seq = r.u32();
  out.stamp = r.u32();
  return r.ok;
}

/** Is the attached packet a link probe? (sessions skip them silently: the lobby's LinkProbe answers them) */
export function isProbePacket(r) {
  if (!r.ok || r.remaining < HEADER_BYTES) return false;
  const type = r.peekU8(1);
  return r.peekU8(0) === Q.version && (type === PACKET.PING || type === PACKET.PONG);
}

function readHeader(r, type) {
  if (r.u8() !== Q.version || r.u8() !== type) return false;
  const len = r.u16();
  if (!r.ok || len < HEADER_BYTES) return false;
  r.limit(len);
  return r.ok;
}

/** Decodes a command packet (r already attached); false = malformed / wrong version (drop it) */
export function decodeCommands(r, out) {
  if (!readHeader(r, PACKET.COMMANDS)) return false;
  out.round = r.u8();
  out.ackSnapTick = r.u32(); out.ackEventTick = r.u32(); out.stamp = r.u32();
  out.firstTick = r.u32();
  const n = r.u8();
  if (!r.ok || n < 1 || n > out.cmds.length) return false;
  for (let i = 0; i < n; i++) {
    const c = out.cmds[i];
    readCommand(r, c);
    c.tick = out.firstTick + i;
  }
  out.count = n;
  return r.ok;
}

// ---------------------------------------------------------------- events

/** Ring of the simulation's events with their tick (host): resent until each client acknowledges them */
export class EventHistory {
  constructor(capacity = NET_SESSION.eventHistoryMax, ticks = NET_SESSION.eventHistoryTicks) {
    this.capacity = capacity;
    this.ticks = ticks;
    this.list = new Array(capacity);
    for (let i = 0; i < capacity; i++) {
      this.list[i] = { tick: 0, type: 0, a: 0, b: 0, c: 0, d: -1, x: 0, y: 0, z: 0, u: 0, v: 0, f: 0 };
    }
    this.start = 0;           // index of the oldest
    this.count = 0;
    this.trimmedThrough = 0;  // highest tick whose events were (partly) thrown away: older ticks cannot be resent
  }

  clear() { this.start = 0; this.count = 0; this.trimmedThrough = 0; }

  at(i) { return this.list[(this.start + i) % this.capacity]; }

  #dropOldest() {
    const e = this.list[this.start];
    if (e.tick > this.trimmedThrough) this.trimmedThrough = e.tick;
    this.start = (this.start + 1) % this.capacity;
    this.count--;
  }

  /** Copies sim.events of the tick just stepped */
  record(sim) {
    const tick = sim.tick;
    while (this.count > 0 && this.at(0).tick <= tick - this.ticks) this.#dropOldest();
    const ev = sim.events;
    for (let i = 0; i < ev.count; i++) {
      if (this.count >= this.capacity) this.#dropOldest();
      const s = ev.list[i];
      const e = this.list[(this.start + this.count) % this.capacity];
      this.count++;
      e.tick = tick; e.type = s.type; e.a = s.a; e.b = s.b; e.c = s.c; e.d = s.d;
      e.x = s.x; e.y = s.y; e.z = s.z; e.u = s.u; e.v = s.v; e.f = s.f | 0;
    }
    // ticks with no events need no record: "through tick T" covers them
  }
}

// ---------------------------------------------------------------- snapshot

const posQ = (v) => v * Q.posScale;
const ago = (tick, past) => (past < 0 || tick - past >= NONE_U8 ? NONE_U8 : tick - past);

function writeMech(w, sim, m, control) {
  let f = 0;
  if (m.alive) f |= M_ALIVE;
  if (m.overheated) f |= M_OVERHEATED;
  if (m.sprinting) f |= M_SPRINTING;
  if (control === CONTROL.LOCAL || control === CONTROL.REMOTE) f |= M_HUMAN;
  if (control === CONTROL.DROPPED) f |= M_DROPPED;
  w.u8(f);
  w.i32(posQ(m.x)); w.i32(posQ(m.z));
  w.angle(m.legYaw); w.angle(m.twist); w.angle(m.pitch);
  w.i16(m.speed * Q.speedScale); w.i16(m.strafeSpeed * Q.speedScale);
  w.u16(m.heat * Q.heatScale);
  w.u16(m.mobility * Q.shareScale); w.u16(m.turnShare * Q.shareScale);
  const parts = m.partHp;
  w.u8(parts.length);
  for (let i = 0; i < parts.length; i++) w.u16(Math.max(0, parts[i]) * Q.hpScale);
  w.u8(m.arms.length);
  for (let i = 0; i < m.arms.length; i++) {
    const a = m.arms[i];
    let af = 0;
    if (a.alive) af |= A_ALIVE;
    if (a.trigger) af |= A_TRIGGER;
    if (a.reloadTimer > 0) af |= A_RELOADING;
    if (a.beamOn) af |= A_BEAM;
    if (a.beamHit >= 0) af |= A_BEAM_HIT;
    if (a.raiseShot) af |= A_RAISE_SHOT;
    if (a.swingTimer >= 0) af |= A_SWING;
    w.u8(af);
    w.u16(a.ammo);
    w.u16(a.reloadTimer * Q.timeScale);
    w.u16(Math.max(0, a.cooldown) * Q.timeScale);
    w.u16(a.raise * Q.shareScale);              // [C13] arm raise 0 (hanging) .. 1 (aimed): uint16 thousandths
    w.u16(a.raiseIdle * Q.timeScale);           // ... s without trigger (lowers after armRaise.holdSeconds): uint16 ms
    if (a.swingTimer >= 0) w.u16(a.swingTimer * Q.timeScale);   // ... melee wind-up left (A_SWING): uint16 ms
    w.u8(ago(sim.tick, a.firedTick));
    if (a.beamOn) {
      const b = Q.beamPosScale;
      w.i16(a.beamSX * b); w.i16(a.beamSY * b); w.i16(a.beamSZ * b);
      w.i16(a.beamX * b); w.i16(a.beamY * b); w.i16(a.beamZ * b);
    }
  }
  const sh = m.armShieldHp;   // arm shield HP per mount (block C8; protocol v3)
  w.u8(sh.length);
  for (let i = 0; i < sh.length; i++) w.u16(Math.max(0, sh[i]) * Q.hpScale);
  w.i32(m.deathTick);
  w.i8(m.killer);
  w.u8(ago(sim.tick, m.lastHitTick));
  const extras = Q.mechExtraFields;
  w.u8(extras.length);
  for (let i = 0; i < extras.length; i++) {
    const f = extras[i];
    const v = f.sub ? m[f.key]?.[f.sub] : m[f.key];
    w.i32((typeof v === 'number' ? v : 0) * f.scale);
  }
  const s = m.stats;   // round stats of this mech (scoreboard)
  w.u16(s.shots); w.u16(s.hits); w.u8(s.kills); w.u8(s.partsDestroyed);
  w.u16(s.damageDealt * Q.damageScale); w.u16(s.damageTaken * Q.damageScale);
  w.u8(s.targetsDestroyed); w.u8(s.partsLegs); w.u8(s.partsTorso); w.u8(s.partsArm);   // [C15] pilot XP (protocol v6)
}

function readMech(r, m, tick) {
  const f = r.u8();
  m.alive = (f & M_ALIVE) !== 0;
  m.overheated = (f & M_OVERHEATED) !== 0;
  m.sprinting = (f & M_SPRINTING) !== 0;
  m.human = (f & M_HUMAN) !== 0;
  m.dropped = (f & M_DROPPED) !== 0;
  m.x = r.i32() / Q.posScale; m.z = r.i32() / Q.posScale;
  m.legYaw = r.angle(); m.twist = r.angle(); m.pitch = r.angle();
  m.speed = r.i16() / Q.speedScale; m.strafeSpeed = r.i16() / Q.speedScale;
  m.heat = r.u16() / Q.heatScale;
  m.mobility = r.u16() / Q.shareScale; m.turnShare = r.u16() / Q.shareScale;
  const np = r.u8();
  if (np > m.partHp.length) return false;
  m.partCount = np;
  for (let i = 0; i < np; i++) m.partHp[i] = r.u16() / Q.hpScale;
  const na = r.u8();
  if (na > m.arms.length) return false;
  m.armCount = na;
  for (let i = 0; i < na; i++) {
    const a = m.arms[i];
    const af = r.u8();
    a.alive = (af & A_ALIVE) !== 0;
    a.trigger = (af & A_TRIGGER) !== 0;
    a.reloading = (af & A_RELOADING) !== 0;
    a.ammo = r.u16();
    a.reloadTimer = r.u16() / Q.timeScale;
    a.cooldown = r.u16() / Q.timeScale;
    a.raiseShot = (af & A_RAISE_SHOT) !== 0;
    a.raise = Math.min(1, r.u16() / Q.shareScale);
    a.raiseIdle = r.u16() / Q.timeScale;
    a.swingTimer = (af & A_SWING) !== 0 ? r.u16() / Q.timeScale : -1;
    const fa = r.u8();
    a.firedTick = fa === NONE_U8 ? -1 : tick - fa;
    a.beamOn = (af & A_BEAM) !== 0;
    a.beamHit = (af & A_BEAM_HIT) !== 0 ? 0 : -1;   // only "touches a body or not" travels
    if (a.beamOn) {
      const b = Q.beamPosScale;
      a.beamSX = r.i16() / b; a.beamSY = r.i16() / b; a.beamSZ = r.i16() / b;
      a.beamX = r.i16() / b; a.beamY = r.i16() / b; a.beamZ = r.i16() / b;
    }
  }
  const ns = r.u8();
  if (ns > m.armShieldHp.length) return false;
  m.armShieldCount = ns;
  for (let i = 0; i < ns; i++) m.armShieldHp[i] = r.u16() / Q.hpScale;
  m.deathTick = r.i32();
  m.killer = r.i8();
  const ha = r.u8();
  m.lastHitTick = ha === NONE_U8 ? -1 : tick - ha;
  const ne = r.u8();
  if (ne > m.extras.length) return false;
  m.extraCount = ne;
  for (let i = 0; i < ne; i++) m.extras[i] = r.i32() / (Q.mechExtraFields[i]?.scale ?? 1);
  const s = m.stats;
  s.shots = r.u16(); s.hits = r.u16(); s.kills = r.u8(); s.partsDestroyed = r.u8();
  s.damageDealt = r.u16() / Q.damageScale; s.damageTaken = r.u16() / Q.damageScale;
  s.targetsDestroyed = r.u8(); s.partsLegs = r.u8(); s.partsTorso = r.u8(); s.partsArm = r.u8();   // [C15]
  return r.ok;
}

/** Writes a decoded snapshot mech's extra fields (NET_QUANT.mechExtraFields) into a simulation mech */
export function applyMechExtras(src, dst) {
  const fields = Q.mechExtraFields;
  const n = Math.min(src.extraCount, fields.length);
  for (let i = 0; i < n; i++) {
    const f = fields[i];
    if (!f.sub) { dst[f.key] = src.extras[i]; continue; }
    const o = dst[f.key];
    if (o && typeof o === 'object') o[f.sub] = src.extras[i];
  }
}

/** Decoded snapshot (client side); preallocated, reused for every snapshot */
export function createSnapshot() {
  const S = NET_SESSION;
  const mechs = [];
  for (let i = 0; i < S.maxMechs; i++) {
    const arms = [];
    for (let k = 0; k < S.maxArms; k++) {
      arms.push({ alive: false, trigger: false, reloading: false, ammo: 0, reloadTimer: 0, cooldown: 0, firedTick: -1,
        raise: 0, raiseIdle: 0, swingTimer: -1, raiseShot: false,
        beamOn: false, beamHit: -1, beamSX: 0, beamSY: 0, beamSZ: 0, beamX: 0, beamY: 0, beamZ: 0 });
    }
    mechs.push({
      alive: false, overheated: false, sprinting: false, human: false, dropped: false,
      x: 0, z: 0, legYaw: 0, twist: 0, pitch: 0, speed: 0, strafeSpeed: 0, heat: 0, mobility: 1, turnShare: 1,
      partCount: 0, partHp: new Float64Array(S.maxParts), armCount: 0, arms,
      armShieldCount: 0, armShieldHp: new Float64Array(S.maxMounts),
      deathTick: -1, killer: -1, lastHitTick: -1, extraCount: 0, extras: new Float64Array(S.maxExtras),
      stats: { shots: 0, hits: 0, kills: 0, damageTaken: 0, damageDealt: 0, partsDestroyed: 0,
        targetsDestroyed: 0, partsLegs: 0, partsTorso: 0, partsArm: 0 },   // [C15]
    });
  }
  const projectiles = [];
  for (let i = 0; i < S.maxSnapshotProjectiles; i++) {
    projectiles.push({ id: 0, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, kind: 0, owner: -1, team: 0, life: 0 });
  }
  const events = [];
  for (let i = 0; i < S.maxSnapshotEvents; i++) {
    events.push({ tick: 0, type: 0, a: 0, b: 0, c: 0, d: -1, x: 0, y: 0, z: 0, u: 0, v: 0, f: 0 });
  }
  return {
    round: 0, tick: 0, phase: 0, result: 0, winnerTeam: -1, endTimer: 0, yourMech: -1, ackCmdTick: 0, echoStamp: 0,
    holdMs: 0,
    mechCount: 0, mechs,
    ownTimers: { count: 0, heat: 0, energy: new Float64Array(ENERGY_SHARES), cooldown: new Float64Array(S.maxArms),
      reloadTimer: new Float64Array(S.maxArms), raise: new Float64Array(S.maxArms), raiseIdle: new Float64Array(S.maxArms),
      swingTimer: new Float64Array(S.maxArms) },
    projTotal: 0, projCount: 0, projectiles,
    eventsFrom: 0, eventsThrough: 0, eventCount: 0, events,
    receivedAt: 0,   // client time (s) when it arrived (set by ClientSession)
  };
}

/**
 * Per-client data the host passes to encodeSnapshot:
 *   { mechIndex (-1 = spectator), ackCmdTick, ackEventTick, echoStamp, holdMs }
 * controls[i] = CONTROL.* of mech i.
 *
 * Snapshot:  header | u8 round | u32 tick | u8 phase | u8 result | u8 winnerTeam (255 = none) | u16 endTimer ms |
 *   u8 yourMech | u32 ackCmdTick |
 *   u32 echoStamp | u16 holdMs | u8 mechCount | mechs... | own weapon timers (writeOwnTimers) |
 *   u16 projTotal | u16 projCount | projectiles... |
 *   u32 eventsFrom (exclusive) | u32 eventsThrough (inclusive) | u16 eventCount | events...
 */
export function encodeSnapshot(w, sim, client, controls, events, round, phaseOver) {
  w.reset();
  w.u8(Q.version); w.u8(PACKET.SNAPSHOT); w.u16(0);
  w.u8(round);
  const tick = sim.tick;
  w.u32(tick);
  w.u8(phaseOver ? 1 : 0);
  w.u8(sim.result);
  w.u8(sim.winnerTeam >= 0 ? sim.winnerTeam : NONE_U8);
  w.u16(Math.max(0, sim.endTimer) * Q.timeScale);
  w.u8(client.mechIndex >= 0 ? client.mechIndex : NONE_U8);
  w.u32(client.ackCmdTick);
  w.u32(client.echoStamp);
  w.u16(client.holdMs);
  const mechs = sim.mechs;
  const nm = Math.min(mechs.length, NET_SESSION.maxMechs);
  w.u8(nm);
  for (let i = 0; i < nm; i++) writeMech(w, sim, mechs[i], controls[i]);
  writeOwnTimers(w, client.mechIndex >= 0 && client.mechIndex < nm ? mechs[client.mechIndex] : null);
  // projectiles (the newest first if the cap cuts them: they are the furthest from their impact)
  const pr = sim.projectiles;
  const np = Math.min(pr.count, NET_SESSION.maxSnapshotProjectiles);
  w.u16(pr.count);
  w.u16(np);
  for (let k = 0; k < np; k++) {
    const p = pr.list[pr.count - np + k];
    w.u16(p.id & 0xffff);
    w.i16(p.x * Q.projPosScale); w.i16(p.y * Q.projPosScale); w.i16(p.z * Q.projPosScale);
    w.i16(p.vx * Q.projVelScale); w.i16(p.vy * Q.projVelScale); w.i16(p.vz * Q.projVelScale);
    w.u8(p.kind); w.i8(p.owner); w.i8(p.team);
    w.u16(Math.max(0, p.life) * Q.timeScale);
  }
  writeEvents(w, events, client.ackEventTick, tick);
  if (w.overflow) return null;
  w.patchU16(2, w.pos);
  return w.finish();
}

/**
 * Weapon state of the recipient's own mech, bit-exact (protocol v4): its prediction (ClientPredictor) then decides
 * shots on the same ticks as the host. A weapon whose interval is a whole number of ticks (autocannon 0.1 s = 3 ticks
 * at 30 Hz) reaches cooldown 0 exactly on a tick, where only floating-point noise decides "fire now or next tick";
 * the wire's ms rounding of the timers (and the 1/1000 of the energy split behind the fire rate factor) flipped that
 * and moved predicted shots by a tick. 0 arms = spectator.
 *   u8 arms | (arms > 0) f64 heat | f64 energy shield, weapons, move |
 *   arms x (f64 cooldown, f64 reloadTimer, f64 raise, f64 raiseIdle, f64 swingTimer)   (v5: arm raise, C13)
 */
function writeOwnTimers(w, m) {
  const n = m ? m.arms.length : 0;
  w.u8(n);
  if (n === 0) return;
  w.f64(m.heat);
  w.f64(m.energy.shield); w.f64(m.energy.weapons); w.f64(m.energy.move);
  for (let i = 0; i < n; i++) {
    const a = m.arms[i];
    w.f64(a.cooldown); w.f64(a.reloadTimer); w.f64(a.raise); w.f64(a.raiseIdle); w.f64(a.swingTimer);
  }
}

function readOwnTimers(r, o) {
  const n = r.u8();
  if (!r.ok || n > o.cooldown.length) return false;
  o.count = n;
  if (n === 0) return true;
  o.heat = r.f64();
  if (!Number.isFinite(o.heat)) return false;
  o.energy[0] = r.f64(); o.energy[1] = r.f64(); o.energy[2] = r.f64();
  for (let i = 0; i < ENERGY_SHARES; i++) if (!(o.energy[i] >= 0 && o.energy[i] <= 1)) return false;   // NaN too
  for (let i = 0; i < n; i++) {
    const c = r.f64(), t = r.f64(), ra = r.f64(), ri = r.f64(), sw = r.f64();
    if (!Number.isFinite(c) || !Number.isFinite(t) || !(ra >= 0 && ra <= 1) || !Number.isFinite(ri) || !Number.isFinite(sw)) return false;
    o.cooldown[i] = c; o.reloadTimer[i] = t; o.raise[i] = ra; o.raiseIdle[i] = ri; o.swingTimer[i] = sw;
  }
  return r.ok;
}

/** Events in (from, tick]: whole ticks only, oldest first, up to maxSnapshotEvents; reports how far they go */
function writeEvents(w, history, ackEventTick, tick) {
  // ticks the history no longer holds completely cannot be resent: start after them (the client counts the gap)
  const from = Math.min(tick, Math.max(ackEventTick, history.trimmedThrough));
  let through = tick;
  let count = 0;
  const max = NET_SESSION.maxSnapshotEvents;
  // pass 1: how many whole ticks fit
  let i = 0;
  while (i < history.count) {
    const t = history.at(i).tick;
    if (t <= from) { i++; continue; }
    let j = i;
    while (j < history.count && history.at(j).tick === t) j++;
    if (count + (j - i) > max) {
      // one tick alone over the cap (config error): send what fits and treat the tick as delivered
      if (count === 0) { count = max; through = t; } else through = t - 1;
      break;
    }
    count += j - i;
    i = j;
  }
  w.u32(from); w.u32(through); w.u16(count);
  // pass 2: write them
  const S = Q.eventPosScale;
  let written = 0;
  for (let k = 0; k < history.count && written < count; k++) {
    const e = history.at(k);
    if (e.tick <= from || e.tick > through) continue;
    w.u16(through - e.tick);
    w.u8(e.type); w.u8(e.f); w.i16(e.a); w.i16(e.b); w.f32(e.c); w.i8(e.d);
    w.i16(e.x * S); w.i16(e.y * S); w.i16(e.z * S); w.i16(e.u * S); w.i16(e.v * S);
    written++;
  }
}

/** Decodes a snapshot (r attached) into snap; false = malformed (drop it; snap may be half-written) */
export function decodeSnapshot(r, snap) {
  if (!readHeader(r, PACKET.SNAPSHOT)) return false;
  snap.round = r.u8();
  const tick = r.u32();
  snap.tick = tick;
  snap.phase = r.u8();
  snap.result = r.u8();
  const wt = r.u8();
  snap.winnerTeam = wt === NONE_U8 ? -1 : wt;
  snap.endTimer = r.u16() / Q.timeScale;
  const ym = r.u8();
  snap.yourMech = ym === NONE_U8 ? -1 : ym;
  snap.ackCmdTick = r.u32();
  snap.echoStamp = r.u32();
  snap.holdMs = r.u16();
  const nm = r.u8();
  if (!r.ok || nm > snap.mechs.length) return false;
  snap.mechCount = nm;
  for (let i = 0; i < nm; i++) if (!readMech(r, snap.mechs[i], tick)) return false;
  if (!readOwnTimers(r, snap.ownTimers)) return false;
  snap.projTotal = r.u16();
  const np = r.u16();
  if (!r.ok || np > snap.projectiles.length) return false;
  snap.projCount = np;
  for (let k = 0; k < np; k++) {
    const p = snap.projectiles[k];
    p.id = r.u16();
    p.x = r.i16() / Q.projPosScale; p.y = r.i16() / Q.projPosScale; p.z = r.i16() / Q.projPosScale;
    p.vx = r.i16() / Q.projVelScale; p.vy = r.i16() / Q.projVelScale; p.vz = r.i16() / Q.projVelScale;
    p.kind = r.u8(); p.owner = r.i8(); p.team = r.i8();
    p.life = r.u16() / Q.timeScale;
  }
  snap.eventsFrom = r.u32();
  snap.eventsThrough = r.u32();
  const ne = r.u16();
  if (!r.ok || ne > snap.events.length || snap.eventsThrough > tick || snap.eventsFrom > snap.eventsThrough) return false;
  snap.eventCount = ne;
  const S = Q.eventPosScale;
  for (let k = 0; k < ne; k++) {
    const e = snap.events[k];
    e.tick = snap.eventsThrough - r.u16();
    e.type = r.u8(); e.f = r.u8(); e.a = r.i16(); e.b = r.i16(); e.c = r.f32(); e.d = r.i8();
    e.x = r.i16() / S; e.y = r.i16() / S; e.z = r.i16() / S; e.u = r.i16() / S; e.v = r.i16() / S;
    if (e.tick <= snap.eventsFrom) return false;
  }
  return r.ok;
}

/** Writer big enough for any packet of this protocol */
export const createPacketWriter = () => new PacketWriter(NET_LIMITS.maxPacketBytes);
