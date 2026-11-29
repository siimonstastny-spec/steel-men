// Steel Men – dialog box of the campaign (DESIGN 4.4 `dialogLine`, `dialogEnd`, `skipVotes`; skip = command `scnSkip`).
// One line at a time: portrait (Portrait.js) + name + text + timing bar + skip button. The engine owns the queue and the timing,
// the box only shows what arrives. It may cover the centre info panel of the HUD (user decision 2026-11-27), nothing else.
// DOM is touched only on events. Skip key = KEYBINDINGS.skipDialog (fallback DEFAULT_SKIP_KEYS until config.js has the action).
import { t } from '../../i18n/i18n.js';
import { KEYBINDINGS } from '../../config.js';
import { Portrait } from './Portrait.js';

const DEFAULT_SKIP_KEYS = ['Space'];   // used when KEYBINDINGS.skipDialog does not exist yet (coordinator adds it)

const keyLabel = (code) => String(code ?? '').replace(/^(Key|Digit)/, '').replace(/^Numpad(\d)$/, 'Num $1');
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const isTyping = (el) => !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));

export class DialogBox {
  /**
   * @param {{ parent: HTMLElement, characters?: object, onSkip?: () => void }} opts
   *   characters: data/campaign/characters.json (name, race, portrait of a speaker); onSkip: player asks to skip (facade → scnSkip)
   */
  constructor({ parent, characters = null, onSkip = null }) {
    this.characters = characters ?? {};
    this.onSkip = onSkip;
    this.line = null;               // last shown dialogLine payload
    this.votes = null;              // { teams, needed } from the last skipVotes event
    this.myTeam = null;
    this.el = document.createElement('section');
    this.el.className = 'chud-dialog';
    this.el.hidden = true;
    this.el.setAttribute('role', 'dialog');
    this.el.setAttribute('aria-label', t('campaignUi.dialog'));
    this.el.innerHTML = '<div class="chud-dialog-art"></div><div class="chud-dialog-main">'
      + '<div class="chud-dialog-who"><b class="chud-dialog-name"></b><span class="chud-dialog-role"></span></div>'
      + '<p class="chud-dialog-text" aria-live="polite"></p>'
      + '<div class="chud-dialog-foot"><span class="chud-dialog-time"><i></i></span>'
      + '<button type="button" class="chud-dialog-skip"></button></div></div>';
    parent.appendChild(this.el);
    this.nameEl = this.el.querySelector('.chud-dialog-name');
    this.roleEl = this.el.querySelector('.chud-dialog-role');
    this.textEl = this.el.querySelector('.chud-dialog-text');
    this.timeEl = this.el.querySelector('.chud-dialog-time');
    this.barEl = this.el.querySelector('.chud-dialog-time i');
    this.skipEl = this.el.querySelector('.chud-dialog-skip');
    this.portrait = new Portrait(this.el.querySelector('.chud-dialog-art'));
    this._onSkipClick = () => this.#requestSkip();
    this.skipEl.addEventListener('click', this._onSkipClick);
    this._onKey = (e) => this.#key(e);
  }

  /** Local team index (to tell own vote from the others) */
  setTeam(team) { this.myTeam = team; }

  /** `dialogLine` payload (or snapshot().dialog, which adds secondsLeft) */
  show(line) {
    if (!line) { this.hide(); return; }
    const first = this.el.hidden;
    // a completed skip vote drops the rest of its sequence: whatever line follows belongs to a new sequence (votes start again)
    if (this.votes && this.votes.teams.length >= this.votes.needed) this.votes = null;
    this.line = line;
    const ch = line.speaker ? this.characters[line.speaker] : null;
    this.#fill(line, ch);
    this.#restartBar(line);
    this.#paintSkip();
    this.el.hidden = false;
    if (first) window.addEventListener('keydown', this._onKey);
  }

  hide() {
    if (this.el.hidden && !this.line) return;
    this.el.hidden = true;
    this.line = null;
    this.votes = null;
    window.removeEventListener('keydown', this._onKey);
  }

  get visible() { return !this.el.hidden; }

  /** `skipVotes { teams, needed }` event */
  setVotes(votes) {
    this.votes = votes ?? null;
    if (!this.el.hidden) this.#paintSkip();
  }

  /** Re-translates the current line (language change) */
  refresh() {
    if (this.line) {
      const ch = this.line.speaker ? this.characters[this.line.speaker] : null;
      this.#fill(this.line, ch);
      this.#paintSkip();
    }
    this.el.setAttribute('aria-label', t('campaignUi.dialog'));
  }

  #fill(line, ch) {
    const id = line.speaker ?? '';
    const name = ch?.nameKey ? t(ch.nameKey) : '';
    this.nameEl.textContent = name && name !== ch.nameKey ? name : id;
    const roleKey = ch?.roleKey ?? (id ? `char.${id}.role` : null);
    const role = roleKey ? t(roleKey) : '';
    this.roleEl.textContent = role && role !== roleKey ? role : '';
    this.textEl.textContent = t(line.textKey);
    const params = line.portrait ?? ch?.portrait ?? null;
    this.portrait.set(params, { race: ch?.race, seed: id });
    this.el.classList.toggle('no-portrait', !params);
    this.el.dataset.speaker = id;
  }

  /** CSS animation of the timing bar: full → empty over `seconds`; restarts on every line, resumes mid-way after a restore */
  #restartBar(line) {
    const total = line.seconds > 0 ? line.seconds : 0;
    this.timeEl.hidden = total <= 0;
    this.barEl.style.animation = 'none';
    if (total <= 0) return;
    const elapsed = Math.max(0, total - (line.secondsLeft ?? total));
    void this.barEl.offsetWidth;    // reflow: restart the animation (event time only)
    this.barEl.style.animation = `chud-dialog-time ${total}s linear ${-elapsed}s forwards`;
  }

  #skipKeys() { return KEYBINDINGS.skipDialog ?? DEFAULT_SKIP_KEYS; }

  #paintSkip() {
    const skippable = this.line?.skippable !== false;
    this.skipEl.hidden = !skippable;
    if (!skippable) return;
    const needed = this.votes?.needed ?? 1;
    const count = this.votes?.teams?.length ?? 0;
    // own vote blocks the button only while others still have to agree (never in solo)
    const mine = needed > 1 && this.myTeam != null && !!this.votes?.teams?.includes(this.myTeam);
    const keys = this.#skipKeys();
    const kbd = keys.length ? ` <kbd>${esc(keyLabel(keys[0]))}</kbd>` : '';
    this.skipEl.disabled = mine;
    const label = esc(mine ? t('campaignUi.skipWaiting') : t('campaignUi.skip'));
    this.skipEl.innerHTML = `${label}${needed > 1 ? ` <span class="chud-dialog-votes">${count}/${needed}</span>` : ''}${mine ? '' : kbd}`;
    this.skipEl.title = needed > 1 ? t('campaignUi.skipVotesHint') : t('campaignUi.skip');
  }

  #requestSkip() {
    if (this.line?.skippable === false || this.skipEl.disabled) return;
    this.onSkip?.();
  }

  #key(e) {
    if (e.repeat || e.ctrlKey || e.altKey || e.metaKey || isTyping(e.target)) return;
    if (!this.#skipKeys().includes(e.code)) return;
    if (e.target?.closest?.('button, a, summary')) return; // Space on a focused button already clicks it
    e.preventDefault();
    this.#requestSkip();
  }

  dispose() {
    window.removeEventListener('keydown', this._onKey);
    this.skipEl.removeEventListener('click', this._onSkipClick);
    this.portrait.dispose();
    this.el.remove();
    this.line = null;
    this.votes = null;
    this.onSkip = null;
  }
}
