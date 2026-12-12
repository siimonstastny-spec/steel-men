// STEEL MEN: Crew - "New pilot" screen (block C14): the pilot's name and one of the factions (cards with the emblem / colour, a short
// description and the start kit: the part names as in the workshop). Confirm = createPilot + the start kit of the faction
// (ensureStarted) + the new pilot is active + back home. Opened by the menu on the first run (no pilot: there is no way back until a
// pilot exists) and from the Pilots screen for an empty / just reset slot.
// [C87] Also the pilot's portrait (PortraitPicker, both genders; the slot's default is chosen until the player picks another).
// Mouse / touch: tap a card, type the name, tap Create. Keyboard: arrows pick a card (outside the name field), Enter = create,
// Esc = back (the menu's; not while no pilot exists).
//
//   const s = new PilotCreateScreen(sectionEl, { navigate });  s.setSlot(1); s.open(); s.close(); s.attach(el); s.dispose();
import { LOADOUT_SLOTS } from '../config/loadout.js';
import { PILOT_LIMITS } from '../config/pilots.js';
import { cleanPilotName, createPilot, getActivePilot, getOwnedPortraitIds, getPilots, updateProgress } from '../core/Profile.js';   // [C91] owned portraits = cosmetics + campaign rewards
import { getPart, startKit } from '../loadout/catalog.js';
import { ensureStarted } from '../loadout/progress.js';
import { t } from '../i18n/i18n.js';
import { ensureHangarData } from './HangarContext.js';
import { esc, partName, slotName, weaponTypeName } from './HangarFormat.js';
import { factionEmblem, pilotFactionDesc, pilotFactionName } from './PilotFormat.js';
import { defaultPortrait, getPortrait, portraitOwned } from '../portraits/catalog.js';
import { loadPortraitCatalog } from '../portraits/data.js';
import { portraitLockedHint } from '../portraits/html.js';   // [C87 QA] [C91] the locked hint (shop / campaign)
import { PortraitPicker } from './PortraitPicker.js';

export class PilotCreateScreen {
  /**
   * @param {HTMLElement} el  the section element [data-screen="pilotCreate"]
   * @param {{ navigate: (screen: string) => void }} opts
   */
  constructor(el, { navigate }) {
    this.navigate = navigate;
    this.data = null;
    this.error = '';
    this.loadError = '';
    this.isOpen = false;
    this.slot = 0;
    this.name = '';
    this.faction = null;
    this.portrait = null;       // [C87] chosen portrait id (null = the slot's default, set once the portraits are loaded)
    this.portraits = null;      // [C87] portrait catalog
    this.picker = null;         // [C87] PortraitPicker
    this.el = null;
    this.onClick = (e) => this.#onClick(e);
    this.onInput = (e) => this.#onInput(e);
    this.onKey = (e) => this.#onKey(e);
    this.attach(el);
  }

  /** Slot (0 | 1) the next open() creates the pilot in; an occupied slot is replaced by the first empty one when creating */
  setSlot(i) {
    this.slot = Number.isInteger(i) && i >= 0 && i < PILOT_LIMITS.slots ? i : 0;
  }

  attach(el) {
    this.el?.removeEventListener('click', this.onClick);
    this.el?.removeEventListener('input', this.onInput);
    this.el = el;
    el.addEventListener('click', this.onClick);
    el.addEventListener('input', this.onInput);
    if (this.isOpen) this.#build();
  }

  open() {
    this.isOpen = true;
    this.error = '';
    this.loadError = '';
    this.faction = null;
    this.portrait = null;
    this.name = t('pilot.defaultName', { n: Math.max(0, this.#targetSlot()) + 1 });
    window.addEventListener('keydown', this.onKey);
    this.#build();
    if (typeof matchMedia === 'function' && matchMedia('(pointer: fine)').matches) this.#q('name')?.focus();
    loadPortraitCatalog().then((cat) => {   // [C87] the slot's default portrait is chosen until the player picks another
      this.portraits = cat;
      this.portrait ??= defaultPortrait(cat, Math.max(0, this.#targetSlot()));
      if (this.isOpen) this.#fillPortraits();
    });
    ensureHangarData().then((d) => {
      this.data = d;
      if (this.isOpen) this.#fill();
    }).catch((err) => {
      this.loadError = err?.message ?? String(err);
      if (this.isOpen) this.#fill();
    });
  }

  close() {
    this.isOpen = false;
    window.removeEventListener('keydown', this.onKey);
    this.picker?.dispose();
    this.picker = null;
  }

  /** Must a pilot be made now (none exists: no way back)? */
  get required() { return !getActivePilot(); }

  /** The chosen slot when it is empty, else the first empty slot (-1 = none) */
  #targetSlot() {
    const slots = getPilots().slots;
    if (!slots[this.slot]) return this.slot;
    return slots.findIndex((s) => !s);
  }

  #q(role) { return this.el?.querySelector(`[data-role="${role}"]`); }

  #build() {
    this.el.innerHTML = `
      <h2>${t('pilot.create.title')}</h2>
      <p class="menu-muted pilot-intro">${t('pilot.create.intro')}</p>
      <label class="pilot-name"><span class="row-label">${t('pilot.name')}</span>
        <input type="text" data-role="name" maxlength="${PILOT_LIMITS.nameMax}" autocomplete="off" spellcheck="false" value="${esc(this.name)}">
      </label>
      <small class="menu-muted" data-role="nameRule">${t('pilot.nameRule', { min: PILOT_LIMITS.nameMin, max: PILOT_LIMITS.nameMax })}</small>
      <div class="pilot-portrait-row"><span class="row-label">${t('portrait.title')}</span><div data-role="portraits"></div>
        <small class="menu-warn pt-dialog-hint" data-role="portraitHint" role="status" hidden></small></div>
      <div class="row-label">${t('pilot.faction')}</div>
      <div class="pilot-factions" data-role="factions" role="radiogroup"></div>
      <small class="menu-warn menu-error" data-role="error" role="alert" hidden></small>
      <div class="menu-actions">
        <button class="menu-btn" data-pc="back" data-role="back">${t('common.back')}</button>
        <button class="menu-btn primary" data-pc="create" data-role="create" disabled>${t('pilot.create.confirm')}</button>
      </div>`;
    this.#fill();
  }

  #fill() {
    if (!this.el || !this.#q('factions')) return;
    const d = this.data;
    const factions = this.#q('factions');
    if (!d) {
      factions.innerHTML = `<p class="menu-muted">${this.loadError ? esc(t('hangar.error', { error: this.loadError })) : t('hangar.loading')}</p>`;
    } else {
      factions.innerHTML = d.catalog.factionIds.map((id) => this.#factionCard(id)).join('');
    }
    this.#q('back').hidden = this.required;
    this.#fillPortraits();
    this.#sync();
  }

  /** [C87 QA] Hint line under the portraits ('' = hidden) */
  #portraitHint(text) {
    const hint = this.#q('portraitHint');
    if (!hint) return;
    hint.textContent = text;
    hint.hidden = !text;
  }

  /** [C87] The portrait picker (both genders; a locked cosmetic portrait cannot be chosen) into the freshly built section */
  #fillPortraits() {
    const host = this.#q('portraits');
    if (!host) return;
    if (this.picker && this.picker.host !== host) { this.picker.dispose(); this.picker = null; }
    if (!this.picker) {
      this.picker = new PortraitPicker(host, { cat: this.portraits, owned: getOwnedPortraitIds(), selected: this.portrait,
        onPick: (id) => { this.portrait = id; this.#portraitHint(''); },
        // [C87 QA] a locked face: the same hint as the dialog (get it in Cosmetics / [C91] earn it in the campaign)
        onLocked: (id) => this.#portraitHint(portraitLockedHint(getPortrait(this.portraits, id) ?? id)) });
    } else {
      this.picker.cat = this.portraits;
      this.picker.owned = getOwnedPortraitIds();
      this.picker.setSelected(this.portrait);
    }
  }

  #factionCard(id) {
    const d = this.data;
    const kit = startKit(d.catalog, id);
    const rows = LOADOUT_SLOTS.map((slot) => {
      const part = getPart(d.catalog, kit.loadout[slot]);
      const w = part?.weapon ? ` <small>(${esc(weaponTypeName(part.weapon.type))})</small>` : '';
      return `<span class="pilot-kit-row"><span>${slotName(slot)}</span><b>${part ? esc(partName(part)) : '-'}${w}</b></span>`;
    }).join('');
    const on = id === this.faction;
    const desc = pilotFactionDesc(id);
    return `<button class="faction pilot-faction ${on ? 'on' : ''}" role="radio" aria-checked="${on}" data-faction="${esc(id)}">
      <span class="pilot-faction-head">${factionEmblem(id, d.catalog)}<b>${esc(pilotFactionName(id, d.catalog))}</b></span>
      ${desc ? `<small>${esc(desc)}</small>` : ''}
      <span class="pilot-kit-label">${t('pilot.startKit')}</span>
      <span class="pilot-kit">${rows}</span></button>`;
  }

  /** Create button and error line from the current name / faction / slot */
  #sync() {
    const create = this.#q('create');
    if (!create) return;
    const nameOk = cleanPilotName(this.name) !== null;
    create.disabled = !this.data || !this.faction || !nameOk || this.#targetSlot() < 0;
    this.#q('nameRule').className = nameOk ? 'menu-muted' : 'menu-warn';
    const err = this.#q('error');
    err.textContent = this.error;
    err.hidden = !this.error;
  }

  #create() {
    const d = this.data;
    if (!d || !this.faction) return;
    const slot = this.#targetSlot();
    // [C87] the chosen portrait when the device may use it (else Profile gives the slot's default)
    const item = getPortrait(this.portraits, this.portrait);
    const portrait = item && portraitOwned(item, getOwnedPortraitIds()) ? item.id : null;   // [C91] campaign rewards too
    const r = createPilot(slot, { name: this.name, faction: this.faction, portrait });
    if (!r.ok) { this.error = t(`pilot.error.${r.code}`); this.#sync(); return; }
    const faction = this.faction;
    updateProgress((p) => { ensureStarted(p, d.catalog, faction); });
    this.navigate('home');
  }

  #pick(id) {
    this.faction = id;
    this.error = '';
    for (const b of this.el.querySelectorAll('[data-faction]')) {
      const on = b.dataset.faction === id;
      b.classList.toggle('on', on);
      b.setAttribute('aria-checked', String(on));
    }
    this.#sync();
  }

  #onInput(e) {
    if (e.target?.dataset?.role !== 'name') return;
    this.name = e.target.value;
    this.error = '';
    this.#sync();
  }

  #onClick(e) {
    const btn = e.target.closest('button');
    if (!btn || btn.disabled) return;
    if (btn.dataset.faction) { this.#pick(btn.dataset.faction); return; }
    if (btn.dataset.pc === 'create') this.#create();
    else if (btn.dataset.pc === 'back' && !this.required) this.navigate('pilots');
  }

  // Arrows pick a faction (not inside the name field), Enter creates (Esc = back is the menu's)
  #onKey(e) {
    if (!this.isOpen || e.defaultPrevented || !this.data || this.el.closest('[hidden]')) return;
    const inName = e.target?.dataset?.role === 'name';
    if ((e.code === 'Enter' || e.code === 'NumpadEnter') && (inName || !e.target.closest?.('button'))) {
      e.preventDefault();
      if (!this.#q('create').disabled) this.#create();
      return;
    }
    if (inName || e.repeat) return;
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.code];
    if (!step) return;
    const ids = this.data.catalog.factionIds;
    const i = ids.indexOf(this.faction);
    const next = ids[(i < 0 ? (step > 0 ? 0 : ids.length - 1) : (i + step + ids.length) % ids.length)];
    e.preventDefault();
    this.#pick(next);
    this.el.querySelector(`[data-faction="${next}"]`)?.focus();
  }

  dispose() {
    this.close();   // [C87] disposes the portrait picker
    this.el?.removeEventListener('click', this.onClick);
    this.el?.removeEventListener('input', this.onInput);
    this.el = null;
  }
}
