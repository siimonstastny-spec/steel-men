// STEEL MEN: Crew - the Defense match options as check boxes (block C78, user 2026-12-11): "building and upgrades",
// "death wipes upgrades and points" (only with building: greyed out without it), "respawn only between waves". On by
// default (ARENA_MENU.defenseOptions), remembered in settings.arena (Profile cleanArena). Shared by the battle screen
// (MainMenu, offline) and the network lobby (NetScreen: the host changes them, clients see them read-only).
// Keys = resolveMatch options = lobby / start payload fields (src/net/matchSetup.js DEFENSE_OPTION_KEYS).

import { ARENA_MENU } from '../config.js';
import { t } from '../i18n/i18n.js';

/** Option keys in display order (i18n: menu.defense.<key>, read-only on: menu.defense.<key>.on) */
export const DEFENSE_OPTION_ORDER = Object.freeze(Object.keys(ARENA_MENU.defenseOptions));

/** The Defense options of a saved battle setup (getArenaSetup) as resolveMatch / lobby options: { <key>: boolean } */
export function defenseOptions(setup) {
  const out = {};
  for (const k of DEFENSE_OPTION_ORDER) out[k] = typeof setup?.[k] === 'boolean' ? setup[k] : ARENA_MENU.defenseOptions[k];
  return out;
}

/**
 * Check boxes of the options (attribute data-defense-opt = key; `attr` other name for the lobby). readOnly: the options
 * that are on as a muted list (network client). deathWipe is disabled while building is off (it has nothing to wipe).
 */
export function defenseOptionsHtml(opts, readOnly, attr = 'data-defense-opt', hunter = false) {
  // [C105] Monster Hunter: only the options of ARENA_MENU.hunterOptions (no building; respawn between waves is a rule),
  // deathWipe is never greyed out there (points exist without building)
  const keys = hunter ? DEFENSE_OPTION_ORDER.filter((k) => ARENA_MENU.hunterOptions.includes(k)) : DEFENSE_OPTION_ORDER;
  const needsBuild = (k) => !hunter && k === 'defenseDeathWipe' && opts.defenseBuild !== true;
  if (readOnly) {
    const on = keys.filter((k) => opts[k] === true && !needsBuild(k));
    return on.map((k) => `<p class="menu-muted">${t(`menu.defense.${k}.on`)}</p>`).join('');
  }
  return keys.map((k) => {
    const off = needsBuild(k);
    // dimmed (menu.css has no style for a disabled row): the box alone greys out too faintly to see
    const dim = off ? ` aria-disabled="true" style="opacity:${ARENA_MENU.disabledOptionOpacity};cursor:not-allowed"` : '';
    return `<label class="setting-row check${off ? ' disabled' : ''}"${dim}><input type="checkbox" ${attr}="${k}"${opts[k] === true ? ' checked' : ''}${off ? ' disabled' : ''}><span>${t(`menu.defense.${k}`)}</span></label>`;
  }).join('');
}
