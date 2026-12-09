// STEEL MEN: Crew - the .smtest / .smtests file format of the tester mode (block TM2). Shared with the RTS:
// ../steel-mans/docs/roadmap/tester-format.md (formatVersion 1). Pure helpers: gzip, container, names, ids, assembly of
// the parts a recorder wrote while the game ran. No DOM, no storage.
import { TESTER, TESTER_SERIES, TESTER_TRACK } from '../config.js';

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const B64_SLICE = 0x8000;

export const canGzip = () => typeof CompressionStream === 'function' && typeof DecompressionStream === 'function';

async function pipeBytes(bytes, stream) {
  const out = new Response(new Blob([bytes]).stream().pipeThrough(stream));
  return new Uint8Array(await out.arrayBuffer());
}

/** JSON object -> file bytes: gzip over UTF-8 JSON, plain JSON without CompressionStream */
export async function encodeLog(log) {
  const raw = encoder.encode(JSON.stringify(log));
  return canGzip() ? pipeBytes(raw, new CompressionStream('gzip')) : raw;
}

export const isGzip = (bytes) => bytes.length > 1 && bytes[0] === TESTER.gzipMagic[0] && bytes[1] === TESTER.gzipMagic[1];

/** File bytes (gzip or plain JSON) -> JSON object */
export async function decodeLog(bytes) {
  const raw = isGzip(bytes) ? await pipeBytes(bytes, new DecompressionStream('gzip')) : bytes;
  return JSON.parse(decoder.decode(raw));
}

export function toBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += B64_SLICE) s += String.fromCharCode.apply(null, bytes.subarray(i, i + B64_SLICE));
  return btoa(s);
}

export function fromBase64(text) {
  const s = atob(text);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

const pad = (n, w = 2) => String(n).padStart(w, '0');

/** Reserved characters of a file name -> '-' */
const slug = (s) => String(s || 'game').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32) || 'game';

/** <game>-<YYYYMMDD-HHmm>-<map or mode>-<id6>.smtest */
export function logFileName(meta) {
  const d = new Date(meta.startedAt);
  const stamp = Number.isFinite(d.getTime())
    ? `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}` : 'unknown';
  return `${TESTER.game}-${stamp}-${slug(meta.map || meta.mode)}-${String(meta.id).slice(0, TESTER.idChars)}${TESTER.fileExt}`;
}

/** <game>-testlogs-<YYYYMMDD>-<count>.smtests */
export function bundleFileName(count, now = new Date()) {
  return `${TESTER.game}-testlogs-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${count}${TESTER.bundleExt}`;
}

/** Id of a game (reality time and randomness are fine here: the UI layer, never the simulation) */
export function newGameId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  const a = new Uint8Array(16);
  if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(a);
  else for (let i = 0; i < a.length; i++) a[i] = Math.floor(Math.random() * 256);
  return Array.from(a, (b) => pad(b.toString(16))).join('');
}

/** Bundle: 'SMTB1\n' then (u32 LE length, bytes) per game. `files` = Uint8Array[] (kept as parts of one Blob, never joined) */
export function packBundle(files) {
  const parts = [encoder.encode(TESTER.bundleMagic)];
  for (const f of files) {
    const len = new Uint8Array(4);
    new DataView(len.buffer).setUint32(0, f.length, true);
    parts.push(len, f);
  }
  return new Blob(parts, { type: TESTER.fileMime });
}

/** Reads a bundle back into its game files (tests, the analysis tools) */
export function unpackBundle(bytes) {
  const magic = encoder.encode(TESTER.bundleMagic);
  for (let i = 0; i < magic.length; i++) if (bytes[i] !== magic[i]) throw new Error('not a .smtests bundle');
  const files = [];
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = magic.length;
  while (pos + 4 <= bytes.length) {
    const n = dv.getUint32(pos, true);
    pos += 4;
    files.push(bytes.subarray(pos, pos + n));
    pos += n;
  }
  return files;
}

// ---------------------------------------------------------------- assembly of the recorder's parts

const colKey = (kind, mech, name) => `${kind}.${mech}.${name}`;
export { colKey };

/** Worst-share average of a frame time histogram (1 ms bins, last bin = overflow with its mean in `overflowMs`) */
function perfFromHist(p) {
  if (!p || !(p.frames > 0)) return { fpsAvg: 0, fpsLow1: 0, tickMsAvg: 0, tickMsMax: 0, frames: 0 };
  const fpsAvg = p.frames / (p.sumMs / 1000);
  const worst = Math.max(1, Math.ceil(p.frames * TESTER.lowShare));
  let left = worst, ms = 0;
  for (let i = p.hist.length - 1; i >= 0 && left > 0; i--) {
    const take = Math.min(left, p.hist[i]);
    ms += take * (i === p.hist.length - 1 ? p.overflowMs : i + 0.5);
    left -= take;
  }
  const fpsLow1 = ms > 0 ? worst / (ms / 1000) : 0;
  return {
    fpsAvg: Math.round(fpsAvg * 10) / 10, fpsLow1: Math.round(fpsLow1 * 10) / 10,
    tickMsAvg: p.tickCount > 0 ? Math.round((p.tickMs / p.tickCount) * 1000) / 1000 : 0,
    tickMsMax: Math.round(p.tickMsMax * 1000) / 1000, frames: p.frames,
  };
}

/**
 * Parts (in order) -> the log object of the shared format. Part 0 = { head } (static header); later parts = deltas
 * { cols, ev, rej, ctl, inp, hashes, pauses, cnt, perf, errors, tail }; the last wins for snapshots (cnt, perf, errors),
 * `tail` (end, endedAt, result, stats, durationTicks, finalHash) only exists in a closed game.
 */
export function assembleLog(parts, { end = null, endedAt = null } = {}) {
  const head = parts[0]?.head;
  if (!head) throw new Error('testlog: no header part');
  const cols = new Map();
  const events = [], rejected = [], controls = [], pauses = [], hashes = [];
  const inputs = new Map();
  let cnt = null, perf = null, errors = [], tail = null;
  for (let i = 1; i < parts.length; i++) {
    const p = parts[i];
    if (p.cols) for (const [k, v] of Object.entries(p.cols)) { const a = cols.get(k); if (a) for (const x of v) a.push(x); else cols.set(k, v.slice()); }
    if (p.ev) for (const x of p.ev) events.push(x);
    if (p.rej) for (const x of p.rej) rejected.push(x);
    if (p.ctl) for (const x of p.ctl) controls.push(x);
    if (p.pauses) for (const x of p.pauses) pauses.push(x);
    if (p.hashes) for (const x of p.hashes) hashes.push(x);
    if (p.inp) for (const [m, s] of Object.entries(p.inp)) inputs.set(m, (inputs.get(m) ?? '') + s);
    if (p.cnt) cnt = p.cnt;
    if (p.perf) perf = p.perf;
    if (p.errors) errors = p.errors;
    if (p.tail) tail = p.tail;
  }
  const counters = {};
  if (cnt) for (let i = 0; i < head.counterNames.length; i++) if (cnt[i]) counters[head.counterNames[i]] = cnt[i];
  const mechs = head.mechs.map((m, i) => {
    const e = { id: i, name: m.name, human: m.human, local: m.local, mech: m.mech, faction: m.faction, team: m.team };
    if (tail?.stats?.[i]) e.stats = tail.stats[i];
    if (m.human) {
      e.series = {};
      for (const name of TESTER_SERIES) e.series[name] = cols.get(colKey('s', i, name)) ?? [];
    }
    return e;
  });
  const trackMechs = head.mechs.map((m, i) => {
    const e = { id: i };
    for (const name of TESTER_TRACK) e[name] = cols.get(colKey('t', i, name)) ?? [];
    return e;
  });
  const replay = { ...head.replay, verified: false, hashes, controls: controls.length ? controls : undefined,
    inputs: Object.fromEntries(inputs), ticks: tail?.durationTicks ?? 0 };
  return {
    format: TESTER.format, formatVersion: TESTER.formatVersion, game: TESTER.game,
    gameVersion: head.gameVersion, simVersion: head.simVersion, fingerprint: head.fingerprint,
    id: head.id, startedAt: head.startedAt, endedAt: tail?.endedAt ?? endedAt ?? head.startedAt,
    end: tail?.end ?? end ?? 'abandoned',
    player: head.player, env: head.env,
    match: { ...head.match, durationTicks: tail?.durationTicks ?? 0, result: tail?.result ?? null },
    summary: { sampleTicks: TESTER.sampleTicks, mechs, types: head.types, events },
    ui: { track: { ticks: TESTER.trackTicks, scale: [TESTER.posScale, TESTER.yawScale], mechs: trackMechs }, counters, rejected, pauses,
      perf: perfFromHist(perf), errors, controls: head.controls },
    replay: head.replay ? replay : null,
    feedback: { rating: null, note: '' },
  };
}

// ---------------------------------------------------------------- data fingerprint

function canonical(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
}

const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

/** Order-independent FNV-1a fingerprint (hex) of the game data a round depends on (balance with patches, arena layout) */
export function dataFingerprint(balance, arenaData, match) {
  // the same formula on both sides (recording / replay): everything but mechs + weapons, plus only the roster's mechs and weapons
  const { mechs, weapons, ...rest } = balance;
  const s = `${canonical(rest)}|${canonical(balancePatchFor(balance, match))}|${canonical(arenaData)}`;
  let h = FNV_OFFSET;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), FNV_PRIME);
  return (h >>> 0).toString(16).padStart(8, '0');
}

/** The entries of `balance` a round needs to be rebuilt on the shipped data/balance.json: its mechs and their weapons */
export function balancePatchFor(balance, match) {
  const mechs = {};
  for (const e of match.mechs) if (balance.mechs?.[e.mech]) mechs[e.mech] = balance.mechs[e.mech];
  const text = JSON.stringify(mechs) + JSON.stringify(match.mechs);
  const weapons = {};
  for (const [id, w] of Object.entries(balance.weapons ?? {})) if (text.includes(`"${id}"`)) weapons[id] = w;
  return { mechs, weapons };
}
