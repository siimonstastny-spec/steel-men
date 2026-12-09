// STEEL MEN: Crew - "Pilot skills" screen (block C16): the active pilot's level, free points, three branch columns (power,
// defense, speed) with one row per skill (name, rank / max, current bonus in %, +1), and Reset points (data respecCost credits,
// one confirmation, refused without enough credits / without spent points). A point needs no confirmation. Changes go to the
// profile at once (updatePilot: skills, and credits of the respec in the same save).
// Mouse / touch: buttons (large targets). Keyboard: Tab + Enter / Space, Esc = back (the menu's: PILOT_BACK.pilotSkills).
// Rendered into the menu section [data-screen="pilotSkills"] (wiring in src/ui/MainMenu.js: docs/notes/c16-skills.md).
//
//   const s = new PilotSkillsScreen(sectionEl, { navigate });  s.open(); s.close(); s.attach(el); s.dispose();
import { getActivePilot, onPilotChange, updatePilot } from '../core/Profile.js';
import { t } from '../i18n/i18n.js';
import { choiceDialog } from './ChoiceDialog.js';
import { ensureHangarData, hangarDataNow } from './HangarContext.js';
import { esc, money } from './HangarFormat.js';
import { pilotHeadHtml, skillPercentText } from './PilotFormat.js';
import { SKILL_BRANCHES, SKILL_ERROR, addPoint, respec, skillPercent, skillsByBranch, validateSkills } from '../progression/skills.js';
import { levelFromXp } from '../progression/progression.js';

/** Where Back leads (the menu's Esc uses PILOT_BACK.pilotSkills, which should say the same) */
export const PILOT_SKILLS_BACK = 'hangar';

export class PilotSkillsScreen {
  /**
   * @param {HTMLElement} el  the section element [data-screen="pilotSkills"]
   * @param {{ navigate: (screen: string) => void }} opts
   */
  constructor(el, { navigate }) {
    this.navigate = navigate;
    this.isOpen = false;
    this.busy = false;          // the respec dialog is open
    this.error = '';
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
    this.error = '';
    this.offPilots ??= onPilotChange(() => { if (this.isOpen) this.#fill(); });
    this.#build();
    ensureHangarData().then(() => { if (this.isOpen) this.#fill(); }).catch((err) => {
      this.error = err?.message ?? String(err);
      if (this.isOpen) this.#fill();
    });
    if (typeof matchMedia === 'function' && matchMedia('(pointer: fine)').matches) this.el.querySelector('[data-sk="back"]')?.focus();
  }

  close() {
    this.isOpen = false;
    this.offPilots?.();
    this.offPilots = null;
  }

  #build() {
    this.el.innerHTML = `
      <h2>${t('skill.title')} <span data-role="pilot"></span></h2>
      <div class="hg-top skill-top" data-role="top"></div>
      <p class="menu-muted skill-intro">${t('skill.intro')}</p>
      <small class="menu-muted skill-add-hint" data-role="addHint" hidden></small>
      <div class="skill-cols" data-role="cols"></div>
      <small class="menu-warn menu-error" data-role="error" role="alert" hidden></small>
      <small class="menu-muted skill-respec-hint" data-role="respecHint" hidden></small>
      <div class="menu-actions">
        <button class="menu-btn" data-sk="back">${t('common.back')}</button>
        <button class="menu-btn danger" data-sk="respec"></button>
      </div>`;
    this.#fill();
  }

  /** The pilot, the data and its checked skills; null while loading / without a pilot */
  #state() {
    const data = hangarDataNow()?.progression ?? null;
    const pilot = getActivePilot();
    if (!data || !pilot) return null;
    const level = levelFromXp(data, pilot.xp).level;
    const v = validateSkills(data, level, pilot.skills);
    return { data, pilot, level, ...v };
  }

  #fill() {
    if (!this.el) return;
    const q = (role) => this.el.querySelector(`[data-role="${role}"]`);
    const s = this.#state();
    const pilot = getActivePilot();
    q('pilot').innerHTML = pilotHeadHtml(pilot, hangarDataNow()?.catalog ?? null);
    const err = q('error');
    err.textContent = this.error ? t('hangar.error', { error: this.error }) : '';
    err.hidden = !this.error;
    const respecBtn = this.el.querySelector('[data-sk="respec"]');
    if (!s) {
      q('top').innerHTML = '';
      q('respecHint').hidden = true;
      q('addHint').hidden = true;
      q('cols').innerHTML = `<p class="menu-muted">${t(pilot ? 'hangar.loading' : 'pilot.none')}</p>`;
      respecBtn.textContent = t('skill.respec', { cost: '-' });
      respecBtn.disabled = true;
      return;
    }
    const credits = s.pilot.progress?.credits ?? 0;
    q('top').innerHTML = `<span>${t('pilot.level', { n: s.level })}</span>`
      + `<span>${t('skill.free')}: <b data-role="free">${s.free}</b></span>`
      + `<span>${t('hangar.credits')}: <b>${money(credits)}</b></span>`;
    const byBranch = skillsByBranch(s.data);
    // why +1 is off, as text (a title tooltip is invisible on touch): no free point = one line for every row; the reasons of
    // single rows (full, required skill) are written in the row itself (#rowHtml)
    const noPoints = s.free <= 0 && SKILL_BRANCHES.some((b) => byBranch[b].some((def) => (s.skills[def.id] ?? 0) < def.maxRank));
    const addHint = q('addHint');
    addHint.textContent = noPoints ? t(`skill.error.${SKILL_ERROR.POINTS}`) : '';
    addHint.hidden = !noPoints;
    q('cols').innerHTML = SKILL_BRANCHES.map((b) => `<section class="skill-col" aria-label="${esc(t(`skill.branch.${b}`))}">
      <h3>${t(`skill.branch.${b}`)}</h3>
      ${byBranch[b].map((def) => this.#rowHtml(s, def)).join('') || `<p class="menu-muted">-</p>`}</section>`).join('');
    respecBtn.textContent = t('skill.respec', { cost: money(s.data.respecCost) });
    const check = respec(s.data, { skills: s.skills, credits });
    respecBtn.disabled = !check.ok || this.busy;
    // why Reset points is off: nothing spent / not enough credits (a line, so touch players see it too)
    const hint = check.ok ? '' : t(`skill.error.${check.code}`, { cost: money(check.cost) });
    respecBtn.title = hint;
    const hintEl = q('respecHint');
    hintEl.textContent = hint;
    hintEl.hidden = !hint;
  }

  #rowHtml(s, def) {
    const rank = s.skills[def.id] ?? 0;
    const check = addPoint(s.data, s.level, s.skills, def.id);
    const why = check.ok ? '' : t(`skill.error.${check.code}`);
    // the row's own reason as text (touch); "no free point" is the one line above the columns (#fill)
    const rowWhy = why && check.code !== SKILL_ERROR.POINTS ? `<small class="skill-why">${esc(why)}</small>` : '';
    const name = t(`skill.${def.id}.name`);
    return `<div class="skill-row${rank > 0 ? ' on' : ''}">
      <span class="skill-name"><b>${esc(name)}</b><small>${esc(t(`skill.${def.id}.desc`))}</small>${rowWhy}</span>
      <span class="skill-rank" aria-label="${esc(t('skill.rank', { n: rank, max: def.maxRank }))}">${rank} / ${def.maxRank}</span>
      <span class="skill-bonus ${rank > 0 ? 'up' : ''}">${esc(skillPercentText(skillPercent(def, rank)))}</span>
      <button class="menu-btn primary skill-add" data-skill="${esc(def.id)}" ${check.ok ? '' : 'disabled'}
        title="${esc(why || t('skill.addHint', { name, n: skillPercentText(skillPercent(def, 1)) }))}"
        aria-label="${esc(t('skill.add', { name }))}">+1</button>
    </div>`;
  }

  #add(id) {
    const s = this.#state();
    if (!s) return;
    const res = addPoint(s.data, s.level, s.skills, id);
    if (!res.ok) return;
    updatePilot((draft) => { draft.skills = res.skills; });   // onPilotChange refills the screen
    this.el?.querySelector(`[data-skill="${CSS.escape(id)}"]:not(:disabled)`)?.focus();
  }

  /** One confirmation, then every spent point back for respecCost credits (skills + credits in one save) */
  async #respec() {
    const s = this.#state();
    if (!s || this.busy) return;
    const credits = s.pilot.progress?.credits ?? 0;
    const check = respec(s.data, { skills: s.skills, credits });
    if (!check.ok) return;   // the button is disabled then (#fill shows why)
    this.busy = true;
    this.#fill();
    try {
      const answer = await choiceDialog({
        messageKey: 'skill.respecConfirm', params: { cost: money(check.cost), points: s.spent },
        choices: [{ id: 'cancel', labelKey: 'common.cancel' }, { id: 'reset', labelKey: 'skill.respecAction', danger: true }],
        cancelId: 'cancel', defaultId: 'cancel',
      });
      if (answer !== 'reset') return;
      updatePilot((draft) => {
        // re-checked on the saved pilot (it may have changed while the dialog was open)
        const now = respec(s.data, { skills: draft.skills, credits: draft.progress?.credits ?? 0 });
        if (!now.ok) return;
        draft.skills = now.skills;
        draft.progress.credits = now.credits;
      });
    } finally {
      this.busy = false;
      if (this.isOpen) this.#fill();
    }
  }

  #onClick(e) {
    const btn = e.target.closest('button');
    if (!btn || btn.disabled || this.busy) return;
    const d = btn.dataset;
    if (d.skill !== undefined) this.#add(d.skill);
    else if (d.sk === 'respec') this.#respec();
    else if (d.sk === 'back') this.navigate(PILOT_SKILLS_BACK);
  }

  dispose() {
    this.close();
    this.el?.removeEventListener('click', this.onClick);
    this.el = null;
  }
}
