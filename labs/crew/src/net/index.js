// STEEL MEN: Crew - network play (block C7): public API of src/net. P2P with a host: the host runs the simulation
// (HostSession), clients send commands and get snapshots (ClientSession); the room / slots are the Lobby.
// Overview, protocol and bandwidth: docs/notes/c7-net.md.
export { createTransport, preferredTransport, BroadcastTransport, P2PTransport, P2PError, P2P_ERROR, LoopbackHub } from './transports/index.js';
export { Lobby, LOBBY_ERROR, normalizeCode, randomCode, randomSeed } from './Lobby.js';
export { HostSession } from './HostSession.js';
export { ClientSession, createInterpState } from './ClientSession.js';
export {
  planMatch, readStartPayload, startPayload, dataFingerprint, maxTeamSize, matchOptions, matchFromStart, slotTeam, slotInTeam,
  slotActive, SETUP_ERROR, cleanNetLoadout, acceptLoadout, loadoutBalance, startBalance, netMechId,
  isFfa, fillsBots, lobbySlotActive, lobbyActiveCount, cleanFormat, ffaPlayerRange,   // [C20]
  isCoop, isSlotList,   // [C26]
} from './matchSetup.js';
export { LobbyDirectory, LobbyAnnouncer, parseGameEntry, gameContent, directoryTopic, directoryAvailable } from './LobbyDirectory.js';
export { CONTROL, PACKET, createNetCommand, copyCommand } from './protocol.js';
