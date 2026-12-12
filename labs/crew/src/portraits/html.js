// STEEL MEN: Crew - HTML / DOM of a portrait face (block C87): the image in a thin frame of the Crew menu colours (menu.css
// .pt-face; never a faction colour), or a neutral silhouette drawn by CSS (.pt-face.pt-none) when the id is unknown / the data is
// not loaded (a network player of an unknown portrait, a pilot before the data). Sizes: PORTRAIT_VIEW.sizes (config).
// Texts only through i18n: the name of a portrait = portrait.<id>.name (fallback: a readable form of the id).
//
//   portraitFaceHtml('merc_m1', { size: 'card' })   // '<span class="pt-face" ...><img ...></span>'
//   portraitFaceEl(parent, id, { size: 'score' })    // the same as a DOM element (arena overlay)
//   pilotPortraitId(pilot)                           // the portrait shown for a pilot of this profile (Profile.getPilotPortrait)
import { PORTRAIT_IMAGE_BASE, PORTRAIT_VIEW } from '../config/portraits.js';
import { getPilotPortrait, pilotSlotOf } from '../core/Profile.js';
import { esc, humanize, tr } from '../ui/HangarFormat.js';
import { getPortrait, isCampaignPortrait, portraitImageUrl } from './catalog.js';
import { portraitCatalogNow } from './data.js';
import { cosmeticPriceText } from '../ui/CosmeticsFormat.js';   // [C91]
import { CAMPAIGN_PORTRAIT } from '../config/campaign.js';
import { t } from '../i18n/i18n.js';

/** [C91] Where a campaign portrait is earned: the chapter's name (campaign.chapter.<id>.name) or the finale */
export function campaignSourceName(item) {
  const id = item?.campaign;
  if (!id) return '';
  return id === CAMPAIGN_PORTRAIT.finale ? t('campaign.finale') : tr(`campaign.chapter.${id}.name`, humanize(id));
}

/** [C91] The line under a locked portrait: "Campaign: <chapter>" for a campaign portrait, else its price (cosmetics) */
export const portraitLockText = (item) => (isCampaignPortrait(item) ? t('portrait.campaignLock', { what: campaignSourceName(item) }) : cosmeticPriceText(item));

/** [C91] The hint after tapping a locked portrait: earn it in the campaign / get it in Cosmetics */
export const portraitLockedHint = (item) => (isCampaignPortrait(item)
  ? t('portrait.campaignHint', { name: portraitName(item), what: campaignSourceName(item) })
  : t('portrait.lockedHint', { name: portraitName(item) }));

/** Name of a portrait (item or id): portrait.<id>.name, else the humanized id */
export function portraitName(itemOrId) {
  const id = typeof itemOrId === 'string' ? itemOrId : itemOrId?.id;
  return id ? tr(`portrait.${id}.name`, humanize(id)) : '';
}

/** Width / height of a frame size (PORTRAIT_VIEW.sizes key or a number of px) */
function frameSize(size) {
  const w = typeof size === 'number' ? size : (PORTRAIT_VIEW.sizes[size] ?? PORTRAIT_VIEW.sizes.card);
  return { w, h: Math.round(w * PORTRAIT_VIEW.heightShare) };
}

/**
 * A face as HTML. id unknown / null = the silhouette. opts: size (PORTRAIT_VIEW.sizes key or px), cat (default: the loaded
 * catalog), base (image URL prefix, default './'), extraClass, title (tooltip; default the portrait's name).
 */
export function portraitFaceHtml(id, { size = 'card', cat = portraitCatalogNow(), base = PORTRAIT_IMAGE_BASE, extraClass = '', title = null } = {}) {
  const { w, h } = frameSize(size);
  const url = portraitImageUrl(cat, id, base);
  const name = title ?? (getPortrait(cat, id) ? portraitName(id) : '');
  const style = `style="--pt-w: ${w}px; --pt-h: ${h}px"`;
  const tip = name ? ` title="${esc(name)}"` : '';
  if (!url) return `<span class="pt-face pt-none ${extraClass}" ${style} aria-hidden="true"></span>`;
  return `<span class="pt-face ${extraClass}" ${style}${tip}><img src="${esc(url)}" alt="${esc(name)}" width="${w}" height="${h}" loading="lazy" decoding="async" draggable="false"></span>`;
}

/** The same face as a DOM element appended to `parent` (no innerHTML of untrusted text: the id only picks a catalog image) */
export function portraitFaceEl(parent, id, { size = 'score', cat = portraitCatalogNow(), base = PORTRAIT_IMAGE_BASE } = {}) {
  const { w, h } = frameSize(size);
  const url = portraitImageUrl(cat, id, base);
  const span = document.createElement('span');
  span.className = url ? 'pt-face' : 'pt-face pt-none';
  span.style.setProperty('--pt-w', `${w}px`);
  span.style.setProperty('--pt-h', `${h}px`);
  if (url) {
    const img = document.createElement('img');
    img.src = url;
    img.alt = portraitName(id);
    img.width = w;
    img.height = h;
    img.draggable = false;
    span.appendChild(img);
  } else {
    span.setAttribute('aria-hidden', 'true');
  }
  parent.appendChild(span);
  return span;
}

/** The portrait shown for a pilot of this profile (its own when usable, else its slot's default; null = silhouette) */
export function pilotPortraitId(pilot) {
  const slot = pilotSlotOf(pilot);
  return slot >= 0 ? getPilotPortrait(slot) : null;
}
