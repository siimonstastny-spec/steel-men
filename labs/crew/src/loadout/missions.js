// STEEL MEN: Crew - missions (block C6): data/missions.json cleaned and checked against the part catalog, mission state
// (open / done), evaluation of an arena result (onExit), the reward, and the arena session (mode + options + balance patch).
// Pure and deterministic (no I/O, no DOM): the arena result comes in as data, progress is changed in progress.js.
//
//   const missions = cleanMissions(rawMissions, catalog, loadoutData.rewardDefaults);   // normalised, bad entries dropped
//   const out = normalizeOutcome(arenaResult);          // onExit(result) of the arena, any garbage -> a safe object
//   const reward = computeReward(mission, out, { repeat: record.done });
//   const session = buildSession(catalog, { mission, loadout, setup });   // -> { arenaMode, arenaOptions }
import { LOADOUT_IDS, ROUND_RESULT } from '../config/loadout.js';
import { buildBalancePatch, enemyMechId } from './convert.js';
import { validateLoadout } from './loadout.js';
import { cleanCosmeticsShape } from '../cosmetics/shape.js';     // [C18] cosmetics of the enemies / the player (looks only)
import { repairCosmetics } from '../cosmetics/loadout.js';

const ID_RE = /^[a-z0-9_]+$/i;
const MAX_ENEMIES = 3;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const isNum = (v) => Number.isFinite(v);

const REWARD_KEYS = ['win', 'perPart', 'maxParts', 'perKill', 'timeBonusMax', 'timeBonusPar', 'loseShare', 'repeatShare', 'firstClear', 'entryCost'];

/**
 * Missions of data/missions.json, normalised: unknown / broken entries are dropped (with a message in `problems`), the reward
 * gets the defaults, enemy loadouts are checked against the catalog (an invalid one drops the mission).
 * @returns {{ list: object[], problems: string[] }}
 */
export function cleanMissions(raw, catalog, rewardDefaults = {}) {
  const list = [];
  const problems = [];
  const ids = new Set();
  const modes = ['duel', 'targets'];
  for (const m of Array.isArray(raw?.missions) ? raw.missions : []) {
    const id = m?.id;
    if (typeof id !== 'string' || !ID_RE.test(id) || ids.has(id)) { problems.push(`mission "${id}": bad or repeated id`); continue; }
    if (!modes.includes(m.mode)) { problems.push(`${id}: unknown mode "${m.mode}"`); continue; }
    const enemies = Array.isArray(m.enemies) ? m.enemies.slice(0, MAX_ENEMIES) : [];
    const bad = enemies.findIndex((e) => !validateLoadout(catalog, e).ok);
    if (bad >= 0) { problems.push(`${id}: enemy ${bad} is not a valid loadout`); continue; }
    if (m.mode === 'duel' && enemies.length === 0) { problems.push(`${id}: a duel needs enemies`); continue; }
    const goal = isNum(m.goal?.kills) && m.goal.kills > 0 ? { kills: Math.round(m.goal.kills) } : { win: true };
    const reward = { ...rewardDefaults };
    for (const k of REWARD_KEYS) if (isNum(m.reward?.[k])) reward[k] = m.reward[k];
    ids.add(id);
    list.push({
      id,
      mode: m.mode,
      arena: typeof m.arena === 'string' ? m.arena : m.mode,
      difficulty: typeof m.difficulty === 'string' ? m.difficulty : null,
      goal,
      requires: typeof m.requires === 'string' ? m.requires : null,
      unlockTier: isNum(m.unlockTier) ? Math.round(m.unlockTier) : null,
      reward,
      // [C18] an enemy may wear cosmetics (looks only; checked in form here, against the cosmetics catalog in buildSession)
      enemies: enemies.map((e) => {
        const cosmetics = cleanCosmeticsShape(e.cosmetics);
        return { faction: e.faction, legs: e.legs, torso: e.torso, armL: e.armL, armR: e.armR, ...(cosmetics ? { cosmetics } : {}) };
      }),
    });
  }
  // a `requires` that points nowhere makes the mission open (a typo must not lock the game)
  for (const m of list) if (m.requires && !ids.has(m.requires)) { problems.push(`${m.id}: requires unknown "${m.requires}"`); m.requires = null; }
  return { list, problems };
}

/** Missions with their state: [{ mission, open, done, record }] (record = progress.missions[id] or null) */
export function missionStates(missions, progress) {
  return missions.map((mission) => {
    const record = progress?.missions?.[mission.id] ?? null;
    const open = mission.requires === null || progress?.missions?.[mission.requires]?.done === true;
    return { mission, open, done: record?.done === true, record };
  });
}

// ---------------------------------------------------------------------------------------------------------------- outcome

/**
 * The arena's onExit(result) made safe: { result: ROUND_RESULT, seconds, stats: { kills, partsDestroyed, damageDealt, damageTaken,
 * shots, hits } }. Anything else (no argument: an arena that does not report yet) = a round left without a result, zeros.
 */
export function normalizeOutcome(raw) {
  const o = raw && typeof raw === 'object' ? raw : {};
  const n = (v) => (isNum(v) && v > 0 ? v : 0);
  const s = o.stats && typeof o.stats === 'object' ? o.stats : {};
  const result = o.result === ROUND_RESULT.WIN || o.result === ROUND_RESULT.LOSE ? o.result : ROUND_RESULT.NONE;
  return {
    result,
    seconds: n(o.seconds),
    stats: {
      kills: Math.floor(n(s.kills)), partsDestroyed: Math.floor(n(s.partsDestroyed)), damageDealt: n(s.damageDealt),
      damageTaken: n(s.damageTaken), shots: Math.floor(n(s.shots)), hits: Math.floor(n(s.hits)),
    },
  };
}

/** Did the player reach the mission goal? A lost round never counts */
export function missionSuccess(mission, outcome) {
  if (outcome.result === ROUND_RESULT.LOSE) return false;
  if (mission.goal.kills) return outcome.stats.kills >= mission.goal.kills;
  return outcome.result === ROUND_RESULT.WIN;
}

/**
 * Reward of a finished round (does not change anything). repeat = the mission was completed before.
 * @returns {{ success, entryCost, breakdown: [{ key, credits }], gross, net }}  net = gross - entryCost (paid at the start)
 */
export function computeReward(mission, rawOutcome, { repeat = false } = {}) {
  const outcome = normalizeOutcome(rawOutcome);   // missing numbers = 0 (idempotent for an already normalised outcome)
  const R = mission.reward;
  const success = missionSuccess(mission, outcome);
  const win = success ? R.win : 0;
  const time = success && R.timeBonusPar > 0 ? Math.round(R.timeBonusMax * clamp(1 - outcome.seconds / R.timeBonusPar, 0, 1)) : 0;
  const parts = Math.min(outcome.stats.partsDestroyed, R.maxParts) * R.perPart;
  const kills = outcome.stats.kills * R.perKill;
  let subtotal = win + time + parts + kills;
  if (!success) subtotal = Math.round(subtotal * R.loseShare);
  if (repeat) subtotal = Math.round(subtotal * R.repeatShare);
  const firstClear = success && !repeat ? R.firstClear : 0;
  const gross = Math.max(0, subtotal + firstClear);
  const breakdown = [
    { key: 'win', credits: win }, { key: 'time', credits: time }, { key: 'parts', credits: parts }, { key: 'kills', credits: kills },
  ].filter((r) => r.credits > 0);
  if (!success && subtotal !== win + time + parts + kills) breakdown.push({ key: 'loseShare', credits: subtotal - (win + time + parts + kills) });
  if (repeat && success) breakdown.push({ key: 'repeat', credits: 0 });
  if (firstClear > 0) breakdown.push({ key: 'firstClear', credits: firstClear });
  return { success, entryCost: R.entryCost, breakdown, gross, net: gross - R.entryCost };
}

// ---------------------------------------------------------------------------------------------------------------- session

/**
 * What main.js passes to mountArena: { arenaMode, arenaOptions } (settings.arenaMode / settings.arenaOptions).
 *  - mission: mode, enemies and difficulty of the mission, enemy loadouts from the catalog;
 *  - free play (no mission): the battle setup { mode, enemies, difficulty }, the AI mechs of balance.json.
 * `loadout` = the active loadout (null / invalid: the arena keeps the mode's default mech, no balance patch).
 * The balance patch (arenaOptions.balancePatch) holds the player mech + enemy mechs + their weapons: the arena merges it into the
 * loaded balance BEFORE resolveMatch (mergeBalancePatch in convert.js).
 * [C18] arenaOptions.cosmetics = { <balance mech id>: { slot: id } } of the player and the enemies that wear any (looks only:
 * resolveMatch and the simulation ignore it; the menu hands it to the view, src/cosmetics/matchCosmetics.js). With
 * `cosmetics` (the cosmetics catalog) items that are unknown / of another slot / of another faction are dropped; ownership of
 * the player's items is checked by the workshop when they are put on.
 */
export function buildSession(catalog, { mission = null, loadout = null, setup = null, cosmetics = null } = {}) {
  const entries = [];
  const playerOk = loadout && validateLoadout(catalog, loadout).ok;
  if (playerOk) entries.push({ id: LOADOUT_IDS.playerMech, loadout });
  const options = {};
  let mode;
  if (mission) {
    mode = mission.mode;
    const enemyIds = mission.enemies.map((_, i) => enemyMechId(mission.id, i));
    mission.enemies.forEach((e, i) => entries.push({ id: enemyIds[i], loadout: e }));
    if (mission.mode === 'duel') {
      options.enemies = mission.enemies.length;
      options.enemyMechs = enemyIds;
    }
    if (mission.difficulty) options.difficulty = mission.difficulty;
    options.arena = mission.arena;
    options.missionId = mission.id;
    // [C8] a kill goal ends the round with a win in the simulation (sim/match.js goalKills); targets play has no other end
    if (mission.goal?.kills > 0) options.goal = { kills: mission.goal.kills };
  } else {
    mode = setup?.mode ?? 'duel';
    if (mode === 'duel') { options.enemies = setup?.enemies; options.difficulty = setup?.difficulty; }
  }
  if (playerOk) options.playerMech = LOADOUT_IDS.playerMech;
  const { patch } = buildBalancePatch(catalog, entries);
  if (Object.keys(patch.mechs).length > 0) options.balancePatch = patch;
  // [C18] who wears what (only mechs that are in the patch: their balance id is what the view looks up)
  const worn = {};
  for (const e of entries) {
    if (!patch.mechs[e.id] || !e.loadout?.cosmetics) continue;
    const c = cosmetics ? repairCosmetics(cosmetics, e.loadout.cosmetics, { faction: e.loadout.faction }).cosmetics : cleanCosmeticsShape(e.loadout.cosmetics);
    if (c) worn[e.id] = c;
  }
  if (Object.keys(worn).length > 0) options.cosmetics = worn;
  return { arenaMode: mode, arenaOptions: options };
}
