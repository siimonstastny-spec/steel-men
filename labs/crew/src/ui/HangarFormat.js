// STEEL MEN: Crew - text and HTML helpers shared by the hangar and workshop screens (block C6; [C90] the missions screen is gone).
// All texts go through i18n t(key); a part name without a key falls back to a readable form of its id
// (GunMini -> Gun Mini), so new RTS parts show up in the workshop before they are translated.
import { WORKSHOP_UI, LOADOUT_IDS } from '../config.js';
import { t } from '../i18n/i18n.js';
import { primaryRole, roleIcon } from '../loadout/roles.js';   // [C66] role badges

export const esc = (s) => String(s).replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

/** t(key), or `fallback` when the key has no text (t returns the key itself then) */
export function tr(key, fallback, params) {
  const s = t(key, params);
  return s === key ? fallback : s;
}

/** 'GunMini' -> 'Gun Mini', 'last_stand' -> 'Last stand' */
export function humanize(id) {
  const s = String(id).replace(/_/g, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

const PART_NAME_DEFAULT_SECTION = 'arm';
/**
 * Player name of a part: the RTS text partSet.<Set>.<section> (src/i18n/rts/parts.*.js, copied from the RTS by the sync,
 * user 2026-12-16), else the readable id. A part without a section (a derived weapon w_<Set>) is an arm part.
 */
export const partName = (part) => tr(`partSet.${part.set}.${part.section ?? PART_NAME_DEFAULT_SECTION}`, humanize(part.set));
/**
 * [C70] Name of the arm part a derived weapon came from (weapon id w_<Set> -> the same name as in the workshop / hangar),
 * or null for a weapon without a part (test arenas, old balance.weapons ids): the caller falls back to the type name.
 */
export function weaponPartName(weapon) {
  const set = weaponSetOf(weapon);
  return set === null ? null : partName({ set });
}

/** [C70] Set of the part a derived weapon (id w_<Set>) came from, or null (no part) */
export function weaponSetOf(weapon) {
  const id = weapon?.id;
  const prefix = LOADOUT_IDS.weaponPrefix;
  return typeof id === 'string' && id.startsWith(prefix) && id.length > prefix.length ? id.slice(prefix.length) : null;
}

/** [C70] `text` cut to `max` characters with an ellipsis (a name for a narrow place) */
export function ellipsize(text, max) {
  const s = String(text);
  return s.length <= max ? s : `${s.slice(0, Math.max(1, max - 1)).trimEnd()}…`;
}

export const factionName = (catalog, id) => tr(`loadout.faction.${id}`, catalog.factions[id]?.name ?? id);
export const slotName = (slot) => t(`loadout.slot.${slot}`);
/** [C15] Name of a part section (legs / torso / arm): the slot name, an arm = loadout.section.arm (fallback: humanized id) */
export const sectionName = (section) => (section === 'arm' ? tr('loadout.section.arm', humanize(section)) : slotName(section));
export const weaponTypeName = (type) => tr(`loadout.weapon.${type}`, humanize(type));

// ---------------------------------------------------------------------------------------------------------------- [C66] roles

/** Name of a role badge (i18n role.<id>; unknown id: humanized) */
export const roleName = (id) => tr(`role.${id}`, humanize(id));

/** Role badges (ids of src/loadout/roles.js loadoutRoles / mechRoles) as plain text: '⚔ Brawler · ▣ Heavy' ('' = none) */
export function roleText(catalog, ids) {
  return (ids ?? []).map((id) => `${roleIcon(catalog, id)} ${roleName(id)}`.trim()).join(' · ');
}

/** Role badges as HTML chips (class role-badge, styles in menu.css; title = the hint of the role) */
export function roleBadgesHtml(catalog, ids) {
  return (ids ?? []).map((id) => `<span class="role-badge" data-role-id="${esc(id)}" title="${esc(tr(`role.${id}.hint`, ''))}">`
    + `<i aria-hidden="true">${esc(roleIcon(catalog, id))}</i><span class="role-badge-name">${esc(roleName(id))}</span></span>`).join('');
}

/**
 * Shown name of a saved loadout: its own name, else the default name "<main role> <slot number>" ('Brawler 2'). The default is
 * only shown, never saved (it follows the language and the parts). saved = progress.slots[index] (null = an empty slot: '').
 */
export function savedLoadoutName(catalog, saved, index) {
  if (!saved) return '';
  if (typeof saved.name === 'string' && saved.name) return saved.name;
  const role = primaryRole(catalog, saved) ?? catalog?.config?.roles?.fallback ?? '';
  return t('workshop.slotNameDefault', { role: role ? roleName(role) : t('workshop.saveSlot', { n: index + 1 }), n: index + 1 });
}

/** No-break space between digit groups: "1 000" never wraps inside a button or a row (QA C16, 375 px) */
const MONEY_GROUP_SEPARATOR = ' ';

/** 12345 -> '12 345' (credits; the space is a no-break space) */
export function money(n) {
  const v = Math.round(n);
  const s = String(Math.abs(v));
  const g = WORKSHOP_UI.moneyGroupSize;
  let out = '';
  for (let i = 0; i < s.length; i++) out += (i > 0 && (s.length - i) % g === 0 ? MONEY_GROUP_SEPARATOR : '') + s[i];
  return v < 0 ? `-${out}` : out;
}

const num = (v) => {
  const p = 10 ** WORKSHOP_UI.statPrecision;
  const r = Math.round(v * p) / p;
  return Number.isInteger(r) ? String(r) : r.toFixed(WORKSHOP_UI.statPrecision);
};

/** Value of a summary row with its unit */
export const statText = (v, unit) => `${num(v)}${unit ? ` ${unit}` : ''}`;

/** Weapon of a summary as text: 'Rockets 107 dps' / 'empty' */
export function weaponText(w) {
  if (!w) return t('loadout.noWeapon');
  return `${weaponTypeName(w.type)}${w.bash ? ` (${t('loadout.bash')})` : ''} · ${num(w.dps)}`;
}

/** Rows of the current loadout summary (HTML): label + value */
export function summaryHtml(s) {
  const row = (key, value) => `<div class="st-row"><span>${t(`loadout.stat.${key}`)}</span><b>${value}</b></div>`;
  return [
    row('hp', num(s.hpTotal)),
    row('walk', statText(s.walk, 'm/s')),
    row('turn', statText(s.turn, '°/s')),
    row('dps', num(s.dps)),
    row('range', statText(s.range, 'm')),
    row('load', `<span class="${s.overloaded ? 'down' : ''}">${num(s.load)} / ${num(s.capacity)}</span>`),
    row('power', num(s.power)),
  ].join('') + (s.overloaded ? `<div class="st-note down">${t('loadout.warning.overload', { pct: Math.round((1 - s.overloadFactor) * WORKSHOP_UI.percentScale) })}</div>` : '');
}

/** Comparison rows (compareSummaries) as HTML: old -> new with green / red change ([C15 fix] no % from a base <= 0: the difference) */
export function compareHtml(rows) {
  return rows.map((r) => {
    const cls = r.better > 0 ? 'up' : (r.better < 0 ? 'down' : '');
    const sign = r.delta > 0 ? '+' : '';
    const change = r.pct === null ? `${sign}${num(r.delta)}` : `${sign}${Math.round(r.pct)}%`;
    const pct = r.better === 0 ? '' : ` <small>(${change})</small>`;
    return `<div class="st-row"><span>${t(`loadout.stat.${r.key}`)}</span>`
      + `<b class="${cls}">${statText(r.a, r.unit)} → ${statText(r.b, r.unit)}${pct}</b></div>`;
  }).join('');
}
