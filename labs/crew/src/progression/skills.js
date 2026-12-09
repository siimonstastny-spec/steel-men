// STEEL MEN: Crew - pilot skills (block C16): points from levels (C15: level - 1) spent on small bonuses, flat list in three
// branches (data ready for a tree: requires). Pure and deterministic: no I/O, no DOM, no storage, no random / time. `data` is the
// cleaned data/progression.json (cleanProgression: data.skills, data.respecCost, data.levels); a pilot's skills are the profile's
// { <id>: rank } (src/core/Profile.js stores and form-cleans them, this module checks them against the data and the level).
//
//   const { skills } = validateSkills(data, level, pilot.skills);   // unknown ids gone, ranks <= maxRank, requires met, sum <= level - 1
//   pilotMods(data, skills)          // -> { damage: 1.025, walkSpeed: 1.01 } (only multipliers != 1; missing = 1) -> balance patch
//   freePoints(data, level, skills)  // points left to spend
//   addPoint(data, level, skills, 'damage')          // -> { ok, skills, code }   (nothing saved: the caller stores `skills`)
//   respec(data, { skills, credits })                // -> { ok, skills: {}, credits, cost, code }   (data.respecCost)
//   skillsByBranch(data)             // -> { power: [skill], defense: [...], speed: [...] } (UI columns)
//   skillPercent(skill, rank)        // -> 2.5 (bonus in % of `rank` points, for the UI)
//   pilotSkillState(data, pilot)     // -> { level, skills, mods } of a profile pilot (arena, lobby)
import { levelFromXp, pointsForLevel } from './progression.js';
import { SKILL_BRANCHES, SKILL_ERROR } from './skillData.js';
import { SKILL_FORMAT } from '../config.js';   // rounding of multipliers / shown percent (shared with PilotFormat.js)

export { SKILL_BRANCHES, SKILL_ERROR, SKILL_LIMITS, cleanSkillData } from './skillData.js';

const MOD_SCALE = SKILL_FORMAT.modScale;                     // multipliers rounded to 6 decimals: same JSON everywhere
const PERCENT = SKILL_FORMAT.percent;
const PERCENT_SCALE = 10 ** SKILL_FORMAT.percentDecimals;   // skillPercent: SKILL_FORMAT.percentDecimals decimals
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const own = (o, k) => isObj(o) && Object.hasOwn(o, k);
const skillList = (data) => (Array.isArray(data?.skills) ? data.skills : []);

/** A level made valid for the data: integer 1..maxLevel (garbage = 1) */
const cleanLevel = (data, level) => (Number.isInteger(level)
  ? Math.min(Math.max(level, 1), data?.levels?.maxLevel ?? 1) : 1);

/** Rank of a skill in a { id: rank } map: integer 0..maxRank (garbage = 0) */
function rankOf(skills, def) {
  const v = own(skills, def.id) ? skills[def.id] : 0;
  return Number.isFinite(v) && v > 0 ? Math.min(Math.floor(v), def.maxRank) : 0;
}

/** Drops skills whose requires have no point, until nothing changes (returns the same object) */
function dropUnmet(defs, out) {
  let changed = true;
  while (changed) {
    changed = false;
    for (const def of defs) {
      if (out[def.id] > 0 && def.requires.some((r) => !(out[r] > 0))) { delete out[def.id]; changed = true; }
    }
  }
  return out;
}

/**
 * A pilot's skills checked against the data and its level: unknown ids dropped, ranks cut to maxRank, skills whose requires are
 * not met dropped, the sum cut to pointsForLevel(level) (in data order: earlier skills keep their points). Never throws.
 * @returns {{ skills: object, spent: number, points: number, free: number, changed: boolean }}
 *   skills = a new { id: rank } (only ranks > 0), changed = the input held anything that was dropped / cut
 */
export function validateSkills(data, level, skills) {
  const defs = skillList(data);
  const points = pointsForLevel(cleanLevel(data, level));
  const out = {};
  for (const def of defs) {
    const r = rankOf(skills, def);
    if (r > 0) out[def.id] = r;
  }
  dropUnmet(defs, out);
  let left = points;
  for (const def of defs) {
    if (!(out[def.id] > 0)) continue;
    const r = Math.min(out[def.id], left);
    left -= r;
    if (r > 0) out[def.id] = r; else delete out[def.id];
  }
  dropUnmet(defs, out);
  let spent = 0;
  for (const id of Object.keys(out)) spent += out[id];
  let inputCount = 0;
  let same = true;
  if (isObj(skills)) {
    for (const [id, v] of Object.entries(skills)) {
      if (v === 0) continue;   // a stored 0 is no point
      inputCount++;
      if (out[id] !== v) same = false;
    }
  }
  return { skills: out, spent, points, free: points - spent, changed: !same || inputCount !== Object.keys(out).length };
}

/** Points left to spend (validated skills) */
export const freePoints = (data, level, skills) => validateSkills(data, level, skills).free;

/**
 * Simulation multipliers of (validated) skills: { <mod>: 1 + sum of rank x perRank } per effect.mod, rounded to 6 decimals, only
 * the ones != 1 (missing = 1). Unknown ids are ignored, ranks cut to maxRank - the level is NOT checked here (validateSkills first).
 */
export function pilotMods(data, skills) {
  const sum = {};
  for (const def of skillList(data)) {
    const r = rankOf(skills, def);
    if (r > 0) sum[def.effect.mod] = (sum[def.effect.mod] ?? 0) + r * def.effect.perRank;
  }
  const out = {};
  for (const mod of Object.keys(sum).sort()) {
    const v = Math.round((1 + sum[mod]) * MOD_SCALE) / MOD_SCALE;
    if (v !== 1) out[mod] = v;
  }
  return out;
}

/**
 * One point into a skill (nothing saved). The skills are validated first (level, data), so the result is always valid.
 * @returns {{ ok: boolean, skills: object, code: string|null }}  refused: skills = the validated input, code = SKILL_ERROR.*
 */
export function addPoint(data, level, skills, id) {
  const v = validateSkills(data, level, skills);
  const def = skillList(data).find((s) => s.id === id);
  const refuse = (code) => ({ ok: false, skills: v.skills, code });
  if (!def) return refuse(SKILL_ERROR.UNKNOWN);
  const rank = v.skills[id] ?? 0;
  if (rank >= def.maxRank) return refuse(SKILL_ERROR.MAX_RANK);
  if (v.free <= 0) return refuse(SKILL_ERROR.POINTS);
  if (def.requires.some((r) => !(v.skills[r] > 0))) return refuse(SKILL_ERROR.REQUIRES);
  return { ok: true, skills: { ...v.skills, [id]: rank + 1 }, code: null };
}

/** Points spent in skills of the data (unknown ids / garbage ignored; the level is not checked) */
export function spentPoints(data, skills) {
  let n = 0;
  for (const def of skillList(data)) n += rankOf(skills, def);
  return n;
}

/**
 * Reset of every spent point for data.respecCost credits (nothing saved: the caller stores skills + credits together).
 * Refused when no point is spent (EMPTY) or the credits do not cover the cost (CREDITS).
 * @returns {{ ok: boolean, skills: object, credits: number, cost: number, code: string|null }}
 */
export function respec(data, { skills = null, credits = 0 } = {}) {
  const cost = Number.isFinite(data?.respecCost) ? data.respecCost : 0;
  const have = Number.isFinite(credits) ? credits : 0;
  const refuse = (code) => ({ ok: false, skills: isObj(skills) ? { ...skills } : {}, credits: have, cost, code });
  if (spentPoints(data, skills) === 0) return refuse(SKILL_ERROR.EMPTY);
  if (have < cost) return refuse(SKILL_ERROR.CREDITS);
  return { ok: true, skills: {}, credits: have - cost, cost, code: null };
}

/** Skills per branch in data order: { power: [skill], defense: [...], speed: [...] } (every branch present) */
export function skillsByBranch(data) {
  const out = {};
  for (const b of SKILL_BRANCHES) out[b] = [];
  for (const def of skillList(data)) out[def.branch]?.push(def);
  return out;
}

/** Bonus of `rank` points of a skill in percent, one decimal (5 points x 0.005 -> 2.5) */
export const skillPercent = (def, rank) => Math.round(rank * def.effect.perRank * PERCENT * PERCENT_SCALE) / PERCENT_SCALE;

/**
 * Everything the match needs of a profile pilot ({ name, xp, skills }): its level (from XP), the validated skills and their
 * multipliers. null pilot / data = level 1, no skills, no multipliers.
 * @returns {{ level: number, skills: object, mods: object }}
 */
export function pilotSkillState(data, pilot) {
  if (!data || !pilot) return { level: 1, skills: {}, mods: {} };
  const level = levelFromXp(data, pilot.xp).level;
  const { skills } = validateSkills(data, level, pilot.skills);
  return { level, skills, mods: pilotMods(data, skills) };
}
