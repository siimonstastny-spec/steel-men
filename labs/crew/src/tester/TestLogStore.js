// STEEL MEN: Crew - browser storage of the tester logs (block TM2): IndexedDB `steelMenCrew.testlog` with three stores:
//   parts  [gameId, seq] -> { gameId, seq, json }     parts of a game being played (written every TESTER.flushSeconds)
//   games  id -> { id, meta, size, open, session, flushedAt, startedAt }   one row per game (list for the Settings screen)
//   data   id -> Uint8Array                           the .smtest bytes of a closed game
// Without IndexedDB (private mode, old browser) everything lives in memory for the page: nothing throws, the end-of-game
// download still works. Limits: TESTER.maxGames, TESTER.maxBytes (oldest closed games go first).
import { TESTER } from '../config.js';

const req = (r) => new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
const done = (tx) => new Promise((resolve, reject) => {
  tx.oncomplete = () => resolve();
  tx.onerror = () => reject(tx.error);
  tx.onabort = () => reject(tx.error ?? new Error('transaction aborted'));
});

class MemoryBackend {
  constructor() { this.parts = new Map(); this.games = new Map(); this.data = new Map(); this.persistent = false; }
  async putPart(p) { const a = this.parts.get(p.gameId) ?? []; a.push(p); this.parts.set(p.gameId, a); }
  async getParts(id) { return (this.parts.get(id) ?? []).slice().sort((a, b) => a.seq - b.seq); }
  async putGame(g) { this.games.set(g.id, g); }
  async getGame(id) { return this.games.get(id) ?? null; }
  async allGames() { return [...this.games.values()]; }
  async putData(id, bytes) { this.data.set(id, bytes); }
  async getData(id) { return this.data.get(id) ?? null; }
  async removeGame(id) { this.parts.delete(id); this.games.delete(id); this.data.delete(id); }
  async clear() { this.parts.clear(); this.games.clear(); this.data.clear(); }
}

class IdbBackend {
  constructor(db) {
    this.db = db;
    this.persistent = true;
    this.closed = false;
    // another tab / deleteDatabase wants the database: let go (the store opens it again when needed)
    db.onversionchange = () => { db.close(); this.closed = true; };
  }

  static open() {
    return new Promise((resolve, reject) => {
      const r = indexedDB.open(TESTER.dbName, TESTER.dbVersion);
      r.onupgradeneeded = () => {
        const db = r.result;
        db.createObjectStore(TESTER.storeParts, { keyPath: ['gameId', 'seq'] });
        db.createObjectStore(TESTER.storeGames, { keyPath: 'id' });
        db.createObjectStore(TESTER.storeData);
      };
      r.onsuccess = () => resolve(new IdbBackend(r.result));
      r.onerror = () => reject(r.error);
      r.onblocked = () => reject(new Error('testlog db blocked'));
    });
  }

  #tx(stores, mode = 'readonly') { return this.db.transaction(stores, mode); }

  async putPart(p) { const tx = this.#tx([TESTER.storeParts], 'readwrite'); tx.objectStore(TESTER.storeParts).put(p); await done(tx); }

  async getParts(id) {
    const tx = this.#tx([TESTER.storeParts]);
    const range = IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER]);
    return req(tx.objectStore(TESTER.storeParts).getAll(range));
  }

  async putGame(g) { const tx = this.#tx([TESTER.storeGames], 'readwrite'); tx.objectStore(TESTER.storeGames).put(g); await done(tx); }
  async getGame(id) { return (await req(this.#tx([TESTER.storeGames]).objectStore(TESTER.storeGames).get(id))) ?? null; }
  async allGames() { return req(this.#tx([TESTER.storeGames]).objectStore(TESTER.storeGames).getAll()); }

  async putData(id, bytes) { const tx = this.#tx([TESTER.storeData], 'readwrite'); tx.objectStore(TESTER.storeData).put(bytes, id); await done(tx); }
  async getData(id) { return (await req(this.#tx([TESTER.storeData]).objectStore(TESTER.storeData).get(id))) ?? null; }

  async removeGame(id) {
    const tx = this.#tx([TESTER.storeParts, TESTER.storeGames, TESTER.storeData], 'readwrite');
    tx.objectStore(TESTER.storeParts).delete(IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER]));
    tx.objectStore(TESTER.storeGames).delete(id);
    tx.objectStore(TESTER.storeData).delete(id);
    await done(tx);
  }

  async clear() {
    const tx = this.#tx([TESTER.storeParts, TESTER.storeGames, TESTER.storeData], 'readwrite');
    for (const s of [TESTER.storeParts, TESTER.storeGames, TESTER.storeData]) tx.objectStore(s).clear();
    await done(tx);
  }

  close() { this.db.close(); }
}

export class TestLogStore {
  constructor() { this.backend = null; this.opening = null; }

  /** Opens the database (once); IndexedDB trouble falls back to memory. Never rejects. */
  open() {
    if (this.backend?.closed) { this.backend = null; this.opening = null; }   // the database was released (versionchange)
    this.opening ??= (async () => {
      try {
        if (typeof indexedDB === 'undefined') throw new Error('no indexedDB');
        this.backend = await IdbBackend.open();
      } catch (err) {
        console.warn('[crew] tester: IndexedDB unavailable, logs stay in memory', err);
        this.backend = new MemoryBackend();
      }
      return this;
    })();
    return this.opening;
  }

  get persistent() { return this.backend?.persistent === true; }

  /** The first part (header) of a game: writes the row and part 0 */
  async begin(meta, session, headPart) {
    await this.open();
    const b = this.backend;
    await b.putPart({ gameId: meta.id, seq: 0, json: JSON.stringify(headPart) });
    await b.putGame({ id: meta.id, meta, size: 0, open: true, session, flushedAt: Date.now(), startedAt: meta.startedAt });
  }

  /** A delta part of an open game */
  async addPart(id, seq, delta) {
    await this.open();
    const json = JSON.stringify(delta);
    await this.backend.putPart({ gameId: id, seq, json });
    const g = await this.backend.getGame(id);
    if (g) { g.size += json.length; g.flushedAt = Date.now(); await this.backend.putGame(g); }
  }

  /** Parts of an open game, parsed, in order */
  async parts(id) {
    await this.open();
    return (await this.backend.getParts(id)).map((p) => JSON.parse(p.json));
  }

  /** The game is closed: bytes of the .smtest + the row without parts */
  async close(id, meta, bytes) {
    await this.open();
    const b = this.backend;
    await b.putData(id, bytes);
    const old = await b.getGame(id);
    await b.putGame({ id, meta, size: bytes.length, open: false, session: old?.session ?? '', flushedAt: Date.now(), startedAt: meta.startedAt });
    if (b.persistent) { const tx = b.db.transaction([TESTER.storeParts], 'readwrite'); tx.objectStore(TESTER.storeParts).delete(IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER])); await done(tx); }
    else b.parts.delete(id);
    await this.enforceLimits(id);
  }

  /** Feedback edited after the game: rewrites the file bytes and the row */
  async replaceClosed(id, meta, bytes) {
    await this.open();
    await this.backend.putData(id, bytes);
    const g = await this.backend.getGame(id);
    if (g) { g.meta = meta; g.size = bytes.length; await this.backend.putGame(g); }
  }

  /** Rows of all games, oldest first (no data) */
  async list() {
    await this.open();
    return (await this.backend.allGames()).sort((a, b) => (a.startedAt < b.startedAt ? -1 : 1));
  }

  async data(id) { await this.open(); return this.backend.getData(id); }

  async remove(id) { await this.open(); await this.backend.removeGame(id); }

  async clear() { await this.open(); await this.backend.clear(); }

  /** Oldest closed games go until the count and the total size are within the limits (keepId stays) */
  async enforceLimits(keepId = null) {
    const rows = (await this.list()).filter((g) => !g.open);
    let total = rows.reduce((n, g) => n + g.size, 0);
    let count = rows.length;
    for (const g of rows) {
      if (count <= TESTER.maxGames && total <= TESTER.maxBytes) break;
      if (g.id === keepId) continue;
      await this.backend.removeGame(g.id);
      count--;
      total -= g.size;
    }
  }

  /** Totals of the closed + open games for the Settings screen */
  async summary() {
    const rows = await this.list();
    return { count: rows.length, bytes: rows.reduce((n, g) => n + g.size, 0), persistent: this.persistent };
  }

  dispose() { this.backend?.close?.(); this.backend = null; this.opening = null; }
}
