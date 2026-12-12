// STEEL MEN: Crew - "New mercenary" screen of the campaign (block C91; Play -> Campaign while there is no mercenary). The
// mercenary is a character of its own, not a pilot (user 2026-12-11): first the gender (voices later), then a portrait of that
// gender - only the base portraits and the ones the device owns (cosmetic / earned). Confirm = createMercenary + the map.
// [C96] The difficulty (easy / normal / hard, default normal) is chosen here too; any briefing may change it later.
// Mouse / touch: tap a gender, tap a face, tap Start. Keyboard / gamepad (menu keys): arrows move between the genders / faces,
// Enter / Space choose (buttons); Esc = back (the menu's).
//
//   const s = new CampaignCreateScreen(sectionEl, { navigate });  s.open(); s.close(); s.attach(el); s.dispose();
import { CAMPAIGN_DIFFICULTY, CAMPAIGN_MENU, CAMPAIGN_BACK } from '../config/campaign.js';
import { PORTRAIT_GENDERS } from '../config/portraits.js';
import { getCampaign, getOwnedPortraitIds, updateCampaign } from '../core/Profile.js';
import { campaignStarted } from '../campaign/save.js';
import { createMercenary } from '../campaign/progress.js';
import { installCampaignDebug } from '../campaign/debug.js';
import { portraitsFor } from '../portraits/catalog.js';
import { loadPortraitCatalog } from '../portraits/data.js';
import { portraitLockedHint } from '../portraits/html.js';
import { getPortrait } from '../portraits/catalog.js';
import { t } from '../i18n/i18n.js';
import { esc } from './HangarFormat.js';
import { difficultyArrowKey, difficultyPickerHtml, genderName } from './CampaignFormat.js';   // [C96] difficulty
import { PortraitPicker } from './PortraitPicker.js';

const SEED_RANGE = 0x100000000;   // a uint32 seed of the campaign's rolls (made once here, outside any simulation)

export class CampaignCreateScreen {
  /**
   * @param {HTMLElement} el  the section element [data-screen="campaignCreate"]
   * @param {{ navigate: (screen: string) => void }} opts
   */
  constructor(el, { navigate }) {
    this.navigate = navigate;
    this.isOpen = false;
    this.gender = null;
    this.portrait = null;
    this.portraits = null;
    this.difficulty = null;   // [C96] the chosen difficulty (default: the save's)
    this.picker = null;
    this.error = '';
    this.el = null;
    this.onClick = (e) => this.#onClick(e);
    this.onKey = (e) => this.#onKey(e);
    this.attach(el);
  }

  attach(el) {
    this.picker?.dispose();
    this.picker = null;
    this.el?.removeEventListener('click', this.onClick);
    this.el?.removeEventListener('keydown', this.onKey);
    this.el = el;
    el.addEventListener('click', this.onClick);
    el.addEventListener('keydown', this.onKey);
    if (this.isOpen) this.#build();
  }

  open() {
    installCampaignDebug();
    if (campaignStarted(getCampaign())) { queueMicrotask(() => this.navigate(CAMPAIGN_MENU.map)); return; }
    this.isOpen = true;
    this.gender = null;
    this.portrait = null;
    this.difficulty = getCampaign().difficulty;   // [C96] normal for a new device; a reset keeps the last choice
    this.error = '';
    this.#build();
    loadPortraitCatalog().then((cat) => {
      this.portraits = cat;
      if (this.isOpen) this.#build();
    });
  }

  close() {
    this.isOpen = false;
    this.picker?.dispose();
    this.picker = null;
  }

  #q(role) { return this.el?.querySelector(`[data-role="${role}"]`); }

  #build() {
    if (!this.el) return;
    this.picker?.dispose();
    this.picker = null;
    const step = this.gender ? 'portrait' : 'gender';
    const genders = PORTRAIT_GENDERS.map((g) => `<button type="button" class="faction cmp-gender ${g === this.gender ? 'on' : ''}" role="radio"
      aria-checked="${g === this.gender}" data-cmp-gender="${esc(g)}"><b>${esc(genderName(g))}</b></button>`).join('');
    this.el.innerHTML = `
      <h2>${t('campaign.create.title')}</h2>
      <p class="menu-muted">${t('campaign.create.intro')}</p>
      <div class="row-label">${t('campaign.create.gender')}</div>
      <div class="factions cmp-genders" role="radiogroup">${genders}</div>
      <small class="menu-muted">${t('campaign.create.genderHint')}</small>
      ${difficultyPickerHtml(this.difficulty)}
      <div ${step === 'portrait' ? '' : 'hidden'}>
        <div class="row-label">${t('campaign.create.portrait')}</div>
        <div data-role="portraits"></div>
        <small class="menu-warn pt-dialog-hint" data-role="hint" role="status" hidden></small>
      </div>
      <small class="menu-warn menu-error" data-role="error" role="alert" ${this.error ? '' : 'hidden'}>${esc(this.error)}</small>
      <div class="menu-actions">
        <button class="menu-btn" data-cmp="back">${t('common.back')}</button>
        <button class="menu-btn primary" data-cmp="create" ${this.#canCreate() ? '' : 'disabled'}>${t('campaign.create.confirm')}</button>
      </div>`;
    if (step === 'portrait') {
      this.picker = new PortraitPicker(this.#q('portraits'), {
        cat: this.portraits, owned: getOwnedPortraitIds(), selected: this.portrait, gender: this.gender, onlyOwned: true,
        onPick: (id) => { this.portrait = id; this.#sync(); },
        onLocked: (id) => this.#hint(getPortrait(this.portraits, id) ? portraitLockedHint(getPortrait(this.portraits, id)) : ''),
      });
    }
  }

  #hint(text) {
    const h = this.#q('hint');
    if (!h) return;
    h.textContent = text;
    h.hidden = !text;
  }

  #canCreate() { return !!this.gender && !!this.portrait && !!this.portraits; }

  #sync() {
    const b = this.el?.querySelector('[data-cmp="create"]');
    if (b) b.disabled = !this.#canCreate();
  }

  /** [C96] The difficulty of the new mercenary (changed later in any briefing) */
  #pickDifficulty(id) {
    if (!CAMPAIGN_DIFFICULTY.ids.includes(id)) return;
    this.difficulty = id;
    this.#build();
    this.el.querySelector(`[data-cmp-difficulty="${CSS.escape(id)}"]`)?.focus();
  }

  /** The first owned portrait of the gender is chosen at once (the player may pick another) */
  #pickGender(g) {
    if (!PORTRAIT_GENDERS.includes(g)) return;
    this.gender = g;
    const first = portraitsFor(this.portraits, { gender: g, owned: getOwnedPortraitIds(), onlyOwned: true })[0];
    this.portrait = first?.item.id ?? null;
    this.error = '';
    this.#build();
    this.el.querySelector(`[data-cmp-gender="${CSS.escape(g)}"]`)?.focus();
  }

  #create() {
    if (!this.#canCreate()) return;
    const seed = Math.floor(Math.random() * SEED_RANGE) >>> 0;
    const r = createMercenary(getCampaign(), { gender: this.gender, portrait: this.portrait, seed, difficulty: this.difficulty ?? undefined },
      { portraits: this.portraits, owned: getOwnedPortraitIds() });
    if (!r.ok) { this.error = t(`campaign.error.${r.code}`); this.#build(); return; }
    updateCampaign(() => r.save);
    this.navigate(CAMPAIGN_MENU.map);
  }

  #onClick(e) {
    const btn = e.target.closest('button');
    if (!btn || btn.disabled) return;
    if (btn.dataset.cmpGender) { this.#pickGender(btn.dataset.cmpGender); return; }
    if (btn.dataset.cmpDifficulty) { this.#pickDifficulty(btn.dataset.cmpDifficulty); return; }   // [C96]
    if (btn.dataset.cmp === 'create') this.#create();
    else if (btn.dataset.cmp === 'back') this.navigate(CAMPAIGN_BACK[CAMPAIGN_MENU.create]);
  }

  /** Arrows between the gender buttons (the portrait grid moves its own focus) */
  #onKey(e) {
    if (difficultyArrowKey(e, this.el)) return;   // [C96]
    if (e.defaultPrevented || !e.target?.dataset?.cmpGender) return;
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.code];
    if (!step) return;
    const list = [...this.el.querySelectorAll('[data-cmp-gender]')];
    const i = list.indexOf(e.target);
    e.preventDefault();
    list[(i + step + list.length) % list.length]?.focus();
  }

  dispose() {
    this.close();
    this.el?.removeEventListener('click', this.onClick);
    this.el?.removeEventListener('keydown', this.onKey);
    this.el = null;
  }
}
