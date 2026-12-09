// Steel Men – tester mode UI [TM1]: the small panel on the end screen (rating, note, download) and the block in
// Settings → Game (what is recorded, stored games, export all, delete). Texts only through t(); styles are injected here.
//   const panel = new TesterEndPanel(tester); panel.mount(parentEl, beforeEl); … panel.dispose();
//   const block = new TesterSettingsSection(hostEl); … block.dispose();
import { TESTER } from '../config.js';
import { t } from '../i18n/i18n.js';
import { choiceDialog } from '../ui/ChoiceDialog.js';

const BYTES_PER_KB = 1024;
const BYTES_PER_MB = 1024 * 1024;
const STYLE_ID = 'tester-ui-css';
const esc = (s) => String(s).replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

const CSS = `
.tester-end { margin: 10px 0 4px; padding: 8px 10px; border: 1px solid rgba(255,255,255,.18); border-radius: 4px; text-align: left; }
.tester-end p { margin: 0 0 6px; }
.tester-end .tester-title { font-weight: bold; }
.tester-end .tester-hint { opacity: .75; font-size: .85em; }
.tester-stars { display: flex; gap: 4px; margin: 4px 0 8px; }
.tester-stars button { background: none; border: 0; padding: 0 2px; font-size: 1.7em; line-height: 1; cursor: pointer; color: ${TESTER.css.starOff}; }
.tester-stars button.on { color: ${TESTER.css.star}; }
.tester-end textarea { width: 100%; box-sizing: border-box; min-height: 3.4em; resize: vertical; font: inherit; }
.tester-row { display: flex; align-items: center; gap: 10px; margin-top: 8px; flex-wrap: wrap; }
.tester-state { opacity: .8; font-size: .85em; }
.tester-settings { margin: 8px 0; }
.tester-settings p { margin: 4px 0; }
`;

let styleUsers = 0;
function acquireStyle() {
  if (styleUsers++ > 0) return;
  const el = document.createElement('style');
  el.id = STYLE_ID;
  el.textContent = CSS;
  document.head.appendChild(el);
}
function releaseStyle() {
  if (--styleUsers > 0) return;
  styleUsers = 0;
  document.getElementById(STYLE_ID)?.remove();
}

/** "1.4 MB" / "230 kB" */
export function formatBytes(n) {
  if (n >= BYTES_PER_MB) return `${(n / BYTES_PER_MB).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(n / BYTES_PER_KB))} kB`;
}

/** Panel on the match / mission end screen. Only built while a game is being recorded (tester.session). */
export class TesterEndPanel {
  /** @param {import('./Tester.js').tester} tester */
  constructor(tester) {
    this.tester = tester;
    this.el = document.createElement('div');
    this.el.className = 'tester-end';
    this.el.setAttribute('role', 'group');
    const stars = Array.from({ length: TESTER.ratingMax }, (_, i) =>
      `<button type="button" data-star="${i + 1}" aria-label="${esc(t('tester.end.star', { n: i + 1 }))}" aria-pressed="false">&#9733;</button>`).join('');
    this.el.innerHTML = `<p class="tester-title">${esc(t('tester.end.title'))}</p>
      <p class="tester-hint">${esc(t('tester.end.hint'))}</p>
      <div class="tester-stars" role="group" aria-label="${esc(t('tester.end.rating'))}">${stars}</div>
      <textarea maxlength="${TESTER.noteMaxChars}" placeholder="${esc(t('tester.end.note'))}" aria-label="${esc(t('tester.end.note'))}"></textarea>
      <div class="tester-row"><button type="button" class="menu-btn" data-role="download">${esc(t('tester.end.download'))}</button>
        <span class="tester-state" role="status"></span></div>`;
    this.textarea = this.el.querySelector('textarea');
    this.stateEl = this.el.querySelector('.tester-state');
    this.disposed = false;
    this.onClick = (e) => this.#click(e);
    // typing a note must not reach the game's key handlers (hotkeys, Enter of the mission end screen)
    this.onKey = (e) => e.stopPropagation();
    this.onInput = () => this.tester.setFeedback({ note: this.textarea.value });
    this.el.addEventListener('click', this.onClick);
    this.textarea.addEventListener('keydown', this.onKey);
    this.textarea.addEventListener('keyup', this.onKey);
    this.textarea.addEventListener('input', this.onInput);
    const fb = tester.feedback;
    this.textarea.value = fb.note;
    this.#paintStars(fb.rating);
    acquireStyle();
  }

  /** Puts the panel into `parent` (before `beforeEl` when given, else last) */
  mount(parent, beforeEl = null) {
    if (beforeEl && beforeEl.parentNode === parent) parent.insertBefore(this.el, beforeEl);
    else parent.appendChild(this.el);
    return this.el;
  }

  #paintStars(rating) {
    for (const b of this.el.querySelectorAll('[data-star]')) {
      const on = rating !== null && Number(b.dataset.star) <= rating;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(Number(b.dataset.star) === rating));
    }
  }

  async #click(e) {
    const btn = e.target.closest('button');
    if (!btn || this.disposed) return;
    if (btn.dataset.star) {
      const n = Number(btn.dataset.star);
      const rating = this.tester.feedback.rating === n ? null : n; // the same star again clears the rating
      this.tester.setFeedback({ rating });
      this.#paintStars(rating);
    } else if (btn.dataset.role === 'download') {
      btn.disabled = true;
      this.stateEl.textContent = '';
      const ok = await this.tester.download();
      btn.disabled = false;
      if (!this.disposed) this.stateEl.textContent = t(ok ? 'tester.end.downloaded' : 'tester.end.failed');
    }
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.el.removeEventListener('click', this.onClick);
    this.textarea.removeEventListener('keydown', this.onKey);
    this.textarea.removeEventListener('keyup', this.onKey);
    this.textarea.removeEventListener('input', this.onInput);
    this.el.remove();
    releaseStyle();
    this.tester = this.el = this.textarea = this.stateEl = null;
  }
}

/** Block under the Tester mode checkbox in Settings → Game: description, stored games / size, export all, delete */
export class TesterSettingsSection {
  /** @param {HTMLElement} host  @param {import('./Tester.js').tester} tester */
  constructor(host, tester) {
    this.host = host;
    this.tester = tester;
    this.disposed = false;
    this.count = 0;
    host.innerHTML = `<div class="tester-settings">
      <p class="menu-muted small">${esc(t('settings.tester.desc'))}</p>
      <p class="small" data-role="stats">${esc(t('settings.tester.loading'))}</p>
      <div class="menu-actions left">
        <button type="button" class="menu-btn" data-tester="export" disabled>${esc(t('settings.tester.export'))}</button>
        <button type="button" class="menu-btn" data-tester="clear" disabled>${esc(t('settings.tester.clear'))}</button>
      </div>
      <p class="menu-muted small" data-role="msg" role="status"></p></div>`;
    this.statsEl = host.querySelector('[data-role="stats"]');
    this.msgEl = host.querySelector('[data-role="msg"]');
    this.onClick = (e) => this.#click(e);
    host.addEventListener('click', this.onClick);
    acquireStyle();
    this.refresh();
  }

  async refresh() {
    let s = { count: 0, bytes: 0, persistent: true };
    try { s = await this.tester.stats(); } catch (err) { console.warn('[Tester]', err); }
    if (this.disposed) return;
    this.count = s.count;
    this.statsEl.textContent = t('settings.tester.stats', { count: s.count, size: formatBytes(s.bytes) });
    for (const b of this.host.querySelectorAll('[data-tester]')) b.disabled = s.count === 0;
    if (!s.persistent) this.msgEl.textContent = t('settings.tester.memoryOnly');
  }

  async #click(e) {
    const btn = e.target.closest('button[data-tester]');
    if (!btn || this.disposed) return;
    if (btn.dataset.tester === 'export') {
      btn.disabled = true;
      let n = 0;
      try { n = await this.tester.exportAll(); } catch (err) { console.warn('[Tester]', err); }
      if (this.disposed) return;
      this.msgEl.textContent = n ? t('settings.tester.exported', { count: n }) : t('settings.tester.exportFailed');
      btn.disabled = this.count === 0;
    } else if (btn.dataset.tester === 'clear') {
      const choice = await choiceDialog({
        messageKey: 'settings.tester.clear.confirm', params: { count: this.count },
        choices: [{ id: 'cancel', labelKey: 'common.back' }, { id: 'clear', labelKey: 'settings.tester.clear', danger: true }],
        cancelId: 'cancel', defaultId: 'cancel',
      });
      if (choice !== 'clear' || this.disposed) return;
      try { await this.tester.clearAll(); } catch (err) { console.warn('[Tester]', err); }
      if (this.disposed) return;
      this.msgEl.textContent = t('settings.tester.cleared');
      this.refresh();
    }
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.host.removeEventListener('click', this.onClick);
    this.host.innerHTML = '';
    releaseStyle();
    this.host = this.tester = this.statsEl = this.msgEl = null;
  }
}
