// STEEL MEN: Crew - tester mode constants (block TM2, src/tester/). The format of the files is shared with the RTS:
// ../steel-mans/docs/roadmap/tester-format.md (formatVersion 1). Browser storage keys all start with STORAGE_PREFIX.
import { STORAGE_PREFIX } from './app.js';

export const TESTER = Object.freeze({
  // ---- format (shared with the RTS, change = bump formatVersion and write it to tester-format.md)
  format: 'steelmen-testlog',
  formatVersion: 1,
  game: 'crew',
  fileExt: '.smtest',
  bundleExt: '.smtests',
  bundleMagic: 'SMTB1\n',          // 6 ASCII bytes; then repeated: u32 LE length N + N bytes of one .smtest
  gzipMagic: Object.freeze([0x1f, 0x8b]),
  // ---- storage
  enabledKey: `${STORAGE_PREFIX}tester`,   // localStorage '1' = tester mode on (per device)
  usedKey: `${STORAGE_PREFIX}testerUsed`,  // localStorage '1' once tester mode was switched on: only then the database is touched
  dbName: `${STORAGE_PREFIX}testlog`,
  dbVersion: 1,
  storeParts: 'parts',             // key [gameId, seq] -> { gameId, seq, json }
  storeGames: 'games',             // key id -> { id, meta, size, open, session, flushedAt, startedAt } (no data: cheap lists)
  storeData: 'data',               // key id -> Uint8Array (the gzip bytes of a closed game = the .smtest file)
  flushSeconds: 60,                // open game is written in parts this often
  staleFlushFactor: 3,             // an open game of another page session is "abandoned" after this many flush periods
  maxGames: 30,
  maxBytes: 20 * 1024 * 1024,
  // ---- recording (all in simulation ticks; the simulation runs at 30 Hz)
  sampleTicks: 30,                 // series of the human-controlled mechs (hp, heat, energy split)
  trackTicks: 15,                  // positions and yaw of every mech: twice a second
  hashTicks: 300,                  // state hash checkpoint for the replay check (src/sim/ArenaSim.js stateHash)
  posScale: 10,                    // positions in 0.1 m (integers), yaw in 0.01 rad (YAW_SCALE)
  yawScale: 100,
  heatScale: 100,                  // heat x100 (integers)
  shareScale: 100,                 // energy split in percent
  blockInts: 4096,                 // growth block of the number buffers (no per-sample allocation)
  blockBytes: 16384,               // growth block of the input stream
  maxEvents: 6000,
  maxRejected: 500,
  maxPauses: 200,
  maxErrors: 50,
  errorMsgChars: 300,
  perfBins: 100,                   // frame time histogram: this many 1 ms bins, the last one holds the rest
  lowShare: 0.01,                  // "worst 1 %" frames
  idChars: 6,
  // ---- feedback / UI
  ratingMax: 5,
  noteMaxChars: 2000,
  noteRows: 3,
  shareFileTypes: Object.freeze(['application/octet-stream']),
  fileMime: 'application/octet-stream',
  panelZIndex: 40,
  confirmDelete: true,
  // ---- replay (src/tester/Replay.js, dev/testlog-test.html)
  // 2 = C85 fix: varint flag field + ability1 / ability2 / service (InputCodec.js); older logs still decode (append-only
  // flags), so Replay.js accepts replayMinVersion .. replayVersion
  // 3 = C86: bots of the stock mechs get active-ability sets (Replay.js activeBots); the input encoding is that of v2
  // 4 = C126: shopSlot / shopItem (Steelfront assembly) in the input encoding; bot reverse hysteresis changes bot runs
  replayVersion: 4,
  replayMinVersion: 1,
  neutralLock: -1,
  chunkTicks: 4096,                // the checker yields to the page after this many ticks
});

/** Names of the series / counters written by the recorder (shared with the assembler and the checker) */
export const TESTER_SERIES = Object.freeze(['hp', 'heat', 'shield', 'weapons', 'move']);
export const TESTER_TRACK = Object.freeze(['x', 'z', 'yaw']);
export const TESTER_COUNTERS = Object.freeze([
  'lock.start', 'lock.acquired', 'lock.failed', 'energy.change', 'shield.hit', 'shield.down', 'melee.hit', 'overheat',
  'dry.fire', 'pause', 'dev.mouse', 'dev.touch', 'dev.gamepad',
]);
export const TESTER_END = Object.freeze({ FINISHED: 'finished', QUIT: 'quit', ABANDONED: 'abandoned' });
// [C105] HUNTER = Monster Hunter (the co-op core with match.hunter; a label only, the shared format is unchanged)
export const TESTER_MODE = Object.freeze({ ARENA: 'arena', TEAMS: 'teams', DEFENSE: 'defense', HUNTER: 'hunter', MISSION: 'mission' });
