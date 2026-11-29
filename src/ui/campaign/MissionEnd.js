// Steel Men – end of a campaign mission: result + reason (`missionEnd.<reason>`), objective summary, progress record
// (CampaignProgress.record; `campaignUi.notOpen` when the mission was not open), buttons Next mission / Retry / Menu.
// The facade (CampaignHud.showEnd) fills the context; this class only draws and calls back. UI only.
import { t } from '../../i18n/i18n.js';
import { record, isOpen } from '../../core/CampaignProgress.js';

const KIND_ORDER = ['main', 'side', 'bonus'];
const KIND_KEY = { main: 'campaignUi.obj.main', side: 'campaignUi.obj.side', bonus: 'campaignUi.obj.bonus' };
const DEFAULT_ACTION_KEY = 'Enter';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

export class MissionEnd {
  /**
   * @param {{ parent: HTMLElement, onNext?: (missionId: string) => void, onRetry?: () => void, onMenu?: () => void,
   *           coop?: { isHost: boolean }|null }} opts
   *   [K7] coop: only the host gets Next mission / Retry; the guest sees "Waiting for the host" and To menu (leaves the session).
   *   Each player records the result in their own profile (CampaignProgress.record judges by the player's own isOpen).
   */
  constructor({ parent, onNext = null, onRetry = null, onMenu = null, coop = null }) {
    this.parent = parent;
    this.coop = coop;
    this.onNext = onNext;
    this.onRetry = onRetry;
    this.onMenu = onMenu;
    this.el = null;
    this.busy = false;
    this.nextId = null;
    this._onClick = (e) => this.#click(e);
    this._onKey = (e) => this.#key(e);
    this.last = null;             // last show() input (language refresh)
    this.result = null;           // { recorded, unlockedNext } of the record call
  }

  /**
   * @param {{ outcome: 'victory'|'defeat', reason?: string, campaignId?: string, missionId?: string, difficulty?: string,
   *           bonus?: string[], objectives?: {id:string, kind:string, state:string, textKey:string}[], nextMissionId?: string|null }} ctx
   * @returns {{ recorded: boolean, unlockedNext: string|null }|null} the progress record (null when nothing was recorded)
   */
  show(ctx) {
    this.last = ctx;
    const won = ctx.outcome === 'victory';
    this.result = null;
    if (won && ctx.campaignId && ctx.missionId) {
      try {
        this.result = record(ctx.campaignId, ctx.missionId, { outcome: 'victory', difficulty: ctx.difficulty, bonus: ctx.bonus ?? [] });
      } catch (err) {
        console.error('[MissionEnd] progress record failed', err);
      }
    }
    this.nextId = null;
    if (won) {
      const next = ctx.nextMissionId ?? this.result?.unlockedNext ?? null;
      let open = !!next;
      try { open = !!next && (!ctx.campaignId || isOpen(ctx.campaignId, next)); } catch { /* keep: next is offered */ }
      this.nextId = open ? next : null;
    }
    this.busy = false;
    this.#render();
    return this.result;
  }

  /** Re-translates (language change) */
  refresh() { if (this.el && this.last) this.#render(); }

  get visible() { return !!this.el; }

  #render() {
    const ctx = this.last;
    const won = ctx.outcome === 'victory';
    // reason line only for a known text (a mission may give any string): the title already says victory / defeat
    const reasonKey = ctx.reason && ctx.reason !== ctx.outcome ? `missionEnd.${ctx.reason}` : null;
    const reasonText = reasonKey ? t(reasonKey) : '';
    const reason = reasonKey && reasonText !== reasonKey ? `<p class="chud-end-reason">${esc(reasonText)}</p>` : '';
    const objectives = ctx.objectives ?? [];
    let objHtml = '';
    for (const kind of KIND_ORDER) {
      const group = objectives.filter((o) => o.kind === kind && o.state !== 'hidden');
      if (!group.length) continue;
      objHtml += `<div class="chud-end-group" data-kind="${kind}"><h4>${esc(t(KIND_KEY[kind]))}</h4><ul>`
        + group.map((o) => `<li class="chud-obj ${o.state === 'done' ? 'done' : (o.state === 'failed' ? 'failed' : '')}"><i class="chud-obj-icon" aria-hidden="true"></i><span class="chud-obj-text">${esc(t(o.textKey))}</span></li>`).join('')
        + '</ul></div>';
    }
    let note = '';
    if (won && this.result) {
      note = this.result.recorded
        ? `<p class="chud-end-note ok">${esc(t('campaignUi.saved'))}</p>`
        : `<p class="chud-end-note warn">${esc(t('campaignUi.notOpen'))}</p>`;
    } else if (won && ctx.campaignId && ctx.missionId) {
      note = `<p class="chud-end-note warn">${esc(t('campaignUi.notOpen'))}</p>`;
    }
    const buttons = [];
    const guest = !!this.coop && !this.coop.isHost; // [K7] the guest waits for the host's decision
    if (guest) {
      note += `<p class="chud-end-note wait" role="status">${esc(t('campaignUi.coop.waitHost'))}</p>`;
    } else {
      if (this.nextId) buttons.push(`<button type="button" class="chud-btn primary" data-act="next">${esc(t('campaignUi.next'))}</button>`);
      buttons.push(`<button type="button" class="chud-btn${this.nextId ? '' : ' primary'}" data-act="retry">${esc(t('campaignUi.retry'))}</button>`);
    }
    buttons.push(`<button type="button" class="chud-btn" data-act="menu">${esc(t('campaignUi.toMenu'))}</button>`);

    const fresh = !this.el;
    if (fresh) {
      this.el = document.createElement('div');
      this.el.className = 'chud-end';
      this.parent.appendChild(this.el);
      this.el.addEventListener('click', this._onClick);
      window.addEventListener('keydown', this._onKey);
    }
    this.el.dataset.outcome = won ? 'victory' : 'defeat';
    this.el.innerHTML = `<div class="chud-end-card p9 sym" role="alertdialog" aria-modal="true" aria-labelledby="chud-end-title">`
      + `<h2 id="chud-end-title">${esc(t(won ? 'missionEnd.victory' : 'missionEnd.defeat'))}</h2>${reason}`
      + `<div class="chud-end-objs">${objHtml}</div>${note}<div class="chud-end-actions">${buttons.join('')}</div></div>`;
    if (this.busy) this.#lock(true);                 // a refresh (language change) must not unlock a pending action
    else this.el.querySelector('button.primary')?.focus();
  }

  #lock(disabled) {
    if (!this.el) return;
    for (const b of this.el.querySelectorAll('button')) b.disabled = disabled;
  }

  #click(e) {
    const btn = e.target.closest?.('button[data-act]');
    if (!btn || this.busy) return;
    this.#act(btn.dataset.act);
  }

  #act(act) {
    this.busy = true;
    this.#lock(true);
    let result;
    try {
      if (act === 'next') result = this.onNext?.(this.nextId);
      else if (act === 'retry') result = this.onRetry?.();
      else result = this.onMenu?.();
    } catch (err) { this.#fail(err); return; }
    if (result && typeof result.then === 'function') result.then(undefined, (err) => this.#fail(err));
  }

  /** callback threw / its Promise was rejected: the buttons work again (no dead screen) */
  #fail(err) {
    console.error('[MissionEnd] action failed', err);
    this.busy = false;
    this.#lock(false);
  }

  #key(e) {
    if (e.code !== DEFAULT_ACTION_KEY || e.repeat || this.busy || !this.el) return;
    if (e.target?.closest?.('button')) return;     // a focused button handles Enter itself
    const primary = this.el.querySelector('button.primary');
    if (primary) { e.preventDefault(); this.#act(primary.dataset.act); }
  }

  /** Removes the screen (the facade calls it on dispose / before a new mission) */
  hide() {
    if (!this.el) return;
    this.el.removeEventListener('click', this._onClick);
    window.removeEventListener('keydown', this._onKey);
    this.el.remove();
    this.el = null;
  }

  dispose() {
    this.hide();
    this.onNext = this.onRetry = this.onMenu = null;
    this.coop = null;
    this.last = null;
  }
}
