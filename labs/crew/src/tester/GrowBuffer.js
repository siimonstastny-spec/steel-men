// STEEL MEN: Crew - growing number / byte buffers of the tester recorder (block TM2). They grow in blocks, so the recording
// allocates nothing per sample; drain() hands out what was added since the last drain (only at a flush, once a minute).
import { TESTER } from '../config.js';

/** Int32 column: push(v) per sample, drain() -> plain array of the new values */
export class GrowInts {
  constructor(block = TESTER.blockInts) {
    this.block = block;
    this.data = new Int32Array(block);
    this.length = 0;
    this.drained = 0;
  }

  push(v) {
    if (this.length === this.data.length) {
      const next = new Int32Array(this.data.length + this.block);
      next.set(this.data);
      this.data = next;
    }
    this.data[this.length++] = v;
  }

  /** The values added since the last drain (a new plain array), or null when nothing was added */
  drain() {
    if (this.length === this.drained) return null;
    const out = Array.from(this.data.subarray(this.drained, this.length));
    this.drained = this.length;
    return out;
  }
}

const scratch = new DataView(new ArrayBuffer(8));

/** Byte stream: u8 / u16 / varint / f64 writers; drain(final) hands out whole groups of 3 bytes (base64 pieces join) */
export class GrowBytes {
  constructor(block = TESTER.blockBytes) {
    this.block = block;
    this.data = new Uint8Array(block);
    this.length = 0;
    this.drained = 0;
    this.committed = 0;   // end of the last whole record (commit()): a running flush never hands out half a record
  }

  /** The record written so far is complete (InputEncoder.push calls it after every record) */
  commit() { this.committed = this.length; }

  #room(n) {
    if (this.length + n <= this.data.length) return;
    const next = new Uint8Array(this.data.length + Math.max(this.block, n));
    next.set(this.data);
    this.data = next;
  }

  u8(v) { this.#room(1); this.data[this.length++] = v & 0xff; }

  u16(v) { this.#room(2); this.data[this.length++] = v & 0xff; this.data[this.length++] = (v >>> 8) & 0xff; }

  /** LEB128, v >= 0 and < 2^31 */
  varint(v) {
    this.#room(5);
    while (v >= 0x80) { this.data[this.length++] = (v & 0x7f) | 0x80; v >>>= 7; }
    this.data[this.length++] = v;
  }

  f64(v) {
    this.#room(8);
    scratch.setFloat64(0, v, true);
    for (let i = 0; i < 8; i++) this.data[this.length++] = scratch.getUint8(i);
  }

  /** New bytes since the last drain; not final: a multiple of 3 only (the rest waits). null = nothing to hand out */
  drain(final = false) {
    let n = (final ? this.length : this.committed) - this.drained;
    if (!final) n -= n % 3;
    if (n <= 0) return null;
    const out = this.data.slice(this.drained, this.drained + n);
    this.drained += n;
    return out;
  }
}
