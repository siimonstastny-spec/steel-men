// STEEL MEN: Crew - public list of open network rooms (block C7c). Port of STEEL MEN (RTS) src/net/LobbyDirectory.js
// (skirmish part only) with Crew's own topic and entry fields. Uses the same public Nostr relays as the P2P
// transport, but its OWN WebSockets: Trystero opens relay sockets only inside joinRoom (a list viewer joins no room);
// its exports createEvent / subscribe only build the signed wire strings, which we send ourselves. Events are
// ephemeral (kind 20000-29999: relays forward, never store). No WebRTC, no simulation state: UI side only (the
// browser clock and Math.random are fine here; never used by src/sim or the sessions).
//
//   const dir = await LobbyDirectory.create()          // viewer; null = no WebSocket / crypto / library
//   dir.onChange(fn(entries)) -> unsubscribe;  dir.entries() -> [{ key, code, host, mode, a, b, n, max, v, build, lv,
//                                                                   compatible, full, seenAt }] (sorted, frozen)
//   dir.state()  'connecting' | 'open' | 'offline';  dir.refresh() (asks the hosts again);  dir.dispose()
//   const ann = await LobbyAnnouncer.create(getInfo)   // host of a public room; getInfo() -> { code, host, mode, f, a, b, n, lv? }
//                                                      // [C20] f 'teams' (a v b) | 'ffa' (a = players, b = 0)
//                                                      // [C26] | 'coop' (Defense: a = players, b = 0)
//                                                      //   or null (nothing to announce now)
//   ann.update()  (info changed: re-announce, rate limited);  await ann.close()  ('closed' + stop);  ann.dispose()
//
// Wire (event content, JSON):
//   {t:'game', code, host, mode, a, b, n, v, build}   a / b = team sizes (active slots), n = players in slots,
//                                                    v = NET_QUANT.version (compatible = same), build = CREW_VERSION
//                                                    [C16] lv = the host pilot's level (optional; missing / bad = 0 = none,
//                                                    host = the pilot's name then)
//   {t:'closed', code}  |  {t:'query'}
// A viewer sends 'query' when a relay opens (and on refresh); hosts answer with jitter, at most every
// replyMinIntervalMs. A private room (code only) is never announced.
import { NET, NET_DIRECTORY, NET_LOBBY, NET_QUANT } from '../config/net.js';
import { CREW_VERSION } from '../config/app.js';
import { cleanId, cleanName } from './security.js';
import { MATCH_FORMAT, FFA_MIN_MECHS, COOP_MIN_MECHS } from '../sim/match.js';
import { PROGRESSION_LIMITS } from '../config/progression.js';   // [C16] host pilot level in the list

/** [C16] Pilot level of an entry: integer 1..maxLevelCap, anything else (older builds, garbage) = 0 = not shown */
const cleanLevel = (v) => (Number.isInteger(v) && v >= 1 && v <= PROGRESSION_LIMITS.maxLevelCap ? v : 0);

const LIB_URL = new URL(`../../vendor/trystero/${NET.p2p.strategy}.mjs`, import.meta.url).href;
const SIG_URL = new URL('../../vendor/trystero/noble-secp256k1/index.js', import.meta.url).href;   // Schnorr (Nostr signatures)
const HEX128_RE = /^[0-9a-f]{128}$/;
const HEX64_RE = /^[0-9a-f]{64}$/;
const BUILD_RE = /^[A-Za-z0-9_.-]*$/;
const KIND_GAME = 'game';

/** Directory topic (Nostr `x` tag): derived from the Trystero app id, so incompatible builds never meet */
export const directoryTopic = () => `${NET.p2p.appId}:${NET_DIRECTORY.topicSuffix}`;

/** The directory works only where the P2P transport could (plain WebSocket + WebCrypto for signing) */
export const directoryAvailable = () => typeof globalThis.WebSocket === 'function' && !!globalThis.crypto?.subtle
  && typeof globalThis.TextEncoder === 'function';

let libPromise = null;
function loadLib() {
  libPromise ??= Promise.all([import(LIB_URL), import(SIG_URL)]).then(([lib, sig]) => {
    if (typeof lib?.createEvent !== 'function' || typeof lib.subscribe !== 'function') throw new Error('bad library');
    if (typeof sig?.schnorr?.verifyAsync !== 'function') throw new Error('bad signature library');
    return { createEvent: lib.createEvent, subscribe: lib.subscribe, defaultRelayUrls: lib.defaultRelayUrls, schnorr: sig.schnorr };
  }).catch((e) => { libPromise = null; throw e; });
  return libPromise;
}

/** The P2P transport's relays (pinned list, else Trystero's default list), first NET_DIRECTORY.relayCount */
function relayUrls(lib) {
  const list = NET.p2p.relayUrls.length ? NET.p2p.relayUrls : (Array.isArray(lib.defaultRelayUrls) ? lib.defaultRelayUrls : []);
  return list.slice(0, NET_DIRECTORY.relayCount);
}

function randomId(len) {
  const bytes = new Uint8Array(len);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => (b % 36).toString(36)).join('');
}

const nowS = () => Math.floor(Date.now() / 1000);

const hexBytes = (hex) => {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
  return out;
};
const bytesHex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

/**
 * Nostr event authenticity (NIP-01): id = sha256 of the canonical serialisation, sig = Schnorr signature of the id by
 * pubkey. Without it a relay could forge a room or a 'closed' for another host's key.
 */
async function eventAuthentic(lib, ev) {
  if (!Number.isInteger(ev.kind) || typeof ev.sig !== 'string' || !HEX128_RE.test(ev.sig)) return false;
  try {
    const ser = JSON.stringify([0, ev.pubkey, ev.created_at, ev.kind, ev.tags, ev.content]);
    const id = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(ser)));
    if (bytesHex(id) !== ev.id) return false;
    return await lib.schnorr.verifyAsync(hexBytes(ev.sig), id, hexBytes(ev.pubkey));
  } catch { return false; }
}

/** Room code as Lobby makes it (NET.codeLength characters of NET.codeAlphabet) */
export function validDirectoryCode(code) {
  if (typeof code !== 'string' || code.length !== NET.codeLength) return false;
  for (const ch of code) if (!NET.codeAlphabet.includes(ch)) return false;
  return true;
}

const isSize = (v) => Number.isInteger(v) && v >= 1 && v <= NET_LOBBY.maxTeamSize;
const isFfaPlayers = (v) => Number.isInteger(v) && v >= FFA_MIN_MECHS && v <= NET_LOBBY.slots;
const isCoopPlayers = (v) => Number.isInteger(v) && v >= COOP_MIN_MECHS && v <= NET_LOBBY.slots;   // [C26]

/**
 * Validated directory entry from untrusted content, or null (pure: also used by the offline tests).
 * [C20] f = match format: 'teams' (a v b; missing = teams, older builds) or 'ffa' (a = players, b = 0); n = humans.
 * [C26] f 'coop' (Defense: a = players 1.., b = 0) -> entry.coop.
 */
export function parseGameEntry(c) {
  if (!c || typeof c !== 'object' || Array.isArray(c) || c.t !== KIND_GAME) return null;
  if (!validDirectoryCode(c.code)) return null;
  if (typeof c.host !== 'string' || c.host.length > NET_DIRECTORY.hostMaxChars) return null;
  const mode = cleanId(c.mode);
  const f = c.f === undefined ? MATCH_FORMAT.TEAMS : c.f;
  if (!mode || (f !== MATCH_FORMAT.TEAMS && f !== MATCH_FORMAT.FFA && f !== MATCH_FORMAT.COOP)) return null;
  const ffa = f === MATCH_FORMAT.FFA;
  const coop = f === MATCH_FORMAT.COOP;
  if (coop ? !isCoopPlayers(c.a) || c.b !== 0 : ffa ? !isFfaPlayers(c.a) || c.b !== 0 : !isSize(c.a) || !isSize(c.b)) return null;
  const max = c.a + c.b;
  if (!Number.isInteger(c.n) || c.n < 1 || c.n > max) return null;
  if (!Number.isInteger(c.v) || c.v < 0 || c.v > NET_DIRECTORY.maxVersion) return null;
  if (typeof c.build !== 'string' || c.build.length > NET_DIRECTORY.buildMaxLength || !BUILD_RE.test(c.build)) return null;
  return {
    code: c.code, host: cleanName(c.host), mode, f, ffa, coop, a: c.a, b: c.b, n: c.n, max, v: c.v, build: c.build,
    lv: cleanLevel(c.lv),   // [C16] a bad level never refuses the room, it is just not shown
    compatible: c.v === NET_QUANT.version && NET_LOBBY.netModes.includes(mode), full: c.n >= max,
  };
}

/** Announcement content of a room (getInfo shape), or null when we would refuse it ourselves */
export function gameContent(info) {
  if (!info) return null;
  const content = {
    t: KIND_GAME,
    code: String(info.code ?? ''),
    host: cleanName(info.host),
    mode: String(info.mode ?? ''),
    f: info.f === MATCH_FORMAT.FFA || info.f === MATCH_FORMAT.COOP ? info.f : MATCH_FORMAT.TEAMS,   // [C20] [C26]
    a: info.a, b: info.b, n: info.n,
    v: NET_QUANT.version,
    build: CREW_VERSION,
  };
  if (cleanLevel(info.lv) > 0) content.lv = info.lv;   // [C16] host pilot level (optional)
  return parseGameEntry(content) ? content : null;
}

/**
 * A few relay WebSockets with reconnect (backoff). onOpen(url) after every (re)connect, onEvent(event) for each
 * EVENT of our subscription, deduplicated by event id over all relays.
 */
class RelayPool {
  constructor(lib, { onOpen, onEvent }) {
    this.lib = lib;
    this.onOpen = onOpen;
    this.onEvent = onEvent;
    this.topic = directoryTopic();
    this.subId = randomId(NET_DIRECTORY.subIdLength);
    this.relays = relayUrls(lib).map((url) => ({ url, socket: null, timer: null, backoff: NET_DIRECTORY.reconnectMinMs }));
    this.seen = new Map();   // event id -> received at (dedup across relays)
    this.checking = new Set();   // event ids whose signature is being checked (the same event from several relays)
    this.disposed = false;
    this.pubkey = null;      // ours, learned from the first event we sign
    for (const r of this.relays) this.#connect(r);
  }

  openCount() {
    let n = 0;
    for (const r of this.relays) if (r.socket?.readyState === 1) n++;
    return n;
  }

  /** Signs and sends content (object) to every open relay (or only to `onlyUrl`); resolves when sent */
  async publish(content, onlyUrl = null) {
    if (this.disposed) return;
    let wire;
    try { wire = await this.lib.createEvent(this.topic, JSON.stringify(content)); } catch (e) { console.warn('[net] directory: sign failed', e?.message ?? e); return; }
    if (this.disposed) return;
    if (!this.pubkey) { try { this.pubkey = JSON.parse(wire)[1].pubkey; } catch { /* keep null */ } }
    for (const r of this.relays) {
      if (r.socket?.readyState !== 1 || (onlyUrl && r.url !== onlyUrl)) continue;
      try { r.socket.send(wire); } catch { /* closing */ }
    }
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    for (const r of this.relays) {
      clearTimeout(r.timer);
      r.timer = null;
      const s = r.socket;
      r.socket = null;
      if (!s) continue;
      s.onopen = null; s.onmessage = null; s.onclose = null; s.onerror = null;
      try {
        if (s.readyState === 1) s.send(JSON.stringify(['CLOSE', this.subId]));
        s.close();
      } catch { /* already closed */ }
    }
    this.seen.clear();
    this.checking.clear();
  }

  #connect(r) {
    if (this.disposed) return;
    r.timer = null;
    let s;
    try { s = new WebSocket(r.url); } catch { this.#retry(r); return; }
    r.socket = s;
    s.onopen = () => {
      if (this.disposed) return;
      r.backoff = NET_DIRECTORY.reconnectMinMs;
      try { s.send(this.lib.subscribe(this.subId, this.topic)); } catch { return; }
      this.onOpen?.(r.url);
    };
    s.onmessage = (e) => this.#receive(e.data);
    s.onerror = () => { /* onclose follows */ };
    s.onclose = () => {
      if (this.disposed || r.socket !== s) return;
      r.socket = null;
      this.#retry(r);
    };
  }

  #retry(r) {
    if (this.disposed) return;
    const d = NET_DIRECTORY;
    const wait = r.backoff * (1 + Math.random() * d.reconnectJitter);
    r.backoff = Math.min(r.backoff * 2, d.reconnectMaxMs);
    r.timer = setTimeout(() => this.#connect(r), wait);
  }

  #receive(raw) {
    const d = NET_DIRECTORY;
    if (this.disposed || typeof raw !== 'string' || raw.length > d.maxFrameChars) return;
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (!Array.isArray(msg) || msg[0] !== 'EVENT' || msg[1] !== this.subId) return;
    const ev = msg[2];
    if (!ev || typeof ev !== 'object' || typeof ev.id !== 'string' || !HEX64_RE.test(ev.id)) return;
    if (typeof ev.pubkey !== 'string' || !HEX64_RE.test(ev.pubkey) || ev.pubkey === this.pubkey) return;
    if (!Array.isArray(ev.tags) || !ev.tags.some((tag) => Array.isArray(tag) && tag[0] === 'x' && tag[1] === this.topic)) return;
    if (!Number.isInteger(ev.created_at) || Math.abs(nowS() - ev.created_at) > d.maxClockSkewS) return;
    if (typeof ev.content !== 'string' || ev.content.length > d.maxContentChars) return;
    if (this.seen.has(ev.id) || this.checking.has(ev.id) || this.checking.size >= d.seenMax) return;
    this.checking.add(ev.id);
    eventAuthentic(this.lib, ev).then((ok) => {
      this.checking.delete(ev.id);
      if (ok && !this.disposed) this.#accept(ev);
    });
  }

  /** A verified event: dedup, parse, hand over */
  #accept(ev) {
    const d = NET_DIRECTORY;
    if (this.seen.has(ev.id)) return;
    const now = Date.now();
    this.seen.set(ev.id, now);
    if (this.seen.size > d.seenMax) {
      for (const [id, at] of this.seen) { if (now - at > d.entryTtlMs || this.seen.size > d.seenMax) this.seen.delete(id); else break; }
    }
    let content;
    try { content = JSON.parse(ev.content); } catch { return; }
    if (!content || typeof content !== 'object' || Array.isArray(content)) return;
    this.onEvent?.({ pubkey: ev.pubkey, createdAt: ev.created_at, content });
  }
}

/** Viewer: live list of public rooms */
export class LobbyDirectory {
  static async create() {
    if (!directoryAvailable()) return null;
    try { return new LobbyDirectory(await loadLib()); } catch (e) { console.warn('[net] directory: library failed', e?.message ?? e); return null; }
  }

  constructor(lib) {
    this.map = new Map();           // pubkey -> entry (one entry per sender)
    this.tombs = new Map();         // pubkey -> { code, createdAt, at } after a 'closed' (NET_DIRECTORY.tombstoneMs)
    this.listeners = new Set();
    this.list = Object.freeze([]);
    this.sig = '[]';                // what the list shows (see #rebuild)
    this.lastState = 'connecting';
    this.disposed = false;
    this.startedAt = Date.now();
    this.pool = new RelayPool(lib, {
      onOpen: (url) => { this.pool.publish({ t: 'query' }, url); this.#emit(); },   // ask the hosts on this relay
      onEvent: (ev) => this.#onEvent(ev),
    });
    this.sweepTimer = setInterval(() => this.#sweep(), NET_DIRECTORY.sweepMs);
  }

  onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }

  entries() { return this.list; }

  /** 'connecting' (no relay open yet), 'open', 'offline' (none open after NET_DIRECTORY.offlineAfterMs) */
  state() {
    if (this.disposed) return 'offline';
    if (this.pool.openCount() > 0) return 'open';
    return Date.now() - this.startedAt > NET_DIRECTORY.offlineAfterMs ? 'offline' : 'connecting';
  }

  /** Refresh button: drop what we know and ask every open relay's hosts again (they answer rate limited) */
  refresh() {
    if (this.disposed) return;
    this.map.clear();
    this.#rebuild();
    this.pool.publish({ t: 'query' });
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    clearInterval(this.sweepTimer);
    this.sweepTimer = null;
    this.pool.dispose();
    this.map.clear();
    this.tombs.clear();
    this.listeners.clear();
  }

  #onEvent({ pubkey, createdAt, content }) {
    if (this.disposed) return;
    const old = this.map.get(pubkey);
    if (old && createdAt < old.createdAt) return;   // an older copy (relays deliver out of order)
    if (content.t === 'closed') {
      if (!validDirectoryCode(content.code)) return;
      // tombstone: a delayed 'game' of this sender + code, not newer than the 'closed', must not bring the room back
      if (!this.tombs.has(pubkey) && this.tombs.size >= NET_DIRECTORY.maxEntries) this.tombs.delete(this.tombs.keys().next().value);
      const prev = this.tombs.get(pubkey);
      const tombAt = prev && prev.code === content.code ? Math.max(prev.createdAt, createdAt) : createdAt;
      this.tombs.set(pubkey, { code: content.code, createdAt: tombAt, at: Date.now() });
      if (old && content.code === old.code) { this.map.delete(pubkey); this.#rebuild(); }
      return;
    }
    const entry = parseGameEntry(content);
    if (!entry) return;
    const tomb = this.tombs.get(pubkey);
    if (tomb && tomb.code === entry.code && createdAt <= tomb.createdAt) return;
    if (!old && this.map.size >= NET_DIRECTORY.maxEntries) this.#evictOldest();
    this.map.set(pubkey, { ...entry, key: pubkey.slice(0, NET_DIRECTORY.keyChars), createdAt, seenAt: Date.now() });
    this.#rebuild();
  }

  /** Full directory: the entry refreshed longest ago makes room for a new one */
  #evictOldest() {
    let oldKey = null;
    let oldAt = Infinity;
    for (const [k, e] of this.map) if (e.seenAt < oldAt) { oldAt = e.seenAt; oldKey = k; }
    if (oldKey !== null) this.map.delete(oldKey);
  }

  #sweep() {
    const now = Date.now();
    let changed = false;
    for (const [k, e] of this.map) if (now - e.seenAt > NET_DIRECTORY.entryTtlMs) { this.map.delete(k); changed = true; }
    for (const [k, tomb] of this.tombs) if (now - tomb.at > NET_DIRECTORY.tombstoneMs) this.tombs.delete(k);
    if (changed) this.#rebuild();
    else if (this.state() !== this.lastState) this.#emit();   // connecting -> open / offline; nothing else changed
  }

  #rebuild() {
    const rank = (e) => (e.compatible && !e.full ? 0 : 1);
    const list = [...this.map.values()].sort((a, b) => rank(a) - rank(b) || a.host.localeCompare(b.host) || a.code.localeCompare(b.code));
    // only what the list shows: a mere refresh (seenAt / createdAt) must not redraw the list (a click would be lost)
    const sig = JSON.stringify(list.map((e) => [e.key, e.code, e.host, e.mode, e.f, e.a, e.b, e.n, e.v, e.build, e.lv]));
    if (sig === this.sig) return;
    this.sig = sig;
    this.list = Object.freeze(list.map((e) => Object.freeze({ ...e })));
    this.#emit();
  }

  #emit() {
    this.lastState = this.state();
    for (const fn of [...this.listeners]) { try { fn(this.list); } catch (err) { console.error('[net] directory listener failed', err); } }
  }
}

/** Host of a public room: announces it until close() */
export class LobbyAnnouncer {
  /** @param {() => ({ code, host, mode, a, b, n } | null)} getInfo */
  static async create(getInfo) {
    if (!directoryAvailable()) return null;
    try { return new LobbyAnnouncer(await loadLib(), getInfo); } catch (e) { console.warn('[net] directory: library failed', e?.message ?? e); return null; }
  }

  constructor(lib, getInfo) {
    this.getInfo = getInfo;
    this.disposed = false;
    this.closing = false;
    this.lastCode = null;     // code of the last announcement (close() still knows it when getInfo returns null)
    this.lastSentAt = -Infinity;
    this.replyTimer = null;
    this.pool = new RelayPool(lib, {
      onOpen: () => this.#scheduleSend(0),
      onEvent: (ev) => { if (ev.content.t === 'query') this.#scheduleSend(Math.random() * NET_DIRECTORY.replyJitterMs); },
    });
    this.announceTimer = setInterval(() => this.#send(), NET_DIRECTORY.announceMs);
  }

  /** The room changed (players, sizes, name): re-announce soon (rate limited) */
  update() { this.#scheduleSend(0); }

  /** Tells the viewers the room is gone ('closed'), then stops */
  async close() {
    if (this.disposed || this.closing) return;
    this.closing = true;
    this.#stopTimers();
    const code = this.lastCode ?? this.#info()?.code;
    if (validDirectoryCode(code)) await this.pool.publish({ t: 'closed', code });
    this.dispose();
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.#stopTimers();
    this.pool.dispose();
    this.getInfo = null;
  }

  #stopTimers() {
    clearInterval(this.announceTimer);
    this.announceTimer = null;
    clearTimeout(this.replyTimer);
    this.replyTimer = null;
  }

  #info() {
    try { return this.getInfo?.() ?? null; } catch { return null; }
  }

  /** One send after `delay`, never closer than replyMinIntervalMs to the previous one; later calls coalesce */
  #scheduleSend(delay) {
    if (this.disposed || this.closing || this.replyTimer) return;
    const wait = Math.max(delay, this.lastSentAt + NET_DIRECTORY.replyMinIntervalMs - Date.now());
    this.replyTimer = setTimeout(() => { this.replyTimer = null; this.#send(); }, Math.max(0, wait));
  }

  #send() {
    if (this.disposed || this.closing) return;
    const content = gameContent(this.#info());
    if (!content) return;   // nothing to announce now / we would refuse it ourselves: no relay spam
    this.lastCode = content.code;
    this.lastSentAt = Date.now();
    this.pool.publish(content);
  }
}
