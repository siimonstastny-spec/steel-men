// Steel Men – [K7] co-op seats (DESIGN 8, docs/notes/k7-sim.md). Pure functions over a validated MissionDef
// (MissionLoader.validateMission(json, data, { coop: true })): the player side A and its partner B (the side with
// `coopOf`, appended at the end of `sides`). Used by the co-op lobby (src/net) and by main.js startGame.
//   coopTeams(def)                        → { a, b } team numbers, or null (not a co-op mission)
//   coopTeamsOfMission(json)              → the same from the raw mission JSON (lobby, no validation needed)
//   applyCoopSeats(settings, def, role)   → settings with localTeam / seats for this client ('host' = A, 'guest' = B)
//   coopNetTeams(def, role)               → { localTeam, remoteTeam, humanTeams: [a, b], aiTeams } for the Lockstep / lobby

export const COOP_ROLES = Object.freeze(['host', 'guest']);

/**
 * Teams of the two human sides of a co-op mission.
 * @param {object} def validated MissionDef with coopActive
 * @returns {{a: number, b: number}|null}
 */
export function coopTeams(def) {
  if (!def?.coopActive || !Array.isArray(def.sides)) return null;
  const sideB = def.sides.find((s) => s?.coopOf);
  const sideA = sideB ? def.sides.find((s) => s?.id === sideB.coopOf) : null;
  if (!sideA || !sideB || !Number.isInteger(sideA.team) || !Number.isInteger(sideB.team) || sideA.team === sideB.team) return null;
  return { a: sideA.team, b: sideB.team };
}

/**
 * Same teams from the raw mission JSON (lobby, before campaign data are loaded) – mirrors MissionLoader.applyCoop:
 * A = first side with role 'player' and controller 'human' (default), B = appended at the end (index = sides.length).
 * @returns {{a: number, b: number}|null}
 */
export function coopTeamsOfMission(json) {
  const sides = Array.isArray(json?.sides) ? json.sides : null;
  if (!sides?.length) return null;
  const a = sides.findIndex((s) => s?.role === 'player' && (s.controller ?? 'human') === 'human');
  return a >= 0 ? { a, b: sides.length } : null;
}

/** Local / remote team of a role ('host' sits at A, 'guest' at B); null for an unknown role or a non-co-op def */
function seatPair(def, role) {
  const t = coopTeams(def);
  if (!t || !COOP_ROLES.includes(role)) return null;
  return role === 'guest' ? { local: t.b, remote: t.a, t } : { local: t.a, remote: t.b, t };
}

/**
 * startGame in multiplayer, right after `settings = { ...settings, ...campaign.settings }` (missionSettings seats the
 * single player at A): this client's human side becomes 'human', the other human side 'remote', every other seat keeps
 * the mission's value ('ai' runs only on the host through settings.isHost, 'script' in the simulation).
 * Returns a new settings object (the input is not changed); unchanged settings when def is not a co-op mission.
 * @param {object} settings merged startGame settings
 * @param {object} def validated MissionDef
 * @param {'host'|'guest'} role
 */
export function applyCoopSeats(settings, def, role) {
  const pair = seatPair(def, role);
  if (!pair) {
    if (def?.coopActive) console.warn(`[K7] applyCoopSeats: no co-op seats (role "${role}")`);
    return settings;
  }
  const base = Array.isArray(settings?.seats) && settings.seats.length === def.sides.length
    ? settings.seats : def.sides.map((s) => s.seat);
  const seats = base.slice();
  seats[pair.local] = 'human';
  seats[pair.remote] = 'remote';
  return { ...settings, seats, localTeam: pair.local };
}

/**
 * Teams for the co-op lockstep / lobby start message: players sit at the mission teams, not at 0 / 1.
 * aiTeams = sides with seat 'ai' (AiPlayer on the host; its commands travel through the lockstep like a player's).
 * @returns {{localTeam: number, remoteTeam: number, humanTeams: number[], aiTeams: number[]}|null}
 */
export function coopNetTeams(def, role) {
  const pair = seatPair(def, role);
  if (!pair) return null;
  return {
    localTeam: pair.local,
    remoteTeam: pair.remote,
    humanTeams: [pair.t.a, pair.t.b],
    aiTeams: def.sides.filter((s) => s.seat === 'ai').map((s) => s.team),
  };
}
