// STEEL MEN: Crew - arm SET a mech model draws (block C71). The attack clips are chosen by the part set of the arm the
// model really draws (as RTS MechAnimator.attack(weapon.part.set, ...)), not by the Crew weapon type. Pure (no three.js,
// no DOM): reads what ModelLibrary resolved for the model (MechType.v2.parts = src/view/assets/MechV2.js resolveV2Parts,
// the ONE rule for which part a slot draws: loadout '<Set>.arm', bot '@<type>' -> factions.<f>.weaponArms, Basic / none /
// no V2 file -> the faction's Basic file). No second copy of that rule here.
//
//   armSetOf(model.mechType, 'armL') -> 'HammerHand' | 'Basic' | null (null = not a V2 type: the animator uses the type)
//   setOfPart('KatanaSword.arm') -> 'KatanaSword'; setOfPart(null) / setOfPart('Basic.arm') -> 'Basic'
//
// Every view passes the result to MechAnimator.setWeapons(typeL, typeR, setL, setR): MechsView (bots, opponents, spectator)
// and cockpit/AnimArms (own arms) - the cockpit and the others see the same clips.
import { ANIM_SETS } from '../../config/anim.js';   // until config.js re-exports it

const SEP = '.';

/** Set of a part id ('<Set>.<section>'); missing / Basic -> the Basic set */
export function setOfPart(id) {
  if (typeof id !== 'string' || id === '' || id.startsWith('@')) return ANIM_SETS.basicSet;
  const i = id.lastIndexOf(SEP);
  return i > 0 ? id.slice(0, i) : id;
}

/**
 * Set of the arm a MechType draws on a Crew side ('armL' | 'armR'): the resolved V2 part of the slot; drawn with the Basic
 * file (a Basic part, a part without a V2 file, a file that failed to load) -> the Basic set; no V2 parts -> null.
 */
export function armSetOf(mechType, side) {
  const p = mechType?.v2?.parts?.[side];
  if (!p) return null;
  return p.basic || p.fallback ? ANIM_SETS.basicSet : setOfPart(p.part);
}
