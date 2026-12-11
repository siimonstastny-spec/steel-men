// STEEL MEN: Crew - weapon name shown in the HUD (block C70): the name of the arm part (same as in the workshop / hangar),
// else the name of the simulation type (test arenas, old balance.weapons ids). Used by Hud.js, GlassHud.js, InstrumentPainter.js.
import { ARENA_HUD } from '../config.js';
import { t } from '../i18n/i18n.js';
import { weaponPartName, weaponSetOf, ellipsize } from '../ui/HangarFormat.js';

/**
 * @param weapon  the arm's simulation weapon (arm.weapon: id w_<Set>, type)
 * @param place   key of ARENA_HUD.weaponNameMaxChars ('frame' | 'glass' | 'console'): the name is cut to that length
 */
export function hudWeaponName(weapon, place) {
  const set = weaponSetOf(weapon);
  const name = (set !== null && !ARENA_HUD.weaponNameFromTypeSets.includes(set) ? weaponPartName(weapon) : null)
    ?? t(`arena.weapon.${ARENA_HUD.weaponLabelByType[weapon.type] ?? ARENA_HUD.weaponLabelFallback}`);
  return ellipsize(name, ARENA_HUD.weaponNameMaxChars[place]);
}
