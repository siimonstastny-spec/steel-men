// [LOADING-CSS] Downloads and decodes the images the page's stylesheets reference (panel / button frames, HUD art)
// while the loading screen is still up. Browsers fetch a CSS url() only when an element using it is first drawn, so
// without this the frames pop in after the buttons on a slow connection.
// No list to maintain: url()s are read from document.styleSheets (same-origin sheets only).
import { LOADING } from '../config.js';

const URL_RE = /url\(\s*(['"]?)([^'")]+)\1\s*\)/g;
const IMAGE_RE = /\.(png|jpe?g|webp|gif|svg|avif)(\?|#|$)/i;
const done = new Map(); // absolute url → Promise (each image fetched once per page)

function sheetName(sheet) {
  const href = sheet.href ?? '';
  return href.slice(href.lastIndexOf('/') + 1).split(/[?#]/)[0];
}

function collect(rules, base, out) {
  for (const rule of rules) {
    if (rule.cssRules) collect(rule.cssRules, base, out); // @media, @supports, nesting
    if (rule.type === CSSRule.FONT_FACE_RULE || !rule.cssText) continue; // fonts load on their own (font-display: swap)
    for (const m of rule.cssText.matchAll(URL_RE)) {
      if (m[2].startsWith('data:') || !IMAGE_RE.test(m[2])) continue;
      out.add(new URL(m[2], base).href);
    }
  }
}

/** Image urls of the stylesheets whose file names are in `sheets` (null = every stylesheet). */
export function cssImageUrls(sheets = null) {
  const out = new Set();
  for (const sheet of document.styleSheets) {
    if (sheets && !sheets.includes(sheetName(sheet))) continue;
    let rules;
    try { rules = sheet.cssRules; } catch { continue; } // cross-origin sheet: not readable
    if (rules) collect(rules, sheet.href ?? document.baseURI, out);
  }
  return [...out];
}

function loadOne(url) {
  let p = done.get(url);
  if (!p) {
    const img = new Image();
    img.src = url;
    p = img.decode().catch(() => {}); // a missing image must not block the start
    done.set(url, p);
  }
  return p;
}

/**
 * Fetches + decodes the stylesheet images; resolves when all are ready or after LOADING.cssImages.timeoutMs
 * (a very slow connection is not held up for ever – the rest keeps loading in the background).
 * @param {string[]|null} sheets stylesheet file names, null = all
 */
export function preloadCssImages(sheets = null) {
  const all = Promise.all(cssImageUrls(sheets).map(loadOne));
  let timer = 0;
  const timeout = new Promise((resolve) => { timer = setTimeout(resolve, LOADING.cssImages.timeoutMs); });
  return Promise.race([all, timeout]).finally(() => clearTimeout(timer));
}
