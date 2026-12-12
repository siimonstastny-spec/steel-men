// STEEL MEN: Crew - "Achievements" screen of the main menu (block C33): the achievements of the device in the data's groups
// (campaign / network / Defense). Unlocked ones with their date, locked ones grey with their progress where there is a number
// to show (counters and profile values, e.g. 7 / 10). Fits a phone in landscape (menu.css .ach-*: one column, scrolling list,
// the Back button sticky). Mouse / touch: Back; keyboard: Tab + Enter, Esc = back (the menu's).
//
//   const s = new AchievementsScreen(sectionEl, { navigate });  s.open(); s.close(); s.attach(el); s.dispose();
import { MENU } from '../config.js';
import { ACHIEVEMENTS_SCREEN } from '../config/achievements.js';
import { getAchievements, getProfile, onAchievementsChange, onCampaignChange, onProgressChange } from '../core/Profile.js';   // [C91] campaign
import { achievementSummary, profileValues, progressOf } from '../achievements/achievements.js';
import { achievementsNow, loadAchievements } from '../achievements/data.js';
import { getLanguage, t } from '../i18n/i18n.js';

const esc = (s) => String(s).replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

/** The unlock date in the UI language ('' = unknown time) */
function formatDate(iso) {
  const d = iso ? new Date(iso) : null;
  if (!d || !Number.isFinite(d.getTime())) return '';
  try {
    return d.toLocaleDateString(getLanguage(), ACHIEVEMENTS_SCREEN.dateFormat);
  } catch {
    return d.toLocaleDateString();
  }
}

export class AchievementsScreen {
  /**
   * @param {HTMLElement} el  the section element [data-screen="achievements"]
   * @param {{ navigate: (screen: string) => void }} opts
   */
  constructor(el, { navigate }) {
    this.navigate = navigate;
    this.isOpen = false;
    this.el = null;
    this.offs = [];
    this.disposed = false;
    this.onClick = (e) => { if (e.target.closest('[data-ach="back"]')) this.navigate?.(MENU.backScreen); };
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
    if (this.offs.length === 0) {
      const refill = () => { if (this.isOpen) this.#fill(); };
      this.offs.push(onAchievementsChange(refill), onProgressChange(refill), onCampaignChange(refill));   // [C91] chapters done
    }
    this.#build();
    if (!achievementsNow()) loadAchievements().then(() => { if (!this.disposed && this.isOpen) this.#fill(); });
    if (typeof matchMedia === 'function' && matchMedia('(pointer: fine)').matches) this.el.querySelector('[data-ach="back"]')?.focus();
  }

  close() {
    this.isOpen = false;
    for (const off of this.offs) off();
    this.offs = [];
  }

  #build() {
    this.el.innerHTML = `
      <h2>${t('achievements.title')} <small class="ach-total" data-role="ach-total"></small></h2>
      <div class="ach-list" data-role="ach-list"></div>
      <div class="menu-actions">
        <button class="menu-btn" data-ach="back">${t('common.back')}</button>
      </div>`;
    this.#fill();
  }

  #fill() {
    const list = this.el?.querySelector('[data-role="ach-list"]');
    const total = this.el?.querySelector('[data-role="ach-total"]');
    if (!list || !total) return;
    const data = achievementsNow();
    if (!data) { list.innerHTML = `<p class="menu-muted">${t('achievements.loading')}</p>`; total.textContent = ''; return; }
    const state = getAchievements();
    const values = profileValues(getProfile());
    const sum = achievementSummary(state, data);
    total.textContent = t('achievements.count', { n: sum.unlocked, total: sum.total });
    if (data.achievements.length === 0) { list.innerHTML = `<p class="menu-muted">${t('achievements.none')}</p>`; return; }
    list.innerHTML = data.groups.map((g) => {
      const items = data.achievements.filter((a) => a.group === g);
      if (items.length === 0) return '';
      const got = items.filter((a) => progressOf(a, state, values).unlocked).length;
      return `<section class="ach-group">
        <h3>${esc(t(`achievement.group.${g}`))} <small>${t('achievements.count', { n: got, total: items.length })}</small></h3>
        <ul class="ach-items">${items.map((a) => this.#itemHtml(a, progressOf(a, state, values))).join('')}</ul>
      </section>`;
    }).join('');
  }

  #itemHtml(a, p) {
    let side = '';
    if (p.unlocked) {
      const date = formatDate(p.at);
      side = `<span class="ach-side">${esc(date ? t('achievements.unlockedAt', { date }) : t('achievements.unlocked'))}</span>`;
    } else if (p.target !== null && p.target > 1) {
      const pct = Math.round((p.current / p.target) * 100);
      side = `<span class="ach-side">${esc(t('achievements.progress', { n: p.current, target: p.target }))}
        <span class="ach-bar" aria-hidden="true"><i style="width:${pct}%"></i></span></span>`;
    }
    return `<li class="ach-item ${p.unlocked ? 'on' : 'locked'}">
      <span class="ach-badge" aria-hidden="true"></span>
      <span class="ach-text"><b>${esc(t(`achievement.${a.id}.name`))}</b><small>${esc(t(`achievement.${a.id}.desc`))}</small></span>
      ${side}
      <span class="ach-sr">${esc(t(p.unlocked ? 'achievements.unlocked' : 'achievements.locked'))}</span>
    </li>`;
  }

  dispose() {
    this.disposed = true;
    this.close();
    this.el?.removeEventListener('click', this.onClick);
    this.el = null;
  }
}
