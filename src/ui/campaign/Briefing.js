// Steel Men – mission briefing screen (campaign menu, DESIGN.md chap. 2.2 / 4.1 / 10): title, text, objectives, briefing dialogue
// lines, Start / Back. Start builds settings.campaign = { campaignId, missionId, mission, difficulty, coop: false, tutorial } and
// hands it to onStart (CampaignMenu -> MainMenu -> startMission from main.js). Texts only through t(key); the DOM changes only on events.
// [UPR2b] a mission with `tutorial` shows the switch "Tutorial on / off" (default Profile.isTutorialOn; co-op: the host switches,
// the guest sees the host's choice).
import { t } from '../../i18n/i18n.js';
import { isTutorialOn, setTutorialOn } from '../../core/Profile.js'; // [UPR2b]
import { drawnPortraitUrl } from './portraits/index.js'; // [P1] small speaker portraits next to the briefing lines
import { portraitFrameClass, portraitFrameVars } from './Portrait.js';
import { SCENARIO } from '../../config.js';
import { CampaignVoice } from '../../audio/CampaignVoice.js'; // [D3] narrator + briefing lines

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
const OBJECTIVE_ORDER = ['main', 'side', 'bonus']; // 'hidden' objectives never appear in the briefing
const has = (key) => t(key) !== key; // t() returns the key itself for a missing text
const BRIEF_PORTRAIT_W = 48; // px, speaker portrait next to a briefing line
const BRIEF_PORTRAIT_H = 60;

// data/campaign/characters.json (race of a speaker → faction frame); fetched once, the briefing redraws when it arrives
let charactersCache = null;
let charactersPromise = null;
function loadCharacters() {
  charactersPromise ??= fetch(SCENARIO.campaignsUrl + 'characters.json')
    .then((r) => (r.ok ? r.json() : {}))
    .then((j) => { charactersCache = j && typeof j === 'object' ? j : {}; })
    .catch(() => { charactersCache = {}; });
  return charactersPromise;
}

export class Briefing {
  /**
   * @param {HTMLElement} el  container (CampaignMenu owns it)
   * @param {object} opts
   * @param {(settingsCampaign: object) => void} opts.onStart  Start pressed with a loaded mission
   * @param {() => void} opts.onBack
   * @param {boolean} [opts.canStart]  false = no engine wired yet (Start disabled, hint shown)
   * @param {(ready: boolean) => void} [opts.onReady]  [K7] co-op: the "Ready" button (the new state)
   * @param {() => (Promise|void)} [opts.onCoopStart]  [K7] co-op host: Start pressed (a rejected promise re-enables the button)
   * @param {(on: boolean) => void} [opts.onTutorial]  [UPR2b] co-op host switched the tutorial (CampaignMenu publishes the choice)
   */
  constructor(el, { onStart, onBack, canStart = true, onReady = null, onCoopStart = null, onTutorial = null }) {
    this.el = el;
    this.onStart = onStart;
    this.onBack = onBack;
    this.onReady = onReady;
    this.onCoopStart = onCoopStart;
    this.onTutorial = onTutorial;
    this.tutorialOn = false; // [UPR2b] own switch (solo, co-op host); the guest shows coopView.tutorial
    // [K7] co-op state { role, partnerHtml, partnerHere, myReady, partnerReady, startKey, notOpen, canStart,
    //   tutorial (the host's published choice), tutorialLocked (guest / loaded save) } | null = solo
    this.coopView = null;
    this.canStart = canStart;
    this.ctx = null;       // { campaignId, entry: {id,...}, index, difficulty }
    this.mission = null;   // loaded mission JSON | null
    this.state = 'idle';   // 'idle' | 'loading' | 'ready' | 'failed'
    this.starting = false; // Start was pressed: no second launch
    this.voice = new CampaignVoice(); // [D3]
    this.spokenKey = null; // [D3] mission whose briefing was read (render() redraws often: no restart)
    // [D3] CampaignMenu hides this view without calling close() on some routes: leaving the screen stops the voice
    this.watcher = typeof IntersectionObserver === 'function'
      ? new IntersectionObserver((entries) => {
        const last = entries[entries.length - 1];
        if (last && !last.isIntersecting) { this.voice.stop(); if (this.ctx) this.spokenKey = null; }
        else if (last && this.ctx && this.mission && this.state === 'ready' && !this.starting) this.#narrate(); // [UPR2] shown again: read again (no-op while it runs)
      })
      : null;
    this.watcher?.observe(this.el);
    if (!charactersCache) loadCharacters().then(() => { if (this.ctx && this.el?.isConnected && this.state === 'ready') this.render(); });
    this.onClick = (e) => this.#click(e);
    this.el.addEventListener('click', this.onClick);
  }

  /** Shows the briefing frame of a mission; the mission JSON arrives via setMission() */
  open(ctx) {
    this.ctx = ctx;
    this.mission = null;
    this.state = 'loading';
    this.starting = false;
    this.tutorialOn = isTutorialOn(ctx?.campaignId, ctx?.entry?.id); // [UPR2b] a switch made here is saved, so a redraw keeps it
    // a redraw of the same mission (language change) keeps the narration running; another mission starts over
    if (this.spokenKey !== `${ctx?.campaignId}/${ctx?.entry?.id}`) { this.voice.stop(); this.spokenKey = null; }
    if (ctx?.campaignId && ctx.entry?.id) this.voice.load(ctx.campaignId, ctx.entry.id); // [D3] decode while the player reads
    this.render();
  }

  setMission(mission) {
    if (!this.ctx) return;
    this.mission = mission;
    this.state = mission ? 'ready' : 'failed';
    this.render();
    if (mission) this.#narrate();
  }

  /** [D3] The narrator reads the briefing, then its dialogue lines (once per opening; the voice stops on leaving / starting) */
  #narrate() {
    const { campaignId, entry } = this.ctx;
    const key = `${campaignId}/${entry.id}`;
    if (this.spokenKey === key || !campaignId) return;
    this.spokenKey = key;
    const lines = this.#dialogLines(this.mission).map((l) => ({ id: l.id, speaker: l.speaker }));
    this.voice.playBriefing(campaignId, entry.id, lines);
  }

  close() {
    this.voice?.stop(); // [D3]
    this.spokenKey = null;
    this.ctx = null;
    this.mission = null;
    this.state = 'idle';
    this.coopView = null;
    this.el.textContent = '';
  }

  /** [K7] Co-op state of the briefing (null = solo); redraws. `view.role` 'host' | 'guest'; see the constructor for the fields */
  setCoop(view) {
    this.coopView = view ?? null;
    if (this.ctx) this.render();
  }

  /** Redraws the current state (also after a language change) */
  render() {
    if (!this.ctx) return;
    const coop = this.coopView;
    const focusKey = document.activeElement && this.el.contains(document.activeElement) ? document.activeElement.dataset?.cmp : null;
    const { entry, index, difficulty } = this.ctx;
    const mid = entry.id;
    const m = this.mission;
    const titleKey = m?.titleKey ?? `mission.${mid}.title`;
    const title = has(titleKey) ? t(titleKey) : mid; // untranslated: the mission id, not the bare key
    let body;
    if (this.state === 'loading') body = `<p class="menu-muted">${t('campaignUi.loading')}</p>`;
    else if (this.state === 'failed') body = `<p class="menu-warn">${t('campaignUi.missionMissing')}</p>`;
    else body = this.#bodyHtml(m, mid);
    const host = coop?.role === 'host';
    const engineOk = coop ? coop.canStart !== false : this.canStart;
    const startOff = this.state !== 'ready' || !engineOk || this.starting || (coop ? (coop.startKey != null || !host) : false);
    const startTitle = !engineOk ? ` title="${escapeHtml(t('campaignUi.noEngine'))}"` : (coop && host && coop.startKey ? ` title="${escapeHtml(t(coop.startKey))}"` : '');
    let actions;
    let coopHtml = '';
    if (coop) {
      // [K7] both players confirm "Ready"; only the host starts (when CoopSession.canStart() allows it)
      coopHtml = `<div class="coop-brief" role="status">
          <span class="coop-brief-who">${coop.partnerHere ? coop.partnerHtml : `<span class="menu-muted">${escapeHtml(t('campaignUi.coop.waitingPartner'))}</span>`}</span>
          ${coop.partnerHere ? `<span class="cmp-chip coop-ready" data-ready="${coop.partnerReady ? 1 : 0}">${escapeHtml(t(coop.partnerReady ? 'campaignUi.coop.partnerReady' : 'campaignUi.coop.partnerNotReady'))}</span>` : ''}
          ${coop.notOpen ? `<span class="menu-warn">${escapeHtml(t('campaignUi.notOpen'))}</span>` : ''}
          ${coop.needsReload ? `<span class="menu-warn">${escapeHtml(t('net.continue.error.reload'))}</span>` : ''}
          ${host && coop.startKey ? `<span class="menu-muted">${escapeHtml(t(coop.startKey))}</span>` : ''}
          ${!host && this.state === 'ready' ? `<span class="menu-muted">${escapeHtml(t('campaignUi.coop.waitStart'))}</span>` : ''}
        </div>`;
      actions = `<button class="menu-btn" data-cmp="back">${t(host && !coop.leaveOnBack ? 'common.back' : 'campaignUi.coop.leave')}</button>
        ${this.#tutorialHtml()}
        <button class="menu-btn${coop.myReady ? ' primary' : ''}" data-cmp="ready" aria-pressed="${coop.myReady ? 'true' : 'false'}"${this.state === 'ready' && !coop.needsReload ? '' : ' disabled'}>${
  escapeHtml(t(coop.myReady ? 'campaignUi.coop.notReady' : 'campaignUi.coop.ready'))}</button>
        ${host ? `<button class="menu-btn primary" data-cmp="start"${startOff ? ' disabled' : ''}${startTitle}>${t('campaignUi.start')}</button>` : ''}`;
    } else {
      actions = `<button class="menu-btn" data-cmp="back">${t('common.back')}</button>
        ${this.#tutorialHtml()}
        <button class="menu-btn primary" data-cmp="start"${startOff ? ' disabled' : ''}${startTitle}>${t('campaignUi.start')}</button>`;
    }
    this.el.innerHTML = `
      <header class="cmp-brief-head">
        <span class="cmp-brief-no">${index + 1}</span>
        <h2>${escapeHtml(title)}</h2>
        <span class="cmp-chip cmp-diff" data-difficulty="${escapeHtml(difficulty)}">${t(`ai.difficulty.${difficulty}`)}</span>
      </header>
      <div class="cmp-brief-body">${body}</div>
      ${coopHtml}
      <div class="menu-actions">${actions}</div>`;
    if (coop) {
      // a state change of the partner redraws the screen: keep the focus on the same button (first draw: the Ready button)
      const again = focusKey && this.el.querySelector(`[data-cmp="${focusKey}"]:not(:disabled)`);
      (again || this.el.querySelector('[data-cmp="ready"]:not(:disabled)'))?.focus({ preventScroll: true });
    } else if (!startOff) this.el.querySelector('[data-cmp="start"]')?.focus({ preventScroll: true });
  }

  // ---------- [UPR2b] tutorial switch ----------

  /** May this client switch the tutorial? (solo, co-op host of a new mission; not the guest, not a loaded save) */
  #tutorialEditable() {
    const coop = this.coopView;
    return !coop || (coop.role === 'host' && !coop.tutorialLocked);
  }

  /** Switch state shown / started with: own switch, or the host's published choice for the guest / a loaded save */
  #tutorialValue() {
    return this.#tutorialEditable() ? this.tutorialOn : this.coopView?.tutorial === true;
  }

  /** "Tutorial on / off" button: only for a loaded mission with a `tutorial`, '' otherwise */
  #tutorialHtml() {
    if (this.state !== 'ready' || !this.mission?.tutorial) return '';
    const on = this.#tutorialValue();
    const off = !this.#tutorialEditable() || this.starting;
    return `<button class="menu-btn" data-cmp="tutorial" aria-pressed="${on ? 'true' : 'false'}"${off ? ' disabled' : ''}
        title="${escapeHtml(t('campaignUi.tutorial.hint'))}">${escapeHtml(t(on ? 'campaignUi.tutorial.on' : 'campaignUi.tutorial.off'))}</button>`;
  }

  #toggleTutorial() {
    if (!this.ctx || this.state !== 'ready' || !this.mission?.tutorial || this.starting || !this.#tutorialEditable()) return;
    this.tutorialOn = !this.tutorialOn;
    setTutorialOn(this.ctx.campaignId, this.ctx.entry.id, this.tutorialOn);
    if (this.coopView) this.onTutorial?.(this.tutorialOn); // [K7] the host publishes it with the mission choice
    this.render();
    this.el.querySelector('[data-cmp="tutorial"]:not(:disabled)')?.focus({ preventScroll: true });
  }

  #bodyHtml(m, mid) {
    const text = t(m.briefingKey ?? `mission.${mid}.briefing`)
      .split('\n').filter((p) => p.trim()).map((p) => `<p>${escapeHtml(p)}</p>`).join('');
    const objectives = Array.isArray(m.objectives) ? m.objectives.filter((o) => o.kind !== 'hidden' && o.start !== 'hidden') : [];
    const objHtml = OBJECTIVE_ORDER.map((kind) => {
      const list = objectives.filter((o) => o.kind === kind);
      if (!list.length) return '';
      return `<li class="cmp-obj-kind"><span class="cmp-chip" data-kind="${kind}">${t(`campaignUi.obj.${kind}`)}</span><ul>${
        list.map((o) => `<li>${escapeHtml(t(o.textKey ?? `mission.${mid}.obj.${o.id}`))}</li>`).join('')}</ul></li>`;
    }).join('');
    const characters = charactersCache ?? {};
    const dialog = this.#dialogLines(m);
    const dlgHtml = dialog.map((l) => {
      const who = l.speaker && has(`char.${l.speaker}.name`) ? t(`char.${l.speaker}.name`) : (l.speaker ?? '');
      const text = `<b>${escapeHtml(who)}</b><span>${escapeHtml(t(l.textKey ?? `dlg.${mid}.${l.id}`))}</span>`;
      // [P1] a speaker with a hand-drawn portrait gets a small one next to the line (no portrait = the line as before)
      const art = drawnPortraitUrl(l.speaker);
      const race = characters[l.speaker]?.race; // faction frame as in the in-game dialog (no race = neutral border)
      return art
        ? `<div class="cmp-line" style="display:flex;flex-direction:row;gap:10px;align-items:flex-start"><img class="${portraitFrameClass(race)}" src="${escapeHtml(art)}" alt="" draggable="false" style="flex:0 0 auto;width:${BRIEF_PORTRAIT_W}px;height:${BRIEF_PORTRAIT_H}px;${portraitFrameVars(race, BRIEF_PORTRAIT_W)}"><div style="display:flex;flex-direction:column;min-width:0">${text}</div></div>`
        : `<div class="cmp-line">${text}</div>`;
    }).join('');
    return `
      <section class="cmp-brief-text">${text}</section>
      ${objHtml ? `<section><h3>${t('campaignUi.objectives')}</h3><ul class="cmp-objectives">${objHtml}</ul></section>` : ''}
      ${dlgHtml ? `<section class="cmp-dialog"><h3>${t('campaignUi.dialog')}</h3>${dlgHtml}</section>` : ''}`;
  }

  // briefingDialog: array of lines or { lines: [] }; line = { id, speaker, textKey?, coopOnly?, soloOnly? }
  // solo: coopOnly lines are skipped (as before); [K7] co-op: soloOnly lines are skipped, coopOnly lines are shown
  #dialogLines(m) {
    const d = m.briefingDialog;
    const lines = Array.isArray(d) ? d : (Array.isArray(d?.lines) ? d.lines : []);
    return this.coopView ? lines.filter((l) => l && !l.soloOnly) : lines.filter((l) => l && !l.coopOnly);
  }

  #click(e) {
    const btn = e.target.closest('button[data-cmp]');
    if (!btn || btn.disabled) return;
    if (btn.dataset.cmp === 'back') this.onBack?.();
    else if (btn.dataset.cmp === 'ready') this.onReady?.(!this.coopView?.myReady);
    else if (btn.dataset.cmp === 'tutorial') this.#toggleTutorial(); // [UPR2b]
    else if (btn.dataset.cmp === 'start') this.#start();
  }

  #start() {
    if (this.state !== 'ready' || this.starting || !this.ctx) return;
    if (this.coopView) { // [K7] host starts the shared mission through CoopSession (the game start comes back via CoopSession.onStart)
      if (this.coopView.role !== 'host' || this.coopView.startKey != null || this.coopView.canStart === false) return;
      this.starting = true;
      this.voice.stop(); // [D3]
      this.el.querySelector('[data-cmp="start"]')?.setAttribute('disabled', '');
      let res;
      try { res = this.onCoopStart?.(); } catch (err) { console.error('[Briefing] coop start failed', err); res = Promise.reject(err); }
      Promise.resolve(res).then(undefined, (err) => {
        console.error('[Briefing] coop start failed', err);
        if (this.onCoopStart) { this.starting = false; this.render(); }   // not disposed: try again
      });
      return;
    }
    if (!this.canStart) return;
    this.starting = true;
    this.voice.stop(); // [D3]
    const { campaignId, entry, difficulty } = this.ctx;
    this.el.querySelector('[data-cmp="start"]')?.setAttribute('disabled', '');
    // [UPR2b] tutorial = start choice (saved with the match settings, replayed the same); false for a mission without one
    this.onStart?.({ campaignId, missionId: entry.id, mission: this.mission, difficulty, coop: false, tutorial: Boolean(this.mission.tutorial) && this.tutorialOn });
  }

  dispose() {
    this.el.removeEventListener('click', this.onClick);
    this.close();
    this.watcher?.disconnect(); // [D3]
    this.watcher = null;
    this.voice.dispose();
    this.onStart = null;
    this.onBack = null;
    this.onReady = null;
    this.onCoopStart = null;
    this.onTutorial = null;
  }
}
