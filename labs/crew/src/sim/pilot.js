// STEEL MEN: Crew - pilot skill multipliers in the simulation (block C16). A mech entry of the balance (balance.mechs.<id>)
// may carry `pilotMods` = { <key>: multiplier } built outside the simulation from the pilot's skills
// (src/progression/skills.js pilotMods -> src/loadout/convert.js buildBalancePatch). world.js prepareMech turns it into
// def.pilot (every key, missing / broken = 1) and applies the static ones to the definition; the rest is read per tick:
//   static (world.js prepareMech): partHp (part HP at the start / respawn), walkSpeed (walk, sprint, reverse, side step),
//     torsoTurn (torso twist rate), legsTurn (leg turn rates and leg alignment), cooling (x the torso cooling)
//   per tick: damage (weapons.js: projectiles, missiles, melee, laser), fireRate (energy.js: x fireRateFactor - cooldowns,
//     reloads, melee swing; unlike the weapons energy it does NOT scale melee / laser damage: weapons.js divides it out),
//     lockTime (lock.js: x the lock
//     progress speed), shield (energy.js: x shield capacity and recharge)
// A definition without pilotMods (bots, old data, the "no pilot bonuses" lobby option) gets NEUTRAL_PILOT: every factor is
// exactly 1, so x 1 keeps the old numbers bit for bit (old tests and replays unchanged). Weapons (w_<Set>) are shared by
// mechs, so a bonus never changes a weapon record - only the mech's own numbers.

/** Multiplier keys the simulation understands (= progression.json skills[].effect.mod values) */
export const PILOT_MOD_KEYS = Object.freeze([
  'damage', 'fireRate', 'lockTime', 'partHp', 'shield', 'cooling', 'walkSpeed', 'torsoTurn', 'legsTurn',
]);

/** Sanity range of one multiplier (the patch is built from validated skills; this only stops broken data) */
export const PILOT_MOD_RANGE = Object.freeze({ min: 0.5, max: 2 });

/** Every factor 1 (a mech without a pilot bonus) */
export const NEUTRAL_PILOT = Object.freeze(Object.fromEntries(PILOT_MOD_KEYS.map((k) => [k, 1])));

/** def.pilot of a balance mech entry's pilotMods: every key, a number in PILOT_MOD_RANGE, missing / broken = 1 */
export function preparePilotMods(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return NEUTRAL_PILOT;
  const out = {};
  let any = false;
  for (const k of PILOT_MOD_KEYS) {
    const v = raw[k];
    if (Number.isFinite(v) && v > 0 && v !== 1) {
      out[k] = Math.min(PILOT_MOD_RANGE.max, Math.max(PILOT_MOD_RANGE.min, v));
      any = true;
    } else {
      out[k] = 1;
    }
  }
  return any ? Object.freeze(out) : NEUTRAL_PILOT;
}

/**
 * The pilot factors of a mech: its definition's (NEUTRAL_PILOT for a definition built without world.js), or - block C78 -
 * the mech's own `boost` (the definition's pilot x the Defense upgrades, set by applyUpgradeMods) while it has upgrades
 */
export const pilotOf = (mech) => mech.boost ?? mech.def.pilot ?? NEUTRAL_PILOT;

/**
 * Block C78: x the static cooling of the definition (def.cooling already holds the pilot's cooling skill, world.js) from the
 * Defense upgrades; 1 without upgrades. Read per tick by energy.js (coolFactor).
 */
export const upgradeCooling = (mech) => mech.boostCooling ?? 1;

/**
 * Block C78 (user 2026-12-11: the cooling upgrade = less heat per shot and faster cooling): x the heat of a shot / a beam
 * second (heat.js addShotHeat) from the Defense upgrades; 1 without upgrades. Not a pilot skill.
 */
export const upgradeShotHeat = (mech) => mech.boostShotHeat ?? 1;

/**
 * Block C78: keys a Defense upgrade may change - the pilot's per-tick ones (read through pilotOf), cooling (upgradeCooling)
 * and heatPerShot (upgradeShotHeat, upgrade only)
 */
export const UPGRADE_MOD_KEYS = Object.freeze(['damage', 'fireRate', 'lockTime', 'shield', 'cooling', 'heatPerShot']);
const PER_TICK_UPGRADE_KEYS = Object.freeze(['damage', 'fireRate', 'lockTime', 'shield']);

/**
 * Block C78: the Defense upgrades of a mech (src/sim/upgrades.js) as multipliers on top of its pilot bonus - the same keys
 * and the same code paths as the pilot's skills (weapons.js damage, energy.js fireRate, cooling), no second formula.
 * factors = { <UPGRADE_MOD_KEYS key>: multiplier } (1 / missing = none). Called on a purchase, a death wipe, a round reset
 * and on a network client when the snapshot's levels change - never per tick (it allocates the combined object). `key` =
 * a number that identifies the levels (0 = none; a repeated call with the key the mech already has does nothing).
 */
export function applyUpgradeMods(mech, factors, key) {
  if (mech.boostKey === key) return;
  mech.boostKey = key;
  const c = factors?.cooling;
  mech.boostCooling = c > 0 ? c : 1;
  const h = factors?.heatPerShot;
  mech.boostShotHeat = h > 0 ? h : 1;
  const base = mech.def.pilot ?? NEUTRAL_PILOT;
  let out = null;
  for (let i = 0; i < PER_TICK_UPGRADE_KEYS.length; i++) {
    const k = PER_TICK_UPGRADE_KEYS[i];
    const f = factors?.[k];
    if (!(f > 0) || f === 1) continue;
    if (!out) out = { ...base };
    out[k] = base[k] * f;
  }
  mech.boost = out ? Object.freeze(out) : null;
}
