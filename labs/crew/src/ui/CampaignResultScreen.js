// STEEL MEN: Crew - result of a campaign mission (block C92): shown by MainMenu after the arena of a mission (afterArena).
// Success: the mission's name, time, mechs destroyed, objectives done, the option chosen (the choice ran before, C93 screen
// through src/campaign/missionHooks.js), chapter rewards / the campaign's end; Continue = the campaign map.
// Failure / left: why (the result's failText, else i18n campaign.fail.<reason>), Retry = the same session again (onRetry), Map = the campaign map.
// Uses only the menu's existing classes (menu.css: menu-card, menu-actions, menu-btn, cmp-*, row-label, menu-muted).
// Mouse / touch: tap. Keyboard / gamepad: Tab / arrows between the buttons, Esc = the map (CAMPAIGN_BACK).
//
//   const s = new CampaignResultScreen(sectionEl, { navigate, onRetry });
//   s.setResult({ mission, result, choice, events, error, ending? });   // [C101 QA] ending = the option id chosen after the finale   s.open();   s.close();   s.dispose();
import { CAMPAIGN_BACK, CAMPAIGN_MENU } from '../config/campaign.js';
import { t } from '../i18n/i18n.js';
import { esc } from './HangarFormat.js';
import { chapterName, choiceTitle, difficultyName, endingName, missionCode, missionName, optionLine, optionName } from './CampaignFormat.js';

const SECONDS_PER_MINUTE = 60;

/** m:ss of a mission's time */
const clock = (s) => {
  const n = Math.max(0, Math.round(Number.isFinite(s) ? s : 0));
  return `${Math.floor(n / SECONDS_PER_MINUTE)}:${String(n % SECONDS_PER_MINUTE).padStart(2, '0')}`;
};

export class CampaignResultScreen {
  /**
   * @param {HTMLElement} el  the section element [data-screen="campaignResult"]
   * @param {{ navigate: (screen: string) => void, onRetry?: () => void }} opts
   */
  constructor(el, { navigate, onRetry = null }) {
    this.navigate = navigate;
    this.onRetry = onRetry;
    this.isOpen = false;
    this.data = null;   // { mission, result (Arena roundResult().campaign), choice, events, error }
    this.el = null;
    this.onClick = (e) => this.#onClick(e);
    this.attach(el);
  }

  /** What the next open() shows; choice = { id, option } chosen after a success, events = applyMissionResult's events */
  setResult(data) { this.data = data ?? null; if (this.isOpen) this.#fill(); }

  attach(el) {
    this.el?.removeEventListener('click', this.onClick);
    this.el = el;
    el.addEventListener('click', this.onClick);
    if (this.isOpen) this.#fill();
  }

  open() {
    this.isOpen = true;
    this.#fill();
    this.el?.querySelector('.menu-btn.primary')?.focus();
  }

  close() { this.isOpen = false; }

  #fill() {
    if (!this.el) return;
    const d = this.data;
    const mission = d?.mission ?? null;
    const r = d?.result ?? null;
    const success = r?.success === true;
    const row = (label, value) => `<span class="pilot-kit-row"><span>${esc(label)}</span><b>${esc(value)}</b></span>`;
    // [C96] the difficulty it was played on (Arena missionResult; else the one the save recorded it with)
    const played = r?.difficulty ?? d?.events?.difficulty ?? null;
    const stats = r ? `<span class="pilot-kit cmp-mech">
        ${played ? row(t('campaign.difficulty.label'), difficultyName(played)) : ''}
        ${row(t('campaign.result.time'), clock(r.seconds))}
        ${row(t('campaign.result.kills'), String(r.kills ?? 0))}
        ${row(t('campaign.result.objectives'), String(r.objectivesDone ?? 0))}
      </span>` : '';
    let extra = '';
    if (success && d?.choice?.id && d.choice.option) {
      const line = optionLine(d.choice.id, d.choice.option);
      extra += `<div class="row-label">${esc(choiceTitle(d.choice.id))}</div><p><b>${esc(optionName(d.choice.id, d.choice.option))}</b>${line ? ` <i>${esc(t('campaign.quote', { line }))}</i>` : ''}</p>`;
    }
    for (const c of d?.events?.chapters ?? []) extra += `<p class="st-note">${esc(t('campaign.result.chapterDone', { chapter: chapterName(c) }))}</p>`;
    if (d?.events?.finished) extra += `<p class="st-note">${esc(t('campaign.result.finished'))}</p>`;
    if (success && d?.ending) extra += `<p class="st-note">${esc(t('campaign.endingChosen', { name: endingName(d.ending) }))}</p>`;   // [C101 QA]
    if (d?.events?.allHard) extra += `<p class="st-note">${esc(t('campaign.result.allHard'))}</p>`;   // [C96]
    if (d?.error) extra += `<p class="menu-warn">${esc(d.error)}</p>`;
    const head = success ? t('campaign.result.success') : t('campaign.result.failure');
    // [C99 QA] the mission's own failure text (lose action text, e.g. campaign.fail.r3.convoy) before the generic one
    const why = success ? '' : `<p>${esc(t(r?.failText || `campaign.fail.${r?.reason || 'script'}`))}</p>`;
    const actions = success
      ? `<button class="menu-btn primary" data-cmp="map">${t('campaign.result.continue')}</button>`
      : `<button class="menu-btn" data-cmp="map">${t('campaign.result.map')}</button>
         <button class="menu-btn primary" data-cmp="retry"${this.onRetry ? '' : ' disabled'}>${t('campaign.result.retry')}</button>`;
    this.el.innerHTML = `
      <h2>${esc(head)}</h2>
      ${mission ? `<b class="cmp-brief-name">${esc(missionCode(mission))} · ${esc(missionName(mission.id))}</b>` : ''}
      ${why}
      ${stats}
      ${extra}
      <div class="menu-actions">${actions}</div>`;
  }

  #onClick(e) {
    const btn = e.target.closest('button');
    if (!btn || btn.disabled) return;
    if (btn.dataset.cmp === 'map') this.navigate(CAMPAIGN_BACK[CAMPAIGN_MENU.result]);
    else if (btn.dataset.cmp === 'retry') this.onRetry?.();   // a click: the arena may take the pointer lock
  }

  dispose() {
    this.close();
    this.el?.removeEventListener('click', this.onClick);
    this.el = null;
  }
}
