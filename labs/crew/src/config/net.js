// Network play (block C7, phase A): P2P with a host. The host runs the simulation (src/sim, the future server) and
// sends snapshots, clients send their commands. Transports, room / lobby, binary protocol, host and client sessions
// live in src/net/. Units: ms for network timing, seconds only where the simulation uses them.
// NOTE: src/config.js does not re-export this file yet (coordinator: add `export * from './config/net.js';`).
// src/net imports it directly as ../config/net.js (transports ../../config/net.js) so it stays portable.

/** Transports and the room (lobby) */
export const NET = {
  // ?net=p2p | broadcast (URL) picks the transport; without it: broadcast on localhost (two-tab tests), else p2p
  urlParam: 'net',
  localHosts: ['localhost', '127.0.0.1', '[::1]'],
  // room code: short and readable aloud (no 0/O, 1/I/L); room name = prefix + lower-case code
  codeLength: 5,
  codeAlphabet: 'ABCDEFGHJKMNPQRSTUVWXYZ23456789',
  roomPrefix: 'smc-',
  // BroadcastTransport (two tabs of one browser, local testing)
  broadcastPrefix: 'steel-men-crew-net-',   // never meets the RTS (steel-men-net-)
  broadcastHeartbeatMs: 1000,               // presence re-sent this often
  broadcastPeerTimeoutMs: 4000,             // a tab silent this long has left
  // P2PTransport: WebRTC data channels, signalling over public Nostr relays (Trystero, vendor/trystero/)
  p2p: {
    appId: 'steel-men-crew-v1',   // Trystero namespace: never meets the RTS (steel-men-rts-v2); bump when the wire format breaks
    strategy: 'nostr',            // vendor/trystero/<strategy>.mjs
    // same pinned relays, STUN and TURN as STEEL MEN (RTS) src/config.js NET.p2p (copied 2026-12-06)
    relayUrls: [
      'wss://relay.damus.io',
      'wss://nos.lol',
      'wss://relay.primal.net',
      'wss://offchain.pub',
      'wss://nostr.mom',
      'wss://relay.snort.social',
    ],
    relayRedundancy: 5,
    warnOnRelayFailure: false,
    relayTimeoutMs: 10000,        // join(): no relay socket open by then = error net.p2p.error.relays
    relayPollMs: 100,
    handshakeTimeoutMs: 10000,
    joinTimeoutMs: 25000,         // finding the host over relays + WebRTC takes 2-15 s
    outboxMax: 16,                // reliable sends made before the first peer connected (flushed to it) ...
    outboxTtlMs: 15000,           // ... dropped when older than this
    stunUrls: [
      'stun:stun.l.google.com:19302',
      'stun:stun1.l.google.com:19302',
      'stun:stun.cloudflare.com:3478',
    ],
    // Metered Open Relay free plan (public credentials by design, see ../steel-mans/docs/notes/turn-server.md)
    turnServers: [
      {
        urls: [
          'turn:global.relay.metered.ca:80',
          'turn:global.relay.metered.ca:80?transport=tcp',
          'turn:global.relay.metered.ca:443',
          'turns:global.relay.metered.ca:443?transport=tcp',
        ],
        username: '9239a679890eb4a015e26c3d',
        credential: 've1Mjrr159BEACKg',
      },
    ],
    // reliable topics (Trystero actions, JSON); receivers registered as soon as the room is joined
    topics: ['lobby', 'hello', 'start', 'bye'],
    fastAction: 'fast',           // reliable binary fallback for commands / snapshots (no unreliable channel yet)
    // second, unreliable + unordered data channel per peer for commands and snapshots: negotiated (same id on both
    // sides, no extra signalling) on Trystero's RTCPeerConnection (room.getPeers())
    unreliable: { enabled: true, label: 'smc-fast', id: 64, openTimeoutMs: 5000 },
  },
};

/** Lobby: slots, presence, start */
export const NET_LOBBY = {
  slots: 8,                 // slots 1..8: 1-4 = team A, 5-8 = team B
  teamSlots: 4,
  defaultTeamSize: 1,       // active slots per team (1 = 1 v 1); inactive slots are closed, active free slots = bots
  maxTeamSize: 4,
  nameMaxLength: 20,
  publishMs: 1500,          // the host re-sends the lobby state this often (lost messages, late joiners)
  helloResendMs: 1000,      // a client repeats its hello until the first lobby state arrives
  startRepeat: 3,           // 'start' is sent this many times ...
  startRepeatMs: 300,       // ... this far apart (lost messages; clients ignore repeats)
  startDelayMs: 1000,       // clients get this much time to load data before the first snapshot is due
  createProbeMs: 800,       // host: listen this long whether a new room code is already in use ...
  createTries: 5,           // ... and try this many codes
  joinTimeoutMs: 8000,      // client: no lobby state from a host by then = error (P2P uses NET.p2p.joinTimeoutMs)
  // match options a host may choose (validated on both sides); modes come from balance.modes
  netModes: ['duel'],       // targets mode has turrets / dummies that the snapshot does not carry (yet)
  maxRound: 255,            // round numbers 1..maxRound (the snapshot carries a u8; clients ignore a repeated start)
};

/** Host / client sessions */
export const NET_SESSION = {
  snapshotHz: 15,           // snapshots per second (sim ticks at ARENA_SIM.hz; every hz / snapshotHz ticks)
  cmdRedundancy: 4,         // each command packet carries the last N commands (losses)
  cmdBufferTicks: 64,       // host: commands buffered per client (ring by tick); further ahead = ignored
  commandLeadMs: 50,        // client: commands target newest snapshot tick + time since + RTT + this (jitter margin)
  tickDriftTolerance: 3,    // client: re-sync its command tick when the estimate is off by more than this
  interpDelayMs: 100,       // client: render this far behind the newest snapshot (interpolation)
  snapshotBuffer: 32,       // client: decoded snapshots kept (ring)
  extrapolateMaxMs: 250,    // client: beyond the newest snapshot, extrapolate at most this long
  clientEventQueue: 1024,   // client: received events waiting for the render clock (ring; overflow drops the oldest)
  cmdHistoryTicks: 64,      // client: own commands kept (ring by tick) for the redundant resend
  maxRttMs: 10000,          // client: RTT samples above this are garbage
  clockCorrection: 0.1,     // client: share of the render-clock error corrected per update (smooth)
  clockSnapMs: 500,         // ... a larger error snaps the render clock
  rttSmoothing: 0.2,        // exponential smoothing of the RTT estimate
  dropAfterMs: 3000,        // host: no command from a client this long = its mech goes to the AI (back on resume)
  eventHistoryTicks: 90,    // host: events kept this many ticks for resending until the client acknowledges them
  eventHistoryMax: 2048,    // ... at most this many events
  maxSnapshotEvents: 160,   // events per snapshot (whole ticks only; the rest follows in the next one)
  maxSnapshotProjectiles: 128,
  maxMechs: 8,
  maxParts: 8,              // parts per mech in a snapshot (MECH_SHAPE.parts)
  maxArms: 4,               // weapon arms per mech (MECH_SHAPE.mounts with a weapon)
  maxExtras: 12,            // NET_QUANT.mechExtraFields
  maxTicksPerUpdate: 8,     // host / client: fixed steps per update() at most (a longer stall drops time)
  statsWindowMs: 1000,     // B/s and packets/s are measured over this window
};

/** Client prediction of the own mech (src/net/ClientPredictor.js) and the network arena (src/game/Arena.js) */
export const NET_PREDICT = {
  historyTicks: 64,         // predicted positions kept by tick (error measurement against the host's snapshot)
  maxCatchUpTicks: 8,       // ticks stepped at once when the command clock jumps ahead (resync)
  correctionSeconds: 0.1,   // the visible correction error decays with this time constant (exponential)
  snapDistanceM: 3,         // a larger position error is not smoothed: the mech jumps to the corrected place
  snapAngleRad: 0.6,        // ... the same for the leg yaw error
  badErrorM: 0.5,           // error statistics: a prediction off by more than this at the snapshot tick counts as bad
};

/** Network screen (src/ui/NetScreen.js) */
export const NET_UI = {
  nameStorageKey: 'steelMenCrew.netName',   // last pilot name typed on the network screen (localStorage)
  balanceUrl: '../../data/balance.json',    // game data, relative to src/ui/
  arenaUrl: '../../data/arenas/{id}.json',
};

export const NET_ARENA = {
  hiddenPumpMs: 100,        // hidden tab (no requestAnimationFrame): the match keeps running on a timer this often
  hiddenMaxTicks: 45,       // ... at most this many ticks per timer call (timers in hidden tabs are throttled)
};

/** Binary protocol quantisation (src/net/protocol.js) */
export const NET_QUANT = {
  version: 2,               // protocol version in every packet header; bump on any wire change (2 = teams, C7 phase B)
  posScale: 100,            // mech position: int32 cm
  beamPosScale: 10,         // laser beam start / end of an arm: int16 dm
  damageScale: 1,           // per-mech round stats damage dealt / taken: uint16 whole points
  speedScale: 100,          // mech speed: int16 cm/s
  projPosScale: 10,         // projectile position: int16 dm (±3.2 km)
  projVelScale: 10,         // projectile velocity: int16 dm/s
  eventPosScale: 10,        // event x / y / z / u / v: int16 dm
  heatScale: 100,           // uint16
  hpScale: 10,              // part HP: uint16 tenths
  shareScale: 1000,         // mobility / turnShare: uint16 thousandths
  timeScale: 1000,          // timers (cooldown, reload, endTimer): uint16 ms
  axisScale: 127,           // throttle / turn / strafe: int8
  // command flag bits in order (bit 0 first); new trigger flags are appended - at most 8
  commandFlags: ['legsAlign', 'sprint', 'fireLeft', 'fireRight', 'centerTorso', 'lockTarget'],
  noTarget: -1,             // lockIndex: no target
  energyScale: 255,         // reactor split shares (shield / weapons / move): uint8 each, normalised
  // extra numeric mech fields in every snapshot (int32 of value x scale; `sub` = field of an object field), at most
  // NET_SESSION.maxExtras, same order on host and client (snapshot mech.extras[i]). C4 state as of 2026-12-06
  // (energy.js, lock.js) - re-check in phase B; a missing field is sent as 0.
  mechExtraFields: [
    { key: 'energy', sub: 'shield', scale: 1000 },
    { key: 'energy', sub: 'weapons', scale: 1000 },
    { key: 'energy', sub: 'move', scale: 1000 },
    { key: 'shield', scale: 10 },
    { key: 'shieldMax', scale: 10 },
    { key: 'overload', scale: 1000 },
    { key: 'lockState', scale: 1 },
    { key: 'lockTarget', scale: 1 },
    { key: 'lockProgress', scale: 1000 },
  ],
};

/** Limits for everything that arrives from other players (src/net/security.js) */
export const NET_LIMITS = {
  maxPacketBytes: 16000,    // any binary packet (one SCTP message; Trystero frames are <= 16 KiB)
  maxCmdPacketBytes: 256,   // a client's command packet
  maxCmdsPerPacket: 16,     // commands in one packet (the client sends NET_SESSION.cmdRedundancy)
  maxJsonChars: 4096,       // a reliable JSON message (lobby / hello / start)
  fastPerSec: 90,           // binary packets per peer per second (token bucket rate) ...
  fastBurst: 30,            // ... and burst
  jsonPerSec: 8,            // reliable JSON messages per peer per second ...
  jsonBurst: 16,            // ... and burst
  maxPeerIdLength: 128,
  maxSeedLength: 64,
  maxIdLength: 32,          // mode / arena / difficulty ids
  maxTickAhead: 600,        // a command tick further than this ahead of the host is garbage (20 s)
};

/** Testing: artificial loss / delay of the unreliable (fast) messages. URL ?netDrop=0.1&netLatency=80&netJitter=30 */
export const NET_DEBUG = {
  dropRate: 0,              // 0..1 share of fast messages lost (Broadcast / Loopback transports)
  latencyMs: 0,             // one-way delay of every message
  jitterMs: 0,              // + random 0..jitter ms per fast message (reorders them)
  testDropRate: 0.1,        // dev/net-test.js offline loopback match
  testLatencyMs: 60,
  testJitterMs: 30,
  testSeconds: 60,          // simulated length of the offline match
  testFrameMs: 16,          // frame step of the offline match
  testTeamSeconds: 40,      // simulated length of the 2 v 2 test match (phase B)
  testPredictMeanM: 0.1,    // prediction test: mean own-mech position error at the snapshot tick at most this ...
  testPredictBadShare: 0.05,   // ... and errors above NET_PREDICT.badErrorM in at most this share of the samples
  testPredictWarmupS: 2,    // the first seconds (clock sync, RTT estimate) are not measured
};
