// STEEL MEN: Crew - mission briefing of the campaign (block C91): the client (face, name), the chapter, the mission's name and
// text, the map (and its variant), the conditions and objectives, the employer's mech (part names as in the workshop; on foot =
// no mech), the consequences of earlier choices that apply to it, a note when a choice waits in it, and for a done mission the
// option chosen. [C91] No spoilers: a locked mission shows only "unknown mission"; no reward is shown here. [C92] Start mission plays it once its script (data/campaign/missions) is loaded and checked: onStart(mission,
// script, ctx) (MainMenu builds the arena session); a mission without a script stays "coming soon", a locked one cannot start.
// [C96] The difficulty choice (save.difficulty; changed here any time before a mission, saved at once) and, for a done
// mission, the hardest difficulty it was done on. The mission HUD never shows the difficulty.
// Mouse / touch: tap. Keyboard / gamepad: Tab / arrows between the buttons, Esc = back to the map (the menu's).
//
//   const s = new CampaignBriefingScreen(sectionEl, { navigate, onStart });  s.setMission('z1'); s.open(); s.close(); s.dispose();
import { CAMPAIGN_BACK, CAMPAIGN_MENU, CAMPAIGN_MISSION_STATE as S, CAMPAIGN_VIEW } from '../config/campaign.js';
import { LOADOUT_SLOTS } from '../config/loadout.js';
import { getCampaign, onCampaignChange, updateCampaign } from '../core/Profile.js';
import { bestDifficulty, effectsFor, missionState, setCampaignDifficulty } from '../campaign/progress.js';   // [C96] difficulty
import { loadMissionScript, missionBranch } from '../campaign/missionData.js';   // [C92] the mission script (Start)
import { getChapter, getCharacter, getMission } from '../campaign/campaign.js';
import { getPart } from '../loadout/catalog.js';
import { t } from '../i18n/i18n.js';
import { arenaName } from './ArenaDataCache.js';
import { esc, factionName, humanize, partName, slotName } from './HangarFormat.js';
import {
  chapterName, characterFaceHtml, characterName, choiceTitle, conditionText, effectText, ensureCampaignData, missionCode, missionDesc,
  missionName, objectiveText, optionLine, optionName, variantText,
  difficultyArrowKey, difficultyMarkHtml, difficultyName, difficultyPickerHtml,   // [C96]
} from './CampaignFormat.js';

export class CampaignBriefingScreen {
  /**
   * @param {HTMLElement} el  the section element [data-screen="campaignBriefing"]
   * @param {{ navigate: (screen: string) => void, onStart?: (mission: object, script: object, ctx: object) => void }} opts
   */
  constructor(el, { navigate, onStart = null }) {
    this.navigate = navigate;
    this.onStart = onStart;   // [C92]
    this.script = null;       // [C92] loadMissionScript result of scriptId (null = loading / none)
    this.scriptId = null;
    this.scriptKey = null;    // [C96] mission id + the save's branch (difficulty, effects, flags) the script was checked in
    this.scriptDone = false;
    this.isOpen = false;
    this.missionId = null;
    this.ctx = null;
    this.error = '';
    this.offCampaign = null;
    this.el = null;
    this.onClick = (e) => this.#onClick(e);
    this.onKey = (e) => difficultyArrowKey(e, this.el);   // [C96] arrows between the difficulty buttons
    this.attach(el);
  }

  /** The mission the next open() shows */
  setMission(id) { this.missionId = typeof id === 'string' ? id : null; }

  attach(el) {
    this.el?.removeEventListener('click', this.onClick);
    this.el?.removeEventListener('keydown', this.onKey);
    this.el = el;
    el.addEventListener('click', this.onClick);
    el.addEventListener('keydown', this.onKey);
    if (this.isOpen) this.#fill();
  }

  open() {
    this.isOpen = true;
    this.offCampaign ??= onCampaignChange(() => { if (this.isOpen) this.#fill(); });   // a debug result while it is shown
    this.#fill();
    ensureCampaignData().then((ctx) => {
      this.ctx = ctx;
      if (this.isOpen) { this.#fill(); this.el?.querySelector('[data-cmp="back"]')?.focus(); }
      this.#loadScript();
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

  /** [C96] The key of a check: the mission + the save's branch (missionData.js missionBranch; C101 checks in that branch) */
  #scriptKeyOf(mission, data) {
    return `${mission.id}|${JSON.stringify(missionBranch(getCampaign(), mission, data))}`;
  }

  /**
   * [C92] The shown mission's script (once per mission id and branch; the loader caches) -> Start mission. [C96] A new
   * difficulty (or other branch change) while the briefing is shown checks the script again: Start waits for that result.
   */
  #loadScript() {
    const data = this.ctx?.data ?? null;
    const mission = getMission(data, this.missionId);
    if (!mission) return;
    const key = this.#scriptKeyOf(mission, data);
    if (this.scriptKey === key) return;
    this.scriptId = mission.id;
    this.scriptKey = key;
    this.script = null;
    this.scriptDone = false;
    loadMissionScript(mission, { data, catalog: this.ctx?.catalog ?? null, save: getCampaign() }).then((r) => {
      if (this.scriptKey !== key) return;
      this.script = r;
      this.scriptDone = true;
      if (this.isOpen) this.#fill();
    });
  }

  /** [C92] Start mission: '' = it can start, else the i18n key of the note under the button */
  #startBlock(mission, state) {
    if (!mission || !this.ctx) return 'hangar.loading';
    if (state === S.LOCKED) return 'campaign.startLocked';
    if (this.scriptId !== mission.id || !this.scriptDone) return 'hangar.loading';
    if (!this.script) return 'menu.comingSoon';   // no script yet
    if (!this.script.ok || !this.ctx.catalog) return 'campaign.startBroken';
    return '';
  }

  #fill() {
    if (!this.el) return;
    const data = this.ctx?.data ?? null;
    const found = getMission(data, this.missionId);
    // [C91] no spoilers (user 2026-12-12): a locked mission is not shown (its client, map and text stay unknown)
    const mission = found && missionState(getCampaign(), data, found.id) !== S.LOCKED ? found : null;
    if (mission && this.ctx && this.scriptKey !== this.#scriptKeyOf(mission, data)) this.#loadScript();   // [C96] branch changed
    const block = this.#startBlock(mission, mission ? missionState(getCampaign(), data, mission.id) : S.LOCKED);
    const actions = `<div class="menu-actions">
        <button class="menu-btn" data-cmp="back">${t('common.back')}</button>
        <button class="menu-btn primary cmp-start" data-cmp="start"${block ? ' disabled aria-disabled="true"' : ''}>
          <span>${t('campaign.start')}</span>${block ? `<small class="play-soon">${t(block)}</small>` : ''}</button>
      </div>`;
    if (!mission) {
      const text = !data ? (this.error ? t('hangar.error', { error: this.error }) : t('hangar.loading')) : t('campaign.error.unknown');
      this.el.innerHTML = `<h2>${t('campaign.briefing')}</h2><p class="menu-muted">${esc(text)}</p>${actions}`;
      return;
    }
    const save = getCampaign();
    const state = missionState(save, data, mission.id);
    const client = getCharacter(data, mission.client);
    const chapter = getChapter(data, mission.chapter);
    const where = [arenaName(mission.arena), mission.variant ? variantText(mission.variant) : ''].filter(Boolean).join(' · ');
    const list = (items) => `<ul class="cmp-list">${items.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>`;
    const effects = state === S.OPEN ? effectsFor(save, mission.id) : [];
    const desc = missionDesc(mission.id);
    this.el.innerHTML = `
      <h2>${t('campaign.briefing')} <small class="cmp-sub">${esc(chapter ? chapterName(chapter.id) : '')}</small></h2>
      <div class="cmp-brief">
        <div class="cmp-brief-client">
          ${characterFaceHtml(client, { size: CAMPAIGN_VIEW.client })}
          <small class="menu-muted">${client ? esc(t('campaign.client', { name: characterName(client.id) })) : esc(t('campaign.noClient'))}</small>
        </div>
        <div class="cmp-brief-text">
          <b class="cmp-brief-name">${esc(missionCode(mission))} · ${esc(missionName(mission.id))}</b>
          <small class="cmp-tag ${state}">${esc(t(`campaign.state.${state}`))}</small>
          ${desc ? `<p>${esc(desc)}</p>` : ''}
          ${mission.bad ? `<p class="menu-warn">${t('campaign.badHint')}</p>` : ''}
          <div class="row-label">${t('campaign.map')}</div><p>${esc(where)}</p>
          ${mission.conditions.length ? `<div class="row-label">${t('campaign.conditions')}</div>${list(mission.conditions.map(conditionText))}` : ''}
          ${mission.objectives.length ? `<div class="row-label">${t('campaign.objectives')}</div>${list(mission.objectives.map(objectiveText))}` : ''}
          <div class="row-label">${t('campaign.mech')}</div>${this.#mechHtml(mission.mech)}
          ${effects.length ? `<div class="row-label">${t('campaign.effectsHere')}</div>${list(effects.map(effectText))}` : ''}
          ${this.#choiceHtml(save, data, mission, state)}
          ${this.#difficultyHtml(save, mission, state)}
        </div>
      </div>
      ${actions}`;
  }

  /** The employer's mech: faction + the four parts (names as in the workshop); null = on foot */
  #mechHtml(mech) {
    if (!mech) return `<p>${t('campaign.onFoot')}</p>`;
    const catalog = this.ctx?.catalog;
    const rows = LOADOUT_SLOTS.map((slot) => {
      const part = catalog ? getPart(catalog, mech[slot]) : null;
      const name = part ? partName(part) : humanize(String(mech[slot] ?? '').split('.')[0]);
      return `<span class="pilot-kit-row"><span>${esc(slotName(slot))}</span><b>${esc(name)}</b></span>`;
    }).join('');
    const faction = catalog ? factionName(catalog, mech.faction) : mech.faction;
    return `<p class="menu-muted">${esc(mech.mixed ? t('campaign.mechMixed', { faction }) : t('campaign.mechOf', { faction }))}</p>
      <span class="pilot-kit cmp-mech">${rows}</span>`;
  }

  /**
   * [C96] The difficulty (the save's choice, changed here before any mission; it applies to the next start) and, for a done
   * mission, the hardest difficulty it was done on. The mission HUD never shows it.
   */
  #difficultyHtml(save, mission, state) {
    const best = state === S.DONE ? bestDifficulty(save, mission.id) : null;
    const record = best ? `<p class="menu-muted">${difficultyMarkHtml(best)} ${esc(t('campaign.difficulty.doneOn', { difficulty: difficultyName(best) }))}</p>` : '';
    return `${difficultyPickerHtml(save.difficulty)}${record}`;
  }

  /** [C96] A new difficulty from the briefing (saved at once; onCampaignChange redraws) */
  #pickDifficulty(id) {
    const r = setCampaignDifficulty(getCampaign(), id);
    if (!r.ok || r.save.difficulty === getCampaign().difficulty) return;
    updateCampaign(() => r.save);
    this.el?.querySelector(`[data-cmp-difficulty="${CSS.escape(id)}"]`)?.focus();
  }

  /** A choice waits in the mission (open) / the option chosen (done) */
  #choiceHtml(save, data, mission, state) {
    if (!mission.choice) return '';
    const chosen = save.choices[mission.choice];
    if (state === S.DONE && chosen) {
      const line = optionLine(mission.choice, chosen);
      return `<div class="row-label">${esc(choiceTitle(mission.choice))}</div><p><b>${esc(optionName(mission.choice, chosen))}</b>${line ? ` <i>${esc(t('campaign.quote', { line }))}</i>` : ''}</p>`;
    }
    return `<p class="st-note">${t('campaign.choiceAhead')}</p>`;
  }

  #onClick(e) {
    const btn = e.target.closest('button');
    if (!btn || btn.disabled) return;
    if (btn.dataset.cmpDifficulty) { this.#pickDifficulty(btn.dataset.cmpDifficulty); return; }   // [C96]
    if (btn.dataset.cmp === 'back') this.navigate(CAMPAIGN_BACK[CAMPAIGN_MENU.briefing]);
    else if (btn.dataset.cmp === 'start') {   // [C92] a click: the arena may take the pointer lock / start sounds
      const mission = getMission(this.ctx?.data ?? null, this.missionId);
      if (mission && this.script?.ok && this.scriptId === mission.id) this.onStart?.(mission, this.script, this.ctx);
    }
  }

  dispose() {
    this.close();
    this.el?.removeEventListener('click', this.onClick);
    this.el?.removeEventListener('keydown', this.onKey);
    this.el = null;
  }
}
