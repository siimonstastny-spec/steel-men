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
  netModes: ['duel', 'ffa', 'defense', 'tdm', 'steelfront', 'hunter'],   // [C123] steelfront = Steelfront (teams, structures)   // [C105] hunter = Monster Hunter (co-op like defense); targets mode has turrets / dummies that the snapshot does not carry (yet);
                               // [C67] tdm = team deathmatch (format 'teams' + reinforcements, maps with bunkers only)
                               // [C20] each mode's format (teams / ffa) and mech cap come from balance.modes (modeLimits)
                               // [C26] defense = co-op (format 'coop'): slots 1..players like a free for all, all team 0
  // [C20] free for all: slots 1..players are active (no teams); the menu starts at the mode's enemies + 1
  // [C26] co-op (defense): the same slot list; the menu starts at the mode's allies + 1
  defaultPlayers: 4,        // ... a host created without a player count (tests / old callers)
  defaultBots: true,        // fill free active slots with bots (false = only the humans play, min. 2 / 1 per team)
  maxRound: 255,            // round numbers 1..maxRound (the snapshot carries a u8; clients ignore a repeated start)
};

/**
 * Extra numeric mech fields in every snapshot (int32 of value x scale; `sub` = field of an object field), same order on
 * host and client (snapshot mech.extras[i], protocol.js applyMechExtras). C4 state as of 2026-12-06 (energy.js,
 * lock.js); a missing field is sent as 0. [C85] One list for both its users: NET_SESSION.maxExtras (the snapshot's
 * preallocated extras) is its length and NET_QUANT.mechExtraFields is this list - a new field is one line here (+ a
 * protocol version bump), no second number to keep in step. The wire carries the count (u8), so at most 255.
 */
const MECH_EXTRA_FIELDS = Object.freeze([
  { key: 'energy', sub: 'shield', scale: 1000 },
  { key: 'energy', sub: 'weapons', scale: 1000 },
  { key: 'energy', sub: 'move', scale: 1000 },
  { key: 'shield', scale: 10 },
  { key: 'shieldMax', scale: 10 },
  { key: 'overload', scale: 1000 },
  { key: 'lockState', scale: 1 },
  { key: 'lockTarget', scale: 1 },
  { key: 'lockProgress', scale: 1000 },
  // [C83] passive part abilities (abilities.js): personal part shield, its max (parts lost), the area shield borne
  { key: 'partShield', scale: 10 },
  { key: 'partShieldMax', scale: 10 },
  { key: 'areaShield', scale: 10 },
  // [C144] protocol v40: the area shield's max and radius (parts lost shrink them; the client mirror never steps
  // abilities.js) - the view's dome (src/view/ShieldFieldView.js) on a network client
  { key: 'areaShieldMax', scale: 10 },
  { key: 'areaShieldRadius', scale: 100 },
  // [C85] EMP stun (s left, auxWeapons.js): the client's prediction stands / does not turn the own mech meanwhile
  { key: 'stun', scale: 1000 },
]);

/** Host / client sessions */
export const NET_SESSION = {
  snapshotHz: 15,           // snapshots per second (sim ticks at ARENA_SIM.hz; every hz / snapshotHz ticks)
  cmdRedundancy: 4,         // each command packet carries the last N commands (losses)
  cmdBufferTicks: 64,       // host: commands buffered per client (ring by tick); further ahead = ignored
  commandLeadMs: 50,        // client: commands target newest snapshot tick + time since + RTT + this (one lost packet)
  jitterLeadFactor: 3,      // ... + this x the measured RTT deviation (network jitter: TCP-style srtt + k x rttvar)
  maxJitterLeadMs: 150,     // ... the jitter part at most this (a very bad link must not push the lead away)
  initialRttMs: 250,        // client: RTT assumed before the first measurement (0 would aim the first commands at
                            // ticks the host has already simulated: a gap of ~1 RTT at every match start)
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
  maxMounts: 4,             // arm mounts per mech in a snapshot (arm shield HP, MECH_SHAPE.mounts)
  maxExtras: MECH_EXTRA_FIELDS.length,   // [C85] = NET_QUANT.mechExtraFields (one list, MECH_EXTRA_FIELDS)
  maxAuxSlots: 2,           // [C85] torso / legs slots per mech in a snapshot (src/sim/auxWeapons.js AUX_SLOTS)
  // [C26] Defense: monster pool slots in a snapshot (>= data/defense.json waves.maxAlive; a bigger pool is cut here),
  // monster types / tiers whose kills travel per type (own mech), mechs whose respawn timer travels
  maxMonsters: 64,
  maxMonsterTypes: 16,
  maxMonsterTiers: 8,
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
  // own shots (block C7c): predicted FIRE at once, the host's FIRE of the same arm is matched and dropped
  shotQueue: 32,            // predicted shots waiting for the mirror / for the host's confirmation (ring, per client)
  shotMatchTicks: 6,        // a host FIRE of the own arm within this many ticks of a predicted one confirms it (dropped)
  shotConfirmSeconds: 1.5,  // a predicted shot the host never fired is forgotten after this (render time)
  shotRecords: 64,          // shown own shots remembered (ring): a replay that fires a shot none of them covers within
                            // shotMatchTicks shows it late instead of losing it
};

/** Network screen (src/ui/NetScreen.js) */
export const NET_UI = {
  nameStorageKey: 'steelMenCrew.netName',   // last pilot name typed on the network screen (localStorage)
  balanceUrl: '../../data/balance.json',    // game data, relative to src/ui/
  arenaUrl: '../../data/arenas/{id}.json',
  defenseUrl: '../../data/defense.json',    // [C26] co-op modes: monsters / waves, joined to the balance as balance.defense
  hunterUrl: '../../data/hunter.json',      // [C105] Monster Hunter (modeLimits(...).hunter): in place of defenseUrl
  steelfrontUrl: '../../data/steelfront.json',   // [C123] Steelfront (modeLimits(...).steelfront): joined as balance.steelfront
};

/**
 * Public game list (block C7c, src/net/LobbyDirectory.js): open rooms announced as ephemeral Nostr events on the same
 * relays as the P2P transport (own WebSockets, no room joined). Pattern and timings from STEEL MEN (RTS) NET.directory.
 */
export const NET_DIRECTORY = {
  topicSuffix: 'crew-dir-v1',   // Nostr `x` tag = NET.p2p.appId + ':' + this (the RTS lists never see Crew rooms)
  relayCount: 6,                // first N relays of NET.p2p.relayUrls (host and viewer use the same list)
  announceMs: 8000,             // host of a public room re-announces this often
  entryTtlMs: 25000,            // viewer drops an entry not refreshed for this long
  sweepMs: 2000,                // viewer checks expiry (and its connection state) this often
  replyJitterMs: 800,           // host answers a viewer's query after a random 0..this ms
  replyMinIntervalMs: 2000,     // ... and sends at most once per this interval
  offlineAfterMs: 8000,         // viewer: no relay open by then = "cannot reach the game list"
  reconnectMinMs: 2000,         // relay socket reconnect backoff: first wait ...
  reconnectMaxMs: 30000,        // ... doubling up to this
  reconnectJitter: 0.5,         // + random 0..this share of the wait
  maxEntries: 100,              // viewer keeps at most this many rooms (one per sender key)
  tombstoneMs: 30000,           // viewer: after 'closed', a delayed older announcement of that room is ignored this long
  maxContentChars: 1024,        // event content longer than this is ignored
  maxFrameChars: 4096,          // relay frame longer than this is ignored before parsing
  maxClockSkewS: 120,           // event created_at further than this from our clock is ignored (replays)
  seenMax: 512,                 // event ids remembered for dedup across relays
  subIdLength: 16,              // characters of our Nostr subscription id
  keyChars: 16,                 // entry.key = this many leading characters of the sender's pubkey (UI list key)
  buildMaxLength: 16,           // CREW_VERSION string of the announcing build (shown; compatibility = protocol version)
  hostMaxChars: 64,             // raw host name in an entry longer than this is refused (shown cut to NET_LOBBY.nameMaxLength)
  maxVersion: 65535,            // sanity cap of the protocol version read from an entry
  defaultPublic: true,          // a new room is listed unless the host picks "private (code only)"
};

/** Workshop loadouts in a network match (block C7c, src/net/matchSetup.js) */
export const NET_LOADOUT = {
  mechIdPrefix: 'crew_net_',    // balance mech id of the loadout of mech i: prefix + i (built the same on every peer)
  maxIdLength: 64,              // faction / part id of a loadout from the network (e.g. 'RocketVolley.arm')
  // [C67] team deathmatch: a player also brings its saved loadouts (presence `loadouts`, start mechs[i].loadouts) to pick
  // from at every respawn; loadout k (1..) of mech i runs as balance mech prefix + i + choiceSeparator + k
  maxChoices: 6,                // saved loadouts beside the active one (C66 slots)
  choiceSeparator: '_',
};

export const NET_ARENA = {
  hiddenPumpMs: 100,        // hidden tab (no requestAnimationFrame): the match keeps running on a timer this often
  hiddenMaxTicks: 45,       // ... at most this many ticks per timer call (timers in hidden tabs are throttled)
};

/**
 * Link checks (block C7d): the lobby probes the match path (fast channel) of every player before Start
 * (src/net/LinkProbe.js), the match watches it (src/net/LinkWatch.js) and tells the player at once when it fails.
 */
export const NET_LINK = {
  // lobby: the host pings every player over the fast path (the path commands / snapshots use), the player answers
  pingMs: 1000,             // host: a ping to each player this often (only while the lobby waits)
  lobbyOkMs: 3500,          // a player whose last answer is older than this counts as not connected (Start blocked)
  maxPingMs: 9999,          // ping shown / sent in the lobby state at most this (ms)
  kindEvery: 5,             // the connection type (direct / TURN relay) is re-read every this many answers
  // match, client: no snapshot (or the own mech driven by the host's AI) this long = a message at once
  clientWarnMs: 2500,       // after the first snapshot
  firstWarnMs: 8000,        // before it (the host may still be loading the arena: NET_LOBBY.startDelayMs + loading)
  inputsWarnMs: 1000,       // the host's AI drives the own mech (our commands do not arrive) this long
  giveUpMs: 20000,          // the message counts down this long (snapshots resuming clear it), then the match ends
  // P2P fast path (P2PTransport): the unreliable data channel is trusted only while data arrives on it
  fastVerifyMs: 2000,       // nothing received on it for this long = also send over the reliable path again
  // in-arena message (shown by src/ui/NetScreen.js over the arena)
  uiPollMs: 250,            // the message is re-read this often
  leftNoticeMs: 5000,       // [C26] "X left - a bot drives the mech" disappears after this (and at the round end)
  noticeZIndex: 33,         // above the pause card (31), the cockpit start and the settings layer (32)
  noticeTop: '12%',         // distance from the top of the screen
  noticeMaxWidth: 'min(620px, 92vw)',
};

/** Binary protocol quantisation (src/net/protocol.js) */
export const NET_QUANT = {
  version: 42,              // protocol version in every packet header; bump on any wire change (2 = teams, C7 phase B;
                            // 3 = arm shield HP, C7c; 4 = exact weapon timers of the recipient's own mech, C7c;
                            // 5 = arm raise / raiseIdle / swingTimer / raiseShot, C13;
                            // 6 = per-mech stats targetsDestroyed / partsLegs / partsTorso / partsArm, C15;
                            // 7 = cosmetics in loadouts (C18) + lobby / start format, players, bots, list entry f (C20);
                            // 8 = Defense section (monsters, waves, building, respawn, monster stats), monster ids in
                            //     events as u32, lobby / start / list format 'coop' with 1 player (C26);
                            // 9 = lobby state `arena` = the host's map choice, 'random' or an arena id (C29a);
                            // 10 = per-mech stat u8 partsLost + u16 monsterKillsMelee in the Defense monster stats (C33);
                            // 11 = pilot { name, level, skills } in lobby presence / start mechs[i].pilot, slot pilotName +
                            //      level, lobby / start `pilotBonus` = the host's "no pilot bonuses" option (C16);
                            // 12 = u32 roundSeed in the snapshot header: the client's mirror rolls the spawns of every
                            //      round with the host's seed (C45);
                            // 13 = f64 refillWait + refillTimer per arm in the own-mech timers: the client predicts the
                            //      magazine refill (C54);
                            // 14 = command flag bit 6 `service` + mech flag bits 32 servicing / 64 serviceHeld: the
                            //      service at the building of the Defense mode (C60);
                            // 15 = command u8 loadoutChoice, snapshot team-deathmatch section (reinforcements, respawn
                            //      state, lift ride, loadout), lobby presence `loadouts` + start mechs[i].loadouts (C67);
                            // 16 = command u8 buildOp (+ build / target fields), mech flag bit 128 working, Defense
                            //      build part (points, own work, structures, crystals), structure / crystal events
                            //      with u32 ids (C74; layout in src/net/protocol.js writeBuild);
                            // 17 = Defense section: u8 lift + per mech u16 ride ticks left / i8 bay of the defenders'
                            //      bunker lift (C75, src/sim/defenseLift.js);
                            // 18 = command u8 upgrade (branch + 1), build part: own upgrade levels + levels open, lobby /
                            //      start defenseDeathWipe + defenseRespawnBetweenWaves (+ lobby defenseBuild) (C78,
                            //      src/sim/upgrades.js); Defense section: protect per mech in its own loop, then u8 all
                            //      + u8 own mech and the round stats of every mech only when statsDue (= crystalsDue:
                            //      every CRYSTAL_SNAP_SECONDS, always after the decision), else only the recipient's)
                            // 19 = command upgrade byte bit 7 = `ready` (first Defense countdown), Defense section:
                            //      u8 readyMask + u8 readyHumans after openMask (C79, src/sim/defense.js stepReady)
                            // 20 = mech extras partShield, partShieldMax, areaShield (part abilities, C83,
                            //      src/sim/abilities.js); new event types 69-73 (generic event layout, no change)
                            // 21 = command flags u16 (+ bits 7 ability1 / 8 ability2: torso / legs slot), mech extra
                            //      `stun` (13 extras; MECH_EXTRA_FIELDS = one list), per mech a slot section after the arm
                            //      shields (u8 count | count x (u8 ammo, u16 cooldown ms, u8 burstLeft, u8 fired ticks
                            //      ago)), events 74-76 (AUX_FIRE, EMP_BLAST, STUNNED: u = monster id u32) (C85,
                            //      src/sim/auxWeapons.js)
                            // 22 = per mech an active section after the slot section (u8 flags | alt + vy | running
                            //      jump / charge | cloak; protocol.js writeActive), the slot section also for active
                            //      abilities' cooldowns, events 77-80 (ACTIVE_START, ACTIVE_END, CHARGE_HIT: u = monster
                            //      id u32, CLOAK) (C86, src/sim/activeAbilities.js)
                            // 23 = Defense section: the lift byte carries bit 1 = Monster Hunter attacks, then per
                            //      monster i16 y (monsterPosScale) + u8 attack index (255 none) after its timer; monster
                            //      states LEAP 5 / EMERGE 6; events 87-88 (MONSTER_LEAP, MONSTER_LAND: u = monster id
                            //      u32) (C107, src/sim/monsters.js; Defense snapshots keep their size)
                            // 24 = command flag bit 9 shieldBash; per mech after the arm shield HP one u8 per mount = its
                            //      shield raise (mech.shieldUp x shieldRaiseSteps) (C108, src/sim/mech.js stepShieldRaise)
                            // 25 = Defense section, Monster Hunter only (hunt bit): per mech after the lift records u8
                            //      holding monster slot + 1 (0 = standing) and, when held, u16 ms held + u8 release
                            //      progress x pinProgressSteps; monster state BITE_HOLD 7; events 89-90 (MECH_PINNED,
                            //      MECH_RELEASED: u = monster id u32) (C109, src/sim/monsters.js "Knock-down")
                            // 26 = [FN1] faction ids in loadouts (lobby presence / start mechs[i].loadout(s).faction,
                            //      player faction) are planet ids (earth, mars, venus, mercury), not one-letter
                            //      codes: a client of v25 is refused by the version check (no binary layout change)
                            // 27 = Monster Hunter signature moves (C112, src/sim/monsters.js "Signature moves"): the
                            //      monster record's attack byte = (attack index + 1, 0 none) in the low 3 bits (attacks
                            //      0..6) | signature phase (m.sig, SIG 0..31) << 3; the per-mech hunt byte with bit 7 set
                            //      = pulled by the monster in the low 7 bits - 1 (no ms / progress follow); event 91
                            //      MONSTER_SIG (u = monster id u32). No extra bytes: Defense / Hunter snapshots keep size
                            // 28 = Monster Hunter ranged signatures (C113, src/sim/monsterRanged.js): the lift byte's
                            //      bit 3 (FX_ON) = signatures in use; then after the monster records per mech u8 status
                            //      bits (+ slow u8 share + u16 ms, lock u16 ms, blind / ink / sway u8 strength + u16 ms),
                            //      u8 zones (u8 pool slot, u8 kind, u16 id, i16 x / z, u8 radius, u16 ms left, u16 ms
                            //      long, flying kinds + i16 start x / z), u8 flyers (u8 pool slot, u16 id, i16 x / y / z,
                            //      u8 HP share, i8 target); event 92 MONSTER_FX (u = monster id u32). Without FX_ON no
                            //      extra bytes: Defense / Hunter snapshots keep their size
                            // 29 = per arm u8 meleeVariant + 1 after the firedTick byte: the melee attack variant the
                            //      sim chose (hit type) is drawn by every peer (C121, src/sim/weapons.js)
                            // 30 = Steelfront (C123, src/sim/steelfront.js): after the tdm section u8 steelfront (0 / 1)
                            //      | (1) u8 structures | per structure u16 HP (whole, up) | u8 flags (bit 0 alive) |
                            //      i8 tower target | i16 barrel yaw | u8 exposed-core mask | u8 mechs | per mech i32
                            //      money; events 93-99 (SHOT_SPENT, SF_HIT with u = HP left u32, SF_DESTROYED,
                            //      SF_PROTECTED, SF_CORE_EXPOSED, SF_FIRE, MONEY). Other modes: one extra u8 (0)
                            // 31 = Steelfront tank waves (C124, src/sim/vehicles.js): after the money u8 waves (0 / 1) |
                            //      (1) u16 wave timer (tenths of s) | u16 waves started | u8 units | per unit u8 pool
                            //      index, u8 flags (bit 0 alive), i16 x / z (sfVehPosScale), u8 hull / turret yaw, u16 HP;
                            //      a tower's target byte -2 = a wave unit; VEHICLE_* events now travel too (generic
                            //      layout); event 100 SF_WAVE
                            // 32 = [C133] RTS VZ1 / OL3 ids (vehicle types, merged part sets in loadouts) and the
                            //      re-measured vehicle / aircraft bodies of the new RTS GLBs (balance.json); layout
                            //      unchanged, a v31 client is refused. Round 2 (still v32, unreleased): RTS weapons of
                            //      tankHeavy (volley of 2, Mars rocket block), tankStealth turret yaw limit, bot weapon
                            //      auxBotCannonsPlasmaLegs
                            // 33 = [C126] Steelfront assembly (src/sim/steelfrontShop.js): command + u8 shopSlot (0
                            //      none, slot + 1) | (> 0) u8 shopItem; after the wave units of the Steelfront section
                            //      u8 zones (0 = nothing more) | per zone i8 owner | u8 mounting | per one u8 mech, slot,
                            //      item, time left | u8 loadouts present | (1) u8 mechs | per mech 4 x u8 item, u32 owned
                            //      mask, u32 owned-twice mask; events 101-104 (SF_SHOP, SF_FITTED, SF_SHOP_DENIED, SF_ZONE)
                            //      (C126 round 3 changed the layout inside v33: not released between the rounds)
                            // 34 = [C134] Monster Hunter rules: the command's upgrade byte may carry UPGRADE_REPAIR_OP (5,
                            //      the full repair, src/sim/upgrades.js; protocol.js cleanUpgrade), event 110 HUNT_REPAIR,
                            //      UPGRADE_DENY 5 NOTHING; the client computes the monster's pace by the wave (defense.js
                            //      huntPace, NetMirror) and the island's irregular deep edge from the data - no new bytes,
                            //      but a v33 peer would disagree on all of it
                            // 35 = [C136] the pilot (presence + start payload, JSON) carries `paint` (data/paints.json id):
                            //      co-op / free for all bots are dealt colours the humans do not wear (src/sim/paint.js),
                            //      so a v34 peer (no paint) would draw other bot colours - no new binary bytes
                            // 36 = [C128] Steelfront faction vote (src/net/Lobby.js, steelfrontVote.js): the lobby state
                            //      carries `vote` (sent to each peer with its own team's votes), a client's 'hello' may
                            //      carry vote { round, faction }, the start payload carries factions [a, b] (applied to
                            //      balance.steelfront.factions.default = in the data fingerprint) - JSON only, no binary bytes
                            // 37 = [C138] model collision of the map pieces (src/sim/mapShapes.js, data/mapPieceShapes.json:
                            //      raised bottoms, overheads, cylinders) on maps with collision "model" (node, anchorage);
                            //      the composed list is in the data fingerprint - no new bytes, a v36 peer collides
                            //      differently
                            // 38 = [C125] Steelfront jungle (src/sim/steelfrontJungle.js): a Steelfront match with a
                            //      jungle sends the Defense section (defense byte 1; counters = sim.jungle.tally, the
                            //      monster records as in Monster Hunter when a boss type exists); after the assembly part
                            //      of the Steelfront section u8 places (0 = no jungle) | per place u8 living monsters,
                            //      u16 s until it comes back (tenths); events 105-109 (SF_CAMP_CLEARED, SF_CAMP_SPAWN,
                            //      SF_BOSS_KILLED, SF_BOSS_SPAWN, SF_BOSS_FIGHT); awardKill KILL.BOSS (MONEY TEAM /
                            //      LAST_HIT). Other Steelfront maps: one extra u8 (0)
                            // 39 = [C140] Steelfront waves always whole (src/sim/vehicles.js: a column begins only with
                            //      free slots for all of it, pool = whole columns, waves.maxAlivePerTeam 84 -> up to 168
                            //      units in the snapshot), passable wrecks (mechs, rubble of structures: box.pass, no
                            //      cover), soft mech / wave tank push (waves.mechShove), smaller wave units
                            //      (waves.unitScale 0.7). Layout unchanged; a v38 peer would collide / spawn differently
                            // 40 = [C144] two more mech extras (MECH_EXTRA_FIELDS): areaShieldMax (x10), areaShieldRadius
                            //      (x100) after areaShield - the area shield dome of src/view/ShieldFieldView.js on a client
                            // 41 = [C140 round 2] mech wrecks passable in EVERY mode (src/sim/mech.js collideBody; was
                            //      Steelfront only in v39), shots ignore passable rubble (src/sim/raycast.js box.pass) -
                            //      layout unchanged, a v40 peer would collide / hit differently
                            // 42 = [C149] sniper arms = single hitscan shots (balance weapons.sniper, loadout weaponMapping;
                            //      was the continuous laser) + [C147] shields take a covered hit first - layout unchanged,
                            //      a v41 peer would predict / resolve differently
  // [C113] status strengths (slow leg share, blind, ink, sway): uint8 of STATUS_STEPS (sim/monsterSig.js, one value; round 2)
  rfxRadiusScale: 4,        // [C113] zone radius: uint8 of 25 cm (up to 63 m)
  rfxMaxZones: 32,          // [C113] zones / flyers a snapshot carries at most (the pools: ARENA_DEFENSE.hunter.ranged)
  rfxMaxFlyers: 32,
  shieldRaiseSteps: 255,    // [C108] arm shield raise 0..1 per mount: uint8
  pinProgressSteps: 255,    // [C109] release progress 0..1 of a knocked-down mech: uint8
  posScale: 100,            // mech position: int32 cm
  altScale: 100,            // [C86] height over the ground / feet y / vertical speed / jump apex: (u|i)16 cm (cm/s)
  noChoice: -1,             // [C67] command loadoutChoice: no change (travels as u8 255)
  maxChoice: 15,            // [C67] highest loadout choice index a command may carry
  maxTeams: 8,              // [C67] teams in the snapshot's team-deathmatch section
  sfMaxStructures: 64,      // [C123] Steelfront structures a snapshot carries at most (map data: 26 on steelfront_test)
  sfMaxVehicles: 255,       // [C124] wave units a snapshot carries at most (u8 index / count; pool = 2 x maxAlivePerTeam, [C140] whole columns)
  sfVehPosScale: 50,        // [C124] wave unit position: int16 of 2 cm (+-655 m)
  sfWaveTimerScale: 10,     // [C124] wave timer: uint16 tenths of a second
  sfVehicleDeadSeconds: 1,  // [C124] a destroyed wave unit still travels this long (the client sees it die even if a
                            // snapshot is lost; later it is absent = its wreck stays where it was last seen)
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
  // command flag bits in order (bit 0 first); new trigger flags are appended - at most 16 ([C85] v21: u16 on the wire)
  commandFlags: ['legsAlign', 'sprint', 'fireLeft', 'fireRight', 'centerTorso', 'lockTarget', 'service',   // C60 service
    'ability1', 'ability2',   // [C85] torso / legs slot (Q / E)
    'shieldBash'],            // [C108] bash with the physical shield arm (v24; the raise itself rides the fire flags)
  noTarget: -1,             // lockIndex: no target
  energyScale: 255,         // reactor split shares (shield / weapons / move): uint8 each, normalised
  // [C26] Defense monsters (13 B each, see protocol.js writeDefense)
  monsterPosScale: 50,      // position: int16 of 2 cm (±655 m)
  monsterYawSteps: 256,     // facing: uint8 (1.4°)
  monsterHpSteps: 255,      // HP: uint8 share of maxHp (a living monster never reads 0)
  monsterMaxHpStep: 10,     // maxHp: uint16 of 10 HP (up to 655 350)
  monsterTimeScale: 50,     // state timer, mech respawn protection: uint8 of 20 ms (up to 5.1 s)
  monsterTypeBits: 5,       // type and tier share a byte: type in the low 5 bits (32 types), tier in the high 3 (8 tiers)
  monsterStateBits: 3,      // state (MONSTER_STATE) and target share a byte: state low 3 bits, target + 1 in the high 5
  monsterIdSpan: 65535,     // id travels as uint16 nextId - id (an older living monster is clamped: never in practice)
  // extra numeric mech fields in every snapshot: see MECH_EXTRA_FIELDS (above NET_SESSION)
  mechExtraFields: MECH_EXTRA_FIELDS,   // [C85] the list lives above NET_SESSION (MECH_EXTRA_FIELDS)
};

/** Limits for everything that arrives from other players (src/net/security.js) */
export const NET_LIMITS = {
  maxPacketBytes: 16000,    // any binary packet (one SCTP message; Trystero frames are <= 16 KiB)
  maxCmdPacketBytes: 256,   // a client's command packet
  maxCmdsPerPacket: 16,     // commands in one packet (the client sends NET_SESSION.cmdRedundancy)
  maxJsonChars: 14000,      // a reliable JSON message (lobby / hello / start); [C67] 4096 -> 14000: the team deathmatch
                            // start carries up to 8 x 7 loadouts (measured in dev/tdm-test, docs/notes/c67-tdm.md);
                            // stays under one 16 KiB frame for ASCII ids (names may be a few UTF-8 bytes longer)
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
  testShotShare: 0.9,       // shot prediction test: at least this share of predicted shots confirmed by the host (and of
                            // the host's own-mech FIRE events matched to a predicted one)
  // [C26] Defense loopback test: host + 2 clients + 1 bot ally
  testDefenseSeconds: 50,   // simulated length (the first wave starts after waves.firstBreak)
  testDefenseLeaveAt: 35,   // client 2 leaves then (its mech goes to a bot ally)
  testDefenseDetSeconds: 25,   // length of the two determinism runs
  testMonsterPosM: 0.6,     // a client's snapshot monster vs. the host's state at that tick (m; quantisation is 1 cm)
  testDefenseFastStart: 3,  // s of the first break in the test (the data's firstBreak would idle most of the run)
  // [C26] waves.portals in the test: one more portal per wave even with 4 mechs (the data opens all 4 at once), so
  // openMask changes and PORTAL_OPEN travels during the run
  testDefensePortals: Object.freeze({ base: 1, perExtraMech: 0, perWaves: 1 }),
};
