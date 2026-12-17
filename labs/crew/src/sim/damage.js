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
// towards the arm first loses shieldAbsorb x damage into mech.armShieldHp[i] ([C147 round 2] BEFORE the energy shield;
// shieldAbsorb 1 since C147 = the whole covered hit). No recharge.
// Block C24: a monster attack from inside that cone is blocked completely (damageMechByMonster).
// Block C108: a shield raised by its arm's trigger (mech.shieldUp[i] >= damage.raisedCoverFrom) covers the torso front
// itself (no side turn) within raisedHalfConeDeg, the core and both arms, and takes max(absorb, raisedAbsorb); monster
// attacks from there are blocked as above. Lowered = the C8 rule unchanged.
// [C145] Steelfront only (steelfrontGrowth.js): while RAISED one stored arm shield HP holds armShieldScale damage (every arm
// shield holds data shield.capacity; lowered = the C8 pool, round 2), a raised shield takes shield.raisedAbsorb and
// covers the legs too (shield.raisedCoversLegs); every hit on a mech is divided by mech.growth (its
// parts, shields and pools grow with the match time - hidden: the stored numbers stay the base ones). Elsewhere growth 1,
// scale 1 = the old arithmetic exactly.
// [C147] User 2026-12-17: 'od toho je přeci štít, aby pokryl počáteční dmg' - every shield covers a hit FIRST: the shares
// are data and now all 1 (balance shield.absorb, damage.armShieldRaisedAbsorb, loadout armShield absorbMin/Max), so a hit
// goes whole into a covering arm shield, then whole into the reactor shield, and only what the empty shields leave reaches
// the armour. The part / area shields (C83) always took the whole hit. A share < 1 in data still works (the mechanism).
// [C147 round 2] User: 'nejdřív štít paže' - the arm shield (it stands in front of the mech) comes BEFORE the reactor
// shield, as for monster attacks; a hit the shields took whole still counts (shieldOnlyHit: lastHitBy, stats).
// Block C83 (passive part abilities, abilities.js): every hit carries a damage kind (DAMAGE_KIND, physical / energy).
// Order on a mech: evasion -> deflection (callers: ArenaSim, damageMechByMonster) -> arm shield (C8 / C108, covered hits)
// -> reactor shield (C4) -> personal part shield -> area shields of allies -> guard -> part HP.

import { EV } from './events.js';
import { absorbAreaShield, absorbPartShield, guardFactor, refreshAbilities, avoidHit, AVOID, AVOID_SRC } from './abilities.js';
import { angleDiff, lerp, yawOf } from './math.js';
import { resetLock } from './lock.js';
import { groundAt } from './barriers.js';   // [C68] sunken bunker floor / ramps
import { sideIgnoresHit } from './sides.js';   // [C92] campaign sides
import { noteMechHit } from './steelfrontAssist.js';   // [C148] Steelfront assists (leaf module)
import { armShieldScale, raisedAbsorbOf, raisedCoversLegs } from './steelfrontGrowth.js';   // [C145] Steelfront: giant arm shields, growth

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
/** [C145] Stored arm shield HP below this after a scaled drain = broken (float rest of hp x scale / scale) */
const BROKEN_SLACK = 1e-9;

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
  // [C108] a raised shield first: it stands in front of the torso (the view direction) and covers the core and both arms
  const raised = def.hasShieldRaise && mech.shieldRaise >= d.raisedCoverFrom;
  // [C145 round 2] Steelfront (shield.raisedCoversLegs): the raised shield covers the legs too
  const role = pi >= 0 ? def.parts[pi].role : '';
  if (raised && (pi < 0 || pi === def.corePart || role === 'arm' || (role === 'leg' && raisedCoversLegs(sim)))
    && Math.abs(rel) <= d.raisedHalfCone) {
    for (let i = 0; i < def.mounts.length; i++) {
      if (shieldRaisedAt(sim, mech, i)) return i;
    }
  }
  for (let i = 0; i < def.mounts.length; i++) {
    const mt = def.mounts[i];
    if (!(mech.armShieldHp[i] > 0) || mech.partHp[mt.part] <= 0) continue;     // none / broken / the arm is gone
    if (raised && shieldRaisedAt(sim, mech, i)) continue;                    // [C108] raised: no longer at the side
    if (pi >= 0 && pi !== def.corePart && pi !== mt.part) continue;           // covers the core and its own arm
    if (Math.abs(angleDiff(mt.shieldSide * d.armShieldSide, rel)) > d.armShieldHalfCone) continue;
    return i;   // one shield per hit
  }
  return -1;
}

/**
 * [C108] Is the arm shield of mount i raised far enough to cover (damage.raisedCoverFrom), with HP left and its arm
 * attached? (A raised shield covers the torso front within raisedHalfCone, the core and both arms: armShieldCover.)
 */
export function shieldRaisedAt(sim, mech, i) {
  const mt = mech.def.mounts[i];
  return mt.shieldRaise && mech.shieldUp[i] >= sim.world.damage.raisedCoverFrom && mech.armShieldHp[i] > 0
    && mech.partHp[mt.part] > 0;
}

/**
 * [C108, for C109] Does a RAISED arm shield of mech m cover an attack from (x, z) (any part)? The covering mount index or
 * -1 (no raised shield / outside its cone / broken). A covering passive (C8) shield does not count here: armShieldCover.
 */
export function raisedShieldCover(sim, m, x, z) {
  if (!m.def.hasShieldRaise || !(m.shieldRaise >= sim.world.damage.raisedCoverFrom)) return -1;
  const i = armShieldCover(sim, m, -1, x, z);
  return i >= 0 && shieldRaisedAt(sim, m, i) ? i : -1;
}

/** [C108] Share of a covered hit arm shield i takes: a raised shield at least damage.raisedAbsorb */
function shieldAbsorbOf(sim, mech, i) {
  const a = mech.def.mounts[i].shieldAbsorb;
  if (!shieldRaisedAt(sim, mech, i)) return a;
  const r = sim.world.damage.raisedAbsorb;
  const floor = r > a ? r : a;
  // [C145] Steelfront: shield.raisedAbsorb; [C147] never below the C108 floor (user: the shield covers the damage first -
  // data damage.armShieldRaisedAbsorb 1 = a covered hit goes whole into the shield whatever steelfront.json says)
  if (sim.steelfront) {
    const s = raisedAbsorbOf(sim, floor);
    return s > floor ? s : floor;
  }
  return floor;
}

/**
 * [C145 round 2] Damage one stored HP of arm shield i holds right now: Steelfront and RAISED = armShieldScale (the shield
 * holds shield.capacity); lowered (C8 side cover) or any other mode = 1. The stored HP (its share of the pool) is the same
 * in both states - the bar never jumps on raising / lowering, only the damage one HP holds changes.
 */
const shieldScaleNow = (sim, mech, i) => (sim.steelfront && shieldRaisedAt(sim, mech, i) ? armShieldScale(sim, mech, i) : 1);

/**
 * Arm shield i loses `amount` damage (ARM_SHIELD_BROKEN when that empties it); returns the damage it took. [C145] One
 * stored HP holds shieldScaleNow damage (Steelfront raised; 1 otherwise = HP and damage the same, as before).
 */
function drainArmShield(sim, mech, i, amount, hx, hy, hz) {
  const k = shieldScaleNow(sim, mech, i);
  const hp = mech.armShieldHp[i];
  const need = k === 1 ? amount : amount / k;
  const taken = need < hp ? need : hp;
  mech.armShieldHp[i] = hp - taken;
  if (k !== 1 && mech.armShieldHp[i] < BROKEN_SLACK) mech.armShieldHp[i] = 0;   // [C145] hp x k / k float rest
  if (taken > 0 && mech.armShieldHp[i] <= 0) {
    mech.armShieldHp[i] = 0;
    sim.events.push(EV.ARM_SHIELD_BROKEN, i, mech.index, 0, hx, hy, hz);
  }
  return k === 1 ? taken : taken * k;
}

/**
 * Arm shield in front of a hit on part pi from (sx, sz): takes its share into its own HP. Returns the damage absorbed.
 */
function armShieldAbsorb(sim, mech, pi, dmg, shooter, sx, sz, hx, hy, hz) {
  const i = armShieldCover(sim, mech, pi, sx, sz);
  if (i < 0) return 0;
  const k = shieldScaleNow(sim, mech, i);   // [C145] Steelfront raised: one stored HP holds k damage (1 otherwise)
  const room = k === 1 ? mech.armShieldHp[i] : mech.armShieldHp[i] * k;
  const absorbed = Math.min(room, dmg * shieldAbsorbOf(sim, mech, i));   // [C108] raised: more
  const e = sim.events.push(EV.ARM_SHIELD_HIT, i, mech.index, absorbed, hx, hy, hz);
  if (e) e.d = shooter;
  drainArmShield(sim, mech, i, absorbed, hx, hy, hz);
  return absorbed;
}

/** damageMechByMonster results besides a blocking mount index (>= 0); EVADED = block C83 evasion (no damage, no shield) */
export const MONSTER_HIT = Object.freeze({ HIT: -1, NONE: -2, EVADED: -3 });

/**
 * [C125 review] mech.killer of a mech destroyed by a monster (a strike, a projectile, a zone - every damageMechByMonster);
 * -1 = a turret / tower / unknown. Readers of mech.killer take only >= 0 as a mech (spectate, HUD); Steelfront pays
 * nothing for such a death (coordinator 2026-12-16: no presence money to the enemies nearby).
 */
export const KILLER_MONSTER = -2;

/**
 * Block C24: a monster's strike or projectile on a mech, from (sx, sz) (the monster / where the projectile was fired),
 * hit point (hx, hy, hz). An arm shield covering that direction (armShieldCover, any part) blocks it completely: the
 * mech takes nothing (its energy shield neither), the shield loses drain x amount (MONSTER_BLOCKED). Otherwise a part
 * picked by balance.damage.hitWeights (the simulation's rng) takes it through damageMech (energy shield first).
 * part >= 0 = that part (a projectile's hit box). Returns the blocking mount index, MONSTER_HIT.HIT (damage went
 * through) or MONSTER_HIT.NONE (a wreck, spawn protection or a decided round: nothing happened).
 * Block C83: kind = DAMAGE_KIND of the attack (-1 = a strike: balance.damage.kindByWeaponType.monsterStrike); avoid =
 * roll the mech's evasion first (MONSTER_HIT.EVADED); a projectile comes with avoid false (ArenaSim.onProjectileHit
 * rolled evasion and deflection already).
 * [C109] cover = false: no arm shield blocks it completely (the bites of a monster holding a knocked-down mech); the hit
 * goes through damageMech like any other (a covering arm shield still takes the covered hit there first, C147).
 */
export function damageMechByMonster(sim, mech, amount, drain, slot, sx, sz, hx, hy, hz, part = -1, kind = -1, avoid = true,
  cover = true) {
  if (!mech.alive || !(amount > 0) || sim.winnerTeam >= 0 || mech.protect > 0) return MONSTER_HIT.NONE;
  if (avoid && avoidHit(sim, mech, -1, AVOID_SRC.STRIKE, null, hx, hy, hz, sx, sz) === AVOID.EVADED) return MONSTER_HIT.EVADED;
  const dk = kind >= 0 ? kind : sim.world.damage.monsterStrikeKind;
  const blocker = cover ? armShieldCover(sim, mech, -1, sx, sz) : -1;
  if (blocker >= 0) {
    // [C145] Steelfront: the mech's growth (x1 elsewhere) as in damageMech; drainArmShield applies the shield's scale
    const g = mech.growth > 1 ? mech.growth : 1;
    const drained = drain > 0 ? drainArmShield(sim, mech, blocker, (amount * drain) / g, hx, hy, hz) : 0;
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
  if (damageMech(sim, mech, pi, amount, -1, sx, sz, hx, hy, hz, dk)) mech.killer = KILLER_MONSTER;   // [C125 review]
  return MONSTER_HIT.HIT;
}

/**
 * [C147 round 2] A hit the shields took whole (damageMech returns this): it still counts as a hit - the AI turns on the
 * shooter (lastHitBy / lastHitTick, C20), the stats count the damage (damageTaken / the enemy's damageDealt). Its event is
 * the shield's own (SHIELD_HIT / ARM_SHIELD_HIT, d = shooter); no HIT_MECH (the armour took nothing: no hit sparks, C147).
 * Returns false (the mech was not destroyed).
 */
function shieldOnlyHit(sim, mech, shooter, amount) {
  mech.lastHitTick = sim.tick;
  mech.lastHitBy = shooter;
  mech.stats.damageTaken += amount;
  const enemy = enemyShooter(sim, mech, shooter);
  if (enemy) enemy.stats.damageDealt += amount;
  return false;
}

/**
 * Damage to one part of a mech. shooter = mech index (-1 = turret / unknown), (sx, sz) = where the shot came from,
 * (hx, hy, hz) = hit point, kind = DAMAGE_KIND (block C83; 0 = physical). Returns true when the mech was destroyed by
 * this hit. Evasion / deflection are the caller's (abilities.js avoidHit) - this applies the damage.
 */
export function damageMech(sim, mech, partIndex, amount, shooter, sx, sz, hx, hy, hz, kind = 0) {
  // a decided round is final (block C4b): shots still in the air during roundEndDelay hurt nobody; a mech just respawned
  // in the Defense mode (block C24, mech.protect s) cannot be damaged
  if (!mech.alive || !(amount > 0) || sim.winnerTeam >= 0 || mech.protect > 0) return false;
  // [C92] campaign: a protected unit takes nothing, a neutral side's hits on the player's side do nothing, damageScale
  // (a boss's shield, training) scales every hit (1 in every other mode)
  if (mech.invulnerable || (shooter >= 0 && sideIgnoresHit(sim.mechs[shooter], mech))) return false;
  // [C98 QA C100] a begging campaign rival (campaign.js stepParley): who hit it, before any shield absorbs the hit
  if (mech.parleying === true) { mech.parleyHitBy = shooter; mech.parleyHitTick = sim.tick; }
  // [C148] Steelfront assists: who hit it (before any shield - a hit a shield took counts too, C147); enemies only
  if (sim.steelfront && shooter >= 0 && sim.mechs[shooter] && sim.mechs[shooter].team !== mech.team) noteMechHit(sim, mech.index, shooter);
  if (mech.damageScale !== 1) {
    amount *= mech.damageScale;
    if (!(amount > 0)) return false;
  }
  // [C145] Steelfront: every HP pool of the mech is x growth (steelfrontGrowth.js) = every hit / growth; the stored
  // numbers stay the base ones (hidden). Undefined / 1 outside Steelfront = no change.
  if (mech.growth > 1) amount /= mech.growth;
  // [C99] campaign group damageOut (campaignPlan.js): the shooter's hits x it (undefined outside the campaign = no change)
  const out = shooter >= 0 ? sim.mechs[shooter]?.damageOut : undefined;
  if (out !== undefined && out !== 1) {
    amount *= out;
    if (!(amount > 0)) return false;
  }
  const def = mech.def;
  const ab = def.abilities;   // block C83
  mech.regenIdle = 0;         // any hit (absorbed ones too) restarts the self-repair's quiet time
  mech.regenHitTick = sim.tick;
  let pi = partIndex;
  let dmg = amount;
  // energy shield (block C4): any hit delays its recharge
  const sh = sim.world.shield;
  mech.shieldDelay = sh.regenDelay;
  // [C147 round 2] user: 'nejdřív štít paže' - a covering arm shield (C8 side / C108 raised) stands in front of the mech and
  // takes the covered hit FIRST (as a monster's attack, damageMechByMonster); the reactor shield takes what it leaves and
  // every hit the arm shield does not cover
  if (def.hasArmShield) {
    const a = armShieldAbsorb(sim, mech, pi, dmg, shooter, sx, sz, hx, hy, hz);
    dmg -= a;
    if (!(dmg > 0)) return shieldOnlyHit(sim, mech, shooter, amount);
  }
  if (mech.shield > 0) {
    const absorbed = Math.min(mech.shield, dmg * sh.absorb);
    mech.shield -= absorbed;
    dmg -= absorbed;
    const se = sim.events.push(EV.SHIELD_HIT, partIndex, mech.index, absorbed, hx, hy, hz);
    if (se) se.d = shooter;
    if (mech.shield <= 0) { mech.shield = 0; sim.events.push(EV.SHIELD_DOWN, 0, mech.index, 0, hx, hy, hz); }
    if (!(dmg > 0)) return shieldOnlyHit(sim, mech, shooter, amount);
  }
  // block C83: personal part shield, then the area shields of allied bearers in range (the mech's own too)
  if (mech.partShield > 0) {
    dmg = absorbPartShield(sim, mech, dmg, kind, shooter, partIndex, hx, hy, hz);
    if (!(dmg > 0)) return shieldOnlyHit(sim, mech, shooter, amount);
  }
  dmg = absorbAreaShield(sim, mech, dmg, kind, shooter, partIndex, hx, hy, hz);
  if (!(dmg > 0)) return shieldOnlyHit(sim, mech, shooter, amount);
  const shielded = amount - dmg;   // [C147 round 2] what the shields took (counted in the stats below)
  if (ab.guard.length > 0) {   // block C83: guard of living parts (x 1 = no change)
    const g = guardFactor(mech, kind);
    if (g !== 1) dmg *= g;
  }
  if (mech.partHp[pi] <= 0) {
    // a destroyed part passes damage on to the core (leg stumps only partly)
    if (def.parts[pi].role === 'leg') dmg *= sim.world.damage.destroyedLegTransfer;
    pi = def.corePart;
  }
  if (mech.minCoreShare > 0 && pi === def.corePart) {   // [C92] training: the core keeps its floor (0 in every other mode)
    const room = mech.partHp[pi] - def.parts[pi].hp * mech.minCoreShare;
    if (dmg > room) dmg = room;
    if (!(dmg > 0)) return false;
  }
  const applied = dmg < mech.partHp[pi] ? dmg : mech.partHp[pi];
  mech.partHp[pi] -= dmg;
  mech.lastHitTick = sim.tick;
  mech.lastHitBy = shooter;   // block C20: the AI of a free-for-all turns on who hits it (MechBrain.perceive)
  const e = sim.events.push(EV.HIT_MECH, mech.index, pi, applied, hx, hy, hz);
  if (e) { e.d = shooter; e.u = sx; e.v = sz; }

  // [C147 round 2] the stats count what the shields took of this hit too (scoreboard, achievements: as before C147)
  mech.stats.damageTaken += applied + shielded;
  const enemy = enemyShooter(sim, mech, shooter);
  if (enemy) enemy.stats.damageDealt += applied + shielded;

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
  if (ab.any) refreshAbilities(mech);   // block C83: the lost part's shield / guard / ... share is gone at once
  return false;
}

/**
 * Damage without a known hit zone (splash, collisions - block C4): split over the parts still present by
 * balance.damage.hitWeights. Returns true when the mech was destroyed.
 */
export function damageMechSplit(sim, mech, amount, shooter, sx, sz, kind = 0) {
  if (!mech.alive || !(amount > 0)) return false;
  const parts = mech.def.parts;
  let total = 0;
  for (let i = 0; i < parts.length; i++) if (partPresent(mech, i)) total += parts[i].hitWeight;
  // [C68] event points on the bunker floor / ramp; [C86 review] + the height over it (a jump, a roof)
  const gy = groundAt(sim.world.arena, mech.x, mech.z) + mech.alt;
  if (total <= 0) return damageMech(sim, mech, mech.def.corePart, amount, shooter, sx, sz, mech.x, mech.def.aimY + gy, mech.z, kind);
  for (let i = 0; i < parts.length && mech.alive; i++) {
    const w = parts[i].hitWeight;
    if (w <= 0 || !partPresent(mech, i)) continue;
    if (damageMech(sim, mech, i, (amount * w) / total, shooter, sx, sz, mech.x, parts[i].cy + gy, mech.z, kind)) return true;
  }
  return false;
}
