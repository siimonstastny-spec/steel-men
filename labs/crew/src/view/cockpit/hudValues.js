// STEEL MEN: Crew - block C32: readouts of the own mech shared by the glass HUD, the control targets, the mask console's
// missile lights and its weapons screen (one definition of "ready missiles" / "legs health"). Read only, no allocation:
// results go into caller-owned objects.

import { WEAPON_KIND } from '../../sim/world.js';
import { auxStatus, auxWeaponOf } from '../../sim/auxWeapons.js';   // [C85] torso / legs slots
import { ACT_KIND, activeOf, activeStatus } from '../../sim/activeAbilities.js';   // [C86] active abilities on the slots
import { COCKPIT_CAMO_FIGURE } from '../../config.js';

/**
 * [C37] Path of the Venus cloak outline (head, torso trapezoid, legs; COCKPIT_CAMO_FIGURE drawing units x k) at x, y
 * (the drawing's anchor) into ctx; the caller strokes it
 */
export function camoFigurePath(ctx, x, y, k, F = COCKPIT_CAMO_FIGURE) {
  ctx.beginPath();
  ctx.arc(x, y + F.headY * k, F.headR * k, 0, Math.PI * 2);
  ctx.moveTo(x - F.shoulderX * k, y + F.shoulderY * k);
  ctx.lineTo(x + F.shoulderX * k, y + F.shoulderY * k);
  ctx.lineTo(x + F.hipX * k, y + F.hipY * k);
  ctx.lineTo(x - F.hipX * k, y + F.hipY * k);
  ctx.closePath();
  ctx.moveTo(x - F.legX * k, y + F.hipY * k); ctx.lineTo(x - F.legX * k, y + F.footY * k);
  ctx.moveTo(x + F.legX * k, y + F.hipY * k); ctx.lineTo(x + F.legX * k, y + F.footY * k);
}

/**
 * Missiles of the own mech: total = magazine places of every living missile arm (1 for an arm without a magazine),
 * ready = loaded and not reloading. No missile arm: total = living weapon arms (not shields / fists without a cooldown
 * state count as ready too), ready = those ready to fire; out.missiles tells which.
 * @param {object} p   sim mech (sim.player)
 * @param {{ ready: number, total: number, missiles: boolean }} out
 */
export function missileReadout(p, out) {
  let ready = 0, total = 0, armsReady = 0, armsTotal = 0;
  for (let i = 0; i < p.arms.length; i++) {
    const arm = p.arms[i];
    if (!arm.alive) continue;
    const w = arm.weapon;
    const loaded = arm.reloadTimer <= 0 && !p.overheated;
    armsTotal++;
    if (loaded && arm.cooldown <= 0) armsReady++;
    if (w.kind !== WEAPON_KIND.missile) continue;
    if (w.magazine > 0) { total += w.magazine; if (loaded) ready += arm.ammo; }
    else { total++; if (loaded && arm.cooldown <= 0) ready++; }
  }
  out.missiles = total > 0;
  out.ready = out.missiles ? ready : armsReady;
  out.total = out.missiles ? total : armsTotal;
  return out;
}

/** Health share 0..1 of the own legs (def.legParts; a mech without leg parts = 1) */
export function legsShare(p) {
  const legs = p.def.legParts;
  if (!legs || legs.length === 0) return 1;
  let hp = 0, max = 0;
  for (let i = 0; i < legs.length; i++) {
    const k = legs[i];
    hp += Math.max(0, p.partHp[k]);
    max += p.def.parts[k].hp;
  }
  return max > 0 ? hp / max : 1;
}

/** [C44] Armour share 0..1 of the own mech: remaining hit points of all parts / their full hit points */
export function armorShare(p) {
  const parts = p.def.parts;
  let hp = 0, max = 0;
  for (let i = 0; i < parts.length; i++) {
    hp += Math.max(0, p.partHp[i]);
    max += parts[i].hp;
  }
  return max > 0 ? hp / max : 1;
}

/**
 * [C83] The shield every HUD shows (one definition): the reactor shield (C4) + the personal part shield + the area shield
 * this mech bears itself (an ally's area shield protecting it is not counted). value / max in HP into `out`.
 * @param {object} p  sim mech
 * @param {{ value: number, max: number }} out
 */
export function shieldReadout(p, out) {
  out.value = Math.max(0, p.shield) + Math.max(0, p.partShield ?? 0) + Math.max(0, p.areaShield ?? 0);
  out.max = Math.max(0, p.shieldMax) + Math.max(0, p.partShieldMax ?? 0) + Math.max(0, p.areaShieldMax ?? 0);
  return out;
}

/**
 * [C83] Top of a HUD's shield scale for a mech: the reactor shield's top (world.shield.max x the highest capacity
 * factor - what GlassHud / InstrumentPainter compute as shieldTop) + the full part and area shield of its definition
 */
export function shieldTopOf(reactorTop, p) {
  const ab = p.def?.abilities;
  return reactorTop + (ab ? ab.shieldFull + ab.areaFull : 0);
}

/**
 * [C85] Torso (k = 0) / legs (k = 1) slot of the own mech for the HUDs: weapon = the slot weapon (null = empty slot or
 * a C86 ability), status = AUX_STATUS, ammo / maxAmmo = volleys left / per life, cooldown = s left. Into `out`.
 * @param {object|null} rules  sim.world.aux
 * @param {object} p  sim mech
 * @param {number} k
 * @param {{ weapon: object|null, status: number, ammo: number, maxAmmo: number, cooldown: number }} out
 */
export function auxReadout(rules, p, k, out) {
  const w = auxWeaponOf(p, k);
  const s = p.aux ? p.aux[k] : null;
  out.weapon = w;
  out.status = auxStatus(rules, p, k);
  out.ammo = w && s ? s.ammo : 0;
  out.maxAmmo = w ? w.ammo : 0;
  out.cooldown = w && s ? Math.max(0, s.cooldown) : 0;
  return out;
}

/**
 * [C86] Active ability of the own mech's torso (k = 0) / legs (k = 1) slot for the HUDs: ability = the prepared ability
 * (null = none / a weapon there), kind = ACT_KIND, status = ACT_STATUS, cooldown = s left, active = s left of the running
 * cloak / jump / charge. Into `out`.
 * @param {object|null} R  sim.world.act
 */
export function activeReadout(R, p, k, out) {
  const a = activeOf(R, p, k);
  out.ability = a;
  out.kind = a ? a.kind : 0;
  out.status = activeStatus(R, p, k);
  const s = p.aux ? p.aux[k] : null;
  out.cooldown = a && s ? Math.max(0, s.cooldown) : 0;
  out.active = !a ? 0 : a.kind === ACT_KIND.CLOAK ? Math.max(0, p.cloak)
    : p.actSlot === k && p.actMove !== 0 ? Math.max(0, p.actDur - p.actT) : 0;
  return out;
}

/** `count` lit of `slots` for a share 0..1 (any value above zero lights at least one) */
export function litOf(share, slots) {
  if (!(share > 0)) return 0;
  return Math.max(1, Math.min(slots, Math.round(share * slots)));
}
