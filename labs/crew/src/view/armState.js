// STEEL MEN: Crew - block C60: the look's rule of a broken arm (Defense, world rule armBreaks), shared by MechsView (other
// mechs), ArenaView (own cockpit arms), HudCombat / GlassHud / InstrumentPainter (parts diagram). Pure reads of a sim mech,
// no three.js / DOM. The simulation's own rule is damage.js partPresent + arm.alive (keep both in step).

/**
 * Arm part pi of mech m is broken: kept on and hanging (Defense, m.armsBreak) - at 0 HP, or repaired above 0 but not
 * usable yet (its sim arm still dead until world.defense.service.armUsableAt). A torn-off arm (PvP) is never "broken".
 */
export function isArmBroken(m, pi) {
  if (m.armsBreak !== true || m.def.parts[pi].role !== 'arm') return false;
  if (!(m.partHp[pi] > 0)) return true;
  for (let i = 0; i < m.arms.length; i++) if (m.arms[i].mount?.part === pi && !m.arms[i].alive) return true;
  return false;
}

/** Part diagram state index of a broken arm (after 0 ok, 1 damaged, 2 critical, 3 destroyed) */
export const PART_STATE_BROKEN = 4;

/**
 * [C60 QA] i18n key of a dead arm in the weapon readouts (Hud, GlassHud*, InstrumentPainter, heavyScreens): in a world
 * where arms break (m.armsBreak, constant for the match) a dead arm is always broken, elsewhere always shot off - so the
 * readouts keep their one "lost" state and only pick its text once.
 */
export const weaponLostKey = (m) => (m?.armsBreak === true ? 'arena.hud.weaponBroken' : 'arena.hud.weaponDestroyed');
