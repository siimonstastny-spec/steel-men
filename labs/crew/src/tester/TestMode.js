// STEEL MEN: Crew - tester mode facade (block TM2). The switch lives in Settings -> Game (per device, localStorage key
// TESTER.enabledKey). With the switch off nothing here runs during the game: Arena.js asks startRecording() once per round and
// gets null. With it on every round is recorded by a Recorder, stored in IndexedDB and offered for download at its end.
//   isEnabled() / setEnabled(on)       the switch
//   startRecording(ctx) -> Recorder|null
//   recoverAbandoned()                 closes games left open by a crashed / closed page as end 'abandoned' (once per page)
//   setFeedback(handle, rating, note)  rating 1..5 + note into the finished game (rewrites its file)
//   downloadGame(handle) / shareGame(handle) / downloadAll() / deleteAll() / summary()
import { TESTER, TESTER_END } from '../config.js';
import { PAGE_SESSION, Recorder } from './Recorder.js';
import { TestLogStore } from './TestLogStore.js';
import { assembleLog, bundleFileName, decodeLog, encodeLog, logFileName, packBundle } from './format.js';

let store = null;
let recovered = null;

/** The one store of the page (opened lazily; memory fallback inside) */
export function getStore() {
  store ??= new TestLogStore();
  return store;
}

export function isEnabled() {
  try { return globalThis.localStorage?.getItem(TESTER.enabledKey) === '1'; } catch { return false; }
}

export function setEnabled(on) {
  try {
    if (on) { globalThis.localStorage?.setItem(TESTER.enabledKey, '1'); globalThis.localStorage?.setItem(TESTER.usedKey, '1'); }
    else globalThis.localStorage?.removeItem(TESTER.enabledKey);
  } catch { /* storage refused: the switch just stays as it was */ }
}

/** Was tester mode ever switched on here? Without it no database exists, so none is created or opened. */
export function wasUsed() {
  try { return globalThis.localStorage?.getItem(TESTER.usedKey) === '1'; } catch { return false; }
}

/** Open games of an earlier page session (not flushed for a while) are closed as 'abandoned'. Memoised: once per page. */
export function recoverAbandoned() {
  if (!wasUsed()) return Promise.resolve();   // never used on this device: no records, the database is not touched
  recovered ??= (async () => {
    const s = getStore();
    await s.open();
    const limit = TESTER.flushSeconds * TESTER.staleFlushFactor * 1000;
    for (const row of await s.list()) {
      if (!row.open || row.session === PAGE_SESSION || Date.now() - row.flushedAt < limit) continue;
      try {
        const parts = await s.parts(row.id);
        const log = assembleLog(parts, { end: TESTER_END.ABANDONED, endedAt: new Date(row.flushedAt).toISOString() });
        const bytes = await encodeLog(log);
        await s.close(row.id, { ...row.meta, end: TESTER_END.ABANDONED, endedAt: log.endedAt, bytes: bytes.length }, bytes);
      } catch (err) {
        console.warn('[crew] tester: cannot close an abandoned game, dropping it', err);
        await s.remove(row.id).catch(() => {});
      }
    }
  })().catch((err) => console.warn('[crew] tester: recovery failed', err));
  return recovered;
}

/** A recorder for the round that starts now, or null with tester mode off */
export function startRecording(ctx) {
  if (!isEnabled()) return null;
  try {
    const rec = new Recorder(getStore());
    recoverAbandoned().then(() => {});   // other pages' leftovers (does not touch this session's game)
    rec.start(ctx);
    return rec;
  } catch (err) {
    console.warn('[crew] tester: recording could not start', err);
    return null;
  }
}

/** Rating 1..5 (null = none) and note into a finished game; its stored file is rewritten */
export async function setFeedback(handle, rating, note) {
  if (!handle) return;
  const r = Number.isInteger(rating) && rating >= 1 && rating <= TESTER.ratingMax ? rating : null;
  handle.log.feedback = { rating: r, note: String(note ?? '').slice(0, TESTER.noteMaxChars) };
  try {
    handle.bytes = await encodeLog(handle.log);
    await getStore().replaceClosed(handle.id, { ...handle.meta, bytes: handle.bytes.length }, handle.bytes);
  } catch (err) {
    console.warn('[crew] tester: feedback not saved', err);
  }
}

function saveBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), TESTER.flushSeconds * 1000);
}

export function downloadGame(handle) {
  if (handle) saveBlob(new Blob([handle.bytes], { type: TESTER.fileMime }), handle.name);
}

/** Can this browser share a file (phones)? */
export function canShare(handle) {
  if (!handle || typeof navigator === 'undefined' || typeof navigator.share !== 'function' || typeof File !== 'function') return false;
  try { return navigator.canShare?.({ files: [new File([handle.bytes], handle.name, { type: TESTER.fileMime })] }) === true; } catch { return false; }
}

/** navigator.share with the file; false when the player cancelled / the browser refused */
export async function shareGame(handle) {
  if (!canShare(handle)) return false;
  try {
    await navigator.share({ files: [new File([handle.bytes], handle.name, { type: TESTER.fileMime })] });
    return true;
  } catch { return false; }
}

/** All closed games as one .smtests bundle (the games are read one by one, never decoded) */
export async function downloadAll() {
  const s = getStore();
  const files = [];
  for (const row of await s.list()) {
    if (row.open) continue;
    const bytes = await s.data(row.id);
    if (bytes) files.push(bytes);
  }
  if (files.length === 0) return 0;
  saveBlob(packBundle(files), bundleFileName(files.length));
  return files.length;
}

export async function deleteAll() {
  if (wasUsed()) await getStore().clear();
}

/** { count, bytes, persistent } of the stored games */
export async function summary() {
  if (!wasUsed()) return { count: 0, bytes: 0, persistent: null };   // persistent null = not asked (no warning, no database)
  return getStore().summary();
}

export { logFileName, decodeLog };
