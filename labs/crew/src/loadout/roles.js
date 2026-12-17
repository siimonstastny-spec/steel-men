// STEEL MEN: Crew - role badges of a loadout (block C66): "Brawler", "Sniper" (lasers), "Cannon / Gunner" (heavy shells),
// "Tank / Heavy", "Scout", "Artillery" (guided missiles), "Allrounder" - the list itself is data (see below).
// Pure and deterministic (no DOM, no storage, no random / time): the same loadout gives the same badges on every device. The
// roles, their order, thresholds and icons are data (data/loadout.json `roles`, read as catalog.config.roles); the code knows no
// faction or part names - it only measures the numbers summarize() of loadout.js gives (HP, speed, DPS and range per weapon).
//
//   loadoutRoles(catalog, loadout)        -> ['tank', 'brawler'] (0..maxBadges ids, strongest first; [] = unknown loadout)
//   primaryRole(catalog, loadout)         -> 'tank' | null
//   mechRoles(catalog, balanceMech)       -> the same for a balance.json mech (mode mechs standard / gunner / brawler / lancer)
//   loadoutMetrics(catalog, loadout)      -> the measured numbers (debugging, tests; null = unknown loadout)
//   rolesFromMetrics(rolesData, metrics)  -> [{ id, score }] (strongest first) - the core rule, for tests and other callers
//   roleIcon(catalog, id)                 -> the short icon of a role for the UI ('' unknown)
//
// Metrics (all plain numbers; NaN = cannot be measured, a condition on NaN never holds):
//   hpRatio         total HP (with arm shields) / HP of the reference mech (balance.json mech `baseMech`, sum of its parts)
//   speedFactor     walk speed factor (1 = the reference mech; overload and faction modifiers included)
//   meleeShare      DPS share of melee weapons (balance weapon `type` in roles.meleeWeaponTypes; the bash of a shield arm counts
//                   only with roles.countBash)
//   lockShare       DPS share of lock-on weapons (balance weapon with roles.lockField > 0, i.e. guided missiles)
//   maxOptimalRange highest optimal range of any weapon with DPS > 0
//   maxDirectRange  highest optimal range of a weapon that is neither melee nor lock-on (cannons, lasers, guns)
//   instantRange    the same, only weapons that hit at once (balance weapon `type` in roles.instantWeaponTypes: lasers;
//                   [C149] and hitscan shots, src/sim/shotRay.js isShotRay: the sniper arms) - sniper
//   heavyShotRange  the same, only projectile weapons (not instant) with damage per shot >= roles.heavyShotDamage - cannon
// A role (roles.list[i]) holds when its conditions hold: mode 'all' = every one, 'any' = at least one. Condition
// { metric, min } holds for value >= min (score value / min), { metric, max } for value <= max (score max / value). The role's
// score = the lowest ('all') or highest ('any') score of its holding conditions, capped at roles.scoreMax. Badges = the holding
// roles sorted by score (ties: order of roles.list), at most roles.maxBadges; a role without conditions (roles.fallback) is the
// badge only when no other role holds.
import { summarize } from './loadout.js';
import { isShotRay } from '../sim/shotRay.js';   // [C149] hitscan shot (no imports: the simulation is not pulled in)

/** Metric names a role condition may use (data/loadout.json roles.list[].conditions[].metric) */
export const ROLE_METRICS = Object.freeze(['hpRatio', 'speedFactor', 'meleeShare', 'lockShare', 'maxOptimalRange', 'maxDirectRange',
  'instantRange', 'heavyShotRange']);

/** Role condition modes */
export const ROLE_MODE = Object.freeze({ ALL: 'all', ANY: 'any' });

const sumParts = (parts) => Object.values(parts ?? {}).reduce((a, v) => a + (Number.isFinite(v) ? v : 0), 0);

/** HP of the reference mech (balance.json mech `baseMech` = what the RTS 'Basic' set is calibrated to) */
const referenceHp = (catalog) => sumParts(catalog.baseMech?.parts);

/**
 * Metrics from plain inputs: hpTotal, speedFactor and weapons [{ dps, optimalRange, def }] (def = the simulation weapon
 * definition, balance.weapons format; null entries = empty mounts).
 */
function metricsOf(roles, refHp, hpTotal, speedFactor, weapons) {
  const melee = new Set(roles.meleeWeaponTypes ?? []);
  const instant = new Set(roles.instantWeaponTypes ?? []);   // [C66 cannon] hit at once (lasers)
  const heavyShot = Number.isFinite(roles.heavyShotDamage) ? roles.heavyShotDamage : Infinity;
  let total = 0, meleeDps = 0, lockDps = 0, maxOpt = NaN, maxDirect = NaN, maxInstant = NaN, maxHeavy = NaN;
  for (const w of weapons) {
    if (!w || !(w.dps > 0)) continue;
    const isMelee = melee.has(w.def?.type);
    const isLock = Number(w.def?.[roles.lockField]) > 0;
    total += w.dps;
    if (isMelee) meleeDps += w.dps;
    if (isLock) lockDps += w.dps;
    const range = Number.isFinite(w.optimalRange) ? w.optimalRange : 0;
    if (!(maxOpt >= range)) maxOpt = range;
    if (isMelee || isLock) continue;
    if (!(maxDirect >= range)) maxDirect = range;
    // [C149] a hitscan shot (the sniper: no projectile speed) hits at once too
    if (instant.has(w.def?.type) || isShotRay(w.def)) { if (!(maxInstant >= range)) maxInstant = range; }
    else if (Number(w.def?.damage) >= heavyShot && !(maxHeavy >= range)) maxHeavy = range;
  }
  return {
    hpRatio: refHp > 0 && Number.isFinite(hpTotal) ? hpTotal / refHp : NaN,
    speedFactor: Number.isFinite(speedFactor) ? speedFactor : NaN,
    meleeShare: total > 0 ? meleeDps / total : NaN,
    lockShare: total > 0 ? lockDps / total : NaN,
    maxOptimalRange: maxOpt,
    maxDirectRange: maxDirect,
    instantRange: maxInstant,
    heavyShotRange: maxHeavy,
  };
}

/** Metrics of a workshop loadout (null when a part of it is unknown, see summarize) */
export function loadoutMetrics(catalog, loadout) {
  const roles = catalog?.config?.roles;
  const s = roles ? summarize(catalog, loadout) : null;
  if (!s) return null;
  const weapons = s.weapons.map((w) => (w && (roles.countBash || !w.bash) ? { dps: w.dps, optimalRange: w.optimalRange, def: catalog.weapons[w.id] ?? null } : null));
  return metricsOf(roles, referenceHp(catalog), s.hpTotal, s.speedFactor, weapons);
}

/** Metrics of a balance.json mech ({ parts, walkSpeed, weapons: [balance weapon ids] }); speed relative to the reference mech */
export function mechMetrics(catalog, mech) {
  const roles = catalog?.config?.roles;
  if (!roles || !mech) return null;
  const all = { ...(catalog.balanceWeapons ?? {}), ...(catalog.weapons ?? {}) };
  const baseWalk = catalog.baseMech?.walkSpeed;
  const weapons = (mech.weapons ?? []).map((id) => {
    const def = all[id];
    return def ? { dps: weaponDpsOf(def), optimalRange: def.optimalRange ?? 0, def } : null;
  });
  const speed = baseWalk > 0 && Number.isFinite(mech.walkSpeed) ? mech.walkSpeed / baseWalk : NaN;
  const shields = (mech.armShields ?? []).reduce((a, s) => a + (Number.isFinite(s?.hp) ? s.hp : 0), 0);
  return metricsOf(roles, referenceHp(catalog), sumParts(mech.parts) + shields, speed, weapons);
}

/** DPS of a balance weapon (same rule as catalog.js weaponDps: laser dps, else damage / fireInterval) */
function weaponDpsOf(def) {
  if (Number.isFinite(def.dps)) return def.dps;
  return Number.isFinite(def.damage) && def.fireInterval > 0 ? def.damage / def.fireInterval : 0;
}

/** Score of one condition (null = does not hold) */
function conditionScore(c, metrics, cap) {
  const v = metrics[c.metric];
  if (!Number.isFinite(v)) return null;
  if (Number.isFinite(c.min)) {
    if (v < c.min) return null;
    return c.min > 0 ? Math.min(cap, v / c.min) : cap;
  }
  if (Number.isFinite(c.max)) {
    if (v > c.max) return null;
    return v > 0 ? Math.min(cap, c.max / v) : cap;
  }
  return null;
}

/** The core rule: [{ id, score }] of the roles that hold, strongest first (ties: data order), at most maxBadges; fallback alone otherwise */
export function rolesFromMetrics(rolesData, metrics) {
  if (!rolesData || !metrics) return [];
  const cap = Number.isFinite(rolesData.scoreMax) ? rolesData.scoreMax : Infinity;
  const held = [];
  (rolesData.list ?? []).forEach((role, order) => {
    const conds = role.conditions ?? [];
    if (conds.length === 0) return;   // the fallback role
    const scores = conds.map((c) => conditionScore(c, metrics, cap));
    const ok = scores.filter((s) => s !== null);
    let score = null;
    if (role.mode === ROLE_MODE.ANY) score = ok.length > 0 ? Math.max(...ok) : null;
    else score = ok.length === scores.length ? Math.min(...ok) : null;
    if (score !== null) held.push({ id: role.id, score, order });
  });
  held.sort((a, b) => b.score - a.score || a.order - b.order);
  const max = Number.isInteger(rolesData.maxBadges) && rolesData.maxBadges > 0 ? rolesData.maxBadges : 1;
  if (held.length === 0) return rolesData.fallback ? [{ id: rolesData.fallback, score: 0 }] : [];
  return held.slice(0, max).map(({ id, score }) => ({ id, score }));
}

/** Role badges of a workshop loadout: [roleId, roleId?] strongest first ([] = unknown loadout or no roles data) */
export function loadoutRoles(catalog, loadout) {
  return rolesFromMetrics(catalog?.config?.roles, loadoutMetrics(catalog, loadout)).map((r) => r.id);
}

/** Main role of a loadout (the strongest badge) or null */
export const primaryRole = (catalog, loadout) => loadoutRoles(catalog, loadout)[0] ?? null;

/** Role badges of a balance.json mech (the default mechs of the modes) */
export function mechRoles(catalog, mech) {
  return rolesFromMetrics(catalog?.config?.roles, mechMetrics(catalog, mech)).map((r) => r.id);
}

/** Short icon of a role (data/loadout.json roles.list[].icon), '' for an unknown id */
export function roleIcon(catalog, id) {
  return (catalog?.config?.roles?.list ?? []).find((r) => r.id === id)?.icon ?? '';
}

/** Ids of all roles in data order (UI legends, tests) */
export const roleIds = (catalog) => (catalog?.config?.roles?.list ?? []).map((r) => r.id);
