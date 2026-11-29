// Steel Men – campaign difficulty (K1b, docs/campaign/DIFFICULTY.md kap. 1–4). Pure function, computed once when a
// mission is loaded → identical on every client (co-op lockstep). No state, no randomness, no time.
//
//   multiplier(lever) = AI choice[lever] × campaign profile[lever] × (co-op ? coefficient : 1 – scaled levers only)
//                       × mission override (mission.difficulty[lever])
//   co-op: holdTimer / deadline × coop.timerMul (profile ★ 1.0, mission coop.timerMul may change it),
//          playerStart × coop.playerStart (★ 1.0 = every player the full value)
//   coefficient: mission def.coefficient (validateMission copies coop.coefficient) ?? XL list ?? profiles.coop.coefficient
//   maxUnits:    co-op: def.maxUnits ?? XL list ?? profiles.coop.maxUnits; solo: mission.maxUnits ?? null
//                (null = Forces uses SCENARIO.maxScriptedUnits)
//   heroHpMul:   mission.difficulty.heroHpMul ?? campaign profile heroHpMul ?? null (null = Hero.js fallback)

/** Levers when profiles.json has no `levers` list (DIFFICULTY.md kap. 2) */
export const DEFAULT_LEVERS = Object.freeze(['waveUnits', 'aiIncome', 'aiBuildSpeed', 'firstAttack', 'waveInterval', 'holdTimer', 'deadline', 'playerStart']);
/** Levers multiplied by the co-op coefficient when profiles.coop.scaledLevers is missing (DIFFICULTY.md kap. 4) */
export const DEFAULT_SCALED_LEVERS = Object.freeze(['waveUnits', 'aiIncome', 'aiBuildSpeed']);
const TIMER_LEVERS = ['holdTimer', 'deadline'];
const DEFAULT_CHOICE = 'normal';
const PRECISION = 1e6; // results rounded to 6 decimals (clean numbers in logs / UI; same on every client)

/** Positive finite number, else the fallback */
const factor = (v, fallback = 1) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : fallback);
const round = (v) => Math.round(v * PRECISION) / PRECISION;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * @param {{profiles?: object, profileId?: string, difficulty?: string, coop?: boolean, mission?: object}} args
 *   profiles   data/campaign/profiles.json; profileId = campaigns.<key> (campaign difficultyProfile; null = neutral profile)
 *   difficulty 'easy' | 'normal' | 'hard' (unknown → normal); mission = validated MissionDef (or the raw mission JSON)
 * @returns {Readonly<{waveUnits: number, aiIncome: number, aiBuildSpeed: number, firstAttack: number, waveInterval: number,
 *   holdTimer: number, deadline: number, playerStart: number, heroHpMul: number|null, coefficient: number,
 *   maxUnits: number|null, difficulty: string, coop: boolean}>}
 */
export function computeDifficulty({ profiles = {}, profileId = null, difficulty = DEFAULT_CHOICE, coop = false, mission = null } = {}) {
  const p = isObj(profiles) ? profiles : {};
  const choices = isObj(p.difficulty) ? p.difficulty : {};
  const choice = isObj(choices[difficulty]) ? difficulty : DEFAULT_CHOICE;
  const ai = isObj(choices[choice]) ? choices[choice] : {};
  // no campaign profile (debug test missions: profileId null) = neutral: every campaign lever 1, heroHpMul null
  const camp = profileId != null && isObj(p.campaigns?.[profileId]) ? p.campaigns[profileId] : {};
  const coopCfg = isObj(p.coop) ? p.coop : {};
  const missionCoop = isObj(mission?.coop) ? mission.coop : {};
  const override = isObj(mission?.difficulty) ? mission.difficulty : {};
  const levers = Array.isArray(p.levers) && p.levers.length ? p.levers : DEFAULT_LEVERS;
  const scaled = Array.isArray(coopCfg.scaledLevers) ? coopCfg.scaledLevers : DEFAULT_SCALED_LEVERS;
  const isCoop = Boolean(coop);
  const xl = isObj(coopCfg.xl) && Array.isArray(coopCfg.xl.missions) && mission?.id != null && coopCfg.xl.missions.includes(mission.id)
    ? coopCfg.xl : null;

  const coefficient = isCoop
    ? factor(mission?.coefficient, factor(missionCoop.coefficient, factor(xl?.coefficient, factor(coopCfg.coefficient))))
    : 1;
  const timerMul = factor(missionCoop.timerMul, factor(coopCfg.timerMul));
  const playerStartMul = factor(coopCfg.playerStart);

  const out = {};
  for (const lever of [...new Set([...DEFAULT_LEVERS, ...levers])]) {
    let v = factor(ai[lever]) * factor(camp[lever]) * factor(override[lever]);
    if (isCoop) {
      if (scaled.includes(lever)) v *= coefficient;
      if (TIMER_LEVERS.includes(lever)) v *= timerMul;
      if (lever === 'playerStart') v *= playerStartMul;
    }
    out[lever] = round(v);
  }
  const hero = factor(override.heroHpMul, factor(camp.heroHpMul, 0));
  out.heroHpMul = hero > 0 ? round(hero) : null;
  out.coefficient = round(coefficient);
  const maxUnits = isCoop
    ? (mission?.maxUnits ?? missionCoop.maxUnits ?? xl?.maxUnits ?? coopCfg.maxUnits)
    : mission?.maxUnits;
  out.maxUnits = Number.isInteger(maxUnits) && maxUnits > 0 ? maxUnits : null;
  out.difficulty = choice;
  out.coop = isCoop;
  return Object.freeze(out);
}
