// STEEL MEN: Crew - portrait picker (block C87): a grid of portrait faces (data order), the chosen one highlighted, a locked
// cosmetic portrait shows a lock and its price (it cannot be chosen; get it in Cosmetics). An optional gender filter (All / Men /
// Women) is ready for the campaign mercenary (gender first, then a portrait); a pilot picks from both (no filter).
// Mouse / touch: tap a face. Keyboard (and a gamepad mapped to the menu keys): arrows move between the faces, Enter / Space choose
// (the faces are buttons), Home / End = first / last. Used inline (New pilot) and as a dialog (pickPortraitDialog: pilot card,
// hangar). Texts only through i18n t(key).
//
//   const p = new PortraitPicker(hostEl, { cat, owned, selected, onPick: (id) => ..., genderFilter: false });
//   p.setSelected(id); p.setOwned(ids); p.setCatalog(cat); p.setGender('f'); p.dispose();
//   const id = await pickPortraitDialog({ cat, owned, selected });   // null = cancelled
import { PORTRAIT_GENDERS, PORTRAIT_IMAGE_BASE, PORTRAIT_UI } from '../config/portraits.js';
import { t } from '../i18n/i18n.js';
import { getPortrait, portraitsFor } from '../portraits/catalog.js';
import { portraitFaceHtml, portraitLockText, portraitLockedHint, portraitName } from '../portraits/html.js';   // [C91] campaign lock texts
import { getCampaign } from '../core/Profile.js';   // [C91] portraits earned in the campaign count as owned
import { esc } from './HangarFormat.js';

// [C91] The `owned` list given by a caller (profile.cosmetics.owned) is joined with the portraits the campaign earned
// (profile.campaign.rewards), so every picker shows them as owned; one not earned yet is not shown at all (portraitsFor: no
// spoilers, user 2026-12-12).
// onlyOwned = leave the locked faces out (the campaign mercenary picks only base / owned portraits).

const NAV_KEYS = Object.freeze({ ArrowRight: 1, ArrowLeft: -1, ArrowDown: 'down', ArrowUp: 'up', Home: 'first', End: 'last' });

export class PortraitPicker {
  /**
   * @param {HTMLElement} host  element the picker renders into (its content is replaced)
   * @param {{ cat: object|null, owned?: string[], selected?: string|null, gender?: string|null, genderFilter?: boolean,
   *   base?: string, size?: string|number, onPick?: (id: string) => void, onLocked?: (id: string) => void }} opts
   *   gender = only that gender ('m' | 'f'; null = both); genderFilter = show the All / Men / Women tabs; base = image URL
   *   prefix (dev pages '../'); onLocked = a locked face was tapped
   */
  constructor(host, { cat = null, owned = [], selected = null, gender = null, genderFilter = false, base = PORTRAIT_IMAGE_BASE,
    size = 'picker', onPick = null, onLocked = null, onlyOwned = false } = {}) {
    this.onlyOwned = onlyOwned === true;   // [C91]
    this.host = host;
    this.cat = cat;
    this.owned = Array.isArray(owned) ? owned : [];
    this.selected = selected;
    this.gender = PORTRAIT_GENDERS.includes(gender) ? gender : null;
    this.genderFilter = genderFilter;
    this.base = base;
    this.size = size;
    this.onPick = onPick;
    this.onLocked = onLocked;
    this.onClick = (e) => this.#click(e);
    this.onKey = (e) => this.#key(e);
    host.addEventListener('click', this.onClick);
    host.addEventListener('keydown', this.onKey);
    this.render();
  }

  setCatalog(cat) { this.cat = cat; this.render(); }
  setOwned(owned) { this.owned = Array.isArray(owned) ? owned : []; this.render(); }
  setSelected(id) { this.selected = id; this.render(); }
  /** 'm' | 'f' | null (both) */
  setGender(gender) { this.gender = PORTRAIT_GENDERS.includes(gender) ? gender : null; this.render(); }

  render() {
    if (!this.host) return;
    const focusedId = this.host.contains(document.activeElement) ? document.activeElement?.dataset?.pt ?? null : null;
    const owned = [...this.owned, ...getCampaign().rewards];   // [C91]
    const entries = portraitsFor(this.cat, { gender: this.gender, owned, onlyOwned: this.onlyOwned });
    const tabs = this.genderFilter ? this.#tabsHtml() : '';
    const grid = entries.length === 0
      ? `<p class="menu-muted">${t(this.cat ? 'portrait.empty' : 'hangar.loading')}</p>`
      : entries.map((e) => this.#cellHtml(e)).join('');
    this.host.innerHTML = `<div class="pt-picker">${tabs}<div class="pt-grid" role="radiogroup" aria-label="${esc(t('portrait.title'))}">${grid}</div></div>`;
    if (focusedId) this.host.querySelector(`[data-pt="${CSS.escape(focusedId)}"]`)?.focus();
  }

  /** Focus the chosen face (or the first one): keyboard / gamepad start here */
  focus() {
    const cells = this.#cells();
    (cells.find((c) => c.dataset.pt === this.selected) ?? cells[0])?.focus();
  }

  #tabsHtml() {
    const tab = (value, key) => {
      const on = (value === PORTRAIT_UI.filterAll ? null : value) === this.gender;
      return `<button type="button" class="tab ${on ? 'on' : ''}" role="tab" aria-selected="${on}" data-pt-gender="${esc(value)}">${t(key)}</button>`;
    };
    return `<div class="tabs pt-tabs" role="tablist">${tab(PORTRAIT_UI.filterAll, 'portrait.filter.all')}${
      PORTRAIT_GENDERS.map((g) => tab(g, `portrait.filter.${g}`)).join('')}</div>`;
  }

  #cellHtml({ item, owned }) {
    const on = item.id === this.selected;
    const name = portraitName(item);
    const lock = owned ? '' : `<span class="pt-lock" aria-hidden="true"></span><small class="pt-price">${esc(portraitLockText(item))}</small>`;
    const label = owned ? name : `${name} (${t('portrait.locked')})`;
    return `<button type="button" class="pt-cell ${on ? 'on' : ''} ${owned ? '' : 'locked'}" role="radio" aria-checked="${on}"
      ${owned ? '' : 'aria-disabled="true"'} aria-label="${esc(label)}" title="${esc(label)}" data-pt="${esc(item.id)}">
      ${portraitFaceHtml(item.id, { size: this.size, cat: this.cat, base: this.base, title: '' })}${lock}
      <span class="pt-cell-name">${esc(name)}</span></button>`;
  }

  #cells() { return this.host ? [...this.host.querySelectorAll('[data-pt]')] : []; }

  #click(e) {
    const tab = e.target.closest('[data-pt-gender]');
    if (tab) { this.setGender(tab.dataset.ptGender === PORTRAIT_UI.filterAll ? null : tab.dataset.ptGender); return; }
    const cell = e.target.closest('[data-pt]');
    if (!cell) return;
    const id = cell.dataset.pt;
    if (cell.getAttribute('aria-disabled') === 'true') { this.onLocked?.(id); return; }
    this.selected = id;
    for (const c of this.#cells()) {
      const on = c.dataset.pt === id;
      c.classList.toggle('on', on);
      c.setAttribute('aria-checked', String(on));
    }
    this.onPick?.(id);
  }

  /** Arrows move the focus in the grid (rows from the layout: the cells sharing the first cell's top = one row) */
  #key(e) {
    const step = NAV_KEYS[e.code];
    if (step === undefined || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
    const cells = this.#cells();
    const i = cells.indexOf(e.target.closest?.('[data-pt]'));
    if (i < 0) return;
    const top = cells[0].offsetTop;
    let cols = cells.findIndex((c) => c.offsetTop !== top);
    if (cols <= 0) cols = cells.length;
    let next = i;
    if (step === 'first') next = 0;
    else if (step === 'last') next = cells.length - 1;
    else if (step === 'down') next = Math.min(cells.length - 1, i + cols);
    else if (step === 'up') next = Math.max(0, i - cols);
    else next = Math.min(cells.length - 1, Math.max(0, i + step));
    e.preventDefault();
    e.stopPropagation();   // the screen's own arrow keys (New pilot: factions) do not move as well
    cells[next].focus();
  }

  dispose() {
    this.host?.removeEventListener('click', this.onClick);
    this.host?.removeEventListener('keydown', this.onKey);
    if (this.host) this.host.innerHTML = '';
    this.host = null;
    this.onPick = null;
    this.onLocked = null;
  }
}

let dialogOpen = false;

/**
 * Modal portrait picker (confirmDialog.css look): resolves with the chosen id, or null (Cancel / Esc / backdrop). A locked face
 * shows a hint (get it in Cosmetics) and is not chosen. One dialog at a time (a second call resolves null).
 * @param {{ cat: object|null, owned?: string[], selected?: string|null, gender?: string|null, genderFilter?: boolean,
 *   titleKey?: string, base?: string }} opts
 */
export function pickPortraitDialog({ cat, owned = [], selected = null, gender = null, genderFilter = false, titleKey = 'portrait.change',
  base = PORTRAIT_IMAGE_BASE, onlyOwned = false } = {}) {   // [C91] onlyOwned
  if (dialogOpen) return Promise.resolve(null);
  dialogOpen = true;
  return new Promise((resolve) => {
    const backdrop = document.createElement('div');
    backdrop.className = 'confirm-backdrop';
    backdrop.innerHTML = `<div class="confirm-dialog p9 sym pt-dialog" role="dialog" aria-modal="true">
      <p class="pt-dialog-title"></p><div data-role="picker"></div><small class="menu-warn pt-dialog-hint" data-role="hint" hidden></small>
      <div class="confirm-buttons"><button type="button" data-role="cancel"></button></div></div>`;
    backdrop.querySelector('.pt-dialog-title').textContent = t(titleKey);
    const cancel = backdrop.querySelector('[data-role="cancel"]');
    cancel.textContent = t('common.cancel');
    const hint = backdrop.querySelector('[data-role="hint"]');
    let picker = null;
    const close = (id) => {
      window.removeEventListener('keydown', onKey, true);
      cancel.removeEventListener('click', onCancel);
      backdrop.removeEventListener('pointerdown', onBackdrop);
      picker?.dispose();
      picker = null;
      backdrop.remove();
      dialogOpen = false;
      resolve(id);
    };
    const onCancel = () => close(null);
    const onBackdrop = (e) => { if (e.target === backdrop) close(null); };
    // Esc = cancel; Enter clicks the focused face / button here (the menu behind must not act on it, like ChoiceDialog)
    const onKey = (e) => {
      if (e.code === 'Escape') close(null);
      else if (e.code === 'Enter' || e.code === 'NumpadEnter') { if (backdrop.contains(document.activeElement)) document.activeElement.click(); }
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    picker = new PortraitPicker(backdrop.querySelector('[data-role="picker"]'), {
      cat, owned, selected, gender, genderFilter, base, onlyOwned,
      onPick: (id) => close(id),
      onLocked: (id) => { hint.textContent = getPortrait(cat, id) ? portraitLockedHint(getPortrait(cat, id)) : t('portrait.lockedHint', { name: portraitName(id) }); hint.hidden = false; },   // [C91] campaign hint
    });
    cancel.addEventListener('click', onCancel);
    backdrop.addEventListener('pointerdown', onBackdrop);
    window.addEventListener('keydown', onKey, true);
    document.body.appendChild(backdrop);
    picker.focus();
  });
}
