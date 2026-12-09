// STEEL MEN: Crew - mission select screen (block C6): the missions of data/missions.json with their state (locked / open / done),
// the enemies, the reward and the entry cost; Start launches the selected one. Rendered into [data-screen="missions"].
//
//   const screen = new HangarMissions(sectionEl, { navigate, onStartMission: (mission) => ... });
//   screen.open(); screen.close(); screen.setBusy(bool); screen.attach(el); screen.dispose();
//
// onStartMission(mission) is called synchronously inside the click on Start (the arena needs the user gesture); the menu pays the
// entry cost and starts the arena.
import { getProgress } from '../core/Profile.js';
import { summarize } from '../loadout/loadout.js';
import { missionStates } from '../loadout/missions.js';
import { activeUsable } from '../loadout/progress.js';
import { t } from '../i18n/i18n.js';
import { ensureHangarData } from './HangarContext.js';
import { esc, factionName, missionDesc, missionName, money, weaponTypeName } from './HangarFormat.js';
import { multText } from './PilotXpSummary.js';   // "×0,5" in the language's number format (repeat reward share)

export class HangarMissions {
  constructor(el, { navigate, onStartMission }) {
    this.navigate = navigate;
    this.onStartMission = onStartMission;
    this.data = null;
    this.error = '';
    this.isOpen = false;
    this.busy = false;
    this.selected = null;
    this.el = null;
    this.onClick = (e) => this.#onClick(e);
    this.onKey = (e) => this.#onKey(e);
    this.attach(el);
  }

  attach(el) {
    this.el?.removeEventListener('click', this.onClick);
    this.el = el;
    el.addEventListener('click', this.onClick);
    if (this.isOpen) this.#render();
  }

  open() {
    this.isOpen = true;
    this.error = '';
    window.addEventListener('keydown', this.onKey);
    this.#render();
    ensureHangarData().then((d) => {
      this.data = d;
      if (this.isOpen) { this.#pickDefault(); this.#render(); }
    }).catch((err) => {
      this.error = err?.message ?? String(err);
      if (this.isOpen) this.#render();
    });
  }

  close() {
    this.isOpen = false;
    window.removeEventListener('keydown', this.onKey);
  }

  setBusy(busy) {
    this.busy = busy;
    const btn = this.el?.querySelector('[data-hg="start"]');
    if (btn) btn.disabled = busy || btn.dataset.blocked === '1';
  }

  /** First open mission not completed yet (else the last open one) */
  #pickDefault() {
    if (!this.data) return;
    const states = missionStates(this.data.missions, getProgress());
    const keep = states.find((s) => s.mission.id === this.selected && s.open);
    if (keep) return;
    const next = states.find((s) => s.open && !s.done) ?? [...states].reverse().find((s) => s.open) ?? states[0];
    this.selected = next?.mission.id ?? null;
  }

  #render() {
    const d = this.data;
    const progress = getProgress();
    let list = `<p class="menu-muted">${t('hangar.loading')}</p>`;
    let detail = '';
    if (d) {
      const states = missionStates(d.missions, progress);
      list = states.map((s) => this.#itemHtml(s)).join('');
      const sel = states.find((s) => s.mission.id === this.selected);
      if (sel) detail = this.#detailHtml(sel, d, progress);
    }
    this.el.innerHTML = `
      <h2>${t('missions.title')}</h2>
      <div class="hg-top"><span>${t('hangar.credits')}: <b>${money(progress.credits)}</b></span><span>${t('hangar.tier')}: <b>${progress.tier}</b></span></div>
      ${this.error ? `<small class="menu-warn menu-error" role="alert">${esc(t('hangar.error', { error: this.error }))}</small>` : ''}
      <div class="hg-missions">
        <div class="hg-mission-list" role="listbox">${list}</div>
        <div class="hg-mission-detail">${detail}</div>
      </div>
      <div class="menu-actions">
        <button class="menu-btn" data-hg="back">${t('common.back')}</button>
        ${this.#startButton(d, progress)}
      </div>`;
    this.el.querySelector('.hg-mission.on')?.scrollIntoView?.({ block: 'nearest' });
  }

  #itemHtml({ mission, open, done, record }) {
    const state = !open ? 'locked' : (done ? 'done' : 'open');
    const mark = !open ? t('missions.locked') : (done ? `${t('missions.done')}${record?.bestSeconds ? ` · ${record.bestSeconds}s` : ''}` : t('missions.new'));
    return `<button class="hg-mission ${state} ${mission.id === this.selected ? 'on' : ''}" role="option" aria-selected="${mission.id === this.selected}" data-mission="${esc(mission.id)}">
      <b>${esc(missionName(mission))}</b><small>${esc(mark)}</small></button>`;
  }

  #detailHtml({ mission, open, done }, d, progress) {
    const R = mission.reward;
    const enemies = mission.enemies.map((e) => {
      const s = summarize(d.catalog, e);
      const weapons = s.weapons.map((w) => (w ? weaponTypeName(w.type) : '-')).join(' + ');
      return `<div class="hg-part"><span>${esc(factionName(d.catalog, e.faction))}</span><b>${esc(weapons)}</b><small>${t('loadout.stat.power')} ${s.power}</small></div>`;
    }).join('');
    const mine = progress.active ? summarize(d.catalog, progress.active) : null;
    const goal = mission.goal.kills ? t('missions.goal.kills', { n: mission.goal.kills }) : t('missions.goal.win');
    const requires = mission.requires && !open
      ? `<div class="st-note down">${t('missions.requires', { mission: esc(missionName(d.missions.find((m) => m.id === mission.requires) ?? { id: mission.requires })) })}</div>` : '';
    return `
      <h3>${esc(missionName(mission))}</h3>
      <p>${esc(missionDesc(mission))}</p>
      <div class="st-row"><span>${t('missions.mode')}</span><b>${t(`menu.mode.${mission.mode}`)}${mission.difficulty ? ` · ${t(`menu.difficulty.${mission.difficulty}`)}` : ''}</b></div>
      <div class="st-row"><span>${t('missions.goal')}</span><b>${goal}</b></div>
      ${mine ? `<div class="st-row"><span>${t('missions.yourPower')}</span><b>${mine.power}</b></div>` : ''}
      ${enemies ? `<div class="row-label">${t('missions.enemies')}</div><div class="hg-parts">${enemies}</div>` : ''}
      <div class="row-label">${t('missions.reward')}</div>
      <div class="st-row"><span>${t('hangar.reward.win')}</span><b class="up">+${money(R.win)}${done ? ` (${multText(R.repeatShare)})` : ` +${money(R.firstClear)}`}</b></div>
      <div class="st-row"><span>${t('missions.entry')}</span><b class="${R.entryCost > 0 ? 'down' : ''}">${R.entryCost > 0 ? `-${money(R.entryCost)}` : t('missions.free')}</b></div>
      ${requires}`;
  }

  /** Start button; blocked (disabled) while locked, too poor, the loadout unusable, the data missing or the arena loading */
  #startButton(d, progress) {
    const state = d ? missionStates(d.missions, progress).find((s) => s.mission.id === this.selected) : null;
    let note = '';
    let blocked = !state;
    if (state) {
      if (!state.open) blocked = true;
      else if (progress.credits < state.mission.reward.entryCost) { blocked = true; note = t('missions.noCredits'); }
      else if (!activeUsable(progress, d.catalog)) { blocked = true; note = t('missions.badLoadout'); }
    }
    return `${note ? `<small class="menu-warn">${esc(note)}</small>` : ''}
      <button class="menu-btn primary" data-hg="start" data-blocked="${blocked ? 1 : 0}" ${blocked || this.busy ? 'disabled' : ''}>${t(this.busy ? 'menu.loading' : 'missions.start')}</button>`;
  }

  #onClick(e) {
    const btn = e.target.closest('button');
    if (!btn) return;
    if (btn.dataset.mission) { this.selected = btn.dataset.mission; this.#render(); return; }
    const hg = btn.dataset.hg;
    if (hg === 'back') this.navigate('hangar');
    else if (hg === 'start') this.#start();
  }

  #start() {
    if (!this.data || this.busy) return;
    const state = missionStates(this.data.missions, getProgress()).find((s) => s.mission.id === this.selected);
    if (state?.open) this.onStartMission?.(state.mission);
  }

  // Up / Down select, Enter starts (Esc = back is the menu's)
  #onKey(e) {
    if (!this.isOpen || e.defaultPrevented || e.repeat || !this.data || this.el.closest('[hidden]')) return;
    const list = this.data.missions;
    const i = list.findIndex((m) => m.id === this.selected);
    if (e.code === 'ArrowDown' || e.code === 'ArrowUp') {
      e.preventDefault();
      const next = list[Math.min(list.length - 1, Math.max(0, i + (e.code === 'ArrowDown' ? 1 : -1)))];
      if (next) { this.selected = next.id; this.#render(); }
    } else if (e.code === 'Enter' && !e.target.closest?.('button')) {
      e.preventDefault();
      this.#start();
    }
  }

  dispose() {
    this.close();
    this.el?.removeEventListener('click', this.onClick);
    this.el = null;
  }
}
