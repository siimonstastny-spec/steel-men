// STEEL MEN: Crew - part damage of mechs (player and AI alike). Parts and roles come from MECH_SHAPE.parts, HP from
// balance.mechs.<id>.parts, rules from balance.damage:
//   leg  - damaged legs slow the mech (and its leg turning); both destroyed = it stands, can still twist and fire;
//          a destroyed leg stays as a stump, hits on it go to the core at destroyedLegTransfer
//   arm  - destroyed = falls off with its weapons (gone from hit tests, weapons stop); C60, world rule armBreaks
//          (Defense, mech.armsBreak): it breaks instead - stays (hits on it go to the core), weapons stop until the
//          service at the building (service.js) brings it back
//   core - destroyed = mech destroyed (wreck)
// Arm shield (block C8): a mount with def.mounts[i].shieldHp > 0 (a workshop shield arm) covers its side's front - a hit
// on the core or on that arm from within balance.damage.armShieldHalfConeDeg of the torso front turned armShieldSideDeg
// towards the arm first loses shieldAbsorb x damage into mech.armShieldHp[i] (after the energy shield). No recharge.
// Block C24: a monster attack from inside that cone is blocked completely (damageMechByMonster).

import { EV } from './events.js';
import { angleDiff, lerp, yawOf } from './math.js';
import { resetLock } from './lock.js';
import { groundAt } from './barriers.js';   // [C68] sunken bunker floor / ramps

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

/** mech.hp = the sum of its parts' HP (C60: exported for the service's repair, service.js) */
export function sumHp(mech) {
  let hp = 0;
  const p = mech.partHp;
  for (let i = 0; i < p.length; i++) if (p[i] > 0) hp += p[i];
  mech.hp = hp;
}

/**
 * A part still takes hits (an arm shot off is gone; leg stumps and the core stay). C60: with the world rule armBreaks
 * (mech.armsBreak, Defense) a broken arm stays on the mech and takes hits too (damageMech passes them on to the core).
 */
export function partPresent(mech, partIndex) {
  return mech.partHp[partIndex] > 0 || mech.armsBreak === true || mech.def.parts[partIndex].role !== 'arm';
}

/** The shooting mech when it is on the other team than the hit mech (stats: kills / damageDealt / parts), else null */
function enemyShooter(sim, mech, shooter) {
  const s = shooter >= 0 ? sim.mechs[shooter] : null;
  return s && s.team !== mech.team ? s : null;
}

/** Block C15: a destroyed enemy part by role (leg / core = torso / arm) plus the total partsDestroyed */
function countPart(stats, role) {
  stats.partsDestroyed++;
  if (role === 'leg') stats.partsLegs++;
  else if (role === 'arm') stats.partsArm++;
  else stats.partsTorso++;
}

function destroyMech(sim, mech, killer) {
  mech.alive = false;
  mech.speed = 0;
  mech.deathTick = sim.tick;
  mech.killer = killer;
  resetLock(mech);   // a wreck locks nothing (HUD / radar / missiles read lockState)
  const e = sim.events.push(EV.MECH_DESTROYED, mech.index, 0, 0, mech.x, 0, mech.z);
  if (e) e.d = killer;
  const k = enemyShooter(sim, mech, killer);
  if (k) k.stats.kills++;
  sim.checkRoundEnd();
}

/** Below this ground distance (m) between the source and the mech the hit has no direction (no arm shield) */
const NO_DIRECTION = 1e-3;

/**
 * The mount whose arm shield covers a hit from (sx, sz) on part pi (pi < 0 = any part: block C24 monster attacks), or -1.
 * Cover = the shield has HP, its arm is attached, the part is the core or the shield's own arm, and the source lies
 * within balance.damage.armShieldHalfConeDeg of the torso front turned armShieldSideDeg towards that arm.
 */
export function armShieldCover(sim, mech, pi, sx, sz) {
  const def = mech.def;
  if (!def.hasArmShield) return -1;
  const dx = sx - mech.x, dz = sz - mech.z;
  if (dx * dx + dz * dz < NO_DIRECTION * NO_DIRECTION) return -1;
  const rel = angleDiff(mech.legYaw + mech.twist, yawOf(dx, dz));   // source relative to the torso front (+ = left)
  const d = sim.world.damage;
  for (let i = 0; i < def.mounts.length; i++) {
    const mt = def.mounts[i];
    if (!(mech.armShieldHp[i] > 0) || mech.partHp[mt.part] <= 0) continue;     // none / broken / the arm is gone
    if (pi >= 0 && pi !== def.corePart && pi !== mt.part) continue;           // covers the core and its own arm
    if (Math.abs(angleDiff(mt.shieldSide * d.armShieldSide, rel)) > d.armShieldHalfCone) continue;
    return i;   // one shield per hit
  }
  return -1;
}

/** Arm shield i loses `amount` HP; ARM_SHIELD_BROKEN when that empties it */
function drainArmShield(sim, mech, i, amount, hx, hy, hz) {
  const hp = mech.armShieldHp[i];
  const taken = Math.min(hp, amount);
  mech.armShieldHp[i] = hp - taken;
  if (taken > 0 && mech.armShieldHp[i] <= 0) {
    mech.armShieldHp[i] = 0;
    sim.events.push(EV.ARM_SHIELD_BROKEN, i, mech.index, 0, hx, hy, hz);
  }
  return taken;
}

/**
 * Arm shield in front of a hit on part pi from (sx, sz): takes its share into its own HP. Returns the damage absorbed.
 */
function armShieldAbsorb(sim, mech, pi, dmg, shooter, sx, sz, hx, hy, hz) {
  const i = armShieldCover(sim, mech, pi, sx, sz);
  if (i < 0) return 0;
  const absorbed = Math.min(mech.armShieldHp[i], dmg * mech.def.mounts[i].shieldAbsorb);
  const e = sim.events.push(EV.ARM_SHIELD_HIT, i, mech.index, absorbed, hx, hy, hz);
  if (e) e.d = shooter;
  drainArmShield(sim, mech, i, absorbed, hx, hy, hz);
  return absorbed;
}

/** damageMechByMonster results besides a blocking mount index (>= 0) */
export const MONSTER_HIT = Object.freeze({ HIT: -1, NONE: -2 });

/**
 * Block C24: a monster's strike or projectile on a mech, from (sx, sz) (the monster / where the projectile was fired),
 * hit point (hx, hy, hz). An arm shield covering that direction (armShieldCover, any part) blocks it completely: the
 * mech takes nothing (its energy shield neither), the shield loses drain x amount (MONSTER_BLOCKED). Otherwise a part
 * picked by balance.damage.hitWeights (the simulation's rng) takes it through damageMech (energy shield first).
 * part >= 0 = that part (a projectile's hit box). Returns the blocking mount index, MONSTER_HIT.HIT (damage went
 * through) or MONSTER_HIT.NONE (a wreck, spawn protection or a decided round: nothing happened).
 */
export function damageMechByMonster(sim, mech, amount, drain, slot, sx, sz, hx, hy, hz, part = -1) {
  if (!mech.alive || !(amount > 0) || sim.winnerTeam >= 0 || mech.protect > 0) return MONSTER_HIT.NONE;
  const blocker = armShieldCover(sim, mech, -1, sx, sz);
  if (blocker >= 0) {
    const drained = drain > 0 ? drainArmShield(sim, mech, blocker, amount * drain, hx, hy, hz) : 0;
    const e = sim.events.push(EV.MONSTER_BLOCKED, mech.index, blocker, drained, hx, hy, hz);
    if (e) { e.d = slot; e.u = sx; e.v = sz; }
    return blocker;
  }
  let pi = part >= 0 && part < mech.def.parts.length ? part : -1;
  if (pi < 0) {
    const parts = mech.def.parts;
    let total = 0;
    for (let i = 0; i < parts.length; i++) if (partPresent(mech, i)) total += parts[i].hitWeight;
    pi = mech.def.corePart;
    let roll = sim.rng.next() * total;
    for (let i = 0; i < parts.length && total > 0; i++) {
      const w = partPresent(mech, i) ? parts[i].hitWeight : 0;
      if (w <= 0) continue;
      roll -= w;
      if (roll < 0) { pi = i; break; }
    }
  }
  damageMech(sim, mech, pi, amount, -1, sx, sz, hx, hy, hz);
  return MONSTER_HIT.HIT;
}

/**
 * Damage to one part of a mech. shooter = mech index (-1 = turret / unknown), (sx, sz) = where the shot came from,
 * (hx, hy, hz) = hit point. Returns true when the mech was destroyed by this hit.
 */
export function damageMech(sim, mech, partIndex, amount, shooter, sx, sz, hx, hy, hz) {
  // a decided round is final (block C4b): shots still in the air during roundEndDelay hurt nobody; a mech just respawned
  // in the Defense mode (block C24, mech.protect s) cannot be damaged
  if (!mech.alive || !(amount > 0) || sim.winnerTeam >= 0 || mech.protect > 0) return false;
  const def = mech.def;
  let pi = partIndex;
  let dmg = amount;
  // energy shield (block C4): absorbs a share of the hit while it lasts; any hit delays its recharge
  const sh = sim.world.shield;
  mech.shieldDelay = sh.regenDelay;
  if (mech.shield > 0) {
    const absorbed = Math.min(mech.shield, dmg * sh.absorb);
    mech.shield -= absorbed;
    dmg -= absorbed;
    const se = sim.events.push(EV.SHIELD_HIT, partIndex, mech.index, absorbed, hx, hy, hz);
    if (se) se.d = shooter;
    if (mech.shield <= 0) { mech.shield = 0; sim.events.push(EV.SHIELD_DOWN, 0, mech.index, 0, hx, hy, hz); }
    if (!(dmg > 0)) return false;
  }
  if (def.hasArmShield) {   // block C8: a shield arm covering this side takes its share first
    dmg -= armShieldAbsorb(sim, mech, pi, dmg, shooter, sx, sz, hx, hy, hz);
    if (!(dmg > 0)) return false;
  }
  if (mech.partHp[pi] <= 0) {
    // a destroyed part passes damage on to the core (leg stumps only partly)
    if (def.parts[pi].role === 'leg') dmg *= sim.world.damage.destroyedLegTransfer;
    pi = def.corePart;
  }
  const applied = dmg < mech.partHp[pi] ? dmg : mech.partHp[pi];
  mech.partHp[pi] -= dmg;
  mech.lastHitTick = sim.tick;
  mech.lastHitBy = shooter;   // block C20: the AI of a free-for-all turns on who hits it (MechBrain.perceive)
  const e = sim.events.push(EV.HIT_MECH, mech.index, pi, applied, hx, hy, hz);
  if (e) { e.d = shooter; e.u = sx; e.v = sz; }

  mech.stats.damageTaken += applied;
  const enemy = enemyShooter(sim, mech, shooter);
  if (enemy) enemy.stats.damageDealt += applied;

  const destroyed = mech.partHp[pi] <= 0;
  if (destroyed) mech.partHp[pi] = 0;
  sumHp(mech);
  if (def.parts[pi].role === 'leg') updateMobility(mech, sim.world.damage);   // every leg hit slows the mech
  if (!destroyed) return false;
  const pe = sim.events.push(EV.PART_DESTROYED, mech.index, pi, 0, mech.x, 0, mech.z);
  if (pe) {
    pe.d = shooter;
    if (mech.armsBreak === true && def.parts[pi].role === 'arm') pe.u = 1;   // C60: broken, stays on the mech
  }
  if (enemy) countPart(enemy.stats, def.parts[pi].role);
  mech.stats.partsLost++;   // [C33] own part lost, whoever destroyed it (achievements "untouched")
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
  const gy = groundAt(sim.world.arena, mech.x, mech.z);   // [C68] event points on the bunker floor / ramp
  if (total <= 0) return damageMech(sim, mech, mech.def.corePart, amount, shooter, sx, sz, mech.x, mech.def.aimY + gy, mech.z);
  for (let i = 0; i < parts.length && mech.alive; i++) {
    const w = parts[i].hitWeight;
    if (w <= 0 || !partPresent(mech, i)) continue;
    if (damageMech(sim, mech, i, (amount * w) / total, shooter, sx, sz, mech.x, parts[i].cy + gy, mech.z)) return true;
  }
  return false;
}
