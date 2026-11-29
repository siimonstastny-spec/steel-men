// Steel Men – one set of monochrome line icons for the whole UI (replaces the emoji / symbol glyphs).
// Own drawings on a 24×24 grid, one stroke width, `currentColor` (so --hud-accent / the button text colour paints them).
//
// API
//   iconHtml(name, cls?)  → '<svg class="ico-svg …"><use href="#ico-NAME"/></svg>' for a known icon name; any other text
//                           (letters of a building name, '') is returned HTML-escaped, so a grid cell can pass either.
//   hasIcon(name)         → true for a known icon name
//   installIcons()        → inserts the hidden sprite + stylesheet (idempotent; runs by itself when this module loads)
//   disposeIcons()        → removes them again
//   CSS (pseudo-elements) → `mask: var(--ico-NAME) center / contain no-repeat; background: currentColor;`
//                           (--ico-NAME are set on :root by installIcons; see .ico-mask in the injected stylesheet)
// Names are longer than 3 characters on purpose: grid cells also show 3-letter name abbreviations as "icons".

const STROKE_WIDTH = 2;           // viewBox units, shared by every icon
const VIEW = 24;                  // viewBox size
const DOT = 0.01;                 // length of the zero-length segment that draws a round dot (stroke-linecap round)
const SPRITE_ID = 'ico-sprite';
const STYLE_ID = 'ico-style';
const SYMBOL_PREFIX = 'ico-';
const VAR_PREFIX = '--ico-';

// Path data per icon (inner SVG markup). Only strokes, small dots are zero-length round-capped segments.
const SHIELD = 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z';
const WRENCH = 'M16.8 3.6A4.5 4.5 0 1 0 20.4 7.2L16 8z M12.8 11.2L4.5 19.5';
const ICONS = {
  menu: 'M4 6h16M4 12h16M4 18h16',
  flag: 'M6 21V4 M6 5h11l-2 4 2 4H6',
  bolt: 'M13 2L5 14h6l-1 8 8-12h-6z',
  people: '<circle cx="9" cy="8" r="3"/><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6"/><circle cx="17" cy="9" r="2.5"/><path d="M16 14c2.8 0 5 2.2 5 5"/>',
  worker: 'M7 11a5 5 0 0 1 10 0 M4.5 11h15 M12 6v3 M8.5 11v2.5a3.5 3.5 0 0 0 7 0V11 M5 21c0-3 3-4.5 7-4.5s7 1.5 7 4.5',
  pickaxe: 'M4 20L17.5 6.5 M9 3.5Q20 3.5 20.5 15',
  'ore-crystal': 'M12 3l8 5v8l-8 5-8-5V8z M12 3v18 M4 8l8 5 8-5',
  wrench: WRENCH,
  tools: `${WRENCH} M5 3v5 M2.5 5.5h5`,
  move: 'M4 12h15 M13 6l6 6-6 6',
  'attack-move': '<circle cx="16" cy="12" r="4"/><path d="M2 12h8 M6.5 8.5L10 12l-3.5 3.5 M16 4.5v3.5 M16 16v3.5 M20 12h3"/>',
  shield: SHIELD,
  bulwark: `${SHIELD} M12 3v18`,
  patrol: 'M4 8h14 M14 4l4 4-4 4 M20 16H6 M10 12l-4 4 4 4',
  stop: 'M6 6h12v12H6z',
  crosshair: '<circle cx="12" cy="12" r="6"/><path d="M12 2v5 M12 17v5 M2 12h5 M17 12h5"/>',
  fist: 'M6 12V9a1.5 1.5 0 0 1 3 0 1.5 1.5 0 0 1 3 0 1.5 1.5 0 0 1 3 0 1.5 1.5 0 0 1 3 0v6c0 3.5-2.5 6-6 6h-1c-3 0-5-2-5-5z M9 9v3 M12 9v3 M15 9v3 M7 13.5h6.5a1.5 1.5 0 0 1 0 3H9',
  pistol: 'M3 8h17v5h-8.5L10 20H6.5L8 13H3z M5 8V6.5h2V8 M12 13v2.5h-2.2',
  cross: 'M6 6l12 12 M18 6L6 18',
  flame: 'M12 3c1 4 5 5 5 10a5 5 0 0 1-10 0c0-2 1-3 2-4 0 2 1 3 2 3 0-3-1-5 1-9z',
  peace: '<circle cx="12" cy="12" r="9"/><path d="M12 3v18 M12 12l-6 6 M12 12l6 6"/>',
  grid: 'M4 4h16v16H4z M4 12h16 M12 4v16',
  gate: 'M3 6c3 1 15 1 18 0 M5 9.5h14 M7 9.5V21 M17 9.5V21 M12 7v2.5',
  eject: 'M12 5l8 9H4z M5 18h14',
  empty: '<circle cx="12" cy="12" r="7"/><path d="M5 19L19 5"/>',
  mech: `M5 8h14v11H5z M12 4v4 M9 13h${DOT} M15 13h${DOT} M9 17h6`,
  gear: '<circle cx="12" cy="12" r="3"/><circle cx="12" cy="12" r="6.5"/><path d="M12 2v3 M12 19v3 M2 12h3 M19 12h3 M5 5l2 2 M17 17l2 2 M19 5l-2 2 M7 17l-2 2"/>',
  flask: 'M9 3h6 M10 3v6l-5 9a2 2 0 0 0 2 3h10a2 2 0 0 0 2-3l-5-9V3 M8 15h8',
  magnifier: '<circle cx="10" cy="10" r="6"/><path d="M15 15l6 6"/>',
  check: 'M5 12.5l4.5 4.5L19 7',
  lock: 'M6 11h12v9H6z M8 11V8a4 4 0 0 1 8 0v3',
  truck: '<path d="M2 6h11v10H2z M13 9h4.5l3.5 3.5V16H13"/><circle cx="6.5" cy="17.5" r="2"/><circle cx="17" cy="17.5" r="2"/>',
  tank: `M5.5 14h13a3 3 0 0 1 0 6h-13a3 3 0 0 1 0-6z M8 17h${DOT} M12 17h${DOT} M16 17h${DOT} M8 14v-3h7.5v3 M15.5 12.5H22`,
  building: 'M3 21V11l6 4v-4l6 4V5h6v16z',
  diamond: 'M12 4l8 8-8 8-8-8z',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v3 M12 19v3 M2 12h3 M19 12h3 M4.9 4.9L7 7 M17 17l2.1 2.1 M19.1 4.9L17 7 M7 17l-2.1 2.1"/>',
  play: 'M7 4l13 8-13 8z',
  waves: 'M3 9q3-3 6 0t6 0 6 0 M3 16q3-3 6 0t6 0 6 0',
  rotate: 'M20 12a8 8 0 1 1-3-6.2 M20 4v5h-5',
  warning: `M12 3l10 18H2z M12 10v5 M12 18h${DOT}`,
};
// Alias names (same drawing): a command / list item may use whichever reads best in the data
const ALIASES = { delete: 'cross', crew: 'people', 'repair-unit': 'tools', 'stop-repair': 'stop' };

const resolve = (name) => (ICONS[name] ? name : ALIASES[name] ?? null);

export const hasIcon = (name) => typeof name === 'string' && resolve(name) !== null;

const ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
const escapeText = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ESC_MAP[c]);

/** Inner markup: a bare path string becomes <path d="…"/>, markup (starts with '<') stays as it is */
const inner = (def) => (def.startsWith('<') ? def : `<path d="${def}"/>`);

const htmlCache = new Map();

/** HTML of an icon (`<use>` of the sprite). Unknown names are treated as plain text and returned escaped. */
export function iconHtml(name, cls = '') {
  const key = typeof name === 'string' ? resolve(name) : null;
  if (!key) return escapeText(name);
  const id = `${key} ${cls}`;
  let html = htmlCache.get(id); // cached: HUD code may ask every frame without allocating
  if (!html) {
    html = `<svg class="ico-svg${cls ? ` ${cls}` : ''}" viewBox="0 0 ${VIEW} ${VIEW}" aria-hidden="true" focusable="false"><use href="#${SYMBOL_PREFIX}${key}"/></svg>`;
    htmlCache.set(id, html);
  }
  return html;
}

/** CSS mask data-URL of an icon (black strokes), for the --ico-NAME custom properties */
function maskUrl(def) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${VIEW} ${VIEW}" fill="none" stroke="#000" stroke-width="${STROKE_WIDTH}" `
    + `stroke-linecap="round" stroke-linejoin="round">${inner(def)}</svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

let installed = false;

/** Inserts the hidden sprite and the icon stylesheet once (safe to call again) */
export function installIcons() {
  if (installed || typeof document === 'undefined' || !document.body) return;
  installed = true;
  const names = Object.keys(ICONS);
  const sprite = document.createElement('div');
  sprite.id = SPRITE_ID;
  sprite.setAttribute('aria-hidden', 'true');
  sprite.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden;pointer-events:none';
  sprite.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="0" height="0">${names
    .map((n) => `<symbol id="${SYMBOL_PREFIX}${n}" viewBox="0 0 ${VIEW} ${VIEW}">${inner(ICONS[n])}</symbol>`).join('')}</svg>`;
  document.body.prepend(sprite);
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `:root{${names.concat(Object.keys(ALIASES)).map((n) => `${VAR_PREFIX}${n}:${maskUrl(ICONS[resolve(n)])};`).join('')}}
.ico-svg{width:1em;height:1em;flex:none;vertical-align:-0.15em;fill:none;stroke:currentColor;stroke-width:${STROKE_WIDTH};stroke-linecap:round;stroke-linejoin:round;pointer-events:none}
.ico-mask::before{content:"";display:inline-block;width:1em;height:1em;vertical-align:-0.15em;background:currentColor;-webkit-mask:var(--ico-mask) center/contain no-repeat;mask:var(--ico-mask) center/contain no-repeat}`;
  document.head.appendChild(style);
}

/** Removes what installIcons added */
export function disposeIcons() {
  document.getElementById(SPRITE_ID)?.remove();
  document.getElementById(STYLE_ID)?.remove();
  installed = false;
}

if (typeof document !== 'undefined') {
  if (document.body) installIcons();
  else document.addEventListener('DOMContentLoaded', installIcons, { once: true });
}
