// STEEL MEN: Crew - the small tester panel on the round-over card (block TM2): 1-5 stars, a note, "Download the game log"
// (.smtest) and, where the browser can share files (phones), "Share". Shown only with tester mode on (Arena.js).
import { TESTER } from '../config.js';
import { el } from '../view/dom.js';
import { canShare, downloadGame, setFeedback, shareGame } from './TestMode.js';

const STAR_ON = '★';
const STAR_OFF = '☆';

export class ResultPanel {
  /**
   * @param {HTMLElement} after  the panel is inserted after this element (the stats box of the card)
   * @param {object} handle      Recorder.end() result { id, log, bytes, name, meta }
   * @param {(key: string, params?: object) => string} t
   */
  constructor(after, handle, t) {
    this.handle = handle;
    this.t = t;
    this.rating = null;
    this.root = el('div', 'smc-stats smc-tester', null);
    after.after(this.root);
    el('div', 'smc-row smc-label', this.root, t('tester.panel.title'));
    this.starRow = el('div', 'smc-row', this.root);
    this.stars = [];
    for (let i = 1; i <= TESTER.ratingMax; i++) {
      const b = el('button', 'smc-btn', this.starRow, STAR_OFF);
      b.type = 'button';
      b.dataset.rating = String(i);
      b.setAttribute('aria-label', t('tester.panel.star', { n: i }));
      this.stars.push(b);
    }
    this.note = el('textarea', '', this.root);
    this.note.rows = TESTER.noteRows;
    this.note.maxLength = TESTER.noteMaxChars;
    this.note.placeholder = t('tester.panel.note');
    this.note.style.width = '100%';
    this.note.style.boxSizing = 'border-box';
    this.buttons = el('div', 'smc-row', this.root);
    this.downloadBtn = el('button', 'smc-btn', this.buttons, t('tester.panel.download'));
    this.downloadBtn.type = 'button';
    this.shareBtn = canShare(handle) ? el('button', 'smc-btn', this.buttons, t('tester.panel.share')) : null;
    if (this.shareBtn) this.shareBtn.type = 'button';
    this.status = el('div', 'smc-row', this.root, t('tester.panel.saved', { name: handle.name }));
    // the panel must not leak pointer events to the game below (the overlay already stops them; keys typed in the note
    // must not reach the game's key handlers either)
    this.stopKey = (e) => e.stopPropagation();
    this.onStars = (e) => { const b = e.target.closest('button[data-rating]'); if (b) this.#rate(Number(b.dataset.rating)); };
    this.onNote = () => this.#save();
    // download / share first, synchronously in the click (user activation is lost after an await on phones); the note is saved after
    this.onDownload = () => { downloadGame(this.handle); this.#save(); };
    this.onShare = async () => { const shared = shareGame(this.handle); this.#save(); await shared; };
    this.starRow.addEventListener('click', this.onStars);
    this.note.addEventListener('change', this.onNote);
    this.note.addEventListener('keydown', this.stopKey);
    this.note.addEventListener('keyup', this.stopKey);
    this.downloadBtn.addEventListener('click', this.onDownload);
    this.shareBtn?.addEventListener('click', this.onShare);
  }

  #rate(n) {
    this.rating = n;
    this.stars.forEach((b, i) => { b.textContent = i < n ? STAR_ON : STAR_OFF; });
    this.#save();
  }

  #save() { return setFeedback(this.handle, this.rating, this.note.value); }

  dispose() {
    this.#save();   // a note typed but not committed yet still goes into the file
    this.starRow.removeEventListener('click', this.onStars);
    this.note.removeEventListener('change', this.onNote);
    this.note.removeEventListener('keydown', this.stopKey);
    this.note.removeEventListener('keyup', this.stopKey);
    this.downloadBtn.removeEventListener('click', this.onDownload);
    this.shareBtn?.removeEventListener('click', this.onShare);
    this.root.remove();
  }
}
