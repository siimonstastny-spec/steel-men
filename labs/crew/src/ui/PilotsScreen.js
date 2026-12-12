// STEEL MEN: Crew - "Pilots" screen (block C14): the two pilot slots of the device. An occupied slot shows the pilot (emblem, name,
// faction, level, credits, parts owned; [C90] tier and missions done are gone) with Select (make it active) and Reset pilot; an
// empty slot has New pilot. Reset = two confirmations, then the slot is cleared completely (credits, parts, XP, skills) and the New pilot screen
// opens for that slot (a new faction choice; leaving it keeps the slot empty).
// [C87] The pilot's portrait is a button: a tap opens the portrait picker (pickPortraitDialog), the change is saved at once.
// Mouse / touch: buttons. Keyboard: Tab + Enter, Esc = back (the menu's).
//
//   const s = new PilotsScreen(sectionEl, { navigate, onCreate: (slot) => ... });  s.open(); s.close(); s.attach(el); s.dispose();
import { getOwnedPortraitIds, getPilotPortrait, getPilots, onPilotChange, resetPilot, setActivePilot, setPilotPortrait } from '../core/Profile.js';   // [C87] portrait, [C91] owned = cosmetics + campaign rewards
import { t } from '../i18n/i18n.js';
import { choiceDialog } from './ChoiceDialog.js';
import { hangarDataNow } from './HangarContext.js';
import { esc, money } from './HangarFormat.js';
import { factionEmblem, pilotLevelHtml, pilotPortraitHtml } from './PilotFormat.js';
import { loadPortraitCatalog, portraitCatalogNow } from '../portraits/data.js';
import { pickPortraitDialog } from './PortraitPicker.js';

export class PilotsScreen {
  /**
   * @param {HTMLElement} el  the section element [data-screen="pilots"]
   * @param {{ navigate: (screen: string) => void, onCreate: (slot: number) => void }} opts  onCreate opens New pilot for the slot
   */
  constructor(el, { navigate, onCreate }) {
    this.navigate = navigate;
    this.onCreate = onCreate;
    this.isOpen = false;
    this.busy = false;          // a reset dialog is open
    this.el = null;
    this.offPilots = null;
    this.onClick = (e) => this.#onClick(e);
    this.attach(el);
  }

  attach(el) {
    this.el?.removeEventListener('click', this.onClick);
    this.el = el;
    el.addEventListener('click', this.onClick);
    if (this.isOpen) this.#build();
  }

  open() {
    this.isOpen = true;
    this.offPilots ??= onPilotChange(() => { if (this.isOpen) this.#fill(); });
    this.#build();
    if (!portraitCatalogNow()) loadPortraitCatalog().then(() => { if (this.isOpen) this.#fill(); });   // [C87] faces
    if (typeof matchMedia === 'function' && matchMedia('(pointer: fine)').matches) this.el.querySelector('.pilot-slot button:not(:disabled)')?.focus();
  }

  close() {
    this.isOpen = false;
    this.offPilots?.();
    this.offPilots = null;
  }

  #build() {
    this.el.innerHTML = `
      <h2>${t('pilot.title')}</h2>
      <p class="menu-muted pilot-intro">${t('pilot.intro')}</p>
      <div class="pilot-slots" data-role="slots"></div>
      <div class="menu-actions">
        <button class="menu-btn" data-pl="back">${t('common.back')}</button>
      </div>`;
    this.#fill();
  }

  #fill() {
    const host = this.el?.querySelector('[data-role="slots"]');
    if (!host) return;
    const { active, slots } = getPilots();
    host.innerHTML = slots.map((pilot, i) => (pilot ? this.#pilotHtml(pilot, i, i === active) : this.#emptyHtml(i))).join('');
  }

  #pilotHtml(pilot, i, isActive) {
    const catalog = hangarDataNow()?.catalog ?? null;
    const progression = hangarDataNow()?.progression ?? null;   // [C15] level and XP
    const p = pilot.progress;
    return `<div class="pilot-slot ${isActive ? 'on' : ''}">
      <div class="pilot-slot-head">${pilotPortraitHtml(pilot, 'card', `data-portrait="${i}"`)}${factionEmblem(pilot.faction, catalog)}
        <span class="pilot-card-body"><b>${esc(pilot.name)}</b>
          ${pilotLevelHtml(pilot, catalog, progression)}</span></div>
      <div class="st-row"><span>${t('hangar.credits')}</span><b>${money(p.credits)}</b></div>
      <div class="st-row"><span>${t('pilot.partsOwned')}</span><b>${p.owned.length}</b></div>
      <div class="pilot-slot-actions">
        <button class="menu-btn ${isActive ? '' : 'primary'}" data-select="${i}" ${isActive ? 'disabled' : ''}>${t(isActive ? 'pilot.active' : 'pilot.select')}</button>
        <button class="menu-btn danger" data-reset="${i}">${t('pilot.reset')}</button>
      </div></div>`;
  }

  #emptyHtml(i) {
    return `<div class="pilot-slot empty">
      <div class="pilot-slot-head"><span class="pilot-card-body"><b>${t('pilot.emptySlot', { n: i + 1 })}</b></span></div>
      <div class="pilot-slot-actions"><button class="menu-btn primary" data-create="${i}">${t('pilot.create.title')}</button></div></div>`;
  }

  /** Two confirmations, then the slot is cleared and New pilot opens for it */
  async #reset(i) {
    const pilot = getPilots().slots[i];
    if (!pilot || this.busy) return;
    this.busy = true;
    try {
      const choices = (labelKey) => [{ id: 'cancel', labelKey: 'common.cancel' }, { id: 'reset', labelKey, danger: true }];
      const params = { name: pilot.name };
      const first = await choiceDialog({ messageKey: 'pilot.reset.confirm', params, choices: choices('pilot.reset'), cancelId: 'cancel', defaultId: 'cancel' });
      if (first !== 'reset') return;
      const second = await choiceDialog({ messageKey: 'pilot.reset.confirmAgain', params, choices: choices('pilot.reset.final'), cancelId: 'cancel', defaultId: 'cancel' });
      if (second !== 'reset' || getPilots().slots[i] !== pilot) return;
      resetPilot(i);
      this.onCreate?.(i);
    } finally {
      this.busy = false;
    }
  }

  /** [C87] Portrait picker for the pilot of slot i (any time); a chosen face is saved at once */
  async #changePortrait(i) {
    if (!getPilots().slots[i] || this.busy) return;
    this.busy = true;
    try {
      const cat = await loadPortraitCatalog();
      const id = await pickPortraitDialog({ cat, owned: getOwnedPortraitIds(), selected: getPilotPortrait(i) });
      if (id) setPilotPortrait(i, id);   // the pilot listeners re-draw the slots
    } finally {
      this.busy = false;
    }
  }

  #onClick(e) {
    const btn = e.target.closest('button');
    if (!btn || btn.disabled || this.busy) return;
    const d = btn.dataset;
    if (d.portrait !== undefined) this.#changePortrait(Number(d.portrait));   // [C87]
    else if (d.select !== undefined) setActivePilot(Number(d.select));
    else if (d.create !== undefined) this.onCreate?.(Number(d.create));
    else if (d.reset !== undefined) this.#reset(Number(d.reset));
    else if (d.pl === 'back') this.navigate('home');
  }

  dispose() {
    this.close();
    this.el?.removeEventListener('click', this.onClick);
    this.el = null;
  }
}
