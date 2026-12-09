// Steel Men – tester mode storage [TM1]: IndexedDB `steelMen.testlog` (tester-format.md §3), memory fallback when there is no
// IndexedDB (iframe, private window): the game of this page can still be downloaded, nothing survives a reload.
//   games   { id, meta, open, size, startedAt }   meta = file header without layers (list in Settings)
//   chunks  { id, seq, … }                        pieces of an open game, appended every TESTER.flushSeconds
//   files   { id, data }                          gzip .smtest of a closed game
// Every function rejects on a storage error; Tester catches (a failing store never reaches the game).
import { TESTER } from '../config.js';

let dbPromise = null;
let memory = null;      // { games, chunks, files } Maps when IndexedDB is not usable
let useMemory = false;

function openDb() {
  if (typeof indexedDB === 'undefined') return Promise.reject(new Error('IndexedDB not available'));
  dbPromise ??= new Promise((resolve, reject) => {
    let req;
    try { req = indexedDB.open(TESTER.dbName, TESTER.dbVersion); } catch (err) { reject(err); return; }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(TESTER.storeGames)) db.createObjectStore(TESTER.storeGames, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(TESTER.storeChunks)) db.createObjectStore(TESTER.storeChunks, { keyPath: ['id', 'seq'] });
      if (!db.objectStoreNames.contains(TESTER.storeFiles)) db.createObjectStore(TESTER.storeFiles, { keyPath: 'id' });
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => { db.close(); dbPromise = null; };
      db.onclose = () => { dbPromise = null; };
      resolve(db);
    };
    req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed'));
    req.onblocked = () => reject(new Error('IndexedDB blocked'));
  }).catch((err) => { dbPromise = null; throw err; });
  return dbPromise;
}

/** The database, or null when the memory fallback is in use (decided once, at the first failure) */
async function backend() {
  if (useMemory) return null;
  try { return await openDb(); } catch (err) {
    console.warn('[Tester] IndexedDB unavailable, games stay in memory', err);
    useMemory = true;
    memory = { games: new Map(), chunks: new Map(), files: new Map() };
    return null;
  }
}

/** One transaction: fn(tx, set) – set(value) is the result, resolved when the transaction completes */
function run(db, stores, mode, fn) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, mode);
    let result;
    fn(tx, (v) => { result = v; });
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB error'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB aborted'));
  });
}

const { storeGames: GAMES, storeChunks: CHUNKS, storeFiles: FILES } = TESTER;

/** Is IndexedDB usable (false = games live in memory only)? */
export async function isPersistent() { return Boolean(await backend()); }

export async function putGame(rec) {
  const db = await backend();
  if (!db) { memory.games.set(rec.id, rec); return; }
  await run(db, GAMES, 'readwrite', (tx) => tx.objectStore(GAMES).put(rec));
}

export async function getGame(id) {
  const db = await backend();
  if (!db) return memory.games.get(id) ?? null;
  return run(db, GAMES, 'readonly', (tx, set) => { const r = tx.objectStore(GAMES).get(id); r.onsuccess = () => set(r.result ?? null); });
}

/** Every game record, oldest first */
export async function listGames() {
  const db = await backend();
  let all;
  if (!db) all = [...memory.games.values()];
  else all = await run(db, GAMES, 'readonly', (tx, set) => { const r = tx.objectStore(GAMES).getAll(); r.onsuccess = () => set(r.result ?? []); });
  return all.sort((a, b) => (a.startedAt < b.startedAt ? -1 : a.startedAt > b.startedAt ? 1 : 0));
}

export async function addChunk(chunk) {
  const db = await backend();
  if (!db) { const list = memory.chunks.get(chunk.id) ?? []; list.push(chunk); memory.chunks.set(chunk.id, list); return; }
  await run(db, CHUNKS, 'readwrite', (tx) => tx.objectStore(CHUNKS).put(chunk));
}

/** Pieces of a game in order */
export async function readChunks(id) {
  const db = await backend();
  if (!db) return [...(memory.chunks.get(id) ?? [])].sort((a, b) => a.seq - b.seq);
  return run(db, CHUNKS, 'readonly', (tx, set) => {
    const out = [];
    const req = tx.objectStore(CHUNKS).openCursor(IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER]));
    req.onsuccess = () => {
      const cursor = req.result;
      if (cursor) { out.push(cursor.value); cursor.continue(); } else set(out);
    };
  });
}

export async function deleteChunks(id) {
  const db = await backend();
  if (!db) { memory.chunks.delete(id); return; }
  await run(db, CHUNKS, 'readwrite', (tx) => tx.objectStore(CHUNKS).delete(IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER])));
}

export async function putFile(id, data) {
  const db = await backend();
  if (!db) { memory.files.set(id, data); return; }
  await run(db, FILES, 'readwrite', (tx) => tx.objectStore(FILES).put({ id, data }));
}

/** gzip bytes of a closed game, null when missing */
export async function getFile(id) {
  const db = await backend();
  if (!db) return memory.files.get(id) ?? null;
  return run(db, FILES, 'readonly', (tx, set) => { const r = tx.objectStore(FILES).get(id); r.onsuccess = () => set(r.result?.data ?? null); });
}

/** Deletes a game with its pieces and file */
export async function removeGame(id) {
  const db = await backend();
  if (!db) { memory.games.delete(id); memory.chunks.delete(id); memory.files.delete(id); return; }
  await run(db, [GAMES, CHUNKS, FILES], 'readwrite', (tx) => {
    tx.objectStore(GAMES).delete(id);
    tx.objectStore(CHUNKS).delete(IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER]));
    tx.objectStore(FILES).delete(id);
  });
}

export async function clearAll() {
  const db = await backend();
  if (!db) { memory.games.clear(); memory.chunks.clear(); memory.files.clear(); return; }
  await run(db, [GAMES, CHUNKS, FILES], 'readwrite', (tx) => {
    tx.objectStore(GAMES).clear();
    tx.objectStore(CHUNKS).clear();
    tx.objectStore(FILES).clear();
  });
}

export const testStore = { isPersistent, putGame, getGame, listGames, addChunk, readChunks, deleteChunks, putFile, getFile, removeGame, clearAll };
