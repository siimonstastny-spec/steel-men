// STEEL MEN: Crew - text / HTML helpers of the campaign screens (block C91). Texts only through i18n t(key); an id without a key
// falls back to a readable form of the id. Data loading shared by the campaign screens (ensureCampaignData).
//
//   const ctx = await ensureCampaignData();   // { data, catalog, portraits } (catalog null when the part data failed)
//   characterName('wendt'); chapterName('earth'); missionName('z1'); missionCode(mission); effectText(effect)
//   characterFaceHtml(character, { size }) / mercenaryFaceHtml(save, { size })
import { CAMPAIGN_DIFFICULTY, CAMPAIGN_FLAG_KEYS, CAMPAIGN_VIEW } from '../config/campaign.js';
import { PORTRAIT_IMAGE_BASE, PORTRAIT_VIEW } from '../config/portraits.js';
import { loadCampaign } from '../campaign/data.js';
import { loadPortraitCatalog } from '../portraits/data.js';
import { portraitFaceHtml } from '../portraits/html.js';
import { t } from '../i18n/i18n.js';
import { ensureHangarData } from './HangarContext.js';
import { esc, humanize, tr } from './HangarFormat.js';

/** The campaign data checked against the part catalog and the portraits (each screen calls it; the loads are shared) */
export async function ensureCampaignData() {
  const [hangar, portraits] = await Promise.all([ensureHangarData().catch(() => null), loadPortraitCatalog()]);
  const catalog = hangar?.catalog ?? null;
  const data = await loadCampaign({ catalog, portraits });
  return { data, catalog, portraits };
}

export const characterName = (id) => (id ? tr(`campaign.character.${id}.name`, humanize(id)) : '');
export const chapterName = (id) => tr(`campaign.chapter.${id}.name`, humanize(id));
export const chapterDesc = (id) => tr(`campaign.chapter.${id}.desc`, '');
export const missionName = (id) => tr(`campaign.mission.${id}.name`, humanize(id));
export const missionDesc = (id) => tr(`campaign.mission.${id}.desc`, '');
/** Short code of a mission on the map (its id in capitals: P1, Z3 ...) */
export const missionCode = (mission) => String(mission?.id ?? '').toUpperCase();
export const objectiveText = (key) => tr(`campaign.objective.${key}`, humanize(key));
export const conditionText = (key) => tr(`campaign.condition.${key}`, humanize(key));
export const variantText = (key) => tr(`campaign.variant.${key}`, humanize(key));
export const choiceTitle = (id) => tr(`campaign.choice.${id}.title`, humanize(id));
export const optionName = (choice, option) => tr(`campaign.choice.${choice}.${option}.name`, humanize(option));
export const optionLine = (choice, option) => tr(`campaign.choice.${choice}.${option}.line`, '');
export const endingName = (id) => tr(`campaign.ending.${id}.name`, humanize(id));

/** '+2' / '−1' (a real minus sign) */
export const signed = (n) => (n > 0 ? `+${n}` : n < 0 ? `−${Math.abs(n)}` : '0');

/** One effect for the map / briefing: "Enemies +2", a flag without its number ("The rioters stay out") */
export function effectText(e) {
  return CAMPAIGN_FLAG_KEYS.includes(e.key) ? tr(`campaign.effect.${e.key}`, humanize(e.key))
    : tr(`campaign.effect.${e.key}`, `${humanize(e.key)} {n}`, { n: signed(e.value) });
}

/** Width / height of a frame (px) */
const frame = (w) => ({ w, h: Math.round(w * PORTRAIT_VIEW.heightShare) });

/** A character's face (data/image/characters/<portrait>.jpg) in the portrait frame (.pt-face); no image = the silhouette */
export function characterFaceHtml(character, { size = CAMPAIGN_VIEW.client, base = PORTRAIT_IMAGE_BASE } = {}) {
  const { w, h } = frame(size);
  const style = `style="--pt-w: ${w}px; --pt-h: ${h}px"`;
  const name = character ? characterName(character.id) : '';
  if (!character?.image) return `<span class="pt-face pt-none" ${style} aria-hidden="true"></span>`;
  return `<span class="pt-face" ${style} title="${esc(name)}"><img src="${esc(base + character.image)}" alt="${esc(name)}" width="${w}" height="${h}" loading="lazy" decoding="async" draggable="false"></span>`;
}

/** The mercenary's face (a portrait of data/portraits.json) */
export const mercenaryFaceHtml = (save, { size = CAMPAIGN_VIEW.mercenary, cat } = {}) => portraitFaceHtml(save?.portrait ?? null, { size, ...(cat ? { cat } : {}), title: t('campaign.mercenary') });

/** Gender label (campaign.gender.m / .f) */
export const genderName = (g) => t(`campaign.gender.${g}`);

// ---------------------------------------------------------------- [C96] difficulty

/** Name / hint of a difficulty (campaign.difficulty.<id> / .<id>Hint) */
export const difficultyName = (id) => tr(`campaign.difficulty.${id}`, humanize(id));
export const difficultyHint = (id) => tr(`campaign.difficulty.${id}Hint`, '');

/**
 * The difficulty choice (create screen, briefing): one radio button per CAMPAIGN_DIFFICULTY.ids (data-cmp-difficulty) + the
 * hint of the selected one. Same classes as the gender choice (.factions / .faction). Keyboard: CampaignFormat
 * difficultyArrowKey moves between them.
 */
export function difficultyPickerHtml(selected) {
  const buttons = CAMPAIGN_DIFFICULTY.ids.map((id) => `<button type="button" class="faction cmp-difficulty ${id === selected ? 'on' : ''}"
    role="radio" aria-checked="${id === selected}" data-cmp-difficulty="${esc(id)}"><b>${esc(difficultyName(id))}</b></button>`).join('');
  const hint = difficultyHint(selected);
  return `<div class="row-label">${t('campaign.difficulty.label')}</div>
    <div class="factions cmp-difficulties" role="radiogroup" aria-label="${esc(t('campaign.difficulty.label'))}">${buttons}</div>
    <small class="menu-muted">${esc(hint)}${hint ? ' ' : ''}${esc(t('campaign.difficulty.anyTime'))}</small>`;
}

/** Arrow keys inside a difficulty radio group: focus the next / previous button (true = handled) */
export function difficultyArrowKey(e, root) {
  if (e.defaultPrevented || !e.target?.dataset?.cmpDifficulty || !root) return false;
  const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.code];
  if (!step) return false;
  const list = [...root.querySelectorAll('[data-cmp-difficulty]')];
  const i = list.indexOf(e.target);
  e.preventDefault();
  list[(i + step + list.length) % list.length]?.focus();
  return true;
}

/** The mark of the difficulty a done mission was finished on (map): CAMPAIGN_DIFFICULTY.marks + its name as the title */
export function difficultyMarkHtml(id) {
  if (!id) return '';
  const name = t('campaign.difficulty.doneOn', { difficulty: difficultyName(id) });
  return `<span class="cmp-diff cmp-diff-${esc(id)}" title="${esc(name)}" aria-label="${esc(name)}">${esc(CAMPAIGN_DIFFICULTY.marks[id] ?? '')}</span>`;
}
