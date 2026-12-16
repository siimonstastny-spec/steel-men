// STEEL MEN: Crew - cosmetics shop (block C18; menu -> Cosmetics). A grid of cards (preview colour strip, name, slot, factions,
// price, Get / Owned / Soon), a slot filter and "only for my faction". Tapping a card selects it: the preview shows the active
// pilot's mech wearing it (WorkshopPreview, the same as the workshop). A free item is acquired with Get (the same path a purchase
// will take); premium items show their price and a disabled Soon. Cosmetics belong to the device (both pilots); they are put on in
// the workshop (hangar -> workshop, row Cosmetics). Looks only.
// [C87] Tab Portraits: the cosmetic pilot portraits (data/portraits.json set cosmetic) with the same Get / Owned / Soon rules and
// the same ownership (profile.cosmetics.owned); an owned one can be put on the active pilot at once ("Use for my pilot").
// [C91] The Portraits tab also lists the portraits earned in the campaign (set campaign): locked "Campaign: <chapter>" until
// profile.campaign.rewards holds them (never sold), then owned and usable like the others.
// [C136] Under the preview: the mech paint row (data/paints.json swatches) of the active pilot (pilot.paint, per pilot like the
// portrait). It paints the own mech in co-op, Practice, free for all and the campaign (bots get random palette colours /
// their mission side's colour); every preview (here, hangar, workshop: PREVIEW_OWN_PAINT) shows it at once.
// Rendered into [data-screen="cosmetics"]; own click handler by delegation (data-cs attributes).
//
//   const shop = new CosmeticsScreen(sectionEl, { navigate });  shop.open(); shop.close(); shop.attach(el); shop.dispose();
import { COSMETICS_UI } from '../config/cosmetics.js';
import { getActivePilot, getCosmetics, getPilotPortrait, getPilots, getProgress, onCosmeticsChange, setPilotPortrait, updateCosmetics } from '../core/Profile.js';
import { getCampaign, onCampaignChange } from '../core/Profile.js';   // [C91] portraits earned in the campaign
import { isCampaignPortrait } from '../portraits/catalog.js';
import { portraitLockText } from '../portraits/html.js';
import { getCosmetic, usedCosmeticSlots } from '../cosmetics/catalog.js';
import { SHOP_STATE, acquireCosmetic, acquirePortrait, portraitShopEntries, shopEntries } from '../cosmetics/shop.js';   // [C87] portraits
import { PORTRAIT_UI } from '../config/portraits.js';
import { getPortrait } from '../portraits/catalog.js';
import { loadPortraitCatalog } from '../portraits/data.js';
import { portraitFaceHtml, portraitName } from '../portraits/html.js';
import { cleanCosmeticsShape } from '../cosmetics/shape.js';
import { summarize } from '../loadout/loadout.js';
import { t } from '../i18n/i18n.js';
import { ensureHangarData } from './HangarContext.js';
import { esc } from './HangarFormat.js';
import { pilotHeadHtml } from './PilotFormat.js';
import { PREVIEW_OWN_PAINT, WorkshopPreview } from './WorkshopPreview.js';   // [C136] the active pilot's paint
import { cosmeticDesc, cosmeticFactionsText, cosmeticName, cosmeticPriceText, cosmeticSlotName } from './CosmeticsFormat.js';
import { getPaint, onPaintChange, setPaint } from '../core/Profile.js';   // [C136] mech paint
import { loadPaintPalette } from '../cosmetics/paints.js';
import { PAINT_UI } from '../config.js';

const HEX_DIGITS = 6;
const hexCss = (c) => `#${c.toString(16).padStart(HEX_DIGITS, '0')}`;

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
    this.selPortrait = null;      // [C87] selected portrait id (Portraits tab)
    this.portraits = null;        // [C87] portrait catalog (src/portraits/data.js)
    this.message = '';
    this.messageKind = '';
    this.messageTimer = 0;
    this.preview = null;
    this.el = null;
    this.offCosmetics = null;
    this.palette = null;          // [C136] data/paints.json (src/cosmetics/paints.js)
    this.offPaint = null;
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
    this.offCampaign ??= onCampaignChange(() => { if (this.isOpen) this.#fill(); });   // [C91] a reward earned (debug / import)
    this.offPaint ??= onPaintChange(() => { if (this.isOpen) this.#fill(); });   // [C136] chosen here / imported
    this.#build();
    loadPaintPalette().then((pal) => {   // [C136] the paint row (never rejects)
      this.palette = pal;
      if (this.isOpen) this.#fill();
    });
    loadPortraitCatalog().then((cat) => {   // [C87] the Portraits tab
      this.portraits = cat;
      if (this.isOpen) this.#fill();
    });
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
    this.offCampaign?.();   // [C91]
    this.offCampaign = null;
    this.offPaint?.();   // [C136]
    this.offPaint = null;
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
          <div class="cs-paint" data-role="paint"></div>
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
    this.#fillPaint();   // [C136]
    const cat = d?.cosmetics;
    if (!cat) {
      for (const role of ['slots', 'grid', 'detail']) this.#q(role).innerHTML = '';
      if (!this.error) this.#q('grid').innerHTML = `<p class="menu-muted">${t('hangar.loading')}</p>`;
      return;
    }
    // slot filter: All + the slots that have items; [C87] + Portraits when the data has cosmetic portraits
    const slots = usedCosmeticSlots(cat);
    const portraitEntries = portraitShopEntries(this.portraits, getCosmetics(), { earned: getCampaign().rewards });   // [C91] + campaign portraits
    const portraitTab = portraitEntries.length > 0;
    if (this.slot !== COSMETICS_UI.filterAll && !slots.includes(this.slot) && !(portraitTab && this.slot === PORTRAIT_UI.shopTab)) this.slot = COSMETICS_UI.filterAll;
    const tab = (value, label) => `<button class="tab ${value === this.slot ? 'on' : ''}" role="tab" aria-selected="${value === this.slot}" data-cs-slot="${esc(value)}">${esc(label)}</button>`;
    this.#q('slots').innerHTML = tab(COSMETICS_UI.filterAll, t('cosmetics.filter.all')) + slots.map((s) => tab(s, cosmeticSlotName(s))).join('')
      + (portraitTab ? tab(PORTRAIT_UI.shopTab, t('portrait.shopTab')) : '');
    toggle.hidden = this.slot === PORTRAIT_UI.shopTab;   // [C87] portraits fit every faction
    if (this.slot === PORTRAIT_UI.shopTab) { this.#fillPortraits(portraitEntries, d); return; }
    // cards
    const state = getCosmetics();
    const entries = shopEntries(cat, state, { slot: this.slot === COSMETICS_UI.filterAll ? null : this.slot, faction, onlyFaction: this.onlyFaction });
    if (!this.sel || !entries.some((e) => e.item.id === this.sel)) this.sel = entries[0]?.item.id ?? null;
    this.#q('grid').innerHTML = entries.length === 0 ? `<p class="menu-muted">${t('cosmetics.empty')}</p>`
      : entries.map((e) => this.#cardHtml(e, d)).join('');
    this.#fillDetail(entries.find((e) => e.item.id === this.sel) ?? null, d);
    this.#ensurePreview(entries.find((e) => e.item.id === this.sel) ?? null, d);
  }

  // ---------------------------------------------------------------------------------------------------- [C136] paint row

  /** The palette's swatches (the chosen one pressed) with the chosen colour's name; empty until the palette is loaded */
  #fillPaint() {
    const host = this.#q('paint');
    const pal = this.palette;
    if (!host) return;
    if (!pal) { host.innerHTML = ''; return; }
    const mine = pal.ids.includes(getPaint()) ? getPaint() : pal.defaultId;
    const size = `${PAINT_UI.swatchPx}px`;
    const swatches = pal.ids.map((id, k) => {
      const on = id === mine;
      const name = esc(t(`paint.${id}`));
      // [C137] the RTS colour swatch look (menu.css .cs-swatch = RTS .swatch: square, the chosen one framed + neon); the
      // colour comes in --c, the size from PAINT_UI (never under the touch target: menu.css)
      return `<button type="button" class="cs-swatch ${on ? 'on' : ''}" data-cs-paint="${esc(id)}" aria-pressed="${on}" title="${name}" aria-label="${name}"
        style="--c:${hexCss(pal.colors[k])};width:${size};height:${size}"></button>`;
    }).join('');
    host.innerHTML = `<b>${esc(t('paint.chosen', { name: t(`paint.${mine}`) }))}</b> <small class="menu-muted">${esc(t('paint.hint'))}</small>
      <div style="display:flex;flex-wrap:wrap;gap:${PAINT_UI.gapPx}px;margin-top:${PAINT_UI.gapPx}px">${swatches}</div>`;
  }

  /** The device's mech wears paint `id` from now on (listeners re-draw the screen and the preview) */
  #choosePaint(id) {
    if (!this.palette?.ids.includes(id) || !setPaint(id)) return;
    this.#say(t('paint.chosen', { name: t(`paint.${id}`) }), 'up');
    this.#fill();
  }

  // ------------------------------------------------------------------------------------------------- [C87] portraits tab

  /** Cards of the cosmetic portraits (face, name, price, Get / Owned / Soon); the detail shows the selected face large with
   *  "Use for my pilot" once it is owned. The preview keeps the pilot's mech as it is. */
  #fillPortraits(entries, d) {
    if (!this.selPortrait || !entries.some((e) => e.item.id === this.selPortrait)) this.selPortrait = entries[0]?.item.id ?? null;
    this.#q('grid').innerHTML = entries.map((e) => this.#portraitCardHtml(e)).join('');
    const sel = entries.find((e) => e.item.id === this.selPortrait) ?? null;
    const host = this.#q('detail');
    if (!sel) host.innerHTML = '';
    else {
      const { item, state } = sel;
      const slot = getPilots().active;
      const mine = getActivePilot() && getPilotPortrait(slot) === item.id;
      const use = state !== SHOP_STATE.OWNED || !getActivePilot() ? ''
        : (mine ? `<div class="st-note up">${t('portrait.inUse')}</div>`
          : `<button class="menu-btn primary" data-cs-use="${esc(item.id)}">${t('portrait.use')}</button>`);
      host.innerHTML = `${portraitFaceHtml(item.id, { size: 'detail', cat: this.portraits })}<b>${esc(portraitName(item))}</b>
        <small>${esc(t(isCampaignPortrait(item) ? 'portrait.campaign' : 'portrait.cosmetic'))} · ${esc(portraitLockText(item))}</small>${use}`;   // [C91]
    }
    this.#ensurePreview(null, d);
  }

  #portraitCardHtml({ item, state }) {
    // [C91] a campaign portrait not earned yet: a lock tag, never a Get button
    const action = state === SHOP_STATE.OWNED ? `<span class="cs-tag owned">${t('cosmetics.owned')}</span>`
      : (state === SHOP_STATE.GET ? `<button class="menu-btn primary cs-get" data-cs-get-portrait="${esc(item.id)}">${t('cosmetics.get')}</button>`
        : state === SHOP_STATE.CAMPAIGN ? `<span class="cs-tag campaign">${t('portrait.locked')}</span>`
          : `<button class="menu-btn cs-soon" disabled>${t('cosmetics.soon')}</button>`);
    const on = item.id === this.selPortrait;
    return `<div class="cs-card ${on ? 'on' : ''}" data-cs-portrait="${esc(item.id)}" role="button" tabindex="0" aria-pressed="${on}">
      ${portraitFaceHtml(item.id, { size: 'picker', cat: this.portraits })}
      <span class="cs-card-name">${esc(portraitName(item))}</span>
      <span class="cs-card-price">${esc(portraitLockText(item))}</span>
      ${action}</div>`;
  }

  #acquirePortrait(id) {
    const item = getPortrait(this.portraits, id);
    if (!item) return;
    this.selPortrait = id;
    const r = updateCosmetics((draft) => acquirePortrait(draft, this.portraits, id));   // listeners re-draw the screen
    this.#say(r.ok ? t('cosmetics.got', { item: portraitName(item) }) : t(`cosmetics.error.${r.code}`), r.ok ? 'up' : 'down');
    this.#fill();
  }

  /** The active pilot wears the (owned) portrait from now on */
  #usePortrait(id) {
    const r = setPilotPortrait(getPilots().active, id);
    this.#say(r.ok ? t('portrait.used', { name: portraitName(id) }) : t(`portrait.error.${r.code}`), r.ok ? 'up' : 'down');
    this.#fill();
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
    this.preview.setModel(s.model, PREVIEW_OWN_PAINT, active);   // [C62] the loadout's V2 parts; [C136] the pilot's paint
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
    if (btn?.dataset.csGetPortrait) { this.#acquirePortrait(btn.dataset.csGetPortrait); return; }   // [C87]
    if (btn?.dataset.csUse) { this.#usePortrait(btn.dataset.csUse); return; }
    if (btn?.dataset.csPaint) { this.#choosePaint(btn.dataset.csPaint); return; }   // [C136]
    if (btn?.dataset.csSlot) { this.slot = btn.dataset.csSlot; this.#fill(); return; }
    const cs = btn?.dataset.cs;
    if (cs === 'faction') { this.onlyFaction = !this.onlyFaction; this.#fill(); return; }
    if (cs === 'back') { this.navigate('home'); return; }
    if (cs === 'workshop') { this.navigate('workshop'); return; }
    const card = e.target.closest('[data-cs-item]');
    if (card) { this.sel = card.dataset.csItem; this.#fill(); return; }
    const face = e.target.closest('[data-cs-portrait]');   // [C87]
    if (face) { this.selPortrait = face.dataset.csPortrait; this.#fill(); }
  }

  /** Enter / Space on a focused card selects it (the cards are not buttons: a card holds its own Get button) */
  #onKey(e) {
    if (e.defaultPrevented || (e.code !== 'Enter' && e.code !== 'Space')) return;
    const face = e.target?.dataset?.csPortrait ? e.target : null;   // [C87] a portrait card
    if (face) {
      e.preventDefault();
      this.selPortrait = face.dataset.csPortrait;
      this.#fill();
      this.el.querySelector(`[data-cs-portrait="${CSS.escape(this.selPortrait)}"]`)?.focus();
      return;
    }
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
