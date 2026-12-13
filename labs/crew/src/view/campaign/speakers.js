// STEEL MEN: Crew - who speaks in the campaign (block C93): radio, cutscene subtitles and the choice screen share it.
// A speaker id is a character of data/campaign.json (`characters[].id`) or CAMPAIGN_RADIO.merc = the mercenary (the portrait and
// gender of the campaign save, C91). An unknown id still speaks: its name is the readable id, its face the silhouette.
//
//   resolveSpeaker(data, save, id, { size, base }) -> { id, known, merc, name, faceHtml }
//   speakerText(key, id, save, params)            -> the subtitle (the mercenary's `<key>.m` / `<key>.f` wins when it exists)
//   messageSeconds(text, duration)                -> how long a message stays (explicit duration or by length)
//   playVoice(key, info) / stopVoice(owner) / setVoicePlayer(fn, stop)   -> the voice hook ([C114] src/audio/CampaignVoice.js)
import { CAMPAIGN_RADIO } from '../../config/campaignUi.js';
import { PORTRAIT_IMAGE_BASE } from '../../config/portraits.js';
import { getCharacter } from '../../campaign/campaign.js';
import { portraitFaceHtml } from '../../portraits/html.js';
import { t } from '../../i18n/i18n.js';
import { characterFaceHtml, characterName } from '../../ui/CampaignFormat.js';
import { humanize } from '../../ui/HangarFormat.js';

const SPEAKER_RE = /^[a-z][a-z0-9_]{0,31}$/;

/** A valid speaker id (shape only) */
export const validSpeaker = (id) => typeof id === 'string' && SPEAKER_RE.test(id);

/**
 * The speaker for the radio / a choice. data = cleaned campaign (C91; null = names from i18n only), save = profile.campaign
 * (for the mercenary). size = portrait frame width (px), base = image URL prefix (pages in dev/ pass '../').
 */
export function resolveSpeaker(data, save, id, { size = CAMPAIGN_RADIO.portraitPx, base = PORTRAIT_IMAGE_BASE } = {}) {
  if (id === CAMPAIGN_RADIO.merc) {
    return { id, known: true, merc: true, name: t('campaign.mercenary'),
      faceHtml: portraitFaceHtml(save?.portrait ?? null, { size, base, title: t('campaign.mercenary') }) };
  }
  const character = getCharacter(data, id);
  const name = character ? characterName(character.id) : (validSpeaker(id) ? characterName(id) || humanize(id) : '');
  return { id, known: !!character, merc: false, name, faceHtml: characterFaceHtml(character, { size, base }) };
}

/** t(key) or null when the key has no text */
function text(key, params) {
  const s = t(key, params);
  return s === key ? null : s;
}

/**
 * The subtitle of a message. For the mercenary `<key>.<gender>` wins when that text exists (Czech past tense: "viděl" /
 * "viděla"); a key without any text shows the key itself (missing texts are easy to spot, like t()).
 */
export function speakerText(key, id, save, params = {}) {
  if (typeof key !== 'string' || key === '') return '';
  if (id === CAMPAIGN_RADIO.merc && CAMPAIGN_RADIO.genderSuffix && (save?.gender === 'm' || save?.gender === 'f')) {
    const g = text(`${key}.${save.gender}`, params);
    if (g !== null) return g;
  }
  return t(key, params);
}

/** Seconds a message stays: an explicit positive duration, otherwise characters x secondsPerChar within [min, max] */
export function messageSeconds(textValue, duration, cfg = CAMPAIGN_RADIO) {
  if (Number.isFinite(duration) && duration > 0) return duration;
  const n = typeof textValue === 'string' ? textValue.length : 0;
  const s = n * cfg.secondsPerChar;
  return s < cfg.minSeconds ? cfg.minSeconds : s > cfg.maxSeconds ? cfg.maxSeconds : s;
}

// ------------------------------------------------------------------------------------------------ voice hook

let voicePlayer = null;
let voiceStop = null;

/**
 * The voice hook: called when a message starts. [C114] The arena installs src/audio/CampaignVoice.js (the campaign dub);
 * without a player nothing plays and the subtitle timing stays by text length. A player set by setVoicePlayer(fn, stop) gets
 * (key, { speaker, gender, owner }) and may return the clip length in seconds (the message then stays at least that long) or
 * null. owner = who shows the message (a Radio): stopVoice(owner) stops only a line that owner started.
 */
export function playVoice(key, info) {
  if (!voicePlayer) return null;   // no dub player (dev pages, before the arena)
  try {
    const s = voicePlayer(key, info);
    return Number.isFinite(s) && s > 0 ? s : null;
  } catch (err) {
    console.warn('[crew] campaign voice failed', key, err);
    return null;
  }
}

/** [C114] Stops the line playing (Radio clear / dispose, a cutscene skip); owner given = only a line that owner started */
export function stopVoice(owner = null) {
  if (!voiceStop) return;
  try { voiceStop(owner); } catch (err) { console.warn('[crew] campaign voice stop failed', err); }
}

/** Installs the voice player and its stop function (null = none). Returns the previous { play, stop }. */
export function setVoicePlayer(fn, stop = null) {
  const prev = { play: voicePlayer, stop: voiceStop };
  voicePlayer = typeof fn === 'function' ? fn : null;
  voiceStop = voicePlayer && typeof stop === 'function' ? stop : null;
  return prev;
}
