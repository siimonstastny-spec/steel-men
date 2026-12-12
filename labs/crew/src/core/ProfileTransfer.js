// STEEL MEN: Crew - transfer code of the profile (block C34): the player's progress as one line of text, sent to another device
// (messenger, e-mail) and pasted there. Pure: no DOM, no three.js, no storage (Profile.js reads / writes the profile).
// Also the base of a later cloud save: profile data -> one checked block of data, and which of two blocks is newer.
//
// Code:  SMC1.<base64url>.<crc32>      (deflate-raw compressed JSON)
//        SMC1p.<base64url>.<crc32>     (plain JSON: the browser has no CompressionStream 'deflate-raw')
// The CRC32 (8 lowercase hex) covers everything before the last '.', so a changed version flag is caught too.
// JSON inside: { v: PROFILE.version, savedAt: ISO time, data: { pilots, cosmetics, ... } } (PROFILE_TRANSFER.keys).
// [C90] v 2 = no old missions / tier. A code of v 1 (made before C90, with mission records, tier and mission achievements) still
// decodes here (only a NEWER v is refused); Profile.js prepareTransfer drops what v 2 no longer keeps (legacyAligned).
// [C91] data.campaign = the mercenary's save (key 'campaign' of PROFILE_TRANSFER.keys); a code without it (older) keeps
// the campaign of the device, so the profile version stays 2.
//
//   encodeTransfer(data, { savedAt?, compress? })  -> Promise<string>
//   decodeTransfer(text)                           -> Promise<{ ok: true, data, savedAt, v, encoding } | { ok: false, error }>
//       error: TRANSFER_ERROR empty | tooLong | format | version | checksum | corrupt | unsupported
//   normalizeTransferText(text)                    -> the code without spaces, line breaks and quotes around it
//   compareSavedAt(a, b)                           -> -1 | 0 | 1 (a older / same / newer than b; an invalid time is the oldest)
import { PROFILE, PROFILE_TRANSFER } from '../config.js';

const T = PROFILE_TRANSFER;

/** Reasons a code is refused (i18n settings.profile.error.<code>) */
export const TRANSFER_ERROR = Object.freeze({
  EMPTY: 'empty',             // nothing pasted
  TOO_LONG: 'tooLong',        // longer than PROFILE_TRANSFER.maxInputLength (not decoded at all)
  FORMAT: 'format',           // not a code of this game (other prefix, broken shape)
  VERSION: 'version',         // made by a newer version of the game
  CHECKSUM: 'checksum',       // a character changed / missing (copied only in part)
  CORRUPT: 'corrupt',         // checksum fits but the data inside is broken
  UNSUPPORTED: 'unsupported', // compressed, and this browser cannot decompress
});

const ENCODING = Object.freeze({ DEFLATE: 'deflate', PLAIN: 'plain' });
const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const fail = (error) => ({ ok: false, error });

// ---------- checksum (CRC32, IEEE 802.3) ----------

const CRC_POLY = 0xEDB88320;
const BYTE_VALUES = 256;
let crcTable = null;

function crc32(bytes) {
  if (!crcTable) {
    crcTable = new Uint32Array(BYTE_VALUES);
    for (let n = 0; n < BYTE_VALUES; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? CRC_POLY ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let crc = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) crc = crcTable[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

const encoder = new TextEncoder();
const HEX = 16;
/** CRC32 of a string (UTF-8) as PROFILE_TRANSFER.checksumHexLength lowercase hex digits */
export const checksumOf = (s) => crc32(encoder.encode(s)).toString(HEX).padStart(T.checksumHexLength, '0');

// ---------- base64url ----------

const CHUNK = 0x8000;   // String.fromCharCode argument count per call

function toBase64Url(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += CHUNK) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(s) {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));   // throws on a broken length / character
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// ---------- compression (CompressionStream; missing in older browsers) ----------

/** A new (De)CompressionStream of PROFILE_TRANSFER.compression, or null when the browser has none / not that format */
function makeStream(Ctor) {
  try {
    return typeof Ctor === 'function' ? new Ctor(T.compression) : null;
  } catch {
    return null;
  }
}

/** true when this browser can write compressed codes (and read them) */
export const compressionSupported = () => !!makeStream(globalThis.CompressionStream) && !!makeStream(globalThis.DecompressionStream);

/** Bytes through a transform stream; more than `limit` output bytes throws (a decompression bomb is just broken data) */
async function pipeBytes(stream, bytes, limit = Infinity) {
  const writer = stream.writable.getWriter();
  writer.write(bytes).catch(() => {});   // errors arrive through the reader as well
  writer.close().catch(() => {});
  const reader = stream.readable.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > limit) {
      reader.cancel().catch(() => {});
      throw new RangeError('transfer data too big');
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
}

// ---------- text ----------

const WHITESPACE = /[\s​-‍⁠﻿]+/g;   // incl. no-break and zero-width spaces (messengers insert them)

/** Pasted text made into a code: no spaces / line breaks anywhere, no quotes around it */
export function normalizeTransferText(text) {
  let s = String(text ?? '').replace(WHITESPACE, '');
  let a = 0;
  let b = s.length;
  while (a < b && T.quoteChars.includes(s[a])) a++;
  while (b > a && T.quoteChars.includes(s[b - 1])) b--;
  s = s.slice(a, b);
  return s;
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const SEP = escapeRe(T.separator);
// after the prefix: version digits, encoding flag, data, checksum
const CODE_RE = new RegExp(`^(\\d+)([a-z]*)${SEP}([A-Za-z0-9_-]+)${SEP}([0-9a-fA-F]{${T.checksumHexLength}})$`);
const VERSION_RE = /^\d+/;

const encodingOfFlag = (flag) => (flag === T.encodings.deflate ? ENCODING.DEFLATE : flag === T.encodings.plain ? ENCODING.PLAIN : null);

// ---------- encode / decode ----------

/**
 * The code of `data` (the transferred profile keys, e.g. getTransferData() of Profile.js).
 * @param {object} data
 * @param {{ savedAt?: string, compress?: boolean }} [opts]  savedAt = ISO time of the code (default now); compress false = plain JSON
 *   (also used when the browser cannot compress)
 * @returns {Promise<string>}
 */
export async function encodeTransfer(data, { savedAt = new Date().toISOString(), compress = true } = {}) {
  const json = encoder.encode(JSON.stringify({ v: PROFILE.version, savedAt, data }));
  let bytes = json;
  let flag = T.encodings.plain;
  const stream = compress ? makeStream(globalThis.CompressionStream) : null;
  if (stream) {
    try {
      bytes = await pipeBytes(stream, json);
      flag = T.encodings.deflate;
    } catch {
      bytes = json;   // compression failed: plain JSON still works everywhere
    }
  }
  const body = `${T.prefix}${T.formatVersion}${flag}${T.separator}${toBase64Url(bytes)}`;
  return `${body}${T.separator}${checksumOf(body)}`;
}

/**
 * Reads a pasted code (spaces, line breaks and quotes around it are fine). Nothing is saved here.
 * @param {string} text
 * @returns {Promise<{ ok: true, data: object, savedAt: string, v: number, encoding: string } | { ok: false, error: string }>}
 */
export async function decodeTransfer(text) {
  if (typeof text !== 'string') return fail(TRANSFER_ERROR.EMPTY);
  if (text.length > T.maxInputLength) return fail(TRANSFER_ERROR.TOO_LONG);
  const s = normalizeTransferText(text);
  if (!s) return fail(TRANSFER_ERROR.EMPTY);
  if (!s.startsWith(T.prefix)) return fail(TRANSFER_ERROR.FORMAT);
  const rest = s.slice(T.prefix.length);
  const ver = VERSION_RE.exec(rest);
  if (!ver) return fail(TRANSFER_ERROR.FORMAT);
  const version = Number(ver[0]);
  if (version > T.formatVersion) return fail(TRANSFER_ERROR.VERSION);   // checked first: a newer format may look different
  if (version < 1) return fail(TRANSFER_ERROR.FORMAT);
  const m = CODE_RE.exec(rest);
  if (!m) return fail(TRANSFER_ERROR.FORMAT);
  const encoding = encodingOfFlag(m[2]);
  if (!encoding) return fail(TRANSFER_ERROR.FORMAT);
  const body = s.slice(0, s.length - T.separator.length - T.checksumHexLength);
  if (checksumOf(body) !== m[4].toLowerCase()) return fail(TRANSFER_ERROR.CHECKSUM);

  let bytes;
  try {
    bytes = fromBase64Url(m[3]);
  } catch {
    return fail(TRANSFER_ERROR.CORRUPT);
  }
  if (encoding === ENCODING.DEFLATE) {
    const stream = makeStream(globalThis.DecompressionStream);
    if (!stream) return fail(TRANSFER_ERROR.UNSUPPORTED);
    try {
      bytes = await pipeBytes(stream, bytes, T.maxJsonLength);
    } catch {
      return fail(TRANSFER_ERROR.CORRUPT);
    }
  } else if (bytes.length > T.maxJsonLength) {
    return fail(TRANSFER_ERROR.CORRUPT);
  }

  let obj;
  try {
    obj = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    return fail(TRANSFER_ERROR.CORRUPT);
  }
  if (!isObject(obj) || !Number.isInteger(obj.v) || obj.v < 1 || !isObject(obj.data)
    || typeof obj.savedAt !== 'string' || !Number.isFinite(Date.parse(obj.savedAt))) return fail(TRANSFER_ERROR.CORRUPT);
  if (obj.v > PROFILE.version) return fail(TRANSFER_ERROR.VERSION);   // profile data of a newer game version
  return { ok: true, data: obj.data, savedAt: obj.savedAt, v: obj.v, encoding };
}

/** Which of two codes / saves is newer by savedAt: -1 a is older, 0 same time, 1 a is newer (an invalid time counts as the oldest) */
export function compareSavedAt(a, b) {
  const ta = Date.parse(a);
  const tb = Date.parse(b);
  const x = Number.isFinite(ta) ? ta : -Infinity;
  const y = Number.isFinite(tb) ? tb : -Infinity;
  return x === y ? 0 : (x > y ? 1 : -1);
}
