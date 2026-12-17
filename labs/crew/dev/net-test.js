// STEEL MEN: Crew - checks of the network layer (block C7, phases A + B), no rendering:
//   offline: packet primitives, command / snapshot codec (encode -> decode = same within quantisation), garbage
//   packets, event resend / acknowledgement, a 1 v 1 match host + client over the in-memory LoopbackHub with loss,
//   delay and jitter (RTT, B/s, lost commands, events delivered exactly once, AI takeover on silence / leave,
//   determinism), a 1 v 3 match with bots, team sizes up to 4 v 4, a 2 v 2 match with bots and the phase B client
//   stack (NetMirror: own mech predicted, prediction error at the snapshot tick, host restart), and a scan of the
//   headless modules for forbidden APIs; [C7d] link failures: a cut after the start (client message + countdown, host
//   message, recovery, give-up), a match path that never comes up, a one-way link, the lobby's fast-path probe;
//   live: two tabs over BroadcastChannel (or ?net=p2p) - lobby with a room code, then a scripted 1 v 1.
//   [C26] Defense: lobby setup / start payload / game list entry, the Defense snapshot section (monsters, waves, building,
//   respawn, monster stats; size for 40 monsters), a loopback game host + 2 clients + 1 bot with loss (snapshots = host
//   at the same tick, NetMirror, a leaving client becomes a bot) and its determinism.
// Open dev/net-test.html through the local server (two tabs side by side for the live test).
import { HostSession, ClientSession, createInterpState, Lobby, createTransport, LoopbackHub, planMatch,
  readStartPayload, startPayload, dataFingerprint, matchFromStart, CONTROL } from '../src/net/index.js';
import { NetMirror } from '../src/net/NetMirror.js';
import { MONSTER_STATE } from '../src/sim/monsters.js';   // [C107] hunter codec (leap state)
import { ClientPredictor } from '../src/net/ClientPredictor.js';
import { cleanNetLoadout, acceptLoadout, loadoutBalance, startBalance, netMechId, ffaPlayerRange, maxTeamSize,
  arenaChoiceLimits, soloMaxEnemies, cleanNetPilot, acceptPilot, showsDifficulty } from '../src/net/matchSetup.js';   // [C29a] limits of a map choice, [C16] pilots, [C45]
import { jsonLength } from '../src/net/security.js';      // [C16] payload size
import { PILOT_LIMITS } from '../src/config/pilots.js';
import { RESULT, modeLimits, modeArenas, arenaChoiceIds, pickArena, RANDOM_ARENA } from '../src/sim/match.js';
import { zoneCount } from '../src/sim/spawnZones.js';   // [C27]
import { loadDistrict7 } from './district7-fixture.js'; // [C27] data/arenas/district7.json or the proposal's fixture
import { parseGameEntry, gameContent, validDirectoryCode } from '../src/net/LobbyDirectory.js';
import { loadLoadoutData } from '../src/loadout/data.js';
import { PacketWriter, PacketReader, angleToI16, i16ToAngle } from '../src/net/packet.js';
import { CommandHistory, EventHistory, createCommandPacket, createSnapshot, decodeCommands, decodeSnapshot,
  encodeCommands, createPacketWriter, encodeProbe, isProbePacket, PACKET, createNetCommand } from '../src/net/protocol.js';
import { encodeSnapshot } from '../src/net/protocol.js';   // [C123] Steelfront codec
import { hitStructure, mirrorSteelfront } from '../src/sim/steelfront.js';   // [C123]
import { mirrorShop } from '../src/sim/steelfrontShop.js';   // [C126] assembly on the network
import { JUNGLE_KIND, placeMonster, mirrorJungle } from '../src/sim/steelfrontJungle.js';   // [C125] jungle on the network
import { damageMonster } from '../src/sim/monsters.js';                                     // [C125] a boss kill
import { shopDue } from '../src/net/protocol.js';             // [C126 round 3] loadout window / period
import { STEELFRONT_NET } from '../src/config/steelfront.js';
import { voteRules, voteResult, withFactions, VOTE_PHASE } from '../src/net/steelfrontVote.js';   // [C128] faction vote
const NET_FIT_TIME_SCALE = STEELFRONT_NET.fitTimeScale;       // [C126 round 3] mounting time steps on the wire
import { damageVehicle, mirrorVehicles } from '../src/sim/vehicles.js';     // [C124] wave units on the network
import { copyCommand, quantizeCommand, crystalsDue, CRYSTAL_SNAP_SECONDS, statsDue } from '../src/net/protocol.js';           // [C74], [C78]
import { ArenaSim } from '../src/sim/ArenaSim.js';                                            // [C74] client mirror sim
import { mirrorCrystals, dropCrystal } from '../src/sim/crystals.js';               // [C74]
import { mirrorStructures, BUILD_OP, WORK } from '../src/sim/structures.js';                  // [C74]
import { mirrorUpgrades, upgradeLevel } from '../src/sim/upgrades.js';                         // [C78]
import { pilotOf, upgradeCooling, upgradeShotHeat } from '../src/sim/pilot.js';                               // [C78]
import { LinkProbe } from '../src/net/LinkProbe.js';
import { ClientLinkWatch, LINK, LINK_TEXT, hostLinkNotices } from '../src/net/LinkWatch.js';
import { NET_SESSION, NET_DEBUG, NET_QUANT, NET_LOBBY, NET_PREDICT, NET_LINK, NET_LIMITS } from '../src/config/net.js';
import { createBrain } from '../src/ai/MechBrain.js';
import { Rng } from '../src/sim/Rng.js';
import { angleDiff, yawOf } from '../src/sim/math.js';
import { EV } from '../src/sim/events.js';
import { RZONE, STATUS_STEPS } from '../src/sim/monsterSig.js';   // [C113] zone kinds of the FX part, status steps
import { portalCount, huntWaveType, huntScale, huntLeapScale } from '../src/sim/defense.js';   // [C24] portals open at wave 1, [C115]
import { mirrorDefenseLift } from '../src/sim/defenseLift.js';   // [C75] lift of the defenders' bunker
import { clearCommand } from '../src/sim/mech.js';
import { ARENA_SIM, MECH_SHAPE, TARGET_SHAPES, ARENA_AI, ARENA_RULES, ARENA_SPAWN } from '../src/config.js';

const rules = { sim: ARENA_SIM, mech: MECH_SHAPE, targets: TARGET_SHAPES, ai: ARENA_AI };
const HZ = ARENA_SIM.hz;
const HEADLESS_FILES = ['steelfrontVote.js',   // [C128]
  'HostSession.js', 'ClientSession.js', 'protocol.js', 'packet.js', 'matchSetup.js', 'security.js',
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
// [C54] magazine refill: both triggers held over [holdFrom, holdTo), then idle (the refill runs) until ticks
const REFILL_TEST = Object.freeze({ ticks: 240, holdFrom: 10, holdTo: 25 });
const C107_LEAP_STATE = MONSTER_STATE.LEAP;   // [C107] the hunter codec check: a monster faked into a leap
const C107_NET_Y = 4.37;                       // m above the ground (i16 x monsterPosScale)
const C107_NET_TIMER = 0.5;                    // s left of its leap
const C109_NET_DOWNED = 1.234;                 // [C109] s the faked knock-down has lasted (u16 x timeScale)
const C109_NET_SHARE = 0.5;                    // ... share of the release damage dealt (u8 x pinProgressSteps)
const C109_PRED_TICKS = 30;                    // predictor ticks of the downed body check
const C109_TWIST_TRY = 1;                      // rad the aim command tries off the legs (limit pin.twist)
// [C60] service: the service button held over [pressFrom, pressTo) while the mech pushes forward and fires, until ticks
const SERVICE_TEST = Object.freeze({ ticks: 150, pressFrom: 10, pressTo: 14 });
// [C74] Defense bandwidth with the build part: crystals lying in a fight (worst case), the limit (coordinator: ~11 KB/s)
const DEF_BAND = Object.freeze({ crystals: 40, totalKB: 11 });
// [C78] protocol v18: one mech's Defense round stats (u16 kills, u8 boss kills, u32 damage, f32 xp, f32 credits, u16 deaths,
// u16 melee kills)
const DEF_STATS_BYTES = 19;
// [C74] building over the wire: c1's mech at (0, 80) facing -Z builds a wall 8 m ahead (fire held: no shot), builds a
// second one and walks off (interrupt + refund), walks into the first one (collision), demolishes it; snapshots reach
// the client LAG ticks late (the predictor replays), the decoded build part goes into a mirror simulation
const BUILD_TEST = Object.freeze({ ticks: 220, lag: 3, at: { x: 0, z: 80 }, wall1: { x: 0, z: 72 }, wall2: { x: 6, z: 72 },
  posTolCm: 2, build1: 6, build1Off: 8, fireTicks: 50, build2: 90, build2Off: 92, move: 100, stop: 140, demolish: 185, demolishOff: 187 });
// demolish only once the mech stands still: pressed against the wall it keeps its leg speed (collision does not brake it),
// so a wall removed at once lets it go on on the host one round trip before the client sees the removal (not predicted)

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

const data = { balance: null, duel: null, catalog: null, startLoadout: null, defense: null, defArena: null, defBalance: null,
  d7: null, progression: null };   // [C27] District 7 (spawn zones), [C16] cleaned data/progression.json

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
    // [C108] v24: shield raise per mount (u8)
    for (let k = 0; k < m.armShieldHp.length; k++) if (!near(m.shieldUp[k], d.shieldUp[k], 0.5 / NET_QUANT.shieldRaiseSteps + 1e-9)) errs.push(`mech ${i} shield raise ${k}`);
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
    if (s.partsLost !== q.partsLost) errs.push(`mech ${i} C33 partsLost ${q.partsLost} vs ${s.partsLost}`);   // protocol v10
  }
  if (snap.winnerTeam !== sim.winnerTeam) errs.push(`winner team ${snap.winnerTeam} vs ${sim.winnerTeam}`);
  // protocol v4 / v5: the recipient's own weapon timers (and arm raise) bit-exact (its prediction fires on the host's ticks)
  const own = snap.yourMech >= 0 ? sim.mechs[snap.yourMech] : null, ot = snap.ownTimers;
  if (!own) { if (ot.count !== 0) errs.push('own timers for a spectator'); }
  else if (ot.count !== own.arms.length || ot.heat !== own.heat || ot.energy[0] !== own.energy.shield
    || ot.energy[1] !== own.energy.weapons || ot.energy[2] !== own.energy.move
    || own.arms.some((a, k) => a.cooldown !== ot.cooldown[k] || a.reloadTimer !== ot.reloadTimer[k]
      || a.raise !== ot.raise[k] || a.raiseIdle !== ot.raiseIdle[k] || a.swingTimer !== ot.swingTimer[k]
      || a.refillWait !== ot.refillWait[k] || a.refillTimer !== ot.refillTimer[k])) errs.push('own weapon timers not exact');   // v13: C54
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

/**
 * [C108] protocol v24: the command flag shieldBash travels (bit 9), the shield raise of every mount travels in the
 * snapshot (u8) and NetMirror gives the mirrored mech shieldUp / shieldRaise (others' looks, the own HUD)
 */
function testShieldCodec() {
  // [C109] the version moved on to 25 (knock-down): v24's fields stay
  check(NET_QUANT.version >= 24 && NET_QUANT.commandFlags.indexOf('shieldBash') === 9 && NET_QUANT.commandFlags.length <= 16,
    'C108: protocol v24+, command flag shieldBash = bit 9 (u16 flags)', `v${NET_QUANT.version}, ${NET_QUANT.commandFlags.length} flags`);
  const c = createNetCommand();
  clearCommand(c);
  c.shieldBash = true;
  const q = copyCommand(c, createNetCommand());
  check(q.shieldBash === true && copyCommand({ ...c, shieldBash: 'yes' }, createNetCommand()).shieldBash === false,
    'C108: copyCommand carries shieldBash (true only for true)');
  const host = makeHost({ lobby: lobbyOf([1, 1], { 5: 'c1' }), hostId: 'h' });
  for (let i = 0; i < 3; i++) host.update(host.dt);
  const m0 = host.sim.mechs[0], m1 = host.sim.mechs[1];
  const set = [0.37, 1, 0, 0.5];
  m0.shieldUp[0] = set[0]; m0.shieldUp[1] = set[1]; m1.shieldUp[0] = set[2]; m1.shieldUp[1] = set[3];
  const v = host.encodeFor('c1') ?? (host.update(host.dt), host.encodeFor('c1'));
  m0.shieldUp[0] = set[0]; m0.shieldUp[1] = set[1]; m1.shieldUp[0] = set[2]; m1.shieldUp[1] = set[3];   // (a step may lower them)
  const snap = createSnapshot();
  const r = new PacketReader();
  const ok = !!v && r.attach(v.slice().buffer) && decodeSnapshot(r, snap);
  const tol = 0.5 / NET_QUANT.shieldRaiseSteps + 1e-9;
  const errs = [];
  if (!ok) errs.push('decode');
  else {
    for (let i = 0; i < 2; i++) for (let k = 0; k < 2; k++) {
      const want = host.sim.mechs[i].shieldUp[k];
      if (!near(snap.mechs[i].shieldUp[k], want, tol)) errs.push(`mech ${i} mount ${k}: ${snap.mechs[i].shieldUp[k]} vs ${want}`);
    }
  }
  check(errs.length === 0, 'C108: shield raise per mount round trips (u8)', errs.join(', ') || `${v?.byteLength} B`);
  host.dispose();
  // the mirror over a loopback match: mech 0 (a bot without a raisable shield: stepShieldRaise leaves its values alone)
  // shows a raised mount 1 on the host every frame; the client's mirror copies it and sets shieldRaise = the highest
  let mirrorOk = false, why = '';
  try {
    const t = teamMatch({ seconds: 1, seed: 'shield-mirror',
      onFrame: (h) => { const hm = h.sim.mechs[0]; hm.shieldUp[0] = 0.25; hm.shieldUp[1] = 1; } });
    const mv = t.mirror.sim.mechs[0];
    mirrorOk = near(mv.shieldUp[0], 0.25, tol) && near(mv.shieldUp[1], 1, tol) && near(mv.shieldRaise, 1, tol);
    why = `mirror mech 0: ${mv.shieldUp[0].toFixed(3)} / ${mv.shieldUp[1].toFixed(3)}, raise ${mv.shieldRaise.toFixed(3)}`;
    t.client.dispose(); t.host.dispose();
  } catch (e) { why = String(e?.message ?? e); }
  check(mirrorOk, 'C108: NetMirror takes the shield raise (shieldUp per mount, shieldRaise = the highest)', why);
}

/**
 * [C144] protocol v40: the area shield's pool, max and radius travel as mech extras (the client draws the dome,
 * src/view/ShieldFieldView.js). Test bots have no abilities (stepAbilities skips them), so values set on the host stay.
 */
function testAreaShieldNet() {
  const keys = NET_QUANT.mechExtraFields.map((f) => f.key);
  check(NET_QUANT.version >= 40 && ['areaShield', 'areaShieldMax', 'areaShieldRadius'].every((k) => keys.includes(k))
    && NET_SESSION.maxExtras === keys.length,
    'C144: protocol v40+, extras carry areaShield / areaShieldMax / areaShieldRadius', `v${NET_QUANT.version}, ${keys.length} extras`);
  const want = { areaShield: 123.4, areaShieldMax: 250, areaShieldRadius: 14.25 };
  const setOn = (m) => { m.areaShield = want.areaShield; m.areaShieldMax = want.areaShieldMax; m.areaShieldRadius = want.areaShieldRadius; };
  const host = makeHost({ lobby: lobbyOf([1, 1], { 5: 'c1' }), hostId: 'h' });
  for (let i = 0; i < 3; i++) host.update(host.dt);
  setOn(host.sim.mechs[0]);
  const v = host.encodeFor('c1') ?? (host.update(host.dt), setOn(host.sim.mechs[0]), host.encodeFor('c1'));
  const snap = createSnapshot();
  const r = new PacketReader();
  const errs = [];
  if (!(v && r.attach(v.slice().buffer) && decodeSnapshot(r, snap))) errs.push('decode');
  else {
    const sm = snap.mechs[0];
    for (const k of Object.keys(want)) {
      const i = keys.indexOf(k);
      const tol = 0.5 / NET_QUANT.mechExtraFields[i].scale + 1e-9;
      if (!near(sm.extras[i], want[k], tol)) errs.push(`${k}: ${sm.extras[i]} vs ${want[k]}`);
    }
  }
  check(errs.length === 0, 'C144: area shield pool / max / radius round trip (snapshot extras)', errs.join(', ') || `${v?.byteLength} B`);
  host.dispose();
  // the mirror over a loopback match copies them into its mech (no stepping on the client)
  let mirrorOk = false, why = '';
  try {
    const t = teamMatch({ seconds: 1, seed: 'area-mirror', onFrame: (h) => setOn(h.sim.mechs[0]) });
    const mv = t.mirror.sim.mechs[0];
    mirrorOk = near(mv.areaShield, want.areaShield, 0.06) && near(mv.areaShieldMax, want.areaShieldMax, 0.06)
      && near(mv.areaShieldRadius, want.areaShieldRadius, 0.006);
    why = `mirror mech 0: ${mv.areaShield} / ${mv.areaShieldMax}, radius ${mv.areaShieldRadius}`;
    t.client.dispose(); t.host.dispose();
  } catch (e) { why = String(e?.message ?? e); }
  check(mirrorOk, 'C144: NetMirror takes the area shield (pool, max, radius) for the dome', why);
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
  // [C33] protocol v10: partsLost of every mech travels exactly (set by hand: a short fight may lose no part)
  const lostBefore = host.sim.mechs.map((m) => m.stats.partsLost);
  host.sim.mechs.forEach((m, i) => { m.stats.partsLost = 3 + i; });
  const vl = host.encodeFor('c1');
  const lostOk = r.attach(vl.slice().buffer) && decodeSnapshot(r, snap) && host.sim.mechs.every((m, i) => snap.mechs[i].stats.partsLost === 3 + i);
  host.sim.mechs.forEach((m, i) => { m.stats.partsLost = lostBefore[i]; });
  check(lostOk, 'C33 (protocol v10): per-mech partsLost in the snapshot', host.sim.mechs.map((m, i) => snap.mechs[i]?.stats.partsLost).join(','));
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
  // [C67] bots even the teams out: 1 v 3 with bots = 3 v 3 (slots 1 host, 2, 3 bots | 5 bot, 6 c1, 7 bot) - c1 is mech 4
  check(host.sim.mechs.length === 6 && client.latest?.mechCount === 6 && client.latest.yourMech === 4,
    '1 v 3 with bots (evened to 3 v 3): client owns mech 4, sees 6 mechs', `controls ${host.controls.join(',')}`);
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
  jitterMs = NET_DEBUG.testJitterMs, arena = data.duel, onHost = null, onFrame = null, arenaId = null }) {   // [C27] arena, hooks; [C29a] arenaId
  const hub = new LoopbackHub({ drop, latencyMs, jitterMs, seed });
  const hostCh = hub.join('host'), cCh = hub.join('c1');
  const lobby = lobbyOf([2, 2], { 1: 'host', 5: 'c1' });   // order 1, 2, 5, 6 -> c1 = mech 2, bots 1 and 3
  const plan = planMatch(data.balance, arena, lobby, 'host', arenaId ? { arena: arenaId } : {});
  if (!plan.ok) throw new Error(plan.error);
  const start = readStartPayload(JSON.parse(JSON.stringify(startPayload({ seed, lobby, plan,
    dataHash: dataFingerprint(data.balance, arena), hostId: 'host' }))));
  let host = null;
  host = new HostSession({ balance: data.balance, arena, match: plan.match, rules: ARENA_RULES, createBrain,
    seed: start.seed, mechs: start.mechs, channel: hostCh, selfId: 'host',
    localCommand: (cmd, tick, i) => pilot(cmd, tick, host.sim.mechs[i], host.sim.mechs[2], 0.3) });
  onHost?.(host);
  const me = start.mechs.find((m) => m.peerId === 'c1').mech;
  const match = matchFromStart(data.balance, start);
  const mirror = new NetMirror({ balance: data.balance, arena, match, rules: ARENA_RULES, me, seed: start.seed });   // [C45]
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
    onFrame?.(host, client, mirror);
  }
  return { hub, host, client, mirror, me, plan, start, mirrorEvents, match };
}

// ------------------------------------------------------------------ [C27] spawn zones over the network

const ZONE_NET = Object.freeze({ seconds: 4, roundFrames: 120, recordTicks: 150, posEps: 0.006, gapM: 6 });

/** [C27] Lobby limits of an arena with spawn zones (zones x maxPerZone, mode limits, slots); arenas without zones unchanged */
function testZoneLimits() {
  const zones = zoneCount(data.d7);
  const ffa = ffaPlayerRange(data.balance, 'ffa', data.d7);
  const ffaMax = Math.min(modeLimits(data.balance, 'ffa').maxMechs, zones * ARENA_SPAWN.maxPerZone, NET_LOBBY.slots);
  const team = maxTeamSize(data.balance, 'duel', data.d7);
  const teamMax = Math.min(data.balance.modes.duel.maxTeamSize, ARENA_SPAWN.maxPerZone, NET_LOBBY.teamSlots);
  const duelTeam = maxTeamSize(data.balance, 'duel', data.duel);
  const duelSpawns = Math.min(data.duel.teamSpawns[0].length, data.duel.teamSpawns[1].length);
  check(zones > 0 && ffa?.max === ffaMax && team === teamMax
    && duelTeam === Math.min(data.balance.modes.duel.maxTeamSize, duelSpawns, NET_LOBBY.teamSlots),
  'C27: lobby limits of a zone arena (FFA = zones x maxPerZone, team = maxPerZone, capped by mode / slots), duel arena unchanged',
  `${zones} zones, FFA max ${ffa?.max}, team max ${team}, duel arena team max ${duelTeam}`);
}

/**
 * [C27] 2 v 2 on District 7 over the loopback hub: the client's first snapshot of each round = the host's state at that
 * tick, the client's mirror shows every mech where the host has it, and a new round starts at other zone points.
 */
function testZoneMatch() {
  const hostAt = new Map();   // `${round}:${tick}` -> [x0, z0, x1, z1, ...] of the host's mechs (first ticks of a round)
  const firstSnap = new Map();   // round -> { tick, pos }
  const record = (host) => {
    const sim = host.sim;
    if (sim.tick <= ZONE_NET.recordTicks) hostAt.set(`${host.round}:${sim.tick}`, sim.mechs.flatMap((x) => [x.x, x.z]));
  };
  const onHost = (host) => {
    const sim = host.sim;
    const step = sim.step.bind(sim);
    sim.step = (cmd) => { step(cmd); record(host); };   // test hook: the host's positions per tick
    record(host);   // tick 0 = the zone starts
  };
  const onFrame = (host, client) => {
    const s = client.latest;
    if (s && !firstSnap.has(client.round)) {
      const pos = [];
      for (let i = 0; i < s.mechCount; i++) pos.push(s.mechs[i].x, s.mechs[i].z);
      firstSnap.set(client.round, { tick: s.tick, pos });
    }
  };
  const m = teamMatch({ seconds: ZONE_NET.seconds, seed: 'zones', arena: data.d7, onHost, onFrame });
  const sameAsHost = (round) => {
    const f = firstSnap.get(round);
    const h = f ? hostAt.get(`${round}:${f.tick}`) : null;
    return !!h && h.length === f.pos.length && h.every((v, i) => Math.abs(v - f.pos[i]) <= ZONE_NET.posEps);
  };
  const mirrorGap = () => {
    let gap = 0;
    for (let i = 0; i < m.host.sim.mechs.length; i++) {
      const a = m.host.sim.mechs[i], b = m.mirror.sim.mechs[i];
      gap = Math.max(gap, Math.hypot(a.x - b.x, a.z - b.z));
    }
    return gap;
  };
  const r1 = m.host.round;
  const spawns1 = m.host.sim.mechs.map((x) => `${x.spawn.x.toFixed(3)},${x.spawn.z.toFixed(3)}`).join(' ');
  const zones1 = Array.from(m.host.sim.spawnRoll.zone).join(',');
  const gap1 = mirrorGap();
  check(!!m.host.sim.spawnRoll && sameAsHost(r1) && gap1 <= ZONE_NET.gapM,
    'C27: zone arena 2 v 2 - the client\'s first snapshot = the host at that tick, the mirror shows the host\'s positions',
    `first snapshot tick ${firstSnap.get(r1)?.tick}, largest mirror gap ${gap1.toFixed(2)} m, zones ${zones1}`);
  // new round: other zone points on the host, the client follows
  m.host.restart('zones-2');
  record(m.host);
  const spawns2 = m.host.sim.mechs.map((x) => `${x.spawn.x.toFixed(3)},${x.spawn.z.toFixed(3)}`).join(' ');
  const frame = NET_DEBUG.testFrameMs, dt = frame / 1000;
  for (let f = 0; f < ZONE_NET.roundFrames; f++) {
    m.hub.advance(frame); m.host.update(dt); m.client.update(dt); m.mirror.update(m.client, dt);
    onFrame(m.host, m.client);
  }
  const r2 = m.host.round;
  const gap2 = mirrorGap();
  check(spawns2 !== spawns1 && m.client.round === r2 && sameAsHost(r2) && gap2 <= ZONE_NET.gapM,
    'C27: host restart - new zone points, the client\'s first snapshot = the host, the mirror follows',
    `zones ${Array.from(m.host.sim.spawnRoll.zone).join(',')}, first snapshot tick ${firstSnap.get(r2)?.tick}, largest mirror gap ${gap2.toFixed(2)} m`);
  m.client.dispose(); m.host.dispose();
}

// ------------------------------------------------------------------ [C45] round seed to the clients (protocol v12)

/** Spawn points of every mech of a simulation (text, for comparing host and mirror) */
const spawnsOf = (sim) => sim.mechs.map((x) => `${x.spawn.x.toFixed(3)},${x.spawn.z.toFixed(3)},${x.spawn.yaw.toFixed(3)}`).join(' ');

/**
 * [C45] The client's mirror rolls the spawn zones with the host's seed of the round - at start (the start payload's seed)
 * and after a host restart (the seed in the snapshot header): its spawns = the host's, and the round's first snapshot
 * does not move the own mech (no snap of the prediction). Before C45 the mirror rolled with seed 0.
 */
function testRoundSeed() {
  const seen = { round: -1, snaps: 0, rec: 0 };
  const jumped = new Map();   // round -> the round's first snapshot snapped the own mech (true = moved it)
  const onFrame = (host, client, mirror) => {
    const st = mirror.predictor.stats;
    const firstEver = seen.rec === 0 && st.reconciles > 0;            // round 1: the first snapshot at all
    const newRound = seen.round >= 0 && mirror.round !== seen.round;  // later round: reset + its first snapshot in one update
    if ((firstEver || newRound) && !jumped.has(mirror.round)) jumped.set(mirror.round, st.snaps > seen.snaps);
    seen.round = mirror.round; seen.snaps = st.snaps; seen.rec = st.reconciles;
  };
  const m = teamMatch({ seconds: ZONE_NET.seconds, seed: 'c45-seed', arena: data.d7, onFrame });
  const r = new PacketReader(), snap = createSnapshot();
  const wireSeed = () => (r.attach(m.host.encodeFor('c1').slice().buffer) && decodeSnapshot(r, snap) ? snap.roundSeed : -1);
  const r1 = m.host.round;
  const spawns1 = spawnsOf(m.host.sim);
  const seed1 = wireSeed();
  check(seed1 === m.host.roundSeed && m.client.roundSeed === m.host.roundSeed && m.mirror.seed === m.host.roundSeed
    && spawnsOf(m.mirror.sim) === spawns1 && jumped.get(r1) === false,
  'C45: start - the snapshot carries the round seed, the mirror rolls the host\'s spawn zones, the first snapshot does not move the own mech',
  `seed ${seed1} (host ${m.host.roundSeed}, mirror ${m.mirror.seed}), first snapshot snapped ${jumped.get(r1)}`);
  // [C45 review] a mirror built with another seed than the round's: the safety reset rolls the host's spawns and reports
  // it like a new round (update() true once: the arena resets its view / HUD / controller)
  const dt0 = NET_DEBUG.testFrameMs / 1000;
  const wrong = new NetMirror({ balance: data.balance, arena: data.d7, match: m.match, rules: ARENA_RULES, me: m.me,
    seed: 'c45-not-the-round-seed' });
  const wrongSpawns = spawnsOf(wrong.sim);
  const firstUpdate = wrong.update(m.client, dt0);
  const secondUpdate = wrong.update(m.client, dt0);
  check(wrongSpawns !== spawns1 && firstUpdate === true && secondUpdate === false && wrong.seed === m.host.roundSeed
    && spawnsOf(wrong.sim) === spawns1,
  'C45: a mirror with a wrong start seed resets to the round seed (host spawns) and reports it as a new round once',
  `update ${firstUpdate} then ${secondUpdate}, seed ${wrong.seed}`);
  // new round: the host's next seed reaches the client in the snapshots
  m.host.restart('c45-seed-2');
  const frame = NET_DEBUG.testFrameMs, dt = frame / 1000;
  for (let f = 0; f < ZONE_NET.roundFrames; f++) {
    m.hub.advance(frame); m.host.update(dt); m.client.update(dt); m.mirror.update(m.client, dt);
    onFrame(m.host, m.client, m.mirror);
  }
  const r2 = m.host.round;
  const spawns2 = spawnsOf(m.host.sim);
  const seed2 = wireSeed();
  check(m.client.round === r2 && seed2 === m.host.roundSeed && seed2 !== seed1 && m.mirror.seed === seed2
    && spawns2 !== spawns1 && spawnsOf(m.mirror.sim) === spawns2 && jumped.get(r2) === false,
  'C45: host restart - the new round seed reaches the client, the mirror resets with it (same spawns), no snap at the first snapshot',
  `seed ${seed2} (mirror ${m.mirror.seed}), first snapshot snapped ${jumped.get(r2)}`);
  m.client.dispose(); m.host.dispose();
}

/** [C45] Clients see the difficulty in the lobby only with bots or in co-op (Defense: it sets the monsters) */
function testDifficultyRow() {
  const cases = [
    [{ format: 'ffa', bots: false }, false], [{ format: 'ffa', bots: true }, true],
    [{ format: 'teams', bots: false }, false], [{ format: 'teams', bots: true }, true],
    [{ format: 'coop', bots: false }, true], [{ format: 'coop', bots: true }, true],
  ];
  const bad = cases.filter(([st, want]) => showsDifficulty(st) !== want).map(([st]) => `${st.format}/${st.bots}`);
  check(bad.length === 0, 'C45: lobby difficulty row for clients - hidden without bots (FFA / teams), always in Defense', bad.join(', '));
}

/**
 * [C45] A client back from a match before the host: waitingForHost while the host's state still says "started" (also
 * over its periodic republish), cleared by the host's reopen; back after the host reopened = no wait.
 */
async function testLobbyAfterMatch() {
  const hub = new LoopbackHub({ latencyMs: FFA_TEST.lobbyLatencyMs, seed: 'after-match' });
  const pump = setInterval(() => hub.advance(FFA_TEST.pumpMs), FFA_TEST.pumpMs);
  const lobbies = [];
  const label = 'C45: a client back from a match waits for the host (no stale "match running" lobby) until the host reopens it';
  try {
    const host = await Lobby.host(hub.transport('host'), { name: 'Host', mode: 'duel', format: 'teams', sizes: [1, 1], bots: true });
    lobbies.push(host);
    const c1 = await Lobby.join(hub.transport('c1'), host.code, { name: 'C1' });
    lobbies.push(c1);
    c1.setReady(true);
    const seated = await waitFor(() => c1.mySlot > 0 && host.state.slots.filter((s) => s.peerId).length === 2
      && host.state.slots.every((s) => !s.peerId || (s.ready && s.linked)), FFA_TEST.lobbyWaitMs);
    const got = new Promise((resolve) => { const off = c1.on('start', (pl) => { off(); resolve(pl); }); });
    const res = seated ? host.start({ balance: data.balance, arenaData: data.duel, seed: 'c45-lobby' }) : { error: 'not seated' };
    const payload = res.error ? null : await Promise.race([got, sleep(FFA_TEST.lobbyWaitMs).then(() => null)]);
    const started = !!payload && await waitFor(() => c1.state?.started === true, FFA_TEST.lobbyWaitMs);
    // the client leaves the match first: the host is still in it
    c1.backFromMatch();
    const waits = c1.waitingForHost === true;
    await sleep(NET_LOBBY.publishMs + FFA_TEST.pollMs * 4);   // the host republishes "started": still waiting
    const stillWaits = c1.waitingForHost === true && c1.state?.started === true;
    host.reopen();   // the host's match is over (NetScreen: its driver is gone)
    const reopened = await waitFor(() => c1.waitingForHost === false && c1.state?.started === false, FFA_TEST.lobbyWaitMs);
    c1.backFromMatch();   // back again after the host reopened: nothing to wait for
    const noWait = c1.waitingForHost === false;
    host.backFromMatch();   // the host never waits
    check(started && waits && stillWaits && reopened && noWait && host.waitingForHost === false, label,
      res.error ?? `started ${started}, waits ${waits}, over republish ${stillWaits}, reopened ${reopened}, no wait after ${noWait}`);
  } catch (err) {
    check(false, label, String(err?.message ?? err));
  } finally {
    clearInterval(pump);
    for (const l of lobbies) l.dispose();
  }
}

// ------------------------------------------------------------------ [C128] Steelfront faction vote

const VOTE_TEST = Object.freeze({ seconds: 6, resultSeconds: 0.3, seed: 'c128-vote', staleRound: 99 });

/**
 * [C128] The faction vote through the lobby (loopback): host (team A) + c1 (team A) + c2 (team B). The vote opens for all, a
 * client sees only its own team's votes, a vote of an old round is ignored, c2's vote reaches the host and goes away when c2
 * leaves (its slot is a bot), the last vote ends the vote at once, the result = voteResult of the same input and seed, it
 * reaches the client, 'voteDone' follows the result screen, and the start carries the factions (same fingerprint on the client).
 */
async function testSteelfrontVote() {
  const label = 'C128: faction vote through the lobby';
  check(NET_QUANT.version >= 36, 'C128: protocol v36+ (lobby vote messages, start.factions)', `v${NET_QUANT.version}`);
  if (!data.catalog || !data.steelfrontMap) { check(false, `${label} (catalog / steelfront1)`); return; }
  const hub = new LoopbackHub({ latencyMs: FFA_TEST.lobbyLatencyMs, seed: 'c128' });
  const pump = setInterval(() => hub.advance(FFA_TEST.pumpMs), FFA_TEST.pumpMs);
  const lobbies = [];
  const W = FFA_TEST.lobbyWaitMs;
  try {
    const B = { ...data.balance, steelfront: data.steelfront };
    const rules = { ...voteRules(data.steelfront), seconds: VOTE_TEST.seconds, resultSeconds: VOTE_TEST.resultSeconds };
    const host = await Lobby.host(hub.transport('host'), { name: 'Host', mode: 'steelfront', format: 'teams', sizes: [4, 4], bots: true });
    lobbies.push(host);
    const c1 = await Lobby.join(hub.transport('c1'), host.code, { name: 'C1' });
    lobbies.push(c1);
    const c2 = await Lobby.join(hub.transport('c2'), host.code, { name: 'C2' });
    lobbies.push(c2);
    c1.setReady(true); c2.setReady(true);
    await waitFor(() => c2.mySlot > 0 && c1.mySlot > 0, W);
    host.assignSlot(c2.selfId, NET_LOBBY.teamSlots + 1);   // c2 to team B
    const seated = await waitFor(() => c2.mySlot === NET_LOBBY.teamSlots + 1 && c1.mySlot > 0 && c1.mySlot <= NET_LOBBY.teamSlots
      && host.state.slots.every((s) => !s.peerId || (s.ready && s.linked)), W);
    check(seated, 'C128: lobby 4 v 4 seated (host + c1 team A, c2 team B)');
    if (!seated) return;
    check(!!host.startVote({ rules, seed: VOTE_TEST.seed }).ok, 'C128: the host opens the vote (Steelfront, everybody ready)');
    const opened = await waitFor(() => c1.state?.vote?.phase === VOTE_PHASE.VOTE && c2.state?.vote?.phase === VOTE_PHASE.VOTE, W);
    check(opened && c1.voteView()?.factions.join() === rules.factions.join(), 'C128: the vote reaches every client (candidates from the data)');
    check(!host.assignSlot(c1.selfId, 3) && (host.setOptions({ sizes: [1, 1] }), host.state.sizes.join() === '4,4'),
      'C128: slots and options are locked while the vote runs');
    // a vote of an old round is ignored
    c1.channel.send('hello', { v: NET_QUANT.version, name: 'C1', vote: { round: VOTE_TEST.staleRound, faction: rules.factions[3] } }, host.selfId);
    c2.vote(rules.factions[2]);
    const c2In = await waitFor(() => host.votes.get(c2.selfId) === rules.factions[2], W);
    await sleep(FFA_TEST.lobbyLatencyMs * 4);
    check(c2In && !host.votes.has(c1.selfId), 'C128: a client\'s vote reaches the host; a vote of another round is ignored');
    const c2Sees = await waitFor(() => c2.voteView()?.myVote === rules.factions[2], W);
    const c1Team = c1.state.vote.team ?? [];
    const c2Team = c2.state.vote.team ?? [];
    check(c2Sees && c1Team.every((e) => e.slot <= NET_LOBBY.teamSlots) && c2Team.every((e) => e.slot > NET_LOBBY.teamSlots)
      && !c1Team.some((e) => e.faction === rules.factions[2]),
      'C128: each client sees only its own team\'s votes (c2\'s vote is not in team A\'s state)', JSON.stringify({ c1Team, c2Team }));
    // c2 leaves during the vote: its vote goes, its slot is a bot at the count
    c2.dispose();
    lobbies.splice(lobbies.indexOf(c2), 1);
    const gone = await waitFor(() => !host.votes.has(c2.selfId) && !host.state.slots.some((s) => s.peerId === c2.selfId), W);
    check(gone, 'C128: a player who leaves during the vote loses its vote (slot free = bot)');
    const done = new Promise((resolve) => { const off = host.on('voteDone', (r) => { off(); resolve(r); }); });
    host.vote(rules.factions[1]);
    const early = performance.now();
    c1.vote(rules.factions[0]);
    const result = await waitFor(() => host.state.vote?.phase === VOTE_PHASE.RESULT, W);
    check(result && performance.now() - early < VOTE_TEST.seconds * 1000 / 2, 'C128: the last human vote ends the vote at once');
    const want = voteResult([{ votes: [rules.factions[1], rules.factions[0]], bots: 2 }, { votes: [], bots: 4 }], rules, VOTE_TEST.seed);
    const got = host.state.vote?.result?.factions ?? [];
    check(got.join() === want.factions.join() && host.voteFull?.teams[1].votes.length === 4,
      'C128: the result = voteResult(humans in slot order, bots in the free slots, the match seed)', `${got} vs ${want.factions}`);
    const c1Result = await waitFor(() => c1.state?.vote?.result?.factions?.join() === got.join(), W);
    check(c1Result && Array.isArray(c1.voteView()?.counts), 'C128: the result reaches the client (+ its team\'s counts)');
    // [C128 round 3] the host's Start button reads voteOutcome (start inside the click); clients have none
    check(host.voteOutcome()?.factions.join() === got.join() && host.voteOutcome()?.seed === VOTE_TEST.seed && c1.voteOutcome() === null,
      'C128: the host has the result to start with in its click (voteOutcome); a client has none');
    // 'voteDone' = the fallback: result screen + STEELFRONT_VOTE.startFallbackSeconds without a click
    const r = await Promise.race([done, sleep(W).then(() => null)]);
    check(!!r && r.factions.join() === got.join() && r.seed === VOTE_TEST.seed, 'C128: voteDone after the result screen (factions + seed)');
    if (!r) return;
    const startOf = new Promise((resolve) => { const off = c1.on('start', (p) => { off(); resolve(p); }); });
    const res = host.start({ balance: withFactions(B, r.factions), arenaData: data.steelfrontMap, catalog: data.catalog, seed: r.seed,
      factions: r.factions, afterVote: true });
    check(!res.error && host.state.vote === null, 'C128: the host starts after the vote (vote cleared)', res.error ?? '');
    const p = res.error ? null : await Promise.race([startOf, sleep(W).then(() => null)]);
    const cb = p?.factions ? startBalance(withFactions(B, p.factions), data.catalog, p) : null;
    check(!!p && p.factions?.join() === r.factions.join() && p.seed === VOTE_TEST.seed && !!cb
      && dataFingerprint(cb, data.steelfrontMap) === p.dataHash && !!matchFromStart(cb, p),
      'C128: the start carries the factions; the client builds the same balance (fingerprint) and match');
    // a vote can be cancelled (back to the lobby, slots unlocked)
    host.reopen();
    host.startVote({ rules, seed: 'c128-cancel' });
    const reopened = host.state.vote?.phase === VOTE_PHASE.VOTE;
    host.cancelVote();
    const cancelled = await waitFor(() => c1.state?.vote === null && c1.voteView() === null, W);
    check(reopened && cancelled && host.state.vote === null, 'C128: the host can cancel a vote (clients back in the lobby)');
  } catch (err) {
    check(false, label, String(err?.message ?? err));
    console.error(err);
  } finally {
    clearInterval(pump);
    for (const l of lobbies) l.dispose();
  }
}

// ------------------------------------------------------------------ [C29a] map choice

// [C52] roundsPerMap: Random draws until every map of the mode came up, at most (number of maps x roundsPerMap) rounds -
// the check no longer depends on how many maps the mode has (a fixed 16 rounds missed a map once there were 6)
const MAP_TEST = Object.freeze({ roundsPerMap: 12, seconds: 3, gapM: 6, rngSeed: 'c29a-maps' });

/** [C29a] A start on a chosen map: payload and the client's match on that map; a map the mode does not have is refused */
function testMapStart() {
  const d7 = data.arenas.district7;
  const lobby = lobbyOf([2, 2], { 1: 'host', 5: 'c1' });
  const plan = planMatch(data.balance, d7, lobby, 'host', { arena: 'district7' });
  const start = plan.ok ? readStartPayload(JSON.parse(JSON.stringify(startPayload({ seed: 'map', lobby, plan,
    dataHash: dataFingerprint(plan.balance, d7), hostId: 'host' })))) : null;
  const match = start ? matchFromStart(data.balance, start) : null;
  const same = !!match && match.mechs.length === plan.match.mechs.length
    && match.mechs.every((e, i) => e.team === plan.match.mechs[i].team && e.spawn === plan.match.mechs[i].spawn && e.mech === plan.match.mechs[i].mech);
  check(plan.ok && plan.match.arena === 'district7' && start?.arena === 'district7' && match?.arena === 'district7' && same,
    'C29a: start on district7 - the payload and the client\'s match run on the same map and roster',
    plan.ok ? `plan ${plan.match.arena}, payload ${start?.arena}, client ${match?.arena}` : plan.error);
  const foreign = planMatch(data.balance, data.duel, lobby, 'host', { arena: 'targets' });
  const evil = start ? matchFromStart(data.balance, { ...start, arena: 'targets' }) : 'no start';
  const fromLobby = planMatch(data.balance, d7, { ...lobby, arena: 'district7' }, 'host');   // a concrete choice in the lobby state
  const random = planMatch(data.balance, data.duel, { ...lobby, arena: RANDOM_ARENA }, 'host');   // undecided: the default map
  check(!foreign.ok && foreign.error === 'net.error.arena' && evil === null && fromLobby.ok && fromLobby.match.arena === 'district7'
    && random.ok && random.match.arena === data.balance.modes.duel.arena,
  'C29a: a map outside the mode\'s arenas is refused (host plan, client start); lobby choice used; undecided Random = default map',
  `foreign ${foreign.ok ? 'accepted' : foreign.error}, client ${evil === null ? 'refused' : 'accepted'}`);
}

/** [C29a] 2 v 2 on District 7 chosen in the lobby: the client's mirror shows the host's mechs where the host has them */
function testMapMatch() {
  const m = teamMatch({ seconds: MAP_TEST.seconds, seed: 'c29a', arena: data.arenas.district7, arenaId: 'district7' });
  let gap = 0;
  for (let i = 0; i < m.host.sim.mechs.length; i++) {
    const a = m.host.sim.mechs[i], b = m.mirror.sim.mechs[i];
    gap = Math.max(gap, Math.hypot(a.x - b.x, a.z - b.z));
  }
  check(m.start.arena === 'district7' && m.match.arena === 'district7' && !!m.host.sim.spawnRoll && gap <= MAP_TEST.gapM,
    'C29a: network 2 v 2 on district7 - the client has the same map and the host\'s positions',
    `payload ${m.start.arena}, client match ${m.match.arena}, largest mirror gap ${gap.toFixed(2)} m`);
  m.client.dispose(); m.host.dispose();
}

/** [C29a] Random: a valid map of the mode each round, deterministic with a fixed rng, every map comes up; two rounds start */
function testMapRandom() {
  const ids = modeArenas(data.balance, 'duel');
  // draws until every map came up (or the cap): the same seed gives the same sequence (deterministic)
  const maxRounds = Math.max(2, ids.length * MAP_TEST.roundsPerMap);
  const seq = () => {
    const rng = new Rng(MAP_TEST.rngSeed);
    const out = [];
    const seen = new Set();
    while (out.length < maxRounds && (out.length < 2 || seen.size < ids.length)) {
      const id = pickArena(data.balance, 'duel', RANDOM_ARENA, () => rng.next());
      out.push(id);
      seen.add(id);
    }
    return out;
  };
  const a = seq(), b = seq();
  let roundsOk = true;
  for (let r = 1; r <= 2; r++) {   // two rematches from the lobby, each with its own map
    const id = a[r - 1];
    const arena = data.arenas[id];
    const lobby = { ...lobbyOf([1, 1], { 1: 'host', 5: 'c1' }), arena: RANDOM_ARENA };
    const plan = planMatch(data.balance, arena, lobby, 'host', { arena: id });
    const start = plan.ok ? readStartPayload(JSON.parse(JSON.stringify(startPayload({ seed: `round-${r}`, round: r, lobby, plan,
      dataHash: dataFingerprint(plan.balance, arena), hostId: 'host' })))) : null;
    const match = start ? matchFromStart(data.balance, start) : null;
    roundsOk = roundsOk && !!match && match.arena === id && start.round === r;
  }
  const fixed = pickArena(data.balance, 'duel', 'district7', () => 0) === 'district7';
  const noChoice = pickArena(data.balance, 'targets', RANDOM_ARENA, () => 0.99) === data.balance.modes.targets.arena
    && pickArena(data.balance, 'defense', RANDOM_ARENA, () => 0.99) === data.balance.modes.defense.arena;
  check(ids.length >= 2 && a.every((id) => ids.includes(id)) && a.join() === b.join() && new Set(a).size === ids.length
    && roundsOk && fixed && noChoice,
  'C29a: Random picks a valid map each round (fixed rng = same picks, every map appears), rounds 1 and 2 start on their map; '
    + 'a fixed choice stays, modes without a choice keep their default',
  `${ids.length} maps, ${a.length} draws: ${a.join(' ')}`);
}

/** [C29a] Lobby limits per map: one map = its own limits, Random = the smallest over the mode's maps */
function testMapLimits() {
  const rows = [];
  let ok = true;
  for (const mode of ['duel', 'ffa']) {
    const ids = arenaChoiceIds(data.balance, mode, RANDOM_ARENA);
    for (const id of ids) {
      const a = data.arenas[id];
      const l = arenaChoiceLimits(data.balance, mode, [a]);
      const r = ffaPlayerRange(data.balance, mode, a);
      ok = ok && !!l && l.maxTeamSize === maxTeamSize(data.balance, mode, a) && l.soloMaxEnemies === soloMaxEnemies(data.balance, mode, a)
        && (r ? l.range?.max === r.max && l.range.min === r.min : l.range === null);
      rows.push(`${mode}/${id}: team ${l?.maxTeamSize}, players ${l?.range ? `${l.range.min}-${l.range.max}` : '-'}, bots ${l?.soloMaxEnemies}`);
    }
    const all = ids.map((id) => data.arenas[id]);
    const rnd = arenaChoiceLimits(data.balance, mode, all);
    const minOf = (fn) => Math.min(...all.map(fn));
    ok = ok && !!rnd && rnd.maxTeamSize === minOf((a) => maxTeamSize(data.balance, mode, a))
      && rnd.soloMaxEnemies === minOf((a) => soloMaxEnemies(data.balance, mode, a))
      && (modeLimits(data.balance, mode).ffa ? rnd.range?.max === minOf((a) => ffaPlayerRange(data.balance, mode, a).max) : rnd.range === null);
    rows.push(`${mode}/random: team ${rnd?.maxTeamSize}, players ${rnd?.range ? `${rnd.range.min}-${rnd.range.max}` : '-'}`);
  }
  check(ok && arenaChoiceLimits(data.balance, 'duel', []) === null,
    'C29a: lobby limits follow the chosen map, Random = the smallest of the mode\'s maps', rows.join('; '));
}

/** [C29a] A real lobby: the host's map choice reaches the clients in the lobby state, the start carries the decided map */
async function testMapLobby() {
  const x = await lobbyRoom({ label: 'map', humans: 2, host: { mode: 'duel', format: 'teams', sizes: [1, 1], bots: true, arena: 'district7' },
    start: { arena: 'district7', arenaData: data.arenas.district7 } });
  if (x.error || !x.payloads) { check(false, 'C29a: lobby map choice reaches the client', x.error ?? 'no start on the client'); return; }
  const p = x.payloads[0];
  const match = p ? matchFromStart(data.balance, p) : null;
  check(x.clientStates.every((s) => s?.arena === 'district7') && p?.arena === 'district7' && match?.arena === 'district7',
    'C29a: lobby map choice reaches the client (lobby state), the start payload carries the decided map',
    `client state ${x.clientStates[0]?.arena}, start ${p?.arena}`);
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
    [{ ...lobbyOf([1, 1], { 1: 'host' }), format: 'ffa', players: 4 }, 'net.error.mode'],   // duel is a team mode
    [{ ...ffaLobbyOf(4, { 1: 'host' }), format: 'teams' }, 'net.error.mode'],
  ];
  const wrong = errs.filter(([l, key]) => { const p = planMatch(data.balance, data.duel, l, 'host'); return p.ok || p.error !== key; });
  check(wrong.length === 0, 'bad FFA / bots setups refused with their error', wrong.map(([, k]) => k).join(', '));
  // [C67] bots always even the teams out: with bots off up to the larger human team (an empty team gets bots, no error)
  const twoOne = planMatch(data.balance, data.duel, { ...lobbyOf([2, 2], { 1: 'host', 2: 'c1', 5: 'c2' }), bots: false }, 'host');
  check(twoOne.ok && twoOne.mechs.length === 4 && twoOne.match.mechs.map((e) => e.team).join(',') === '0,0,1,1'
    && twoOne.mechs.filter((m) => m.bot).length === 1,
    'teams bots off: 2 v 1 of humans evened to 2 v 2 by one bot', twoOne.ok ? '' : twoOne.error);
  const empty = planMatch(data.balance, data.duel, { ...lobbyOf([2, 2], { 1: 'host', 2: 'c1' }), bots: false }, 'host');
  check(empty.ok && empty.mechs.length === 4 && empty.mechs.filter((m) => m.bot).length === 2
    && empty.match.mechs.map((e) => e.team).join(',') === '0,0,1,1',
    'teams bots off, all humans in one team: the other team gets as many bots', empty.ok ? '' : empty.error);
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
async function lobbyRoom({ label, humans, host: hostOpts, start: startOpts = null }) {   // [C29a] start: extra host.start options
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
    const res = host.start({ balance: data.balance, arenaData: data.duel, seed: `seed-${label}`, ...startOpts });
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
    { label: 'teams 3 humans, bots off (2 v 1 evened by a bot)', humans: 3,
      host: { mode: 'duel', format: 'teams', sizes: [2, 2], bots: false }, mechs: 4, bots: 1, ffa: false },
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

/**
 * [C21] A player who joined a full room (1 v 1) waits without a slot ("room full"); the host enlarges team A and the
 * player is seated - the state it then gets has its slot (NetScreen clears the stale "full" message on that state).
 */
async function testLobbyFull() {
  const hub = new LoopbackHub({ latencyMs: FFA_TEST.lobbyLatencyMs, seed: 'full' });
  const pump = setInterval(() => hub.advance(FFA_TEST.pumpMs), FFA_TEST.pumpMs);
  const lobbies = [];
  try {
    const host = await Lobby.host(hub.transport('host'), { name: 'Host', mode: 'duel', format: 'teams', sizes: [1, 1] });
    lobbies.push(host);
    lobbies.push(await Lobby.join(hub.transport('c1'), host.code, { name: 'C1' }));
    const c2 = await Lobby.join(hub.transport('c2'), host.code, { name: 'C2' });
    lobbies.push(c2);
    const waiting = await waitFor(() => lobbies[1].mySlot > 0 && host.state.slots.filter((s) => s.peerId).length === 2
      && c2.state && c2.mySlot === 0, FFA_TEST.lobbyWaitMs);
    host.setOptions({ sizes: [2, 1] });
    const seated = await waitFor(() => c2.mySlot > 0, FFA_TEST.lobbyWaitMs);
    check(waiting && seated && c2.mySlot === 2 && lobbies[1].mySlot === 5,
      'lobby: a player waiting in a full room is seated when the host enlarges the room',
      `waited without a slot ${waiting}, c2 slot ${c2.mySlot}, c1 slot ${lobbies[1].mySlot}`);
  } catch (err) {
    check(false, 'lobby: a player waiting in a full room is seated when the host enlarges the room', String(err?.message ?? err));
  } finally {
    clearInterval(pump);
    for (const l of lobbies) l.dispose();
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
    const mirror = new NetMirror({ balance: data.balance, arena: data.duel, match, rules: ARENA_RULES, me, seed: start.seed });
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

// ------------------------------------------------------------------ [C26] Defense (co-op) over the network

const DEF_PLAYERS = 4;   // host + 2 clients + 1 bot
const MIN_CODEC_ALIVE = 3;   // the codec check waits for at least this many living monsters
const coopLobbyOf = (players, slotPeers, bots = true) => ({ ...lobbyOf([1, 1], slotPeers), mode: 'defense', format: 'coop', players, bots });

/** Pure setup checks of a Defense lobby: player range, plan, start payload, game list entry */
function testDefenseSetup() {
  const B = data.defBalance, A = data.defArena;
  const range = ffaPlayerRange(B, 'defense', A);
  check(!!range && range.min === 1 && range.max === Math.min(B.modes.defense.maxMechs, A.coopSpawns.length, NET_LOBBY.slots),
    'Defense player range from the mode (1..maxMechs) and the arena\'s coopSpawns', range ? `${range.min}-${range.max}` : 'none');
  const lobby = coopLobbyOf(DEF_PLAYERS, { 1: 'host', 2: 'c1', 3: 'c2' });
  const plan = planMatch(B, A, lobby, 'host');
  check(plan.ok && plan.match.coop && !plan.match.teamMatch && plan.mechs.length === DEF_PLAYERS && plan.mechs.every((m) => m.team === 0)
    && plan.match.mechs.every((e, i) => e.team === 0 && e.spawn === i) && plan.mechs.filter((m) => m.bot).length === 1,
  'Defense plan: 4 defenders (3 humans + 1 bot), all team 0, spawn i', plan.ok ? `${plan.mechs.length} mechs` : plan.error);
  const alone = planMatch(B, A, coopLobbyOf(DEF_PLAYERS, { 1: 'host' }, false), 'host');
  check(alone.ok && alone.mechs.length === 1 && !alone.mechs[0].bot, 'Defense alone without bots (1 player) is allowed', alone.ok ? '' : alone.error);
  const wrong = planMatch(B, A, { ...lobby, format: 'ffa' }, 'host');
  check(!wrong.ok, 'Defense with another format is refused', wrong.error ?? '');
  const raw = JSON.parse(JSON.stringify(startPayload({ seed: 'def', lobby, plan, dataHash: dataFingerprint(B, A), hostId: 'host' })));
  const back = readStartPayload(raw);
  const match = back ? matchFromStart(B, back) : null;
  check(!!back && back.format === 'coop' && back.players === DEF_PLAYERS && back.mechs.every((m) => m.team === 0)
    && !!match && match.coop && match.mechs.length === DEF_PLAYERS && match.mechs.every((e) => e.team === 0),
  'Defense start payload: format coop survives JSON, the client resolves the same co-op match');
  const solo = readStartPayload(JSON.parse(JSON.stringify(startPayload({ seed: 'def', lobby: coopLobbyOf(1, { 1: 'host' }, false),
    plan: planMatch(B, A, coopLobbyOf(1, { 1: 'host' }, false), 'host'), dataHash: dataFingerprint(B, A), hostId: 'host' }))));
  check(!!solo && solo.players === 1 && solo.mechs.length === 1, 'Defense start payload with 1 player is valid');
  const entry = parseGameEntry({ t: 'game', code: 'ABCDE', host: 'P', mode: 'defense', f: 'coop', a: DEF_PLAYERS, b: 0, n: 2,
    v: NET_QUANT.version, build: 'poc-0.3' });
  const own = gameContent({ code: 'ABCDE', host: 'P', mode: 'defense', f: 'coop', a: DEF_PLAYERS, b: 0, n: 1 });
  check(!!entry && entry.coop && !entry.ffa && entry.max === DEF_PLAYERS && entry.compatible && !!own && own.f === 'coop',
    'Defense game list entry (players n/max, format coop)', entry ? `${entry.n}/${entry.max}` : 'refused');
}

/** Headless Defense host (slot 2 = a client that never sends: its mech drops to the AI), every mech a bot */
function makeDefenseHost(seed = 'def-codec') {
  const lobby = coopLobbyOf(DEF_PLAYERS, { 2: 'c1' });
  const plan = planMatch(data.defBalance, data.defArena, lobby, 'h');
  if (!plan.ok) throw new Error(plan.error);
  return new HostSession({ balance: data.defBalance, arena: data.defArena, match: plan.match, rules: ARENA_RULES, createBrain, seed,
    mechs: plan.mechs, selfId: 'h' });
}

/** Defense section of a decoded snapshot vs. the host's simulation at the same tick (errors as strings) */
function compareDefense(sim, snap, me) {
  const errs = [];
  const d = snap.defense, sd = sim.defense, core = sim.core, pool = sim.monsters;
  if (!d.present) return ['no defense section'];
  if (d.statsAll !== statsDue(sim)) errs.push(`stats all ${d.statsAll} vs statsDue ${statsDue(sim)}`);   // [C78] v18
  if (d.wave !== sd.wave || d.active !== (sd.phase === 'active') || !near(d.timer, sd.timer, 0.0011) || d.toSpawn !== sd.toSpawn
    || d.bossToSpawn !== sd.bossToSpawn || d.waveTotal !== sd.waveTotal || d.spawned !== sd.spawned || d.killed !== sd.killed
    || d.killedTotal !== sd.killedTotal || d.alive !== sd.alive || d.bossAlive !== sd.bossAlive) errs.push('wave state');
  if (d.openPortals !== sd.openPortals || d.openMask !== sd.openMask) errs.push(`portals ${d.openMask} vs ${sd.openMask}`);   // [C24]
  if (d.readyMask !== sd.readyMask || d.readyHumans !== sd.readyHumans) errs.push(`ready ${d.readyMask}/${d.readyHumans}`);   // [C79] v19
  if (!near(d.coreHp, core.hp, 0.01) || d.coreAlive !== core.alive || d.coreDestroyedTick !== core.destroyedTick
    || (core.hitTick >= 0 && sim.tick - core.hitTick < 255 && d.coreHitTick !== core.hitTick)) errs.push('building');
  for (let i = 0; i < sim.mechs.length; i++) {
    const t = sd.respawnTick[i];
    if (d.respawnTick[i] !== (t < 0 ? -1 : t)) errs.push(`respawn ${i}`);
    const s = sim.mechs[i].stats, q = d.mech[i];
    // [C78] protocol v18: every mech's stats only when statsDue, the recipient's always
    if (q.statsPresent !== (d.statsAll || i === me)) errs.push(`mech ${i} stats present ${q.statsPresent}`);
    if (!q.statsPresent) continue;
    if (q.monsterKills !== s.monsterKills || q.bossKills !== s.bossKills || q.deaths !== s.deaths
      || !near(q.monsterDamage, s.monsterDamage, 0.51) || !near(q.monsterXp, s.monsterXp, 0.01) || !near(q.monsterCredits, s.monsterCredits, 0.01)) {
      errs.push(`mech ${i} monster stats`);
    }
    if (q.monsterKillsMelee !== s.monsterKillsMelee) errs.push(`mech ${i} C33 melee kills ${q.monsterKillsMelee} vs ${s.monsterKillsMelee}`);   // v10
  }
  const own = sim.mechs[me].stats;
  if (d.typeCount !== own.monsterKillsByType.length || own.monsterKillsByType.some((n, k) => d.killsByType[k] !== n)
    || own.monsterKillsByTier.some((n, k) => d.killsByTier[k] !== n)) errs.push('own kills by type / tier');
  if (d.nextId !== pool.nextId || d.capacity !== pool.capacity) errs.push('pool');
  let worstPos = 0;
  for (let i = 0; i < pool.capacity; i++) {
    const m = pool.list[i], q = d.monsters[i];
    if (m.active !== q.active) { errs.push(`monster slot ${i} active`); continue; }
    if (!m.active) continue;
    worstPos = Math.max(worstPos, Math.abs(m.x - q.x), Math.abs(m.z - q.z));
    const target = m.state === 0 ? m.target : m.strikeTarget;
    if (q.id !== m.id || q.type !== m.type || q.tier !== m.tier || q.state !== m.state || q.target !== target) errs.push(`monster ${i} identity / state`);
    if (Math.abs(angleDiff(m.yaw, q.yaw)) > Math.PI / NET_QUANT.monsterYawSteps + 1e-9) errs.push(`monster ${i} yaw`);
    if (Math.abs(q.maxHp - m.maxHp) > NET_QUANT.monsterMaxHpStep || Math.abs(q.hp - m.hp) > q.maxHp / NET_QUANT.monsterHpSteps + NET_QUANT.monsterMaxHpStep) errs.push(`monster ${i} hp`);
    if (!near(q.timer, Math.max(0, m.timer), 1 / NET_QUANT.monsterTimeScale)) errs.push(`monster ${i} timer`);
  }
  if (worstPos > 0.5 / NET_QUANT.monsterPosScale + 1e-6) errs.push(`monster position ${worstPos.toFixed(4)} m`);
  return errs;
}

/** Codec: monsters, waves, building, respawn and monster stats encode -> decode within quantisation; size of the section */
function testDefenseCodec() {
  const host = makeDefenseHost();
  const snap = createSnapshot();
  const r = new PacketReader();
  const maxTicks = NET_DEBUG.testDefenseSeconds * HZ * 2;
  let peak = 0, peakBytes = 0, peakDefBytes = 0, firstActive = 0, firstDefBytes = 0, spawnIdOk = false, idEvents = 0;
  let peakDue = false, firstDue = false;   // [C78] v18: did that snapshot carry every mech's round stats (statsDue)?
  for (let i = 0; i < maxTicks; i++) {
    host.update(host.dt);
    const active = host.sim.monsters.active;
    if (active > peak) {
      if (!host.encodeFor('c1')) continue;
      // [C74] the build part (points, structures, crystals) is measured on its own below: here monsters only
      // [C105 QA] the build part is written whenever sim.crystals exists (Monster Hunter: points without structures):
      // taking it out means both pools (in Defense they exist only together, so the real snapshot is the same as before)
      const st74 = host.sim.structures, cr74 = host.sim.crystals;
      host.sim.structures = null; host.sim.crystals = null;
      host.encodeFor('c1');
      host.sim.structures = st74; host.sim.crystals = cr74;
      const withDef = host.writer.pos;   // exact length (the finished view is padded)
      const def = host.sim.defense;
      host.sim.defense = null;   // the same snapshot without the Defense section: the section's own size
      host.encodeFor('c1');
      const without = host.writer.pos;
      host.sim.defense = def;
      peak = active; peakBytes = withDef; peakDefBytes = withDef - without; peakDue = statsDue(host.sim);   // [C78] v18
      if (firstActive === 0) { firstActive = active; firstDefBytes = peakDefBytes; firstDue = peakDue; }
    }
    if (peak >= host.sim.monsters.capacity / 2 && host.sim.defense.killedTotal > 0 && host.sim.defense.alive >= MIN_CODEC_ALIVE) break;
  }
  // compare at a moment with living monsters and a kill behind (a break between waves would show an empty pool)
  for (let i = 0; i < maxTicks && !(host.sim.defense.alive >= MIN_CODEC_ALIVE && host.sim.defense.killedTotal > 0); i++) host.update(host.dt);
  const v = host.encodeFor('c1');
  check(r.attach(v.slice().buffer) && decodeSnapshot(r, snap), 'Defense snapshot decodes');
  const me = host.clients.get('c1').mechIndex;
  const errs = compareDefense(host.sim, snap, me);
  check(errs.length === 0 && snap.defense.alive >= MIN_CODEC_ALIVE, 'Defense codec: monsters, wave, building, respawn, monster stats = host within quantisation',
    errs.length ? errs.slice(0, 4).join(', ') : `wave ${snap.defense.wave}, ${host.sim.monsters.active} monsters in the pool, ${snap.defense.killedTotal} killed`);
  for (let k = 0; k < snap.eventCount; k++) {
    const e = snap.events[k];
    if (e.type === EV.MONSTER_SPAWN || e.type === EV.MONSTER_KILLED || e.type === EV.HIT_MONSTER) {
      idEvents++;
      if (Number.isInteger(e.u) && e.u > 0 && e.u < host.sim.monsters.nextId) spawnIdOk = true;
    }
  }
  check(idEvents > 0 && spawnIdOk, 'monster events carry the monster id exactly (u32, not dm)', `${idEvents} monster events in the snapshot`);
  // the monster ids grow all round: an id beyond int16 x eventPosScale still survives
  const big = host.sim.monsters.nextId + 70000;
  const saved = host.sim.monsters.nextId;
  host.sim.monsters.nextId = big;
  for (const m of host.sim.monsters.list) if (m.active) m.id += 70000;
  const v2 = host.encodeFor('c1');
  const ok2 = r.attach(v2.slice().buffer) && decodeSnapshot(r, snap) && compareDefense(host.sim, snap, me).length === 0;
  host.sim.monsters.nextId = saved;
  for (const m of host.sim.monsters.list) if (m.active) m.id -= 70000;
  check(ok2, 'monster ids above 65535 travel exactly (id delta to nextId)');
  // [C78] protocol v18: a snapshot off the statsDue cadence carries only the recipient's round stats (the others keep
  // the last received numbers on the client)
  for (let k = 0; k < 2 * HZ && statsDue(host.sim); k++) host.step();
  const vOwn = host.encodeFor('c1');
  const ownOnly = !statsDue(host.sim) && r.attach(vOwn.slice().buffer) && decodeSnapshot(r, snap) && !snap.defense.statsAll
    && compareDefense(host.sim, snap, me).length === 0
    && snap.defense.mech.slice(0, host.sim.mechs.length).every((q, i) => q.statsPresent === (i === me));
  check(ownOnly, 'C78 (protocol v18): off the statsDue cadence the Defense section carries only the own round stats');
  // [C33] protocol v10: melee kills per mech in the Defense monster stats (set by hand: bots rarely use fists); on a
  // statsDue tick ([C78] v18), when every mech's stats travel
  for (let k = 0; k < 2 * HZ && !statsDue(host.sim); k++) host.step();
  const meleeBefore = host.sim.mechs.map((m) => m.stats.monsterKillsMelee);
  host.sim.mechs.forEach((m, i) => { m.stats.monsterKillsMelee = 500 + i * 7; });
  const v3 = host.encodeFor('c1');
  const meleeOk = r.attach(v3.slice().buffer) && decodeSnapshot(r, snap) && snap.defense.statsAll
    && compareDefense(host.sim, snap, me).length === 0 && host.sim.mechs.every((m, i) => snap.defense.mech[i].monsterKillsMelee === 500 + i * 7);
  host.sim.mechs.forEach((m, i) => { m.stats.monsterKillsMelee = meleeBefore[i]; });
  check(meleeOk, 'C33 (protocol v10): monsterKillsMelee per mech in the Defense section');
  // [C78] protocol v18: the other mechs' round stats block (same tick, statsDue forced by a decided round; no build part)
  const sim78 = host.sim;
  for (let k = 0; k < 2 * HZ && statsDue(sim78); k++) host.step();
  const st78 = sim78.structures, cr78 = sim78.crystals, wt78 = sim78.winnerTeam;
  sim78.structures = null; sim78.crystals = null;   // [C105 QA] no build part = no crystals pool either (see above)
  host.encodeFor('c1');
  const ownStatsLen = host.writer.pos;
  sim78.winnerTeam = 0;
  host.encodeFor('c1');
  const allStatsLen = host.writer.pos;
  sim78.winnerTeam = wt78; sim78.structures = st78; sim78.crystals = cr78;
  const statsBlock = allStatsLen - ownStatsLen;
  const others = sim78.mechs.length - 1;
  check(statsBlock === others * DEF_STATS_BYTES, `C78 (protocol v18): the others' round stats block = ${DEF_STATS_BYTES} B per other mech`,
    `${statsBlock} B for ${others} other mechs`);
  // bytes per monster from two measured points (the mask grows by a byte per 8 slots: the slope includes it); both
  // points without the others' stats (subtracted where that snapshot was statsDue)
  const peakDef = peakDefBytes - (peakDue ? statsBlock : 0), firstDef = firstDefBytes - (firstDue ? statsBlock : 0);
  const perMonster = peak > firstActive ? (peakDef - firstDef) / (peak - firstActive) : 0;
  const at40 = Math.round(peakDef + (40 - peak) * perMonster);
  const statsHz = 1 / CRYSTAL_SNAP_SECONDS;   // statsDue = crystalsDue cadence
  const defRate = at40 * NET_SESSION.snapshotHz + statsBlock * statsHz;
  const savedRate = statsBlock * (NET_SESSION.snapshotHz - statsHz);   // (renamed by the coordinator: 'saved' clashed) vs. v17: every mech's stats in every snapshot
  log(`<span class="dim">     Defense section ${peakDef} B (without the others' stats) with ${peak} monsters (${perMonster.toFixed(0)} B / monster),`
    + ` snapshot ${peakBytes} B; 40 monsters ≈ ${at40} B x ${NET_SESSION.snapshotHz} Hz + others' stats ${statsBlock} B x ${statsHz} Hz`
    + ` = ${kb(defRate)} per client; C78 saving ${kb(savedRate)} with ${sim78.mechs.length} mechs`
    + ` (${kb(DEF_STATS_BYTES * (NET_SESSION.snapshotHz - statsHz))} per other mech)</span>`);
  check(defRate <= 10 * 1024, 'Defense: 40 monsters fit in ~10 KB/s per client', kb(defRate));
  // [C74] build part: every snapshot (own points, work, structures) + the crystal block every CRYSTAL_SNAP_SECONDS, with
  // DEF_BAND.crystals crystals lying (worst case of a fight) and no structure (bots do not build); total <= DEF_BAND.totalKB
  const sim = host.sim;
  const buildBytes = (due) => {
    for (let k = 0; k < 2 * HZ && crystalsDue(sim) !== due; k++) host.step();
    if (!host.encodeFor('c1')) return -1;
    const all = host.writer.pos;
    const st = sim.structures, cr = sim.crystals;
    sim.structures = null; sim.crystals = null;   // [C105 QA] no build part = no crystals pool either (see above)
    host.encodeFor('c1');
    sim.structures = st; sim.crystals = cr;
    return all - host.writer.pos;
  };
  for (let k = sim.crystals.active; k < DEF_BAND.crystals; k++) dropCrystal(sim, -60 + k * 1.5, -40, 2);
  const plain = buildBytes(false), withCrystals = buildBytes(true);
  const crystalHz = 1 / CRYSTAL_SNAP_SECONDS;
  const buildRate = plain * (NET_SESSION.snapshotHz - crystalHz) + withCrystals * crystalHz;
  const total = defRate + buildRate;
  log(`<span class="dim">     C74 build part: ${plain} B per snapshot, ${withCrystals} B with ${sim.crystals.active} crystals every`
    + ` ${CRYSTAL_SNAP_SECONDS} s = ${kb(buildRate)}; Defense total ${kb(total)} per client</span>`);
  check(plain > 0 && withCrystals > plain && total <= DEF_BAND.totalKB * 1024,
    `C74: Defense with 40 monsters + ${DEF_BAND.crystals} crystals (build part) fits in ~${DEF_BAND.totalKB} KB/s per client`, kb(total));
  host.dispose();
}

/**
 * [C105] Monster Hunter over the unchanged wire (protocol stays): no building (placeholder bytes), no structures (build
 * part with points only). The snapshot of a hunt with a living monster decodes to the host's wave / monster / own points,
 * and a NetMirror of the hunter match builds (no building) and takes the snapshot's points / upgrades.
 */
function testHunterCodec() {
  const H = data.hunter;
  const B = { ...data.balance, defense: { ...H, waves: { ...H.waves, firstBreak: NET_DEBUG.testDefenseFastStart } } };
  const A = data.hunterArena;
  const lobby = { ...coopLobbyOf(2, { 2: 'c1' }), mode: 'hunter' };
  const plan = planMatch(B, A, lobby, 'h');
  check(plan.ok && plan.match.hunter === true && plan.match.coop && plan.mechs.length === 2,
    'C105: Monster Hunter lobby plans a co-op hunter match', plan.ok ? `${plan.mechs.length} mechs` : plan.error);
  if (!plan.ok) return;
  const host = new HostSession({ balance: B, arena: A, match: plan.match, rules: ARENA_RULES, createBrain, seed: 'hunt-codec',
    mechs: plan.mechs, selfId: 'h' });
  const sim = host.sim;
  const maxTicks = NET_DEBUG.testDefenseSeconds * HZ * 2;
  for (let i = 0; i < maxTicks && !(sim.defense.alive > 0 && sim.defense.wave >= 1); i++) host.update(host.dt);
  for (let i = 0; i < HZ && sim.defense.alive > 0; i++) host.update(host.dt);   // the monster on its way
  if (!host.encodeFor('c1')) host.update(host.dt);
  const me = host.clients.get('c1')?.mechIndex ?? 1;
  sim.defense.points[me] = 42;
  const v = host.encodeFor('c1');
  const snap = createSnapshot();
  const r = new PacketReader();
  const ok = !!v && r.attach(v.slice().buffer) && decodeSnapshot(r, snap);
  const d = snap.defense;
  const errs = [];
  if (!ok || !d.present) errs.push('no defense section');
  else {
    if (d.wave !== sim.defense.wave || d.alive !== sim.defense.alive || d.killedTotal !== sim.defense.killedTotal) errs.push('wave state');
    for (let i = 0; i < sim.monsters.list.length; i++) {
      const a = sim.monsters.list[i], q = d.monsters[i];
      if (a.active !== q.active || (a.active && (a.id !== q.id || a.type !== q.type))) { errs.push(`monster slot ${i}`); break; }
    }
    if (!d.build.present || d.build.ownIndex !== me || !near(d.build.points, 42, 0.006)) errs.push('own points');
  }
  check(errs.length === 0 && sim.core === null && sim.defense.alive > 0,
    'C105: hunter snapshot (no building, no structures) = host wave, monster, own points',
    errs.length ? errs.join(', ') : `wave ${d.wave}, ${sim.defense.alive} monster alive, ${v.byteLength} B`);

  // [C107] protocol v23: the hunt bit, the monster's height (a leap in the air) and its attack index round trip
  const slot = sim.monsters.list.findIndex((x) => x.alive);
  const hm = slot >= 0 ? sim.monsters.list[slot] : null;
  const leapErrs = [];
  if (!hm) leapErrs.push('no monster');
  else {
    const saved = { state: hm.state, y: hm.y, atk: hm.atk, timer: hm.timer };
    hm.state = C107_LEAP_STATE; hm.y = C107_NET_Y; hm.atk = 1; hm.timer = C107_NET_TIMER;
    const v3 = host.encodeFor('c1');   // encodes the state as it is (no step: the fake leap never runs)
    const snap2 = createSnapshot();
    const r2 = new PacketReader();
    const ok2 = !!v3 && r2.attach(v3.slice().buffer) && decodeSnapshot(r2, snap2);
    const q = ok2 ? snap2.defense.monsters[slot] : null;
    if (!ok2 || !snap2.defense.present) leapErrs.push('no defense section');
    else {
      if (snap2.defense.hunt !== true) leapErrs.push('hunt bit');
      if (!q || q.state !== C107_LEAP_STATE) leapErrs.push(`state ${q?.state}`);
      if (!q || !near(q.y, C107_NET_Y, 1 / NET_QUANT.monsterPosScale)) leapErrs.push(`y ${q?.y}`);
      if (!q || q.atk !== 1) leapErrs.push(`atk ${q?.atk}`);
      const other = snap2.defense.monsters.find((x, i) => i !== slot && !x.active);
      if (other && other.atk !== -1) leapErrs.push('empty slot attack');
    }
    hm.state = saved.state; hm.y = saved.y; hm.atk = saved.atk; hm.timer = saved.timer;
  }
  check(leapErrs.length === 0, 'C107: protocol v23 - hunt bit, monster height in a leap and its attack index round trip',
    leapErrs.join(', ') || `y ${C107_NET_Y} m, atk 1`);
  let mirrorOk = false, why = '';
  try {
    const mirror = new NetMirror({ balance: B, arena: A, match: plan.match, rules: ARENA_RULES, me, seed: 'hunt-codec' });
    const ms = mirror.sim;
    mirrorCrystals(ms, d.build);
    mirrorUpgrades(ms, d.build, ms.mechs[me]);
    mirrorOk = ms.core === null && !!ms.defense?.hunt && near(ms.defense.points[me], 42, 0.006)
      && ms.upgrades?.unlocked === sim.upgrades.unlocked;
    if (!mirrorOk) why = `core ${ms.core}, points ${ms.defense?.points?.[me]}, unlocked ${ms.upgrades?.unlocked}`;
    mirror.dispose?.();
  } catch (e) { why = `${e?.message ?? e}`; }
  check(mirrorOk, 'C105: NetMirror of a hunter match (no building) takes the points / open upgrades', why);
}

/**
 * [C109] protocol v25: Monster Hunter knock-down - per mech pinnedBy (u8 slot + 1), and while held downed (u16 ms) and the
 * release progress (u8); the held monster's BITE_HOLD state (7) on the 3 state bits. The client prediction keeps a downed
 * own mech standing with the torso within ±pin.twist and the cockpit lying back pin.lie (stepMechBody on the mirror world).
 */
function testPinCodec() {
  check(NET_QUANT.version >= 25 && NET_QUANT.pinProgressSteps > 0, 'C109: protocol v25 (knock-down)', `v${NET_QUANT.version}`);
  const H = data.hunter;
  const B = { ...data.balance, defense: { ...H, waves: { ...H.waves, firstBreak: NET_DEBUG.testDefenseFastStart } } };
  const A = data.hunterArena;
  const lobby = { ...coopLobbyOf(2, { 2: 'c1' }), mode: 'hunter' };
  const plan = planMatch(B, A, lobby, 'h');
  if (!plan.ok) { check(false, 'C109: hunter plan', plan.error); return; }
  const host = new HostSession({ balance: B, arena: A, match: plan.match, rules: ARENA_RULES, createBrain, seed: 'pin-codec',
    mechs: plan.mechs, selfId: 'h' });
  const sim = host.sim;
  const maxTicks = NET_DEBUG.testDefenseSeconds * HZ * 2;
  for (let i = 0; i < maxTicks && !(sim.defense.alive > 0 && sim.defense.wave >= 1); i++) host.update(host.dt);
  if (!host.encodeFor('c1')) host.update(host.dt);
  const me = host.clients.get('c1')?.mechIndex ?? 1;
  const slot = sim.monsters.list.findIndex((x) => x.alive);
  const P = sim.world.defense.pin;
  const errs = [];
  if (slot < 0 || !P) errs.push(slot < 0 ? 'no monster' : 'no pin rules');
  else {
    const hm = sim.monsters.list[slot], o = sim.mechs[me];
    const saved = { state: hm.state, strike: hm.strikeTarget, hp: hm.hp, pinHp: hm.pinHp, timer: hm.timer };
    hm.state = MONSTER_STATE.BITE_HOLD; hm.strikeTarget = me; hm.pinHp = hm.hp; hm.timer = 0;
    hm.hp -= P.releaseShare * hm.maxHp * C109_NET_SHARE;
    o.downed = C109_NET_DOWNED; o.pinnedBy = slot;
    const v = host.encodeFor('c1');   // the state as it is (no step)
    const snap = createSnapshot();
    const r = new PacketReader();
    const ok = !!v && r.attach(v.slice().buffer) && decodeSnapshot(r, snap);
    const d = snap.defense;
    if (!ok || !d.present) errs.push('no defense section');
    else {
      const q = d.mech[me];
      if (q.pinnedBy !== slot) errs.push(`pinnedBy ${q.pinnedBy}`);
      if (!near(q.downed, C109_NET_DOWNED, 0.5 / NET_QUANT.timeScale + 1e-9)) errs.push(`downed ${q.downed}`);
      if (!near(q.pinProgress, C109_NET_SHARE, 0.5 / NET_QUANT.pinProgressSteps + 1e-9)) errs.push(`progress ${q.pinProgress}`);
      for (let i = 0; i < sim.mechs.length; i++) {
        if (i !== me && (d.mech[i].pinnedBy !== -1 || d.mech[i].downed !== 0)) errs.push(`mech ${i} not held`);
      }
      if (d.monsters[slot].state !== MONSTER_STATE.BITE_HOLD) errs.push(`state ${d.monsters[slot].state}`);
    }
    hm.state = saved.state; hm.strikeTarget = saved.strike; hm.hp = saved.hp; hm.pinHp = saved.pinHp; hm.timer = saved.timer;
    o.downed = 0; o.pinnedBy = -1;
  }
  check(errs.length === 0, 'C109: knock-down round trips (pinnedBy, downed, release progress, BITE_HOLD state)',
    errs.join(', ') || `${C109_NET_DOWNED} s, ${C109_NET_SHARE * 100} %`);

  // the predictor: a downed own mech neither walks nor turns, its torso stops at ±pin.twist, the cockpit lies back
  let predOk = false, why = '';
  if (P) {
    const pred = new ClientPredictor({ world: sim.world, rules: ARENA_RULES, mechs: sim.mechs, me });
    const pm = pred.mech;
    pm.downed = C109_NET_DOWNED; pm.pinnedBy = Math.max(0, slot);
    pm.pinLie = P.lie;   // [C109 C111] set by reconcile from the snapshot (holdPose); no reconcile here: the standard tilt
    const x0 = pm.x, z0 = pm.z, leg0 = pm.legYaw;
    const c = createNetCommand();
    clearCommand(c);
    c.throttle = 1; c.turn = 1; c.strafe = 1; c.sprint = true; c.aimYaw = leg0 + C109_TWIST_TRY; c.aimPitch = 0;
    for (let i = 0; i < C109_PRED_TICKS; i++) { pred.step(c, i + 1); pred.drainShots(() => {}); }
    const moved = Math.hypot(pm.x - x0, pm.z - z0);
    predOk = moved < 1e-9 && Math.abs(angleDiff(leg0, pm.legYaw)) < 1e-9 && Math.abs(pm.twist) <= P.twist + 1e-9
      && pm.twist > 0 && pm.pitch > 0 && pm.pitch <= P.lie + 1e-9 && pm.downed > C109_NET_DOWNED;
    why = `moved ${moved.toFixed(4)} m, twist ${pm.twist.toFixed(4)} / ${P.twist.toFixed(4)}, pitch ${pm.pitch.toFixed(4)} / lie ${P.lie.toFixed(4)}`;
  }
  check(predOk, 'C109: client prediction of a downed own mech (no walk / turn, torso ±pin.twist, lying back)', why);
  host.dispose();
}

const C112_NET_SIG = 15;      // [C112] a signature phase (SIG.PULL_DRAG) on the 5 sig bits
const C112_NET_ATK = 6;       // the highest attack index the 3 atk bits carry (atk + 1 = 7)

/**
 * [C112] protocol v27: Monster Hunter signatures without extra bytes - the monster's attack byte = (atk + 1) | sig << 3
 * (atk -1..6, sig 0..31), the mech's hunt byte = pinnedBy + 1 (held) or 0x80 | pulledBy + 1 (dragged by tentacles).
 */
function testSigCodec() {
  check(NET_QUANT.version >= 27, 'C112: protocol v27+ (signature phase + pulled mech; C113 v28)', `v${NET_QUANT.version}`);
  const H = data.hunter;
  const B = { ...data.balance, defense: { ...H, waves: { ...H.waves, firstBreak: NET_DEBUG.testDefenseFastStart } } };
  const lobby = { ...coopLobbyOf(2, { 2: 'c1' }), mode: 'hunter' };
  const plan = planMatch(B, data.hunterArena, lobby, 'h');
  if (!plan.ok) { check(false, 'C112: hunter plan', plan.error); return; }
  const host = new HostSession({ balance: B, arena: data.hunterArena, match: plan.match, rules: ARENA_RULES, createBrain,
    seed: 'sig-codec', mechs: plan.mechs, selfId: 'h' });
  const sim = host.sim;
  const maxTicks = NET_DEBUG.testDefenseSeconds * HZ * 2;
  for (let i = 0; i < maxTicks && !(sim.defense.alive > 0 && sim.defense.wave >= 1); i++) host.update(host.dt);
  if (!host.encodeFor('c1')) host.update(host.dt);
  const me = host.clients.get('c1')?.mechIndex ?? 1;
  const slot = sim.monsters.list.findIndex((x) => x.alive);
  const errs = [];
  const roundTrip = () => {
    const v = host.encodeFor('c1');
    const snap = createSnapshot();
    const r = new PacketReader();
    return !!v && r.attach(v.slice().buffer) && decodeSnapshot(r, snap) && snap.defense.present ? snap.defense : null;
  };
  if (slot < 0) errs.push('no monster');
  else {
    const hm = sim.monsters.list[slot], o = sim.mechs[me];
    const saved = { atk: hm.atk, sig: hm.sig };
    for (const [atk, sig] of [[-1, 0], [C112_NET_ATK, 0], [-1, C112_NET_SIG], [C112_NET_ATK, 31]]) {
      hm.atk = atk; hm.sig = sig;
      const d = roundTrip();
      if (!d) { errs.push('no defense section'); break; }
      const q = d.monsters[slot];
      if (q.atk !== atk || q.sig !== sig) errs.push(`atk ${atk}/${q.atk} sig ${sig}/${q.sig}`);
    }
    hm.atk = saved.atk; hm.sig = saved.sig;
    o.pulledBy = slot;
    const d = roundTrip();
    if (!d) errs.push('no defense section (pulled)');
    else {
      if (d.mech[me].pulledBy !== slot || d.mech[me].pinnedBy !== -1) errs.push(`pulled ${d.mech[me].pulledBy} pinned ${d.mech[me].pinnedBy}`);
      for (let i = 0; i < sim.mechs.length; i++) if (i !== me && d.mech[i].pulledBy !== -1) errs.push(`mech ${i} pulled`);
    }
    o.pulledBy = -1;
    const d2 = roundTrip();
    if (d2 && d2.mech[me].pulledBy !== -1) errs.push('pulled after the release');
    if (d2 && d2.sigForce) errs.push('sigForce without the switch');
    // [C112 review] the host's dev switch travels in the flag byte (SIG_FORCE), the client's mirror follows it
    const wd = sim.world.defense;
    const f0 = wd.sigForce, o0 = wd.sigOn;
    wd.sigForce = true; wd.sigOn = true;
    const d3 = roundTrip();
    if (!d3 || !d3.sigForce) errs.push('sigForce not carried');
    wd.sigForce = f0; wd.sigOn = o0;
  }
  check(errs.length === 0, 'C112: signature phase / attack byte, the pulled mech and the host\'s dev switch round trip (no extra bytes)',
    errs.join(', ') || 'ok');
  host.dispose();
}

// [C113] FX part test values (quantisation: strengths 1/255, times ms, positions 2 cm, radius 25 cm)
const C113_NET_ZONE = Object.freeze({ k: 3, x: -41.37, z: 12.21, r: 6.75, t: 1.234, dur: 1.8, sx: -10.5, sz: 30.25 });
const C113_NET_POOL = Object.freeze({ k: 5, x: 7.5, z: -3.25, r: 5, t: 6.5, dur: 8 });
const C113_NET_FLYER = Object.freeze({ k: 2, x: 3.5, y: 9.25, z: -20.75, hp: 15, maxHp: 30 });

/**
 * [C123] protocol v30: the Steelfront section (structure HP / alive, tower target / barrel, exposed cores, money per mech)
 * and the structure events (SF_HIT carries the HP left as u32 - thousands do not fit i16 x eventPosScale) round trip;
 * the lobby plan puts every mech on its team's start kit.
 */
function testSteelfrontCodec() {
  check(NET_QUANT.version >= 30, 'C123: protocol v30+ (Steelfront section)', `v${NET_QUANT.version}`);
  const B = { ...data.balance, steelfront: data.steelfront };
  const slots = [];
  for (let i = 1; i <= NET_LOBBY.slots; i++) slots.push({ slot: i, peerId: i === 1 ? 'h' : null, name: i === 1 ? 'H' : '', ready: true });
  const plan = planMatch(B, data.steelfrontArena, { mode: 'steelfront', difficulty: 'medium', sizes: [4, 4], slots }, 'h',
    { catalog: data.catalog });
  if (!plan.ok) { check(false, 'C123: steelfront plan', plan.error); return; }
  check(plan.match.steelfront === true && plan.match.mechs.length === 8
    && (!data.catalog || plan.match.mechs.every((e) => e.mech === `crew_sf_kit_${e.team}`)),
  'C123: a 4 v 4 Steelfront plan, everybody on the start kit (with the catalog)');
  const make = () => new ArenaSim({ balance: plan.balance, arena: data.steelfrontArena, match: plan.match, rules: ARENA_RULES, seed: 'sf-codec' });
  const host = make();
  const mirror = make();
  const S = host.steelfront;
  const k = host.mechs.findIndex((m) => m.team === 0);
  const hist = new EventHistory();
  host.step();
  const tower = S.list.findIndex((s) => s.team === 1 && s.kind === 0);
  const core = S.list.findIndex((s) => s.team === 1 && s.kind === 2);
  const gen = S.list.findIndex((s) => s.team === 1 && s.kind === 1 && s.lane === S.list[tower].lane);
  host.events.clear();
  hitStructure(host, gen, 1e9, k, 0, 3, 0);
  hitStructure(host, core, 1234, k, 0, 3, 0);
  hitStructure(host, tower, 1e9, k, 0, 3, 0);
  hist.record(host);
  const client = { mechIndex: k, ackCmdTick: 0, ackEventTick: 0, echoStamp: 0, holdMs: 0 };
  const v = encodeSnapshot(createPacketWriter(), host, client, host.mechs.map(() => CONTROL.AI), hist, 1, false);
  const snap = createSnapshot();
  const r = new PacketReader();
  const ok = !!v && r.attach(v.slice().buffer) && decodeSnapshot(r, snap) && snap.steelfront.present;
  const errs = [];
  if (!ok) errs.push('no steelfront section');
  else {
    mirrorSteelfront(mirror, snap.steelfront);
    const M = mirror.steelfront;
    S.list.forEach((s, i) => { if (M.list[i].alive !== s.alive || M.list[i].hp !== Math.ceil(s.hp)) errs.push(`structure ${s.id}`); });
    if (M.exposed[1] !== 1 || M.exposed[0] !== 0) errs.push('exposed mask');
    S.money.forEach((m, i) => { if (M.money[i] !== m) errs.push(`money ${i}`); });
    const evs = snap.events.slice(0, snap.eventCount);
    const coreHit = evs.find((e) => e.type === EV.SF_HIT && e.a === core);
    if (!coreHit || coreHit.u !== Math.floor(S.list[core].hp)) errs.push(`SF_HIT u ${coreHit?.u} (want ${Math.floor(S.list[core].hp)})`);
    if (evs.filter((e) => e.type === EV.SF_DESTROYED).length !== 2) errs.push('SF_DESTROYED x2');
    if (!evs.some((e) => e.type === EV.SF_CORE_EXPOSED && e.a === 1)) errs.push('SF_CORE_EXPOSED');
    if (!evs.some((e) => e.type === EV.MONEY && e.a === k)) errs.push('MONEY');
  }
  check(errs.length === 0, 'C123: Steelfront section + structure / money events round trip', errs.slice(0, 4).join(', ') || `${v?.byteLength} B`);
}

/**
 * [C124] protocol v31: the wave units of the Steelfront section (pool index, alive, x / z, hull / turret yaw, HP, the wave
 * timer and count) and the VEHICLE_* events round trip; mirrorVehicles puts them on the client's pool.
 */
function testSteelfrontVehicles() {
  check(NET_QUANT.version >= 31, 'C124: protocol v31+ (Steelfront wave units)', `v${NET_QUANT.version}`);
  const B = { ...data.balance, steelfront: { ...data.steelfront, waves: { ...data.steelfront.waves, firstDelay: 0.5 } } };
  const slots = [];
  for (let i = 1; i <= NET_LOBBY.slots; i++) slots.push({ slot: i, peerId: i === 1 ? 'h' : null, name: i === 1 ? 'H' : '', ready: true });
  const plan = planMatch(B, data.steelfrontArena, { mode: 'steelfront', difficulty: 'medium', sizes: [4, 4], slots }, 'h',
    { catalog: data.catalog });
  if (!plan.ok) { check(false, 'C124: steelfront plan', plan.error); return; }
  const make = () => new ArenaSim({ balance: plan.balance, arena: data.steelfrontArena, match: plan.match, rules: ARENA_RULES, seed: 'sf-veh' });
  const host = make();
  const mirror = make();
  const hist = new EventHistory();
  // until at least 6 units stand on the map (a few per lane)
  for (let i = 0; i < host.hz * 20 && host.vehicles.list.filter((u) => u.alive).length < 6; i++) host.step();
  const alive = host.vehicles.list.filter((u) => u.alive);
  hist.clear();   // only this tick's events (the older ones may be trimmed by the history's limits)
  host.events.clear();
  if (alive.length > 1) damageVehicle(host, alive[1], 0, 1e9, -1, 0, alive[1].x, alive[1].y, alive[1].z);
  if (alive.length > 0) damageVehicle(host, alive[0], 0, 37, -1, 0, alive[0].x, alive[0].y, alive[0].z);
  hist.record(host);
  const k = host.mechs.findIndex((m) => m.team === 0);
  const client = { mechIndex: k, ackCmdTick: 0, ackEventTick: 0, echoStamp: 0, holdMs: 0 };
  const v = encodeSnapshot(createPacketWriter(), host, client, host.mechs.map(() => CONTROL.AI), hist, 1, false);
  const snap = createSnapshot();
  const r = new PacketReader();
  const ok = !!v && r.attach(v.slice().buffer) && decodeSnapshot(r, snap) && snap.steelfront.present && snap.steelfront.veh.present;
  const errs = [];
  if (alive.length < 2) errs.push(`only ${alive.length} units after 20 s`);
  if (!ok) errs.push('no vehicle section');
  else {
    mirrorVehicles(mirror, null, snap.steelfront.veh, 1);
    const posTol = 1 / NET_QUANT.sfVehPosScale;
    const yawTol = (2 * Math.PI) / 256;
    host.vehicles.list.forEach((h, i) => {
      const m = mirror.vehicles.list[i];
      const shown = h.alive || h.deathTick >= 0;
      if (!shown) { if (m.alive) errs.push(`unit ${i} alive on the mirror`); return; }
      if (m.alive !== h.alive) errs.push(`unit ${i} alive`);
      if (!h.alive) return;
      if (Math.abs(m.x - h.x) > posTol || Math.abs(m.z - h.z) > posTol) errs.push(`unit ${i} pos`);
      if (Math.abs(angleDiff(m.yaw, h.yaw)) > yawTol || Math.abs(angleDiff(m.turretYaw, h.turretYaw)) > yawTol) errs.push(`unit ${i} yaw`);
      if (m.hp !== Math.ceil(h.hp)) errs.push(`unit ${i} hp ${m.hp} (want ${Math.ceil(h.hp)})`);
    });
    const W = mirror.vehicles.waves, HW = host.vehicles.waves;
    if (W.count !== HW.count || Math.abs(W.timer - HW.timer) > 1 / NET_QUANT.sfWaveTimerScale) errs.push(`wave ${W.count} / ${W.timer}`);
    const evs = snap.events.slice(0, snap.eventCount);
    for (const type of [EV.VEHICLE_HIT, EV.VEHICLE_DESTROYED]) {
      if (!evs.some((e) => e.type === type)) errs.push(`event ${type}`);
    }
  }
  check(errs.length === 0, 'C124: Steelfront wave units (pose, HP, alive, wave timer) + VEHICLE events round trip',
    errs.slice(0, 4).join(', ') || `${v?.byteLength} B, ${alive.length} units`);
}

/**
 * [C125] protocol v38: a Steelfront match with a jungle (steelfront1 + balance.steelfrontMonsters) sends its monsters in
 * the Defense section (counters = sim.jungle.tally) and its places in the Steelfront section; a boss kill's events
 * (SF_BOSS_KILLED, MONEY team / last hit) round trip; mirrorJungle / NetMirror's typeScale give the client the places and
 * the boss's size. A Steelfront map without jungle places writes one u8 0 (no Defense section).
 */
function testSteelfrontJungle() {
  check(NET_QUANT.version >= 38, 'C125: protocol v38+ (Steelfront jungle)', `v${NET_QUANT.version}`);
  if (!data.steelfrontMap) { check(false, 'C125: steelfront1 for the jungle test'); return; }
  const B = { ...data.balance, steelfront: { ...data.steelfront, waves: { ...data.steelfront.waves, firstDelay: 1e6 } },
    steelfrontMonsters: { defense: data.defense, hunter: data.hunter } };
  const slots = [];
  for (let i = 1; i <= NET_LOBBY.slots; i++) slots.push({ slot: i, peerId: i === 1 ? 'h' : null, name: i === 1 ? 'H' : '', ready: true });
  const plan = planMatch(B, data.steelfrontMap, { mode: 'steelfront', difficulty: 'medium', sizes: [4, 4], slots }, 'h',
    { catalog: data.catalog });
  if (!plan.ok) { check(false, 'C125: steelfront plan', plan.error); return; }
  check(!!plan.balance.steelfrontMonsters, 'C125: the plan\'s balance keeps the monster data (clients build the same jungle)');
  const make = () => new ArenaSim({ balance: plan.balance, arena: data.steelfrontMap, match: plan.match, rules: ARENA_RULES, seed: 'sf-jungle' });
  const host = make();
  const mirror = make();
  if (!host.jungle || !mirror.jungle) { check(false, 'C125: sim.jungle on both sides'); return; }
  const k = host.jungle.camps.findIndex((e) => e.kind === JUNGLE_KIND.BOSS);
  const killer = host.mechs.findIndex((m) => m.team === 1);
  const hist = new EventHistory();
  host.step();
  host.events.clear();
  const boss = placeMonster(host, k, 0);
  damageMonster(host, boss.slot, boss.hp + 1e9, killer, boss.x, boss.height * 0.5, boss.z);
  host.step();
  hist.record(host);
  const client = { mechIndex: killer, ackCmdTick: 0, ackEventTick: 0, echoStamp: 0, holdMs: 0 };
  const v = encodeSnapshot(createPacketWriter(), host, client, host.mechs.map(() => CONTROL.AI), hist, 1, false);
  const snap = createSnapshot();
  const r = new PacketReader();
  const ok = !!v && r.attach(v.slice().buffer) && decodeSnapshot(r, snap);
  const errs = [];
  if (!ok || !snap.defense.present || !snap.steelfront.present) errs.push('no Defense / Steelfront section');
  else {
    const pool = host.monsters.list;
    pool.forEach((m, i) => { if (snap.defense.monsters[i].active !== m.active || (m.active && snap.defense.monsters[i].id !== m.id)) errs.push(`monster ${i}`); });
    if (snap.defense.hunt !== host.jungle.hunt) errs.push('hunt records');
    const J = snap.steelfront.jungle;
    if (J.count !== host.jungle.camps.length) errs.push(`places ${J.count}`);
    if (J.alive[k] !== 0 || Math.abs(J.timer[k] - host.jungle.timer[k]) > 0.1) errs.push(`den ${k}: ${J.alive[k]} alive, ${J.timer[k]} s`);
    const evs = snap.events.slice(0, snap.eventCount);
    const dead = evs.find((e) => e.type === EV.SF_BOSS_KILLED && e.a === k);
    if (!dead || dead.d !== killer || dead.b !== host.mechs[killer].team || dead.c !== host.jungle.camps[k].respawn) errs.push('SF_BOSS_KILLED');
    if (!evs.some((e) => e.type === EV.MONEY && e.a === killer && e.d === k)) errs.push('MONEY (boss)');
    mirrorJungle(mirror, J);
    if (mirror.jungle.up[k] !== 0 || Math.abs(mirror.jungle.timer[k] - J.timer[k]) > 1e-6) errs.push('mirrorJungle');
  }
  check(errs.length === 0, 'C125: jungle monsters + places + boss kill events round trip', errs.slice(0, 4).join(', ') || `${v?.byteLength} B`);
  // the client's size of a boss type = the host's (NetMirror reads world.defense.typeScale; no wire bytes)
  const other = host.jungle.camps.find((e) => e.kind === JUNGLE_KIND.BOSS && e.index !== k);
  const hb = placeMonster(host, other.index, 0);
  check(!!hb && Math.abs(mirror.world.defense.typeScale[hb.type] - hb.scale) < 1e-9 && hb.scale !== 1,
    'C125: the boss scale comes from the data on both sides (world.defense.typeScale)', hb ? `scale ${hb.scale.toFixed(3)}` : 'no boss');
  // a Steelfront map without jungle places: no Defense section
  const plan2 = planMatch(B, data.steelfrontArena, { mode: 'steelfront', difficulty: 'medium', sizes: [4, 4], slots }, 'h',
    { catalog: data.catalog });
  if (!plan2.ok) { check(false, 'C125: steelfront_test plan', plan2.error); return; }
  const plain = new ArenaSim({ balance: plan2.balance, arena: data.steelfrontArena, match: plan2.match, rules: ARENA_RULES, seed: 'sf-jungle' });
  const v2 = encodeSnapshot(createPacketWriter(), plain, client, plain.mechs.map(() => CONTROL.AI), new EventHistory(), 1, false);
  const snap2 = createSnapshot();
  const r2 = new PacketReader();
  check(plain.jungle === null && !!v2 && r2.attach(v2.slice().buffer) && decodeSnapshot(r2, snap2) && !snap2.defense.present
    && snap2.steelfront.present && !snap2.steelfront.jungle.present, 'C125: no jungle places (steelfront_test): no jungle, no Defense section');
}

/**
 * [C126] protocol v33: a purchase on the client (command shopSlot / shopItem) -> the host buys (EV.SF_SHOP) or refuses
 * (EV.SF_SHOP_DENIED with the reason) -> the snapshot brings the zone owners, loadouts, inventory and money back and
 * mirrorShop rebuilds the mech on the client (steelfront1: the mode's map has the assembly zones).
 */
function testSteelfrontShop() {
  check(NET_QUANT.version >= 33, 'C126: protocol v33+ (Steelfront assembly)', `v${NET_QUANT.version}`);
  if (!data.catalog || !data.steelfrontMap) { check(false, 'C126: catalog / steelfront1 for the assembly test'); return; }
  const B = { ...data.balance, steelfront: { ...data.steelfront, waves: { ...data.steelfront.waves, firstDelay: 1e6 } } };
  const slots = [];
  for (let i = 1; i <= NET_LOBBY.slots; i++) slots.push({ slot: i, peerId: i === 1 ? 'h' : null, name: i === 1 ? 'H' : '', ready: true });
  const plan = planMatch(B, data.steelfrontMap, { mode: 'steelfront', difficulty: 'medium', sizes: [4, 4], slots }, 'h',
    { catalog: data.catalog });
  if (!plan.ok) { check(false, 'C126: steelfront plan', plan.error); return; }
  const make = () => new ArenaSim({ balance: plan.balance, arena: data.steelfrontMap, match: plan.match, rules: ARENA_RULES, seed: 'sf-shop' });
  const host = make();
  const mirror = make();
  const errs = [];
  if (!host.shop || !mirror.shop) { check(false, 'C126: the plan\'s balance carries the assembly offer (sim.shop on both sides)'); return; }
  const k = host.mechs.findIndex((m) => m.team === 1);   // a client's mech (not mech 0)
  // alive and off the lift (a purchase while arriving is refused as DEAD)
  for (let i = 0; i < host.hz * 60 && !(host.mechs[k].alive && !(host.mechs[k].arriving > 0)); i++) host.step();
  const m = host.mechs[k];
  const items = host.shop.teams[m.team].items;
  const arm = items.findIndex((it) => it.section === 'arm' && it.tier === 1 && it.ranged);
  // the client's command packet with the purchase (a codec round trip), copied into the host's command of mech k
  const send = (slot, item) => {
    const hist = new CommandHistory(NET_SESSION.cmdHistoryTicks);
    const c = hist.slot(1);
    c.tick = 1; c.shopSlot = slot + 1; c.shopItem = item;
    const v = encodeCommands(createPacketWriter(), { round: 1, ackSnapTick: 0, ackEventTick: 0, stamp: 1 }, hist, 1, 1);
    const pkt = createCommandPacket();
    const r = new PacketReader();
    if (!r.attach(v.slice().buffer) || !decodeCommands(r, pkt)) { errs.push('command decode'); return null; }
    copyCommand(pkt.cmds[0], host.commands[k]);
    host.events.clear();
    host.step();
    host.commands[k].shopSlot = 0;
    const evs = [];
    for (let i = 0; i < host.events.count; i++) evs.push({ ...host.events.list[i] });
    return evs;
  };
  // refused: not in a zone (the reason travels as the event's b)
  const out = send(2, arm) ?? [];
  const denied = out.find((e) => e.type === EV.SF_SHOP_DENIED && e.a === k);
  if (!denied || denied.b !== 1) errs.push(`refusal outside a zone (b ${denied?.b})`);
  // into a zone of its team, then buy
  const z = host.shop.zones.findIndex((q) => q.team === m.team);
  m.x = m.prevX = host.shop.zones[z].x; m.z = m.prevZ = host.shop.zones[z].z;
  host.step();
  host.steelfront.money[k] = 5000;
  const hist = new EventHistory();
  const got = send(2, arm) ?? [];
  hist.record(host);
  if (!got.some((e) => e.type === EV.SF_SHOP && e.a === k && e.d === arm)) errs.push('SF_SHOP on the host');
  // [round 3] the mounting travels in every snapshot: slot, item, time left -> the mirror's fitSlot / fitItem / fitTicks
  const snapOf = () => {
    const cl = { mechIndex: k, ackCmdTick: 0, ackEventTick: 0, echoStamp: 0, holdMs: 0 };
    const bytes = encodeSnapshot(createPacketWriter(), host, cl, host.mechs.map(() => CONTROL.AI), new EventHistory(), 1, false);
    const s = createSnapshot();
    const rd = new PacketReader();
    return bytes && rd.attach(bytes.slice().buffer) && decodeSnapshot(rd, s) ? { s, size: bytes.byteLength } : null;
  };
  const fitSnap = snapOf();
  const F = fitSnap?.s.steelfront.shop;
  const swap = data.steelfront.assembly.swapSeconds;
  if (!F || F.fitCount !== 1 || F.fitMech[0] !== k || F.fitSlot[0] !== 2 || F.fitItem[0] !== arm
    || Math.abs(F.fitLeft[0] - swap) > 1 / NET_FIT_TIME_SCALE + 1 / host.hz) errs.push(`mounting in the snapshot (${F?.fitCount}, ${F?.fitLeft[0]})`);
  else {
    const fm = make();
    mirrorShop(fm, F, k);
    if (fm.shop.fitSlot[k] !== 2 || fm.shop.fitItem[k] !== arm || !(fm.shop.fitTicks[k] > 0)) errs.push('mounting on the mirror');
  }
  // the mounting, then the snapshot right after it (the loadouts travel for STEELFRONT_NET.windowSeconds after a change)
  for (let i = 0; i < Math.ceil(host.hz * data.steelfront.assembly.swapSeconds) + 2; i++) host.step();
  if (host.shop.loadout[k * 4 + 2] !== arm) errs.push('the arm is not mounted on the host');
  const client = { mechIndex: k, ackCmdTick: 0, ackEventTick: 0, echoStamp: 0, holdMs: 0 };
  const v = encodeSnapshot(createPacketWriter(), host, client, host.mechs.map(() => CONTROL.AI), hist, 1, false);
  const snap = createSnapshot();
  const r = new PacketReader();
  const ok = !!v && r.attach(v.slice().buffer) && decodeSnapshot(r, snap) && snap.steelfront.shop.present;
  if (!ok) errs.push('no assembly part in the snapshot');
  else {
    mirrorSteelfront(mirror, snap.steelfront);
    const own = mirrorShop(mirror, snap.steelfront.shop, k);
    if (!own) errs.push('mirrorShop: the own mech did not change');
    if (mirror.shop.owner[z] !== k) errs.push('zone owner');
    if (mirror.shop.loadout[k * 4 + 2] !== arm) errs.push('loadout');
    if (mirror.steelfront.money[k] !== host.steelfront.money[k]) errs.push('money');
    const hw = host.mechs[k].def.mounts.map((mt) => mt.weapon?.id).join();
    const mw = mirror.mechs[k].def.mounts.map((mt) => mt.weapon?.id).join();
    if (hw !== mw) errs.push(`mirror weapons ${mw} (host ${hw})`);
    if (mirror.reinforce && mirror.reinforce.defs[k][0] !== mirror.mechs[k].def) errs.push('respawn choice on the mirror');
  }
  check(errs.length === 0, 'C126: purchase client -> host -> snapshot -> mirror (and a refusal with its reason)',
    errs.slice(0, 4).join(', ') || `${v?.byteLength} B`);
  // [round 3] outside the window a snapshot carries no loadouts (smaller); a late joiner (a fresh mirror) gets every loadout
  // from the next periodic snapshot
  const errs2 = [];
  let quiet = null;
  for (let i = 0; i < host.hz * 10 && !quiet; i++) {
    host.step();
    if (!shopDue(host)) quiet = snapOf();
  }
  let periodic = null;
  for (let i = 0; i < host.hz * 10 && !periodic; i++) {
    host.step();
    if (shopDue(host)) periodic = snapOf();
  }
  if (!quiet || quiet.s.steelfront.shop.loadouts) errs2.push(`quiet snapshot carries loadouts (${quiet ? 'yes' : 'none found'})`);
  if (!periodic || !periodic.s.steelfront.shop.loadouts) errs2.push('no periodic snapshot with the loadouts');
  else {
    if (quiet && !(quiet.size < periodic.size)) errs2.push(`size quiet ${quiet.size} B >= periodic ${periodic.size} B`);
    const late = make();
    mirrorSteelfront(late, periodic.s.steelfront);
    mirrorShop(late, periodic.s.steelfront.shop, k);
    host.mechs.forEach((hm, i) => {
      const a = hm.def.mounts.map((mt) => mt.weapon?.id).join();
      const b = late.mechs[i].def.mounts.map((mt) => mt.weapon?.id).join();
      if (a !== b) errs2.push(`late joiner mech ${i}: ${b} (host ${a})`);
    });
    for (let i = 0; i < host.shop.loadout.length; i++) if (late.shop.loadout[i] !== host.shop.loadout[i]) { errs2.push('late joiner loadouts'); break; }
  }
  // a refusal for money travels with its reason too (event b)
  host.steelfront.money[k] = 0;
  const dearT3 = items.findIndex((it) => it.section === 'arm' && it.tier === 3);
  const poor = send(3, dearT3) ?? [];
  const deny = poor.find((e) => e.type === EV.SF_SHOP_DENIED && e.a === k);
  if (!deny || deny.b !== 3) errs2.push(`money refusal (b ${deny?.b})`);
  check(errs2.length === 0, 'C126: a quiet snapshot has no loadouts, a late joiner gets them from the periodic one; a money refusal',
    errs2.slice(0, 4).join(', ') || `quiet ${quiet?.size} B, periodic ${periodic?.size} B`);
}

/**
 * [C113] protocol v28: the FX part of a hunter snapshot (FX_ON = signatures in use) - per mech statuses (slow share and time,
 * shield lock, blind / ink / sway strength and time), zones (pool slot, kind, place, radius, time left / long, a flying
 * kind's start) and flyers (pool slot, place, HP share, target) round trip; off = not a byte more (the Hunter / Defense
 * snapshot sizes stay); on with nothing in it = one status byte per mech + two count bytes.
 */
function testRangedCodec() {
  check(NET_QUANT.version >= 28, 'C113: protocol v28+ (ranged signatures: FX part; C121 v29)', `v${NET_QUANT.version}`);
  const H = data.hunter;
  const B = { ...data.balance, defense: { ...H, waves: { ...H.waves, firstBreak: NET_DEBUG.testDefenseFastStart } } };
  const lobby = { ...coopLobbyOf(2, { 2: 'c1' }), mode: 'hunter' };
  const plan = planMatch(B, data.hunterArena, lobby, 'h');
  if (!plan.ok) { check(false, 'C113: hunter plan', plan.error); return; }
  const host = new HostSession({ balance: B, arena: data.hunterArena, match: plan.match, rules: ARENA_RULES, createBrain,
    seed: 'rsig-codec', mechs: plan.mechs, selfId: 'h' });
  const sim = host.sim;
  const maxTicks = NET_DEBUG.testDefenseSeconds * HZ * 2;
  for (let i = 0; i < maxTicks && !(sim.defense.alive > 0 && sim.defense.wave >= 1); i++) host.update(host.dt);
  if (!host.encodeFor('c1')) host.update(host.dt);
  const me = host.clients.get('c1')?.mechIndex ?? 1;
  const o = sim.mechs[me];
  const wd = sim.world.defense;
  const fx = sim.monsters.fx;
  const errs = [];
  let size0 = 0, size1 = 0;
  const roundTrip = () => {
    const v = host.encodeFor('c1');
    const snap = createSnapshot();
    const r = new PacketReader();
    const ok = !!v && r.attach(v.slice().buffer) && decodeSnapshot(r, snap) && snap.defense.present;
    const bytes = host.writer.pos;   // [C113 round 2] the written length (finish() pads the view to a multiple of 32 B)
    return ok ? { d: snap.defense, bytes } : null;
  };
  const sOn = wd.sigOn;
  wd.sigOn = false;   // [2026-12-16] the "off" case forced: data/hunter.json now has five types' signatures enabled
  const a = roundTrip();
  if (!a) errs.push('no defense section');
  else {
    size0 = a.bytes;
    if (a.d.fx || a.d.zoneCount || a.d.flyerCount || a.d.mech[me].slowT !== 0 || a.d.mech[me].slowMul !== 1) errs.push('off: fx part present');
  }
  if (!fx) errs.push('no fx pool on the host');
  else {
    wd.sigOn = true;   // signatures in use, nothing happening yet
    const b = roundTrip();
    if (!b || !b.d.fx) errs.push('FX_ON not carried');
    else {
      size1 = b.bytes;
      if (size1 - size0 !== sim.mechs.length + 2) errs.push(`empty FX part ${size1 - size0} B (want ${sim.mechs.length + 2})`);
    }
    // statuses of the recipient's mech
    o.slowT = 2.5; o.slowMul = 140 / 255; o.lockT = 1.2; o.blind = 0.8; o.blindT = 3; o.ink = 0.5; o.inkT = 4; o.sway = 0.3; o.swayT = 2;
    // a lob in flight (slot 3), a slime pool (slot 5), a flyer (slot 2)
    const zl = fx.zones[C113_NET_ZONE.k], zp = fx.zones[C113_NET_POOL.k], fl = fx.flyers[C113_NET_FLYER.k];
    Object.assign(zl, { active: true, id: 77, kind: RZONE.LOB, x: C113_NET_ZONE.x, z: C113_NET_ZONE.z, r: C113_NET_ZONE.r,
      t: C113_NET_ZONE.t, dur: C113_NET_ZONE.dur, sx: C113_NET_ZONE.sx, sz: C113_NET_ZONE.sz });
    Object.assign(zp, { active: true, id: 78, kind: RZONE.SLIME, x: C113_NET_POOL.x, z: C113_NET_POOL.z, r: C113_NET_POOL.r,
      t: C113_NET_POOL.t, dur: C113_NET_POOL.dur, sx: 0, sz: 0 });
    Object.assign(fl, { active: true, id: 79, x: C113_NET_FLYER.x, y: C113_NET_FLYER.y, z: C113_NET_FLYER.z, hp: C113_NET_FLYER.hp,
      maxHp: C113_NET_FLYER.maxHp, target: me });
    fx.zoneCount = 2; fx.flyerCount = 1;
    const c = roundTrip();
    if (!c || !c.d.fx) errs.push('no FX part');
    else {
      const d = c.d, s = d.mech[me];
      const st = 0.5 / STATUS_STEPS + 1e-9, ms = 0.5 / NET_QUANT.timeScale + 1e-9;
      const tk = 0.5 / ARENA_SIM.hz + 1e-9;   // [C113 round 2] status timers travel in whole ticks
      if (!near(s.slowMul, 140 / 255, st) || !near(s.slowT, 2.5, tk)) errs.push(`slow ${s.slowMul} ${s.slowT}`);
      if (!near(s.lockT, 1.2, tk)) errs.push(`lock ${s.lockT}`);
      if (!near(s.blind, 0.8, st) || !near(s.blindT, 3, tk)) errs.push(`blind ${s.blind} ${s.blindT}`);
      if (!near(s.ink, 0.5, st) || !near(s.inkT, 4, tk)) errs.push(`ink ${s.ink} ${s.inkT}`);
      if (!near(s.sway, 0.3, st) || !near(s.swayT, 2, tk)) errs.push(`sway ${s.sway} ${s.swayT}`);
      for (let i = 0; i < sim.mechs.length; i++) if (i !== me && (d.mech[i].slowT || d.mech[i].lockT || d.mech[i].blind)) errs.push(`mech ${i} status`);
      const ps = 0.5 / NET_QUANT.monsterPosScale + 1e-9, rs = 0.5 / NET_QUANT.rfxRadiusScale + 1e-9;
      const zq = d.zones.slice(0, d.zoneCount).find((z) => z.k === C113_NET_ZONE.k);
      const pq = d.zones.slice(0, d.zoneCount).find((z) => z.k === C113_NET_POOL.k);
      if (d.zoneCount !== 2 || !zq || !pq) errs.push(`zones ${d.zoneCount}`);
      else {
        const Z = C113_NET_ZONE;
        if (zq.kind !== RZONE.LOB || zq.id !== 77 || !near(zq.x, Z.x, ps) || !near(zq.z, Z.z, ps) || !near(zq.r, Z.r, rs)
          || !near(zq.t, Z.t, ms) || !near(zq.dur, Z.dur, ms) || !near(zq.sx, Z.sx, ps) || !near(zq.sz, Z.sz, ps)) errs.push('lob zone');
        if (pq.kind !== RZONE.SLIME || pq.sx !== pq.x || pq.sz !== pq.z || !near(pq.r, C113_NET_POOL.r, rs)) errs.push('pool zone');
      }
      const fq = d.flyerCount === 1 ? d.flyers[0] : null;
      const F = C113_NET_FLYER;
      if (!fq || fq.k !== F.k || fq.id !== 79 || !near(fq.x, F.x, ps) || !near(fq.y, F.y, ps) || !near(fq.z, F.z, ps)
        || !near(fq.hp, Math.ceil((F.hp / F.maxHp) * NET_QUANT.monsterHpSteps) / NET_QUANT.monsterHpSteps, 1e-9) || fq.target !== me) {
        errs.push(`flyer ${JSON.stringify(fq)}`);
      }
    }
    zl.active = false; zp.active = false; fl.active = false; fx.zoneCount = 0; fx.flyerCount = 0;
    o.slowT = 0; o.slowMul = 1; o.lockT = 0; o.blind = 0; o.blindT = 0; o.ink = 0; o.inkT = 0; o.sway = 0; o.swayT = 0;
    wd.sigOn = false;   // [2026-12-16] "off again" forced too (the data may enable signatures); restored below
    const e = roundTrip();
    if (!e || e.d.fx || e.bytes !== size0) errs.push(`off again: ${e ? e.bytes : '-'} B vs ${size0}`);
    wd.sigOn = sOn;
  }
  check(errs.length === 0, 'C113: FX part round trip (statuses, zones, flyers); off = the snapshot size as before, empty = mechs + 2 B',
    errs.join(', ') || `off ${size0} B, empty FX ${size1} B`);
  host.dispose();
}

const C115_NET_CYCLES = 3;   // [C115] bag cycles compared host / client

/**
 * [C115] Random waves without a wire change (protocol stays v25): the client's NetMirror sim computes the wave bag from the
 * round seed (the start payload's string seed, and the snapshots' uint32 roundSeed after a reset) exactly as the host; the
 * host's wave monster = the bag's type, and its size = huntScale(type, wave) - what NetMirror gives a mirrored monster.
 */
function testHunterRandom() {
  check(NET_QUANT.version >= 26, 'C115 + FN1: protocol v26+ (C115 no wire change; FN1 faction ids; C112 v27)', `v${NET_QUANT.version}`);
  const B = { ...data.balance, defense: { ...data.hunter, waves: { ...data.hunter.waves, firstBreak: NET_DEBUG.testDefenseFastStart } } };
  const A = data.hunterArena;
  const lobby = { ...coopLobbyOf(2, { 2: 'c1' }), mode: 'hunter' };
  const plan = planMatch(B, A, lobby, 'h');
  if (!plan.ok) { check(false, 'C115: hunter plan', plan.error); return; }
  const seed = 'hunt-random';
  const host = new HostSession({ balance: B, arena: A, match: plan.match, rules: ARENA_RULES, createBrain, seed,
    mechs: plan.mechs, selfId: 'h' });
  const sim = host.sim;
  const maxTicks = NET_DEBUG.testDefenseSeconds * HZ * 2;
  for (let i = 0; i < maxTicks && !(sim.defense.alive > 0 && sim.defense.wave >= 1); i++) host.update(host.dt);
  const me = host.clients.get('c1')?.mechIndex ?? 1;
  const errs = [];
  let mirror = null;
  try {
    mirror = new NetMirror({ balance: B, arena: A, match: plan.match, rules: ARENA_RULES, me, seed });
    const ms = mirror.sim;
    const def = sim.world.defense, mdef = ms.world.defense;
    const n = def.hunter.cycle;
    if (def.hunter.pick !== 'bag' || !def.hunter.scale) errs.push('data: pick bag + scale expected');
    const listOf = (s) => { const a = []; for (let w = 1; w <= C115_NET_CYCLES * n; w++) a.push(huntWaveType(s, w)); return a; };
    const hostList = listOf(sim);
    const clientList = listOf(ms);
    if (hostList.some((x, i) => x !== clientList[i])) errs.push('bag host != client (start seed)');
    mirror.reset(host.roundSeed);   // later rounds: the snapshots' uint32 round seed
    if (listOf(ms).some((x, i) => x !== hostList[i])) errs.push('bag host != client (uint32 round seed)');
    const h = sim.defense.hunt;
    if (h.type !== hostList[sim.defense.wave - 1]) errs.push(`host wave ${sim.defense.wave} type ${h.type} not the bag's`);
    const m = h.slot >= 0 ? sim.monsters.list[h.slot] : null;
    if (!m || !m.active) errs.push('no host monster');
    else {
      const sc = huntScale(mdef, m.type, sim.defense.wave);   // NetMirror #applyMonsters: the snapshot's wave, the record's type
      const t = mdef.types[m.type];
      if (!near(sc, m.scale, 1e-12) || !near(t.height * sc, m.height, 1e-9) || !near(t.radius * sc, m.radius, 1e-9)) {
        errs.push(`size host ${m.height.toFixed(3)} m vs client ${(t.height * sc).toFixed(3)} m`);
      }
      if (!near(huntLeapScale(mdef, sc), m.leapScale, 1e-12)) errs.push('leap scale');
    }
    if (ms.monsters.list.some((x) => x.scale !== 1)) errs.push('mirror pool not at scale 1 before any snapshot');
  } catch (e) { errs.push(`${e?.message ?? e}`); }
  mirror?.dispose?.();
  check(errs.length === 0, 'C115: the client computes the host\'s wave bag (round seed) and the wave monster\'s size',
    errs.join(', ') || `wave ${sim.defense.wave}: ${sim.world.defense.types[sim.defense.hunt.type]?.id}, ${sim.monsters.list[sim.defense.hunt.slot]?.height.toFixed(1)} m`);
  host.dispose();
}

/**
 * [C75] protocol v17: the lift of the defenders' bunker (Předpolí) travels in the Defense section - per mech the ride's
 * ticks left and its bay; the mirror gets mech.arriving and the bays (BunkerView platforms). A map without a bunker
 * (the old arena) sends lift 0.
 */
function testDefenseLift() {
  const B = data.defBalance, A = data.forefield;
  const lobby = coopLobbyOf(DEF_PLAYERS, { 2: 'c1' });
  const plan = planMatch(B, A, lobby, 'h');
  if (!plan.ok) { check(false, 'C75: Předpolí Defense plan', plan.error); return; }
  const host = new HostSession({ balance: B, arena: A, match: plan.match, rules: ARENA_RULES, createBrain, seed: 'def-lift',
    mechs: plan.mechs, selfId: 'h' });
  const sim = host.sim;
  const L = sim.defense.lift;
  const snap = createSnapshot();
  const r = new PacketReader();
  host.step();   // the first rides start on the first tick
  const half = Math.max(1, Math.floor(L.liftTicks / 2));
  for (let k = 0; k < half; k++) host.step();
  const v = host.encodeFor('c1');
  const ok = !!v && r.attach(v.slice().buffer) && decodeSnapshot(r, snap) && snap.defense.lift;
  const errs = [];
  for (let i = 0; ok && i < sim.mechs.length; i++) {
    const q = snap.defense.mech[i];
    if (q.ride !== L.rideTicks[i] || q.bay !== L.bayOf[i]) errs.push(`mech ${i}: ${q.ride}/${q.bay} vs ${L.rideTicks[i]}/${L.bayOf[i]}`);
  }
  const mirror = new ArenaSim({ balance: B, arena: A, match: sim.match, rules: ARENA_RULES, seed: 0 });
  if (ok) mirrorDefenseLift(mirror, snap.defense);
  const ml = mirror.defense.lift;
  const mirrorOk = ok && sim.mechs.every((m, i) => near(mirror.mechs[i].arriving, m.arriving, 1e-9) && m.arriving > 0
    && ml.bayOf[i] === L.bayOf[i] && ml.bayMech[0][L.bayOf[i]] === i);
  check(ok && errs.length === 0 && mirrorOk,
    'C75 (protocol v17): the bunker lift (ride ticks left, bay per mech) travels in the Defense section; the mirror rides along',
    errs.length ? errs.slice(0, 3).join(', ') : `mid-ride ${L.rideTicks[0]} ticks left, bays ${sim.mechs.map((m, i) => L.bayOf[i]).join(', ')}`);
  host.dispose();
  const old = makeDefenseHost('def-nolift');
  old.step();
  const v2 = old.encodeFor('c1');
  check(!!v2 && r.attach(v2.slice().buffer) && decodeSnapshot(r, snap) && snap.defense.present && !snap.defense.lift
    && snap.defense.mech[0].bay === -1 && old.sim.defense.lift === null,
  'C75: a Defense map without a bunker sends no lift (lift 0)');
  old.dispose();
}

/**
 * Defense over the loopback hub with loss: host (scripted) + c1 + c2 (scripted, NetMirror) + 1 bot. Records the host's
 * monsters / waves / building per tick and compares c1's snapshots against the host at the same tick.
 */
function defenseMatch({ seconds, leaveAt = -1, seed = 'def' }) {
  const B = data.defBalance, A = data.defArena;
  const hub = new LoopbackHub({ drop: NET_DEBUG.testDropRate, latencyMs: NET_DEBUG.testLatencyMs, jitterMs: NET_DEBUG.testJitterMs, seed });
  const ids = ['host', 'c1', 'c2'];
  const chans = ids.map((id) => hub.join(id));
  const lobby = coopLobbyOf(DEF_PLAYERS, { 1: 'host', 2: 'c1', 3: 'c2' });
  const plan = planMatch(B, A, lobby, 'host');
  if (!plan.ok) throw new Error(plan.error);
  const start = readStartPayload(JSON.parse(JSON.stringify(startPayload({ seed, lobby, plan, dataHash: dataFingerprint(B, A), hostId: 'host' }))));
  const near0 = (sim, i) => {   // aim of a scripted pilot: the nearest living monster (else the building)
    let best = sim.core, bd = Infinity;
    for (const mo of sim.monsters.list) {
      if (!mo.alive) continue;
      const dd = (mo.x - sim.mechs[i].x) ** 2 + (mo.z - sim.mechs[i].z) ** 2;
      if (dd < bd) { bd = dd; best = mo; }
    }
    return best;
  };
  let host = null;
  host = new HostSession({ balance: B, arena: A, match: plan.match, rules: ARENA_RULES, createBrain,
    seed: start.seed, mechs: start.mechs, channel: chans[0], selfId: 'host',
    localCommand: (cmd, tick, i) => pilot(cmd, tick, host.sim.mechs[i], near0(host.sim, i), 0.3) });
  const match = matchFromStart(B, start);
  const clients = [1, 2].map((k) => {
    const me = start.mechs.find((m) => m.peerId === ids[k]).mech;
    const mirror = new NetMirror({ balance: B, arena: A, match, rules: ARENA_RULES, me, seed: start.seed });
    const client = new ClientSession({ channel: chans[k], hostId: 'host', hz: HZ, round: start.round,
      commandSource: (cmd, tick) => { pilot(cmd, tick, mirror.sim.player, near0(mirror.sim, me), 1.1 * k); mirror.predict(cmd, tick); } });
    return { id: ids[k], me, mirror, client, ch: chans[k], events: 0, left: false, portals: [] };
  });
  // host state per tick (monsters by slot, waves, building) for the comparison at the client's snapshot tick
  const hist = new Map();
  const keep = HZ * 4;
  const cmp = { snapshots: 0, bad: 0, worstPos: 0, maxAlive: 0, firstErr: '', monsterSnaps: 0, waves: 0, seenTick: -1 };
  const frame = NET_DEBUG.testFrameMs, dt = frame / 1000;
  const frames = Math.round(seconds * 1000 / frame);
  let remoteSeen = false;
  for (let f = 0; f < frames; f++) {
    const t = f * dt;
    hub.advance(frame);
    host.update(dt);
    const sim = host.sim;
    if (!hist.has(sim.tick)) {
      hist.set(sim.tick, {
        wave: sim.defense.wave, alive: sim.defense.alive, killedTotal: sim.defense.killedTotal, coreHp: sim.core.hp,
        openPortals: sim.defense.openPortals, openMask: sim.defense.openMask,   // [C24]
        monsters: sim.monsters.list.map((m) => ({ active: m.active, id: m.id, type: m.type, x: m.x, z: m.z })),
      });
      hist.delete(sim.tick - keep);
      cmp.maxAlive = Math.max(cmp.maxAlive, sim.monsters.active);
    }
    for (const c of clients) {
      if (c === clients[1] && leaveAt >= 0 && t >= leaveAt) {
        if (!c.ch.closed) c.ch.leave();
        c.left = true;
        continue;
      }
      c.client.update(dt);
      c.mirror.update(c.client, dt);
      c.events += c.mirror.sim.events.count;
      for (let k = 0; k < c.mirror.sim.events.count; k++) {   // [C24] portal openings that reached the client
        const e = c.mirror.sim.events.list[k];
        if (e.type === EV.PORTAL_OPEN) c.portals.push(e.a);
      }
    }
    if (host.controls[clients[1].me] === CONTROL.REMOTE) remoteSeen = true;
    const s = clients[0].client.latest;
    if (s && s.tick !== cmp.seenTick && hist.has(s.tick)) {
      cmp.seenTick = s.tick;
      const h = hist.get(s.tick), d = s.defense;
      cmp.snapshots++;
      let err = '';
      if (!d.present) err = 'no defense section';
      else if (d.wave !== h.wave || d.alive !== h.alive || d.killedTotal !== h.killedTotal || !near(d.coreHp, h.coreHp, 0.01)) err = 'wave / building';
      else if (d.openPortals !== h.openPortals || d.openMask !== h.openMask) err = `portals ${d.openMask} vs ${h.openMask}`;   // [C24]
      else {
        let any = false;
        for (let i = 0; i < h.monsters.length; i++) {
          const a = h.monsters[i], b = d.monsters[i];
          if (a.active !== b.active || (a.active && (a.id !== b.id || a.type !== b.type))) { err = `monster slot ${i}`; break; }
          if (!a.active) continue;
          any = true;
          cmp.worstPos = Math.max(cmp.worstPos, Math.abs(a.x - b.x), Math.abs(a.z - b.z));
        }
        if (any) cmp.monsterSnaps++;
      }
      if (err) { cmp.bad++; cmp.firstErr ||= `${err} at tick ${s.tick}`; }
      cmp.waves = Math.max(cmp.waves, h.wave);
    }
  }
  return { hub, host, clients, plan, start, match, remoteSeen, cmp };
}

function testDefenseMatch() {
  const t0 = performance.now();
  const m = defenseMatch({ seconds: NET_DEBUG.testDefenseSeconds, leaveAt: NET_DEBUG.testDefenseLeaveAt });
  log(`<span class="dim">     loopback Defense (host + 2 clients + 1 bot, ${NET_DEBUG.testDropRate * 100} % loss): ${NET_DEBUG.testDefenseSeconds} s simulated in ${(performance.now() - t0).toFixed(0)} ms</span>`);
  const [c1, c2] = m.clients;
  const sim = m.host.sim;
  check(sim.mechs.length === DEF_PLAYERS && m.match.coop && sim.mechs.every((x) => x.team === 0) && c1.me === 1 && c2.me === 2
    && m.host.controls[3] === CONTROL.AI, 'Defense: 4 defenders on team 0, clients own mechs 1 and 2, mech 3 a bot', `controls ${m.host.controls.join(',')}`);
  const x = m.cmp;
  check(x.snapshots > 0 && x.monsterSnaps > 0 && x.bad === 0 && x.worstPos <= NET_DEBUG.testMonsterPosM,
    'Defense: the client\'s snapshots = the host\'s monsters, waves and building at the same tick (with loss)',
    `${x.snapshots} snapshots (${x.monsterSnaps} with monsters, up to ${x.maxAlive} alive), wave ${x.waves}, worst position ${x.worstPos.toFixed(3)} m${x.firstErr ? `, ${x.firstErr}` : ''}`);
  check(x.waves >= 1 && sim.defense.killedTotal > 0, 'Defense: waves came and monsters were killed', `wave ${sim.defense.wave}, ${sim.defense.killedTotal} killed`);
  // the mirror: monsters by id, waves, building, own monster stats
  const s = c1.client.latest, ms = c1.mirror.sim, interp = c1.mirror.interp;
  let mirrorOk = !!s && s.defense.present;
  let activeInterp = 0, activeMirror = 0;
  for (let i = 0; mirrorOk && i < ms.monsters.list.length; i++) {
    const a = ms.monsters.list[i], o = interp.monsters[i];
    if (i < interp.monsterCount && o.active) {
      activeInterp++;
      if (!a.active || a.id !== o.id || a.x !== o.x || a.z !== o.z || a.type !== o.snap.type) mirrorOk = false;
    }
    if (a.active) activeMirror++;
  }
  mirrorOk = mirrorOk && activeInterp === activeMirror && ms.monsters.active === activeMirror;
  const own = s ? s.defense.mech[c1.me] : null;
  check(mirrorOk && ms.defense.wave === s.defense.wave && ms.core.hp === s.defense.coreHp && ms.core.alive === s.defense.coreAlive
    && !!own && ms.player.stats.monsterKills === own.monsterKills && ms.player.stats.deaths === own.deaths && c1.events > 0
    && ms.player.stats.monsterKillsMelee === own.monsterKillsMelee && ms.player.stats.partsLost === s.mechs[c1.me].stats.partsLost,   // [C33] v10
  'Defense mirror: monsters interpolated by id into the pool, wave / building / own monster stats from the snapshot',
  `${activeMirror} monsters in the mirror, wave ${ms.defense.wave}, building ${Math.round(ms.core.hp)} HP`);
  // [C24] gradual portals: the mirror's openMask = the snapshot's (= the host's, checked per snapshot above), and the
  // portal openings reach the client once each as PORTAL_OPEN (reliable events)
  const opened = sim.defense.openPortals - portalCount(sim.world.defense, 1, sim.mechs.length);
  const got = c1.portals;
  const portalsOk = !!s && ms.defense.openMask === s.defense.openMask && ms.defense.openPortals === s.defense.openPortals
    && new Set(got).size === got.length && got.length <= opened && got.every((p) => (ms.defense.openMask & (1 << p)) !== 0)
    && (opened === 0 || got.length > 0);
  check(portalsOk, 'Defense: open portals (openMask) on the client = host, PORTAL_OPEN arrives once per portal',
    `host opened ${opened} more (mask ${sim.defense.openMask}), client mask ${ms.defense.openMask}, events for portals [${got.join(',')}]`);
  check(m.remoteSeen && c2.left && m.host.controls[c2.me] === CONTROL.AI && !m.host.clients.get('c2').connected,
    'Defense: a client that left is taken over by a bot ally');
  const st = c1.client.stats();
  log(`<span class="dim">     Defense client in: ${kb(st.bytesIn / NET_DEBUG.testDefenseSeconds)} average (4 mechs + monsters + events), last window ${kb(st.rate.bytesIn)}</span>`);
  const a = defenseMatch({ seconds: NET_DEBUG.testDefenseDetSeconds }), b = defenseMatch({ seconds: NET_DEBUG.testDefenseDetSeconds });
  check(a.host.sim.stateHash() === b.host.sim.stateHash() && a.host.sim.defense.killedTotal === b.host.sim.defense.killedTotal,
    'Defense loopback match is deterministic', `hash ${a.host.sim.stateHash()}`);
  for (const y of [m, a, b]) { for (const c of y.clients) c.client.dispose(); y.host.dispose(); }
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

/**
 * [C54] Magazine refill: the host's mech fires a short burst with both arms, then idles; a free-running ClientPredictor
 * of it (same commands) holds the same rounds in every magazine on every tick, through the delay and every refill step.
 */
function testMagazineRefill() {
  const T = REFILL_TEST;
  const fill = (cmd, tick) => {
    clearCommand(cmd);
    const held = tick >= T.holdFrom && tick < T.holdTo;
    cmd.fireLeft = held; cmd.fireRight = held;
  };
  let cmdTick = -1;
  const host = makeHost({ lobby: lobbyOf([1, 1], { 1: 'h' }), hostId: 'h', seed: 'refill',
    localCommand: (cmd, tick, i) => { if (i === 0) { fill(cmd, tick); cmdTick = tick; } } });
  const pred = new ClientPredictor({ world: host.sim.world, rules, mechs: host.sim.mechs, me: 0 });
  const pcmd = createNetCommand();
  const hm = host.sim.mechs[0], pm = pred.mech;
  let refills = 0, compared = 0, lastTick = -1, firstBad = '';
  for (let i = 0; i < T.ticks; i++) {
    cmdTick = -1;
    host.step();
    if (cmdTick < 0) continue;   // no command for the host's mech this tick (not playing)
    const ev = host.sim.events;
    for (let k = 0; k < ev.count; k++) if (ev.list[k].type === EV.AMMO_REFILL && ev.list[k].b === 0) refills++;
    fill(pcmd, cmdTick);
    pred.step(pcmd, cmdTick);
    pred.drainShots(() => {});
    // a bot's hit that took an arm / the mech: the predictor only learns that from a snapshot - stop comparing
    if (!hm.alive || hm.arms.some((a) => !a.alive)) break;
    compared++; lastTick = cmdTick;
    for (let k = 0; k < hm.arms.length && !firstBad; k++) {
      if (hm.arms[k].ammo !== pm.arms[k].ammo) firstBad = `arm ${k} @${cmdTick}: host ${hm.arms[k].ammo}, predicted ${pm.arms[k].ammo}`;
    }
  }
  const hasRefill = hm.arms.some((a) => a.weapon.refillStep > 0);
  check(hasRefill && refills > 0 && lastTick >= T.holdTo && !firstBad,
    'magazine refill: the predictor holds the host\'s rounds on every tick (delay and refill steps)',
    `${refills} refill steps on the host, ${compared} ticks compared${firstBad ? `, first difference ${firstBad}` : ''}`);
  host.dispose();
}

/**
 * [C60] Service at the building (protocol v14): the host's mech (arm broken, in the zone) presses `service` while it
 * keeps pushing forward, turning and firing; a free-running ClientPredictor of it (same commands, same broken arm) keeps
 * the same position, service state and restored arm on every tick. Then the codec: servicing / serviceHeld per mech.
 */
function testService() {
  const T = SERVICE_TEST;
  const B = { ...data.balance, defense: { ...data.defense, core: { ...data.defense.core, hp: 1e9 },
    waves: { ...data.defense.waves, firstBreak: 1e6 } } };   // the building cannot fall, no wave comes
  const lobby = coopLobbyOf(1, { 1: 'h' }, false);
  const plan = planMatch(B, data.defArena, lobby, 'h');
  if (!plan.ok) throw new Error(plan.error);
  const fill = (cmd, tick) => {
    clearCommand(cmd);
    cmd.throttle = 1; cmd.strafe = 0.5; cmd.sprint = true; cmd.turn = 0.4; cmd.fireLeft = true; cmd.fireRight = true;
    cmd.service = tick >= T.pressFrom && tick < T.pressTo;
  };
  let cmdTick = -1;
  const host = new HostSession({ balance: B, arena: data.defArena, match: plan.match, rules: ARENA_RULES, createBrain, seed: 'svc',
    mechs: plan.mechs, selfId: 'h', localCommand: (cmd, tick, i) => { if (i === 0) { fill(cmd, tick); cmdTick = tick; } } });
  const sim = host.sim;
  const pred = new ClientPredictor({ world: sim.world, rules: ARENA_RULES, mechs: sim.mechs, me: 0 });
  const pcmd = createNetCommand();
  const hm = sim.mechs[0], pm = pred.mech;
  const core = sim.world.defense.core;
  const ax = hm.arms.findIndex((a) => a.weapon.magazine > 0);
  const pi = hm.arms[ax].mount.part;
  for (const m of [hm, pm]) {   // in the zone (half its radius off the building's south wall), the arm broken
    m.x = m.prevX = core.x; m.z = m.prevZ = core.maxZ + sim.world.defense.service.radius / 2;
    m.partHp[pi] = 0; m.arms[ax].alive = false;
  }
  let compared = 0, firstBad = '', started = -1, restored = -1, hostRestored = false, maxMove = 0;
  let x0 = 0, z0 = 0;   // where the service started
  for (let i = 0; i < T.ticks; i++) {
    cmdTick = -1;
    host.step();
    if (cmdTick < 0) continue;
    for (let k = 0; k < sim.events.count; k++) {
      const e = sim.events.list[k];
      if (e.type === EV.SERVICE_START && e.a === 0 && started < 0) { started = cmdTick; x0 = e.x; z0 = e.z; }
      if (e.type === EV.ARM_RESTORED && e.a === 0) hostRestored = true;
    }
    fill(pcmd, cmdTick);
    pred.step(pcmd, cmdTick);
    pred.drainShots(() => {});
    if (restored < 0 && pm.arms[ax].alive) restored = cmdTick;
    if (hm.servicing) maxMove = Math.max(maxMove, Math.hypot(hm.x - x0, hm.z - z0));
    compared++;
    if (!firstBad && (Math.abs(hm.x - pm.x) > 1e-9 || Math.abs(hm.z - pm.z) > 1e-9 || Math.abs(angleDiff(hm.legYaw, pm.legYaw)) > 1e-9
      || hm.servicing !== pm.servicing || hm.arms[ax].alive !== pm.arms[ax].alive || hm.arms[ax].ammo !== pm.arms[ax].ammo)) {
      firstBad = `@${cmdTick}: host (${hm.x.toFixed(3)}, ${hm.z.toFixed(3)}) servicing ${hm.servicing} arm ${hm.arms[ax].alive}, `
        + `predicted (${pm.x.toFixed(3)}, ${pm.z.toFixed(3)}) ${pm.servicing} ${pm.arms[ax].alive}`;
    }
  }
  check(started === T.pressFrom && hostRestored && restored > started && !firstBad && maxMove < 1e-9,
    'C60 service: client prediction and host agree on the own mech (stands while pushing forward, same service state, restored arm)',
    `${compared} ticks compared, service from tick ${started}, arm back at ${restored}${firstBad ? `, first difference ${firstBad}` : ''}`);
  host.dispose();
  // codec: servicing / serviceHeld travel per mech
  const h2 = makeDefenseHost('svc-codec');
  h2.update(h2.dt);
  h2.sim.mechs[1].servicing = true; h2.sim.mechs[1].serviceHeld = true; h2.sim.mechs[2].serviceHeld = true;
  const snap = createSnapshot();
  const r = new PacketReader();
  const v = h2.encodeFor('c1');
  const ok = !!v && r.attach(v.slice().buffer) && decodeSnapshot(r, snap);
  const s = snap.mechs;
  check(ok && s[1].servicing && s[1].serviceHeld && !s[2].servicing && s[2].serviceHeld && !s[0].servicing && !s[0].serviceHeld,
    'C60 (protocol v14): servicing / serviceHeld per mech in the snapshot');
  h2.dispose();
}

/** [C74] Build part of a decoded snapshot vs. the host's simulation (errors as strings) */
function compareBuild(sim, b, me) {
  const errs = [];
  if (!b.present) return ['no build part'];
  const d = sim.defense;
  // points are personal: only the recipient's own travel (earned / spent with the crystal block)
  if (b.ownIndex !== me || !near(b.points, d.points[me], 0.006)) errs.push('own points');
  if (b.crystalsPresent && (!near(b.earned, d.pointsEarned[me], 0.006) || !near(b.spent, Math.max(0, d.pointsSpent[me]), 0.006))) {
    errs.push('own earned / spent');
  }
  const st = sim.structures;
  if (b.structureNextId !== st.nextId) errs.push('structure nextId');
  for (let i = 0; i < st.list.length; i++) {
    const s = st.list[i], q = b.structures[i];
    if (s.active !== q.active) { errs.push(`structure ${i} active`); continue; }
    if (!s.active) continue;
    if (q.id !== s.id || q.type !== s.type || q.owner !== s.owner || q.rot !== s.rot || q.done !== s.done || q.builder !== s.builder
      || !near(q.x, s.x, 0.006) || !near(q.z, s.z, 0.006)) errs.push(`structure ${i} identity`);
    if (!near(q.hp, s.hp, 0.11) || !near(q.progress, s.progress, 0.5 / 255 + 1e-9)) errs.push(`structure ${i} hp / progress`);
  }
  if (!b.crystalsPresent) return errs;   // crystals only every CRYSTAL_SNAP_SECONDS
  const pool = sim.crystals;
  if (b.crystalNextId !== pool.nextId) errs.push('crystal nextId');
  for (let i = 0; i < pool.list.length; i++) {
    const c = pool.list[i], q = b.crystals[i];
    if (c.active !== q.active) { errs.push(`crystal ${i} active`); continue; }
    if (!c.active) continue;
    if (q.id !== c.id || !near(q.x, c.x, 0.051) || !near(q.z, c.z, 0.051) || !near(q.points, c.points, 0.006)
      || !near(q.life, c.life, 0.051)) errs.push(`crystal ${i}`);
  }
  return errs;
}

/**
 * [C74] Building in a network match: the host and the client's prediction agree on the own mech (stands while building,
 * no shots, interrupted by moving, collides with the structure), the snapshot carries structures, points and crystals
 * (codec + mirror), the build command travels exactly.
 */
function testBuild() {
  const T = BUILD_TEST;
  // command codec: the build fields survive the wire (cm), garbage becomes "nothing"
  const q = createNetCommand();
  q.buildOp = BUILD_OP.BUILD; q.buildType = 1; q.buildRot = 3; q.buildX = 12.3456; q.buildZ = -7.891;
  quantizeCommand(q);
  const g = createNetCommand();
  g.buildOp = 9; g.buildType = 1.5; g.buildX = NaN; g.buildTarget = 'x';
  quantizeCommand(g);
  const t2 = createNetCommand();
  t2.buildOp = BUILD_OP.REPAIR; t2.buildTarget = 17;
  quantizeCommand(t2);
  check(q.buildOp === BUILD_OP.BUILD && q.buildType === 1 && q.buildRot === 3 && near(q.buildX, 12.35, 1e-9) && near(q.buildZ, -7.89, 1e-9)
    && g.buildOp === 0 && g.buildType === 0 && g.buildX === 0 && g.buildTarget === -1 && t2.buildOp === BUILD_OP.REPAIR && t2.buildTarget === 17,
  'C74 (protocol v16): the build command travels (op, type, rotation, position in cm, target slot), garbage = no op',
  `x ${q.buildX}, z ${q.buildZ}`);

  // the building cannot fall, no wave comes (monsters would push the mechs); crystals are dropped by hand
  const D = data.defBalance.defense;
  const B = { ...data.defBalance, defense: { ...D, core: { ...D.core, hp: 1e9 }, waves: { ...D.waves, firstBreak: 1e6 } } };
  const plan = planMatch(B, data.defArena, coopLobbyOf(DEF_PLAYERS, { 2: 'c1' }), 'h');
  if (!plan.ok) throw new Error(plan.error);
  const host = new HostSession({ balance: B, arena: data.defArena, match: plan.match, rules: ARENA_RULES, createBrain, seed: 'c74-build',
    mechs: plan.mechs, selfId: 'h' });
  const sim = host.sim;
  const c = host.clients.get('c1');
  const me = c.mechIndex;
  const humanByMatch = sim.defense.human[me] === 1;   // Uint8Array 0 / 1 (crystals.js); fixed by the coordinator after re-verify 2   // review D6: derived from the match (planMatch: a peer = human)
  c.started = true;
  const mirror = new ArenaSim({ balance: B, arena: data.defArena, match: sim.match, rules: ARENA_RULES, seed: 0 });
  // the predictor collides with the mirror's world, as NetMirror (its structures come by snapshot, the host's are ahead)
  const pred = new ClientPredictor({ world: mirror.world, rules: ARENA_RULES, mechs: sim.mechs, me });
  const hm = sim.mechs[me], pm = pred.mech;
  for (const m of [hm, pm]) { m.x = m.prevX = T.at.x; m.z = m.prevZ = T.at.z; m.legYaw = m.prevLegYaw = 0; m.twist = m.prevTwist = 0; }
  sim.defense.points[me] = 100;
  const hist = new CommandHistory(NET_SESSION.cmdBufferTicks);
  const history = { commandAt: (t) => hist.at(t), cmdTick: 0 };
  for (let i = 0; i < 6; i++) dropCrystal(sim, -40 + i * 3.7, 60.25, 1 + i * 0.5);   // a few crystals for the codec
  const pressed = T.wall1.z + data.defBalance.defense.build.structures.wall.d / 2 + ARENA_RULES.mech.radius;   // z against wall 1
  const snap = createSnapshot();
  const r = new PacketReader();
  const pending = [];   // [{ tick, bytes }] snapshots on their way to the client
  const cmd = createNetCommand();
  let wall1 = -1, shots = 0, started = 0, interrupted = false, refunded = false, demolished = false, collided = false;
  let rested = false, compared = 0, firstBad = '', codecErrs = '', mirrorErrs = '', decoded = 0, graceUntil = -1;
  for (let i = 0; i < T.ticks; i++) {
    const t = sim.tick + 1;   // the tick host.step() simulates (the ring slot is read for it, as HostSession.receive fills it)
    clearCommand(cmd);
    cmd.aimYaw = 0;
    const fire = t >= T.build1 && t < T.build1 + T.fireTicks;   // held while building wall 1: no shot may come
    cmd.fireLeft = fire; cmd.fireRight = fire;
    if (t >= T.build1 && t < T.build1Off) { cmd.buildOp = BUILD_OP.BUILD; cmd.buildType = 0; cmd.buildX = T.wall1.x; cmd.buildZ = T.wall1.z; }
    if (t >= T.build2 && t < T.build2Off) { cmd.buildOp = BUILD_OP.BUILD; cmd.buildType = 0; cmd.buildX = T.wall2.x; cmd.buildZ = T.wall2.z; }
    if (t >= T.move && t < T.stop) cmd.throttle = 1;
    if (t >= T.demolish && t < T.demolishOff) { cmd.buildOp = BUILD_OP.DEMOLISH; cmd.buildTarget = wall1; }
    quantizeCommand(cmd);
    const slot = hist.slot(t); copyCommand(cmd, slot); slot.tick = t;
    const ring = c.ring[t % c.ring.length]; copyCommand(cmd, ring); ring.tick = t;   // as HostSession.receive
    history.cmdTick = t;
    pred.step(cmd, t);
    pred.drainShots(() => {});
    host.step();
    for (let k = 0; k < sim.events.count; k++) {
      const e = sim.events.list[k];
      if (e.type === EV.FIRE && e.b === me) shots++;
      if (e.type === EV.BUILD_START && e.a === me) { started++; if (wall1 < 0) wall1 = e.b; graceUntil = t + T.lag; }
      if (e.type === EV.WORK_END && e.a === me) graceUntil = t + T.lag;   // the end comes by snapshot (a move: predicted)
      if (e.type === EV.WORK_END && e.a === me && e.b === 2) interrupted = true;   // WORK_END.MOVE
      if (e.type === EV.STRUCTURE_REMOVED && e.d === me && e.b === 0) refunded = true;
      if (e.type === EV.STRUCTURE_REMOVED && e.d === me && e.b === 1) demolished = true;
    }
    if (t === T.stop - 1 && wall1 >= 0 && sim.structures.list[wall1].active) collided = Math.abs(hm.z - pressed) < 0.2;   // stopped by it
    if (t === T.demolish - 1) rested = hm.speed === 0 && hm.strafeSpeed === 0;   // the test's premise (BUILD_TEST)
    const v = host.encodeFor('c1');
    if (v) pending.push({ tick: t, bytes: v.slice() });
    while (pending.length > 0 && pending[0].tick <= t - T.lag) {
      const p = pending.shift();
      if (!(r.attach(p.bytes.buffer) && decodeSnapshot(r, snap))) { codecErrs = codecErrs || `@${p.tick} decode`; continue; }
      decoded++;
      mirrorStructures(mirror, snap.defense.build);   // before the replay, as NetMirror.update
      pred.reconcile(snap, history);
      mirrorCrystals(mirror, snap.defense.build);
    }
    // the build part of this tick's snapshot vs the host now
    if (v && r.attach(v.slice().buffer) && decodeSnapshot(r, snap)) {
      const errs = compareBuild(sim, snap.defense.build, me);
      if (errs.length && !codecErrs) codecErrs = `@${t}: ${errs.slice(0, 3).join(', ')}`;
    }
    compared++;
    const workOk = t <= graceUntil || (hm.work > 0) === (pm.work > 0);   // start / done are not predicted (one round trip)
    // the replay after a reconcile starts from the snapshot's quantised pose (cm, cm/s: NET_QUANT): mm differences while
    // moving are the wire, not the prediction (QA 2026-12-11: 3 mm at tick 103) - until the first move exactly
    const tol = t < T.move ? 1e-6 : T.posTolCm / NET_QUANT.posScale;
    if (!firstBad && (Math.abs(hm.x - pm.x) > tol || Math.abs(hm.z - pm.z) > tol || !workOk)) {
      firstBad = `@${t}: host (${hm.x.toFixed(3)}, ${hm.z.toFixed(3)}) work ${hm.work}, predicted (${pm.x.toFixed(3)}, ${pm.z.toFixed(3)}) work ${pm.work}`;
    }
  }
  // mirror vs host at the last applied snapshot: same structures (boxes in its obstacles), same points
  const hs = sim.structures, ms = mirror.structures;
  for (let i = 0; i < hs.list.length; i++) {
    if (hs.list[i].active !== ms.list[i].active) mirrorErrs = `structure ${i}`;
  }
  const boxes = (s) => s.world.arena.obstacles.filter((o) => o.structure !== undefined).length;
  if (boxes(sim) !== boxes(mirror)) mirrorErrs = `boxes ${boxes(sim)} vs ${boxes(mirror)}`;
  if (!near(mirror.defense.points[me], sim.defense.points[me], 0.006)) mirrorErrs = 'points';
  check(started === 2 && shots === 0 && interrupted && refunded && demolished && collided && rested && humanByMatch && !firstBad,
    'C74: host and client prediction agree on the own mech while building (stands, no shot, a move interrupts with a refund, the wall blocks it, demolish)',
    `${compared} ticks, ${started} builds, shots ${shots}, rested ${rested}, human ${humanByMatch}${firstBad ? `, first difference ${firstBad}` : ''}`);
  check(decoded > 0 && !codecErrs, 'C74 (protocol v16): structures, points and crystals in the snapshot = host within quantisation',
    codecErrs || `${decoded} snapshots`);
  check(!mirrorErrs, 'C74: the client mirror holds the same structures (boxes in its obstacles) and points as the host', mirrorErrs);
  // the start option: building off in the lobby -> the payload -> the client's match; the host's simulation builds nothing
  const offLobby = { ...coopLobbyOf(DEF_PLAYERS, { 1: 'h', 2: 'c1' }), defenseBuild: false };
  const offPlan = planMatch(data.defBalance, data.defArena, offLobby, 'h');
  const offStart = offPlan.ok ? readStartPayload(JSON.parse(JSON.stringify(startPayload({ seed: 'off', lobby: offLobby, plan: offPlan,
    dataHash: dataFingerprint(offPlan.balance, data.defArena), hostId: 'h' })))) : null;
  const offMatch = offStart ? matchFromStart(startBalance(data.defBalance, null, offStart), offStart) : null;
  const onPlan = planMatch(data.defBalance, data.defArena, coopLobbyOf(DEF_PLAYERS, { 1: 'h', 2: 'c1' }), 'h');
  const offHost = offPlan.ok ? new HostSession({ balance: data.defBalance, arena: data.defArena, match: offPlan.match, rules: ARENA_RULES,
    createBrain, seed: 'off', mechs: offPlan.mechs, selfId: 'h' }) : null;
  check(offPlan.ok && offPlan.match.defenseBuild === false && offStart?.defenseBuild === false && offMatch?.defenseBuild === false
    && onPlan.ok && onPlan.match.defenseBuild === true && offHost && offHost.sim.structures === null && offHost.sim.crystals === null,
  'C74: the start option defenseBuild (lobby -> start payload -> client match) - off = no structures, points or crystals',
  `plan ${offPlan.match?.defenseBuild}, payload ${offStart?.defenseBuild}, client ${offMatch?.defenseBuild}`);
  offHost?.dispose();
  // crystals: a full pool of them still fits the snapshot, ids travel exactly
  for (let i = 0; i < sim.crystals.capacity; i++) dropCrystal(sim, -60 + i * 0.5, 40, 3.25);
  for (let k = 0; k < HZ && !crystalsDue(sim); k++) host.step();   // a snapshot with the crystal block
  const v = host.encodeFor('c1');
  const okC = !!v && r.attach(v.slice().buffer) && decodeSnapshot(r, snap) && compareBuild(sim, snap.defense.build, me).length === 0 && snap.defense.build.crystalsPresent;
  check(okC, 'C74: a full crystal pool travels in the snapshot', v ? `${host.writer.pos} B snapshot` : 'snapshot too big');
  host.dispose();
}

/**
 * [C78] Upgrades in a network match: the command's upgrade travels (garbage = none), the client's purchases reach the host
 * through its command ring, the snapshot carries the own levels and the open levels, the client's mirror and predicted copy
 * get the host's factors; the Defense options go lobby -> start payload -> client match (missing = on, garbage refused).
 */
function testUpgrades() {
  const q = createNetCommand();
  q.upgrade = 3;
  quantizeCommand(q);
  const g = createNetCommand();
  g.upgrade = 9;
  quantizeCommand(g);
  const h = createNetCommand();
  h.upgrade = 1.5;
  quantizeCommand(h);
  check(q.upgrade === 3 && g.upgrade === 0 && h.upgrade === 0,
    'C78 (protocol v18): the command\'s upgrade (branch + 1) travels, garbage = no purchase', `3 -> ${q.upgrade}, 9 -> ${g.upgrade}`);

  // host + client c1: nothing comes, the building cannot fall; levels open by hand (the boss path: dev/sim-test)
  const D = data.defBalance.defense;
  const B = { ...data.defBalance, defense: { ...D, core: { ...D.core, hp: 1e9 }, waves: { ...D.waves, firstBreak: 1e6 } } };
  const plan = planMatch(B, data.defArena, coopLobbyOf(DEF_PLAYERS, { 2: 'c1' }), 'h');
  if (!plan.ok) throw new Error(plan.error);
  const host = new HostSession({ balance: B, arena: data.defArena, match: plan.match, rules: ARENA_RULES, createBrain, seed: 'c78-upg',
    mechs: plan.mechs, selfId: 'h' });
  const sim = host.sim;
  const c = host.clients.get('c1');
  const me = c.mechIndex;
  c.started = true;
  const mirror = new ArenaSim({ balance: B, arena: data.defArena, match: sim.match, rules: ARENA_RULES, seed: 0 });
  const pred = new ClientPredictor({ world: mirror.world, rules: ARENA_RULES, mechs: sim.mechs, me });
  const u = sim.upgrades;
  const nb = u ? u.branches : 0;
  sim.defense.points[me] = 500;
  if (u) u.unlocked = Math.min(u.def.maxLevel, 4);
  const presses = [[5, 1], [9, 1], [13, nb], [17, 2]];   // tick -> branch + 1 (held 2 ticks, released between)
  const cmd = createNetCommand();
  let bought = 0;
  for (let t = sim.tick + 1, end = t + 24; t < end; t++) {
    clearCommand(cmd);
    cmd.upgrade = 0;
    for (const [at, op] of presses) if (t >= at && t < at + 2) cmd.upgrade = op;
    quantizeCommand(cmd);
    const ring = c.ring[t % c.ring.length]; copyCommand(cmd, ring); ring.tick = t;   // as HostSession.receive
    host.step();
    for (let k = 0; k < sim.events.count; k++) if (sim.events.list[k].type === EV.UPGRADE && sim.events.list[k].a === me) bought++;
  }
  const snap = createSnapshot();
  const r = new PacketReader();
  const v = host.encodeFor('c1');
  const ok = !!u && !!v && r.attach(v.slice().buffer) && decodeSnapshot(r, snap) && snap.defense.build.present;
  if (ok) {
    mirrorCrystals(mirror, snap.defense.build);
    mirrorUpgrades(mirror, snap.defense.build, pred.mech);
  }
  const errs = [];
  const hm = sim.mechs[me], mm = mirror.mechs[me], pm = pred.mech;
  for (let b = 0; ok && b < nb; b++) {
    if (upgradeLevel(mirror, me, b) !== upgradeLevel(sim, me, b)) errs.push(`branch ${b}: ${upgradeLevel(mirror, me, b)} vs ${upgradeLevel(sim, me, b)}`);
  }
  if (ok && mirror.upgrades.unlocked !== u.unlocked) errs.push(`unlocked ${mirror.upgrades.unlocked} vs ${u.unlocked}`);
  if (ok && !near(mirror.defense.points[me], sim.defense.points[me], 0.006)) errs.push('points');
  for (const [name, m] of [['mirror', mm], ['predicted', pm]]) {
    for (const k of ['damage', 'fireRate', 'lockTime', 'shield']) if (pilotOf(m)[k] !== pilotOf(hm)[k]) errs.push(`${name} ${k}`);
    if (upgradeCooling(m) !== upgradeCooling(hm)) errs.push(`${name} cooling`);
    if (upgradeShotHeat(m) !== upgradeShotHeat(hm)) errs.push(`${name} heat per shot`);   // [C78] cooling = both
  }
  check(ok && bought === presses.length && errs.length === 0 && upgradeLevel(sim, me, 0) === 2,
    'C78 (protocol v18): purchases of the client reach the host; client and host agree on levels, open levels, points and factors',
    errs.length ? errs.slice(0, 3).join(', ') : `bought ${bought}, levels ${Array.from({ length: nb }, (_, b) => upgradeLevel(sim, me, b)).join('/')}, points ${sim.defense.points[me]}`);
  host.dispose();

  // the Defense options: lobby -> plan -> start payload -> client match (missing = on; a non-boolean = invalid payload)
  const lob = { ...coopLobbyOf(DEF_PLAYERS, { 1: 'h', 2: 'c1' }), defenseDeathWipe: false };
  const p2 = planMatch(data.defBalance, data.defArena, lob, 'h');
  const raw = p2.ok ? startPayload({ seed: 'opt', lobby: lob, plan: p2, dataHash: dataFingerprint(p2.balance, data.defArena), hostId: 'h' }) : null;
  const st = raw ? readStartPayload(JSON.parse(JSON.stringify(raw))) : null;
  const cm = st ? matchFromStart(startBalance(data.defBalance, null, st), st) : null;
  const missing = raw ? readStartPayload({ ...JSON.parse(JSON.stringify(raw)), defenseDeathWipe: undefined, defenseRespawnBetweenWaves: undefined }) : null;
  const broken = raw ? readStartPayload({ ...JSON.parse(JSON.stringify(raw)), defenseRespawnBetweenWaves: 'yes' }) : 'x';
  check(p2.ok && p2.match.defenseDeathWipe === false && p2.match.defenseRespawnBetweenWaves === true
    && raw?.defenseDeathWipe === false && raw?.defenseRespawnBetweenWaves === true
    && cm?.defenseDeathWipe === false && cm?.defenseRespawnBetweenWaves === true && cm?.defenseBuild === true
    && missing?.defenseDeathWipe === true && missing?.defenseRespawnBetweenWaves === true && broken === null,
  'C78: the Defense options travel lobby -> start payload -> client match (missing = on, garbage refused)',
  `plan ${p2.match?.defenseDeathWipe}/${p2.match?.defenseRespawnBetweenWaves}, client ${cm?.defenseDeathWipe}/${cm?.defenseRespawnBetweenWaves}`);
}

/** [C79] protocol v19: 'ready' in the command (bit 7 of the upgrade byte), the host's countdown and ready state in the snapshot */
function testReady() {
  // codec: ready + upgrade share a byte and both survive; garbage ready = false
  const w = createPacketWriter();
  const r = new PacketReader();
  const hist = new CommandHistory(NET_SESSION.cmdHistoryTicks);
  const pkt = createCommandPacket();
  const cases = [[true, 3], [false, 3], [true, 0], [false, 0], ['yes', 2]];
  let bad = 0;
  for (let k = 0; k < cases.length; k++) {
    const tick = k + 1;
    const c = hist.slot(tick);
    clearCommand(c);
    c.tick = tick;
    c.ready = cases[k][0];
    c.upgrade = cases[k][1];
    const v = encodeCommands(w, { round: 1, ackSnapTick: 0, ackEventTick: 0, stamp: 0 }, hist, tick, 1);
    if (!r.attach(v.slice().buffer) || !decodeCommands(r, pkt)) { bad++; continue; }
    const d = pkt.cmds[pkt.count - 1];
    if (d.ready !== (cases[k][0] === true) || d.upgrade !== cases[k][1]) bad++;
  }
  const cp = createNetCommand();
  copyCommand({ ...createNetCommand(), ready: true }, cp);
  check(bad === 0 && cp.ready === true, 'C79 (protocol v19): the command\'s ready travels with the upgrade byte (garbage = not ready)', `${bad} mismatches`);

  // host + client c1 with the data's first countdown (45 s); the host presses first, the client later
  const D = data.defense;
  const B = { ...data.balance, defense: { ...D, core: { ...D.core, hp: 1e9 } } };
  let hostReady = false;
  const plan = planMatch(B, data.defArena, coopLobbyOf(DEF_PLAYERS, { 1: 'h', 2: 'c1' }), 'h');   // the host has a slot (Lobby.js)
  if (!plan.ok) throw new Error(plan.error);
  const host = new HostSession({ balance: B, arena: data.defArena, match: plan.match, rules: ARENA_RULES, createBrain, seed: 'c79-ready',
    mechs: plan.mechs, selfId: 'h', localCommand: (cmd) => { clearCommand(cmd); cmd.ready = hostReady; } });
  const sim = host.sim;
  const c = host.clients.get('c1');
  const me = c.mechIndex;
  c.started = true;
  const cmd = createNetCommand();
  const feed = (ready) => {
    const t = sim.tick + 1;
    clearCommand(cmd);
    cmd.upgrade = 0;
    cmd.ready = ready;
    quantizeCommand(cmd);
    const ring = c.ring[t % c.ring.length]; copyCommand(cmd, ring); ring.tick = t;   // as HostSession.receive
    host.step();
  };
  const first = sim.defense.timer;
  const humans = sim.defense.readyHumans;
  feed(false);        // [C79 review V1] everyone sends a not-ready command first (armed)
  hostReady = true;
  for (let k = 0; k < HZ; k++) feed(false);
  const hostOnly = sim.defense.timer;
  const maskHost = sim.defense.readyMask;
  feed(true);
  const after = sim.defense.timer;
  const snap = createSnapshot();
  const v = host.encodeFor('c1');
  const ok = !!v && r.attach(v.slice().buffer) && decodeSnapshot(r, snap) && snap.defense.present;
  const errs = [];
  if (!ok) errs.push('no snapshot');
  else {
    if (snap.defense.readyMask !== sim.defense.readyMask || snap.defense.readyHumans !== sim.defense.readyHumans) {
      errs.push(`ready ${snap.defense.readyMask}/${snap.defense.readyHumans} vs ${sim.defense.readyMask}/${sim.defense.readyHumans}`);
    }
    if (!near(snap.defense.timer, sim.defense.timer, 0.0011)) errs.push(`timer ${snap.defense.timer} vs ${sim.defense.timer}`);
  }
  const twoHumans = ((humans >> me) & 1) === 1 && ((humans >> sim.playerIndex) & 1) === 1 && humans === ((1 << me) | (1 << sim.playerIndex));
  check(first === D.waves.firstBreak && twoHumans && maskHost === (1 << sim.playerIndex) && hostOnly > D.waves.readyBreak
    && after <= D.waves.readyBreak && errs.length === 0,
  'C79 (protocol v19): the client\'s ready reaches the host (bots not counted); the countdown / ready state match on both sides',
  errs.length ? errs.join(', ') : `humans ${humans}, ${first} s -> host ready ${hostOnly.toFixed(1)} s -> both ${after.toFixed(2)} s`);

  // [C79 review V1] restart after both were ready: the host repeats the client's last (ready) command until its first
  // packet of the new round - that must not count; the new round's not-ready command arms it, then ready counts
  host.restart('c79-ready-2');
  c.started = true;
  hostReady = false;
  for (let k = 0; k < 3; k++) host.step();   // no packet yet: c.last (still ready) repeated
  const staleMask = sim.defense.readyMask, staleTimer = sim.defense.timer;
  feed(false);
  hostReady = true;
  feed(true);
  const again = sim.defense.timer;
  check(staleMask === 0 && staleTimer > D.waves.readyBreak && sim.defense.readyMask === ((1 << me) | (1 << sim.playerIndex))
    && again <= D.waves.readyBreak,
  'C79: after a restart the client\'s repeated last-round ready does not count; ready again after a not-ready command',
  `stale mask ${staleMask} (${staleTimer.toFixed(1)} s), then mask ${sim.defense.readyMask} (${again.toFixed(2)} s)`);
  host.dispose();

  // [C79 QA] a dropped player (the AI drives its mech: CONTROL.DROPPED) is not waited for; back, it counts again
  let host2Ready = false;
  const host2 = new HostSession({ balance: B, arena: data.defArena, match: plan.match, rules: ARENA_RULES, createBrain, seed: 'c79-drop',
    mechs: plan.mechs, selfId: 'h', localCommand: (cmd) => { clearCommand(cmd); cmd.ready = host2Ready; } });
  const s2 = host2.sim;
  const c2 = host2.clients.get('c1');
  const me2 = c2.mechIndex;
  c2.started = true;
  const hostBit = 1 << s2.playerIndex;
  host2.step();   // not ready yet (armed)
  host2Ready = true;
  host2.step();   // host ready, the client present but not ready
  const waits = s2.defense.timer > D.waves.readyBreak && s2.defense.readyHumans === (hostBit | (1 << me2));
  host2.controls[me2] = CONTROL.DROPPED;
  host2.step();
  const dropHumans = s2.defense.readyHumans;
  const dropTimer = s2.defense.timer;
  check(waits && dropHumans === hostBit && dropTimer <= D.waves.readyBreak,
    'C79: a dropped player (AI-driven, CONTROL.DROPPED) is left out of "everyone ready" (host alone ready -> readyBreak)',
    `present: humans ${(hostBit | (1 << me2))}, dropped: humans ${dropHumans}, timer ${dropTimer.toFixed(2)} s`);
  host2.dispose();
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
  // [C67] bots even the teams out: 1 v 2 with bots = 2 v 2 (slots 1 host, 2 bot, 5 c1, 6 bot)
  check(!!back && back.mechs.length === 4 && back.mechs[2].peerId === 'c1' && back.mechs[1].bot && back.mechs[3].bot
    && back.dataHash === hash,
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
  // [C16] the host pilot's level (lv): optional, a bad one is dropped (0 = not shown), never refuses the room
  const withLv = gameContent({ code: 'ABCDE', host: 'Kapitán', mode: 'duel', a: 1, b: 1, n: 1, lv: 12 });
  const noLv = gameContent({ code: 'ABCDE', host: 'Me', mode: 'duel', a: 1, b: 1, n: 1, lv: 0 });
  const badLv = [999, -1, 2.5, '7', null].map((lv) => parseGameEntry({ ...good, lv }));
  check(withLv?.lv === 12 && parseGameEntry(withLv)?.lv === 12 && !!noLv && !('lv' in noLv) && parseGameEntry(noLv)?.lv === 0
    && e.lv === 0 && badLv.every((x) => !!x && x.lv === 0),
  'C16: the host pilot level travels in the game list (lv 1..maxLevelCap), missing / bad = 0, the room stays listed');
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

/** [C16] pilots in the lobby: shape cleaning, the host's check, pilotMods in the patched balance, "no pilot bonuses", payload size */
function testPilots() {
  const prog = data.progression;
  const cat = data.catalog;
  const good = data.startLoadout;
  if (!prog || !cat || !good) { check(false, 'C16: progression / workshop data for the pilot tests', 'not loaded'); return; }
  const maxLv = prog.levels.maxLevel;
  // shape (cleanNetPilot): garbage points dropped, never the player
  const p0 = cleanNetPilot({ name: 'Kapitán‮', level: 11, skills: { damage: 10, 'bad id': 3, fireRate: 1.5, shield: -2, cooling: 0 } });
  const many = {};
  for (let i = 0; i < 80; i++) many[`s${i}`] = 1;
  const big = cleanNetPilot({ name: 'x'.repeat(50), level: 'x', skills: many });
  check(!!p0 && p0.name === 'Kapitán' && p0.level === 11 && JSON.stringify(p0.skills) === '{"damage":10}'
    && cleanNetPilot(null) === null && cleanNetPilot('x') === null && cleanNetPilot([1]) === null
    && !!big && big.level === 1 && Object.keys(big.skills).length === PILOT_LIMITS.maxSkills && Array.from(big.name).length === NET_LOBBY.nameMaxLength
    && JSON.stringify(cleanNetPilot({ skills: 'x' })) === '{"name":"","level":1,"skills":{}}',
  'C16: network pilot shape - bidi / long names cleaned, bad points / ids dropped, at most maxSkills, garbage level = 1');
  // the host's check (acceptPilot): level capped at the data's maxLevel, points over the level / maxRank / unknown dropped
  const cheat = acceptPilot(prog, { name: 'C', level: 999, skills: { damage: 50, bogus: 4 } });   // outside the protocol cap
  const low = acceptPilot(prog, { name: 'L', level: 1, skills: { damage: 5 } });
  const capped = acceptPilot(prog, { name: 'M', level: maxLv + 5, skills: { damage: 50, bogus: 4 } });
  check(cheat.level === 1 && Object.keys(cheat.skills).length === 0 && low.level === 1 && Object.keys(low.skills).length === 0
    && capped.level === maxLv && JSON.stringify(capped.skills) === '{"damage":10}' && acceptPilot(prog, null) === null,
  'C16: host check - level capped at the data\'s maxLevel (outside the protocol cap = 1), points over the level / maxRank / unknown ids dropped',
    `level ${maxLv + 5} -> ${capped.level}, damage 50 -> ${capped.skills.damage}`);
  // a 2 v 1 room: host level 11 (damage 10 = +5 %), c1 cheats (level 1 with points), bot in slot 5
  const lobby = lobbyOf([2, 1], { 1: 'host', 2: 'c1' });
  const loadouts = { host: good, c1: good };
  const pilots = { host: { name: 'Kapitán', level: 11, skills: { damage: 10 } }, c1: { name: 'Mrkev', level: 1, skills: { damage: 5 } } };
  const opts = { catalog: cat, loadoutOf: (id) => loadouts[id] ?? null, pilotOf: (id) => pilots[id] ?? null, progression: prog };
  const plan = planMatch(data.balance, data.duel, lobby, 'host', opts);
  const noPilots = planMatch(data.balance, data.duel, lobby, 'host', { catalog: cat, loadoutOf: opts.loadoutOf });
  const m0 = plan.ok ? plan.balance.mechs[netMechId(0)] : null;
  const m1 = plan.ok ? plan.balance.mechs[netMechId(1)] : null;
  const wids = (m0?.weapons ?? []).filter(Boolean);
  const weaponsSame = wids.length > 0 && wids.every((w) => JSON.stringify(plan.balance.weapons[w]) === JSON.stringify(noPilots.balance.weapons[w]));
  check(plan.ok && m0?.pilotMods?.damage === 1.05 && Object.keys(m0.pilotMods).length === 1 && !!m1 && !('pilotMods' in m1)
    && plan.mechs[0].pilot?.level === 11 && plan.mechs[1].pilot?.name === 'Mrkev' && Object.keys(plan.mechs[1].pilot.skills).length === 0
    && plan.mechs[2].pilot === null && weaponsSame,
  'C16: plan - the host mech carries pilotMods { damage: 1.05 }, the cheat\'s points are dropped, the bot has no pilot, weapons unchanged',
    plan.ok ? JSON.stringify(m0?.pilotMods) : plan.error);
  const hash = plan.ok ? dataFingerprint(plan.balance, data.duel) : '';
  check(plan.ok && hash !== dataFingerprint(noPilots.balance, data.duel), 'C16: the data fingerprint covers the pilot multipliers');
  const p = plan.ok ? startPayload({ seed: 'pilot', lobby, plan, dataHash: hash, hostId: 'host' }) : null;
  const back = p ? readStartPayload(JSON.parse(JSON.stringify(p))) : null;
  const b2 = back ? startBalance(data.balance, cat, back, prog) : null;
  check(!!back && back.pilotBonus === true && back.mechs[0].pilot?.name === 'Kapitán' && back.mechs[2].pilot === null
    && !!b2 && dataFingerprint(b2, data.duel) === hash && !!matchFromStart(b2, back),
  'C16: start payload round trip - pilots travel, the client rebuilds the same patched balance (fingerprint)', `${JSON.stringify(p).length} chars`);
  check(!!back && dataFingerprint(startBalance(data.balance, cat, back), data.duel) !== hash,
    'C16: a client without the progression data fails the fingerprint check (no silent other mech)');
  const tampered = p ? [
    { ...p, pilotBonus: undefined }, { ...p, pilotBonus: 'yes' },   // v11: the option must be there
  ] : [];
  const soft = p ? readStartPayload({ ...p, mechs: p.mechs.map((m, i) => (i === 2 ? { ...m, pilot: { name: 'bot', level: 5 } }
    : i === 1 ? { ...m, pilot: 'garbage' } : m)) }) : null;
  check(tampered.every((x) => readStartPayload(x) === null) && !!soft && soft.mechs[2].pilot === null && soft.mechs[1].pilot === null,
    'C16: a payload without pilotBonus is refused; a garbage pilot / a bot\'s pilot is dropped, not the payload');
  // "no pilot bonuses": nobody gets pilotMods, the pilots still travel (names / levels)
  const off = planMatch(data.balance, data.duel, { ...lobby, pilotBonus: false }, 'host', opts);
  const offP = off.ok ? readStartPayload(JSON.parse(JSON.stringify(startPayload({ seed: 'off', lobby: { ...lobby, pilotBonus: false }, plan: off,
    dataHash: dataFingerprint(off.balance, data.duel), hostId: 'host' })))) : null;
  check(off.ok && Object.values(off.balance.mechs).every((m) => !m.pilotMods) && dataFingerprint(off.balance, data.duel) === dataFingerprint(noPilots.balance, data.duel)
    && !!offP && offP.pilotBonus === false && offP.mechs[0].pilot?.level === 11
    && dataFingerprint(startBalance(data.balance, cat, offP, prog), data.duel) === dataFingerprint(off.balance, data.duel),
  'C16: "no pilot bonuses" - no pilotMods anywhere (= the data without pilots), pilots still in the payload');
  // without progression data on the host: pilots shown, no bonuses
  const noData = planMatch(data.balance, data.duel, lobby, 'host', { ...opts, progression: null });
  // [C16 review] a host without progression data cannot check pilots: none in the plan / payload and pilotBonus false, so a
  // client with data builds the same balance (no fingerprint mismatch) and unchecked skills never reach the payload
  const pND = noData.ok ? readStartPayload(JSON.parse(JSON.stringify(startPayload({ seed: 'nodata', lobby, plan: noData,
    dataHash: dataFingerprint(noData.balance, data.duel), hostId: 'host' })))) : null;
  const bND = pND ? startBalance(data.balance, cat, pND, prog) : null;
  check(noData.ok && Object.values(noData.balance.mechs).every((m) => !m.pilotMods) && noData.mechs.every((m) => m.pilot === null)
    && noData.pilotBonus === false && pND?.pilotBonus === false && pND.mechs.every((m) => m.pilot === null)
    && !!bND && dataFingerprint(bND, data.duel) === pND.dataHash,
    'C16: host without progression data - no pilots, pilotBonus false, a client with data gets the same fingerprint');
  const withData = planMatch(data.balance, data.duel, lobby, 'host', opts);
  check(withData.ok && withData.pilotBonus === true && planMatch(data.balance, data.duel, { ...lobby, pilotBonus: false }, 'host', opts).pilotBonus === false,
    'C16: plan.pilotBonus = the lobby option when the host has the data');
  // [C16 coordinator] a human without a loadout (the default mech) gets the bonus too: a copy of the default mech as netMechId(i)
  const noLo = { host: good };   // c1 has no loadout
  const pilotsD = { host: pilots.host, c1: { name: 'Bez', level: 6, skills: { walkSpeed: 4 } } };
  const optsD = { catalog: cat, loadoutOf: (id) => noLo[id] ?? null, pilotOf: (id) => pilotsD[id] ?? null, progression: prog };
  const planD = planMatch(data.balance, data.duel, lobby, 'host', optsD);
  const planD0 = planMatch(data.balance, data.duel, lobby, 'host', { catalog: cat, loadoutOf: optsD.loadoutOf });
  const defId = planD0.ok ? planD0.match.mechs[1].mech : null;
  const copy = planD.ok ? planD.balance.mechs[netMechId(1)] : null;
  const { pilotMods: copyMods, ...copyRest } = copy ?? {};
  check(planD.ok && !!defId && defId !== netMechId(1) && copyMods?.walkSpeed === 1.02
    && JSON.stringify(copyRest) === JSON.stringify(data.balance.mechs[defId]) && planD.match.mechs[1].mech === netMechId(1)
    && planD.match.mechs[2].mech === planD0.match.mechs[2].mech && !planD.balance.mechs[netMechId(2)]
    && planD.mechs[1].loadout === null && !data.balance.mechs[defId].pilotMods,
  'C16: a human without a loadout plays a copy of the default mech with the pilot bonus (the bot keeps the default, base data untouched)',
    planD.ok ? `${defId} -> ${netMechId(1)} ${JSON.stringify(copyMods)}` : planD.error);
  const pD = planD.ok ? readStartPayload(JSON.parse(JSON.stringify(startPayload({ seed: 'def', lobby, plan: planD,
    dataHash: dataFingerprint(planD.balance, data.duel), hostId: 'host' })))) : null;
  const bD = pD ? startBalance(data.balance, cat, pD, prog) : null;
  const mD = bD ? matchFromStart(bD, pD) : null;
  check(!!bD && dataFingerprint(bD, data.duel) === dataFingerprint(planD.balance, data.duel) && mD?.mechs[1].mech === netMechId(1)
    && mD.mechs.every((e, i) => e.mech === planD.match.mechs[i].mech),
  'C16: the client rebuilds the default-mech copy from the payload (same fingerprint, same roster)');
  const offD = planMatch(data.balance, data.duel, { ...lobby, pilotBonus: false }, 'host', optsD);
  check(offD.ok && !offD.balance.mechs[netMechId(1)] && offD.match.mechs[1].mech === defId,
    'C16: "no pilot bonuses" - the default mech plays as itself (no copy)');
  // the biggest start payload (4 v 4 humans, loadouts with cosmetics, pilots with every skill id) fits the JSON limit
  const peers = { 1: 'host', 2: 'c1', 3: 'c2', 4: 'c3', 5: 'c4', 6: 'c5', 7: 'c6', 8: 'c7' };
  const fullSkills = {};
  for (const s of prog.skills) fullSkills[s.id] = Math.min(s.maxRank, 4);
  const longName = 'W'.repeat(NET_LOBBY.nameMaxLength);
  const lobby8 = lobbyOf([4, 4], peers);
  for (const s of lobby8.slots) s.name = longName;
  const plan8 = planMatch(data.balance, data.duel, lobby8, 'host', { catalog: cat, loadoutOf: () => ({ ...good, cosmetics: { head: 'bunny_ears' } }),
    pilotOf: () => ({ name: 'P'.repeat(PILOT_LIMITS.nameMax), level: maxLv, skills: fullSkills }), progression: prog });
  const p8 = plan8.ok ? startPayload({ seed: 'f'.repeat(16), lobby: lobby8, plan: plan8, dataHash: dataFingerprint(plan8.balance, data.duel),
    hostId: 'h'.repeat(20) }) : null;
  const len8 = p8 ? jsonLength(p8) : Infinity;
  check(plan8.ok && len8 <= NET_LIMITS.maxJsonChars, 'C16: the largest start payload (8 humans, pilots, cosmetics) fits maxJsonChars',
    `${len8} / ${NET_LIMITS.maxJsonChars} chars`);
  // the host simulates with the pilot's multipliers (definition), a bot without
  if (!plan.ok) return;
  const host = new HostSession({ balance: plan.balance, arena: data.duel, match: plan.match, rules, createBrain, seed: 'pilot',
    mechs: plan.mechs, channel: null, selfId: 'host', localCommand: (cmd, tick, i) => pilot(cmd, tick, host.sim.mechs[i], host.sim.mechs[2], 0) });
  for (let f = 0; f < HZ; f++) host.update(1 / HZ);
  const d0 = host.sim.mechs[0].def.pilot, d2 = host.sim.mechs[2].def.pilot;
  check(d0.damage === 1.05 && d0.walkSpeed === 1 && d2.damage === 1 && host.sim.tick > 0,
    'C16: the host simulation reads the pilot multiplier (mech 0 damage x1.05, the bot x1)', `tick ${host.sim.tick}`);
  host.dispose();
}

/** [C16] A real lobby over the loopback hub: pilots in the slots of every state, the host's "no pilot bonuses" reaches the client */
async function testPilotLobby() {
  const prog = data.progression;
  if (!prog || !data.catalog || !data.startLoadout) { check(false, 'C16: lobby pilot test data', 'not loaded'); return; }
  const hub = new LoopbackHub({ latencyMs: FFA_TEST.lobbyLatencyMs, seed: 'pilots' });
  const pump = setInterval(() => hub.advance(FFA_TEST.pumpMs), FFA_TEST.pumpMs);
  const lobbies = [];
  const label = 'C16: lobby shows every pilot (name, level) and the "no pilot bonuses" option; the start carries both';
  try {
    const host = await Lobby.host(hub.transport('host'), { name: 'Host', mode: 'duel', format: 'teams', sizes: [1, 1], bots: true,
      loadout: data.startLoadout, pilot: { name: 'Kapitán', level: 7, skills: { damage: 4, walkSpeed: 2 } } });
    lobbies.push(host);
    const c1 = await Lobby.join(hub.transport('c1'), host.code, { name: 'C1', loadout: data.startLoadout });
    lobbies.push(c1);
    c1.setPilot({ name: 'Mrkev', level: 3, skills: { shield: 2 } });   // later, as NetScreen does once its data loaded
    c1.setReady(true);
    const slotsOk = (st) => st && st.slots.some((s) => s.peerId === host.selfId && s.pilotName === 'Kapitán' && s.level === 7)
      && st.slots.some((s) => s.peerId === c1.selfId && s.pilotName === 'Mrkev' && s.level === 3);
    const seen = await waitFor(() => slotsOk(host.state) && slotsOk(c1.state) && c1.state.pilotBonus === true
      && host.state.slots.every((s) => !s.peerId || (s.ready && s.linked)), FFA_TEST.lobbyWaitMs);
    host.setOptions({ pilotBonus: false });
    const offSeen = seen && await waitFor(() => c1.state?.pilotBonus === false, FFA_TEST.lobbyWaitMs);
    const got = new Promise((resolve) => { const off = c1.on('start', (pl) => { off(); resolve(pl); }); });
    const res = offSeen ? host.start({ balance: data.balance, arenaData: data.duel, catalog: data.catalog, progression: prog, seed: 'pl' }) : { error: 'not seen' };
    const payload = res.error ? null : await Promise.race([got, sleep(FFA_TEST.lobbyWaitMs).then(() => null)]);
    const on = payload ? startBalance(data.balance, data.catalog, { ...payload, pilotBonus: true }, prog) : null;
    check(seen && offSeen && !!payload && payload.pilotBonus === false && Object.values(res.plan.balance.mechs).every((m) => !m.pilotMods)
      && payload.mechs[0].pilot?.name === 'Kapitán' && payload.mechs[1].pilot?.level === 3
      && on?.mechs[netMechId(0)]?.pilotMods?.damage === 1.02 && on?.mechs[netMechId(0)]?.pilotMods?.walkSpeed === 1.01
      && on?.mechs[netMechId(1)]?.pilotMods?.shield === 1.01,
    label, res.error ?? `bonus off ${payload?.pilotBonus === false}, pilots ${payload?.mechs.map((m) => m.pilot?.name ?? '-').join(', ')}`);
  } catch (err) {
    check(false, label, String(err?.message ?? err));
  } finally {
    clearInterval(pump);
    for (const l of lobbies) l.dispose();
  }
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
  // [C26] Defense: balance + data/defense.json (as NetScreen / Arena.js build it), a short first countdown for the tests
  data.defense = await load('../data/defense.json');
  data.defArena = await load('../data/arenas/defense.json');
  data.forefield = await load('../data/arenas/forefield.json');   // [C75] the bunker lift
  data.hunter = await load('../data/hunter.json');                // [C105] Monster Hunter
  data.hunterArena = await load('../data/arenas/hunter_test.json');
  data.d7 = (await loadDistrict7()).arena;   // [C27] spawn zones
  data.steelfront = await load('../data/steelfront.json');                 // [C123] Steelfront
  data.steelfrontArena = await load('../data/arenas/steelfront_test.json');
  data.steelfrontMap = await load('../data/arenas/steelfront1.json');   // [C126] the mode's map: assembly zones
  // [C29a] every map of the network modes with a map choice (data/arenas/<id>.json)
  const mapIds = [...new Set(['duel', 'ffa'].flatMap((mode) => modeArenas(data.balance, mode)))];
  data.arenas = {};
  for (const id of mapIds) data.arenas[id] = await load(`../data/arenas/${id}.json`);
  data.defBalance = { ...data.balance, defense: { ...data.defense,
    waves: { ...data.defense.waves, firstBreak: NET_DEBUG.testDefenseFastStart, portals: { ...NET_DEBUG.testDefensePortals } } } };
  try {
    const all = await loadLoadoutData();
    data.catalog = all.catalog;
    data.progression = all.progression ?? null;   // [C16] pilot skills
    data.startLoadout = (await load('../data/loadout.json')).start?.loadout ?? null;
  } catch (e) { console.error('workshop data', e); }
  const steps = [testPacket, testCommands, testSnapshotCodec, testEventHistory, testStartPayload, testDirectory, testFfaSetup, testLoadouts,
    testDefenseSetup, testDefenseCodec, testDefenseLift, testHunterCodec,   // [C26], [C75], [C105]
    testShieldCodec,   // [C108]
    testAreaShieldNet,   // [C144] protocol v40
    testPinCodec,      // [C109]
    testSigCodec,      // [C112]
    testRangedCodec,   // [C113]
    testSteelfrontCodec,   // [C123]
    testSteelfrontVehicles,   // [C124]
    testSteelfrontShop,   // [C126]
    testSteelfrontJungle,   // [C125]
    testHunterRandom,  // [C115]
    testLoopback, testBigMatch, testTeamMatch, testFfaMatch, testDefenseMatch, testLobbyRooms, testLobbyFull, testArmRaise, testMagazineRefill, testService, testBuild, testUpgrades, testReady, testLinkOutage, testLinkProbe,
    testZoneLimits, testZoneMatch,   // [C27]
    testMapStart, testMapMatch, testMapRandom, testMapLimits, testMapLobby,   // [C29a]
    testPilots, testPilotLobby,   // [C16]
    testRoundSeed, testDifficultyRow, testLobbyAfterMatch,   // [C45]
    testSteelfrontVote,   // [C128]
    testForbidden];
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
