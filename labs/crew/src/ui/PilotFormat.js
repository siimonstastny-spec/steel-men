// STEEL MEN: Crew - HTML helpers of the pilot screens (block C14): faction emblem, pilot card, the "pilot · faction" heading of the
// hangar / workshop. [C15] level and XP bar from the pilot's XP (src/progression). Texts only through i18n t(key); faction names fall back to the RTS race name / the id (HangarFormat.tr).
import { PILOT_UI } from '../config/pilots.js';
import { t } from '../i18n/i18n.js';
import { esc, tr } from './HangarFormat.js';
import { levelFromXp } from '../progression/progression.js';   // [C15]

/** Faction name without a loaded catalog too (loadout.faction.<id>, else the RTS race name, else the id) */
export const pilotFactionName = (id, catalog = null) => (id ? tr(`loadout.faction.${id}`, catalog?.factions[id]?.name ?? id) : '');

/** Faction description (pilot.faction.<id>.desc; empty when the key is missing) */
export const pilotFactionDesc = (id) => tr(`pilot.faction.${id}.desc`, '');

/** Emblem of a faction: a badge in the faction colour (catalog.factions[id].neon) with the first letter of its name */
export function factionEmblem(id, catalog = null, extraClass = '') {
  const name = pilotFactionName(id, catalog);
  const color = catalog?.factions[id]?.neon;
  const style = color ? ` style="--pilot-color: ${esc(color)}"` : '';
  return `<span class="pilot-emblem ${extraClass}"${style} aria-hidden="true">${esc(name.charAt(0) || '?')}</span>`;
}

/**
 * [C15] Level and XP of a pilot: { level, share (0..1 of the current level step), xpInLevel, xpForNext, maxed, xp }.
 * progression = cleaned data/progression.json (hangarDataNow().progression); without it (still loading): level PILOT_UI.level.
 */
export function pilotXpInfo(pilot, progression = null) {
  const xp = pilot?.xp ?? 0;
  if (!progression) return { level: PILOT_UI.level, share: PILOT_UI.xpShare, xpInLevel: 0, xpForNext: 0, maxed: false, xp };
  const l = levelFromXp(progression, xp);
  return { ...l, share: l.maxed ? 1 : (l.xpForNext > 0 ? l.xpInLevel / l.xpForNext : 0), xp };
}

/** Level of a pilot ([C15] from its XP; PILOT_UI.level while the data is loading) */
export const pilotLevel = (pilot, progression = null) => pilotXpInfo(pilot, progression).level;

/** XP bar: share 0..1 of the current level step; title = "xpInLevel / xpForNext XP" (tooltip) */
export const xpBarHtml = (share = PILOT_UI.xpShare, title = '') =>
  `<span class="pilot-xp" data-role="pilot-xp"${title ? ` title="${esc(title)}"` : ''}><i style="width: ${Math.round(Math.min(1, Math.max(0, share)) * PILOT_UI.percentScale)}%"></i></span>`;

/** [C15] "120 / 264 XP" of the current level step ("max." at the cap) */
export const xpProgressText = (info) => (info.maxed ? t('xp.maxed') : t('xp.progress', { xp: info.xpInLevel, next: info.xpForNext }));

/** Level line + XP bar of a pilot (card, pilots screen) */
export function pilotLevelHtml(pilot, catalog = null, progression = null) {
  const info = pilotXpInfo(pilot, progression);
  return `<small>${esc(pilotFactionName(pilot.faction, catalog))} · ${t('pilot.level', { n: info.level })}</small>
      ${xpBarHtml(info.share, progression ? xpProgressText(info) : '')}`;
}

/** Inline card of a pilot: emblem, name, faction, level, XP bar (home screen) */
export function pilotCardHtml(pilot, catalog = null, progression = null) {
  if (!pilot) return `<span class="pilot-card-body"><b>${t('pilot.none')}</b><small>${t('pilot.createHint')}</small></span>`;
  return `${factionEmblem(pilot.faction, catalog)}
    <span class="pilot-card-body"><b>${esc(pilot.name)}</b>
      ${pilotLevelHtml(pilot, catalog, progression)}</span>`;
}

/** Small heading part of the hangar / workshop: "name · faction" of the active pilot ('' without a pilot) */
export function pilotHeadHtml(pilot, catalog = null) {
  if (!pilot) return '';
  return `<span class="pilot-head">${factionEmblem(pilot.faction, catalog, 'small')}<span>${esc(pilot.name)} · ${esc(pilotFactionName(pilot.faction, catalog))}</span></span>`;
}
