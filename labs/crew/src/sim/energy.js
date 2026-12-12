// STEEL MEN: Crew - reactor energy of a mech (block C4): three shares shield / weapons / move, sum = 1, set by the
// command of the tick (cmd.energy) and moved there at a limited rate (balance.energy.changePerSec). Each share drives
// factors through a curve [at share 0, at share 1] that is exactly 1 at an even split (1/3):
//   move    -> leg speed (walk / sprint / reverse / strafe) and leg turn rate
//   weapons -> heat dissipation (cooling) and fire rate (cooldowns, reloads, melee swing, laser damage)
//   shield  -> shield capacity and recharge (the shield absorbs a share of every hit, damage.js)
// Block C16: the pilot's fireRate / shield skills multiply fireRateFactor / shieldMax + shieldRegenFactor on top (pilot.js).
// Events: ENERGY_OVERLOAD (a = share 0 shield / 1 weapons / 2 move, b = mech) when one share reaches
// balance.energy.overloadShare (once until it drops again).

import { EV } from './events.js';
import { lerp } from './math.js';
import { pilotOf, upgradeCooling } from './pilot.js';   // block C16: pilot fireRate / shield multipliers; C78 upgrades

export const ENERGY_SHARES = 3;                 // shield, weapons, move
const EVEN = 1 / ENERGY_SHARES;

/** Factor for a share: curve = [value at share 0, value at share 1], 1 at an even split */
export function energyFactor(share, curve) {
  const s = share / EVEN;
  return s <= 1 ? lerp(curve[0], 1, s) : lerp(1, curve[1], (s - 1) / (ENERGY_SHARES - 1));
}

const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

/**
 * Writes a valid split (each >= 0, sum = 1) of src { shield, weapons, move } into out; garbage / all-zero = even split.
 * Pure (the client UI uses it too).
 */
export function normalizeEnergy(src, out) {
  const s = num(src?.shield), w = num(src?.weapons), m = num(src?.move);
  const sum = s + w + m;
  if (sum <= 0) { out.shield = EVEN; out.weapons = EVEN; out.move = EVEN; return out; }
  out.shield = s / sum; out.weapons = w / sum; out.move = m / sum;
  return out;
}

const _want = { shield: EVEN, weapons: EVEN, move: EVEN };

/** Resets the energy state of a mech (round start): even split, full shield */
export function resetEnergy(sim, p) {
  p.energy.shield = EVEN; p.energy.weapons = EVEN; p.energy.move = EVEN;
  applyFactors(sim, p);
  p.shield = p.shieldMax;
  p.shieldDelay = 0;
  p.overload = -1;
}

function applyFactors(sim, p) {
  const e = sim.world.energy;
  const en = p.energy;
  const pilot = pilotOf(p);   // block C16: pilot skills (x 1 without a bonus)
  p.moveSpeedFactor = energyFactor(en.move, e.moveSpeed);
  p.moveTurnFactor = energyFactor(en.move, e.moveTurn);
  p.coolFactor = energyFactor(en.weapons, e.cooling) * upgradeCooling(p);   // C78: x the Defense cooling upgrade (1 = none)
  p.fireRateFactor = energyFactor(en.weapons, e.fireRate) * pilot.fireRate;
  p.shieldMax = sim.world.shield.max * energyFactor(en.shield, e.shieldCapacity) * pilot.shield;
  p.shieldRegenFactor = energyFactor(en.shield, e.shieldRegen) * pilot.shield;
}

/** One tick: shares towards the command's split, factors, shield recharge, overload event */
export function stepEnergy(sim, p, cmd, dt) {
  const e = sim.world.energy;
  normalizeEnergy(cmd.energy, _want);
  const en = p.energy;
  const step = e.changePerSec * dt;
  en.shield += clampStep(_want.shield - en.shield, step);
  en.weapons += clampStep(_want.weapons - en.weapons, step);
  en.move += clampStep(_want.move - en.move, step);
  const sum = en.shield + en.weapons + en.move;
  en.shield /= sum; en.weapons /= sum; en.move /= sum;
  applyFactors(sim, p);

  const sh = sim.world.shield;
  if (p.shieldDelay > 0) p.shieldDelay -= dt;
  else p.shield += sh.regenPerSec * p.shieldRegenFactor * dt;
  if (p.shield > p.shieldMax) p.shield = p.shieldMax;

  // overload warning: one system takes most of the reactor
  let top = -1;
  if (en.shield >= e.overloadShare) top = 0;
  else if (en.weapons >= e.overloadShare) top = 1;
  else if (en.move >= e.overloadShare) top = 2;
  if (top !== p.overload) {
    if (top >= 0) sim.events.push(EV.ENERGY_OVERLOAD, top, p.index);
    p.overload = top;
  }
}

const clampStep = (d, max) => (d > max ? max : d < -max ? -max : d);
