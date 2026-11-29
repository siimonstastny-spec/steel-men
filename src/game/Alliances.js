// Steel Men – alliances of the running match (docs/notes/n5-contract.md, docs/notes/n5a-sim.md).
//
// Seat = team index (unit.team). alliances[team] = alliance id (any integer); teams with the same id are allies:
// they never shoot each other (Combat.areEnemies), share the fog of war (FogOfWar) and win together (Match).
// Economy, research, production and unit control stay per team.
// The table is part of the simulation: set it once at match start from the game settings (identical on every
// client), before any unit is added. Default (nothing set) = every team on its own, like before alliances existed.
//   setAlliances(arr)                   arr[team] = alliance id; invalid / missing = everybody alone
//   normalizeAlliances(count, arr)      valid table of length count (everybody alone when arr does not fit)
//   allianceOf(team)                    alliance id, or null for a team outside the table
//   areAllies(a, b)                     team numbers; a team is always allied with itself
//   teamsOfAlliance(id)                 member teams, ascending
//   alliesOf(team)                      other members of the team's alliance, ascending
//   allianceLeader(team)                lowest team of the team's alliance (the team itself outside the table)
//   allianceIds()                       distinct ids in seat order (order of first appearance)
//   startOrder(count, alliances, map)   start position index for each seat
//   clampPlayerCount(value)             settings.playerCount -> PLAYERS.min..MAX_PLAYERS (missing = PLAYERS.default)
// [K1] Scenario relations (campaign missions only; docs/notes/k1b-tech.md). Without a scenario (null) everything is
// exactly as above: areHostile = !areAllies. With a scenario a symmetric team × team table holds 'allied' / 'hostile' /
// 'neutral' (default from the alliances, exceptions from the mission and the action `relation`). It decides only
// hostility (Combat.areEnemies → targeting, attack orders); fog, victory, research network stay on areAllies.
//   setRelations(list | null)           [[a, b, 'neutral'|'hostile'|'allied'], …] team pairs; null = no scenario
//   setRelation(a, b, rel)              one pair (both directions)
//   relation(a, b)                      'allied' | 'hostile' | 'neutral'
//   areHostile(a, b)                    Combat.areEnemies – hot path
//   hashRelations(mix)                  scenario state hash
//   [K3a] areNeutral(a, b)              both in the table and 'neutral' (Combat collateral hook) – false without a scenario
//   [K3a] relationsVersion()            grows with every change of the table (flip detection, docs/notes/k3a-forces.md)
import { MAX_PLAYERS, PLAYERS } from '../config.js';

let table = [];    // team -> alliance id
let leaders = [];  // team -> lowest team with the same alliance id

const REL_ALLIED = 1;
const REL_HOSTILE = 2;
const REL_NEUTRAL = 3;
const REL_CODE = { allied: REL_ALLIED, hostile: REL_HOSTILE, neutral: REL_NEUTRAL };
const REL_NAME = ['', 'allied', 'hostile', 'neutral'];
let relSize = 0;      // teams covered by relCodes
let relCodes = null;  // Uint8Array relSize × relSize (a * relSize + b), null = no scenario
let relVersion = 0;   // [K3a] change counter (not simulation state: derived, never hashed)

/** [K3a] Grows with every setRelations / setRelation call – a scenario compares it to react to a relation flip */
export const relationsVersion = () => relVersion;

/** Everybody alone: [0, 1, …, count - 1] */
const everybodyAlone = (count) => Array.from({ length: count }, (_, team) => team);

/**
 * A valid alliance table for `count` seats: arr when it has an integer for every seat, else everybody alone.
 * @param {number} count
 * @param {number[]} [arr]
 * @returns {number[]}
 */
export function normalizeAlliances(count, arr) {
  if (!Array.isArray(arr) || arr.length < count) return everybodyAlone(count);
  const out = arr.slice(0, count);
  return out.every((id) => Number.isInteger(id)) ? out : everybodyAlone(count);
}

/**
 * Sets the alliances of the match (call at match start, before any unit is added).
 * @param {number[]} [arr]  arr[team] = alliance id; missing / invalid = everybody alone
 */
export function setAlliances(arr) {
  table = Array.isArray(arr) && arr.every((id) => Number.isInteger(id)) ? [...arr] : [];
  leaders = table.map((id) => table.indexOf(id));
  setRelations(null); // [K1] a new match starts without scenario relations (the Scenario sets them afterwards)
}

// ---------- [K1] scenario relations ----------

const inRelations = (t) => Number.isInteger(t) && t >= 0 && t < relSize;

/**
 * Scenario relations: null = none (areHostile = !areAllies, MP unchanged). A list builds the table from the current
 * alliances (same alliance = allied, else hostile) and applies the pairs in list order (a later pair wins).
 * Call after setAlliances (the Scenario constructor does).
 * @param {Array<[number, number, string]>|null} list
 */
export function setRelations(list) {
  relVersion++;
  if (!Array.isArray(list)) { relCodes = null; relSize = 0; return; }
  let n = table.length;
  for (const r of list) {
    if (Array.isArray(r) && Number.isInteger(r[0]) && Number.isInteger(r[1]) && r[0] >= 0 && r[1] >= 0) n = Math.max(n, r[0] + 1, r[1] + 1);
  }
  relSize = n;
  relCodes = new Uint8Array(n * n);
  for (let a = 0; a < n; a++) for (let b = 0; b < n; b++) relCodes[a * n + b] = areAllies(a, b) ? REL_ALLIED : REL_HOSTILE;
  for (const r of list) if (Array.isArray(r)) setRelation(r[0], r[1], r[2]);
}

/** One pair, both directions ('allied' | 'hostile' | 'neutral'); a team with itself stays allied. Without relations
 *  (no scenario) the table is created first from the alliances. Unknown relation / team = ignored. */
export function setRelation(a, b, rel) {
  const code = REL_CODE[rel];
  if (!code || a === b || !Number.isInteger(a) || !Number.isInteger(b) || a < 0 || b < 0) return;
  if (relCodes === null || a >= relSize || b >= relSize) {
    const pairs = [];
    if (relCodes !== null) for (let x = 0; x < relSize; x++) for (let y = 0; y < relSize; y++) pairs.push([x, y, REL_NAME[relCodes[x * relSize + y]]]);
    pairs.push([Math.max(a, b), Math.max(a, b), 'allied']); // only widens the table
    setRelations(pairs);
  }
  relCodes[a * relSize + b] = code;
  relCodes[b * relSize + a] = code;
  relVersion++;
}

/** [K3a] Neutral pair of the scenario table (no scenario / outside the table = false). Hot path: Combat collateral. */
export function areNeutral(a, b) {
  if (relCodes === null || a === b || !(a >= 0 && a < relSize && b >= 0 && b < relSize)) return false;
  return relCodes[a * relSize + b] === REL_NEUTRAL;
}

/** 'allied' | 'hostile' | 'neutral' (without scenario relations: from the alliances) */
export function relation(a, b) {
  if (a === b) return 'allied';
  if (relCodes === null || !inRelations(a) || !inRelations(b)) return areAllies(a, b) ? 'allied' : 'hostile';
  return REL_NAME[relCodes[a * relSize + b]];
}

/** Do these teams fight? Hot path (Combat.areEnemies): without scenario relations exactly !areAllies */
export function areHostile(a, b) {
  if (relCodes === null) return !areAllies(a, b);
  if (a === b) return false;
  if (!(a >= 0 && a < relSize && b >= 0 && b < relSize)) return !areAllies(a, b);
  return relCodes[a * relSize + b] === REL_HOSTILE;
}

/** Scenario state hash: table size and every code (nothing without relations) */
export function hashRelations(mix) {
  if (relCodes === null) { mix(0); return; }
  mix(relSize);
  for (let i = 0; i < relCodes.length; i++) mix(relCodes[i]);
}

/** Alliance id of a team, or null when the team is not in the table */
export function allianceOf(team) {
  return Number.isInteger(team) && team >= 0 && team < table.length ? table[team] : null;
}

/** Same team, or both teams in the table with the same alliance id. Hot path (every enemy check) – keep it cheap. */
export function areAllies(a, b) {
  if (a === b) return true;
  const ia = table[a];
  return ia !== undefined && ia === table[b];
}

/** Member teams of an alliance, ascending */
export function teamsOfAlliance(id) {
  const out = [];
  table.forEach((a, team) => { if (a === id) out.push(team); });
  return out;
}

/** The other members of the team's alliance, ascending (empty outside the table) */
export function alliesOf(team) {
  const id = allianceOf(team);
  return id === null ? [] : teamsOfAlliance(id).filter((t) => t !== team);
}

/** Lowest team of the team's alliance – allied teams share everything keyed by it (fog grids) */
export function allianceLeader(team) {
  return leaders[team] ?? team;
}

/** Distinct alliance ids in seat order */
export function allianceIds() {
  return [...new Set(table)];
}

/**
 * Start position index for each seat. Two players on their own: start 0 and the start opposite it (as before
 * alliances). Otherwise the starts are walked around the map centre beginning at start 0; each alliance takes a
 * block of neighbouring starts (allies side by side), and the blocks are spread evenly around the ring (enemies
 * face each other). Members of an alliance are placed in seat order. Deterministic: depends only on the arguments.
 * @param {number} count       number of seats in the match
 * @param {number[]} alliances alliance id per seat (normalizeAlliances)
 * @param {{startPositions: {x:number, z:number}[], opposite: (i:number) => number}} map
 * @returns {number[]} index into map.startPositions for each seat
 */
export function startOrder(count, alliances, map) {
  const starts = map.startPositions;
  const total = starts.length;
  const ids = normalizeAlliances(count, alliances);
  const distinct = [...new Set(ids)];
  if (total === 0) return everybodyAlone(count).map(() => 0);
  if (count > total) return everybodyAlone(count).map((seat) => seat % total); // map too small: starts are reused
  if (count === 2 && distinct.length === 2) return [0, map.opposite(0)];
  const ring = ringFrom(starts, 0);
  const order = new Array(count);
  const blocks = distinct.map((id) => everybodyAlone(count).filter((seat) => ids[seat] === id));
  let next = 0;        // first free ring slot
  let left = count;    // seats not placed yet
  blocks.forEach((seats, j) => {
    const even = Math.round((j * total) / blocks.length);
    const first = Math.min(Math.max(even, next), total - left);
    seats.forEach((seat, k) => { order[seat] = ring[first + k]; });
    next = first + seats.length;
    left -= seats.length;
  });
  return order;
}

/** Start indices sorted by angle around the map centre, rotated so that `first` comes first */
function ringFrom(starts, first) {
  const angle = (p) => Math.atan2(p.x, p.z);
  const sorted = starts.map((p, i) => i).sort((a, b) => angle(starts[a]) - angle(starts[b]) || a - b);
  const at = sorted.indexOf(first);
  return [...sorted.slice(at), ...sorted.slice(0, at)];
}

/**
 * Number of players from the game settings, clamped to PLAYERS.min..MAX_PLAYERS; missing = PLAYERS.default.
 * @param {number} [value]
 */
export function clampPlayerCount(value) {
  if (!Number.isInteger(value)) return PLAYERS.default;
  return Math.min(MAX_PLAYERS, Math.max(PLAYERS.min, value));
}
