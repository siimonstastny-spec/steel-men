// STEEL MEN: Crew - network match setup (block C7): lobby slots -> simulation match + which mech belongs to whom,
// the start payload (seed, arena, mode, slots) and its validation on the client, and a fingerprint of the game data
// (host and clients must run the same balance.json / arena, otherwise their views would disagree).
// Pure (no I/O, no DOM): runs on the host, the clients and a future dedicated server.
//
// Slots 1..NET_LOBBY.slots: 1..teamSlots = team A, the rest = team B. Per team only the first `sizes[team]` slots are
// active; an active slot without a player is a bot.
//
// Phase B (team simulation, block C4b): a team match through resolveMatch(..., { mechs }) - 1 v 1 up to 4 v 4 (the
// mode's maxTeamSize and the arena's teamSpawns). Mech order: the host's slot first (mech 0 = sim.player = the host's
// view, sim.result from its side), then the other active slots in slot order. A mech's spawn = its slot within the
// team, so a player keeps the same start point from round to round. Every mech is marked ai: the host gives each a
// SlotBrain that decides who drives it (player, remote client or the AI).

import { resolveMatch } from '../sim/match.js';
import { NET_LOBBY, NET_QUANT, NET_LIMITS, NET } from '../config/net.js';
import { cleanId, cleanInt, cleanName, cleanPeerId, plainObject } from './security.js';

/** Team of a slot (0 = A, 1 = B) */
export const slotTeam = (slot) => (slot <= NET_LOBBY.teamSlots ? 0 : 1);

/** Index of a slot within its team (0-based) */
export const slotInTeam = (slot) => (slot - 1) % NET_LOBBY.teamSlots;

/** Is the slot active for the team sizes? */
export const slotActive = (slot, sizes) => slotInTeam(slot) < sizes[slotTeam(slot)];

/** Why a lobby setup cannot start (i18n keys) */
export const SETUP_ERROR = Object.freeze({
  teamSize: 'net.error.teamSizeTooBig',     // more than the mode / arena allow
  mode: 'net.error.mode',
  noPlayers: 'net.error.noPlayers',
});

/** Largest team size the mode and arena allow (mode maxTeamSize, teamSpawns of both teams, lobby slots) */
export function maxTeamSize(balance, mode, arenaData) {
  const m = balance.modes?.[mode];
  if (!m) return 0;
  const spawns = arenaData?.teamSpawns;
  const perTeam = Array.isArray(spawns) && spawns.length >= 2
    ? Math.min(spawns[0]?.length ?? 0, spawns[1]?.length ?? 0) : 0;
  return Math.min(m.maxTeamSize ?? 0, perTeam, NET_LOBBY.teamSlots);
}

/**
 * Lobby slots in simulation order: the host's slot first, then the other active slots by slot number.
 * Shared by planMatch (host) and matchOptions (client re-resolving the match from the start payload).
 */
function slotOrder(sizes, hostSlot) {
  const order = [];
  if (hostSlot && slotActive(hostSlot, sizes)) order.push(hostSlot);
  for (let slot = 1; slot <= NET_LOBBY.slots; slot++) {
    if (slot !== hostSlot && slotActive(slot, sizes)) order.push(slot);
  }
  return order;
}

/**
 * resolveMatch options of a network match: the team roster from the slots in simulation order
 * (mechs: [{ team, spawn, ai: true }]; mech types = the mode's defaults per team) + the AI difficulty.
 */
export function matchOptions(slots, difficulty) {
  return {
    difficulty,
    mechs: slots.map((slot) => ({ team: slotTeam(slot), spawn: slotInTeam(slot), ai: true })),
  };
}

/**
 * Plans the match from the lobby state.
 * @param {object} balance    parsed data/balance.json
 * @param {object} arenaData  parsed data/arenas/<id>.json of the mode's arena
 * @param {object} lobby      { mode, difficulty, sizes: [a, b], slots: [{ slot, peerId|null, name }] (8) }
 * @param {string} hostId     the host's peer id (its slot is mech 0)
 * @returns {{ ok: true, match, mechs: [{ mech, slot, team, peerId|null, name, bot, host }] } | { ok: false, error }}
 */
export function planMatch(balance, arenaData, lobby, hostId) {
  if (!NET_LOBBY.netModes.includes(lobby.mode) || !balance.modes?.[lobby.mode]) return { ok: false, error: SETUP_ERROR.mode };
  const [a, b] = lobby.sizes;
  const max = maxTeamSize(balance, lobby.mode, arenaData);
  if (a < 1 || b < 1 || a > max || b > max) return { ok: false, error: SETUP_ERROR.teamSize };
  const hostSlot = lobby.slots.find((s) => s.peerId && s.peerId === hostId)?.slot ?? 0;
  const order = slotOrder(lobby.sizes, hostSlot);
  const match = resolveMatch(balance, lobby.mode, matchOptions(order, lobby.difficulty));
  if (!match.teamMatch || match.mechs.length !== order.length) return { ok: false, error: SETUP_ERROR.teamSize };
  const mechs = order.map((slot, mech) => {
    const s = lobby.slots[slot - 1];
    const peerId = s?.peerId ?? null;
    return { mech, slot, team: slotTeam(slot), peerId, name: peerId ? s.name : '', bot: !peerId, host: peerId === hostId };
  });
  if (!mechs.some((m) => m.peerId)) return { ok: false, error: SETUP_ERROR.noPlayers };
  return { ok: true, match, mechs };
}

/**
 * Client: the match of a validated start payload (readStartPayload), resolved exactly as the host did
 * (same roster order, spawns and difficulty). Returns the match or null when it does not fit the payload.
 */
export function matchFromStart(balance, start) {
  if (!balance.modes?.[start.mode]) return null;
  const match = resolveMatch(balance, start.mode, { ...matchOptions(start.mechs.map((m) => m.slot), start.difficulty),
    arena: start.arena });
  return match.teamMatch && match.mechs.length === start.mechs.length && match.arena === start.arena ? match : null;
}

/** FNV-1a fingerprint of the game data the match depends on (hex) */
export function dataFingerprint(balance, arenaData) {
  let h = 0x811c9dc5;
  const s = JSON.stringify(balance) + '|' + JSON.stringify(arenaData);
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(16).padStart(8, '0');
}

/**
 * The 'start' message of the host. seed: string or uint32; plan from planMatch.
 * { v, app, round, seed, mode, arena, difficulty, sizes, mechs: [{ mech, slot, peerId, name }], dataHash, hostId }
 */
export function startPayload({ seed, round = 1, lobby, plan, dataHash, hostId }) {
  return {
    v: NET_QUANT.version,
    app: NET.p2p.appId,
    round,
    seed: String(seed),
    mode: plan.match.mode,
    arena: plan.match.arena,
    difficulty: plan.match.difficulty,
    sizes: [lobby.sizes[0], lobby.sizes[1]],
    mechs: plan.mechs.map((m) => ({ mech: m.mech, slot: m.slot, peerId: m.peerId, name: m.name })),
    dataHash,
    hostId,
  };
}

/**
 * Client: validates a received 'start' message. Returns the cleaned payload or null (garbage / other version).
 * The client then loads balance + arena, checks dataFingerprint === payload.dataHash and resolves the match with
 * matchFromStart(balance, payload) (the same roster as the host's planMatch).
 */
export function readStartPayload(p) {
  if (!plainObject(p)) return null;
  if (p.v !== NET_QUANT.version || p.app !== NET.p2p.appId) return null;
  const mode = cleanId(p.mode);
  const arena = cleanId(p.arena);
  const difficulty = p.difficulty === null ? null : cleanId(p.difficulty);
  const hostId = cleanPeerId(p.hostId);
  if (!mode || !arena || (p.difficulty !== null && !difficulty) || !hostId) return null;
  if (typeof p.seed !== 'string' || !p.seed || p.seed.length > NET_LIMITS.maxSeedLength) return null;
  if (typeof p.dataHash !== 'string' || !/^[0-9a-f]{8}$/.test(p.dataHash)) return null;
  if (!Array.isArray(p.sizes) || p.sizes.length !== 2) return null;
  const sizes = [cleanInt(p.sizes[0], 1, NET_LOBBY.maxTeamSize, 0), cleanInt(p.sizes[1], 1, NET_LOBBY.maxTeamSize, 0)];
  if (!sizes[0] || !sizes[1]) return null;
  if (!Array.isArray(p.mechs) || p.mechs.length !== sizes[0] + sizes[1]) return null;
  const mechs = [];
  const seen = new Set();
  for (let i = 0; i < p.mechs.length; i++) {
    const m = p.mechs[i];
    if (!plainObject(m) || m.mech !== i) return null;
    const slot = cleanInt(m.slot, 1, NET_LOBBY.slots, 0);
    if (!slot || seen.has(slot) || !slotActive(slot, sizes)) return null;
    seen.add(slot);
    const peerId = m.peerId === null ? null : cleanPeerId(m.peerId);
    if (m.peerId !== null && !peerId) return null;
    mechs.push({ mech: i, slot, team: slotTeam(slot), peerId, name: cleanName(m.name), bot: !peerId });
  }
  return {
    v: p.v, round: cleanInt(p.round, 0, 255, 1), seed: p.seed, mode, arena, difficulty, sizes, mechs,
    dataHash: p.dataHash, hostId,
  };
}
