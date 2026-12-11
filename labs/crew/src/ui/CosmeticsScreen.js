// STEEL MEN: Crew - cosmetics shop (block C18; menu -> Cosmetics). A grid of cards (preview colour strip, name, slot, factions,
// price, Get / Owned / Soon), a slot filter and "only for my faction". Tapping a card selects it: the preview shows the active
// pilot's mech wearing it (WorkshopPreview, the same as the workshop). A free item is acquired with Get (the same path a purchase
// will take); premium items show their price and a disabled Soon. Cosmetics belong to the device (both pilots); they are put on in
// the workshop (hangar -> workshop, row Cosmetics). Looks only.
// Rendered into [data-screen="cosmetics"]; own click handler by delegation (data-cs attributes).
//
//   const shop = new CosmeticsScreen(sectionEl, { navigate });  shop.open(); shop.close(); shop.attach(el); shop.dispose();
import { COSMETICS_UI } from '../config/cosmetics.js';
import { MECH_PREVIEW } from '../config/loadout.js';
import { getActivePilot, getCosmetics, getProgress, onCosmeticsChange, updateCosmetics } from '../core/Profile.js';
import { getCosmetic, usedCosmeticSlots } from '../cosmetics/catalog.js';
import { SHOP_STATE, acquireCosmetic, shopEntries } from '../cosmetics/shop.js';
import { cleanCosmeticsShape } from '../cosmetics/shape.js';
import { summarize } from '../loadout/loadout.js';
import { t } from '../i18n/i18n.js';
import { ensureHangarData } from './HangarContext.js';
import { esc } from './HangarFormat.js';
import { pilotHeadHtml } from './PilotFormat.js';
import { WorkshopPreview } from './WorkshopPreview.js';
import { cosmeticDesc, cosmeticFactionsText, cosmeticName, cosmeticPriceText, cosmeticSlotName } from './CosmeticsFormat.js';

const MS = 1000;

export class CosmeticsScreen {
  constructor(el, { navigate }) {
    this.navigate = navigate;
    this.data = null;
    this.error = '';
    this.isOpen = false;
    this.slot = COSMETICS_UI.filterAll;
    this.onlyFaction = false;
    this.sel = null;              // selected item id (preview)
    this.message = '';
    this.messageKind = '';
    this.messageTimer = 0;
    this.preview = null;
    this.el = null;
    this.offCosmetics = null;
    this.onClick = (e) => this.#onClick(e);
    this.onKey = (e) => this.#onKey(e);
    this.attach(el);
  }

  attach(el) {
    this.preview?.dispose();
    this.preview = null;
    this.el?.removeEventListener('click', this.onClick);
    this.el?.removeEventListener('keydown', this.onKey);
    this.el = el;
    el.addEventListener('click', this.onClick);
    el.addEventListener('keydown', this.onKey);
    if (this.isOpen) this.#build();
  }

  open() {
    this.isOpen = true;
    this.error = '';
    this.message = '';
    this.offCosmetics ??= onCosmeticsChange(() => { if (this.isOpen) this.#fill(); });
    this.#build();
    ensureHangarData().then((d) => {
      this.data = d;
      if (this.isOpen) this.#fill();
    }).catch((err) => {
      this.error = err?.message ?? String(err);
      if (this.isOpen) this.#fill();
    });
  }

  close() {
    this.isOpen = false;
    clearTimeout(this.messageTimer);
    this.offCosmetics?.();
    this.offCosmetics = null;
    this.preview?.dispose();
    this.preview = null;
  }

  // ------------------------------------------------------------------------------------------------------------- layout

  #build() {
    this.preview?.dispose();
    this.preview = null;
    this.el.innerHTML = `
      <h2>${t('cosmetics.title')} <span data-role="pilot"></span></h2>
      <p class="menu-muted cs-hint">${t('cosmetics.hint')}</p>
      <div class="cs-main">
        <div class="cs-left">
          <div class="mech-preview" data-role="preview"></div>
          <div class="cs-detail" data-role="detail"></div>
        </div>
        <div class="cs-right">
          <div class="cs-filters">
            <div class="tabs cs-slots" data-role="slots" role="tablist"></div>
            <button class="cs-toggle" data-cs="faction" data-role="faction" aria-pressed="false"></button>
          </div>
          <div class="cs-grid" data-role="grid"></div>
        </div>
      </div>
      <div class="ws-bar">
        <small class="ws-msg" data-role="msg" role="status"></small>
        <div class="menu-actions">
          <button class="menu-btn" data-cs="back">${t('common.back')}</button>
          <button class="menu-btn" data-cs="workshop">${t('hangar.workshop')}</button>
        </div>
      </div>`;
    this.#fill();
  }

  #q(role) { return this.el.querySelector(`[data-role="${role}"]`); }

  #fill() {
    const d = this.data;
    const pilot = getActivePilot();
    const faction = pilot?.faction ?? getProgress().faction ?? null;
    this.#q('pilot').innerHTML = pilotHeadHtml(pilot, d?.catalog);
    const msg = this.#q('msg');
    msg.textContent = this.error ? t('hangar.error', { error: this.error }) : this.message;
    msg.className = `ws-msg ${this.error ? 'down' : this.messageKind}`;
    const toggle = this.#q('faction');
    toggle.textContent = t('cosmetics.filter.myFaction');
    toggle.classList.toggle('on', this.onlyFaction);
    toggle.setAttribute('aria-pressed', String(this.onlyFaction));
    const cat = d?.cosmetics;
    if (!cat) {
      for (const role of ['slots', 'grid', 'detail']) this.#q(role).innerHTML = '';
      if (!this.error) this.#q('grid').innerHTML = `<p class="menu-muted">${t('hangar.loading')}</p>`;
      return;
    }
    // slot filter: All + the slots that have items
    const slots = usedCosmeticSlots(cat);
    if (this.slot !== COSMETICS_UI.filterAll && !slots.includes(this.slot)) this.slot = COSMETICS_UI.filterAll;
    const tab = (value, label) => `<button class="tab ${value === this.slot ? 'on' : ''}" role="tab" aria-selected="${value === this.slot}" data-cs-slot="${esc(value)}">${esc(label)}</button>`;
    this.#q('slots').innerHTML = tab(COSMETICS_UI.filterAll, t('cosmetics.filter.all')) + slots.map((s) => tab(s, cosmeticSlotName(s))).join('');
    // cards
    const state = getCosmetics();
    const entries = shopEntries(cat, state, { slot: this.slot === COSMETICS_UI.filterAll ? null : this.slot, faction, onlyFaction: this.onlyFaction });
    if (!this.sel || !entries.some((e) => e.item.id === this.sel)) this.sel = entries[0]?.item.id ?? null;
    this.#q('grid').innerHTML = entries.length === 0 ? `<p class="menu-muted">${t('cosmetics.empty')}</p>`
      : entries.map((e) => this.#cardHtml(e, d)).join('');
    this.#fillDetail(entries.find((e) => e.item.id === this.sel) ?? null, d);
    this.#ensurePreview(entries.find((e) => e.item.id === this.sel) ?? null, d);
  }

  #cardHtml({ item, state, fits }, d) {
    const action = state === SHOP_STATE.OWNED ? `<span class="cs-tag owned">${t('cosmetics.owned')}</span>`
      : (state === SHOP_STATE.GET ? `<button class="menu-btn primary cs-get" data-cs-get="${esc(item.id)}">${t('cosmetics.get')}</button>`
        : `<button class="menu-btn cs-soon" disabled>${t('cosmetics.soon')}</button>`);
    return `<div class="cs-card ${item.id === this.sel ? 'on' : ''} ${fits ? '' : 'other'}" data-cs-item="${esc(item.id)}" role="button" tabindex="0" aria-pressed="${item.id === this.sel}">
      <span class="cs-card-name">${esc(cosmeticName(item))}</span>
      <small>${esc(cosmeticSlotName(item.slot))} · ${esc(cosmeticFactionsText(item, d.catalog))}</small>
      <span class="cs-card-price">${esc(cosmeticPriceText(item))}</span>
      ${action}</div>`;
  }

  #fillDetail(entry, d) {
    const host = this.#q('detail');
    if (!entry) { host.innerHTML = ''; return; }
    const { item, fits } = entry;
    const desc = cosmeticDesc(item);
    host.innerHTML = `<b>${esc(cosmeticName(item))}</b> <small>${esc(cosmeticSlotName(item.slot))} · ${esc(cosmeticFactionsText(item, d.catalog))} · ${esc(cosmeticPriceText(item))}</small>`
      + (desc ? `<p>${esc(desc)}</p>` : '')
      + (fits ? '' : `<div class="st-note down">${t('cosmetics.otherFaction')}</div>`);
  }

  /** The active pilot's mech with the selected item (instead of what it wears in that slot) when the faction may wear it */
  #ensurePreview(entry, d) {
    const host = this.#q('preview');
    const active = getProgress().active;
    const s = active ? summarize(d.catalog, active) : null;
    if (!host || !s) return;
    this.preview ??= new WorkshopPreview(host);
    const worn = { ...(cleanCosmeticsShape(active.cosmetics) ?? {}) };
    if (entry?.fits) worn[entry.item.slot] = entry.item.id;
    this.preview.setCosmetics(worn);
    this.preview.setFocus(entry?.fits ? entry.item.slot : null);   // the selected piece: the camera looks at its slot
    this.preview.setModel(s.model, MECH_PREVIEW.teamColor, active);   // [C62] the loadout's V2 parts
    this.preview.start();
  }

  #say(text, kind = '') {
    this.message = text;
    this.messageKind = kind;
    clearTimeout(this.messageTimer);
    this.messageTimer = setTimeout(() => { this.message = ''; if (this.isOpen) this.#fill(); }, COSMETICS_UI.messageSeconds * MS);
  }

  // ------------------------------------------------------------------------------------------------------------- actions

  #acquire(id) {
    const cat = this.data?.cosmetics;
    const item = getCosmetic(cat, id);
    if (!item) return;
    this.sel = id;
    const r = updateCosmetics((draft) => acquireCosmetic(draft, cat, id));   // listeners re-draw the screen
    this.#say(r.ok ? t('cosmetics.got', { item: cosmeticName(item) }) : t(`cosmetics.error.${r.code}`), r.ok ? 'up' : 'down');
    this.#fill();
  }

  #onClick(e) {
    const btn = e.target.closest('button');
    if (btn?.disabled) return;
    if (btn?.dataset.csGet) { this.#acquire(btn.dataset.csGet); return; }
    if (btn?.dataset.csSlot) { this.slot = btn.dataset.csSlot; this.#fill(); return; }
    const cs = btn?.dataset.cs;
    if (cs === 'faction') { this.onlyFaction = !this.onlyFaction; this.#fill(); return; }
    if (cs === 'back') { this.navigate('home'); return; }
    if (cs === 'workshop') { this.navigate('workshop'); return; }
    const card = e.target.closest('[data-cs-item]');
    if (card) { this.sel = card.dataset.csItem; this.#fill(); }
  }

  /** Enter / Space on a focused card selects it (the cards are not buttons: a card holds its own Get button) */
  #onKey(e) {
    if (e.defaultPrevented || (e.code !== 'Enter' && e.code !== 'Space')) return;
    const card = e.target?.dataset?.csItem ? e.target : null;
    if (!card) return;
    e.preventDefault();
    this.sel = card.dataset.csItem;
    this.#fill();
    this.el.querySelector(`[data-cs-item="${CSS.escape(this.sel)}"]`)?.focus();
  }

  dispose() {
    this.close();
    this.el?.removeEventListener('click', this.onClick);
    this.el?.removeEventListener('keydown', this.onKey);
    this.el = null;
  }
}
