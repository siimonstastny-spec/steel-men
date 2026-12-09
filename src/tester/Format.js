// Steel Men – tester mode file helpers [TM1]: gzip, file name, merge of the stored pieces into one .smtest object,
// .smtests bundle, download. Format: docs/roadmap/tester-format.md. UI layer (real time, DOM): never used by the simulation.
import { TESTER } from '../config.js';

const GZIP_MAGIC = [0x1f, 0x8b];
const U32_BYTES = 4;
const PAD2 = 2;

// ---------- compression ----------

async function streamBytes(bytes, transform) {
  const stream = new Blob([bytes]).stream().pipeThrough(transform);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Object → bytes: gzip(JSON UTF-8), plain JSON bytes when the browser has no CompressionStream */
export async function packFile(obj) {
  const bytes = new TextEncoder().encode(JSON.stringify(obj));
  if (typeof CompressionStream !== 'function') return bytes;
  return streamBytes(bytes, new CompressionStream('gzip'));
}

/** Bytes (gzip or plain JSON) → object */
export async function unpackFile(buffer) {
  let bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (bytes[0] === GZIP_MAGIC[0] && bytes[1] === GZIP_MAGIC[1]) {
    if (typeof DecompressionStream !== 'function') throw new Error('gzip not supported by this browser');
    bytes = await streamBytes(bytes, new DecompressionStream('gzip'));
  }
  return JSON.parse(new TextDecoder().decode(bytes));
}

// ---------- names ----------

const pad = (n) => String(n).padStart(PAD2, '0');

/** 'YYYYMMDD-HHmm' of an ISO date (local time) */
export function stamp(iso) {
  const d = new Date(iso);
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
}

const safe = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'game';

/** <game>-<YYYYMMDD-HHmm>-<map or mode>-<id6>.smtest (from a file header / meta) */
export function fileName(meta) {
  const id = String(meta.id ?? '').replace(/-/g, '').slice(0, TESTER.idChars);
  return `${TESTER.game}-${stamp(meta.startedAt)}-${safe(meta.match?.map ?? meta.match?.mode)}-${id}${TESTER.fileExtension}`;
}

/** <game>-testlogs-<YYYYMMDD>-<count>.smtests */
export function bundleName(count) {
  return `${TESTER.game}-testlogs-${stamp(new Date().toISOString()).slice(0, 8)}-${count}${TESTER.bundleExtension}`;
}

/** Random game id (UI layer: real randomness is fine here, never in the simulation) */
export function newId() {
  try { if (typeof crypto?.randomUUID === 'function') return crypto.randomUUID(); } catch { /* insecure context */ }
  const hex = () => Math.floor(Math.random() * 0x10000).toString(16).padStart(4, '0');
  return `${hex()}${hex()}-${hex()}-${hex()}-${hex()}-${hex()}${hex()}${hex()}`;
}

// ---------- merge of the pieces ----------

/**
 * One stored piece (what Recorder.flush returns):
 *   { seq, tick, samples: { n, teams: { <team>: { <series>: [..] } } }, types: [..], counts: [[..]], events, cam: [flat], rejected,
 *     pauses, speeds, errors, cmds, cps, counters, perf }
 * Arrays are appended in order, `counters` / `perf` are full snapshots (the last piece wins).
 */
export function mergeChunks(chunks, base) {
  const out = {
    sampleCount: 0, seriesByTeam: {}, types: [], counts: [], events: [], cam: [], rejected: [], pauses: [], speeds: [], errors: [],
    cmds: [], cps: [], counters: {}, perf: null, lastTick: 0, ...base,
  };
  for (const c of chunks) {
    out.lastTick = Math.max(out.lastTick, c.tick ?? 0);
    if (c.samples?.n) {
      out.sampleCount += c.samples.n;
      for (const team of Object.keys(c.samples.teams)) {
        const dst = (out.seriesByTeam[team] ??= {});
        for (const [name, arr] of Object.entries(c.samples.teams[team])) (dst[name] ??= []).push(...arr);
      }
    }
    for (const key of ['types', 'counts', 'events', 'rejected', 'pauses', 'speeds', 'errors', 'cmds', 'cps']) if (c[key]?.length) pushAll(out[key], c[key]);
    if (c.cam?.length) pushAll(out.cam, c.cam);
    if (c.counters) out.counters = c.counters;
    if (c.perf) out.perf = c.perf;
  }
  return out;
}

// push(...bigArray) overflows the call stack at ~100k entries: loop
function pushAll(dst, src) { for (let i = 0; i < src.length; i++) dst.push(src[i]); }

// ---------- bundle ----------

const u32 = (n) => { const b = new Uint8Array(U32_BYTES); new DataView(b.buffer).setUint32(0, n, true); return b; };

/** Bundle blob from the bytes of the games (each is the exact content of one .smtest); nothing is unpacked */
export function buildBundle(fileBytes) {
  const parts = [new TextEncoder().encode(TESTER.bundleMagic)];
  for (const bytes of fileBytes) { parts.push(u32(bytes.length)); parts.push(bytes); }
  return new Blob(parts, { type: TESTER.fileMime });
}

// ---------- download ----------

/** Browser download of a blob (the URL is released later, so late downloads still work) */
export function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), TESTER.revokeUrlMs);
}
