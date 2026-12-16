// STEEL MEN: Crew - binary network protocol (block C7): command packets (client -> host), snapshots (host -> client),
// the host's event history and the decoded snapshot state. No three.js, no DOM: the host part runs without a window.
// Little-endian; every packet starts with  u8 version (NET_QUANT.version), u8 type (PACKET), u16 length (real bytes;
// the rest is padding, see packet.js). Full layout: docs/notes/c7-net.md, "Protokol".
//
//   encodeCommands(w, header, history, newestTick, count) -> Uint8Array | null
//   decodeCommands(r, out) -> true when the packet is a valid command packet (out filled)
//   encodeSnapshot(w, sim, client, controls, events, round, phaseOver, roundSeed) -> Uint8Array | null
//   decodeSnapshot(r, snap) -> true when valid (snap filled)
//   new EventHistory(capacity, ticks): record(sim) after every step; the host resends unacknowledged events

import { PacketReader, PacketWriter } from './packet.js';
import { NET_QUANT, NET_SESSION, NET_LIMITS } from '../config/net.js';
import { ENERGY_SHARES } from '../sim/energy.js';
import { EV } from '../sim/events.js';
import { seedFrom } from '../sim/Rng.js';
import { REINF } from '../sim/reinforce.js';   // [C67] team deathmatch section
import { UPGRADE_BRANCHES_MAX, UPGRADE_LEVEL_MAX, UPGRADE_REPAIR_OP } from '../sim/upgrades.js';   // [C78] upgrades in the build part, [C134] full repair
import { SHOP_SLOT_COUNT } from '../sim/steelfrontShop.js';   // [C126] Steelfront assembly purchases / loadouts
import { STEELFRONT_NET as SF_NET } from '../config/steelfront.js';   // [C126] assembly cadence on the wire
import { hasAux } from '../sim/auxWeapons.js';   // [C85] torso / legs slots in the mech section
import { hasActive } from '../sim/activeAbilities.js';   // [C86] active abilities: slot cooldowns + the active section
import { pinProgress } from '../sim/monsters.js';   // [C109] release progress of a knocked-down mech (Defense section)
import { RZONE, STATUS_STEPS, zoneFlies } from '../sim/monsterSig.js';   // [C113] zone kinds of the FX part (import-free module)
import { ARENA_SIM } from '../config.js';   // [C113 round 2] tick rate of the mech statuses' timers
const RZONE_MAX = RZONE.COLUMN;   // [C113] highest zone kind on the wire

export { PacketReader, PacketWriter };

/** Packet types (header byte 1) */
export const PACKET = Object.freeze({ COMMANDS: 1, SNAPSHOT: 2, PING: 3, PONG: 4 });   // PING / PONG: LinkProbe (C7d)

const HEADER_BYTES = 4;
const NONE_U8 = 255;          // "no value" in a uint8 field (your mech index: spectator; ticks-ago: never / long ago)
const Q = NET_QUANT;

// mech flag bits
const M_ALIVE = 1, M_OVERHEATED = 2, M_SPRINTING = 4, M_HUMAN = 8, M_DROPPED = 16;
const M_SERVICING = 32, M_SERVICE_HELD = 64;   // [C60] service at the building (protocol v14)
const M_WORKING = 128;                          // [C74] building / repairing (mech.work > 0, protocol v16)
// arm flag bits
const A_ALIVE = 1, A_TRIGGER = 2, A_RELOADING = 4, A_BEAM = 8, A_BEAM_HIT = 16, A_RAISE_SHOT = 32, A_SWING = 64;   // C13: raise

/** Controller of a mech as the snapshot reports it (host side) */
export const CONTROL = Object.freeze({ AI: 0, LOCAL: 1, REMOTE: 2, DROPPED: 3 });

// [C26] events whose u is a monster id (grows all round: travels as uint32, not as a dm position)
const ID_EVENT = new Uint8Array(256);
for (const t of [EV.MONSTER_SPAWN, EV.MONSTER_WINDUP, EV.MONSTER_ATTACK, EV.MONSTER_FIRE, EV.HIT_MONSTER, EV.MONSTER_KILLED,
  EV.BOSS_SPAWN]) ID_EVENT[t] = 1;
// [C74] crystal / structure ids too (protocol v16)
for (const t of [EV.CRYSTAL_DROP, EV.CRYSTAL_PICK, EV.CRYSTAL_EXPIRE, EV.BUILD_START, EV.STRUCTURE_DONE, EV.STRUCTURE_REMOVED,
  EV.STRUCTURE_HIT, EV.STRUCTURE_DESTROYED, EV.TURRET_FIRE, EV.TURRET_BEAM]) ID_EVENT[t] = 1;
ID_EVENT[EV.STUNNED] = 1;   // [C85] u = the stunned monster's id (0 for a mech)
ID_EVENT[EV.CHARGE_HIT] = 1;   // [C86] u = the hit monster's id (0 for a mech)
ID_EVENT[EV.MONSTER_LEAP] = 1; ID_EVENT[EV.MONSTER_LAND] = 1;   // [C107] u = the leaping monster's id (protocol v23)
ID_EVENT[EV.MECH_PINNED] = 1; ID_EVENT[EV.MECH_RELEASED] = 1;   // [C109] u = the holding monster's id (protocol v25)
ID_EVENT[EV.MONSTER_SIG] = 1;   // [C112] u = the monster's id (protocol v27)
ID_EVENT[EV.MONSTER_FX] = 1;    // [C113] u = the monster's id (protocol v28)
ID_EVENT[EV.SF_HIT] = 1;        // [C123] u = the structure's HP left (up to thousands: too big for i16 x eventPosScale; v30)

// [C107] protocol v23: the Defense section's lift byte (bit 0 = the bunker lift follows) carries bit 1 = Monster Hunter
// attacks (every monster record then has i16 y + u8 attack index); Defense snapshots keep their size
const LIFT_ON = 1, HUNT_ON = 2, SIG_FORCE = 4;   // [C112] v27: SIG_FORCE = the host's dev switch (forceHuntSignatures)
const FX_ON = 8;   // [C113] v28: signatures in use (def.sigOn): mech statuses, zones, flyers follow the monster records
// [C113] v28: per-mech status bits of the FX part (monsterSig.js RSTATUS: slow, shield lock, blind, ink, sway)
const ST_SLOW = 1, ST_LOCK = 2, ST_BLIND = 4, ST_INK = 8, ST_SWAY = 16, ST_ALL = 31;
// [C112] v27 (before: u8 attack index, 255 none): the Monster Hunter attack byte = (attack + 1) low 3 bits | signature phase << 3; per-mech hunt byte bit 7 = pulled
const ATK_BITS = 3, ATK_MASK = (1 << ATK_BITS) - 1, SIG_MAX = 31, PULLED_BIT = 0x80;
const PIN_MIN_DOWNED = 1e-3;   // [C109] s: a held mech's downed never reads 0 (0 ms held = just knocked down, still > 0)

// [C86] active section flag bits (protocol v22, writeActive): AIR = alt / vy, MOVE = a running jump / charge, CLOAK =
// cloak time left + its slot, CLOAKED / REVEALED = hidden now / revealed by a detector, HELD1 / HELD2 = the ability
// buttons held last tick (the client's prediction needs the press edges)
const X_AIR = 1, X_MOVE = 2, X_CLOAK = 4, X_CLOAKED = 8, X_REVEALED = 16, X_HELD1 = 32, X_HELD2 = 64;

// [C74] build part of the Defense section (protocol v16; wire-only constants, layout: writeBuild)
const BUILD_OP_BUILD = 1;            // src/sim/structures.js BUILD_OP.BUILD (carries type / rot / position)
const BUILD_OP_TARGETED_MIN = 3;     // BUILD_OP.DEMOLISH / REPAIR (carry a structure slot)
const BUILD_OP_MAX = 4;
const BUILD_POS_SCALE = 100;         // command build position: int32 cm (as mech positions)
const BUILD_ROT_SHIFT = 6;           // command u8: type (6 bits) | rot << 6
const BUILD_TYPE_MASK = (1 << BUILD_ROT_SHIFT) - 1;
const POINTS_SCALE = 100;            // points: uint32 hundredths (repairs cost fractions)
const S_DONE = 4, S_BEAM = 8;        // structure flags byte: rot (bits 0-1) | done | beam on
const S_ROT_MASK = 3;
const PROGRESS_STEPS = 255;          // build progress: u8 share
const HP_SCALE = 10;                 // structure HP: u16 tenths
const BEAM_POS_SCALE = 10;           // laser end: int16 dm
const CRYSTAL_POS_SCALE = 10;        // crystal position: int16 dm
const SNAP_MAX_STRUCTURES = 128;     // decoded snapshot capacity (host pool = limits x mechs)
const SNAP_MAX_CRYSTALS = 128;       // ... (host pool = ARENA_DEFENSE.build.crystalCapacity)
const ID_SPAN = 0xffff;              // ids travel as u16 nextId - id
// crystals travel only every CRYSTAL_SNAP_SECONDS (they lie still; C74 QA: every snapshot cost ~6 KB/s with 40 monsters),
// in the snapshot whose tick falls into the first snapshot interval of each period (any snapshot phase hits it once)
export const CRYSTAL_SNAP_SECONDS = 0.5;
const CRYSTAL_LIFE_SCALE = 10;       // crystal life left: u8 tenths of a second (max 25.5 s: data lifeSeconds)
// [C78] upgrades in the build part: 4 bits per level (src/sim/upgrades.js UPGRADE_LEVEL_MAX 15, UPGRADE_BRANCHES_MAX 4)
const UPG_SHIFT = 4;
const UPG_MASK = (1 << UPG_SHIFT) - 1;
// [C79] protocol v19: the command's upgrade byte carries `ready` (first Defense countdown) in its top bit
const CMD_READY = 0x80;
const CMD_UPGRADE_MASK = 0x7f;

// [C26] Defense: phase byte, "no respawn pending", packed monster bytes
const PHASE_ACTIVE = 'active';     // sim.defense.phase (src/sim/defense.js DEFENSE_PHASE.ACTIVE)
const NO_RESPAWN = 0xffff;
const TYPE_MASK = (1 << Q.monsterTypeBits) - 1;
const TIER_MAX = (1 << (8 - Q.monsterTypeBits)) - 1;
const STATE_MASK = (1 << Q.monsterStateBits) - 1;
const TARGET_MAX = (1 << (8 - Q.monsterStateBits)) - 2;   // target + 1 fits the high bits (-1 = the building)
const WALK_STATE = 0;              // MONSTER_STATE.WALK: the target travels; in a wind-up / strike the strike target
const TWO_PI = Math.PI * 2;

// ---------------------------------------------------------------- commands

const EVEN = 1 / ENERGY_SHARES;

/**
 * A network command: the simulation's command shape (src/sim/mech.js createCommand: boolean flags incl. lockTarget,
 * lockIndex, energy { shield, weapons, move }) + tick
 */
export function createNetCommand() {
  const c = { tick: 0, throttle: 0, turn: 0, strafe: 0, aimYaw: 0, aimPitch: 0, lockIndex: Q.noTarget,
    loadoutChoice: Q.noChoice,   // [C67] loadout for the next arrival (team deathmatch), -1 = no change
    upgrade: 0,                  // [C78] Defense upgrade purchase: 0 none, 1.. = branch + 1 (src/sim/upgrades.js)
    ready: false,                // [C79] 'ready' in the first Defense countdown (src/sim/defense.js stepReady)
    buildOp: 0, buildType: 0, buildX: 0, buildZ: 0, buildRot: 0, buildTarget: -1,   // [C74] (src/sim/mech.js)
    shopSlot: 0, shopItem: 0,    // [C126] Steelfront purchase: slot + 1 (0 none), item of the team's offer (steelfrontShop.js)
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
  dst.loadoutChoice = cleanChoice(src.loadoutChoice);   // [C67]
  dst.upgrade = cleanUpgrade(src.upgrade);              // [C78]
  dst.ready = src.ready === true;                       // [C79]
  copyBuild(src, dst);                                   // [C74]
  dst.shopSlot = cleanShopSlot(src.shopSlot);            // [C126]
  dst.shopItem = dst.shopSlot > 0 ? cleanInt(src.shopItem, SHOP_ITEM_MAX, 0) : 0;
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
  w.u16(bits);   // [C85] v21: u16 (9 flags with ability1 / ability2)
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
  const ch = cleanChoice(c.loadoutChoice);   // [C67] protocol v15: u8 loadout choice, 255 = no change
  w.u8(ch >= 0 ? ch : NONE_U8);
  // [C78] protocol v18: u8 upgrade (0 none, 1.. = branch + 1); [C79] v19: bit 7 = ready
  w.u8(cleanUpgrade(c.upgrade) | (c.ready === true ? CMD_READY : 0));
  // [C74] protocol v16: u8 buildOp | BUILD: u8 type | rot << 6, i32 x, i32 z (cm) | DEMOLISH / REPAIR: u8 slot (255 none)
  const op = cleanOp(c.buildOp);
  w.u8(op);
  if (op === BUILD_OP_BUILD) {
    w.u8((cleanInt(c.buildType, BUILD_TYPE_MASK, 0)) | (cleanInt(c.buildRot, S_ROT_MASK, 0) << BUILD_ROT_SHIFT));
    w.i32(fin(c.buildX) * BUILD_POS_SCALE); w.i32(fin(c.buildZ) * BUILD_POS_SCALE);
  } else if (op >= BUILD_OP_TARGETED_MIN) {
    const t = cleanInt(c.buildTarget, NONE_U8 - 1, -1);
    w.u8(t >= 0 ? t : NONE_U8);
  }
  // [C126] protocol v33: u8 shopSlot (0 none, slot + 1) | when > 0: u8 shopItem (index into the team's offer)
  const ss = cleanShopSlot(c.shopSlot);
  w.u8(ss);
  if (ss > 0) w.u8(cleanInt(c.shopItem, SHOP_ITEM_MAX, 0));
}

/** [C126] purchase slot of a command: 0 (none) .. SHOP_SLOT_COUNT (slot + 1), anything else = 0 */
const cleanShopSlot = (v) => (Number.isInteger(v) && v >= 0 && v <= SHOP_SLOT_COUNT ? v : 0);
const SHOP_ITEM_MAX = NONE_U8;   // u8 item index (an offer has far fewer parts)

/**
 * [C78] upgrade of a command: 0..UPGRADE_BRANCHES_MAX (branch + 1), [C134, v34] or UPGRADE_REPAIR_OP (the Monster Hunter
 * full repair), anything else = 0 (none)
 */
const cleanUpgrade = (v) => (Number.isInteger(v) && v >= 0 && (v <= UPGRADE_BRANCHES_MAX || v === UPGRADE_REPAIR_OP) ? v : 0);

/** [C74] build fields: op 0..BUILD_OP_MAX, integers within 0..max (else `none`), finite numbers */
const cleanOp = (v) => (Number.isInteger(v) && v >= 0 && v <= BUILD_OP_MAX ? v : 0);
const cleanInt = (v, max, none) => (Number.isInteger(v) && v >= 0 && v <= max ? v : none);
const fin = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** [C74] copies the build fields of a command (clean: a bad value = none) */
function copyBuild(src, dst) {
  dst.buildOp = cleanOp(src.buildOp);
  dst.buildType = cleanInt(src.buildType, BUILD_TYPE_MASK, 0);
  dst.buildX = fin(src.buildX); dst.buildZ = fin(src.buildZ);
  dst.buildRot = cleanInt(src.buildRot, S_ROT_MASK, 0);
  dst.buildTarget = cleanInt(src.buildTarget, NONE_U8 - 1, -1);
}

/** [C67] A loadout choice of a command: 0..maxChoice, anything else = Q.noChoice (no change) */
function cleanChoice(v) {
  return Number.isInteger(v) && v >= 0 && v <= Q.maxChoice ? v : Q.noChoice;
}

function readCommand(r, c) {
  c.throttle = r.i8() / Q.axisScale; c.turn = r.i8() / Q.axisScale; c.strafe = r.i8() / Q.axisScale;
  if (c.throttle < -1) c.throttle = -1;   // int8 -128
  if (c.turn < -1) c.turn = -1;
  if (c.strafe < -1) c.strafe = -1;
  c.aimYaw = r.angle();
  c.aimPitch = r.angle();
  const bits = r.u16();   // [C85] v21
  const flags = Q.commandFlags;
  for (let i = 0; i < flags.length; i++) c[flags[i]] = (bits & (1 << i)) !== 0;
  c.lockIndex = r.i8();
  const s = r.u8(), wp = r.u8(), mv = r.u8();
  const sum = s + wp + mv;
  if (sum > 0) { c.energy.shield = s / sum; c.energy.weapons = wp / sum; c.energy.move = mv / sum; }
  else { c.energy.shield = EVEN; c.energy.weapons = EVEN; c.energy.move = EVEN; }
  c.loadoutChoice = cleanChoice(r.u8());   // [C67] 255 -> no change
  const ub = r.u8();
  c.upgrade = cleanUpgrade(ub & CMD_UPGRADE_MASK);   // [C78] 0 none, 1.. = branch + 1
  c.ready = (ub & CMD_READY) !== 0;                  // [C79] v19
  const op = cleanOp(r.u8());              // [C74]
  c.buildOp = op;
  c.buildType = 0; c.buildRot = 0; c.buildX = 0; c.buildZ = 0; c.buildTarget = -1;
  if (op === BUILD_OP_BUILD) {
    const tr = r.u8();
    c.buildType = tr & BUILD_TYPE_MASK; c.buildRot = (tr >> BUILD_ROT_SHIFT) & S_ROT_MASK;
    c.buildX = r.i32() / BUILD_POS_SCALE; c.buildZ = r.i32() / BUILD_POS_SCALE;
  } else if (op >= BUILD_OP_TARGETED_MIN) {
    const t = r.u8();
    c.buildTarget = t === NONE_U8 ? -1 : t;
  }
  c.shopSlot = cleanShopSlot(r.u8());   // [C126] v33
  c.shopItem = c.shopSlot > 0 ? r.u8() : 0;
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
  if (m.servicing) f |= M_SERVICING;         // [C60]
  if (m.serviceHeld) f |= M_SERVICE_HELD;    // [C60] the service button at this tick (client prediction: press edge)
  if (m.work > 0) f |= M_WORKING;            // [C74] building / repairing (stands, does not fire)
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
    w.u8((a.meleeVariant ?? -1) + 1);           // [C121] melee variant + 1 (0 = none), protocol v29
    if (a.beamOn) {
      const b = Q.beamPosScale;
      w.i16(a.beamSX * b); w.i16(a.beamSY * b); w.i16(a.beamSZ * b);
      w.i16(a.beamX * b); w.i16(a.beamY * b); w.i16(a.beamZ * b);
    }
  }
  const sh = m.armShieldHp;   // arm shield HP per mount (block C8; protocol v3)
  w.u8(sh.length);
  for (let i = 0; i < sh.length; i++) w.u16(Math.max(0, sh[i]) * Q.hpScale);
  // [C108] shield raise per mount (v24), same count as the shield HP: u8 x shieldRaiseSteps (others' looks, prediction)
  const up = m.shieldUp;
  for (let i = 0; i < sh.length; i++) w.u8(Math.round((up ? up[i] : 0) * Q.shieldRaiseSteps));
  // [C85] torso / legs slots (protocol v21): u8 count (0 = the definition has no slot weapon) | per slot u8 ammo,
  // u16 cooldown ms, u8 shots left of the volley, u8 ticks since its last shot (255 = never / long ago)
  // [C86] the same section carries the cooldowns of active abilities (hasActive)
  const aux = m.aux && (hasAux(m.def) || hasActive(sim.world.act, m.def)) ? m.aux : null;
  const nx = aux ? Math.min(aux.length, NET_SESSION.maxAuxSlots) : 0;
  w.u8(nx);
  for (let i = 0; i < nx; i++) {
    const s = aux[i];
    w.u8(s.ammo); w.u16(Math.max(0, s.cooldown) * Q.timeScale); w.u8(s.burstLeft); w.u8(ago(sim.tick, s.firedTick));
  }
  writeActive(w, m);   // [C86] v22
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
  w.u8(s.partsLost ?? 0);   // [C33] own parts lost (achievements "untouched"; protocol v10; PacketWriter clamps to 0..255)
}

function readMech(r, m, tick) {
  const f = r.u8();
  m.alive = (f & M_ALIVE) !== 0;
  m.overheated = (f & M_OVERHEATED) !== 0;
  m.sprinting = (f & M_SPRINTING) !== 0;
  m.human = (f & M_HUMAN) !== 0;
  m.dropped = (f & M_DROPPED) !== 0;
  m.servicing = (f & M_SERVICING) !== 0;       // [C60]
  m.serviceHeld = (f & M_SERVICE_HELD) !== 0;  // [C60]
  m.working = (f & M_WORKING) !== 0;           // [C74]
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
    a.meleeVariant = r.u8() - 1;   // [C121] protocol v29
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
  for (let i = 0; i < ns; i++) m.shieldUp[i] = Math.min(1, r.u8() / Q.shieldRaiseSteps);   // [C108] v24
  const nx = r.u8();   // [C85] torso / legs slots (v21)
  if (nx > m.aux.length) return false;
  m.auxCount = nx;
  for (let i = 0; i < nx; i++) {
    const s = m.aux[i];
    s.ammo = r.u8(); s.cooldown = r.u16() / Q.timeScale; s.burstLeft = r.u8();
    const fx = r.u8();
    s.firedTick = fx === NONE_U8 ? -1 : tick - fx;
  }
  readActive(r, m.act);   // [C86] v22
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
  s.partsLost = r.u8();   // [C33]
  return r.ok;
}

/**
 * [C86] Active section of a mech (protocol v22): u8 flags (X_*) | AIR: u16 alt cm, i16 vy cm/s | MOVE: u8 actMove,
 * u8 actSlot, u16 actT ms, u16 actDur ms, i32 x4 from / to x, z (cm), i16 x2 from / to feet y (cm), u16 apex cm |
 * CLOAK: u16 cloak ms, u8 cloakSlot. A mech on the ground with nothing running = 1 byte. Its own section instead of
 * mech extras (13 x i32 for every mech every snapshot): the move fields travel only while a move runs.
 */
function writeActive(w, m) {
  const air = m.alt > 0 || m.vy !== 0, move = m.actMove !== 0, cloak = m.cloak > 0;
  let f = 0;
  if (air) f |= X_AIR;
  if (move) f |= X_MOVE;
  if (cloak) f |= X_CLOAK;
  if (m.cloaked) f |= X_CLOAKED;
  if (m.revealed) f |= X_REVEALED;
  if (m.actHeld & 1) f |= X_HELD1;
  if (m.actHeld & 2) f |= X_HELD2;
  w.u8(f);
  const A = Q.altScale;
  if (air) { w.u16(m.alt * A); w.i16(m.vy * A); }
  if (move) {
    w.u8(m.actMove); w.u8(m.actSlot < 0 ? NONE_U8 : m.actSlot);
    w.u16(m.actT * Q.timeScale); w.u16(m.actDur * Q.timeScale);
    w.i32(posQ(m.actFromX)); w.i32(posQ(m.actFromZ)); w.i32(posQ(m.actToX)); w.i32(posQ(m.actToZ));
    w.i16(m.actFromY * A); w.i16(m.actToY * A); w.u16(m.actApex * A);
  }
  if (cloak) { w.u16(m.cloak * Q.timeScale); w.u8(m.cloakSlot < 0 ? NONE_U8 : m.cloakSlot); }
}

function readActive(r, a) {
  const f = r.u8();
  const A = Q.altScale;
  a.alt = 0; a.vy = 0; a.actMove = 0; a.actSlot = -1; a.actT = 0; a.actDur = 0; a.cloak = 0; a.cloakSlot = -1;
  a.cloaked = (f & X_CLOAKED) !== 0;
  a.revealed = (f & X_REVEALED) !== 0;
  a.actHeld = ((f & X_HELD1) !== 0 ? 1 : 0) | ((f & X_HELD2) !== 0 ? 2 : 0);
  if (f & X_AIR) { a.alt = r.u16() / A; a.vy = r.i16() / A; }
  if (f & X_MOVE) {
    a.actMove = r.u8();
    const s = r.u8();
    a.actSlot = s === NONE_U8 ? -1 : s;
    a.actT = r.u16() / Q.timeScale; a.actDur = r.u16() / Q.timeScale;
    a.actFromX = r.i32() / Q.posScale; a.actFromZ = r.i32() / Q.posScale;
    a.actToX = r.i32() / Q.posScale; a.actToZ = r.i32() / Q.posScale;
    a.actFromY = r.i16() / A; a.actToY = r.i16() / A; a.actApex = r.u16() / A;
  }
  if (f & X_CLOAK) {
    a.cloak = r.u16() / Q.timeScale;
    const s = r.u8();
    a.cloakSlot = s === NONE_U8 ? -1 : s;
  }
}

/**
 * [C86] Writes a decoded snapshot mech's active state (height, running move, cloak) into a simulation mech (NetMirror:
 * every mech; ClientPredictor: the own mech's rewind). actHit is host-only (-1).
 */
export function applyActive(src, dst) {
  const a = src.act;
  dst.alt = a.alt; dst.vy = a.vy;
  dst.actMove = a.actMove; dst.actSlot = a.actSlot; dst.actT = a.actT; dst.actDur = a.actDur;
  dst.actFromX = a.actFromX; dst.actFromZ = a.actFromZ; dst.actToX = a.actToX; dst.actToZ = a.actToZ;
  dst.actFromY = a.actFromY; dst.actToY = a.actToY; dst.actApex = a.actApex;
  dst.actHeld = a.actHeld; dst.actHit = -1;
  dst.cloak = a.cloak; dst.cloakSlot = a.cloakSlot; dst.cloaked = a.cloaked; dst.revealed = a.revealed;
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

/** [C85] Decoded slot states of a snapshot mech (preallocated) */
function makeAuxSlots(n) {
  const out = [];
  for (let i = 0; i < n; i++) out.push({ ammo: 0, cooldown: 0, burstLeft: 0, firedTick: -1 });
  return out;
}

/**
 * [C85] Writes a decoded snapshot mech's torso / legs slot states into a simulation mech (NetMirror: HUD / view of every
 * mech; ClientPredictor: the own mech's ammo for the service's needsRepair). A mech without slots in the snapshot
 * (count 0) keeps its own.
 */
export function applyAuxSlots(src, dst) {
  const st = dst.aux;
  if (!st) return;
  const n = Math.min(src.auxCount ?? 0, st.length);
  for (let i = 0; i < n; i++) {
    const a = st[i], b = src.aux[i];
    a.ammo = b.ammo; a.cooldown = b.cooldown; a.burstLeft = b.burstLeft; a.firedTick = b.firedTick;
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
        raise: 0, raiseIdle: 0, swingTimer: -1, raiseShot: false, meleeVariant: -1,   // [C121]
        beamOn: false, beamHit: -1, beamSX: 0, beamSY: 0, beamSZ: 0, beamX: 0, beamY: 0, beamZ: 0 });
    }
    mechs.push({
      alive: false, overheated: false, sprinting: false, human: false, dropped: false,
      servicing: false, serviceHeld: false,   // [C60]
      working: false,                         // [C74]
      x: 0, z: 0, legYaw: 0, twist: 0, pitch: 0, speed: 0, strafeSpeed: 0, heat: 0, mobility: 1, turnShare: 1,
      partCount: 0, partHp: new Float64Array(S.maxParts), armCount: 0, arms,
      armShieldCount: 0, armShieldHp: new Float64Array(S.maxMounts),
      shieldUp: new Float64Array(S.maxMounts),   // [C108] shield raise per mount (armShieldCount of them)
      auxCount: 0, aux: makeAuxSlots(S.maxAuxSlots),   // [C85] torso / legs slots (applyAuxSlots)
      act: { alt: 0, vy: 0, actMove: 0, actSlot: -1, actT: 0, actDur: 0, actFromX: 0, actFromZ: 0, actToX: 0, actToZ: 0,
        actFromY: 0, actToY: 0, actApex: 0, actHeld: 0, cloak: 0, cloakSlot: -1, cloaked: false, revealed: false },   // [C86]
      deathTick: -1, killer: -1, lastHitTick: -1, extraCount: 0, extras: new Float64Array(S.maxExtras),
      stats: { shots: 0, hits: 0, kills: 0, damageTaken: 0, damageDealt: 0, partsDestroyed: 0,
        targetsDestroyed: 0, partsLegs: 0, partsTorso: 0, partsArm: 0, partsLost: 0 },   // [C15], [C33] partsLost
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
    round: 0, roundSeed: 0, tick: 0, phase: 0, result: 0, winnerTeam: -1, endTimer: 0, yourMech: -1, ackCmdTick: 0, echoStamp: 0,
    holdMs: 0,
    mechCount: 0, mechs,
    ownTimers: { count: 0, heat: 0, energy: new Float64Array(ENERGY_SHARES), cooldown: new Float64Array(S.maxArms),
      reloadTimer: new Float64Array(S.maxArms), raise: new Float64Array(S.maxArms), raiseIdle: new Float64Array(S.maxArms),
      swingTimer: new Float64Array(S.maxArms),
      refillWait: new Float64Array(S.maxArms), refillTimer: new Float64Array(S.maxArms) },   // [C54] v13
    projTotal: 0, projCount: 0, projectiles,
    defense: createSnapshotDefense(),   // [C26] present = false outside the Defense mode
    tdm: createSnapshotTdm(),           // [C67] present = false outside the team deathmatch
    steelfront: createSnapshotSteelfront(),   // [C123] present = false outside Steelfront
    eventsFrom: 0, eventsThrough: 0, eventCount: 0, events,
    receivedAt: 0,   // client time (s) when it arrived (set by ClientSession)
  };
}

/** [C26] Decoded Defense section of a snapshot (preallocated; fields as sim.defense / sim.core / sim.monsters) */
function createSnapshotDefense() {
  const S = NET_SESSION;
  const mech = [];
  for (let i = 0; i < S.maxMechs; i++) {
    mech.push({ monsterKills: 0, bossKills: 0, monsterDamage: 0, monsterXp: 0, monsterCredits: 0, deaths: 0, protect: 0,
      monsterKillsMelee: 0,   // [C33]
      statsPresent: false,    // [C78 QA, v18] the round stats above came in this snapshot (own: always; others: statsDue)
      ride: 0, bay: -1,       // [C75] lift of the defenders' bunker: ticks of the ride left, bay (-1 none)
      pinnedBy: -1, downed: 0, pinProgress: 0,   // [C109] knock-down: holding monster slot, s held, release 0..1
      pulledBy: -1,                              // [C112] the monster slot whose tentacles drag it (-1 none)
      // [C113] ranged signatures' statuses (as sim mech fields; rest = 0 / slowMul 1)
      slowT: 0, slowMul: 1, lockT: 0, blind: 0, blindT: 0, ink: 0, inkT: 0, sway: 0, swayT: 0 });
  }
  // [C113] v28: zones / flyers of the ranged signatures (fields as sim.monsters.fx records; k = the host pool slot)
  const zones = [], flyers = [];
  for (let i = 0; i < Q.rfxMaxZones; i++) zones.push({ k: 0, kind: 0, id: 0, x: 0, z: 0, r: 0, t: 0, dur: 0, sx: 0, sz: 0 });
  for (let i = 0; i < Q.rfxMaxFlyers; i++) flyers.push({ k: 0, id: 0, x: 0, y: 0, z: 0, hp: 0, target: -1 });
  const monsters = [];
  for (let i = 0; i < S.maxMonsters; i++) {
    monsters.push({ active: false, id: 0, type: 0, tier: 0, state: 0, target: -1, x: 0, z: 0, yaw: 0, hp: 0, maxHp: 0, timer: 0,
      y: 0, atk: -1,   // [C107] Monster Hunter: height over the ground, attack index (-1 none)
      sig: 0 });       // [C112] signature phase (SIG, 0 none)
  }
  return {
    present: false,
    wave: 0, active: false, timer: 0, toSpawn: 0, bossToSpawn: 0, waveTotal: 0, waveBosses: 0, spawned: 0, killed: 0,
    killedTotal: 0, alive: 0, bossAlive: 0, openPortals: 0, openMask: 0,
    readyMask: 0, readyHumans: 0,   // [C79] v19: 'ready' of the first countdown (bit = mech index)
    coreHp: 0, coreAlive: true, coreHitTick: -1, coreDestroyedTick: -1,
    respawnCount: 0, respawnTick: new Int32Array(S.maxMechs),   // absolute host tick, -1 = none pending
    statsAll: false,   // [C78 QA, v18] every mech's round stats in this snapshot (else only the recipient's)
    lift: false,     // [C75] the host has the defenders' bunker lift (mech[i].ride / bay valid)
    hunt: false,     // [C107] Monster Hunter: monsters[i].y / atk valid
    sigForce: false, // [C112] the host's dev switch of the signature moves
    fx: false,       // [C113] signatures in use: mech[i] statuses, zones, flyers valid
    zoneCount: 0, zones, flyerCount: 0, flyers,   // [C113]
    mechCount: 0, mech,
    typeCount: 0, killsByType: new Int32Array(S.maxMonsterTypes),   // the recipient's own mech
    tierCount: 0, killsByTier: new Int32Array(S.maxMonsterTiers),
    capacity: 0, nextId: 0, monsters,   // monsters[slot] (host pool slot), active = in the pool (alive or dying)
    build: createSnapshotBuild(),       // [C74] present = false without a build section
  };
}

/** [C67] Decoded team-deathmatch section of a snapshot (preallocated; fields as sim.reinforce) */
function createSnapshotTdm() {
  const S = NET_SESSION;
  return {
    present: false,
    teams: 0, left: new Int32Array(Q.maxTeams), outMask: 0,
    mechCount: 0,
    state: new Int8Array(S.maxMechs),     // REINF.* (src/sim/reinforce.js)
    shown: new Uint8Array(S.maxMechs),    // 1 = has ridden up this round (else the view hides it)
    timer: new Int32Array(S.maxMechs),    // ticks: until it may take a bay (DOWN) / of the ride left (ARRIVING)
    bay: new Int8Array(S.maxMechs),       // bay it rides / stands on, -1 none
    choice: new Uint8Array(S.maxMechs),   // loadout index it plays now
    protect: new Float64Array(S.maxMechs),
    deaths: new Int32Array(S.maxMechs),
  };
}

/**
 * [C67] Team-deathmatch section (protocol v15):
 *   u8 teams | teams x u16 reinforcements left | u8 out mask (bit t = team t out) | u8 mechs |
 *   mechs x (u8 state | shown << 3, u16 timer ticks, i8 bay, u8 loadout choice, u8 protect x monsterTimeScale, u16 deaths)
 */
function writeTdm(w, sim, nm) {
  const r = sim.reinforce;
  const teams = Math.min(r.teams, Q.maxTeams);
  w.u8(teams);
  let mask = 0;
  for (let t = 0; t < teams; t++) { w.u16(r.left[t]); if (r.out[t]) mask |= 1 << t; }
  w.u8(mask);
  w.u8(nm);
  for (let i = 0; i < nm; i++) {
    const s = r.state[i];
    w.u8((s & 7) | (r.shown[i] ? 8 : 0));
    const timer = s === REINF.ARRIVING ? r.rideTicks[i] : Math.max(0, r.readyTick[i] - sim.tick);
    w.u16(Math.min(0xffff, timer));
    w.i8(r.bayOf[i]);
    w.u8(r.choice[i]);
    const p = sim.mechs[i].protect;
    w.u8((p > 0 ? p : 0) * Q.monsterTimeScale);
    w.u16(sim.mechs[i].stats.deaths);
  }
}

function readTdm(r, d) {
  const teams = r.u8();
  if (!r.ok || teams > d.left.length) return false;
  d.teams = teams;
  for (let t = 0; t < teams; t++) d.left[t] = r.u16();
  d.outMask = r.u8();
  const nm = r.u8();
  if (!r.ok || nm > d.state.length) return false;
  d.mechCount = nm;
  for (let i = 0; i < nm; i++) {
    const f = r.u8();
    d.state[i] = f & 7;
    d.shown[i] = (f & 8) !== 0 ? 1 : 0;
    d.timer[i] = r.u16();
    d.bay[i] = r.i8();
    d.choice[i] = r.u8();
    d.protect[i] = r.u8() / Q.monsterTimeScale;
    d.deaths[i] = r.u16();
  }
  d.present = r.ok;
  return r.ok;
}

/** [C123] Decoded Steelfront section of a snapshot (preallocated; the shape src/sim/steelfront.js mirrorSteelfront reads) */
function createSnapshotSteelfront() {
  const n = Q.sfMaxStructures;
  return {
    present: false,
    count: 0,
    alive: new Uint8Array(n),
    hp: new Float64Array(n),
    target: new Int8Array(n),        // towers: mech index of the last shot, -1 none
    aimYaw: new Float64Array(n),     // towers: barrel facing (rad)
    exposedMask: 0,                  // bit t = team t's main building can be damaged
    mechCount: 0,
    money: new Int32Array(NET_SESSION.maxMechs),
    veh: createSnapshotVehicles(),   // [C124] tank waves (protocol v31; src/sim/vehicles.js mirrorVehicles reads it)
    shop: createSnapshotShop(),      // [C126] assembly zones / loadouts (protocol v33; steelfrontShop.js mirrorShop reads it)
    jungle: createSnapshotJungle(),  // [C125] jungle camps / boss dens (protocol v38; steelfrontJungle.js mirrorJungle reads it)
  };
}

/** [C124] Decoded wave-unit part of the Steelfront section (preallocated; tick = the snapshot's, set by decodeSnapshot) */
function createSnapshotVehicles() {
  const n = Q.sfMaxVehicles;
  return {
    present: false,
    tick: 0,
    timer: 0,                        // s until the next wave
    count: 0,                        // waves started this round
    n: 0,                            // units in this snapshot (living + destroyed lately)
    index: new Uint8Array(n),        // pool index (sim.vehicles.list)
    alive: new Uint8Array(n),
    x: new Float32Array(n), z: new Float32Array(n),
    yaw: new Float32Array(n), turretYaw: new Float32Array(n),
    hp: new Float32Array(n),
  };
}

/**
 * [C124] Wave units of the Steelfront section (protocol v31), after the money:
 *   u8 present (0 / 1: the match has waves) | (1) u16 wave timer (tenths of s) | u16 waves started | u8 units |
 *   per unit u8 pool index, u8 flags (bit 0 alive), i16 x, i16 z (sfVehPosScale), u8 hull yaw, u8 turret yaw
 *   (monsterYawSteps), u16 HP (whole, up).
 * Sent: every living unit + a destroyed one for sfVehicleDeadSeconds after its death (the client sees the wreck: it keeps
 * its last pose). ~9 B per unit (84 units ~ 760 B).
 */
function writeVehicles(w, sim) {
  const V = sim.vehicles;
  const W = V ? V.waves : null;
  if (!W) { w.u8(0); return; }
  w.u8(1);
  w.u16(Math.min(0xffff, Math.round(Math.max(0, W.timer) * Q.sfWaveTimerScale)));
  w.u16(Math.min(0xffff, W.count));
  const deadTicks = Math.round(Q.sfVehicleDeadSeconds * sim.hz);
  const list = V.list;
  const max = Math.min(list.length, Q.sfMaxVehicles);
  let n = 0;
  for (let i = 0; i < max; i++) if (sentVehicle(list[i], sim.tick, deadTicks)) n++;
  w.u8(n);
  for (let i = 0; i < max; i++) {
    const v = list[i];
    if (!sentVehicle(v, sim.tick, deadTicks)) continue;
    w.u8(i);
    w.u8(v.alive ? 1 : 0);
    w.i16(v.x * Q.sfVehPosScale); w.i16(v.z * Q.sfVehPosScale);
    w.u8(yawToU8(v.yaw)); w.u8(yawToU8(v.turretYaw));
    w.u16(Math.min(0xffff, Math.ceil(Math.max(0, v.hp))));
  }
}

/** [C124] A unit the snapshot carries: living, or destroyed within the last deadTicks */
const sentVehicle = (v, tick, deadTicks) => !v.offstage && (v.alive || (v.deathTick >= 0 && tick - v.deathTick <= deadTicks));

function readVehicles(r, d) {
  d.present = false;
  const has = r.u8();
  if (!r.ok) return false;
  if (has !== 1) return true;
  d.timer = r.u16() / Q.sfWaveTimerScale;
  d.count = r.u16();
  const n = r.u8();
  if (!r.ok || n > d.index.length) return false;
  d.n = n;
  for (let k = 0; k < n; k++) {
    d.index[k] = r.u8();
    d.alive[k] = r.u8() & 1;
    d.x[k] = r.i16() / Q.sfVehPosScale; d.z[k] = r.i16() / Q.sfVehPosScale;
    d.yaw[k] = u8ToYaw(r.u8()); d.turretYaw[k] = u8ToYaw(r.u8());
    d.hp[k] = r.u16();
  }
  d.present = r.ok;
  return r.ok;
}

/**
 * [C123] Steelfront section (protocol v30):
 *   u8 structures | per structure (u16 HP whole up, u8 flags bit 0 alive, i8 tower target, i16 barrel yaw) |
 *   u8 exposed mask | u8 mechs | per mech i32 money | [C124, v31] wave units (writeVehicles) |
 *   [C126, v33] assembly (writeShop) | [C125, v38] jungle places (writeJungle)
 */
function writeSteelfront(w, sim, nm) {
  const S = sim.steelfront;
  const n = Math.min(S.list.length, Q.sfMaxStructures);
  w.u8(n);
  for (let i = 0; i < n; i++) {
    const s = S.list[i];
    w.u16(Math.ceil(Math.max(0, s.hp)));
    w.u8(s.alive ? 1 : 0);
    // [C124] a wave unit as the target (-2 - pool index) would not fit i8: -2 = "a unit"
    w.i8(s.target >= 0 ? s.target : (s.target < -1 ? -2 : -1));
    w.angle(s.aimYaw);
  }
  let mask = 0;
  for (let t = 0; t < S.exposed.length; t++) if (S.exposed[t]) mask |= 1 << t;
  w.u8(mask);
  const m = Math.min(nm, S.money.length);
  w.u8(m);
  for (let i = 0; i < m; i++) w.i32(S.money[i]);
  writeVehicles(w, sim);   // [C124] protocol v31
  writeShop(w, sim, nm);   // [C126] protocol v33
  writeJungle(w, sim);     // [C125] protocol v38
}

/**
 * [C125] Jungle part of the Steelfront section (protocol v38; the monsters themselves travel in the Defense section):
 *   u8 places (0 = no jungle) | per place u8 living monsters, u16 s until it comes back x sfWaveTimerScale (0 = up)
 */
function writeJungle(w, sim) {
  const J = sim.jungle;
  const n = J ? Math.min(J.camps.length, SF_NET.maxJunglePlaces) : 0;
  w.u8(n);
  for (let k = 0; k < n; k++) {
    w.u8(Math.min(NONE_U8, Math.max(0, J.alive[k])));
    w.u16(J.up[k] === 1 ? 0 : Math.min(0xffff, Math.ceil(Math.max(0, J.timer[k]) * Q.sfWaveTimerScale)));
  }
}

function readJungle(r, d) {
  const n = r.u8();
  if (!r.ok || n > d.alive.length) return false;
  d.count = n;
  d.present = n > 0;
  for (let k = 0; k < n; k++) {
    d.alive[k] = r.u8();
    d.timer[k] = r.u16() / Q.sfWaveTimerScale;
  }
  return r.ok;
}

/** [C125] Decoded jungle part (preallocated; the shape src/sim/steelfrontJungle.js mirrorJungle reads) */
function createSnapshotJungle() {
  return {
    present: false,
    count: 0,
    alive: new Uint8Array(SF_NET.maxJunglePlaces),      // living monsters per place (0 = cleared / boss dead)
    timer: new Float32Array(SF_NET.maxJunglePlaces),    // s until it comes back (0 = its monsters stand)
  };
}

/**
 * [C126] Assembly part of the Steelfront section (protocol v33):
 *   u8 zones (0 = no assembly in this match: nothing follows) | per zone i8 owner mech (-1 free) |
 *   u8 mounting mechs | per one u8 mech, u8 slot, u8 item, u8 time left (1 / fitTimeScale s, ceil, capped) [round 3] |
 *   u8 loadouts present (shopDue) | (1) u8 mechs | per mech SHOP_SLOT_COUNT x u8 item, u32 owned items mask (items 0..31),
 *   u32 mask of items owned twice (round 3: two arm slots, SHOP_OWNED_MAX)
 */
function writeShop(w, sim, nm) {
  const S = sim.shop;
  const nz = S ? Math.min(S.zones.length, SF_NET.maxZones) : 0;
  w.u8(nz);
  if (nz === 0) return;   // the reader stops at 0 too (round 3: was an asymmetric extra byte)
  for (let z = 0; z < nz; z++) w.i8(S.owner[z]);
  const n0 = Math.min(nm, S.fitTicks.length);
  let fitting = 0;
  for (let i = 0; i < n0; i++) if (S.fitTicks[i] > 0 && S.fitSlot[i] >= 0) fitting++;
  w.u8(fitting);
  for (let i = 0; i < n0; i++) {
    if (!(S.fitTicks[i] > 0 && S.fitSlot[i] >= 0)) continue;
    w.u8(i); w.u8(S.fitSlot[i]); w.u8(S.fitItem[i]);
    w.u8(Math.min(NONE_U8, Math.ceil(S.fitTicks[i] * sim.dt * SF_NET.fitTimeScale)));
  }
  if (!shopDue(sim)) { w.u8(0); return; }
  w.u8(1);
  const n = Math.min(nm, S.zoneOf.length);
  w.u8(n);
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < SHOP_SLOT_COUNT; k++) w.u8(S.loadout[i * SHOP_SLOT_COUNT + k]);
    let mask = 0, mask2 = 0;
    const lim = Math.min(S.maxItems, SHOP_OWNED_BITS);
    for (let k = 0; k < lim; k++) {
      const c = S.owned[i * S.maxItems + k];
      if (c >= 1) mask |= 1 << k;
      if (c >= 2) mask2 |= 1 << k;   // [round 3] a second copy (both arm slots)
    }
    w.u32(mask >>> 0);
    w.u32(mask2 >>> 0);
  }
}

const SHOP_OWNED_BITS = 32;   // u32 mask: an offer's first 32 items (a faction offers ~25 parts; owned past it = not mirrored)

/**
 * [C126] Does this tick's snapshot carry every mech's loadout + inventory? For STEELFRONT_NET.windowSeconds after a change
 * (sim.shop.changedTick), once per periodSeconds (the period's first snapshot interval, like crystalsDue) and after a decided
 * round.
 */
export function shopDue(sim) {
  const S = sim.shop;
  if (!S) return false;
  if (sim.winnerTeam >= 0 || sim.tick - S.changedTick <= Math.round(SF_NET.windowSeconds * sim.hz)) return true;
  const period = Math.max(1, Math.round(SF_NET.periodSeconds * sim.hz));
  const span = Math.max(1, Math.ceil(sim.hz / NET_SESSION.snapshotHz));
  return sim.tick % period < span;
}

function readShop(r, d) {
  const nz = r.u8();
  if (!r.ok || nz > d.owner.length) return false;
  d.zoneCount = nz;
  d.present = nz > 0;
  d.fitCount = 0;
  if (nz === 0) { d.loadouts = false; return r.ok; }   // round 3: writeShop writes nothing more after 0 zones
  for (let z = 0; z < nz; z++) d.owner[z] = r.i8();
  const nf = r.u8();
  if (!r.ok || nf > d.fitMech.length) return false;
  d.fitCount = nf;
  for (let k = 0; k < nf; k++) {
    d.fitMech[k] = r.u8(); d.fitSlot[k] = r.u8(); d.fitItem[k] = r.u8(); d.fitLeft[k] = r.u8() / SF_NET.fitTimeScale;
  }
  d.loadouts = r.u8() === 1;
  if (!d.loadouts) return r.ok;
  const n = r.u8();
  if (!r.ok || n > d.owned.length) return false;
  d.mechCount = n;
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < SHOP_SLOT_COUNT; k++) d.loadout[i * SHOP_SLOT_COUNT + k] = r.u8();
    d.owned[i] = r.u32();
    d.owned2[i] = r.u32();
  }
  return r.ok;
}

/** [C126] Decoded assembly part (preallocated; the shape src/sim/steelfrontShop.js mirrorShop reads) */
function createSnapshotShop() {
  return {
    present: false,
    zoneCount: 0,
    owner: new Int8Array(SF_NET.maxZones),
    fitCount: 0,                   // [round 3] mechs mounting a part now: mech, slot, item, s left
    fitMech: new Uint8Array(NET_SESSION.maxMechs),
    fitSlot: new Uint8Array(NET_SESSION.maxMechs),
    fitItem: new Uint8Array(NET_SESSION.maxMechs),
    fitLeft: new Float32Array(NET_SESSION.maxMechs),
    loadouts: false,              // this snapshot carries the loadouts / inventory
    mechCount: 0,
    loadout: new Uint8Array(NET_SESSION.maxMechs * SHOP_SLOT_COUNT),
    owned: new Uint32Array(NET_SESSION.maxMechs),
    owned2: new Uint32Array(NET_SESSION.maxMechs),   // [round 3] items owned twice
  };
}

function readSteelfront(r, d) {
  const n = r.u8();
  if (!r.ok || n > d.hp.length) return false;
  d.count = n;
  for (let i = 0; i < n; i++) {
    d.hp[i] = r.u16();
    d.alive[i] = r.u8() & 1;
    d.target[i] = r.i8();
    d.aimYaw[i] = r.angle();
  }
  d.exposedMask = r.u8();
  const m = r.u8();
  if (!r.ok || m > d.money.length) return false;
  d.mechCount = m;
  for (let i = 0; i < m; i++) d.money[i] = r.i32();
  if (!readVehicles(r, d.veh)) return false;   // [C124] protocol v31
  if (!readShop(r, d.shop)) return false;      // [C126] protocol v33
  if (!readJungle(r, d.jungle)) return false;  // [C125] protocol v38
  d.present = r.ok;
  return r.ok;
}

/**
 * Per-client data the host passes to encodeSnapshot:
 *   { mechIndex (-1 = spectator), ackCmdTick, ackEventTick, echoStamp, holdMs }
 * controls[i] = CONTROL.* of mech i.
 *
 * Snapshot:  header | u8 round | u32 roundSeed (v12) | u32 tick | u8 phase | u8 result | u8 winnerTeam (255 = none) |
 *   u16 endTimer ms | u8 yourMech | u32 ackCmdTick |
 *   u32 echoStamp | u16 holdMs | u8 mechCount | mechs... | own weapon timers (writeOwnTimers) |
 *   u16 projTotal | u16 projCount | projectiles... |
 *   u8 defense (0 / 1) | (1) Defense section (writeDefense, protocol v8) |
 *   u8 tdm (0 / 1) | (1) team deathmatch section (writeTdm, protocol v15: u8 teams | u16 left x teams | u8 outMask |
 *     u8 mechs | per mech u8 state|shown<<3, u16 timer ticks, i8 bay, u8 choice, u8 protect, u16 deaths) |
 *   u8 steelfront (0 / 1) | (1) Steelfront section (writeSteelfront, protocol v30) |
 *   u32 eventsFrom (exclusive) | u32 eventsThrough (inclusive) | u16 eventCount | events...
 * [C45] roundSeed = seedFrom(seed of the round) (uint32): the client resets its mirror with it (spawn zones rolled like
 * the host's). The host passes it precomputed (HostSession.roundSeed); the default hashes sim.seed.
 */
export function encodeSnapshot(w, sim, client, controls, events, round, phaseOver, roundSeed = seedFrom(sim.seed)) {
  w.reset();
  w.u8(Q.version); w.u8(PACKET.SNAPSHOT); w.u16(0);
  w.u8(round);
  w.u32(roundSeed >>> 0);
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
  if (sim.defense && sim.monsters) {   // [C105] Monster Hunter too (no building: sim.core null, writeDefense)
    w.u8(1);
    writeDefense(w, sim, client.mechIndex >= 0 && client.mechIndex < nm ? mechs[client.mechIndex] : null, nm);
  } else if (sim.jungle && sim.monsters) {   // [C125] v38: the Steelfront jungle's monsters (the same section; counters = tally)
    w.u8(1);
    writeDefense(w, sim, client.mechIndex >= 0 && client.mechIndex < nm ? mechs[client.mechIndex] : null, nm,
      sim.jungle.tally, sim.jungle.hunt);
  } else w.u8(0);
  if (sim.reinforce) {   // [C67] team deathmatch section (protocol v15)
    w.u8(1);
    writeTdm(w, sim, nm);
  } else w.u8(0);
  if (sim.steelfront) {   // [C123] Steelfront section (protocol v30)
    w.u8(1);
    writeSteelfront(w, sim, nm);
  } else w.u8(0);
  writeEvents(w, events, client.ackEventTick, tick);
  if (w.overflow) return null;
  w.patchU16(2, w.pos);
  return w.finish();
}

/** Facing (rad) -> uint8 of a full turn (wrapped) */
function yawToU8(a) {
  const steps = Q.monsterYawSteps;
  const v = Math.round((a / TWO_PI) * steps) % steps;
  return v < 0 ? v + steps : (v === v ? v : 0);   // NaN -> 0
}

/** uint8 of a full turn -> rad in [-π, π) */
function u8ToYaw(v) {
  const a = (v / Q.monsterYawSteps) * TWO_PI;
  return a >= Math.PI ? a - TWO_PI : a;
}

/**
 * [C26] Defense section (protocol v8): waves, building, respawn, per-mech monster stats, the recipient's kills per monster
 * type / tier, then the monster pool as a bit mask of the used slots + one record per used slot (alive or dying).
 *   u16 wave | u8 active | u16 timer ms | u16 toSpawn | u8 bossToSpawn | u16 waveTotal | u8 waveBosses | u16 spawned |
 *   u16 killed | u32 killedTotal | u8 alive | u8 bossAlive | u8 openPortals | u32 openMask (bit p = portal p open, C24) |
 *   u8 readyMask | u8 readyHumans [C79, protocol v19] |
 *   f32 core hp | u8 core alive | u8 core hit ticks ago (255 = never / long ago) | i32 core destroyedTick |
 *   u8 mechs | mechs x u16 respawn ticks left (0xffff = none) |
 *   mechs x u8 protect x monsterTimeScale |
 *   u8 all (statsDue: 1 = every mech's stats follow, 0 = only the recipient's) [C78, protocol v18] | u8 own mech (255 none) |
 *   for each mech with all || i === own: (u16 monsterKills, u8 bossKills, u32 monsterDamage, f32 monsterXp,
 *            f32 monsterCredits, u16 deaths, u16 monsterKillsMelee [C33, protocol v10]) |
 *   u8 lift (bit 0 lift, bit 1 hunt [C107, v23]) | (lift) mechs x (u16 ride ticks left, i8 bay or -1) [C75, protocol v17:
 *   the defenders' bunker lift] | (hunt) mechs x (u8 holding monster slot + 1, 0 = standing | (held) u16 ms held,
 *   u8 release progress x pinProgressSteps) [C109, v25: knock-down] |
 *   u8 types | types x u16 own kills | u8 tiers | tiers x u16 own kills   (0 / 0 for a spectator)
 *   u8 capacity | u32 nextId | ceil(capacity / 8) x u8 used-slot mask (bit k of byte j = slot 8j + k) |
 *   per used slot: u16 nextId - id | u8 tier << typeBits | type | u8 (target + 1) << stateBits | state |
 *     i16 x, i16 z (monsterPosScale) | u8 yaw | u8 hp share (monsterHpSteps) | u16 maxHp / monsterMaxHpStep |
 *     u8 timer x monsterTimeScale | (hunt) i16 y (monsterPosScale) + u8 attack index (255 none) [C107, v23]
 * target = what a walking monster goes for, the strike target in a wind-up / strike / recovery (-1 = the building).
 */
// [C125] d = the counters to write (sim.defense; a Steelfront jungle: sim.jungle.tally - no waves, no building),
// huntRecords = the monster records carry height / attack (Defense / Hunter: d.hunt; the jungle: a boss type exists)
function writeDefense(w, sim, own, nm, d = sim.defense, huntRecords = !!d.hunt) {
  const c = sim.core, pool = sim.monsters;
  const tick = sim.tick;
  w.u16(d.wave); w.u8(d.phase === PHASE_ACTIVE ? 1 : 0); w.u16(Math.max(0, d.timer) * Q.timeScale);
  w.u16(d.toSpawn); w.u8(d.bossToSpawn); w.u16(d.waveTotal); w.u8(d.waveBosses); w.u16(d.spawned); w.u16(d.killed);
  w.u32(d.killedTotal); w.u8(d.alive); w.u8(d.bossAlive);
  w.u8(d.openPortals ?? 0); w.u32((d.openMask ?? 0) >>> 0);   // [C24] portals opened so far (view: dark / open, banner)
  w.u8((d.readyMask ?? 0) & NONE_U8); w.u8((d.readyHumans ?? 0) & NONE_U8);   // [C79] v19 (maxMechs 8 fits a byte)
  // [C105] Monster Hunter has no building: the same bytes with a whole, never hit building (the client has none either)
  if (c) { w.f32(c.hp); w.u8(c.alive ? 1 : 0); w.u8(ago(tick, c.hitTick)); w.i32(c.destroyedTick); }
  else { w.f32(0); w.u8(1); w.u8(NONE_U8); w.i32(-1); }
  const mechs = sim.mechs;
  w.u8(nm);
  for (let i = 0; i < nm; i++) {
    const t = d.respawnTick[i] ?? -1;
    w.u16(t < 0 ? NO_RESPAWN : Math.min(NO_RESPAWN - 1, Math.max(0, t - tick)));
  }
  for (let i = 0; i < nm; i++) {
    const m = mechs[i];
    w.u8((m.protect > 0 ? m.protect : 0) * Q.monsterTimeScale);
  }
  // [C78 QA, v18] round stats: the recipient's own every snapshot, the other mechs' only when statsDue (2 Hz, always after
  // the decision) - they are scoreboard numbers; saves ~19 B per other mech in most snapshots
  const oi = own && own.index >= 0 && own.index < nm ? own.index : -1;
  const all = statsDue(sim);
  w.u8(all ? 1 : 0);
  w.u8(oi >= 0 ? oi : NONE_U8);
  for (let i = 0; i < nm; i++) {
    if (!all && i !== oi) continue;
    const s = mechs[i].stats;
    w.u16(s.monsterKills ?? 0); w.u8(s.bossKills ?? 0); w.u32(Math.max(0, Math.round(s.monsterDamage ?? 0)));
    w.f32(s.monsterXp ?? 0); w.f32(s.monsterCredits ?? 0); w.u16(s.deaths ?? 0);
    w.u16(s.monsterKillsMelee ?? 0);   // [C33] (PacketWriter clamps to 0..65535) kills with a melee weapon (achievements)
  }
  const lift = d.lift;   // [C75] protocol v17: the lift of the defenders' bunker (src/sim/defenseLift.js)
  const hunt = huntRecords;   // [C107] v23: Monster Hunter - the monster records carry y + attack index ([C125] + jungle bosses)
  const sigForce = hunt && sim.world.defense?.sigForce === true;   // [C112] the client follows the host's dev switch
  const fxOn = hunt && sim.world.defense?.sigOn === true;          // [C113] v28: ranged signatures' state follows the monsters
  w.u8((lift ? LIFT_ON : 0) | (hunt ? HUNT_ON : 0) | (sigForce ? SIG_FORCE : 0) | (fxOn ? FX_ON : 0));
  if (lift) {
    for (let i = 0; i < nm; i++) { w.u16(lift.rideTicks[i]); w.i8(lift.bayOf[i]); }
  }
  if (hunt) {   // [C109] v25: knock-down per mech (holding monster slot + 1; held: ms held, release progress)
    for (let i = 0; i < nm; i++) {
      const m = mechs[i];
      const held = m.downed > 0 && m.pinnedBy >= 0;
      const pulled = !held && m.pulledBy >= 0 && m.pulledBy < PULLED_BIT - 1;   // [C112] v27: tentacles drag it
      w.u8(held ? m.pinnedBy + 1 : pulled ? PULLED_BIT | (m.pulledBy + 1) : 0);
      if (!held) continue;
      w.u16(Math.round(m.downed * Q.timeScale));
      w.u8(Math.round(pinProgress(sim, pool.list[m.pinnedBy]) * Q.pinProgressSteps));
    }
  }
  const byType = own?.stats.monsterKillsByType, byTier = own?.stats.monsterKillsByTier;
  const nt = byType ? Math.min(byType.length, NET_SESSION.maxMonsterTypes) : 0;
  w.u8(nt);
  for (let i = 0; i < nt; i++) w.u16(byType[i]);
  const nr = byTier ? Math.min(byTier.length, NET_SESSION.maxMonsterTiers) : 0;
  w.u8(nr);
  for (let i = 0; i < nr; i++) w.u16(byTier[i]);
  const list = pool.list;
  const cap = Math.min(pool.capacity, list.length, NET_SESSION.maxMonsters);
  w.u8(cap);
  w.u32(pool.nextId);
  for (let j = 0; j < cap; j += 8) {
    let bits = 0;
    for (let k = 0; k < 8 && j + k < cap; k++) if (list[j + k].active) bits |= 1 << k;
    w.u8(bits);
  }
  for (let i = 0; i < cap; i++) {
    const m = list[i];
    if (!m.active) continue;
    w.u16(Math.min(Q.monsterIdSpan, Math.max(0, pool.nextId - m.id)));
    w.u8((Math.min(TIER_MAX, Math.max(0, m.tier)) << Q.monsterTypeBits) | (m.type & TYPE_MASK));
    const target = (m.state === WALK_STATE ? m.target : m.strikeTarget) + 1;
    w.u8((Math.min(TARGET_MAX + 1, Math.max(0, target)) << Q.monsterStateBits) | (m.state & STATE_MASK));
    w.i16(m.x * Q.monsterPosScale); w.i16(m.z * Q.monsterPosScale);
    w.u8(yawToU8(m.yaw));
    w.u8(m.maxHp > 0 && m.hp > 0 ? Math.ceil((m.hp / m.maxHp) * Q.monsterHpSteps) : 0);
    w.u16(Math.ceil(Math.max(0, m.maxHp) / Q.monsterMaxHpStep));
    w.u8(Math.max(0, m.timer) * Q.monsterTimeScale);
    if (hunt) {   // [C107] height, attack; [C112] v27: + the signature phase in the same byte
      w.i16(m.y * Q.monsterPosScale);
      const a = m.atk >= 0 && m.atk < ATK_MASK ? m.atk + 1 : 0;
      const sg = m.sig > 0 && m.sig <= SIG_MAX ? m.sig : 0;
      w.u8(a | (sg << ATK_BITS));
    }
  }
  if (fxOn) writeRangedFx(w, sim, nm);   // [C113] v28
  if (sim.crystals) {   // [C74] protocol v16; [C105] Monster Hunter: points + upgrades without structures (no wire change)
    w.u8(1);
    writeBuild(w, sim, own, nm);
  } else w.u8(0);
}

const msOf = (s) => Math.round(Math.max(0, s) * Q.timeScale);
// [C113 round 2] mech statuses travel in whole ticks: the client's prediction (stepMechStatus, -dt a tick) ends them in the
// same tick as the host (ms rounding made it one tick late)
const ticksOf = (s) => Math.round(Math.max(0, s) * ARENA_SIM.hz);
const secOfTicks = (n) => n / ARENA_SIM.hz;
const stepOf = (v) => Math.round(Math.min(1, Math.max(0, v)) * STATUS_STEPS);

/**
 * [C113] v28: the FX part of the Defense section (FX_ON): per mech u8 status bits (ST_*) + slow u8 leg share, u16 ticks | lock
 * u16 ticks | blind, ink, sway u8 strength, u16 ticks each (ARENA_SIM.hz; round 2); u8 zone count + per zone u8 pool slot, u8 kind, u16 id, i16 x / z,
 * u8 radius, u16 ms left, u16 ms long (+ i16 start x / z of a flying kind); u8 flyer count + per flyer u8 pool slot,
 * u16 id, i16 x / y / z, u8 HP share, i8 target mech. No monster slot travels: a zone outlives its monster (kind, place and
 * timers carry the look).
 */
function writeRangedFx(w, sim, nm) {
  const mechs = sim.mechs;
  for (let i = 0; i < nm; i++) {
    const p = mechs[i];
    const bits = (p.slowT > 0 ? ST_SLOW : 0) | (p.lockT > 0 ? ST_LOCK : 0) | (p.blindT > 0 ? ST_BLIND : 0)
      | (p.inkT > 0 ? ST_INK : 0) | (p.swayT > 0 ? ST_SWAY : 0);
    w.u8(bits);
    if (bits & ST_SLOW) { w.u8(stepOf(p.slowMul)); w.u16(ticksOf(p.slowT)); }
    if (bits & ST_LOCK) w.u16(ticksOf(p.lockT));
    if (bits & ST_BLIND) { w.u8(stepOf(p.blind)); w.u16(ticksOf(p.blindT)); }
    if (bits & ST_INK) { w.u8(stepOf(p.ink)); w.u16(ticksOf(p.inkT)); }
    if (bits & ST_SWAY) { w.u8(stepOf(p.sway)); w.u16(ticksOf(p.swayT)); }
  }
  const fx = sim.monsters.fx;
  const zs = fx ? fx.zones : null, fs = fx ? fx.flyers : null;
  let nz = 0, nf = 0;
  if (zs) for (let k = 0; k < zs.length && k < NONE_U8; k++) if (zs[k].active && nz < Q.rfxMaxZones) nz++;
  if (fs) for (let k = 0; k < fs.length && k < NONE_U8; k++) if (fs[k].active && nf < Q.rfxMaxFlyers) nf++;
  w.u8(nz);
  for (let k = 0, n = 0; zs && k < zs.length && n < nz; k++) {
    const z = zs[k];
    if (!z.active) continue;
    n++;
    w.u8(k); w.u8(z.kind); w.u16(z.id);
    w.i16(z.x * Q.monsterPosScale); w.i16(z.z * Q.monsterPosScale);
    w.u8(Math.round(z.r * Q.rfxRadiusScale)); w.u16(msOf(z.t)); w.u16(msOf(z.dur));
    if (zoneFlies(z.kind)) { w.i16(z.sx * Q.monsterPosScale); w.i16(z.sz * Q.monsterPosScale); }
  }
  w.u8(nf);
  for (let k = 0, n = 0; fs && k < fs.length && n < nf; k++) {
    const f = fs[k];
    if (!f.active) continue;
    n++;
    w.u8(k); w.u16(f.id);
    w.i16(f.x * Q.monsterPosScale); w.i16(f.y * Q.monsterPosScale); w.i16(f.z * Q.monsterPosScale);
    w.u8(f.maxHp > 0 && f.hp > 0 ? Math.ceil((f.hp / f.maxHp) * Q.monsterHpSteps) : 0);
    w.i8(f.target);
  }
}

/** [C113] v28: reads the FX part (writeRangedFx) into d (mech statuses, zones, flyers); false = broken */
function readRangedFx(r, d, nm) {
  for (let i = 0; i < nm; i++) {
    const s = d.mech[i];
    const bits = r.u8();
    if (!r.ok || bits > ST_ALL) return false;
    s.slowT = 0; s.slowMul = 1; s.lockT = 0; s.blind = 0; s.blindT = 0; s.ink = 0; s.inkT = 0; s.sway = 0; s.swayT = 0;
    if (bits & ST_SLOW) { s.slowMul = r.u8() / STATUS_STEPS; s.slowT = secOfTicks(r.u16()); }
    if (bits & ST_LOCK) s.lockT = secOfTicks(r.u16());
    if (bits & ST_BLIND) { s.blind = r.u8() / STATUS_STEPS; s.blindT = secOfTicks(r.u16()); }
    if (bits & ST_INK) { s.ink = r.u8() / STATUS_STEPS; s.inkT = secOfTicks(r.u16()); }
    if (bits & ST_SWAY) { s.sway = r.u8() / STATUS_STEPS; s.swayT = secOfTicks(r.u16()); }
  }
  const nz = r.u8();
  if (!r.ok || nz > d.zones.length) return false;
  d.zoneCount = nz;
  for (let i = 0; i < nz; i++) {
    const z = d.zones[i];
    z.k = r.u8(); z.kind = r.u8(); z.id = r.u16();
    z.x = r.i16() / Q.monsterPosScale; z.z = r.i16() / Q.monsterPosScale;
    z.r = r.u8() / Q.rfxRadiusScale; z.t = r.u16() / Q.timeScale; z.dur = r.u16() / Q.timeScale;
    if (z.kind === RZONE.NONE || z.kind > RZONE_MAX) return false;
    if (zoneFlies(z.kind)) { z.sx = r.i16() / Q.monsterPosScale; z.sz = r.i16() / Q.monsterPosScale; } else { z.sx = z.x; z.sz = z.z; }
  }
  const nf = r.u8();
  if (!r.ok || nf > d.flyers.length) return false;
  d.flyerCount = nf;
  for (let i = 0; i < nf; i++) {
    const f = d.flyers[i];
    f.k = r.u8(); f.id = r.u16();
    f.x = r.i16() / Q.monsterPosScale; f.y = r.i16() / Q.monsterPosScale; f.z = r.i16() / Q.monsterPosScale;
    f.hp = r.u8() / Q.monsterHpSteps; f.target = r.i8();
    if (f.target >= nm) return false;
  }
  return r.ok;
}

/** [C74] Decoded build part of the Defense section (preallocated; fields as sim.defense points / structures / crystals) */
function createSnapshotBuild() {
  const S = NET_SESSION;
  const structures = [];
  for (let i = 0; i < SNAP_MAX_STRUCTURES; i++) {
    structures.push({ active: false, id: 0, type: 0, owner: -1, x: 0, z: 0, rot: 0, hp: 0, done: false, progress: 0,
      builder: -1, aimYaw: 0, target: -1, beamOn: false, beamX: 0, beamY: 0, beamZ: 0 });
  }
  const crystals = [];
  for (let i = 0; i < SNAP_MAX_CRYSTALS; i++) crystals.push({ active: false, id: 0, x: 0, z: 0, points: 0, life: 0 });
  return {
    present: false,
    ownIndex: -1, points: 0, earned: 0, spent: 0,   // the recipient's own points only (points are personal)
    // [C78] upgrades: present (the match has them), levels open per branch, the recipient's own levels per branch
    upgradesPresent: false, unlocked: 0, levels: new Array(UPGRADE_BRANCHES_MAX).fill(0),
    crystalsPresent: false,                         // the crystal block (+ earned / spent) came in this snapshot
    work: 0, workSlot: -1, buildOpHeld: 0,   // the recipient's own mech
    structureCap: 0, structureNextId: 0, structures,
    crystalCap: 0, crystalNextId: 0, crystals,
  };
}

const pts = (v) => Math.max(0, Math.round(v * POINTS_SCALE));

/**
 * [C74] Build part (protocol v16), after the monster pool:
 *   u8 own mech index (255 = spectator) | (own) u32 points (hundredths; points are personal: only the recipient's) |
 *   [C78, v18] upgrades (writeUpgrades: u8 branches << 4 | open, (own) the own levels as nibbles) |
 *   u8 own work (0 none / spectator) | u8 own work slot (255 none) | u8 own buildOpHeld |
 *   u8 structure cap (0 = none standing) | u32 nextId | ceil(cap / 8) x u8 used-slot mask |
 *   per used slot: u16 nextId - id | u8 type | i8 owner | u8 rot | done << 2 | beam << 3 | i32 x, i32 z (cm) |
 *     u16 hp x 10 | u8 progress x 255 | i8 builder | u8 aimYaw | i8 target | (beam on) i16 x, y, z of its end (dm) |
 *   u8 crystal block present (crystalsDue) | (present) (own) u32 earned, u32 spent | u8 crystal cap | u32 nextId |
 *     mask | per used slot: u16 nextId - id | i16 x, i16 z (dm) | u16 points x 100 | u8 life x 10
 */
function writeBuild(w, sim, own, nm) {
  const d = sim.defense;
  const oi = own && own.index >= 0 && own.index < nm ? own.index : -1;
  w.u8(oi >= 0 ? oi : NONE_U8);
  if (oi >= 0) w.u32(pts(d.points[oi]));
  writeUpgrades(w, sim, oi);   // [C78] protocol v18
  w.u8(own ? own.work : 0);
  w.u8(own && own.workSlot >= 0 ? own.workSlot : NONE_U8);
  w.u8(own ? own.buildOpHeld : 0);
  const st = sim.structures;   // [C105] null in Monster Hunter: written as 'none standing'
  const list = st ? st.list : null;
  const cap = st && st.active > 0 ? Math.min(list.length, SNAP_MAX_STRUCTURES) : 0;   // none standing: no mask
  w.u8(cap);
  w.u32(st ? st.nextId : 0);
  for (let j = 0; j < cap; j += 8) {
    let bits = 0;
    for (let k = 0; k < 8 && j + k < cap; k++) if (list[j + k].active) bits |= 1 << k;
    w.u8(bits);
  }
  for (let i = 0; i < cap; i++) {
    const s = list[i];
    if (!s.active) continue;
    w.u16(Math.min(ID_SPAN, Math.max(0, st.nextId - s.id)));
    w.u8(s.type); w.i8(s.owner);
    w.u8((s.rot & S_ROT_MASK) | (s.done ? S_DONE : 0) | (s.beamOn ? S_BEAM : 0));
    w.i32(posQ(s.x)); w.i32(posQ(s.z));
    w.u16(Math.ceil(Math.max(0, s.hp) * HP_SCALE));
    w.u8(Math.round(s.progress * PROGRESS_STEPS));
    w.i8(s.builder);
    w.u8(yawToU8(s.aimYaw));
    w.i8(s.target);
    if (s.beamOn) { w.i16(s.beamX * BEAM_POS_SCALE); w.i16(s.beamY * BEAM_POS_SCALE); w.i16(s.beamZ * BEAM_POS_SCALE); }
  }
  if (!crystalsDue(sim)) { w.u8(0); return; }
  w.u8(1);
  if (oi >= 0) { w.u32(pts(d.pointsEarned[oi])); w.u32(pts(d.pointsSpent[oi])); }   // round stats: as rarely as crystals
  const pool = sim.crystals;
  const cl = pool.list;
  const cc = Math.min(cl.length, SNAP_MAX_CRYSTALS);
  w.u8(cc);
  w.u32(pool.nextId);
  for (let j = 0; j < cc; j += 8) {
    let bits = 0;
    for (let k = 0; k < 8 && j + k < cc; k++) if (cl[j + k].active) bits |= 1 << k;
    w.u8(bits);
  }
  for (let i = 0; i < cc; i++) {
    const c = cl[i];
    if (!c.active) continue;
    w.u16(Math.min(ID_SPAN, Math.max(0, pool.nextId - c.id)));
    w.i16(c.x * CRYSTAL_POS_SCALE); w.i16(c.z * CRYSTAL_POS_SCALE);
    w.u16(pts(c.points));
    w.u8(Math.max(0, c.life) * CRYSTAL_LIFE_SCALE);
  }
}

/**
 * [C78] Upgrades in the build part (after the own points): u8 branches << 4 | levels open (0 = no upgrades in this match) |
 * (own mech, branches > 0) ceil(branches / 2) x u8: the own levels, two per byte (branch 2k low nibble, 2k + 1 high).
 * Levels are personal like the points (only the recipient's travel); the open levels are the same for everybody.
 */
function writeUpgrades(w, sim, oi) {
  const u = sim.upgrades;
  if (!u) { w.u8(0); return; }
  const nb = u.branches;
  w.u8((nb << UPG_SHIFT) | Math.min(UPGRADE_LEVEL_MAX, u.unlocked));
  if (oi < 0) return;
  for (let k = 0; k < nb; k += 2) {
    const lo = u.level[oi * nb + k];
    const hi = k + 1 < nb ? u.level[oi * nb + k + 1] : 0;
    w.u8((lo & UPG_MASK) | ((hi & UPG_MASK) << UPG_SHIFT));
  }
}

/** [C78] Reads the upgrades of the build part into b (upgradesPresent, unlocked, levels); false = malformed */
function readUpgrades(r, b) {
  const h = r.u8();
  const nb = h >> UPG_SHIFT;
  if (!r.ok || nb > UPGRADE_BRANCHES_MAX) return false;
  b.upgradesPresent = nb > 0;
  b.unlocked = h & UPG_MASK;
  const lv = b.levels;
  for (let k = 0; k < lv.length; k++) lv[k] = 0;
  if (nb === 0 || b.ownIndex < 0) return r.ok;
  for (let k = 0; k < nb; k += 2) {
    const v = r.u8();
    lv[k] = v & UPG_MASK;
    if (k + 1 < nb) lv[k + 1] = v >> UPG_SHIFT;
  }
  return r.ok;
}

/**
 * [C74] Does this tick's snapshot carry the crystal block? Once per CRYSTAL_SNAP_SECONDS: the ticks of the period's first
 * snapshot interval (hz / snapshotHz ticks), so exactly one snapshot of every period has it whatever the snapshot phase.
 * After a decided round always (the frozen end state).
 */
export function crystalsDue(sim) {
  const period = Math.max(1, Math.round(CRYSTAL_SNAP_SECONDS * sim.hz));
  const span = Math.max(1, Math.ceil(sim.hz / NET_SESSION.snapshotHz));
  return sim.winnerTeam >= 0 || sim.tick % period < span;
}

/**
 * [C78 QA] Does this tick's snapshot carry every mech's Defense round stats (not only the recipient's)? The same slow
 * cadence as the crystals (crystalsDue: once per CRYSTAL_SNAP_SECONDS, always after a decided round - the final numbers).
 */
export const statsDue = (sim) => crystalsDue(sim);

/** [C74] Reads the build part into b; false = malformed */
function readBuild(r, b) {
  b.present = true;
  const oi = r.u8();
  if (!r.ok || (oi !== NONE_U8 && oi >= NET_SESSION.maxMechs)) return false;
  b.ownIndex = oi === NONE_U8 ? -1 : oi;
  if (b.ownIndex >= 0) b.points = r.u32() / POINTS_SCALE;
  if (!readUpgrades(r, b)) return false;   // [C78] protocol v18
  b.work = r.u8();
  const ws = r.u8();
  b.workSlot = ws === NONE_U8 ? -1 : ws;
  b.buildOpHeld = r.u8();
  const cap = r.u8();
  if (!r.ok || cap > b.structures.length) return false;
  b.structureCap = cap;
  b.structureNextId = r.u32();
  const list = b.structures;
  for (let i = 0; i < list.length; i++) { list[i].active = false; list[i].beamOn = false; }
  let maskAt = r.pos;
  let maskBytes = Math.ceil(cap / 8);
  if (!r.has(maskBytes)) return false;
  r.pos += maskBytes;
  for (let i = 0; i < cap; i++) {
    if ((r.peekU8(maskAt + (i >> 3)) & (1 << (i & 7))) === 0) continue;
    const s = list[i];
    s.active = true;
    s.id = b.structureNextId - r.u16();
    s.type = r.u8(); s.owner = r.i8();
    const f = r.u8();
    s.rot = f & S_ROT_MASK; s.done = (f & S_DONE) !== 0; s.beamOn = (f & S_BEAM) !== 0;
    s.x = r.i32() / Q.posScale; s.z = r.i32() / Q.posScale;
    s.hp = r.u16() / HP_SCALE;
    s.progress = r.u8() / PROGRESS_STEPS;
    s.builder = r.i8();
    s.aimYaw = u8ToYaw(r.u8());
    s.target = r.i8();
    if (s.beamOn) { s.beamX = r.i16() / BEAM_POS_SCALE; s.beamY = r.i16() / BEAM_POS_SCALE; s.beamZ = r.i16() / BEAM_POS_SCALE; }
  }
  const has = r.u8();
  if (!r.ok || has > 1) return false;
  b.crystalsPresent = has === 1;
  if (!b.crystalsPresent) return true;   // crystals, earned / spent: the last ones received stand (NetMirror)
  if (b.ownIndex >= 0) { b.earned = r.u32() / POINTS_SCALE; b.spent = r.u32() / POINTS_SCALE; }
  const cc = r.u8();
  if (!r.ok || cc > b.crystals.length) return false;
  b.crystalCap = cc;
  b.crystalNextId = r.u32();
  const cl = b.crystals;
  for (let i = 0; i < cl.length; i++) cl[i].active = false;
  maskAt = r.pos;
  maskBytes = Math.ceil(cc / 8);
  if (!r.has(maskBytes)) return false;
  r.pos += maskBytes;
  for (let i = 0; i < cc; i++) {
    if ((r.peekU8(maskAt + (i >> 3)) & (1 << (i & 7))) === 0) continue;
    const c = cl[i];
    c.active = true;
    c.id = b.crystalNextId - r.u16();
    c.x = r.i16() / CRYSTAL_POS_SCALE; c.z = r.i16() / CRYSTAL_POS_SCALE;
    c.points = r.u16() / POINTS_SCALE;
    c.life = r.u8() / CRYSTAL_LIFE_SCALE;
  }
  return r.ok;
}

/** [C26] Reads the Defense section into snap.defense; false = malformed */
function readDefense(r, d, tick) {
  d.present = true;
  d.wave = r.u16(); d.active = r.u8() === 1; d.timer = r.u16() / Q.timeScale;
  d.toSpawn = r.u16(); d.bossToSpawn = r.u8(); d.waveTotal = r.u16(); d.waveBosses = r.u8(); d.spawned = r.u16();
  d.killed = r.u16(); d.killedTotal = r.u32(); d.alive = r.u8(); d.bossAlive = r.u8();
  d.openPortals = r.u8(); d.openMask = r.u32();
  d.readyMask = r.u8(); d.readyHumans = r.u8();   // [C79] v19
  d.coreHp = r.f32(); d.coreAlive = r.u8() === 1;
  const ha = r.u8();
  d.coreHitTick = ha === NONE_U8 ? -1 : tick - ha;
  d.coreDestroyedTick = r.i32();
  if (!r.ok || !Number.isFinite(d.coreHp)) return false;
  const nm = r.u8();
  if (!r.ok || nm > d.mech.length) return false;
  d.respawnCount = nm; d.mechCount = nm;
  for (let i = 0; i < nm; i++) { const t = r.u16(); d.respawnTick[i] = t === NO_RESPAWN ? -1 : tick + t; }
  for (let i = 0; i < nm; i++) d.mech[i].protect = r.u8() / Q.monsterTimeScale;
  const all = r.u8();   // [C78 QA, v18] 1 = every mech's stats, 0 = only the recipient's (index below)
  const oi = r.u8();
  if (!r.ok || all > 1 || (oi !== NONE_U8 && oi >= nm)) return false;
  d.statsAll = all === 1;
  for (let i = 0; i < nm; i++) {
    const s = d.mech[i];
    s.statsPresent = d.statsAll || i === oi;
    if (!s.statsPresent) continue;   // the last received numbers stand (NetMirror copies only present ones)
    s.monsterKills = r.u16(); s.bossKills = r.u8(); s.monsterDamage = r.u32();
    s.monsterXp = r.f32(); s.monsterCredits = r.f32(); s.deaths = r.u16();
    s.monsterKillsMelee = r.u16();   // [C33]
    if (!Number.isFinite(s.monsterXp) || !Number.isFinite(s.monsterCredits) || s.monsterXp < 0 || s.monsterCredits < 0) return false;
  }
  const lb = r.u8();   // [C75] protocol v17: bit 0 lift; [C107] v23: bit 1 Monster Hunter monster records
  if (!r.ok || lb > (LIFT_ON | HUNT_ON | SIG_FORCE | FX_ON)) return false;
  d.lift = (lb & LIFT_ON) !== 0;
  d.hunt = (lb & HUNT_ON) !== 0;
  d.sigForce = d.hunt && (lb & SIG_FORCE) !== 0;   // [C112] v27
  d.fx = d.hunt && (lb & FX_ON) !== 0;             // [C113] v28
  if ((lb & FX_ON) !== 0 && !d.hunt) return false;
  for (let i = 0; i < nm; i++) {
    const s = d.mech[i];
    if (d.lift) { s.ride = r.u16(); s.bay = r.i8(); } else { s.ride = 0; s.bay = -1; }
  }
  for (let i = 0; i < nm; i++) {   // [C109] v25: knock-down (Monster Hunter only)
    const s = d.mech[i];
    s.pinnedBy = -1; s.downed = 0; s.pinProgress = 0; s.pulledBy = -1;
    if (!d.hunt) continue;
    const pb = r.u8();
    if (pb === 0) continue;
    if ((pb & PULLED_BIT) !== 0) {   // [C112] v27: pulled by a monster's tentacles
      s.pulledBy = (pb & (PULLED_BIT - 1)) - 1;
      if (s.pulledBy < 0 || s.pulledBy >= d.monsters.length) return false;
      continue;
    }
    s.pinnedBy = pb - 1;
    if (s.pinnedBy >= d.monsters.length) return false;
    s.downed = Math.max(r.u16() / Q.timeScale, PIN_MIN_DOWNED);
    s.pinProgress = Math.min(1, r.u8() / Q.pinProgressSteps);
  }
  if (!r.ok) return false;
  const nt = r.u8();
  if (!r.ok || nt > d.killsByType.length) return false;
  d.typeCount = nt;
  for (let i = 0; i < nt; i++) d.killsByType[i] = r.u16();
  const nr = r.u8();
  if (!r.ok || nr > d.killsByTier.length) return false;
  d.tierCount = nr;
  for (let i = 0; i < nr; i++) d.killsByTier[i] = r.u16();
  const cap = r.u8();
  if (!r.ok || cap > d.monsters.length) return false;
  d.capacity = cap;
  d.nextId = r.u32();
  const list = d.monsters;
  for (let i = 0; i < list.length; i++) list[i].active = false;
  const maskAt = r.pos;
  const maskBytes = Math.ceil(cap / 8);
  if (!r.has(maskBytes)) return false;
  r.pos += maskBytes;
  for (let i = 0; i < cap; i++) {
    if ((r.peekU8(maskAt + (i >> 3)) & (1 << (i & 7))) === 0) continue;
    const m = list[i];
    m.active = true;
    m.id = d.nextId - r.u16();
    const tt = r.u8();
    m.type = tt & TYPE_MASK; m.tier = tt >> Q.monsterTypeBits;
    const st = r.u8();
    m.state = st & STATE_MASK; m.target = (st >> Q.monsterStateBits) - 1;
    m.x = r.i16() / Q.monsterPosScale; m.z = r.i16() / Q.monsterPosScale;
    m.yaw = u8ToYaw(r.u8());
    const share = r.u8() / Q.monsterHpSteps;
    m.maxHp = r.u16() * Q.monsterMaxHpStep;
    m.hp = share * m.maxHp;
    m.timer = r.u8() / Q.monsterTimeScale;
    if (d.hunt) {   // [C107] v23
      m.y = r.i16() / Q.monsterPosScale;
      const a = r.u8();
      m.atk = (a & ATK_MASK) - 1;   // [C112] v27: attack + 1 | signature phase << 3
      m.sig = a >> ATK_BITS;
    } else { m.y = 0; m.atk = -1; m.sig = 0; }
  }
  d.zoneCount = 0; d.flyerCount = 0;   // [C113] v28
  if (d.fx) { if (!readRangedFx(r, d, nm)) return false; } else {
    for (let i = 0; i < nm; i++) {
      const s = d.mech[i];
      s.slowT = 0; s.slowMul = 1; s.lockT = 0; s.blind = 0; s.blindT = 0; s.ink = 0; s.inkT = 0; s.sway = 0; s.swayT = 0;
    }
  }
  d.build.present = false;   // [C74] protocol v16
  const hasBuild = r.u8();
  if (!r.ok || hasBuild > 1) return false;
  if (hasBuild === 1 && !readBuild(r, d.build)) return false;
  return r.ok;
}

/**
 * Weapon state of the recipient's own mech, bit-exact (protocol v4): its prediction (ClientPredictor) then decides
 * shots on the same ticks as the host. A weapon whose interval is a whole number of ticks (autocannon 0.1 s = 3 ticks
 * at 30 Hz) reaches cooldown 0 exactly on a tick, where only floating-point noise decides "fire now or next tick";
 * the wire's ms rounding of the timers (and the 1/1000 of the energy split behind the fire rate factor) flipped that
 * and moved predicted shots by a tick. 0 arms = spectator.
 *   u8 arms | (arms > 0) f64 heat | f64 energy shield, weapons, move |
 *   arms x (f64 cooldown, f64 reloadTimer, f64 raise, f64 raiseIdle, f64 swingTimer,   (v5: arm raise, C13)
 *           f64 refillWait, f64 refillTimer)                                            (v13: magazine refill, C54)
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
    w.f64(a.refillWait); w.f64(a.refillTimer);   // [C54]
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
    const fw = r.f64(), ft = r.f64();   // [C54] refill delay / step left
    if (!Number.isFinite(c) || !Number.isFinite(t) || !(ra >= 0 && ra <= 1) || !Number.isFinite(ri) || !Number.isFinite(sw)) return false;
    if (!Number.isFinite(fw) || !Number.isFinite(ft)) return false;
    o.cooldown[i] = c; o.reloadTimer[i] = t; o.raise[i] = ra; o.raiseIdle[i] = ri; o.swingTimer[i] = sw;
    o.refillWait[i] = fw; o.refillTimer[i] = ft;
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
    w.i16(e.x * S); w.i16(e.y * S); w.i16(e.z * S);
    if (ID_EVENT[e.type] === 1) w.u32(e.u);   // [C26] monster id: grows all round, too big for i16 x eventPosScale
    else w.i16(e.u * S);
    w.i16(e.v * S);
    written++;
  }
}

/** Decodes a snapshot (r attached) into snap; false = malformed (drop it; snap may be half-written) */
export function decodeSnapshot(r, snap) {
  if (!readHeader(r, PACKET.SNAPSHOT)) return false;
  snap.round = r.u8();
  snap.roundSeed = r.u32();   // [C45]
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
  const hasDefense = r.u8();
  snap.defense.present = false;
  if (hasDefense === 1 && !readDefense(r, snap.defense, tick)) return false;
  const hasTdm = r.u8();   // [C67]
  snap.tdm.present = false;
  if (hasTdm === 1 && !readTdm(r, snap.tdm)) return false;
  const hasSf = r.u8();   // [C123]
  snap.steelfront.present = false;
  snap.steelfront.veh.present = false;   // [C124]
  snap.steelfront.shop.present = false; snap.steelfront.shop.loadouts = false; snap.steelfront.shop.fitCount = 0;   // [C126]
  if (hasSf === 1 && !readSteelfront(r, snap.steelfront)) return false;
  snap.steelfront.veh.tick = tick;       // [C124] the mirror interpolates the units between two snapshots' ticks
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
    e.x = r.i16() / S; e.y = r.i16() / S; e.z = r.i16() / S;
    e.u = ID_EVENT[e.type] === 1 ? r.u32() : r.i16() / S;
    e.v = r.i16() / S;
    if (e.tick <= snap.eventsFrom) return false;
  }
  return r.ok;
}

/** Writer big enough for any packet of this protocol */
export const createPacketWriter = () => new PacketWriter(NET_LIMITS.maxPacketBytes);
