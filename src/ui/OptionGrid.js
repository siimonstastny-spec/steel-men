// Steel Men – universal grid of buttons. The same component serves the option grid on the left (buildings,
// production inside a building, robot parts) and the command grid in the bottom left (RTS orders).
//   grid.show({ title, back, tabs, items, summary, action })
//     items:   [{ icon, label, tip, hotkey, disabled, on, pending, onClick, onContext } | null (empty slot)]
//              onClick receives { shift } (modifier keys of the click)
//              id (building / vehicle / part id from stats.json) → data-id; the tutorial highlight (tutorialHighlight.js) marks by it
//     tabs:    [{ label, on, onClick, id?, ids? }]    optional row above the cells; ids = item ids reachable through this tab
//              (the tab is highlighted when a highlighted item is not on the current page); id = the tab's own id
//              (data-id, e.g. 'slot:torso' – the tab pulses when that id is highlighted and the tab is not the open one)
//     back:    () => {}                               optional "back" button in the title
//     summary: [{ label, value, warn }]               optional rows under the cells
//     action:  { label, tip, disabled, onClick, id? } optional wide button at the bottom (id → data-id, e.g. 'btn:assemble')
// The DOM is rebuilt only when the visible content changes, so buttons keep hover / focus between refreshes.
import { t, onLanguageChange } from '../i18n/i18n.js';
import { HUD_LABEL, ICON_RENDERER, TUTORIAL_FX } from '../config.js';
import { getUiHighlight, onUiHighlightChange } from './tutorialHighlight.js';
import { setHtmlKeepScroll } from './scrollKeep.js';
import { iconHtml } from './icons.js';
import { codeAttr, slotNumberHtml } from './markings.js';

const esc = (s) => String(s ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');

// [C2-2] cell labels wrap on 2 lines with hyphens: manual, so a long word needs soft hyphens (U+00AD). i18n texts may carry their own;
// words without any get a simple syllable split (V|CV, VC|CV) – at most one hyphen per HUD_LABEL.hyphenMinPiece letters.
const SOFT_HYPHEN = '\u00AD';
const LONG_WORD_RE = new RegExp(`[${HUD_LABEL.letters}]{${HUD_LABEL.hyphenMinWord},}`, 'g');
const isVowel = (ch) => HUD_LABEL.vowels.includes(ch);
function softWord(word) {
  let out = '';
  let last = 0;
  for (let i = HUD_LABEL.hyphenMinPiece; i <= word.length - HUD_LABEL.hyphenMinPiece; i++) {
    if (i - last < HUD_LABEL.hyphenMinPiece) continue;
    const vcv = isVowel(word[i - 1]) && !isVowel(word[i]) && isVowel(word[i + 1] ?? '');            // a|ta → break before the consonant
    const vccv = isVowel(word[i - 2] ?? '') && !isVowel(word[i - 1]) && !isVowel(word[i]) && i - 1 > last; // at|ta → break between consonants
    if (!vcv && !vccv) continue;
    out += word.slice(last, i) + SOFT_HYPHEN;
    last = i;
  }
  return out + word.slice(last);
}
/** [UX1] Label without soft hyphens: a word is never split, a label that does not fit shrinks (#fitLabels) */
const plainLabel = (label) => String(label ?? '').replaceAll(SOFT_HYPHEN, '');
/** Label with soft hyphens in long words (labels that already contain one are left alone) */
export const hyphenate = (label) => {
  const s = String(label ?? '');
  return s.includes(SOFT_HYPHEN) ? s : s.replace(LONG_WORD_RE, softWord);
};

export class OptionGrid {
  /**
   * @param {HTMLElement} el
   * @param {object} opts  { columns, minRows } – minRows fills the grid with empty slots
   */
  constructor(el, { columns, minRows = 0 }) {
    this.el = el;
    this.columns = columns;
    this.minRows = minRows;
    this.view = null;
    this.signature = '';
    el.style.setProperty('--hud-cols', columns);
    el.style.setProperty('--hud-icon-share', ICON_RENDERER.cellShare); // [ux1-big-icons] 3D icon height / cell height (hud.css)
    el.style.setProperty('--hud-icon-share-one-line', ICON_RENDERER.cellShareOneLine); // same in the small HUD (one-line label)
    // pointerdown: the panel may be refreshed between press and release, a click would get lost
    el.addEventListener('pointerdown', (e) => this.#onPointer(e));
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    // [UX1] labels are fitted again when the panel width changes (window size, --hud-scale), never per frame
    const watched = el.parentElement ?? el;
    this.watchedWidth = 0;
    this.resizeObserver = new ResizeObserver(() => {
      const w = watched.clientWidth;
      if (w === this.watchedWidth) return;
      this.watchedWidth = w;
      if (this.signature) this.#fitLabels();
    });
    this.resizeObserver.observe(watched);
    // a language change: the next show() redraws with the new texts (and fits them); webfonts arriving later change text widths too
    this.offLanguage = onLanguageChange(() => { this.signature = ''; });
    document.fonts?.ready.then(() => { if (this.resizeObserver) this.#fitLabels(); });
    // [UPR2b] a changed tutorial highlight redraws the grid at once (not only with the next HUD refresh)
    this.offHighlight = onUiHighlightChange(() => { if (this.view) this.show(this.view); });
  }

  /** Stops watching the panel width */
  dispose() {
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.offLanguage?.();
    this.offLanguage = null;
    this.offHighlight?.();
    this.offHighlight = null;
  }

  show(view) {
    this.view = view;
    const html = this.#html(view);
    if (html === this.signature) return;
    this.signature = html;
    setHtmlKeepScroll(this.el, html);
    this.#fit();
    this.#fitLabels();
  }

  // [UX1] A label that does not fit its cell: shrink the font step by step (down to HUD_LABEL.fitMinScale) until it fits on 2 lines;
  // if even that is not enough and the cell has room (HUD_LABEL.maxLabelShare of its height), allow 3 lines. The name is never cut.
  // Measured when the content changes and when the panel width changes (window resize, --hud-scale), not every frame.
  #fitLabels() {
    const H = HUD_LABEL;
    // [ux1-big-icons] uniform size: every label of a group (3D-icon cells / the others) gets the smallest size found in that group,
    // set as ONE CSS variable on the grid root (hud.css); per label only the text variant and the line count stay inline.
    this.el.style.removeProperty(H.fitVarIcon); this.el.style.removeProperty(H.fitVarPlain); // so the base size is measured without the previous result
    const found = [];
    for (const l of this.el.querySelectorAll('.lbl')) {
      const st = l.style;
      st.fontSize = ''; st.webkitLineClamp = ''; st.lineClamp = ''; st.whiteSpace = ''; st.textOverflow = ''; st.minHeight = '';
      if (l.dataset.full !== undefined) l.textContent = l.dataset.full;
      st.display = 'block'; st.overflow = 'visible'; // measure the real width and height, unclamped
      st.paddingRight = `${H.fitSlackPx + 1}px`; // [UX1] spare px: sub-pixel overflow of capitals + tracking must count as not fitting (scrollWidth is rounded)
      const cs = getComputedStyle(l);
      const base = parseFloat(cs.fontSize);
      const ratio = parseFloat(cs.lineHeight) / base || H.lineRatio;
      const cellH = l.closest('.hud-cell')?.clientHeight ?? 0;
      let oneLine = false; // set below (before the first fits() call)
      const fits = (size, lines, share) => {
        st.fontSize = `${size}px`;
        const room = lines <= 2 || size * ratio * lines <= cellH * share;
        // one-line mode: only the width decides (the height of one line is guaranteed by CSS, sub-pixel line heights must not fail it)
        return room && l.scrollWidth <= l.clientWidth && (oneLine || l.scrollHeight <= Math.ceil(size * ratio * lines));
      };
      const shrink = (lines, share, minScale = H.fitMinScale) => {
        for (let size = base; size >= base * minScale - 0.01; size -= H.fitStepPx) if (fits(size, lines, share)) return size;
        return 0;
      };
      // the whole text on 2 lines, else on 3 (share of the cell), else 3 lines with more share
      const cellEl = l.closest('.hud-cell');
      const bigIco = cellEl?.classList.contains('big-ico'); // [ux1-big-icons] cells with a large 3D icon: max. 2 lines, the short variant comes first
      // small HUD (cell scale below HUD_LABEL.bigIconOneLineBelowScale): one line only, so the label does not cover the icon
      oneLine = Boolean(bigIco) && cellEl.offsetHeight < HUD_LABEL.bigIconOneLineBelowScale * HUD_LABEL.cellBasePx;
      cellEl?.classList.toggle('one-line', oneLine); // CSS: smaller icon (--hud-icon-share-one-line) so a whole line of the label fits under it
      if (oneLine) st.whiteSpace = 'nowrap'; // measures the real one-line width (scrollWidth > clientWidth = does not fit)
      const attempt = () => {
        let n = 2;
        if (oneLine) { const s1 = shrink(1, 1); return s1 ? [s1, 1] : null; }
        let s = shrink(2, 1);
        if (!s && bigIco) return null;
        if (!s) { n = 3; s = shrink(3, H.maxLabelShare); }
        if (!s) s = shrink(3, H.maxLabelShareLast);
        return s ? [s, n] : null;
      };
      let lines = 2;
      let size = 0;
      let res = attempt();
      let useShort = false;
      // [UX1] the short i18n variant (<key>.short); the tooltip keeps the full text. [ux1-big-icons] also preferred when the full text only
      // fits below the normal size and the short one fits larger: one long name must not shrink the whole grid
      if (l.dataset.short && (!res || res[0] < base - 0.01)) {
        l.textContent = l.dataset.short;
        const r2 = attempt();
        if (r2 && (!res || r2[0] > res[0])) { res = r2; useShort = true; } else l.textContent = l.dataset.full;
      }
      // never below the floor (base × fitMinScale) in a grid: a label that fits neither full nor short on the floor shows the short text
      // (or the full one) with an ellipsis on one line in the common size and does not pull the group down (size 0 = not counted)
      if (res) [size, lines] = res;
      else { if (l.dataset.short) l.textContent = l.dataset.short; st.whiteSpace = 'nowrap'; st.textOverflow = 'ellipsis'; st.overflow = 'hidden'; }
      if (oneLine) st.minHeight = `${base * H.fitMinScale * H.oneLineHeightRatio}px`; // from the floor, not from the (shrunk) label size
      st.paddingRight = '';
      if (res) { st.display = ''; st.overflow = ''; if (lines === 1) { st.webkitLineClamp = '1'; st.lineClamp = '1'; } else if (oneLine) st.whiteSpace = ''; } // no fit at all: stays a one-line block with an ellipsis (tooltip = full text)
      st.fontSize = '';
      if (lines === 3) { st.webkitLineClamp = '3'; st.lineClamp = '3'; }
      if (size) found.push({ size, base, big: Boolean(bigIco), useShort });
      else found.push({ size: Infinity, base, big: Boolean(bigIco), useShort }); // overflowing label: does not count, but its base is known
    }
    // the common size of each group = the smallest found; a smaller font never wraps a label into more lines, so nothing needs re-measuring
    let minIcon = Infinity; let minPlain = Infinity; let baseIcon = 0; let basePlain = 0;
    for (const f of found) {
      if (f.big) { minIcon = Math.min(minIcon, f.size); baseIcon = f.base; } else { minPlain = Math.min(minPlain, f.size); basePlain = f.base; }
    }
    if (minIcon < baseIcon - 0.01) this.el.style.setProperty(H.fitVarIcon, `${minIcon}px`);
    if (minPlain < basePlain - 0.01) this.el.style.setProperty(H.fitVarPlain, `${minPlain}px`);
  }

  // Content taller than the window: one extra grid column (CSS class "wide" widens the panel); when even that does
  // not help the panel keeps its (themed) scrollbar. Measured only when the content changes.
  #fit() {
    const el = this.el;
    el.classList.remove('wide');
    el.style.setProperty('--hud-cols', this.columns);
    if (el.scrollHeight <= el.clientHeight + 1) return;
    el.classList.add('wide');
    el.style.setProperty('--hud-cols', this.columns + 1);
  }

  #html({ title = '', back, tabs = [], items = [], summary = [], action } = {}) {
    const slots = Math.max(items.length, this.minRows * this.columns);
    const cells = [];
    // [UPR2b] tutorial highlight: cells whose id is highlighted pulse, the rest of the grid is dimmed (only when this grid holds a
    // highlighted cell or a tab that leads to one); applied here, so every redraw of the menu keeps it
    const marked = getUiHighlight();
    const hit = (id) => Boolean(marked) && id !== undefined && marked.includes(id);
    const cellHit = marked ? items.some((it) => it && hit(it.id)) : false;
    // [UPR2e] a tab pulses for its own id (slot:torso) or, while no cell of this page is highlighted, for an item reachable through it
    const tabHit = marked ? tabs.map((tb) => Boolean(!tb.on && (hit(tb.id) || (!cellHit && tb.ids?.some(hit))))) : [];
    const actionHit = marked && action ? hit(action.id) : false;
    const dimming = cellHit || tabHit.includes(true) || actionHit;
    for (let i = 0; i < slots; i++) {
      const it = items[i];
      if (!it) { cells.push('<button class="hud-cell empty" tabindex="-1"></button>'); continue; }
      const lit = cellHit && hit(it.id);
      const cls = ['hud-cell', it.on ? 'on' : '', it.pending ? 'pending' : '', it.iconUrl ? 'big-ico' : '',
        lit ? TUTORIAL_FX.pulseClass : dimming ? TUTORIAL_FX.dimClass : ''].join(' ');
      const full = plainLabel(it.label);
      const short = it.shortLabel && it.shortLabel !== it.label ? plainLabel(it.shortLabel) : '';
      cells.push(`<button class="${cls}" data-i="${i}"${it.id !== undefined ? ` data-id="${esc(it.id)}"` : ''}${it.variant ? ` data-variant="${esc(it.variant)}"` : ''} title="${esc(it.tip)}" ${it.disabled ? 'disabled' : ''}>`
        + `${slotNumberHtml(i)}<span class="ico">${it.iconUrl ? `<img class="ico-img" src="${esc(it.iconUrl)}" alt="">` : iconHtml(it.icon)}</span><span class="lbl"${short ? ` data-full="${esc(full)}" data-short="${esc(short)}"` : ''}>${esc(full)}</span>`
        + (it.hotkey ? `<kbd>${esc(it.hotkey)}</kbd>` : '') + '</button>');
    }
    const head = title || back
      ? `<h3${codeAttr('grid', items.reduce((n, it) => n + (it ? 1 : 0), 0))}>${esc(title)}${back ? `<button class="hud-back" data-back="1">${esc(t('grid.back'))}</button>` : ''}</h3>` : '';
    const tabRow = tabs.length
      ? `<div class="hud-tabs">${tabs.map((tb, i) => `<button class="${[tb.on ? 'on' : '', tabHit[i] ? TUTORIAL_FX.tabClass : ''].join(' ').trim()}" data-tab="${i}"${tb.id !== undefined ? ` data-id="${esc(tb.id)}"` : ''}>${esc(tb.label)}</button>`).join('')}</div>` : '';
    const sum = summary.length
      ? `<div class="hud-summary" data-scroll-key="summary">${summary.map((r) => `<div class="${r.warn ? 'warn' : ''}"><span>${esc(r.label)}</span><b>${esc(r.value)}</b></div>`).join('')}</div>` : '';
    const act = action
      ? `<button class="hud-action${actionHit ? ` ${TUTORIAL_FX.pulseClass}` : ''}" data-action="1"${action.id !== undefined ? ` data-id="${esc(action.id)}"` : ''} title="${esc(action.tip)}" ${action.disabled ? 'disabled' : ''}>${esc(action.label)}</button>` : '';
    return `${head}${tabRow}<div class="hud-grid" data-scroll-key="grid">${cells.join('')}</div>${sum}${act}`;
  }

  #onPointer(e) {
    const v = this.view;
    if (!v || e.button > 2) return;
    const target = e.target.closest('button');
    if (!target || target.disabled) return;
    e.preventDefault(); // keeps the keyboard focus on the game (no focus ring, Space does not re-press)
    if (target.dataset.back) { if (e.button === 0) v.back?.(); return; }
    if (target.dataset.action) { if (e.button === 0) v.action?.onClick?.(); return; }
    if (target.dataset.tab !== undefined) { if (e.button === 0) v.tabs[Number(target.dataset.tab)]?.onClick?.(); return; }
    const item = v.items?.[Number(target.dataset.i)];
    if (!item) return;
    if (e.button === 2) item.onContext?.();
    else if (e.button === 0) item.onClick?.({ shift: e.shiftKey }); // modifiers; callers that ignore the argument are unaffected
  }
}
