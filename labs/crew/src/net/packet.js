// STEEL MEN: Crew - binary packet writer / reader for the network protocol (block C7). No allocation per packet on the
// sending side: one ArrayBuffer per writer, and finish() returns a cached Uint8Array view padded to a multiple of
// BUCKET bytes (a data channel needs a view of the exact length; the real length is in the header, the reader ignores
// the padding). Little-endian. Angles travel as int16 (full turn = 65536 steps, ~0.0055°).
//
//   const w = new PacketWriter(capacity);  w.reset(); w.u8(1); w.i16(-5); ...; const bytes = w.finish();
//   const r = new PacketReader();  r.attach(arrayBuffer); r.u8(); ...  (r.ok === false after reading past the end)

const BUCKET = 32;                 // padding step of finished packets (cached views: capacity / BUCKET at most)
const ANGLE_STEPS = 32768 / Math.PI;
const TWO_PI = Math.PI * 2;

/** Angle (rad) -> int16 (wrapped to [-π, π)) */
export function angleToI16(a) {
  let x = a % TWO_PI;
  if (x >= Math.PI) x -= TWO_PI;
  else if (x < -Math.PI) x += TWO_PI;
  const v = Math.round(x * ANGLE_STEPS);
  return v > 32767 ? v - 65536 : v;
}

export const i16ToAngle = (v) => v / ANGLE_STEPS;

const clampInt = (v, lo, hi) => {
  const r = Math.round(v);
  return r < lo ? lo : r > hi ? hi : (r === r ? r : 0);   // NaN -> 0
};

export class PacketWriter {
  constructor(capacity) {
    this.capacity = Math.ceil(capacity / BUCKET) * BUCKET;
    this.buffer = new ArrayBuffer(this.capacity);
    this.view = new DataView(this.buffer);
    this.bytes = new Uint8Array(this.buffer);
    this.views = new Array(this.capacity / BUCKET + 1).fill(null);   // padded views, created on first use
    this.pos = 0;
    this.overflow = false;
  }

  reset() { this.pos = 0; this.overflow = false; return this; }

  /** Room for n more bytes? (sets overflow when not) */
  room(n) {
    if (this.pos + n > this.capacity) { this.overflow = true; return false; }
    return true;
  }

  u8(v) { if (this.room(1)) { this.view.setUint8(this.pos, clampInt(v, 0, 255)); this.pos += 1; } }
  i8(v) { if (this.room(1)) { this.view.setInt8(this.pos, clampInt(v, -128, 127)); this.pos += 1; } }
  u16(v) { if (this.room(2)) { this.view.setUint16(this.pos, clampInt(v, 0, 65535), true); this.pos += 2; } }
  i16(v) { if (this.room(2)) { this.view.setInt16(this.pos, clampInt(v, -32768, 32767), true); this.pos += 2; } }
  u32(v) { if (this.room(4)) { this.view.setUint32(this.pos, v >>> 0, true); this.pos += 4; } }
  i32(v) { if (this.room(4)) { this.view.setInt32(this.pos, clampInt(v, -2147483648, 2147483647), true); this.pos += 4; } }
  f32(v) { if (this.room(4)) { this.view.setFloat32(this.pos, Number.isFinite(v) ? v : 0, true); this.pos += 4; } }
  f64(v) { if (this.room(8)) { this.view.setFloat64(this.pos, Number.isFinite(v) ? v : 0, true); this.pos += 8; } }   // bit-exact
  angle(a) { this.i16(angleToI16(a)); }

  /** Overwrites a uint16 written earlier (lengths, counts) */
  patchU16(at, v) { this.view.setUint16(at, clampInt(v, 0, 65535), true); }
  patchU8(at, v) { this.view.setUint8(at, clampInt(v, 0, 255)); }

  /** The written bytes as a cached Uint8Array padded to BUCKET (zeros); null after an overflow */
  finish() {
    if (this.overflow) return null;
    const n = Math.max(BUCKET, Math.ceil(this.pos / BUCKET) * BUCKET);
    this.bytes.fill(0, this.pos, n);
    const k = n / BUCKET;
    let v = this.views[k];
    if (!v) { v = new Uint8Array(this.buffer, 0, n); this.views[k] = v; }
    return v;
  }
}

export class PacketReader {
  constructor() {
    this.view = null;
    this.pos = 0;
    this.end = 0;
    this.ok = false;
  }

  /**
   * Starts reading a received message (ArrayBuffer or a view of one). One DataView per message - the browser has
   * already allocated the message itself. Returns false for anything that is not binary.
   */
  attach(data) {
    this.pos = 0;
    if (data instanceof ArrayBuffer) {
      this.view = new DataView(data);
    } else if (ArrayBuffer.isView(data)) {
      this.view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    } else {
      this.view = null; this.end = 0; this.ok = false;
      return false;
    }
    this.end = this.view.byteLength;
    this.ok = true;
    return true;
  }

  /** Limits reading to the first n bytes (the real length from the header; the rest is padding) */
  limit(n) {
    if (n > this.view.byteLength || n < this.pos) { this.ok = false; return; }
    this.end = n;
  }

  has(n) {
    if (this.pos + n > this.end) { this.ok = false; return false; }
    return true;
  }

  get remaining() { return this.end - this.pos; }

  /** Byte at an absolute offset without moving the read position (0 past the end) */
  peekU8(offset) { return this.view && offset < this.end ? this.view.getUint8(offset) : 0; }

  /** Reads a writer's own buffer again from the start (no new DataView): local round trips (quantizeCommand) */
  rewind(writer) {
    if (this.view?.buffer !== writer.buffer) this.view = writer.view;
    this.pos = 0;
    this.end = writer.pos;
    this.ok = !writer.overflow;
  }

  u8() { if (!this.has(1)) return 0; const v = this.view.getUint8(this.pos); this.pos += 1; return v; }
  i8() { if (!this.has(1)) return 0; const v = this.view.getInt8(this.pos); this.pos += 1; return v; }
  u16() { if (!this.has(2)) return 0; const v = this.view.getUint16(this.pos, true); this.pos += 2; return v; }
  i16() { if (!this.has(2)) return 0; const v = this.view.getInt16(this.pos, true); this.pos += 2; return v; }
  u32() { if (!this.has(4)) return 0; const v = this.view.getUint32(this.pos, true); this.pos += 4; return v; }
  i32() { if (!this.has(4)) return 0; const v = this.view.getInt32(this.pos, true); this.pos += 4; return v; }
  f32() { if (!this.has(4)) return 0; const v = this.view.getFloat32(this.pos, true); this.pos += 4; return v; }
  f64() { if (!this.has(8)) return 0; const v = this.view.getFloat64(this.pos, true); this.pos += 8; return v; }
  angle() { return i16ToAngle(this.i16()); }
}
