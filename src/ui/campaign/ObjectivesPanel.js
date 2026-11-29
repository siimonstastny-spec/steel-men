// Steel Men – mission objectives panel (DESIGN 4.4; kinds main / side / bonus, hidden ones are never listed).
// Right column of the screen under the top bar, above the player stats / minimap (campaign-hud.css). DOM is rebuilt only when
// an `objective` event arrives (or on setAll / refresh), never per frame. UI only: reads snapshot / events, writes nothing.
import { t } from '../../i18n/i18n.js';

const KIND_ORDER = ['main', 'side', 'bonus'];     // display order of the groups; kind 'hidden' is never shown
const KIND_KEY = { main: 'campaignUi.obj.main', side: 'campaignUi.obj.side', bonus: 'campaignUi.obj.bonus' };
const STATE_MARK = { active: '', done: 'done', failed: 'failed' };

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

export class ObjectivesPanel {
  /**
   * @param {{ parent: HTMLElement, onFocus?: (marker: {x:number, z:number}) => void }} opts
   *   onFocus: click on the marker button of an objective (the facade forwards it like `cameraLook`)
   */
  constructor({ parent, onFocus = null }) {
    this.onFocus = onFocus;
    this.items = new Map();       // id → { id, kind, state, textKey, progress, marker }
    this.collapsed = false;
    this.el = document.createElement('section');
    this.el.className = 'chud-objectives';
    this.el.hidden = true;
    this.el.setAttribute('aria-label', t('campaignUi.objectives'));
    parent.appendChild(this.el);
    this._onClick = (e) => this.#click(e);
    this.el.addEventListener('click', this._onClick);
    this.#render(null);
  }

  /** Whole state at once (attach / restore): objectives from snapshot() */
  setAll(list) {
    this.items.clear();
    for (const o of list ?? []) this.items.set(o.id, { ...o });
    this.#render(null);
  }

  /** `objective { id, state, kind, textKey, progress }` event */
  update(ev) {
    if (!ev?.id) return;
    const prev = this.items.get(ev.id);
    this.items.set(ev.id, { marker: null, ...prev, ...ev });
    this.#render(ev.id);
  }

  /** Re-translates (language change) */
  refresh() { this.#render(null); }

  /** Ids of the bonus objectives that are done (for the progress record) */
  doneBonus() {
    const out = [];
    for (const o of this.items.values()) if (o.kind === 'bonus' && o.state === 'done') out.push(o.id);
    return out;
  }

  /** Snapshot of the visible objectives for the end screen: [{ id, kind, state, textKey }] */
  list() {
    return this.#visible().map(({ id, kind, state, textKey }) => ({ id, kind, state, textKey }));
  }

  #visible() {
    const out = [];
    for (const o of this.items.values()) if (KIND_ORDER.includes(o.kind) && o.state !== 'hidden') out.push(o);
    return out;
  }

  #click(e) {
    const btn = e.target.closest?.('button');
    if (!btn || !this.el.contains(btn)) return;
    if (btn.dataset.act === 'toggle') {
      this.collapsed = !this.collapsed;
      this.el.classList.toggle('collapsed', this.collapsed);
      btn.setAttribute('aria-expanded', String(!this.collapsed));
    } else if (btn.dataset.act === 'focus') {
      const o = this.items.get(btn.dataset.id);
      if (o?.marker && this.onFocus) this.onFocus({ x: o.marker.x, z: o.marker.z });
    }
  }

  #render(flashId) {
    const visible = this.#visible();
    this.el.hidden = visible.length === 0;
    if (this.el.hidden) { this.el.innerHTML = ''; return; }
    const main = visible.filter((o) => o.kind === 'main');
    const mainDone = main.filter((o) => o.state === 'done').length;
    let html = `<header class="chud-obj-head"><h3>${esc(t('campaignUi.objectives'))}</h3>`
      + `<span class="chud-obj-count">${mainDone}/${main.length}</span>`
      + `<button type="button" class="chud-obj-toggle" data-act="toggle" aria-expanded="${!this.collapsed}" title="${esc(t('campaignUi.objectivesToggle'))}"></button></header>`
      + '<div class="chud-obj-body">';
    for (const kind of KIND_ORDER) {
      const group = visible.filter((o) => o.kind === kind);
      if (!group.length) continue;
      html += `<div class="chud-obj-group" data-kind="${kind}"><h4>${esc(t(KIND_KEY[kind]))}</h4><ul>`;
      for (const o of group) {
        const prog = o.progress && o.progress.total != null ? `<span class="chud-obj-prog">${o.progress.n}/${o.progress.total}</span>` : '';
        const mark = o.marker ? `<button type="button" class="chud-obj-mark" data-act="focus" data-id="${esc(o.id)}" title="${esc(t('campaignUi.showOnMap'))}" aria-label="${esc(t('campaignUi.showOnMap'))}"></button>` : '';
        html += `<li class="chud-obj ${STATE_MARK[o.state] ?? ''}${o.id === flashId ? ' flash' : ''}" data-state="${esc(o.state)}">`
          + `<i class="chud-obj-icon" aria-hidden="true"></i><span class="chud-obj-text">${esc(t(o.textKey))}</span>${prog}${mark}</li>`;
      }
      html += '</ul></div>';
    }
    this.el.innerHTML = `${html}</div>`;
    this.el.classList.toggle('collapsed', this.collapsed);
  }

  dispose() {
    this.el.removeEventListener('click', this._onClick);
    this.el.remove();
    this.items.clear();
    this.onFocus = null;
  }
}
