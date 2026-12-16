// STEEL MEN: Crew - hangar screen (block C6): the active loadout (model preview + summary), credits / pilot level, and the
// buttons Skills / Workshop / Back. Rendered into the menu section [data-screen="hangar"]. [C90] The old missions (button,
// result banner, tier) are gone: parts are bought in the workshop by pilot level.
//
//   const hangar = new HangarScreen(sectionEl, { navigate: (screen) => ... });
//   hangar.open();  hangar.close();  hangar.dispose();
//   hangar.attach(newSectionEl)       // the menu was rebuilt (language change): re-render into the new element
//
// Own click handler by delegation (data-hg attributes), so it never clashes with the menu's data-action buttons.
// [C87] The pilot's portrait in the heading is a button: a tap opens the portrait picker (pickPortraitDialog).
import { LOADOUT_SLOTS } from '../config/loadout.js';
import { getActivePilot, getOwnedPortraitIds, getPilotPortrait, getPilots, getProgress, setPilotPortrait } from '../core/Profile.js';   // [C87] portrait, [C91] owned = cosmetics + campaign rewards
import { loadPortraitCatalog, portraitCatalogNow } from '../portraits/data.js';   // [C87]
import { pickPortraitDialog } from './PortraitPicker.js';
import { getPart } from '../loadout/catalog.js';
import { summarize } from '../loadout/loadout.js';
import { t } from '../i18n/i18n.js';
import { ensureHangarData } from './HangarContext.js';
import { esc, factionName, money, partName, slotName, summaryHtml, weaponText } from './HangarFormat.js';
import { PREVIEW_OWN_PAINT, WorkshopPreview } from './WorkshopPreview.js';   // [C136] the active pilot's paint
import { freePointsBadge, pilotFreePoints, pilotHeadHtml, pilotLevel } from './PilotFormat.js';   // [C14] pilot name and faction in the heading, [C16] free points
import { cleanCosmeticsShape } from '../cosmetics/shape.js';                 // [C18] worn cosmetics (row + preview)
import { getCosmetic } from '../cosmetics/catalog.js';
import { cosmeticName } from './CosmeticsFormat.js';

export class HangarScreen {
  /**
   * @param {HTMLElement} el  the section element
   * @param {{ navigate: (screen: string) => void }} opts
   */
  constructor(el, { navigate }) {
    this.navigate = navigate;
    this.data = null;
    this.error = '';
    this.isOpen = false;
    this.preview = null;
    this.picking = false;         // [C87] the portrait dialog is open
    this.onClick = (e) => this.#onClick(e);
    this.el = null;
    this.attach(el);
  }

  /** Binds the screen to a (new) section element; re-renders when it is open */
  attach(el) {
    this.#teardown();
    this.el = el;
    el.addEventListener('click', this.onClick);
    if (this.isOpen) this.#build();
  }

  open() {
    this.isOpen = true;
    this.error = '';
    this.#build();
    if (!portraitCatalogNow()) loadPortraitCatalog().then(() => { if (this.isOpen) this.#fill(); });   // [C87] the face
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
    this.#teardownPreview();
  }

  #teardownPreview() {
    this.preview?.dispose();
    this.preview = null;
  }

  #teardown() {
    this.#teardownPreview();
    this.el?.removeEventListener('click', this.onClick);
  }

  #build() {
    this.#teardownPreview();
    this.el.innerHTML = `
      <h2>${t('hangar.title')} <span data-role="pilot"></span></h2>
      <div class="hg-top" data-role="top"></div>
      <div class="hg-body">
        <div class="mech-preview" data-role="preview"></div>
        <div class="hg-info">
          <div data-role="faction" class="hg-faction"></div>
          <div data-role="parts" class="hg-parts"></div>
          <div data-role="stats" class="hg-stats"></div>
        </div>
      </div>
      <small class="menu-warn menu-error" data-role="error" role="alert" hidden></small>
      <div class="menu-actions">
        <button class="menu-btn" data-hg="back">${t('common.back')}</button>
        <button class="menu-btn" data-hg="skills" data-role="skills">${t('skill.title')}</button>
        <button class="menu-btn primary" data-hg="workshop">${t('hangar.workshop')}</button>
      </div>`;
    this.#fill();
  }

  #fill() {
    const q = (role) => this.el.querySelector(`[data-role="${role}"]`);
    const progress = getProgress();
    q('pilot').innerHTML = pilotHeadHtml(getActivePilot(), this.data?.catalog, 'data-hg="portrait"');   // [C14]; [C87] tap = portrait
    q('top').innerHTML = `<span>${t('hangar.credits')}: <b>${money(progress.credits)}</b></span><span>${t('hangar.level')}: <b>${pilotLevel(getActivePilot(), this.data?.progression ?? null)}</b></span>`;   // [C90] pilot level instead of the tier
    // [C16] Skills button + badge of free skill points
    q('skills').innerHTML = `${t('skill.title')}${freePointsBadge(pilotFreePoints(getActivePilot(), this.data?.progression ?? null))}`;
    const err = q('error');
    err.textContent = this.error ? t('hangar.error', { error: this.error }) : '';
    err.hidden = !this.error;
    const d = this.data;
    if (!d || !progress.active) {
      for (const role of ['faction', 'parts', 'stats']) q(role).innerHTML = '';
      if (!this.error) q('parts').innerHTML = `<p class="menu-muted">${t('hangar.loading')}</p>`;
      return;
    }
    const s = summarize(d.catalog, progress.active);
    if (!s) return;
    q('faction').innerHTML = `<span class="hg-faction-name">${esc(factionName(d.catalog, s.faction))}</span> <small>${t('loadout.stat.power')} <b>${s.power}</b></small>`;
    const rows = LOADOUT_SLOTS.map((slot, i) => {
      const part = getPart(d.catalog, progress.active[slot]);
      const w = slot === 'armL' ? s.weapons[0] : (slot === 'armR' ? s.weapons[1] : null);
      return `<div class="hg-part"><span>${slotName(slot)}</span><b>${part ? esc(partName(part)) : '-'}</b>${i >= 2 ? `<small>${esc(weaponText(w))}</small>` : '<small></small>'}</div>`;
    });
    // [C18] what the loadout wears (one row, only when anything is worn)
    const worn = Object.values(cleanCosmeticsShape(progress.active.cosmetics) ?? {}).map((id) => getCosmetic(d.cosmetics, id)).filter(Boolean);
    if (worn.length > 0) rows.push(`<div class="hg-part"><span>${t('hangar.cosmetics')}</span><b>${worn.map((it) => esc(cosmeticName(it))).join(', ')}</b><small></small></div>`);
    q('parts').innerHTML = rows.join('');
    q('stats').innerHTML = summaryHtml(s);
    this.#ensurePreview(s.model, progress.active.cosmetics ?? null, progress.active);
  }

  #ensurePreview(model, cosmetics = null, loadout = null) {
    const host = this.el.querySelector('[data-role="preview"]');
    if (!host) return;
    this.preview ??= new WorkshopPreview(host);
    this.preview.setCosmetics(cosmetics);   // [C18]
    this.preview.setModel(model, PREVIEW_OWN_PAINT, loadout);   // [C62] the loadout's V2 parts; [C136] in the pilot's paint
    this.preview.start();
  }

  /** [C87] Portrait picker for the active pilot; a chosen face is saved at once and the heading re-drawn */
  async #changePortrait() {
    const slot = getPilots().active;
    if (!getActivePilot() || this.picking) return;
    this.picking = true;
    try {
      const cat = await loadPortraitCatalog();
      const id = await pickPortraitDialog({ cat, owned: getOwnedPortraitIds(), selected: getPilotPortrait(slot) });
      if (id && setPilotPortrait(slot, id).ok && this.isOpen) this.#fill();
    } finally {
      this.picking = false;
    }
  }

  #onClick(e) {
    const hg = e.target.closest('button')?.dataset.hg;
    if (hg === 'back') this.navigate('home');
    else if (hg === 'workshop') this.navigate('workshop');
    else if (hg === 'skills') this.navigate('pilotSkills');   // [C16] PilotSkillsScreen
    else if (hg === 'portrait') this.#changePortrait();       // [C87]
  }

  dispose() {
    this.isOpen = false;
    this.#teardown();
    this.el = null;
  }
}
