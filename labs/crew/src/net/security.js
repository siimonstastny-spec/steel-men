// STEEL MEN: Crew - limits and checks for everything that arrives from other players (block C7). Pattern from
// STEEL MEN (RTS) src/net/netSecurity.js, rewritten for the host model: the host never trusts a client (binary packets
// are size / rate limited and fully range-checked by the decoder, the simulation clamps commands again), clients
// accept lobby / start / snapshots only from the pinned host.
import { NET_LIMITS, NET_LOBBY } from '../config/net.js';

/**
 * Token bucket per peer (messages per second + burst). Time comes from the caller (ms), so the host session stays
 * clock-free. allow(id, nowMs) -> false when the peer exceeded its rate (the message is dropped and counted).
 */
export class RateLimiter {
  constructor(perSec, burst) {
    this.perSec = perSec;
    this.burst = burst;
    this.peers = new Map();   // id -> { tokens, at }
    this.refused = 0;
  }

  allow(id, nowMs) {
    let b = this.peers.get(id);
    if (!b) { b = { tokens: this.burst, at: nowMs }; this.peers.set(id, b); }
    const elapsed = nowMs - b.at;
    if (elapsed > 0) {
      b.tokens = Math.min(this.burst, b.tokens + (elapsed / 1000) * this.perSec);
      b.at = nowMs;
    }
    if (b.tokens < 1) { this.refused++; return false; }
    b.tokens -= 1;
    return true;
  }

  forget(id) { this.peers.delete(id); }
  clear() { this.peers.clear(); }
}

/** Number of JSON characters of a value (Infinity when it cannot be serialised) */
export function jsonLength(value) {
  try { return JSON.stringify(value).length; } catch { return Infinity; }
}

/** A plain JSON object within the size limit */
export const plainObject = (v, maxChars = NET_LIMITS.maxJsonChars) => !!v && typeof v === 'object' && !Array.isArray(v)
  && jsonLength(v) <= maxChars;

// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g;
const ID_RE = /^[a-z0-9_-]+$/i;

/** Player name from the network: string, control / bidi characters removed, trimmed, cut to NET_LOBBY.nameMaxLength */
export function cleanName(v) {
  if (typeof v !== 'string') return '';
  return Array.from(v.replace(CONTROL_RE, '').trim()).slice(0, NET_LOBBY.nameMaxLength).join('');
}

/** Data id (mode, arena, difficulty): short [a-z0-9_-] or null */
export const cleanId = (v) => (typeof v === 'string' && v.length <= NET_LIMITS.maxIdLength && ID_RE.test(v) ? v : null);

/** Peer id (Trystero / broadcast id): non-empty string within the length limit, or null */
export const cleanPeerId = (v) => (typeof v === 'string' && v.length > 0 && v.length <= NET_LIMITS.maxPeerIdLength
  ? v : null);

/** Integer in [lo, hi] or the fallback */
export const cleanInt = (v, lo, hi, fallback) => (Number.isInteger(v) && v >= lo && v <= hi ? v : fallback);
