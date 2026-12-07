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

//
// Workshop loadouts (block C7c): every player brings its active loadout (lobby presence). At start the host checks
// each one (shape + validateLoadout with its own catalog; ownership cannot be checked over the network) and puts
// the accepted ones into the start payload (mechs[i].loadout, null = the mode's default mech; bots always null).
// Every peer then builds the same balance patch from the payload with its own catalog (loadoutBalance: mech id of
// mech i = NET_LOADOUT.mechIdPrefix + i) and the data fingerprint is taken over the PATCHED balance, so a peer whose
// catalog builds a different mech fails the fingerprint check instead of simulating something else.
//
// Free for all and bots (block C20): the lobby state carries `format` ('teams' | 'ffa' = the mode's format, see
// modeLimits), `players` (free for all: slots 1..players are active, no teams) and `bots` (false = free active slots
// stay empty: only the humans play, min. 2 in a free for all, min. 1 per team). In a free for all mech i is team i and
// starts at arena.ffaSpawns[i] (mech order, so few players get the best-separated first pairs). Missing format / bots
// = teams with bots (older callers).

import { resolveMatch, modeLimits, MATCH_FORMAT, MATCH_TEAMS, FFA_MIN_MECHS } from '../sim/match.js';
import { NET_LOBBY, NET_QUANT, NET_LIMITS, NET, NET_LOADOUT } from '../config/net.js';
import { LOADOUT_SLOTS } from '../config/loadout.js';
import { validateLoadout } from '../loadout/loadout.js';
import { buildBalancePatch, mergeBalancePatch } from '../loadout/convert.js';
import { cleanId, cleanInt, cleanName, cleanPeerId, plainObject } from './security.js';
import { cleanCosmeticsShape } from '../cosmetics/shape.js';   // [C18] cosmetics travel with the loadout (looks only)
import { repairCosmetics } from '../cosmetics/loadout.js';

const LOADOUT_ID_RE = /^[A-Za-z0-9_.-]+$/;
const loadoutId = (v) => (typeof v === 'string' && v.length > 0 && v.length <= NET_LOADOUT.maxIdLength
  && LOADOUT_ID_RE.test(v) ? v : null);

/** Loadout from the network (presence / start payload): { faction, legs, torso, armL, armR, cosmetics? } of clean ids, or null.
 *  [C18] cosmetics { slot: id } (looks only) are kept in form: valid ids, at most one item per slot; garbage cosmetics are dropped
 *  without refusing the loadout. Unknown items are dropped against the cosmetics catalog (netCosmetics); ownership is not checked
 *  over the network (P2P, looks only). The balance patch never reads them, so the data fingerprint does not change. */
export function cleanNetLoadout(v) {
  if (!plainObject(v)) return null;
  const out = { faction: loadoutId(v.faction) };
  if (!out.faction) return null;
  for (const slot of LOADOUT_SLOTS) {
    const id = loadoutId(v[slot]);
    if (!id) return null;
    out[slot] = id;
  }
  const cosmetics = cleanCosmeticsShape(v.cosmetics);
  if (cosmetics) out.cosmetics = cosmetics;
  return out;
}

/** Balance mech id of the loadout of mech i */
export const netMechId = (i) => `${NET_LOADOUT.mechIdPrefix}${i}`;

/**
 * [C18] Who wears what in a network match: { <balance mech id>: { slot: id } } from a validated start payload (every peer, the
 * host included). Only mechs whose loadout was accepted (they run as netMechId(i)); bots wear nothing. With `cosmeticCatalog`
 * items that are unknown, of another slot or of another faction are dropped. Pure: hand the result to setMatchCosmetics
 * (src/cosmetics/matchCosmetics.js) right before the arena starts.
 */
export function netCosmetics(start, cosmeticCatalog = null) {
  const out = {};
  for (const [i, m] of (start?.mechs ?? []).entries()) {
    const l = m?.loadout;
    if (!l?.cosmetics) continue;
    const c = cosmeticCatalog ? repairCosmetics(cosmeticCatalog, l.cosmetics, { faction: l.faction }).cosmetics : cleanCosmeticsShape(l.cosmetics);
    if (c) out[netMechId(i)] = c;
  }
  return out;
}

/**
 * A loadout as the match uses it: clean shape + valid in the catalog, else null (= the mode's default mech). Own keys
 * only: an id like 'constructor' / '__proto__' must not reach the catalog's plain objects (it would pass validation
 * and crash the conversion).
 */
export function acceptLoadout(catalog, raw) {
  const l = cleanNetLoadout(raw);
  if (!l || !catalog || !Object.hasOwn(catalog.factions, l.faction)) return null;
  for (const slot of LOADOUT_SLOTS) if (!Object.hasOwn(catalog.parts, l[slot])) return null;
  return validateLoadout(catalog, l).ok ? l : null;
}

/**
 * Balance of a network match: the base balance + the mechs of the loadouts (loadouts[i] = loadout of mech i or null).
 * Same base balance + catalog + loadouts = the same result on every peer.
 * @returns {{ balance: object, mechIds: (string|null)[] }}  mechIds[i] = balance mech id of mech i, null = default
 */
export function loadoutBalance(balance, catalog, loadouts) {
  const entries = [];
  if (catalog) {
    for (let i = 0; i < loadouts.length; i++) {
      const l = acceptLoadout(catalog, loadouts[i]);
      if (l) entries.push({ id: netMechId(i), loadout: l });
    }
  }
  if (entries.length === 0) return { balance, mechIds: loadouts.map(() => null) };
  const { patch } = buildBalancePatch(catalog, entries);
  return {
    balance: mergeBalancePatch(balance, patch),
    mechIds: loadouts.map((_, i) => (patch.mechs[netMechId(i)] ? netMechId(i) : null)),
  };
}

/** Team of a slot (0 = A, 1 = B) */
export const slotTeam = (slot) => (slot <= NET_LOBBY.teamSlots ? 0 : 1);

/** Index of a slot within its team (0-based) */
export const slotInTeam = (slot) => (slot - 1) % NET_LOBBY.teamSlots;

/** Is the slot active for the team sizes? */
export const slotActive = (slot, sizes) => slotInTeam(slot) < sizes[slotTeam(slot)];

/** [C20] Is the lobby state / start payload a free for all? */
export const isFfa = (st) => st?.format === MATCH_FORMAT.FFA;

/** [C20] Do free active slots become bots? (missing = yes) */
export const fillsBots = (st) => st?.bots !== false;

/** [C20] Is the slot active in the lobby state / start payload (teams: sizes per team; free for all: 1..players) */
export const lobbySlotActive = (st, slot) => (isFfa(st) ? slot >= 1 && slot <= st.players : slotActive(slot, st.sizes));

/** [C20] Number of active slots (teams: a + b; free for all: players) */
export const lobbyActiveCount = (st) => (isFfa(st) ? st.players : st.sizes[0] + st.sizes[1]);

/** [C20] Valid match format id or null */
export const cleanFormat = (v) => (v === MATCH_FORMAT.TEAMS || v === MATCH_FORMAT.FFA ? v : null);

/** Why a lobby setup cannot start (i18n keys) */
export const SETUP_ERROR = Object.freeze({
  teamSize: 'net.error.teamSizeTooBig',     // more than the mode / arena allow
  mode: 'net.error.mode',
  noPlayers: 'net.error.noPlayers',
  players: 'net.error.players',             // [C20] free for all: player count outside the mode's / arena's range
  needPlayers: 'net.error.needPlayers',     // [C20] bots off: fewer humans than the mode's minimum (2)
  teamEmpty: 'net.error.teamEmpty',         // [C20] bots off: a team without a human
});

/** [C20] Player range of a free-for-all mode: { min, max } (mode minMechs / maxMechs, arena ffaSpawns, lobby slots),
 *  null = not a free-for-all mode */
export function ffaPlayerRange(balance, mode, arenaData) {
  const lim = modeLimits(balance, mode);
  if (!lim?.ffa) return null;
  const spawns = Array.isArray(arenaData?.ffaSpawns) ? arenaData.ffaSpawns.length : 0;
  return { min: lim.minMechs, max: Math.min(lim.maxMechs, spawns, NET_LOBBY.slots) };
}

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
function slotOrder(lobby, hostSlot) {
  const order = [];
  const bots = fillsBots(lobby);
  const use = (slot) => lobbySlotActive(lobby, slot) && (bots || !!lobby.slots[slot - 1]?.peerId);   // [C20] bots off
  if (hostSlot && use(hostSlot)) order.push(hostSlot);
  for (let slot = 1; slot <= NET_LOBBY.slots; slot++) {
    if (slot !== hostSlot && use(slot)) order.push(slot);
  }
  return order;
}

/**
 * resolveMatch options of a network match: the team roster from the slots in simulation order
 * (mechs: [{ team, spawn, ai: true, mech? }]; mechIds[i] = balance mech of mech i (loadoutBalance), missing / null =
 * the mode's default per team) + the AI difficulty. [C20] ffa: mech i = team i, spawn i.
 */
export function matchOptions(slots, difficulty, mechIds = null, ffa = false) {
  return {
    difficulty,
    mechs: slots.map((slot, i) => {
      const e = ffa ? { team: i, spawn: i, ai: true } : { team: slotTeam(slot), spawn: slotInTeam(slot), ai: true };
      if (typeof mechIds?.[i] === 'string') e.mech = mechIds[i];
      return e;
    }),
  };
}

/**
 * Plans the match from the lobby state.
 * @param {object} balance    parsed data/balance.json
 * @param {object} arenaData  parsed data/arenas/<id>.json of the mode's arena
 * @param {object} lobby      { mode, difficulty, sizes: [a, b], format?, players?, bots?, slots: [{ slot, peerId|null, name }] (8) }
 * @param {string} hostId     the host's peer id (its slot is mech 0)
 * @param {object} [loadouts] { catalog, loadoutOf: (peerId) => raw loadout | null } (block C7c; none = default mechs)
 * @returns {{ ok: true, match, balance, mechs: [{ mech, slot, team, peerId|null, name, bot, host, loadout|null }] }
 *   | { ok: false, error }}  balance = the base balance + the accepted loadouts (the match runs on it)
 */
export function planMatch(balance, arenaData, lobby, hostId, { catalog = null, loadoutOf = null } = {}) {
  if (!NET_LOBBY.netModes.includes(lobby.mode) || !balance.modes?.[lobby.mode]) return { ok: false, error: SETUP_ERROR.mode };
  const ffa = isFfa(lobby);
  const lim = modeLimits(balance, lobby.mode);
  if (!lim || lim.ffa !== ffa) return { ok: false, error: SETUP_ERROR.mode };   // [C20] format must be the mode's
  if (ffa) {
    const range = ffaPlayerRange(balance, lobby.mode, arenaData);
    if (!Number.isInteger(lobby.players) || lobby.players < range.min || lobby.players > range.max) {
      return { ok: false, error: SETUP_ERROR.players };
    }
  } else {
    const [a, b] = lobby.sizes;
    const max = maxTeamSize(balance, lobby.mode, arenaData);
    if (a < 1 || b < 1 || a > max || b > max) return { ok: false, error: SETUP_ERROR.teamSize };
  }
  const hostSlot = lobby.slots.find((s) => s.peerId && s.peerId === hostId)?.slot ?? 0;
  const order = slotOrder(lobby, hostSlot);
  const peerOf = (slot) => lobby.slots[slot - 1]?.peerId ?? null;
  if (!order.some(peerOf)) return { ok: false, error: SETUP_ERROR.noPlayers };
  if (!fillsBots(lobby)) {   // [C20] only the humans play
    if (ffa && order.length < Math.max(FFA_MIN_MECHS, lim.minMechs)) return { ok: false, error: SETUP_ERROR.needPlayers };
    if (!ffa && (!order.some((s) => slotTeam(s) === 0) || !order.some((s) => slotTeam(s) === 1))) {
      return { ok: false, error: SETUP_ERROR.teamEmpty };
    }
  }
  const raw = order.map((slot) => (peerOf(slot) && loadoutOf ? acceptLoadout(catalog, loadoutOf(peerOf(slot))) : null));
  const lb = loadoutBalance(balance, catalog, raw);
  const match = resolveMatch(lb.balance, lobby.mode, matchOptions(order, lobby.difficulty, lb.mechIds, ffa));
  if (!match.teamMatch || match.ffa !== ffa || match.mechs.length !== order.length) {
    return { ok: false, error: ffa ? SETUP_ERROR.players : SETUP_ERROR.teamSize };
  }
  const mechs = order.map((slot, mech) => {
    const s = lobby.slots[slot - 1];
    const peerId = s?.peerId ?? null;
    return { mech, slot, team: ffa ? mech : slotTeam(slot), peerId, name: peerId ? s.name : '', bot: !peerId,
      host: peerId === hostId, loadout: lb.mechIds[mech] ? raw[mech] : null };
  });
  return { ok: true, match, balance: lb.balance, mechs };
}

/**
 * Every peer: the balance of a validated start payload = the base balance + the payload's loadouts built with the
 * peer's own catalog (compare dataFingerprint(result, arenaData) with start.dataHash, then matchFromStart on it).
 */
export const startBalance = (balance, catalog, start) => loadoutBalance(balance, catalog, start.mechs.map((m) => m.loadout)).balance;

/**
 * Client: the match of a validated start payload (readStartPayload), resolved exactly as the host did (same roster
 * order, spawns, difficulty and loadout mechs). `balance` = startBalance(...). Returns the match or null when it
 * does not fit the payload.
 */
export function matchFromStart(balance, start) {
  if (!balance.modes?.[start.mode]) return null;
  const mechIds = start.mechs.map((m, i) => (m.loadout && balance.mechs?.[netMechId(i)] ? netMechId(i) : null));
  const ffa = isFfa(start);
  const match = resolveMatch(balance, start.mode, { ...matchOptions(start.mechs.map((m) => m.slot), start.difficulty, mechIds, ffa),
    arena: start.arena });
  return match.teamMatch && match.ffa === ffa && match.mechs.length === start.mechs.length && match.arena === start.arena
    ? match : null;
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
 * { v, app, round, seed, mode, arena, difficulty, sizes, format, players, bots, mechs: [{ mech, slot, peerId, name, loadout }],
 *   dataHash, hostId }  (format / players / bots: block C20; players = active slots: teams a + b, free for all 1..players)
 * dataHash = dataFingerprint(plan.balance, arenaData) (the patched balance)
 */
export function startPayload({ seed, round = 1, lobby, plan, dataHash, hostId }) {
  const ffa = plan.match.ffa === true;
  return {
    v: NET_QUANT.version,
    app: NET.p2p.appId,
    round,
    seed: String(seed),
    mode: plan.match.mode,
    arena: plan.match.arena,
    difficulty: plan.match.difficulty,
    sizes: [lobby.sizes[0], lobby.sizes[1]],
    format: ffa ? MATCH_FORMAT.FFA : MATCH_FORMAT.TEAMS,
    players: ffa ? lobby.players : lobby.sizes[0] + lobby.sizes[1],
    bots: fillsBots(lobby),
    mechs: plan.mechs.map((m) => ({ mech: m.mech, slot: m.slot, peerId: m.peerId, name: m.name, loadout: m.loadout ?? null })),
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
  // [C20] format, players (= active slots), bots
  const format = cleanFormat(p.format);
  if (!format || typeof p.bots !== 'boolean') return null;
  const ffa = format === MATCH_FORMAT.FFA;
  const players = ffa ? cleanInt(p.players, FFA_MIN_MECHS, NET_LOBBY.slots, 0) : sizes[0] + sizes[1];
  if (!players || p.players !== players) return null;
  const shape = { format, players, sizes };
  const minMechs = ffa ? FFA_MIN_MECHS : MATCH_TEAMS;   // bots off: at least 2 / one per team (matchFromStart checks teams)
  if (!Array.isArray(p.mechs) || p.mechs.length > players || (p.bots ? p.mechs.length !== players : p.mechs.length < minMechs)) {
    return null;
  }
  const mechs = [];
  const seen = new Set();
  for (let i = 0; i < p.mechs.length; i++) {
    const m = p.mechs[i];
    if (!plainObject(m) || m.mech !== i) return null;
    const slot = cleanInt(m.slot, 1, NET_LOBBY.slots, 0);
    if (!slot || seen.has(slot) || !lobbySlotActive(shape, slot)) return null;
    seen.add(slot);
    const peerId = m.peerId === null ? null : cleanPeerId(m.peerId);
    if (m.peerId !== null && !peerId) return null;
    if (!p.bots && !peerId) return null;   // bots off: every mech starts as a human
    const loadout = m.loadout == null ? null : cleanNetLoadout(m.loadout);
    if ((m.loadout != null && !loadout) || (loadout && !peerId)) return null;   // garbage / a bot with a loadout
    mechs.push({ mech: i, slot, team: ffa ? i : slotTeam(slot), peerId, name: cleanName(m.name), bot: !peerId, loadout });
  }
  return {
    v: p.v, round: cleanInt(p.round, 0, NET_LOBBY.maxRound, 1), seed: p.seed, mode, arena, difficulty, sizes,
    format, players, bots: p.bots, mechs, dataHash: p.dataHash, hostId,
  };
}
