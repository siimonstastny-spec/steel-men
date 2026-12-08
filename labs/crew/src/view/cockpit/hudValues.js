// STEEL MEN: Crew - block C32: readouts of the own mech shared by the glass HUD, the control targets, the mask console's
// missile lights and its weapons screen (one definition of "ready missiles" / "legs health"). Read only, no allocation:
// results go into caller-owned objects.

import { WEAPON_KIND } from '../../sim/world.js';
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

/** `count` lit of `slots` for a share 0..1 (any value above zero lights at least one) */
export function litOf(share, slots) {
  if (!(share > 0)) return 0;
  return Math.max(1, Math.min(slots, Math.round(share * slots)));
}
