// STEEL MEN: Crew - lossless encoding of the commands of human-controlled mechs (block TM2, replay layer C).
// The simulation must get exactly the same numbers again, so values are stored as float64 (never quantised) and only
// when they change: a record = varint tick delta | u16 mask | the changed float64 values | varint flags (if changed).
// Fields (bit order): throttle, turn, strafe, aimYaw, aimPitch, lockIndex, energy.shield, energy.weapons, energy.move,
// bit 9 = flag field (bits of FLAGS). Start state = a neutral command (createCommand), so an idle stretch costs nothing.
// Ticks are 1-based: tick t = sim.tick after the step that used the command.
//
// Versions (TESTER.replayVersion; Replay.js reads TESTER.replayMinVersion .. replayVersion):
//   1 (TM2)  flags = u8 of the first 6 INPUT_FLAGS
//   2 (C85)  flags = varint, + ability1, ability2 (C85 slots) and service (C60). Flags are only ever appended: a v1
//            flag byte is < 0x40, which is the same single byte as a varint, and the new bits read as 0 - v1 logs
//            decode unchanged with this decoder.
//   3 (C86)  the same encoding as 2; only the simulation set-up differs (bot active-ability sets, Replay.js activeBots).
//   [C126 round 3] + EXTRA_FIELDS (Steelfront purchase: shopSlot, shopItem): integers as varints after the flags, mask bits
//            FLAG_BIT + 1 + j. Old logs never set those bits and decode unchanged (TESTER.replayVersion: see the C126 note).
import { createCommand } from '../sim/mech.js';
import { GrowBytes } from './GrowBuffer.js';

export const INPUT_FIELDS = Object.freeze(['throttle', 'turn', 'strafe', 'aimYaw', 'aimPitch', 'lockIndex']);
const ENERGY_FIELDS = Object.freeze(['shield', 'weapons', 'move']);
// append only (bit i = index i; see the versions above)
export const INPUT_FLAGS = Object.freeze(['legsAlign', 'sprint', 'fireLeft', 'fireRight', 'centerTorso', 'lockTarget',
  'ability1', 'ability2', 'service']);
const NUM = INPUT_FIELDS.length + ENERGY_FIELDS.length;
const FLAG_BIT = NUM;   // mask bit of the flag byte
// [C126 round 3] append only: non-negative integer fields, varint, mask bit FLAG_BIT + 1 + index
export const EXTRA_FIELDS = Object.freeze(['shopSlot', 'shopItem']);
const EXTRA_BIT = FLAG_BIT + 1;
const extraOf = (cmd, j) => { const v = cmd[EXTRA_FIELDS[j]]; return Number.isInteger(v) && v > 0 ? v : 0; };

const finite = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);   // the simulation zeroes these too

function neutralState(out) {
  const n = createCommand();
  for (let i = 0; i < INPUT_FIELDS.length; i++) out[i] = n[INPUT_FIELDS[i]];
  for (let i = 0; i < ENERGY_FIELDS.length; i++) out[INPUT_FIELDS.length + i] = n.energy[ENERGY_FIELDS[i]];
  return 0;
}

/** Writes the commands of one mech into a GrowBytes stream */
export class InputEncoder {
  constructor(bytes = new GrowBytes()) {
    this.bytes = bytes;
    this.prev = new Float64Array(NUM);
    this.prevFlags = neutralState(this.prev);
    this.prevExtra = new Int32Array(EXTRA_FIELDS.length);   // [C126 round 3]
    this.lastTick = 0;
    this.records = 0;
  }

  /** @returns {number} bit 1 = something changed, bit 2 = the energy split changed (counter) */
  push(tick, cmd) {
    const prev = this.prev;
    let mask = 0;
    let flags = 0;
    for (let i = 0; i < INPUT_FLAGS.length; i++) if (cmd[INPUT_FLAGS[i]] === true) flags |= 1 << i;
    const e = cmd.energy;
    for (let i = 0; i < NUM; i++) {
      const v = i < INPUT_FIELDS.length ? finite(cmd[INPUT_FIELDS[i]]) : finite(e?.[ENERGY_FIELDS[i - INPUT_FIELDS.length]]);
      if (v !== prev[i]) mask |= 1 << i;
    }
    const energyBits = (7 << INPUT_FIELDS.length);
    const energyChanged = (mask & energyBits) !== 0;
    if (flags !== this.prevFlags) mask |= 1 << FLAG_BIT;
    for (let j = 0; j < EXTRA_FIELDS.length; j++) if (extraOf(cmd, j) !== this.prevExtra[j]) mask |= 1 << (EXTRA_BIT + j);
    if (mask === 0) return 0;
    const b = this.bytes;
    b.varint(tick - this.lastTick);
    this.lastTick = tick;
    b.u16(mask);
    for (let i = 0; i < NUM; i++) {
      if ((mask & (1 << i)) === 0) continue;
      const v = i < INPUT_FIELDS.length ? finite(cmd[INPUT_FIELDS[i]]) : finite(e?.[ENERGY_FIELDS[i - INPUT_FIELDS.length]]);
      b.f64(v);
      prev[i] = v;
    }
    if (mask & (1 << FLAG_BIT)) { b.varint(flags); this.prevFlags = flags; }
    for (let j = 0; j < EXTRA_FIELDS.length; j++) {
      if ((mask & (1 << (EXTRA_BIT + j))) === 0) continue;
      const v = extraOf(cmd, j);
      b.varint(v);
      this.prevExtra[j] = v;
    }
    b.commit();
    this.records++;
    return energyChanged ? 3 : 1;
  }
}

const view = new DataView(new ArrayBuffer(8));

/** Reads a stream back: advanceTo(tick, cmd) applies every record up to that tick and leaves the held state in cmd */
export class InputDecoder {
  /** @param {Uint8Array} bytes */
  constructor(bytes) {
    this.bytes = bytes;
    this.pos = 0;
    this.state = new Float64Array(NUM);
    this.flags = neutralState(this.state);
    this.extra = new Int32Array(EXTRA_FIELDS.length);   // [C126 round 3]
    this.tick = 0;         // tick of the record read last
    this.nextTick = -1;     // tick of the record waiting (-1 = none read yet / end of stream: Infinity)
    this.pendingMask = 0;
    this.#readHeader();
  }

  #varint() {
    let v = 0, shift = 0;
    for (;;) {
      const b = this.bytes[this.pos++];
      v |= (b & 0x7f) << shift;
      if ((b & 0x80) === 0) return v >>> 0;
      shift += 7;
    }
  }

  /** Reads the next record header; an incomplete record at the end (a cut stream) = end of data, never zeros */
  #readHeader() {
    const len = this.bytes.length;
    const start = this.pos;
    if (start >= len) { this.nextTick = Infinity; return; }
    let p = start;
    while (p < len && (this.bytes[p] & 0x80) !== 0) p++;   // varint end
    if (p + 2 >= len) { this.nextTick = Infinity; return; }   // + 2 mask bytes
    const mask = this.bytes[p + 1] | (this.bytes[p + 2] << 8);
    let need = p + 3;
    for (let i = 0; i < NUM; i++) if (mask & (1 << i)) need += 8;
    if (mask & (1 << FLAG_BIT)) {   // varint flags (v1: one byte < 0x80, the same)
      while (need < len && (this.bytes[need] & 0x80) !== 0) need++;
      need += 1;
    }
    for (let j = 0; j < EXTRA_FIELDS.length; j++) {   // [C126 round 3] varint extras
      if ((mask & (1 << (EXTRA_BIT + j))) === 0) continue;
      while (need < len && (this.bytes[need] & 0x80) !== 0) need++;
      need += 1;
    }
    if (need > len) { this.nextTick = Infinity; return; }
    this.nextTick = this.tick + this.#varint();
    this.pendingMask = this.bytes[this.pos] | (this.bytes[this.pos + 1] << 8);
    this.pos += 2;
  }

  #applyRecord() {
    const mask = this.pendingMask;
    for (let i = 0; i < NUM; i++) {
      if ((mask & (1 << i)) === 0) continue;
      for (let k = 0; k < 8; k++) view.setUint8(k, this.bytes[this.pos++]);
      this.state[i] = view.getFloat64(0, true);
    }
    if (mask & (1 << FLAG_BIT)) this.flags = this.#varint();
    for (let j = 0; j < EXTRA_FIELDS.length; j++) if (mask & (1 << (EXTRA_BIT + j))) this.extra[j] = this.#varint();
    this.tick = this.nextTick;
    this.#readHeader();
  }

  /** Applies the records of ticks <= tick, then writes the held command into cmd (a sim command object) */
  advanceTo(tick, cmd) {
    while (this.nextTick <= tick) this.#applyRecord();
    const s = this.state;
    for (let i = 0; i < INPUT_FIELDS.length; i++) cmd[INPUT_FIELDS[i]] = s[i];
    const e = cmd.energy;
    for (let i = 0; i < ENERGY_FIELDS.length; i++) e[ENERGY_FIELDS[i]] = s[INPUT_FIELDS.length + i];
    for (let i = 0; i < INPUT_FLAGS.length; i++) cmd[INPUT_FLAGS[i]] = (this.flags & (1 << i)) !== 0;
    for (let j = 0; j < EXTRA_FIELDS.length; j++) cmd[EXTRA_FIELDS[j]] = this.extra[j];   // [C126 round 3]
    return cmd;
  }
}
