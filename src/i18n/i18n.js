// Steel Men – localisation. Keys are flat dotted strings ('menu.newGame'); tables are in cs.js and en.js.
//   t('key')                      -> translated text (missing key: fallback language, then the key itself)
//   t('hud.population', { value: 5 }) -> '{value}' placeholders are replaced
//   setLanguage('en'), getLanguage(), onLanguageChange(fn), applyTranslations(root)
// The language is detected from the browser the first time, afterwards the one saved in the player profile wins.
// (Started as a minimal version by conversation G, extended by the settings conversation; API and keys unchanged.)
import { I18N } from '../config.js';
import { getSettings, updateSettings } from '../core/Profile.js';
import cs from './cs.js';
import en from './en.js';
import campaignCs from './campaign.cs.js'; // [K1/K2] campaign tables (campaign.<id>.*.js are added here per campaign)
import campaignEn from './campaign.en.js';
import mercuryCs from './campaign.mercury.cs.js'; // [K4] Mercury mission texts
import mercuryEn from './campaign.mercury.en.js';
import mercuryK6w1Cs from './campaign.mercury.k6w1.cs.js'; // [K6] Mercury M05–M13 texts, one file pair per worker (W1 M05/M08/M09,
import mercuryK6w1En from './campaign.mercury.k6w1.en.js'; //      W2 M06/M07/M12, W3 M10/M11, W4 M13)
import mercuryK6w2Cs from './campaign.mercury.k6w2.cs.js';
import mercuryK6w2En from './campaign.mercury.k6w2.en.js';
import mercuryK6w3Cs from './campaign.mercury.k6w3.cs.js';
import mercuryK6w3En from './campaign.mercury.k6w3.en.js';
import mercuryK6w4Cs from './campaign.mercury.k6w4.cs.js';
import mercuryK6w4En from './campaign.mercury.k6w4.en.js';
import venusCs from './campaign.venus.cs.js'; // [K8] Venus mission texts (aggregates campaign.venus.{a,b,c,d,mech}.*.js)
import venusEn from './campaign.venus.en.js';
import earthCs from './campaign.earth.cs.js'; // [K9] Earth mission texts
import earthEn from './campaign.earth.en.js';
import marsCs from './campaign.mars.cs.js'; // [K10] Mars mission texts
import marsEn from './campaign.mars.en.js';
import solarCs from './campaign.solar.cs.js'; // [SOL1] solar interlude texts
import solarEn from './campaign.solar.en.js';
import tutorialCs from './campaign.tutorial.cs.js'; // [UPR2b] tutorial guide texts
import tutorialEn from './campaign.tutorial.en.js';
import tutorialMerc1Cs from './campaign.tutorial.mercury.1.cs.js'; // [UPR2e] Mercury tutorial texts M02–M04
import tutorialMerc1En from './campaign.tutorial.mercury.1.en.js';
import tutorialMerc2Cs from './campaign.tutorial.mercury.2.cs.js'; // [UPR2f] Mercury tutorial texts M05–M08
import tutorialMerc2En from './campaign.tutorial.mercury.2.en.js';
import tutorialMerc3Cs from './campaign.tutorial.mercury.3.cs.js'; // [UPR2f] Mercury tutorial texts M09–M12
import tutorialMerc3En from './campaign.tutorial.mercury.3.en.js';
import partsCs from './parts.cs.js'; // [part names 2026-12-16] player names of part sets: partSet.<Id>.<slot>
import partsEn from './parts.en.js';

const MERCURY_CS = { ...mercuryCs, ...mercuryK6w1Cs, ...mercuryK6w2Cs, ...mercuryK6w3Cs, ...mercuryK6w4Cs };
const MERCURY_EN = { ...mercuryEn, ...mercuryK6w1En, ...mercuryK6w2En, ...mercuryK6w3En, ...mercuryK6w4En };
export const LANGUAGES = {
  cs: { ...cs, ...campaignCs, ...MERCURY_CS, ...venusCs, ...earthCs, ...marsCs, ...solarCs, ...tutorialCs, ...tutorialMerc1Cs, ...tutorialMerc2Cs, ...tutorialMerc3Cs, ...partsCs },
  en: { ...en, ...campaignEn, ...MERCURY_EN, ...venusEn, ...earthEn, ...marsEn, ...solarEn, ...tutorialEn, ...tutorialMerc1En, ...tutorialMerc2En, ...tutorialMerc3En, ...partsEn },
};
export const DEFAULT_LANGUAGE = I18N.fallback;

const listeners = new Set();
let current = null;

const supported = (lang) => I18N.languages.includes(lang);

/** First supported language of the browser's preference list, else the fallback */
export function detectLanguage() {
  const prefs = typeof navigator !== 'undefined' ? [...(navigator.languages ?? []), navigator.language] : [];
  for (const p of prefs) {
    const base = String(p ?? '').toLowerCase().split('-')[0];
    if (supported(base)) return base;
  }
  return I18N.fallback;
}

export function getLanguage() {
  if (!current) {
    const saved = getSettings().language;
    current = supported(saved) ? saved : detectLanguage();
    if (typeof document !== 'undefined') document.documentElement.lang = current;
  }
  return current;
}

/** Switches the language, saves it to the profile, updates [data-i18n] elements and notifies listeners */
export function setLanguage(lang) {
  if (!supported(lang)) return;
  const changed = lang !== getLanguage();
  current = lang;
  document.documentElement.lang = lang;
  updateSettings({ language: lang });
  applyTranslations();
  if (changed) for (const fn of listeners) fn(lang);
}

/** fn(lang) is called after the language changed; returns an unsubscribe function */
export function onLanguageChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Translates a key; unknown keys return the key itself so missing texts are easy to spot */
export function t(key, params = {}) {
  const text = LANGUAGES[getLanguage()]?.[key] ?? LANGUAGES[I18N.fallback]?.[key] ?? key;
  return text.replace(/\{(\w+)\}/g, (m, name) => (params[name] ?? m));
}

const PART_SLOT_KIND = { leftArm: 'arm', rightArm: 'arm' };   // slot -> kind of partSet keys (legs / torso / arm)

/**
 * [part names 2026-12-16] Player name of a part set (id stays in data): partSet.<set>.<kind>, kind legs / torso / arm
 * (leftArm / rightArm count as arm). Missing key: the id split into words ('GunMini' -> 'Gun Mini').
 */
export function partSetName(set, slot) {
  if (!set) return '';
  const key = `partSet.${set}.${PART_SLOT_KIND[slot] ?? slot}`;
  const text = t(key);
  return text !== key ? text : String(set).replace(/([a-z0-9])([A-Z])/g, '$1 $2');
}

/**
 * Fills static HTML: data-i18n="key" sets textContent, data-i18n-title / -placeholder set those attributes,
 * data-i18n-html="key" sets innerHTML (only for our own trusted strings).
 */
export function applyTranslations(root = document) {
  for (const el of root.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n);
  for (const el of root.querySelectorAll('[data-i18n-html]')) el.innerHTML = t(el.dataset.i18nHtml);
  for (const el of root.querySelectorAll('[data-i18n-title]')) el.title = t(el.dataset.i18nTitle);
  for (const el of root.querySelectorAll('[data-i18n-placeholder]')) el.placeholder = t(el.dataset.i18nPlaceholder);
}
