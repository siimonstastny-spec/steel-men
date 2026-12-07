// STEEL MEN: Crew - checks of the network layer (block C7, phases A + B), no rendering:
//   offline: packet primitives, command / snapshot codec (encode -> decode = same within quantisation), garbage
//   packets, event resend / acknowledgement, a 1 v 1 match host + client over the in-memory LoopbackHub with loss,
//   delay and jitter (RTT, B/s, lost commands, events delivered exactly once, AI takeover on silence / leave,
//   determinism), a 1 v 3 match with bots, team sizes up to 4 v 4, a 2 v 2 match with bots and the phase B client
//   stack (NetMirror: own mech predicted, prediction error at the snapshot tick, host restart), and a scan of the
//   headless modules for forbidden APIs; [C7d] link failures: a cut after the start (client message + countdown, host
//   message, recovery, give-up), a match path that never comes up, a one-way link, the lobby's fast-path probe;
//   live: two tabs over BroadcastChannel (or ?net=p2p) - lobby with a room code, then a scripted 1 v 1.
// Open dev/net-test.html through the local server (two tabs side by side for the live test).
import { HostSession, ClientSession, createInterpState, Lobby, createTransport, LoopbackHub, planMatch,
  readStartPayload, startPayload, dataFingerprint, matchFromStart, CONTROL } from '../src/net/index.js';
import { NetMirror } from '../src/net/NetMirror.js';
import { ClientPredictor } from '../src/net/ClientPredictor.js';
import { cleanNetLoadout, acceptLoadout, loadoutBalance, startBalance, netMechId, ffaPlayerRange } from '../src/net/matchSetup.js';
import { RESULT } from '../src/sim/match.js';
import { parseGameEntry, gameContent, validDirectoryCode } from '../src/net/LobbyDirectory.js';
import { loadLoadoutData } from '../src/loadout/data.js';
import { PacketWriter, PacketReader, angleToI16, i16ToAngle } from '../src/net/packet.js';
import { CommandHistory, EventHistory, createCommandPacket, createSnapshot, decodeCommands, decodeSnapshot,
  encodeCommands, createPacketWriter, encodeProbe, isProbePacket, PACKET, createNetCommand } from '../src/net/protocol.js';
import { LinkProbe } from '../src/net/LinkProbe.js';
import { ClientLinkWatch, LINK, LINK_TEXT, hostLinkNotices } from '../src/net/LinkWatch.js';
import { NET_SESSION, NET_DEBUG, NET_QUANT, NET_LOBBY, NET_PREDICT, NET_LINK } from '../src/config/net.js';
import { createBrain } from '../src/ai/MechBrain.js';
import { Rng } from '../src/sim/Rng.js';
import { angleDiff, yawOf } from '../src/sim/math.js';
import { EV } from '../src/sim/events.js';
import { clearCommand } from '../src/sim/mech.js';
import { ARENA_SIM, MECH_SHAPE, TARGET_SHAPES, ARENA_AI, ARENA_RULES } from '../src/config.js';

const rules = { sim: ARENA_SIM, mech: MECH_SHAPE, targets: TARGET_SHAPES, ai: ARENA_AI };
const HZ = ARENA_SIM.hz;
const HEADLESS_FILES = ['HostSession.js', 'ClientSession.js', 'protocol.js', 'packet.js', 'matchSetup.js', 'security.js',
  'ClientPredictor.js', 'NetMirror.js', 'LinkProbe.js', 'LinkWatch.js'];
const LOADOUT_TEST_SECONDS = 2;  // the host simulates a match with a workshop mech this long (no crash, mech used)
const FORBIDDEN = /Math\.random|Date\.now|performance\.now|new Date\b|\bdocument\b|\bwindow\b|requestAnimationFrame|from\s+['"]three['"]|\bfetch\s*\(|localStorage/;
const ANGLE_EPS = Math.PI / 32768 + 1e-9;
const FUZZ_PACKETS = 3000;
const MID_FIGHT_EVENTS = 5;      // the mid-fight snapshot check waits for this many FIRE / HIT_MECH events
const SHOWN_SPEED_SLACK = 2;     // m/s: speed changes within the client's lead (shown own mech vs. the host's current state)
// [C13] arm raise test: the host's mech stands still, left trigger held, right trigger tapped once per tap tick
const ARM_TEST = Object.freeze({ ticks: 150, holdFrom: 10, holdTo: 30, taps: [20, 110] });
const RAISE_TICK_EPS = 1e-6;     // as mech.js RAISE_SNAP: a raise of exactly n ticks reaches 1 on tick n

const out = document.getElementById('out');
const lines = [];
let failures = 0;
const log = (s) => { lines.push(s); out.innerHTML = lines.join('\n'); };
const check = (ok, label, detail = '') => {
  if (!ok) failures++;
  log(`<span class="${ok ? 'ok' : 'bad'}">${ok ? 'OK  ' : 'FAIL'}</span> ${label}${detail ? ` - ${detail}` : ''}`);
};
const near = (a, b, eps) => Math.abs(a - b) <= eps;
const kb = (bps) => `${(bps / 1024).toFixed(2)} KB/s`;

const data = { balance: null, duel: null, catalog: null, startLoadout: null };

// ------------------------------------------------------------------ scripted pilots

/** Deterministic test pilot: walks a pattern, aims at `enemy` (x, z) from `me`, fires bursts */
function pilot(cmd, tick, me, enemy, phase) {
  const t = tick / HZ;
  cmd.throttle = Math.sin(t * 0.45 + phase) > -0.4 ? 1 : -0.6;
  cmd.turn = Math.sin(t * 0.8 + phase * 2) * 0.5;
  cmd.strafe = Math.sin(t * 0.3 + phase) > 0.7 ? 0.8 : 0;
  cmd.legsAlign = false;
  cmd.sprint = (tick + phase * 100) % 240 < 50;
  cmd.centerTorso = false;
  cmd.aimYaw = me && enemy ? yawOf(enemy.x - me.x, enemy.z - me.z) : 0;
  cmd.aimPitch = 0;
  cmd.fireLeft = tick % 90 < 40;
  cmd.fireRight = tick % 150 < 4;
  cmd.lockTarget = false;
  cmd.lockIndex = -1;
}

// ------------------------------------------------------------------ setup helpers

const lobbyOf = (sizes, slotPeers) => {
  const slots = [];
  for (let i = 1; i <= NET_LOBBY.slots; i++) slots.push({ slot: i, peerId: slotPeers[i] ?? null, name: slotPeers[i] ? `P${i}` : '', ready: true });
  return { mode: 'duel', difficulty: 'medium', sizes, slots };
};

/** Host session for a lobby; channel null = headless */
function makeHost({ lobby, hostId, channel = null, seed = 'net-test', localCommand = null }) {
  const plan = planMatch(data.balance, data.duel, lobby, hostId);
  if (!plan.ok) throw new Error(plan.error);
  return new HostSession({ balance: data.balance, arena: data.duel, match: plan.match, rules, createBrain, seed,
    mechs: plan.mechs, channel, selfId: hostId, localCommand });
}

// ------------------------------------------------------------------ offline tests

function testPacket() {
  let maxErr = 0;
  for (let i = -720; i <= 720; i += 0.37) {
    const a = i * Math.PI / 180;
    const e = Math.abs(angleDiff(a, i16ToAngle(angleToI16(a))));
    if (e > maxErr) maxErr = e;
  }
  check(maxErr <= ANGLE_EPS, 'angle int16 round trip', `max error ${(maxErr * 180 / Math.PI).toFixed(5)}°`);
  const w = new PacketWriter(64);
  w.reset(); w.u8(7); w.i16(-1234); w.u32(4000000000); w.f32(1.5); w.i32(-99999);
  const v1 = w.finish();
  check(v1.byteLength % 32 === 0 && v1.byteLength >= w.pos, 'writer pads to the bucket', `${w.pos} -> ${v1.byteLength} B`);
  const r = new PacketReader();
  r.attach(v1.slice().buffer);
  const vals = [r.u8(), r.i16(), r.u32(), r.f32(), r.i32()];
  check(vals.join() === '7,-1234,4000000000,1.5,-99999' && r.ok, 'reader reads back', vals.join());
  w.reset(); w.u8(1);
  check(w.finish() === w.finish(), 'finished views are cached (no allocation per packet)');
  r.attach(new ArrayBuffer(2)); r.u32();
  check(!r.ok, 'reader flags reading past the end');
  const small = new PacketWriter(8);
  // the capacity is rounded up to the 32 B padding step: write one byte past the real capacity
  small.reset(); for (let i = 0; i <= small.capacity; i++) small.u8(i);
  check(small.finish() === null, 'writer refuses an overflow', `capacity ${small.capacity} B`);
}

/** Reactor splits equal after normalisation, within uint8 quantisation */
function energyNear(a, b) {
  const sa = a.shield + a.weapons + a.move, sb = b.shield + b.weapons + b.move;
  const eps = 2 / NET_QUANT.energyScale;
  return near(a.shield / sa, b.shield / sb, eps) && near(a.weapons / sa, b.weapons / sb, eps) && near(a.move / sa, b.move / sb, eps);
}

function testCommands() {
  const rng = new Rng(7);
  const hist = new CommandHistory(NET_SESSION.cmdHistoryTicks);
  const w = createPacketWriter();
  const r = new PacketReader();
  const pkt = createCommandPacket();
  let bad = 0;
  let bytes = 0;
  for (let tick = 1; tick <= 400; tick++) {
    const c = hist.slot(tick);
    c.tick = tick;
    c.throttle = rng.range(-1, 1); c.turn = rng.range(-1, 1); c.strafe = rng.chance(0.5) ? 0 : rng.range(-1, 1);
    c.aimYaw = rng.range(-Math.PI, Math.PI); c.aimPitch = rng.range(-0.4, 0.4);
    for (const f of NET_QUANT.commandFlags) c[f] = rng.chance(0.4);
    c.lockIndex = rng.int(9) - 1;
    c.energy.shield = rng.next(); c.energy.weapons = rng.next(); c.energy.move = rng.next() + 0.01;
    const header = { round: 3, ackSnapTick: tick * 2, ackEventTick: tick, stamp: 123456 + tick };
    const v = encodeCommands(w, header, hist, tick, NET_SESSION.cmdRedundancy);
    bytes = v.byteLength;
    if (!r.attach(v.slice().buffer) || !decodeCommands(r, pkt)) { bad++; continue; }
    if (pkt.round !== 3 || pkt.ackSnapTick !== tick * 2 || pkt.ackEventTick !== tick || pkt.stamp !== 123456 + tick) bad++;
    const n = Math.min(tick, NET_SESSION.cmdRedundancy);
    if (pkt.count !== n || pkt.cmds[n - 1].tick !== tick) { bad++; continue; }
    for (let i = 0; i < n; i++) {
      const d = pkt.cmds[i];
      const s = hist.at(d.tick);
      const q = 1 / NET_QUANT.axisScale;
      if (!s || !near(s.throttle, d.throttle, q) || !near(s.turn, d.turn, q) || !near(s.strafe, d.strafe, q)
        || Math.abs(angleDiff(s.aimYaw, d.aimYaw)) > ANGLE_EPS || Math.abs(s.aimPitch - d.aimPitch) > ANGLE_EPS
        || NET_QUANT.commandFlags.some((f) => s[f] !== d[f]) || s.lockIndex !== d.lockIndex
        || !energyNear(s.energy, d.energy)) bad++;
    }
  }
  check(bad === 0, 'command codec: encode -> decode = same (400 packets x redundancy)', `${bad} mismatches, ${bytes} B / packet`);
}

function compareSnapshot(sim, snap, label) {
  const errs = [];
  if (snap.tick !== sim.tick) errs.push(`tick ${snap.tick} vs ${sim.tick}`);
  if (snap.mechCount !== sim.mechs.length) errs.push('mech count');
  for (let i = 0; i < Math.min(snap.mechCount, sim.mechs.length); i++) {
    const m = sim.mechs[i], d = snap.mechs[i];
    if (!near(m.x, d.x, 0.006) || !near(m.z, d.z, 0.006)) errs.push(`mech ${i} position`);
    if (Math.abs(angleDiff(m.legYaw, d.legYaw)) > ANGLE_EPS || Math.abs(angleDiff(m.twist, d.twist)) > ANGLE_EPS
      || Math.abs(angleDiff(m.pitch, d.pitch)) > ANGLE_EPS) errs.push(`mech ${i} angles`);
    if (!near(m.speed, d.speed, 0.006) || !near(m.heat, d.heat, 0.006) || m.alive !== d.alive) errs.push(`mech ${i} speed/heat/alive`);
    for (let k = 0; k < m.partHp.length; k++) if (!near(Math.max(0, m.partHp[k]), d.partHp[k], 0.051)) errs.push(`mech ${i} part ${k}`);
    if (d.armShieldCount !== m.armShieldHp.length) errs.push(`mech ${i} arm shield count`);
    for (let k = 0; k < m.armShieldHp.length; k++) if (!near(Math.max(0, m.armShieldHp[k]), d.armShieldHp[k], 0.051)) errs.push(`mech ${i} arm shield ${k}`);
    for (let k = 0; k < m.arms.length; k++) {
      const a = m.arms[k], b = d.arms[k];
      if (a.ammo !== b.ammo || a.alive !== b.alive || !near(a.reloadTimer, b.reloadTimer, 0.0006)) errs.push(`mech ${i} arm ${k}`);
      if (!near(a.raise, b.raise, 0.0006) || !near(a.raiseIdle, b.raiseIdle, 0.0006) || a.raiseShot !== b.raiseShot
        || (a.swingTimer >= 0) !== (b.swingTimer >= 0) || !near(a.swingTimer, b.swingTimer, 0.0006)) errs.push(`mech ${i} arm ${k} raise`);
      if (a.beamOn !== b.beamOn || (a.beamOn && (!near(a.beamX, b.beamX, 0.051) || !near(a.beamZ, b.beamZ, 0.051)))) {
        errs.push(`mech ${i} arm ${k} beam`);
      }
    }
    // phase B: per-mech round stats (scoreboard)
    const s = m.stats, q = d.stats;
    if (s.shots !== q.shots || s.hits !== q.hits || s.kills !== q.kills || s.partsDestroyed !== q.partsDestroyed
      || !near(s.damageDealt, q.damageDealt, 0.51) || !near(s.damageTaken, q.damageTaken, 0.51)) errs.push(`mech ${i} stats`);
    // protocol v6 (C15): stats of the pilot XP
    if (s.targetsDestroyed !== q.targetsDestroyed || s.partsLegs !== q.partsLegs || s.partsTorso !== q.partsTorso
      || s.partsArm !== q.partsArm) errs.push(`mech ${i} C15 stats`);
  }
  if (snap.winnerTeam !== sim.winnerTeam) errs.push(`winner team ${snap.winnerTeam} vs ${sim.winnerTeam}`);
  // protocol v4 / v5: the recipient's own weapon timers (and arm raise) bit-exact (its prediction fires on the host's ticks)
  const own = snap.yourMech >= 0 ? sim.mechs[snap.yourMech] : null, ot = snap.ownTimers;
  if (!own) { if (ot.count !== 0) errs.push('own timers for a spectator'); }
  else if (ot.count !== own.arms.length || ot.heat !== own.heat || ot.energy[0] !== own.energy.shield
    || ot.energy[1] !== own.energy.weapons || ot.energy[2] !== own.energy.move
    || own.arms.some((a, k) => a.cooldown !== ot.cooldown[k] || a.reloadTimer !== ot.reloadTimer[k]
      || a.raise !== ot.raise[k] || a.raiseIdle !== ot.raiseIdle[k] || a.swingTimer !== ot.swingTimer[k])) errs.push('own weapon timers not exact');
  const pr = sim.projectiles;
  const np = Math.min(pr.count, NET_SESSION.maxSnapshotProjectiles);
  if (snap.projCount !== np) errs.push(`projectile count ${snap.projCount} vs ${np}`);
  for (let k = 0; k < Math.min(np, snap.projCount); k++) {
    const p = pr.list[pr.count - np + k], q = snap.projectiles[k];
    if ((p.id & 0xffff) !== q.id || !near(p.x, q.x, 0.051) || !near(p.y, q.y, 0.051) || !near(p.z, q.z, 0.051)) {
      errs.push(`projectile ${k}`);
      break;
    }
  }
  check(errs.length === 0, label, errs.length ? errs.slice(0, 4).join(', ') : `${snap.mechCount} mechs, ${snap.projCount} projectiles, ${snap.eventCount} events`);
}

function testSnapshotCodec() {
  // headless host: mech 0 = bot, mech 1 = a client that never sends (its mech drops to the AI after the timeout)
  const host = makeHost({ lobby: lobbyOf([1, 1], { 5: 'c1' }), hostId: 'h' });
  let maxBytes = 0;
  let midTick = -1;
  let fights = 0;          // FIRE / HIT_MECH events so far
  const snap = createSnapshot();
  const r = new PacketReader();
  for (let i = 0; i < 900; i++) {
    host.update(host.dt);   // advances the host clock too (silence timeout)
    const ev = host.sim.events;
    let fightNow = false;
    for (let k = 0; k < ev.count; k++) {
      const t = ev.list[k].type;
      if (t === EV.FIRE || t === EV.HIT_MECH) { fights++; fightNow = true; }
    }
    const v = host.encodeFor('c1');
    maxBytes = Math.max(maxBytes, v.byteLength);
    // mid-fight: shots / hits this very tick (projectiles and fresh events in the snapshot)
    if (midTick < 0 && fightNow && fights >= MID_FIGHT_EVENTS) {
      midTick = host.sim.tick;
      check(r.attach(v.slice().buffer) && decodeSnapshot(r, snap), 'snapshot decodes (mid-fight)');
      compareSnapshot(host.sim, snap, 'snapshot codec: encode -> decode = same within quantisation');
    }
  }
  check(midTick >= 0, 'bots fought (FIRE / HIT events seen)', `mid-fight snapshot at tick ${midTick}, ${fights} fire / hit events`);
  check(host.controls[1] === CONTROL.DROPPED, 'silent client: its mech is driven by the AI (DROPPED)');
  const v = host.encodeFor('c1');
  check(r.attach(v.slice().buffer) && decodeSnapshot(r, snap), 'snapshot decodes (end)');
  compareSnapshot(host.sim, snap, 'snapshot codec at the end of the fight');
  log(`<span class="dim">     largest 1 v 1 snapshot ${maxBytes} B (all events unacknowledged)</span>`);
  // garbage: random bytes and truncated real packets must never throw and never decode
  const rng = new Rng(99);
  const pkt = createCommandPacket();
  let accepted = 0, threw = 0;
  for (let i = 0; i < FUZZ_PACKETS; i++) {
    const n = 1 + rng.int(300);
    const buf = new Uint8Array(n);
    for (let k = 0; k < n; k++) buf[k] = rng.int(256);
    if (rng.chance(0.5)) { buf[0] = NET_QUANT.version; buf[1] = 1 + rng.int(2); }
    try {
      if (r.attach(buf.buffer) && decodeSnapshot(r, snap)) accepted++;
      if (r.attach(buf.buffer) && decodeCommands(r, pkt) && pkt.count > NET_SESSION.cmdRedundancy * 4) accepted++;
    } catch { threw++; }
  }
  const real = v.slice();
  let truncAccepted = 0;
  for (let cut = 4; cut < real.length - 32; cut += 7) {
    const b = real.slice(0, cut);
    try { if (r.attach(b.buffer) && decodeSnapshot(r, snap)) truncAccepted++; } catch { threw++; }
  }
  check(threw === 0 && truncAccepted === 0, 'garbage / truncated packets are rejected without exceptions',
    `${FUZZ_PACKETS} random, ${accepted} random accepted (headers can be valid by chance), ${truncAccepted} truncated accepted, ${threw} threw`);
}

function testEventHistory() {
  const host = makeHost({ lobby: lobbyOf([1, 1], { 5: 'c1' }), hostId: 'h' });
  const c = host.clients.get('c1');
  let total = 0;
  for (let i = 0; i < 600; i++) { host.update(host.dt); total += host.sim.events.count; }
  const r = new PacketReader();
  const snap = createSnapshot();
  // no acknowledgement for 600 ticks: only the last eventHistoryTicks can be resent, the gap is reported
  r.attach(host.encodeFor('c1').slice().buffer); decodeSnapshot(r, snap);
  const inRange = Array.from({ length: snap.eventCount }, (_, i) => snap.events[i]).every((e) => e.tick > snap.eventsFrom);
  check(snap.eventsFrom === host.events.trimmedThrough && inRange && host.events.trimmedThrough > 0,
    'old unacknowledged events: gap reported (eventsFrom = trimmed)', `from ${snap.eventsFrom}, tick ${host.sim.tick}, ${total} events so far`);
  // acknowledge through the snapshot: next snapshot has only newer events
  c.ackEventTick = snap.eventsThrough;
  for (let i = 0; i < 4; i++) host.update(host.dt);
  r.attach(host.encodeFor('c1').slice().buffer); decodeSnapshot(r, snap);
  const allNewer = Array.from({ length: snap.eventCount }, (_, i) => snap.events[i]).every((e) => e.tick > c.ackEventTick);
  check(snap.eventsFrom === c.ackEventTick && allNewer, 'acknowledged events are not resent', `${snap.eventCount} events after ack`);
  // EventHistory capacity: whole ticks are dropped and reported through trimmedThrough
  const h = new EventHistory(4, 1000);
  const fake = { tick: 0, events: { count: 3, list: [{}, {}, {}].map(() => ({ type: 1, a: 0, b: 0, c: 0, d: -1, x: 0, y: 0, z: 0, u: 0, v: 0 })) } };
  fake.tick = 1; h.record(fake); fake.tick = 2; h.record(fake);
  check(h.count === 4 && h.trimmedThrough === 1, 'event history drops the oldest and reports it', `count ${h.count}, trimmed ${h.trimmedThrough}`);
}

/**
 * 1 v 1 over the loopback hub: host (mech 0, scripted local input) + client c1 (mech 1, scripted, via snapshots)
 * @returns summary for determinism / reporting
 */
function loopbackMatch({ drop, latencyMs, jitterMs, seconds, silenceAt = -1, silenceFor = 0, leaveAt = -1, seed = 'loop' }) {
  const hub = new LoopbackHub({ drop, latencyMs, jitterMs, seed });
  const hostCh = hub.join('host');
  const clientCh = hub.join('c1');
  let host = null;
  let client = null;
  const localCommand = (cmd, tick, i) => pilot(cmd, tick, host.sim.mechs[i], host.sim.mechs[1 - i], 0.3);
  host = makeHost({ lobby: lobbyOf([1, 1], { 1: 'host', 5: 'c1' }), hostId: 'host', channel: hostCh, seed, localCommand });
  client = new ClientSession({
    channel: clientCh, hostId: 'host', hz: HZ, round: host.round,
    commandSource: (cmd, tick) => {
      const s = client.latest;
      const me = s?.mechs[s.yourMech], enemy = s?.mechs[1 - s.yourMech];
      pilot(cmd, tick, me, enemy, 1.7);
    },
  });
  const interp = createInterpState();
  let clientEvents = 0, order = true, lastTick = 0;
  let samples = 0, dropSeen = false, backSeen = false;
  const frame = NET_DEBUG.testFrameMs;
  const dt = frame / 1000;
  const frames = Math.round(seconds * 1000 / frame);
  const spawn = { x: host.sim.mechs[1].x, z: host.sim.mechs[1].z };
  for (let f = 0; f < frames; f++) {
    const t = f * dt;
    hub.advance(frame);
    host.update(dt);
    const silent = silenceAt >= 0 && t >= silenceAt && t < silenceAt + silenceFor;
    if (!silent && !(leaveAt >= 0 && t >= leaveAt)) client.update(dt);
    if (leaveAt >= 0 && t >= leaveAt && !clientCh.closed) clientCh.leave();
    if (host.controls[1] === CONTROL.DROPPED) dropSeen = true;
    if (dropSeen && host.controls[1] === CONTROL.REMOTE) backSeen = true;
    if (client.sample(interp)) samples++;
    client.drainEvents((e) => { clientEvents++; if (e.tick < lastTick) order = false; lastTick = e.tick; });
  }
  return { hub, host, client, clientCh, interp, clientEvents, order, samples, dropSeen, backSeen, spawn };
}

function testLoopback() {
  const drop = NET_DEBUG.testDropRate, lat = NET_DEBUG.testLatencyMs, jit = NET_DEBUG.testJitterMs;
  const seconds = NET_DEBUG.testSeconds;
  const t0 = performance.now();
  const m = loopbackMatch({ drop, latencyMs: lat, jitterMs: jit, seconds });
  const ms = performance.now() - t0;
  const hs = m.host.stats().clients[0];
  const cs = m.client.stats();
  log(`<span class="dim">     loopback 1 v 1: ${seconds} s simulated in ${ms.toFixed(0)} ms, loss ${drop * 100}%, latency ${lat} ms + jitter ${jit} ms</span>`);
  check(cs.started && m.samples > 0, 'client started and samples interpolated state', `${m.samples} samples`);
  const minRtt = 2 * lat, maxRtt = 2 * (lat + jit) + 3 * NET_DEBUG.testFrameMs;
  check(cs.rttMs >= minRtt - NET_DEBUG.testFrameMs && cs.rttMs <= maxRtt, 'RTT estimate matches the simulated network',
    `${cs.rttMs} ms (expected ${minRtt}-${maxRtt})`);
  const ticks = m.host.sim.tick;
  check(hs.missing / ticks < 0.01, 'commands: redundancy hides the loss', `missing ${hs.missing} / ${ticks} ticks, late ${hs.late}, duplicate ${hs.duplicate}, invalid ${hs.invalid}`);
  check(cs.eventTicksLost === 0 && m.order, 'events: delivered in order, no gaps (resent until acknowledged)',
    `${m.clientEvents} delivered, ${cs.queuedEvents} queued, lost ticks ${cs.eventTicksLost}, dropped ${cs.eventsDropped}`);
  const me = m.host.sim.mechs[1];
  const moved = Math.hypot(me.x - m.spawn.x, me.z - m.spawn.z);
  check(moved > 5, 'the client really drives its mech on the host', `moved ${moved.toFixed(1)} m`);
  check(cs.invalid === 0 && hs.invalid === 0, 'no invalid packets');
  log(`<span class="dim">     host -> client ${kb(hs.rate.bytesOut)} (snapshots), client -> host ${kb(hs.rate.bytesIn)} (commands), `
    + `lead ${cs.leadTicks} ticks, resyncs ${cs.resyncs}, stale ${cs.stale}, extrapolated frames ${cs.extrapolated}</span>`);
  // final state: flush the network, send a snapshot of the current state (no loss now), compare
  m.hub.drop = 0;
  m.hub.advance(lat + jit + 1);
  m.host.sendSnapshots();
  m.hub.advance(lat + jit + 1);
  const latest = m.client.latest;
  if (latest.tick === m.host.sim.tick) compareSnapshot(m.host.sim, latest, 'client snapshot = host state after the network');
  else check(false, 'client snapshot = host state after the network', `tick ${latest.tick} vs ${m.host.sim.tick} (snapshot lost?)`);
  // determinism: same seeds -> same host state (the net layer adds no hidden randomness / clock)
  const again = loopbackMatch({ drop, latencyMs: lat, jitterMs: jit, seconds: 20 });
  const again2 = loopbackMatch({ drop, latencyMs: lat, jitterMs: jit, seconds: 20 });
  check(again.host.sim.stateHash() === again2.host.sim.stateHash(), 'loopback match is deterministic (same seeds = same host hash)');
  // silence: no packets for longer than dropAfterMs -> AI drives; packets again -> the player has the mech back
  const s = loopbackMatch({ drop: 0, latencyMs: lat, jitterMs: 0, seconds: 15, silenceAt: 3, silenceFor: NET_SESSION.dropAfterMs / 1000 + 2 });
  check(s.dropSeen && s.backSeen, 'silent client: AI takes over, gives the mech back when it is heard again');
  const l = loopbackMatch({ drop: 0, latencyMs: lat, jitterMs: 0, seconds: 8, leaveAt: 3 });
  check(l.host.controls[1] === CONTROL.AI && !l.host.clients.get('c1').connected, 'client left: its mech belongs to the AI');
  for (const x of [m, again, again2, s, l]) { x.client.dispose(); x.host.dispose(); }
}

function testBigMatch() {
  // 1 v 3: host + one client in team B, two bots
  const hub = new LoopbackHub({ drop: 0.05, latencyMs: 40, jitterMs: 20, seed: 5 });
  const hostCh = hub.join('host'), cCh = hub.join('c1');
  let host = null;
  host = makeHost({ lobby: lobbyOf([1, 3], { 1: 'host', 6: 'c1' }), hostId: 'host', channel: hostCh,
    localCommand: (cmd, tick, i) => pilot(cmd, tick, host.sim.mechs[i], host.sim.mechs[2], 0) });
  let client = null;
  client = new ClientSession({ channel: cCh, hostId: 'host', hz: HZ, round: host.round,
    commandSource: (cmd, tick) => { const s = client.latest; pilot(cmd, tick, s?.mechs[s.yourMech], s?.mechs[0], 2); } });
  for (let f = 0; f < 600; f++) { hub.advance(16); host.update(0.016); client.update(0.016); }
  const cs = client.stats(), hs = host.stats().clients[0];
  check(host.sim.mechs.length === 4 && client.latest?.mechCount === 4 && client.latest.yourMech === 2,
    '1 v 3 with bots: client owns mech 2, sees 4 mechs', `controls ${host.controls.join(',')}`);
  log(`<span class="dim">     1 v 3: host -> client ${kb(hs.rate.bytesOut)}, client -> host ${kb(hs.rate.bytesIn)}, rtt ${cs.rttMs} ms</span>`);
  const big = planMatch(data.balance, data.duel, lobbyOf([5, 5], { 1: 'host' }), 'host');
  check(!big.ok && big.error === 'net.error.teamSizeTooBig', '5 v 5 refused (mode / arena allow 4 per team)');
  const four = planMatch(data.balance, data.duel, lobbyOf([4, 4], { 3: 'host' }), 'host');
  check(four.ok && four.match.mechs.length === 8 && four.mechs[0].slot === 3 && four.match.teamMatch,
    '4 v 4 plans 8 mechs, the host (slot 3) is mech 0', four.ok ? four.mechs.map((m) => m.slot).join(',') : four.error);
  client.dispose(); host.dispose();
}

/**
 * 2 v 2 with bots over the loopback hub: host (team A slot 1) + client c1 (team B slot 5) + a bot in each team.
 * The client runs the real phase B client stack (NetMirror: prediction + interpolation) with scripted input.
 */
function teamMatch({ seconds, seed = 'team', drop = NET_DEBUG.testDropRate, latencyMs = NET_DEBUG.testLatencyMs,
  jitterMs = NET_DEBUG.testJitterMs }) {
  const hub = new LoopbackHub({ drop, latencyMs, jitterMs, seed });
  const hostCh = hub.join('host'), cCh = hub.join('c1');
  const lobby = lobbyOf([2, 2], { 1: 'host', 5: 'c1' });   // order 1, 2, 5, 6 -> c1 = mech 2, bots 1 and 3
  const plan = planMatch(data.balance, data.duel, lobby, 'host');
  if (!plan.ok) throw new Error(plan.error);
  const start = readStartPayload(JSON.parse(JSON.stringify(startPayload({ seed, lobby, plan,
    dataHash: dataFingerprint(data.balance, data.duel), hostId: 'host' }))));
  let host = null;
  host = new HostSession({ balance: data.balance, arena: data.duel, match: plan.match, rules: ARENA_RULES, createBrain,
    seed: start.seed, mechs: start.mechs, channel: hostCh, selfId: 'host',
    localCommand: (cmd, tick, i) => pilot(cmd, tick, host.sim.mechs[i], host.sim.mechs[2], 0.3) });
  const me = start.mechs.find((m) => m.peerId === 'c1').mech;
  const match = matchFromStart(data.balance, start);
  const mirror = new NetMirror({ balance: data.balance, arena: data.duel, match, rules: ARENA_RULES, me });
  const client = new ClientSession({ channel: cCh, hostId: 'host', hz: HZ, round: start.round,
    commandSource: (cmd, tick) => {
      pilot(cmd, tick, mirror.sim.player, mirror.sim.mechs[0], 1.7);
      mirror.predict(cmd, tick);
    } });
  const frame = NET_DEBUG.testFrameMs, dt = frame / 1000;
  const frames = Math.round(seconds * 1000 / frame);
  const warm = Math.round(NET_DEBUG.testPredictWarmupS * 1000 / frame);
  let mirrorEvents = 0;
  for (let f = 0; f < frames; f++) {
    hub.advance(frame);
    host.update(dt);
    client.update(dt);
    mirror.update(client, dt);
    mirrorEvents += mirror.sim.events.count;
    if (f === warm) mirror.predictor.resetStats();
  }
  return { hub, host, client, mirror, me, plan, start, mirrorEvents, match };
}

function testTeamMatch() {
  const seconds = NET_DEBUG.testTeamSeconds;
  const t0 = performance.now();
  const m = teamMatch({ seconds });
  const ms = performance.now() - t0;
  const hs = m.host.stats().clients[0], cs = m.client.stats();
  log(`<span class="dim">     loopback 2 v 2 with bots: ${seconds} s simulated in ${ms.toFixed(0)} ms</span>`);
  const teams = m.host.sim.mechs.map((x) => x.team).join(',');
  check(m.host.sim.mechs.length === 4 && m.match.teamMatch && teams === '0,0,1,1' && m.me === 2,
    '2 v 2: host mech 0 + bot in team A, client mech 2 + bot in team B', `teams ${teams}, controls ${m.host.controls.join(',')}`);
  check(m.host.controls[1] === CONTROL.AI && m.host.controls[3] === CONTROL.AI && m.host.controls[2] === CONTROL.REMOTE,
    'bots are AI-driven, the client drives its own mech');
  check(hs.missing / m.host.sim.tick < 0.01 && cs.invalid === 0, 'commands arrive (loss hidden by redundancy)',
    `missing ${hs.missing} / ${m.host.sim.tick} ticks, late ${hs.late}, invalid ${cs.invalid}, rtt ${cs.rttMs} ms, jitter ${cs.jitterMs} ms, `
    + `lead ${cs.leadTicks} ticks, resyncs ${cs.resyncs}`);
  // the mirror shows the host's world: other mechs near the host's (interpolated ~interpDelay behind), stats, result
  const sim = m.mirror.sim;
  check(sim.player === sim.mechs[m.me] && sim.playerIndex === m.me && sim.player.team === 1, 'mirror: the own mech is the player (team B)');
  check(m.mirrorEvents > 0, 'mirror: events reach the view / HUD / sound buffer', `${m.mirrorEvents} events`);
  const s = m.client.latest;
  let statsOk = true;
  for (let i = 0; i < sim.mechs.length; i++) if (sim.mechs[i].stats.shots !== s.mechs[i].stats.shots) statsOk = false;
  check(statsOk && sim.stats === sim.player.stats, 'mirror: per-mech stats from the snapshot (scoreboard)');
  const expected = s.winnerTeam < 0 ? 0 : (s.winnerTeam === 1 ? 1 : 2);
  check(sim.result === expected && sim.winnerTeam === s.winnerTeam,
    'mirror: round result from the own team\'s side', `winner team ${s.winnerTeam}, client result ${sim.result}, host result ${m.host.sim.result}`);
  // prediction: own mech position predicted for the snapshot tick vs. the host's state at that tick
  const p = m.mirror.predictionStats();
  const badShare = p.samples > 0 ? p.bad / p.samples : 1;
  check(p.samples > 0 && p.meanError <= NET_DEBUG.testPredictMeanM && badShare <= NET_DEBUG.testPredictBadShare,
    'prediction: own mech error at the snapshot tick under the threshold',
    `mean ${(p.meanError * 100).toFixed(1)} cm, max ${(p.maxError * 100).toFixed(1)} cm, over ${NET_PREDICT.badErrorM} m ${p.bad}/${p.samples}, `
    + `replayed ${p.replayed} ticks, snaps ${p.snaps}`);
  // shown position after the correction: the mirror's own mech is the prediction plus a decaying offset
  const shown = sim.player, host = m.host.sim.mechs[m.me];
  const lead = cs.leadTicks / HZ;
  const gap = Math.hypot(shown.x - host.x, shown.z - host.z);
  const maxGap = NET_PREDICT.badErrorM + (Math.abs(host.speed) + Math.abs(host.strafeSpeed) + SHOWN_SPEED_SLACK) * lead;
  check(!host.alive || gap <= maxGap, 'prediction: the shown own mech is where the host will have it (within the lead)',
    `${gap.toFixed(2)} m apart, lead ${(lead * 1000).toFixed(0)} ms`);
  // [C7c] own shots: predicted FIRE at once, the host's FIRE of the same arm matched (no double flash / sound)
  const sh = p.shots;
  const hostShots = m.host.sim.mechs[m.me].stats.shots;
  const matchedShare = sh.predicted > 0 ? sh.confirmed / sh.predicted : 0;
  const unmatchedShare = sh.confirmed + sh.unmatchedHost > 0 ? sh.unmatchedHost / (sh.confirmed + sh.unmatchedHost) : 1;
  check(sh.predicted > 0 && matchedShare >= NET_DEBUG.testShotShare && unmatchedShare <= 1 - NET_DEBUG.testShotShare,
    'shot prediction: own shots shown at once and confirmed by the host',
    `predicted ${sh.predicted} (late from a replay ${sh.recovered}), confirmed ${sh.confirmed}, host-only ${sh.unmatchedHost}, `
    + `expired ${sh.expired}, host fired ${hostShots}`);
  // new round: the host restarts, the client follows (round number), the mirror resets
  m.host.restart('team-2');
  let reset = false;
  const frame = NET_DEBUG.testFrameMs, dt = frame / 1000;
  for (let f = 0; f < 60; f++) {
    m.hub.advance(frame); m.host.update(dt); m.client.update(dt);
    if (m.mirror.update(m.client, dt)) reset = true;
  }
  check(reset && m.client.round === m.host.round && m.mirror.sim.phase === 'playing', 'host restart: the client mirror starts the new round');
  // determinism of the host with a predicting client
  const a = teamMatch({ seconds: 10 }), b = teamMatch({ seconds: 10 });
  check(a.host.sim.stateHash() === b.host.sim.stateHash(), '2 v 2 loopback match is deterministic');
  for (const x of [m, a, b]) { x.client.dispose(); x.host.dispose(); }
}

// ------------------------------------------------------------------ [C20] free for all, player count, bots

// FFA match over the loopback hub (host + 2 clients + bots), the lobby rooms (real Lobby over a loopback hub pumped by
// a real timer: Lobby's create probe / hello / link probe run on browser timers)
const FFA_TEST = Object.freeze({ seconds: 30, leaveAt: 12, detSeconds: 10, players: 6, pumpMs: 16, pollMs: 50,
  lobbyWaitMs: 15000, lobbyLatencyMs: 20 });

const ffaLobbyOf = (players, slotPeers, bots = true) => ({ ...lobbyOf([1, 1], slotPeers), mode: 'ffa', format: 'ffa', players, bots });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(cond, ms) {
  const end = performance.now() + ms;
  while (!cond()) {
    if (performance.now() > end) return false;
    await sleep(FFA_TEST.pollMs);
  }
  return true;
}

/** Pure setup checks: plan, errors, start payload, game list entry of a free for all / bots off */
function testFfaSetup() {
  const range = ffaPlayerRange(data.balance, 'ffa', data.duel);
  check(!!range && range.min === 2 && range.max === Math.min(NET_LOBBY.slots, data.duel.ffaSpawns.length)
    && ffaPlayerRange(data.balance, 'duel', data.duel) === null, 'FFA player range from the mode and the arena', range ? `${range.min}-${range.max}` : 'none');
  const six = planMatch(data.balance, data.duel, ffaLobbyOf(6, { 1: 'c1', 2: 'host', 4: 'c2' }), 'host');
  const teams = six.ok ? six.match.mechs.map((e) => e.team).join(',') : '';
  const spawns = six.ok ? six.match.mechs.map((e) => e.spawn).join(',') : '';
  check(six.ok && six.match.ffa && six.mechs.length === 6 && six.mechs[0].slot === 2 && six.mechs.filter((m) => m.bot).length === 3
    && teams === '0,1,2,3,4,5' && spawns === '0,1,2,3,4,5' && six.mechs.every((m, i) => m.team === i),
    'FFA 6 with bots: host = mech 0, own team and spawn per mech, 3 bots', six.ok ? `slots ${six.mechs.map((m) => m.slot).join(',')}` : six.error);
  const solo = planMatch(data.balance, data.duel, ffaLobbyOf(6, { 1: 'host', 3: 'c1', 5: 'c2' }, false), 'host');
  check(solo.ok && solo.mechs.length === 3 && solo.mechs.every((m) => !m.bot) && solo.mechs.map((m) => m.slot).join(',') === '1,3,5',
    'FFA bots off: only the humans play (3 of 6 slots)', solo.ok ? '' : solo.error);
  const errs = [
    [ffaLobbyOf(1, { 1: 'host' }), 'net.error.players'],
    [ffaLobbyOf((range?.max ?? 0) + 1, { 1: 'host' }), 'net.error.players'],
    [ffaLobbyOf(4, { 1: 'host' }, false), 'net.error.needPlayers'],
    [{ ...lobbyOf([2, 2], { 1: 'host', 2: 'c1' }), bots: false }, 'net.error.teamEmpty'],
    [{ ...lobbyOf([1, 1], { 1: 'host' }), format: 'ffa', players: 4 }, 'net.error.mode'],   // duel is a team mode
    [{ ...ffaLobbyOf(4, { 1: 'host' }), format: 'teams' }, 'net.error.mode'],
  ];
  const wrong = errs.filter(([l, key]) => { const p = planMatch(data.balance, data.duel, l, 'host'); return p.ok || p.error !== key; });
  check(wrong.length === 0, 'bad FFA / bots setups refused with their error', wrong.map(([, k]) => k).join(', '));
  const twoOne = planMatch(data.balance, data.duel, { ...lobbyOf([2, 2], { 1: 'host', 2: 'c1', 5: 'c2' }), bots: false }, 'host');
  check(twoOne.ok && twoOne.mechs.length === 3 && twoOne.match.mechs.map((e) => e.team).join(',') === '0,0,1',
    'teams bots off: 2 v 1 of humans only', twoOne.ok ? '' : twoOne.error);
  if (!solo.ok) return;
  // start payload of a free for all without bots
  const lobby = ffaLobbyOf(6, { 1: 'host', 3: 'c1', 5: 'c2' }, false);
  const p = startPayload({ seed: 'ffa', lobby, plan: solo, dataHash: dataFingerprint(data.balance, data.duel), hostId: 'host' });
  const back = readStartPayload(JSON.parse(JSON.stringify(p)));
  const match = back ? matchFromStart(data.balance, back) : null;
  check(!!back && back.format === 'ffa' && back.players === 6 && back.bots === false && back.mechs.length === 3
    && back.mechs.every((m, i) => m.team === i) && !!match && match.ffa
    && match.mechs.every((e, i) => e.team === solo.match.mechs[i].team && e.spawn === solo.match.mechs[i].spawn),
    'FFA start payload round trip, the client resolves the same free for all', back ? `${back.mode} ${back.players}, bots ${back.bots}` : 'rejected');
  check(!!back && matchFromStart(data.balance, { ...back, format: 'teams' }) === null, 'a payload whose format is not the mode\'s does not resolve');
  const evil = [
    { ...p, format: 'x' }, { ...p, format: undefined }, { ...p, bots: 'no' }, { ...p, players: 99 }, { ...p, players: 5.5 },
    { ...p, mechs: [p.mechs[0], { ...p.mechs[1], slot: 7 }, p.mechs[2]] },        // slot 7 > players 6
    { ...p, mechs: [p.mechs[0], { ...p.mechs[1], peerId: null }, p.mechs[2]] },   // bots off: a bot
    { ...p, mechs: [p.mechs[0]] },                                                // a single mech
    { ...p, bots: true },                                                         // bots on: every active slot is a mech
  ];
  check(evil.every((e) => readStartPayload(e) === null), 'malformed FFA start payloads are refused', `${evil.length} cases`);
  // public game list: "FFA 3/6"
  const base = { t: 'game', code: 'ABCDE', host: 'P', mode: 'ffa', f: 'ffa', a: 6, b: 0, n: 3, v: NET_QUANT.version, build: 'poc-0.3' };
  const e = parseGameEntry(base);
  const own = gameContent({ code: 'ABCDE', host: 'Me', mode: 'ffa', f: 'ffa', a: 6, b: 0, n: 3 });
  const oldTeams = parseGameEntry({ ...base, mode: 'duel', f: undefined, a: 2, b: 2 });
  check(!!e && e.ffa && e.max === 6 && e.n === 3 && e.compatible && !e.full && !!own && own.f === 'ffa' && !!parseGameEntry(own)
    && !!oldTeams && !oldTeams.ffa && oldTeams.max === 4, 'FFA game list entry (players n/max), an entry without format = teams',
    e ? `${e.mode} ${e.n}/${e.max}` : 'rejected');
  const bad = [{ ...base, b: 1 }, { ...base, a: 1 }, { ...base, a: NET_LOBBY.slots + 1 }, { ...base, f: 'x' }, { ...base, n: 7 }];
  check(bad.every((x) => parseGameEntry(x) === null), 'malformed FFA game list entries are refused', `${bad.length} cases`);
}

/** A real lobby over a pumped loopback hub: host + (humans - 1) clients join, get ready, the host starts */
async function lobbyRoom({ label, humans, host: hostOpts }) {
  const hub = new LoopbackHub({ latencyMs: FFA_TEST.lobbyLatencyMs, seed: label });
  const pump = setInterval(() => hub.advance(FFA_TEST.pumpMs), FFA_TEST.pumpMs);
  const lobbies = [];
  try {
    const host = await Lobby.host(hub.transport('host'), { name: 'Host', ...hostOpts });
    lobbies.push(host);
    for (let i = 1; i < humans; i++) lobbies.push(await Lobby.join(hub.transport(`c${i}`), host.code, { name: `C${i}` }));
    for (const c of lobbies.slice(1)) c.setReady(true);
    const seated = await waitFor(() => host.state.slots.filter((s) => s.peerId).length === humans
      && host.state.slots.every((s) => !s.peerId || (s.ready && s.linked))
      && lobbies.every((l) => l.mySlot > 0), FFA_TEST.lobbyWaitMs);
    if (!seated) return { label, error: 'players not seated / ready / linked' };
    const got = lobbies.slice(1).map((c) => new Promise((resolve) => { const off = c.on('start', (pl) => { off(); resolve(pl); }); }));
    const res = host.start({ balance: data.balance, arenaData: data.duel, seed: `seed-${label}` });
    if (res.error) return { label, error: res.error };
    const payloads = await Promise.race([Promise.all(got), sleep(FFA_TEST.lobbyWaitMs).then(() => null)]);
    return { label, res, payloads, ids: lobbies.map((l) => l.selfId), clientStates: lobbies.slice(1).map((l) => l.state) };
  } catch (err) {
    return { label, error: String(err?.message ?? err) };
  } finally {
    clearInterval(pump);
    for (const l of lobbies) l.dispose();
  }
}

async function testLobbyRooms() {
  const rooms = [
    { label: 'FFA 4 humans + 2 bots', humans: 4, host: { mode: 'ffa', format: 'ffa', players: 6, bots: true }, mechs: 6, bots: 2, ffa: true },
    { label: 'FFA 3 humans, bots off', humans: 3, host: { mode: 'ffa', format: 'ffa', players: 6, bots: false }, mechs: 3, bots: 0, ffa: true },
    { label: 'teams 3 humans, bots off (2 v 1)', humans: 3, host: { mode: 'duel', format: 'teams', sizes: [2, 2], bots: false },
      mechs: 3, bots: 0, ffa: false },
    { label: 'teams 4 humans + 2 bots (3 v 3)', humans: 4, host: { mode: 'duel', format: 'teams', sizes: [3, 3], bots: true },
      mechs: 6, bots: 2, ffa: false },
  ];
  const t0 = performance.now();
  const results = await Promise.all(rooms.map((r) => lobbyRoom(r)));
  log(`<span class="dim">     lobby rooms over loopback: ${rooms.length} rooms in ${(performance.now() - t0).toFixed(0)} ms (real timers)</span>`);
  for (let i = 0; i < rooms.length; i++) {
    const r = rooms[i], x = results[i];
    if (x.error || !x.payloads) { check(false, `lobby ${r.label}: start reaches every client`, x.error ?? 'no start on a client'); continue; }
    const p = readStartPayload(JSON.parse(JSON.stringify(x.res.payload)));
    const same = x.payloads.every((q) => q && q.seed === p.seed && q.mechs.length === p.mechs.length && q.format === p.format
      && q.mechs.every((m, k) => m.slot === p.mechs[k].slot && m.peerId === p.mechs[k].peerId));
    const owners = x.ids.every((id) => p.mechs.some((m) => m.peerId === id));
    const match = matchFromStart(data.balance, p);
    const ffaTeams = !r.ffa || (match && match.mechs.every((e, k) => e.team === k));
    const listed = x.clientStates.every((s) => s && s.format === (r.ffa ? 'ffa' : 'teams') && s.bots === r.host.bots);
    check(same && owners && !!match && match.ffa === r.ffa && ffaTeams && listed && p.mechs.length === r.mechs
      && p.mechs.filter((m) => m.bot).length === r.bots && p.bots === r.host.bots,
      `lobby ${r.label}: every client gets the same start, own mech, ${r.mechs} mechs`,
      `slots ${p.mechs.map((m) => (m.bot ? `${m.slot}b` : m.slot)).join(',')}, teams ${match ? match.mechs.map((e) => e.team).join(',') : '-'}`);
  }
}

/** FFA 6 over the loopback hub: host (slot 1) + c1 (slot 2) + c2 (slot 3) + 3 bots; clients run NetMirror */
function ffaMatch({ seconds, leaveAt = -1, seed = 'ffa' }) {
  const hub = new LoopbackHub({ drop: NET_DEBUG.testDropRate, latencyMs: NET_DEBUG.testLatencyMs, jitterMs: NET_DEBUG.testJitterMs, seed });
  const ids = ['host', 'c1', 'c2'];
  const chans = ids.map((id) => hub.join(id));
  const lobby = ffaLobbyOf(FFA_TEST.players, { 1: 'host', 2: 'c1', 3: 'c2' });
  const plan = planMatch(data.balance, data.duel, lobby, 'host');
  if (!plan.ok) throw new Error(plan.error);
  const start = readStartPayload(JSON.parse(JSON.stringify(startPayload({ seed, lobby, plan,
    dataHash: dataFingerprint(data.balance, data.duel), hostId: 'host' }))));
  let host = null;
  host = new HostSession({ balance: data.balance, arena: data.duel, match: plan.match, rules: ARENA_RULES, createBrain,
    seed: start.seed, mechs: start.mechs, channel: chans[0], selfId: 'host',
    localCommand: (cmd, tick, i) => pilot(cmd, tick, host.sim.mechs[i], host.sim.mechs[(i + 1) % host.sim.mechs.length], 0.3) });
  const match = matchFromStart(data.balance, start);
  const clients = [1, 2].map((k) => {
    const me = start.mechs.find((m) => m.peerId === ids[k]).mech;
    const mirror = new NetMirror({ balance: data.balance, arena: data.duel, match, rules: ARENA_RULES, me });
    const client = new ClientSession({ channel: chans[k], hostId: 'host', hz: HZ, round: start.round,
      commandSource: (cmd, tick) => { pilot(cmd, tick, mirror.sim.player, mirror.sim.mechs[0], 1.1 * k); mirror.predict(cmd, tick); } });
    return { id: ids[k], me, mirror, client, ch: chans[k], events: 0, left: false };
  });
  const frame = NET_DEBUG.testFrameMs, dt = frame / 1000;
  const frames = Math.round(seconds * 1000 / frame);
  let remoteSeen = false;
  for (let f = 0; f < frames; f++) {
    const t = f * dt;
    hub.advance(frame);
    host.update(dt);
    for (const c of clients) {
      if (c === clients[1] && leaveAt >= 0 && t >= leaveAt) {
        if (!c.ch.closed) c.ch.leave();
        c.left = true;
        continue;
      }
      c.client.update(dt);
      c.mirror.update(c.client, dt);
      c.events += c.mirror.sim.events.count;
    }
    if (host.controls[clients[1].me] === CONTROL.REMOTE) remoteSeen = true;
  }
  return { hub, host, clients, plan, start, match, remoteSeen };
}

function testFfaMatch() {
  const t0 = performance.now();
  const m = ffaMatch({ seconds: FFA_TEST.seconds, leaveAt: FFA_TEST.leaveAt });
  log(`<span class="dim">     loopback FFA 6 (3 humans + 3 bots): ${FFA_TEST.seconds} s simulated in ${(performance.now() - t0).toFixed(0)} ms</span>`);
  const [c1, c2] = m.clients;
  const teams = m.host.sim.mechs.map((x) => x.team).join(',');
  check(m.host.sim.mechs.length === FFA_TEST.players && m.match.ffa && teams === '0,1,2,3,4,5' && c1.me === 1 && c2.me === 2,
    'FFA 6: one team per mech, clients own mechs 1 and 2', `teams ${teams}, controls ${m.host.controls.join(',')}`);
  check(m.host.controls[c1.me] === CONTROL.REMOTE && [3, 4, 5].every((i) => m.host.controls[i] === CONTROL.AI),
    'FFA: the bots are AI-driven, the remaining client drives its own mech');
  check(m.remoteSeen && c2.left && m.host.controls[c2.me] === CONTROL.AI && !m.host.clients.get('c2').connected,
    'FFA: a client that left is taken over by a bot');
  const s = c1.client.latest;
  const sim = c1.mirror.sim;
  let statsOk = !!s && s.mechCount === FFA_TEST.players;
  for (let i = 0; statsOk && i < sim.mechs.length; i++) if (sim.mechs[i].stats.shots !== s.mechs[i].stats.shots) statsOk = false;
  check(statsOk && sim.player === sim.mechs[c1.me] && sim.player.team === c1.me && sim.stats === sim.player.stats && c1.events > 0,
    'FFA mirror: snapshots of all 6 mechs, own mech = own team, per-mech stats (XP from the own mech)', s ? `${c1.events} events` : 'no snapshot');
  const expected = !s || s.winnerTeam < 0 ? RESULT.NONE : (s.winnerTeam === c1.me ? RESULT.WIN : RESULT.LOSE);
  check(!!s && sim.result === expected && sim.winnerTeam === s.winnerTeam,
    'FFA mirror: round result from the own mech\'s side (winner = WIN, the others LOSE)', s ? `winner ${s.winnerTeam}, client result ${sim.result}` : '');
  const a = ffaMatch({ seconds: FFA_TEST.detSeconds }), b = ffaMatch({ seconds: FFA_TEST.detSeconds });
  check(a.host.sim.stateHash() === b.host.sim.stateHash(), 'FFA loopback match is deterministic');
  for (const x of [m, a, b]) { for (const c of x.clients) c.client.dispose(); x.host.dispose(); }
}

// ------------------------------------------------------------------ [C7d] link failures

/**
 * 1 v 1 over the loopback hub with a script of link cuts: cut(t) -> { fast: true = every fast message lost (both
 * directions), up: true = only the client's packets lost }. The client runs ClientLinkWatch, the host hostLinkNotices.
 * probe(t, m) is called every frame (checks at given times).
 */
function linkMatch({ seconds, cut, probe }) {
  const hub = new LoopbackHub({ drop: 0, latencyMs: NET_DEBUG.testLatencyMs, jitterMs: 0, seed: 'link' });
  const hostCh = hub.join('host'), cCh = hub.join('c1');
  let host = null, client = null;
  const localCommand = (cmd, tick, i) => pilot(cmd, tick, host.sim.mechs[i], host.sim.mechs[1 - i], 0.3);
  host = makeHost({ lobby: lobbyOf([1, 1], { 1: 'host', 5: 'c1' }), hostId: 'host', channel: hostCh, seed: 'link', localCommand });
  client = new ClientSession({ channel: cCh, hostId: 'host', hz: HZ, round: host.round,
    commandSource: (cmd, tick) => { const s = client.latest; pilot(cmd, tick, s?.mechs[s.yourMech], s?.mechs[1 - s.yourMech], 1.7); } });
  const realSend = cCh.sendFast.bind(cCh);
  const watch = new ClientLinkWatch();
  const names = ['Host', 'Pilot'];
  const frame = NET_DEBUG.testFrameMs, dt = frame / 1000;
  const m = { hub, host, client, watch, names, notices: [] };
  for (let f = 0, n = Math.round(seconds * 1000 / frame); f < n; f++) {
    const t = f * dt;
    const c = cut(t);
    hub.drop = c.fast ? 1 : 0;
    cCh.sendFast = c.up ? () => {} : realSend;
    hub.advance(frame);
    host.update(dt);
    client.update(dt);
    watch.update(dt, client, 1);
    m.notices = hostLinkNotices(host, names);
    probe(t, m);
  }
  return m;
}

/** At most once per check time: probe callback helper */
const at = (when) => { let done = false; return (t) => (!done && t >= when ? (done = true) : false); };

/**
 * [C13] Arm raise: the host's mech (scripted triggers, standing still) and a free-running ClientPredictor of it fire
 * on the same ticks; a lowered arm fires its first shot only once raised (ceil(raiseSeconds x hz) ticks), a tap on a
 * lowered arm still fires one committed shot, and after holdSeconds + lowerSeconds idle the arm is down again.
 */
function testArmRaise() {
  const T = ARM_TEST;
  const fill = (cmd, tick) => {
    clearCommand(cmd);
    cmd.fireLeft = tick >= T.holdFrom && tick < T.holdTo;
    cmd.fireRight = T.taps.includes(tick);
  };
  let cmdTick = -1;
  const host = makeHost({ lobby: lobbyOf([1, 1], { 1: 'h' }), hostId: 'h',
    localCommand: (cmd, tick, i) => { if (i === 0) { fill(cmd, tick); cmdTick = tick; } } });
  const pred = new ClientPredictor({ world: host.sim.world, rules, mechs: host.sim.mechs, me: 0 });
  const pcmd = createNetCommand();
  const arms = host.sim.mechs[0].arms;
  const L = arms.findIndex((a) => a.mount.trigger === 'fireLeft'), R = arms.findIndex((a) => a.mount.trigger === 'fireRight');
  const hostShots = [], predShots = [];
  const firstAfter = [-1, -1, -1];   // first shot tick of: left hold, right tap 1, right tap 2
  for (let i = 0; i < T.ticks; i++) {
    cmdTick = -1;
    host.step();
    if (cmdTick < 0) continue;   // no command for the host's mech this tick (not playing)
    const ev = host.sim.events;
    for (let k = 0; k < ev.count; k++) {
      const e = ev.list[k];
      if (e.type === EV.FIRE && e.b === 0) hostShots.push(`${e.a}@${cmdTick}`);
    }
    fill(pcmd, cmdTick);
    pred.step(pcmd, cmdTick);
    pred.drainShots((arm, tick) => {
      predShots.push(`${arm}@${tick}`);
      if (arm === L && firstAfter[0] < 0 && tick >= T.holdFrom) firstAfter[0] = tick;
      if (arm === R && tick >= T.taps[0] && tick < T.taps[1] && firstAfter[1] < 0) firstAfter[1] = tick;
      if (arm === R && tick >= T.taps[1] && firstAfter[2] < 0) firstAfter[2] = tick;
    });
  }
  check(hostShots.length > 0 && hostShots.join() === predShots.join(), 'arm raise: the predictor fires on the host ticks',
    `host ${hostShots.length} shots, predicted ${predShots.length}, first ${hostShots.slice(0, 4).join(' ')}`);
  const raiseTicks = (a) => Math.ceil(arms[a].weapon.raiseSeconds * HZ - RAISE_TICK_EPS);
  // first shot on the tick the raise reaches 1 (the press tick counts as raise tick 1); own-step types (melee wind-up,
  // laser: a one-tick tap never lights the beam) keep their own rule - covered by the tick-for-tick match above
  const delay = (a, from, at) => (arms[a].handler.step ? true : at >= 0 && at - from === raiseTicks(a) - 1);
  check(L >= 0 && R >= 0 && delay(L, T.holdFrom, firstAfter[0])
    && delay(R, T.taps[0], firstAfter[1]) && delay(R, T.taps[1], firstAfter[2]),
    'arm raise: a lowered arm fires once raised; a tap fires one committed shot; the idle arm lowers again',
    `left ${firstAfter[0] - T.holdFrom} ticks after the press (raise ${raiseTicks(L)}), right taps ${firstAfter[1] - T.taps[0]} / ${firstAfter[2] - T.taps[1]} (raise ${raiseTicks(R)})`);
  host.dispose();
}

function testLinkOutage() {
  const W = NET_LINK.clientWarnMs / 1000, G = NET_LINK.giveUpMs / 1000, D = NET_SESSION.dropAfterMs / 1000;
  // a: link fine, cut after the start (both ways), back, cut for good
  const cutFrom = 4, back = cutFrom + D + 2, again = back + 3, end = again + W + G + 1;
  const res = {};
  const atCut = at(back - 0.1), atBack = at(again - 0.1);
  linkMatch({ seconds: end, cut: (t) => ({ fast: (t >= cutFrom && t < back) || t >= again }), probe: (t, m) => {
    if (atCut(t)) res.cut = { state: m.watch.state, left: m.watch.secondsLeft, notices: m.notices.map((x) => x.key).join(','), control: m.host.controls[1] };
    if (atBack(t)) res.back = { state: m.watch.state, notices: m.notices.length, control: m.host.controls[1] };
    res.end = { state: m.watch.state, key: m.watch.failKey };
  } });
  check(res.cut?.state === LINK.LOST && res.cut.left > 0 && res.cut.left <= G, 'link cut after the start: the client shows "connection lost" with a countdown',
    `state ${res.cut?.state}, ${res.cut?.left} s left`);
  check(res.cut?.control === CONTROL.DROPPED && res.cut.notices === LINK_TEXT.playerLost, 'host: the player\'s mech goes to the AI and the host gets the message',
    `control ${res.cut?.control}, notices ${res.cut?.notices || '-'}`);
  check(res.back?.state === LINK.OK && res.back.notices === 0 && res.back.control === CONTROL.REMOTE, 'link back: both messages go away, the player drives again',
    `state ${res.back?.state}, notices ${res.back?.notices}, control ${res.back?.control}`);
  check(res.end?.state === LINK.FAILED && res.end.key === LINK_TEXT.errorLost, 'link gone for good: the client gives up after the countdown (match end card)',
    `state ${res.end?.state}, key ${res.end?.key}`);
  // b: the fast path never works (the lobby worked, the match path does not)
  const never = {};
  const atWait = at(NET_LINK.firstWarnMs / 1000 + 1);
  linkMatch({ seconds: NET_LINK.firstWarnMs / 1000 + G + 1, cut: () => ({ fast: true }), probe: (t, m) => {
    if (atWait(t)) never.wait = m.watch.state;
    never.end = { state: m.watch.state, key: m.watch.failKey, notices: m.notices.map((x) => x.key).join(',') };
  } });
  check(never.wait === LINK.WAITING && never.end?.state === LINK.FAILED && never.end.key === LINK_TEXT.errorFailed,
    'match path never up: "could not connect" at once, then the match ends', `${never.wait} -> ${never.end?.state} (${never.end?.key})`);
  check(never.end?.notices === LINK_TEXT.playerLost, 'host: a player that never sent gets the AI and the message', never.end?.notices || '-');
  // c: snapshots arrive, our commands do not (one-way): the client learns the host's AI drives its mech
  let inputs = '', inputsLeft = 0;
  linkMatch({ seconds: 2 + D + NET_LINK.inputsWarnMs / 1000 + 1.5, cut: (t) => ({ up: t >= 2 }), probe: (t, m) => { inputs = m.watch.state; inputsLeft = m.watch.secondsLeft; } });
  check(inputs === LINK.INPUTS && inputsLeft > 0, 'one-way link: the client shows "the host does not get your controls"', `state ${inputs}, ${inputsLeft} s left`);
}

function testLinkProbe() {
  const run = (drop, seconds, cutAt = -1) => {
    const hub = new LoopbackHub({ drop, latencyMs: NET_DEBUG.testLatencyMs, jitterMs: 0, seed: 'probe' });
    const hCh = hub.join('host'), cCh = hub.join('c1');
    const hp = new LinkProbe({ channel: hCh, isHost: true }), cp = new LinkProbe({ channel: cCh, isHost: false, hostId: 'host' });
    hCh.onFast((from, d) => hp.receive(from, d, hub.now));
    cCh.onFast((from, d) => cp.receive(from, d, hub.now));
    let okSeen = false;
    for (let ms = 0; ms < seconds * 1000; ms += NET_DEBUG.testFrameMs) {
      if (cutAt >= 0 && ms >= cutAt * 1000) hub.drop = 1;
      hub.advance(NET_DEBUG.testFrameMs);
      hp.update(hub.now, ['c1']);
      if (hp.status('c1', hub.now).ok) okSeen = true;
    }
    return { st: hp.status('c1', hub.now), heard: cp.hostHeardMs(hub.now), okSeen };
  };
  const good = run(0, 4);
  const rtt = 2 * NET_DEBUG.testLatencyMs;
  check(good.st.ok && good.st.pingMs >= rtt && good.st.pingMs <= rtt + 2 * NET_DEBUG.testFrameMs && good.heard >= 0,
    'lobby link probe: a working fast path answers (ping = round trip)', `ok ${good.st.ok}, ping ${good.st.pingMs} ms, host heard ${good.heard} ms ago`);
  const never = run(1, 6);
  check(!never.okSeen && never.st.pingMs === -1 && never.heard === -1, 'lobby link probe: a fast path that never works = not connected (Start blocked)',
    `ok seen ${never.okSeen}, ping ${never.st.pingMs}`);
  const cut = run(0, 3 + NET_LINK.lobbyOkMs / 1000 + 1, 3);
  check(cut.okSeen && !cut.st.ok, 'lobby link probe: a fast path that stops = not connected again', `ok seen ${cut.okSeen}, now ${cut.st.ok}`);
  // sessions skip probe packets silently (the lobby's probe answers them)
  const w = new PacketWriter(64), r = new PacketReader();
  const probeOk = r.attach(encodeProbe(w, PACKET.PING, 7, 123).slice().buffer) && isProbePacket(r);
  const hist = new CommandHistory(8); hist.slot(1).tick = 1;
  const cmdBytes = encodeCommands(createPacketWriter(), { round: 1, ackSnapTick: 0, ackEventTick: 0, stamp: 1 }, hist, 1, 1);
  const cmdNot = r.attach(cmdBytes.slice().buffer) && !isProbePacket(r);
  check(probeOk && cmdNot, 'probe packets are recognised (sessions skip them), command packets are not');
}

function testStartPayload() {
  const lobby = lobbyOf([1, 2], { 1: 'host', 5: 'c1' });
  const plan = planMatch(data.balance, data.duel, lobby, 'host');
  const hash = dataFingerprint(data.balance, data.duel);
  const p = startPayload({ seed: 'abc', lobby, plan, dataHash: hash, hostId: 'host' });
  const back = readStartPayload(JSON.parse(JSON.stringify(p)));
  check(!!back && back.mechs.length === 3 && back.mechs[1].peerId === 'c1' && back.mechs[2].bot && back.dataHash === hash,
    'start payload round trip', back ? `${back.mode}, ${back.arena}, seed ${back.seed}` : 'rejected');
  const evil = [
    { ...p, v: 99 }, { ...p, mode: '../x' }, { ...p, seed: 'x'.repeat(500) }, { ...p, mechs: [{ mech: 5 }] },
    { ...p, sizes: [1, 99] }, { ...p, dataHash: 'zz' }, null, 'start', [p],
  ];
  check(evil.every((e) => readStartPayload(e) === null), 'malformed start payloads are refused', `${evil.length} cases`);
  const resolved = matchFromStart(data.balance, back);
  const sameRoster = !!resolved && resolved.mechs.length === plan.match.mechs.length
    && resolved.mechs.every((e, i) => e.team === plan.match.mechs[i].team && e.spawn === plan.match.mechs[i].spawn && e.mech === plan.match.mechs[i].mech);
  check(sameRoster && resolved.arena === plan.match.arena && resolved.difficulty === plan.match.difficulty,
    'client resolves the same match (roster, spawns, difficulty) from the payload');
}

/** [C7c] public game list: entry parsing (untrusted relay content) and the host's own announcement */
function testDirectory() {
  const good = { t: 'game', code: 'ABCDE', host: 'Pilot', mode: 'duel', a: 2, b: 2, n: 1, v: NET_QUANT.version, build: 'poc-0.3' };
  const e = parseGameEntry(good);
  check(!!e && e.max === 4 && !e.full && e.compatible && e.host === 'Pilot', 'game list entry parsed', e ? `${e.n}/${e.max} ${e.mode}` : 'rejected');
  const old = parseGameEntry({ ...good, v: NET_QUANT.version + 1 });
  const full = parseGameEntry({ ...good, n: 4 });
  check(!!old && !old.compatible && !!full && full.full, 'other protocol version = incompatible, all slots taken = full');
  const evil = [
    { ...good, t: 'x' }, { ...good, code: 'abcde' }, { ...good, code: 'ABCD0' }, { ...good, code: 'ABCDEF' }, { ...good, mode: '../x' },
    { ...good, a: 0 }, { ...good, b: 5 }, { ...good, n: 0 }, { ...good, n: 5 }, { ...good, v: -1 }, { ...good, v: 'x' },
    { ...good, build: 'x'.repeat(40) }, { ...good, build: '<b>' }, { ...good, host: 'x'.repeat(200) }, { ...good, host: 7 },
    null, 'game', [good],
  ];
  check(evil.every((x) => parseGameEntry(x) === null), 'malformed game list entries are refused', `${evil.length} cases`);
  const dirty = parseGameEntry({ ...good, host: 'A\u202eB\u200b' });
  check(!!dirty && dirty.host === 'AB', 'host names lose bidi / invisible characters', dirty ? JSON.stringify(dirty.host) : 'rejected');
  const own = gameContent({ code: 'ABCDE', host: 'Me', mode: 'duel', a: 1, b: 1, n: 1 });
  check(!!own && !!parseGameEntry(own) && own.v === NET_QUANT.version && gameContent(null) === null
    && gameContent({ code: 'nope', host: 'Me', mode: 'duel', a: 1, b: 1, n: 1 }) === null && validDirectoryCode('ABCDE'),
    'host announcement content is valid (and nothing for a bad room)');
}

/** [C7c] workshop loadouts in a network match: validation by the host, start payload, same patched balance everywhere */
function testLoadouts() {
  if (!data.catalog || !data.startLoadout) { check(false, 'workshop data for the loadout tests', 'not loaded'); return; }
  const cat = data.catalog;
  const good = data.startLoadout;
  check(!!cleanNetLoadout(good) && !!acceptLoadout(cat, good), 'start loadout accepted');
  const bad = [
    null, 'x', [good], { ...good, legs: 7 }, { ...good, torso: '' }, { ...good, armL: 'a b' }, { ...good, faction: 'x'.repeat(100) },
    { faction: good.faction },
  ];
  check(bad.every((l) => cleanNetLoadout(l) === null), 'malformed loadouts are refused', `${bad.length} cases`);
  const invalid = [{ ...good, armL: 'Nope.arm' }, { ...good, legs: good.armL }, { ...good, faction: 'NoSuchFaction' },
    { ...good, faction: 'constructor' }, { ...good, faction: '__proto__' }, { ...good, armR: 'toString' }];
  check(invalid.every((l) => acceptLoadout(cat, l) === null) && acceptLoadout(null, good) === null,
    'invalid loadouts (unknown part, wrong slot, faction) fall back to the default mech');
  // host slot 1 with the start loadout, c1 (slot 2) with an invalid one, bot in slot 5
  const lobby = lobbyOf([2, 1], { 1: 'host', 2: 'c1' });
  const raw = { host: good, c1: { ...good, armL: 'Nope.arm' } };
  const plain = planMatch(data.balance, data.duel, lobby, 'host');
  const plan = planMatch(data.balance, data.duel, lobby, 'host', { catalog: cat, loadoutOf: (id) => raw[id] ?? null });
  check(plan.ok && plan.match.mechs[0].mech === netMechId(0) && !!plan.balance.mechs[netMechId(0)]
    && plan.match.mechs[1].mech === plain.match.mechs[1].mech && plan.match.mechs[2].mech === plain.match.mechs[2].mech
    && plan.mechs[0].loadout && plan.mechs[1].loadout === null && plan.mechs[2].loadout === null,
    'host plays its workshop mech; invalid loadout and bot get the mode defaults', plan.ok ? plan.match.mechs.map((m) => m.mech).join(', ') : plan.error);
  const hash = dataFingerprint(plan.balance, data.duel);
  check(hash !== dataFingerprint(data.balance, data.duel) && dataFingerprint(plain.balance, data.duel) === dataFingerprint(data.balance, data.duel),
    'fingerprint covers the loadout mechs (no loadouts = the base data)');
  const p = startPayload({ seed: 'lo', lobby, plan, dataHash: hash, hostId: 'host' });
  const back = readStartPayload(JSON.parse(JSON.stringify(p)));
  const balance2 = back ? startBalance(data.balance, cat, back) : null;
  const match2 = balance2 ? matchFromStart(balance2, back) : null;
  check(!!match2 && dataFingerprint(balance2, data.duel) === hash && match2.mechs.every((e, i) => e.mech === plan.match.mechs[i].mech),
    'client rebuilds the same patched balance and roster from the start payload', `${JSON.stringify(p).length} chars`);
  check(!!back && startBalance(data.balance, null, back) !== balance2
    && dataFingerprint(startBalance(data.balance, null, back), data.duel) !== hash,
    'a client without the workshop data fails the fingerprint check (no silent other mech)');
  const tampered = [
    { ...p, mechs: p.mechs.map((m, i) => (i === 2 ? { ...m, loadout: good } : m)) },        // a bot with a loadout
    { ...p, mechs: p.mechs.map((m, i) => (i === 0 ? { ...m, loadout: { legs: 1 } } : m)) },  // garbage loadout
  ];
  check(tampered.every((x) => readStartPayload(x) === null), 'start payloads with a bad loadout entry are refused');
  const lb = loadoutBalance(data.balance, cat, [good, good]);
  check(lb.mechIds[0] === netMechId(0) && lb.mechIds[1] === netMechId(1) && loadoutBalance(data.balance, cat, [null]).balance === data.balance,
    'loadoutBalance: one mech id per accepted loadout, none = the base balance object');
  // the host simulates with the workshop mech (headless)
  const host = new HostSession({ balance: plan.balance, arena: data.duel, match: plan.match, rules, createBrain, seed: 'lo',
    mechs: plan.mechs, channel: null, selfId: 'host', localCommand: (cmd, tick, i) => pilot(cmd, tick, host.sim.mechs[i], host.sim.mechs[2], 0) });
  for (let f = 0; f < LOADOUT_TEST_SECONDS * HZ; f++) host.update(1 / HZ);
  const m0 = host.sim.mechs[0];
  const def = plan.balance.mechs[netMechId(0)];
  check(host.sim.tick > 0 && m0.alive !== undefined && (!def.parts || Object.keys(def.parts).length > 0),
    'host simulates a match with a workshop mech', `tick ${host.sim.tick}, model ${def.model}`);
  host.dispose();
}

async function testForbidden() {
  const bad = [];
  for (const f of HEADLESS_FILES) {
    const src = await (await fetch(`../src/net/${f}`)).text();
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');   // comments may name them
    if (FORBIDDEN.test(code)) bad.push(f);
  }
  check(bad.length === 0, 'headless modules use no clock / random / DOM / three.js', bad.join(', '));
}

async function runOffline() {
  const load = async (p) => (await fetch(p)).json();
  data.balance = await load('../data/balance.json');
  data.duel = await load('../data/arenas/duel.json');
  try {
    data.catalog = (await loadLoadoutData()).catalog;
    data.startLoadout = (await load('../data/loadout.json')).start?.loadout ?? null;
  } catch (e) { console.error('workshop data', e); }
  const steps = [testPacket, testCommands, testSnapshotCodec, testEventHistory, testStartPayload, testDirectory, testFfaSetup, testLoadouts,
    testLoopback, testBigMatch, testTeamMatch, testFfaMatch, testLobbyRooms, testArmRaise, testLinkOutage, testLinkProbe, testForbidden];
  for (const step of steps) {
    try { await step(); } catch (e) { check(false, step.name, `${e?.message ?? e}`); console.error(e); }
  }
  log(failures === 0 ? '<span class="ok">ALL OFFLINE CHECKS PASSED</span>' : `<span class="bad">${failures} FAILED</span>`);
}

// ------------------------------------------------------------------ live two-tab test

const ui = {
  host: document.getElementById('host'), join: document.getElementById('join'), code: document.getElementById('code'),
  start: document.getElementById('start'), leave: document.getElementById('leave'), live: document.getElementById('live'),
};
const live = { transport: null, lobby: null, host: null, client: null, timer: 0, last: 0, interp: createInterpState(), events: 0, state: '' };

function liveText() {
  const L = live.lobby;
  const rows = [`transport ${live.transport?.kind ?? '-'}, ${live.state}`];
  if (L) {
    rows.push(`room ${L.code} (${L.isHost ? 'host' : 'client'}), my slot ${L.mySlot || '-'}`);
    if (L.state) rows.push('slots ' + L.state.slots.filter((s) => s.peerId).map((s) => `${s.slot}:${s.name || '?'}${s.ready ? '+' : ''}`).join(' '));
  }
  if (live.host) {
    const st = live.host.stats();
    rows.push(`HOST tick ${st.tick}, refused ${st.refused}, unknown ${st.unknownPackets}`);
    for (const c of st.clients) {
      rows.push(`  mech ${c.mech} ${c.connected ? 'on' : 'gone'} control ${c.control} via ${L.channel.fastKind(c.peerId)}: `
        + `out ${kb(c.rate.bytesOut)} in ${kb(c.rate.bytesIn)} (${c.rate.packetsIn.toFixed(0)} pkt/s), `
        + `missing ${c.missing}, late ${c.late}, dup ${c.duplicate}, invalid ${c.invalid}, oversize ${c.oversize}`);
    }
  }
  if (live.client) {
    const s = live.client.stats();
    rows.push(`CLIENT rtt ${s.rttMs} ms, snapshot ${s.newestTick}, cmd tick ${s.cmdTick} (lead ${s.leadTicks}), acked ${s.ackCmdTick}`);
    rows.push(`  in ${kb(s.rate.bytesIn)} (${s.rate.snapshotsIn.toFixed(1)}/s), out ${kb(s.rate.bytesOut)}, stale ${s.stale}, invalid ${s.invalid}, `
      + `events ${live.events} (lost ticks ${s.eventTicksLost}), resyncs ${s.resyncs}, extrapolated ${s.extrapolated}`);
    const me = live.interp.mechs[live.client.latest?.yourMech ?? 0];
    if (live.interp.valid && me?.snap) rows.push(`  my mech x ${me.x.toFixed(1)} z ${me.z.toFixed(1)} heat ${me.snap.heat.toFixed(0)} alive ${me.snap.alive}`);
    if (s.hostLost) rows.push('  HOST LOST');
  }
  ui.live.textContent = rows.join('\n');
}

function liveLoop() {
  const now = performance.now();
  const dt = Math.min(0.25, (now - live.last) / 1000);
  live.last = now;
  live.host?.update(dt);
  if (live.client) {
    live.client.update(dt);
    live.client.sample(live.interp);
    live.client.drainEvents(() => { live.events++; });
  }
}

async function ensureTransport() {
  if (!live.transport) live.transport = await createTransport();
  if (!live.transport) throw new Error('no transport here');
}

function watchLobby(L) {
  L.on('state', () => { ui.start.disabled = !L.isHost || L.state.started; liveText(); });
  L.on('error', (key) => { live.state = `error ${key}`; liveText(); });
  L.on('start', (p) => startLive(p).catch((e) => { live.state = `start failed: ${e.message}`; liveText(); }));
}

async function startLive(payload) {
  const L = live.lobby;
  const arena = await (await fetch(`../data/arenas/${payload.arena}.json`)).json();
  if (dataFingerprint(data.balance, arena) !== payload.dataHash) { live.state = 'error net.error.dataMismatch'; liveText(); return; }
  const myMech = payload.mechs.find((m) => m.peerId === L.selfId)?.mech ?? -1;
  if (L.isHost) {
    const match = matchFromStart(data.balance, payload);
    let host = null;
    host = new HostSession({ balance: data.balance, arena, match, rules, createBrain, seed: payload.seed,
      mechs: payload.mechs, channel: L.channel, selfId: L.selfId, round: payload.round,
      localCommand: (cmd, tick, i) => pilot(cmd, tick, host.sim.mechs[i], host.sim.mechs[i === 0 ? 1 : 0], 0.3) });
    live.host = host;
  } else {
    let client = null;
    client = new ClientSession({ channel: L.channel, hostId: payload.hostId, hz: HZ, round: payload.round,
      commandSource: (cmd, tick) => {
        const s = client.latest;
        pilot(cmd, tick, s?.mechs[s.yourMech], s?.mechs[s.yourMech === 0 ? 1 : 0], 1.7);
      },
      onHostLost: () => { live.state = 'host lost'; } });
    live.client = client;
  }
  live.state = `match running, my mech ${myMech}`;
  live.last = performance.now();
  // a timer, not requestAnimationFrame: keeps running in a background tab (browsers slow it to ~1/s there)
  live.timer = setInterval(liveLoop, NET_DEBUG.testFrameMs);
  live.statsTimer = setInterval(liveText, 500);
}

function liveStop() {
  clearInterval(live.timer); clearInterval(live.statsTimer);
  live.host?.dispose(); live.client?.dispose(); live.lobby?.dispose();
  live.host = live.client = live.lobby = null;
  live.state = 'left';
  ui.host.disabled = ui.join.disabled = false;
  ui.start.disabled = ui.leave.disabled = true;
  liveText();
}

ui.host.onclick = async () => {
  try {
    await ensureTransport();
    ui.host.disabled = ui.join.disabled = true;
    live.state = 'creating room…'; liveText();
    live.lobby = await Lobby.host(live.transport, { name: 'Host', mode: 'duel', difficulty: 'medium', sizes: [1, 1] });
    watchLobby(live.lobby);
    ui.leave.disabled = false;
    live.state = 'waiting for a player (open a second tab, type the code, Join)';
    liveText();
  } catch (e) { live.state = `error ${e.i18nKey ?? e.message}`; liveText(); ui.host.disabled = ui.join.disabled = false; }
};

ui.join.onclick = async () => {
  try {
    await ensureTransport();
    ui.host.disabled = ui.join.disabled = true;
    live.state = 'joining…'; liveText();
    live.lobby = await Lobby.join(live.transport, ui.code.value, { name: 'Client' });
    watchLobby(live.lobby);
    live.lobby.setReady(true);
    ui.leave.disabled = false;
    live.state = 'in the room, ready - the host starts';
    liveText();
  } catch (e) { live.state = `error ${e.i18nKey ?? e.message}`; liveText(); ui.host.disabled = ui.join.disabled = false; }
};

ui.start.onclick = async () => {
  const L = live.lobby;
  const arena = await (await fetch(`../data/arenas/${data.balance.modes.duel.arena}.json`)).json();
  const res = L.start({ balance: data.balance, arenaData: arena });
  if (res.error) { live.state = `cannot start: ${res.error}`; liveText(); }
};

ui.leave.onclick = liveStop;

runOffline();
