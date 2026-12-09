// STEEL MEN: Crew - text and HTML helpers shared by the hangar, missions and workshop screens (block C6).
// All texts go through i18n t(key); a part / mission name without a key falls back to a readable form of its id
// (GattlingGun -> Gattling Gun), so new RTS parts show up in the workshop before they are translated.
import { WORKSHOP_UI } from '../config/loadout.js';
import { t } from '../i18n/i18n.js';

export const esc = (s) => String(s).replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

/** t(key), or `fallback` when the key has no text (t returns the key itself then) */
export function tr(key, fallback, params) {
  const s = t(key, params);
  return s === key ? fallback : s;
}

/** 'GattlingGun' -> 'Gattling Gun', 'last_stand' -> 'Last stand' */
export function humanize(id) {
  const s = String(id).replace(/_/g, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export const partName = (part) => tr(`loadout.part.${part.set}`, humanize(part.set));
export const missionName = (m) => tr(`mission.${m.id}.name`, humanize(m.id));
export const missionDesc = (m) => tr(`mission.${m.id}.desc`, '');
export const factionName = (catalog, id) => tr(`loadout.faction.${id}`, catalog.factions[id]?.name ?? id);
export const slotName = (slot) => t(`loadout.slot.${slot}`);
/** [C15] Name of a part section (legs / torso / arm): the slot name, an arm = loadout.section.arm (fallback: humanized id) */
export const sectionName = (section) => (section === 'arm' ? tr('loadout.section.arm', humanize(section)) : slotName(section));export const weaponTypeName = (type) => tr(`loadout.weapon.${type}`, humanize(type));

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
