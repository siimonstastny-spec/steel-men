// STEEL MEN: Crew - pilot skill definitions (block C16): constants and the cleaning of data/progression.json `skills` +
// `respecCost` (called by progression.js cleanProgression). Pure: no I/O, no DOM, no random / time. The rules over the
// cleaned data (validation of a pilot's points, multipliers, adding a point, respec) live in skills.js.
//
// skills[] = { id, branch: 'power' | 'defense' | 'speed', maxRank, requires: [skill ids], effect: { mod, perRank } }
//   mod = a simulation multiplier key (src/sim/pilot.js PILOT_MOD_KEYS), perRank = + per point (0.005 = +0.5 %).
//   requires = skills that need at least 1 point first (empty for now; ready for a tree later).
// Constants SKILL_BRANCHES / SKILL_LIMITS / SKILL_FALLBACK / SKILL_ERROR live in src/config/progression.js (via src/config.js);
// re-exported here for the modules that import them from the skills code.
import { PROGRESS_LIMITS, SKILL_BRANCHES, SKILL_ERROR, SKILL_FALLBACK, SKILL_LIMITS } from '../config.js';
import { PILOT_MOD_KEYS } from '../sim/pilot.js';

export { SKILL_BRANCHES, SKILL_ERROR, SKILL_FALLBACK, SKILL_LIMITS };

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function cleanSkill(s, i, seen, problems) {
  const where = `progression: skills[${i}]`;
  if (!isObj(s)) { problems.push(`${where} is not an object`); return null; }
  const id = typeof s.id === 'string' && SKILL_LIMITS.idPattern.test(s.id) ? s.id : null;
  if (!id) { problems.push(`${where}: invalid id`); return null; }
  if (seen.has(id)) { problems.push(`${where}: duplicate id "${id}"`); return null; }
  if (!SKILL_BRANCHES.includes(s.branch)) { problems.push(`${where} "${id}": unknown branch "${s.branch}"`); return null; }
  const mod = s.effect?.mod;
  if (!PILOT_MOD_KEYS.includes(mod)) { problems.push(`${where} "${id}": unknown effect.mod "${mod}"`); return null; }
  let perRank = s.effect?.perRank;
  if (!(Number.isFinite(perRank) && perRank > 0)) { problems.push(`${where} "${id}": effect.perRank invalid`); return null; }
  if (perRank > SKILL_LIMITS.maxPerRank) { problems.push(`${where} "${id}": perRank over ${SKILL_LIMITS.maxPerRank}`); perRank = SKILL_LIMITS.maxPerRank; }
  let maxRank = s.maxRank;
  if (!(Number.isInteger(maxRank) && maxRank >= 1)) { problems.push(`${where} "${id}": maxRank invalid`); return null; }
  if (maxRank > SKILL_LIMITS.maxRank) { problems.push(`${where} "${id}": maxRank over ${SKILL_LIMITS.maxRank}`); maxRank = SKILL_LIMITS.maxRank; }
  const requires = [];
  if (s.requires !== undefined && !Array.isArray(s.requires)) problems.push(`${where} "${id}": requires is not a list`);
  for (const r of Array.isArray(s.requires) ? s.requires : []) {
    if (typeof r !== 'string' || !SKILL_LIMITS.idPattern.test(r) || r === id || requires.includes(r)) {
      problems.push(`${where} "${id}": bad requires entry`);
    } else if (requires.length >= SKILL_LIMITS.maxRequires) {
      problems.push(`${where} "${id}": more than ${SKILL_LIMITS.maxRequires} requires`);
    } else requires.push(r);
  }
  seen.add(id);
  return { id, branch: s.branch, maxRank, requires, effect: { mod, perRank } };
}

/**
 * progression.json skills + respecCost normalised: broken entries are dropped with a message in `problems`, requires naming an
 * unknown skill are dropped (with a problem). Never throws.
 * @returns {{ skills: object[], respecCost: number }}  skills frozen, in data order (= UI order inside a branch)
 */
export function cleanSkillData(rawSkills, rawRespec, problems) {
  const list = [];
  const seen = new Set();
  if (!Array.isArray(rawSkills)) problems.push('progression: skills missing (no skills)');
  else {
    for (let i = 0; i < rawSkills.length; i++) {
      if (list.length >= SKILL_LIMITS.maxSkills) { problems.push(`progression: more than ${SKILL_LIMITS.maxSkills} skills`); break; }
      const s = cleanSkill(rawSkills[i], i, seen, problems);
      if (s) list.push(s);
    }
  }
  const skills = list.map((s) => {
    const requires = s.requires.filter((r) => {
      if (seen.has(r)) return true;
      problems.push(`progression: skill "${s.id}" requires unknown "${r}"`);
      return false;
    });
    return Object.freeze({ ...s, requires: Object.freeze(requires), effect: Object.freeze(s.effect) });
  });
  let respecCost = rawRespec;
  if (!(Number.isFinite(respecCost) && respecCost >= 0)) {
    problems.push(`progression: respecCost missing or invalid (${SKILL_FALLBACK.respecCost})`);
    respecCost = SKILL_FALLBACK.respecCost;
  }
  respecCost = Math.min(Math.round(respecCost), PROGRESS_LIMITS.maxCredits);
  return { skills: Object.freeze(skills), respecCost };
}
