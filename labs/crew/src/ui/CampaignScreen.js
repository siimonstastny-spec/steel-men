// STEEL MEN: Crew - campaign map (block C91; Play -> Campaign once the mercenary exists). The mercenary (face, change of portrait of
// the same gender), the chapters in order (employer faction, client, reward portrait once earned), their missions (open / done; a
// bad mission of the data is marked), the active consequences of the choices (what and for how many missions),
// [C91] no spoilers (user 2026-12-12): locked missions, later chapters, unknown clients and unearned rewards are not shown at all;
// the ending once chosen, a campaign reset (asked twice). An open / done mission opens its briefing.
// Mouse / touch: tap. Keyboard / gamepad (menu keys): arrows move between the missions, Enter opens; Esc = back (the menu's).
//
//   const s = new CampaignScreen(sectionEl, { navigate, openBriefing: (missionId) => ... });  s.open(); s.close(); s.dispose();
import { CAMPAIGN_BACK, CAMPAIGN_MENU, CAMPAIGN_MISSION_STATE as S, CAMPAIGN_VIEW } from '../config/campaign.js';
import { getCampaign, getOwnedPortraitIds, onCampaignChange, updateCampaign } from '../core/Profile.js';
import { campaignStarted } from '../campaign/save.js';
import { bestDifficulty, campaignSummary, knownToPlayer, missionStates, nextMission, resetCampaign, setMercenaryPortrait } from '../campaign/progress.js';
import { getCharacter } from '../campaign/campaign.js';
import { installCampaignDebug } from '../campaign/debug.js';
import { portraitFaceHtml, portraitName } from '../portraits/html.js';
import { t } from '../i18n/i18n.js';
import { factionName, esc } from './HangarFormat.js';
import { choiceDialog } from './ChoiceDialog.js';
import { pickPortraitDialog } from './PortraitPicker.js';
import {
  chapterDesc, chapterName, characterFaceHtml, characterName, effectText, endingName, ensureCampaignData, genderName, mercenaryFaceHtml,
  missionCode, missionName, optionName,
  difficultyMarkHtml, difficultyName,   // [C96] the difficulty a done mission was finished on
} from './CampaignFormat.js';

export class CampaignScreen {
  /**
   * @param {HTMLElement} el  the section element [data-screen="campaign"]
   * @param {{ navigate: (screen: string) => void, openBriefing: (missionId: string) => void }} opts
   */
  constructor(el, { navigate, openBriefing }) {
    this.navigate = navigate;
    this.openBriefing = openBriefing;
    this.isOpen = false;
    this.ctx = null;          // { data, catalog, portraits }
    this.error = '';
    this.offCampaign = null;
    this.el = null;
    this.onClick = (e) => this.#onClick(e);
    this.onKey = (e) => this.#onKey(e);
    this.attach(el);
  }

  attach(el) {
    this.lastHtml = null;   // [C96 QA] markup of the last #fill (a new element is always filled)
    this.el?.removeEventListener('click', this.onClick);
    this.el?.removeEventListener('keydown', this.onKey);
    this.el = el;
    el.addEventListener('click', this.onClick);
    el.addEventListener('keydown', this.onKey);
    if (this.isOpen) this.#fill();
  }

  open() {
    installCampaignDebug();
    if (!campaignStarted(getCampaign())) { queueMicrotask(() => this.navigate(CAMPAIGN_MENU.create)); return; }
    this.isOpen = true;
    this.offCampaign ??= onCampaignChange(() => {
      if (!this.isOpen) return;
      if (!campaignStarted(getCampaign())) this.navigate(CAMPAIGN_MENU.create);   // reset (console / import)
      else this.#fill();
    });
    this.#fill(true);
    ensureCampaignData().then((ctx) => {
      this.ctx = ctx;
      if (this.isOpen) this.#fill(true);
    }).catch((err) => {
      this.error = err?.message ?? String(err);
      if (this.isOpen) this.#fill();
    });
  }

  close() {
    this.isOpen = false;
    this.offCampaign?.();
    this.offCampaign = null;
  }

  // ------------------------------------------------------------------------------------------------------------- layout

  #fill(focus = false) {
    if (!this.el) return;
    const save = getCampaign();
    const data = this.ctx?.data ?? null;
    const sum = data ? campaignSummary(save, data) : null;
    const body = !data ? `<p class="menu-muted">${this.error ? esc(t('hangar.error', { error: this.error })) : t('hangar.loading')}</p>`
      : `${this.#chaptersHtml(save, data)}${this.#effectsHtml(save, data)}${this.#endingHtml(save, data)}`;
    // [C96 QA] the same markup again (the data load after open(), a save change that shows nothing new) keeps the buttons:
    // a rebuild between press and release would swallow that tap
    const html = `
      <h2>${t('campaign.title')}</h2>
      <div class="cmp-merc">
        <button type="button" class="pt-face-btn" data-cmp="portrait" aria-label="${esc(t('portrait.change'))}">${mercenaryFaceHtml(save, { cat: this.ctx?.portraits })}</button>
        <div class="cmp-merc-text">
          <b>${t('campaign.mercenary')}</b>
          <small class="menu-muted">${esc(genderName(save.gender))} · ${esc(portraitName(save.portrait))}</small>
          ${sum ? `<small>${t('campaign.progress', { done: sum.done, total: sum.total })}</small>` : ''}
        </div>
      </div>
      <p class="menu-muted cmp-intro">${t('campaign.intro')}</p>
      ${body}
      <div class="menu-actions">
        <button class="menu-btn" data-cmp="back">${t('common.back')}</button>
        <button class="menu-btn danger" data-cmp="reset">${t('campaign.reset')}</button>
      </div>`;
    if (html !== this.lastHtml || !this.el.firstElementChild) { this.el.innerHTML = html; this.lastHtml = html; }
    if (focus) (this.el.querySelector(`[data-cmp-state="${S.OPEN}"]`) ?? this.el.querySelector('[data-cmp-mission]:not(:disabled)'))?.focus();
  }

  /** [C91] No spoilers (user 2026-12-12): only the chapters and missions done / open, a client once one of its missions is open,
   *  a reward portrait only once earned */
  #chaptersHtml(save, data) {
    const known = knownToPlayer(save, data);
    const states = missionStates(save, data).filter((s) => known.missions.has(s.mission.id));
    return `<div class="cmp-chapters">${data.chapters.filter((ch) => known.chapters.has(ch.id)).map((ch) => {
      const done = save.chapters.includes(ch.id);
      const client = known.clients.has(ch.client) ? getCharacter(data, ch.client) : null;
      const missions = states.filter((s) => s.mission.chapter === ch.id).map((s) => this.#missionHtml(s)).join('');
      const reward = ch.reward && save.rewards.includes(ch.reward) ? this.#rewardHtml(ch.reward) : '';
      const finale = ch.index === data.chapters.length - 1 && data.finale.reward && save.rewards.includes(data.finale.reward)
        ? this.#rewardHtml(data.finale.reward) : '';
      const faction = ch.faction && this.ctx?.catalog ? factionName(this.ctx.catalog, ch.faction) : '';
      const desc = chapterDesc(ch.id);
      return `<section class="cmp-chapter ${done ? 'done' : ''}">
        <header class="cmp-chapter-head">
          ${client ? characterFaceHtml(client, { size: CAMPAIGN_VIEW.reward }) : ''}
          <div class="cmp-chapter-text">
            <b>${esc(chapterName(ch.id))}${done ? ` <span class="cmp-tag done">${t('campaign.chapterDone')}</span>` : ''}</b>
            <small class="menu-muted">${[faction, client ? t('campaign.client', { name: characterName(client.id) }) : ''].filter(Boolean).map(esc).join(' · ')}</small>
            ${desc ? `<small class="menu-muted">${esc(desc)}</small>` : ''}
          </div>
          <div class="cmp-rewards">${reward}${finale}</div>
        </header>
        <div class="cmp-missions">${missions}</div>
      </section>`;
    }).join('')}</div>`;
  }

  /** An earned reward portrait (one not earned yet is never shown: no spoilers) */
  #rewardHtml(id) {
    return `<span class="cmp-reward owned" title="${esc(t('campaign.rewardOwned', { name: portraitName(id) }))}">
      ${portraitFaceHtml(id, { size: CAMPAIGN_VIEW.reward, cat: this.ctx?.portraits, title: '' })}
      <small>${t('campaign.rewardOwnedShort')}</small></span>`;
  }

  #missionHtml({ mission, state }) {
    const label = `${missionCode(mission)} · ${missionName(mission.id)}`;
    const stateText = t(`campaign.state.${state}`);
    // [C96] a done mission: the mark of the hardest difficulty it was done on (only done ones: no spoilers)
    const best = state === S.DONE ? bestDifficulty(getCampaign(), mission.id) : null;
    const bestText = best ? ` · ${t('campaign.difficulty.doneOn', { difficulty: difficultyName(best) })}` : '';
    return `<button type="button" class="cmp-mission ${state} ${mission.bad ? 'bad' : ''}" data-cmp-mission="${esc(mission.id)}" data-cmp-state="${state}"
      ${state === S.LOCKED ? 'disabled' : ''} aria-label="${esc(`${label} (${stateText}${bestText})`)}">
      <span class="cmp-mission-code">${esc(missionCode(mission))}${best ? ` ${difficultyMarkHtml(best)}` : ''}</span>
      <span class="cmp-mission-name">${esc(missionName(mission.id))}</span>
      <small>${esc(stateText)}${mission.bad ? ` · ${esc(t('campaign.bad'))}` : ''}</small></button>`;
  }

  /** The active consequences of the choices: what, from which choice (a done mission), [C91 QA] "in a later mission" when it does
   *  not start in the next one (the later mission is not named: no spoilers), for how many missions */
  #effectsHtml(save, data) {
    if (save.effects.length === 0) return '';
    const next = nextMission(save, data)?.id ?? null;
    const rows = save.effects.map((e) => {
      const mission = data.choices[e.choice]?.mission;
      const from = mission ? `${missionCode({ id: mission })}: ${optionName(e.choice, e.option)}` : optionName(e.choice, e.option);
      const starts = e.missions[0] !== next ? `${t('campaign.effectLater')} · ` : '';
      return `<li><b>${esc(effectText(e))}</b> <small class="menu-muted">${esc(from)} · ${esc(starts)}${esc(t('campaign.effectLeft', { n: e.missions.length }))}</small></li>`;
    }).join('');
    return `<div class="row-label">${t('campaign.effects')}</div><ul class="cmp-effects">${rows}</ul>`;
  }

  #endingHtml(save, data) {
    if (!save.ending || !data.ending) return '';
    return `<p class="cmp-ending">${t('campaign.endingChosen', { name: endingName(save.ending) })}</p>`;
  }

  // ------------------------------------------------------------------------------------------------------------- actions

  async #changePortrait() {
    const cat = this.ctx?.portraits;
    if (!cat) return;
    const save = getCampaign();
    const id = await pickPortraitDialog({ cat, owned: getOwnedPortraitIds(), selected: save.portrait, gender: save.gender, onlyOwned: true,
      titleKey: 'campaign.changePortrait' });
    if (!id) return;
    const r = setMercenaryPortrait(getCampaign(), id, { portraits: cat, owned: getOwnedPortraitIds() });
    if (r.ok) updateCampaign(() => r.save);
  }

  /** Reset asked twice (the earned portraits stay) */
  async #reset() {
    const yes = await choiceDialog({ messageKey: 'campaign.reset.confirm', cancelId: 'no', choices: [
      { id: 'no', labelKey: 'common.cancel' }, { id: 'yes', labelKey: 'campaign.reset', danger: true }], defaultId: 'no' });
    if (yes !== 'yes') return;
    const again = await choiceDialog({ messageKey: 'campaign.reset.confirmAgain', cancelId: 'no', choices: [
      { id: 'no', labelKey: 'common.cancel' }, { id: 'yes', labelKey: 'campaign.reset.final', danger: true }], defaultId: 'no' });
    if (again !== 'yes') return;
    updateCampaign((s) => resetCampaign(s));   // the listener sends the screen to New mercenary
  }

  #onClick(e) {
    const btn = e.target.closest('button');
    if (!btn || btn.disabled) return;
    if (btn.dataset.cmpMission) { this.openBriefing?.(btn.dataset.cmpMission); return; }
    const a = btn.dataset.cmp;
    if (a === 'back') this.navigate(CAMPAIGN_BACK[CAMPAIGN_MENU.map]);
    else if (a === 'reset') this.#reset();
    else if (a === 'portrait') this.#changePortrait();
  }

  /** Arrows: previous / next mission that can be opened */
  #onKey(e) {
    if (e.defaultPrevented || !e.target?.dataset?.cmpMission) return;
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.code];
    if (!step) return;
    const list = [...this.el.querySelectorAll('[data-cmp-mission]:not(:disabled)')];
    const i = list.indexOf(e.target);
    e.preventDefault();
    list[Math.min(list.length - 1, Math.max(0, i + step))]?.focus();
  }

  dispose() {
    this.close();
    this.el?.removeEventListener('click', this.onClick);
    this.el?.removeEventListener('keydown', this.onKey);
    this.el = null;
  }
}
