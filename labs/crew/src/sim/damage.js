// STEEL MEN: Crew - part damage of mechs (player and AI alike). Parts and roles come from MECH_SHAPE.parts, HP from
// balance.mechs.<id>.parts, rules from balance.damage:
//   leg  - damaged legs slow the mech (and its leg turning); both destroyed = it stands, can still twist and fire;
//          a destroyed leg stays as a stump, hits on it go to the core at destroyedLegTransfer
//   arm  - destroyed = falls off with its weapons (gone from hit tests, weapons stop)
//   core - destroyed = mech destroyed (wreck)

import { EV } from './events.js';
import { lerp } from './math.js';

/** Recomputes the leg-dependent mobility (speed share) and leg turn share of a mech */
export function updateMobility(mech, damage) {
  const def = mech.def;
  const legs = def.legParts;
  if (legs.length === 0) { mech.mobility = 1; mech.turnShare = 1; return; }
  let sum = 0;
  let intact = 0;
  for (let i = 0; i < legs.length; i++) {
    const pi = legs[i];
    const share = mech.partHp[pi] / def.parts[pi].hp;
    if (share <= 0) continue;
    sum += lerp(damage.legDamagedMinSpeed, 1, share);
    intact++;
  }
  let mobility;
  if (intact === 0) mobility = 0;
  else if (intact < legs.length) mobility = damage.oneLegSpeed * (sum / intact);
  else mobility = sum / intact;
  mech.mobility = mobility;
  mech.turnShare = lerp(damage.leglessTurnShare, 1, mobility);
}

function sumHp(mech) {
  let hp = 0;
  const p = mech.partHp;
  for (let i = 0; i < p.length; i++) if (p[i] > 0) hp += p[i];
  mech.hp = hp;
}

/** A part still takes hits (an arm shot off is gone; leg stumps and the core stay) */
export function partPresent(mech, partIndex) {
  return mech.partHp[partIndex] > 0 || mech.def.parts[partIndex].role !== 'arm';
}

function destroyMech(sim, mech, killer) {
  mech.alive = false;
  mech.speed = 0;
  mech.deathTick = sim.tick;
  mech.killer = killer;
  const e = sim.events.push(EV.MECH_DESTROYED, mech.index, 0, 0, mech.x, 0, mech.z);
  if (e) e.d = killer;
  const player = sim.player;
  if (killer === player.index && mech.team !== player.team) sim.stats.kills++;
  sim.checkRoundEnd();
}

/**
 * Damage to one part of a mech. shooter = mech index (-1 = turret / unknown), (sx, sz) = where the shot came from,
 * (hx, hy, hz) = hit point. Returns true when the mech was destroyed by this hit.
 */
export function damageMech(sim, mech, partIndex, amount, shooter, sx, sz, hx, hy, hz) {
  if (!mech.alive || !(amount > 0)) return false;
  const def = mech.def;
  let pi = partIndex;
  let dmg = amount;
  if (mech.partHp[pi] <= 0) {
    // a destroyed part passes damage on to the core (leg stumps only partly)
    if (def.parts[pi].role === 'leg') dmg *= sim.world.damage.destroyedLegTransfer;
    pi = def.corePart;
  }
  const applied = dmg < mech.partHp[pi] ? dmg : mech.partHp[pi];
  mech.partHp[pi] -= dmg;
  mech.lastHitTick = sim.tick;
  const e = sim.events.push(EV.HIT_MECH, mech.index, pi, applied, hx, hy, hz);
  if (e) { e.d = shooter; e.u = sx; e.v = sz; }

  const player = sim.player;
  const stats = sim.stats;
  if (mech === player) stats.damageTaken += applied;
  else if (shooter === player.index && mech.team !== player.team) stats.damageDealt += applied;

  const destroyed = mech.partHp[pi] <= 0;
  if (destroyed) mech.partHp[pi] = 0;
  sumHp(mech);
  if (def.parts[pi].role === 'leg') updateMobility(mech, sim.world.damage);   // every leg hit slows the mech
  if (!destroyed) return false;
  const pe = sim.events.push(EV.PART_DESTROYED, mech.index, pi, 0, mech.x, 0, mech.z);
  if (pe) pe.d = shooter;
  if (shooter === player.index && mech !== player && mech.team !== player.team) stats.partsDestroyed++;
  if (pi === def.corePart) { destroyMech(sim, mech, shooter); return true; }
  return false;
}

/**
 * Damage without a known hit zone (splash, collisions - block C4): split over the parts still present by
 * balance.damage.hitWeights. Returns true when the mech was destroyed.
 */
export function damageMechSplit(sim, mech, amount, shooter, sx, sz) {
  if (!mech.alive || !(amount > 0)) return false;
  const parts = mech.def.parts;
  let total = 0;
  for (let i = 0; i < parts.length; i++) if (partPresent(mech, i)) total += parts[i].hitWeight;
  if (total <= 0) return damageMech(sim, mech, mech.def.corePart, amount, shooter, sx, sz, mech.x, mech.def.aimY, mech.z);
  for (let i = 0; i < parts.length && mech.alive; i++) {
    const w = parts[i].hitWeight;
    if (w <= 0 || !partPresent(mech, i)) continue;
    if (damageMech(sim, mech, i, (amount * w) / total, shooter, sx, sz, mech.x, parts[i].cy, mech.z)) return true;
  }
  return false;
}
