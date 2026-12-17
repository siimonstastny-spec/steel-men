// STEEL MEN: Crew - Steelfront (block C145): the parts of every mech grow stronger with the match time, the arm shields
// swallow a whole wave when raised and recover while not in use. Only Steelfront: every other mode never calls this and
// every mech keeps growth 1 / the C8 + C108 shield rules.
//
// User 2026-12-17 (docs/PLAN.md kap. 1): 'od 5 minuty každou minutu dostane každý díl mecha +2 % ke všem statům. v 55 minutě
// bude teda všechno mít dvojnásob statů. hra to nebude zobrazovat ... všechny štíty dokáží při zvednutí pohltit obří dmg ...
// štítu se pak začne ubraný obnovovat, když nebude štít používat.'
//
//   growthAt(rules, seconds)       pure: the stat multiplier at a match time (1 + perMinute x max(0, whole minutes - startMinute))
//   prepareSteelfrontRules(sf)     pure: { growth, shield } from balance.steelfront (data/steelfront.json growth / shield)
//   createGrowth(sim, balance)     once (steelfrontShop.js createShop - the Steelfront constructor hook): sim.steelfront.rules,
//                                  per-mount shield timers
//   resetGrowth(sim)               round start (steelfront.js resetSteelfront): every mech x1, timers 0
//   stepGrowth(sim, dt)            every tick (steelfront.js stepSteelfront): mech.growth from the tick, arm shield recovery
//   armShieldScale(sim, mech, i)   damage.js: capacity units per stored arm shield HP of mount i (1 = not Steelfront)
//   hashGrowth(sim, add)           state hash part (steelfront.js hashSteelfront)
//
// How "every stat of every part x growth" is applied without changing a definition or the HUD numbers (hidden, user):
// - outgoing: abilities.js attackFactor (every arm / slot weapon hit: projectiles, beams, blows) x mech.growth;
// - incoming: damage.js damageMech divides every hit on the mech by its growth = every HP pool of the mech (parts, energy
//   shield, part / area shields, arm shields) is effectively x growth while the stored numbers (HUD, wire) stay the base
//   ones: a part at 50 % stays at 50 % (the ratio never changes), regeneration / repair in base units = x growth in HP.
// Every mech grows alike (one match clock), so mech against mech it cancels; tanks, towers, structures and monsters do
// not grow: the mechs get stronger against them. Speed, range and fire rate do not grow (C145 decision, see the note).
//
// Arm shield (Steelfront): the stored HP stays the C8 pool (mount.shieldHp, the HUD ratio and the wire unchanged) and is
// ONE share for both states. [C145 round 2, user: 'obří kapacita jen při zvednutí'] RAISED one stored HP holds
// shield.capacity / mount.shieldHp damage (armShieldScale: every raised arm shield holds `capacity` whatever its part),
// takes shield.raisedAbsorb of a covered hit (instead of C108 damage.armShieldRaisedAbsorb) and covers the legs too
// (shield.raisedCoversLegs); LOWERED it is the plain C8 side cover (one HP = one damage). So a shield at 60 % is 60 % of
// `capacity` raised and 60 % of its C8 pool lowered: the bar never jumps when it goes up or down, only the damage one
// share holds differs (damage.js shieldScaleNow).
// Recovery: a shield that is not raised (shieldUp 0) and lost no HP for shield.regenDelay s regains
// shield.regenPerSecond / capacity of its share per second (= regenPerSecond capacity units raised; also from broken,
// while its arm works). Raised = no recovery.
// Deterministic (no rng, no clock; growth from the round's tick count = the HUD time), no allocation per tick.
//
// sim.steelfront.rules = { growth: { startMinute, perMinute, maxFactor }, shield: { capacity, raisedAbsorb, regenDelay,
//   regenPerSecond } | null }
// sim.steelfront.shieldIdle: Float64Array(mechs x stride) s since mount k was raised or lost shield HP,
// sim.steelfront.shieldLast: Float64Array(mechs x stride) its stored HP at the end of the last tick (a drop = a hit)

const SECONDS_PER_MINUTE = 60;
const EPS = 1e-9;   // float slack: whole minutes of tick x dt, "the stored HP dropped" (a hit)

const num = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? v : d);

/** [C145] Growth rules (data/steelfront.json growth); missing = no growth (x1 forever) */
export function prepareGrowthRules(g) {
  return {
    startMinute: Math.max(0, num(g?.startMinute, 0)),
    perMinute: Math.max(0, num(g?.perMinute, 0)),
    maxFactor: Math.max(0, num(g?.maxFactor, 0)),   // 0 = no cap
  };
}

/** [C145] Steelfront arm shield rules (data/steelfront.json shield); null = the C8 / C108 rules unchanged */
export function prepareShieldRules(s) {
  if (!s || typeof s !== 'object') return null;
  const ra = num(s.raisedAbsorb, -1);   // missing / negative = keep the C108 damage.raisedAbsorb
  return {
    capacity: Math.max(0, num(s.capacity, 0)),
    raisedAbsorb: Math.min(1, Math.max(0, ra)),
    keepRaisedAbsorb: ra < 0,
    coverLegs: s.raisedCoversLegs === true,   // [C145 round 2] a raised shield covers the legs too
    regenDelay: Math.max(0, num(s.regenDelay, 0)),
    regenPerSecond: Math.max(0, num(s.regenPerSecond, 0)),
  };
}

/** [C145] { growth, shield } of a Steelfront balance (balance.steelfront) */
export const prepareSteelfrontRules = (sf) => ({ growth: prepareGrowthRules(sf?.growth), shield: prepareShieldRules(sf?.shield) });

/**
 * [C145] Stat multiplier at `seconds` of the match: 1 + perMinute x max(0, whole minutes - startMinute), at most maxFactor
 * (0 = no cap). startMinute 5, perMinute 0.02: 4:59 -> 1, 5:00 -> 1, 6:00 -> 1.02, 55:00 -> 2.
 */
export function growthAt(rules, seconds) {
  if (!rules || !(rules.perMinute > 0)) return 1;
  const minutes = Math.floor(Math.max(0, seconds) / SECONDS_PER_MINUTE + EPS);
  const steps = minutes - rules.startMinute;
  if (steps <= 0) return 1;
  const g = 1 + rules.perMinute * steps;
  return rules.maxFactor > 0 && g > rules.maxFactor ? rules.maxFactor : g;
}

/**
 * [C145] Match seconds = the HUD's match time (ArenaSim.roundSeconds: stats.ticks x dt, from the round start; round 3).
 * Steelfront has no countdown outside the simulation: the bunker wait (startDelay) and the lift are part of the match and
 * of the HUD time alike, so growth starts at the HUD's 5:00 / +2 % at 6:00.
 */
export const matchSeconds = (sim) => sim.roundSeconds();

/** Sets the rules and the shield timers up (createShop calls it first, with or without an assembly) */
export function createGrowth(sim, balance) {
  const S = sim.steelfront;
  if (!S) return;
  S.rules = prepareSteelfrontRules(balance?.steelfront);
  let stride = 0;
  for (let i = 0; i < sim.mechs.length; i++) stride = Math.max(stride, sim.mechs[i].armShieldHp.length);
  S.shieldStride = stride;
  S.shieldIdle = new Float64Array(sim.mechs.length * stride);
  S.shieldLast = new Float64Array(sim.mechs.length * stride);
  resetGrowth(sim);
}

/** Round start: every mech x1, every shield timer 0, the last HP = now */
export function resetGrowth(sim) {
  const S = sim.steelfront;
  if (!S || !S.rules) return;
  const mechs = sim.mechs;
  for (let i = 0; i < mechs.length; i++) {
    mechs[i].growth = 1;
    const sh = mechs[i].armShieldHp;
    const base = i * S.shieldStride;
    for (let k = 0; k < S.shieldStride; k++) {
      S.shieldIdle[base + k] = 0;
      S.shieldLast[base + k] = k < sh.length ? sh[k] : 0;
    }
  }
}

/**
 * [C145] Capacity units per stored HP of arm shield i of `mech` (damage.js): Steelfront shield.capacity / mount.shieldHp
 * (never below 1), 1 everywhere else.
 */
export function armShieldScale(sim, mech, i) {
  const R = sim.steelfront?.rules?.shield;
  if (!R) return 1;
  const max = mech.def.mounts[i].shieldHp;
  return max > 0 && R.capacity > max ? R.capacity / max : 1;
}

/** [C145 round 2] Does a RAISED arm shield cover the legs too (Steelfront shield.raisedCoversLegs; false elsewhere)? */
export const raisedCoversLegs = (sim) => sim.steelfront?.rules?.shield?.coverLegs === true;

/** [C145] Share of a covered hit a RAISED arm shield takes in Steelfront (null rules / kept = the C108 value `fallback`) */
export function raisedAbsorbOf(sim, fallback) {
  const R = sim.steelfront?.rules?.shield;
  return R && !R.keepRaisedAbsorb ? R.raisedAbsorb : fallback;
}

/** One tick (stepSteelfront, after this tick's hits): mech.growth from the match clock, the arm shields' recovery */
export function stepGrowth(sim, dt) {
  const S = sim.steelfront;
  if (!S || !S.rules) return;
  const g = growthAt(S.rules.growth, matchSeconds(sim));
  const mechs = sim.mechs;
  for (let i = 0; i < mechs.length; i++) mechs[i].growth = g;
  const R = S.rules.shield;
  if (!R) return;
  for (let i = 0; i < mechs.length; i++) {
    const m = mechs[i];
    const mounts = m.def.mounts;
    const base = i * S.shieldStride;
    for (let k = 0; k < mounts.length && k < S.shieldStride; k++) {
      const max = mounts[k].shieldHp;
      if (!(max > 0)) continue;
      const j = base + k;
      let hp = m.armShieldHp[k];
      // raised (any share) or lost HP since the last tick (a hit): the delay starts again
      if (m.shieldUp[k] > 0 || hp < S.shieldLast[j] - EPS || !m.alive) S.shieldIdle[j] = 0;
      else S.shieldIdle[j] += dt;
      if (m.alive && m.shieldUp[k] === 0 && hp < max && m.partHp[mounts[k].part] > 0 && S.shieldIdle[j] >= R.regenDelay
        && R.regenPerSecond > 0) {
        const scale = armShieldScale(sim, m, k);
        hp += (R.regenPerSecond / scale) * dt;
        m.armShieldHp[k] = hp > max ? max : hp;
      }
      S.shieldLast[j] = m.armShieldHp[k];
    }
  }
}

/** State hash part (hashSteelfront): the shield timers (growth follows from the tick) */
export function hashGrowth(sim, add) {
  const S = sim.steelfront;
  if (!S || !S.shieldIdle) return;
  for (let j = 0; j < S.shieldIdle.length; j++) add(S.shieldIdle[j]);
}
