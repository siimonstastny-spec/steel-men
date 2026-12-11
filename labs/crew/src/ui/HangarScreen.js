// STEEL MEN: Crew - hangar screen (block C6): the active loadout (model preview + summary), credits / tier, the result of the
// last mission, and the buttons Missions / Workshop / Back. Rendered into the menu section [data-screen="hangar"].
//
//   const hangar = new HangarScreen(sectionEl, { navigate: (screen) => ... });
//   hangar.open();  hangar.close();  hangar.showResult({ mission, reward });  hangar.dispose();
//   hangar.attach(newSectionEl)       // the menu was rebuilt (language change): re-render into the new element
//
// Own click handler by delegation (data-hg attributes), so it never clashes with the menu's data-action buttons.
import { LOADOUT_SLOTS, MECH_PREVIEW } from '../config/loadout.js';
import { getActivePilot, getProgress } from '../core/Profile.js';
import { getPart } from '../loadout/catalog.js';
import { summarize } from '../loadout/loadout.js';
import { t } from '../i18n/i18n.js';
import { ensureHangarData } from './HangarContext.js';
import { esc, factionName, missionName, money, partName, slotName, summaryHtml, weaponText } from './HangarFormat.js';
import { WorkshopPreview } from './WorkshopPreview.js';
import { freePointsBadge, pilotFreePoints, pilotHeadHtml } from './PilotFormat.js';   // [C14] pilot name and faction in the heading, [C16] free points
import { awardWorthShowing, xpSummaryHtml } from './PilotXpSummary.js';   // [C15] pilot XP of the mission round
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
    this.result = null;           // { mission, reward } of the last mission round (banner)
    this.preview = null;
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
    this.result = null;
    this.#teardownPreview();
  }

  /** Shows the outcome of a mission round (call before open() / show('hangar')): { mission, reward } from applyMissionResult,
   *  [C15] award = the pilot's XP (roundAward, may be null) */
  showResult(info) {
    this.result = info;
    if (this.isOpen) this.#fill();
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
      <div class="hg-banner" data-role="banner" hidden></div>
      <small class="menu-warn menu-error" data-role="error" role="alert" hidden></small>
      <div class="menu-actions">
        <button class="menu-btn" data-hg="back">${t('common.back')}</button>
        <button class="menu-btn" data-hg="skills" data-role="skills">${t('skill.title')}</button>
        <button class="menu-btn" data-hg="workshop">${t('hangar.workshop')}</button>
        <button class="menu-btn primary" data-hg="missions">${t('hangar.missions')}</button>
      </div>`;
    this.#fill();
  }

  #fill() {
    const q = (role) => this.el.querySelector(`[data-role="${role}"]`);
    const progress = getProgress();
    q('pilot').innerHTML = pilotHeadHtml(getActivePilot(), this.data?.catalog);   // [C14]
    q('top').innerHTML = `<span>${t('hangar.credits')}: <b>${money(progress.credits)}</b></span><span>${t('hangar.tier')}: <b>${progress.tier}</b></span>`;
    // [C16] Skills button + badge of free skill points
    q('skills').innerHTML = `${t('skill.title')}${freePointsBadge(pilotFreePoints(getActivePilot(), this.data?.progression ?? null))}`;
    const err = q('error');
    err.textContent = this.error ? t('hangar.error', { error: this.error }) : '';
    err.hidden = !this.error;
    this.#fillBanner(q('banner'));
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
    this.preview.setModel(model, MECH_PREVIEW.teamColor, loadout);   // [C62] the loadout's V2 parts
    this.preview.start();
  }

  #fillBanner(banner) {
    const r = this.result;
    if (!r) { banner.hidden = true; banner.innerHTML = ''; return; }
    const { mission, reward } = r;
    const lines = reward.breakdown.filter((b) => b.credits !== 0).map((b) => `<div class="st-row"><span>${t(`hangar.reward.${b.key}`)}</span><b>${b.credits > 0 ? '+' : ''}${money(b.credits)}</b></div>`);
    const net = reward.net;
    banner.hidden = false;
    banner.className = `hg-banner ${reward.success ? 'win' : 'lose'}`;
    banner.innerHTML = `
      <div class="hg-banner-title">${esc(missionName(mission))}: ${t(reward.success ? 'hangar.result.success' : 'hangar.result.fail')}</div>
      ${lines.join('')}
      ${reward.entryCost > 0 ? `<div class="st-row"><span>${t('hangar.reward.entry')}</span><b class="down">-${money(reward.entryCost)}</b></div>` : ''}
      <div class="st-row total"><span>${t('hangar.reward.total')}</span><b class="${net >= 0 ? 'up' : 'down'}">${net >= 0 ? '+' : ''}${money(net)}</b></div>
      ${reward.newTier ? `<div class="st-note up">${t('hangar.reward.tier', { tier: reward.newTier })}</div>` : ''}
      ${awardWorthShowing(r.award) ? xpSummaryHtml(r.award, this.data?.catalog) : ''}`;
  }

  #onClick(e) {
    const hg = e.target.closest('button')?.dataset.hg;
    if (hg === 'back') this.navigate('home');
    else if (hg === 'workshop') this.navigate('workshop');
    else if (hg === 'skills') this.navigate('pilotSkills');   // [C16] PilotSkillsScreen
    else if (hg === 'missions') this.navigate('missions');
  }

  dispose() {
    this.isOpen = false;
    this.#teardown();
    this.el = null;
  }
}
