// Steel Men – in-game campaign UI, one facade for main.js (K2b). Wires world.scenario (or FakeScenario) to the panels:
// ObjectivesPanel + MissionTimers (right column), DialogBox + hint (bottom centre, may cover the centre info panel), MissionEnd.
//   const hud = new CampaignHud({ parent, scenario, team, campaign, onNext, onRetry, onMenu, submit, onCameraLook });
//   hud.attach(world.scenario);   // (re)subscribes + initial state from snapshot() (also after a restore)
//   hud.showEnd(match.result);    // at the end of the match
//   hud.setCoachHint(textFn, { line, onSkipStep, onCancel, pulse }) / hud.pulseCoachHint();   // [UPR2b] lasting tutorial guide hint (TutorialCoach)
//   hud.dispose();
// UI only: reads the scenario (events, snapshot), the one thing it writes is the command `scnSkip` through `submit`.
import { SCENARIO, SIM } from '../../config.js';
import { t, onLanguageChange } from '../../i18n/i18n.js';
import { ObjectivesPanel } from './ObjectivesPanel.js';
import { MissionTimers } from './MissionTimers.js';
import { DialogBox } from './DialogBox.js';
import { MissionEnd } from './MissionEnd.js';
import { CoopPanel } from './CoopPanel.js'; // [K7]
import { EvacPods } from './EvacPod.js';     // [K7]
import { ObjectiveMarkers } from './ObjectiveMarkers.js'; // [C1-4]
import { ensureCoopCss } from './coopShared.js'; // [K7]
import { scnSkipCommand } from '../../game/commands/scenarioCommands.js';
import { CampaignVoice } from '../../audio/CampaignVoice.js'; // [D3] dubbing (local only, outside the simulation)
import { tester } from '../../tester/Tester.js'; // [TM1] tester mode panel on the mission end card
import { TesterEndPanel } from '../../tester/TesterUi.js';

const EVENTS = ['dialogLine', 'dialogEnd', 'objective', 'timer', 'hint', 'cameraLook', 'hero', 'skipVotes', 'missionEnd'];
const HINT_FALLBACK_S = SCENARIO?.hintDefaultSeconds ?? 6; // hint without `seconds` (same default as the engine)
const NOTICE_S = 5;                        // own notices (hero wounded / fallen)
const CHARACTERS_FILE = 'characters.json';

let charactersPromise = null;              // data/campaign/characters.json is fetched once
function fetchCharacters() {
  if (!charactersPromise) {
    const base = SCENARIO?.campaignsUrl ?? './data/campaign/';
    charactersPromise = fetch(`${base}${CHARACTERS_FILE}`).then((r) => (r.ok ? r.json() : {})).catch(() => ({}));
  }
  return charactersPromise;
}

export class CampaignHud {
  /**
   * @param {object} opts
   * @param {HTMLElement} [opts.parent=document.body]
   * @param {object|null} [opts.scenario]  world.scenario or FakeScenario (can be given later to attach())
   * @param {number|(() => number)} [opts.team=0]  local team (own skip vote, camera events for this team); a function is called every time
   * @param {{ campaignId?: string, missionId?: string, difficulty?: string, nextMissionId?: string|null }} [opts.campaign]
   *        context of the mission (campaignId / missionId are also read from snapshot()); nextMissionId = next mission of the campaign data
   * @param {(missionId: string) => void} [opts.onNext]  MissionEnd: Next mission
   * @param {() => void} [opts.onRetry]  MissionEnd: Retry
   * @param {() => void} [opts.onMenu]  MissionEnd: back to the menu
   * @param {(cmd: object) => void} [opts.submit]  commandBus.submit (default window.steelMen.commandBus.submit)
   * @param {(p: { x: number, z: number }) => void} [opts.onCameraLook]  `cameraLook` event and the marker button of an objective → camera
   * @param {object} [opts.characters]  characters.json (default: scenario.data.characters, else fetched)
   * @param {() => number} [opts.getSimTime]  simulation clock in seconds (default scenario.simTime() / world.tick ÷ SIM.tickRate)
   * @param {{ session?: object, localTeam?: number|(() => number), partnerTeam?: number|(() => number), role?: 'host'|'guest' }|null} [opts.coop]
   *        [K7] co-op mission: CoopPanel (give resources, reinforcement, partner hero), co-op notices, MissionEnd of the host / guest
   *        (`session` = the CoopSession of the game: requestNext / requestRetry / leave; without it the plain onNext / onRetry / onMenu are used)
   * @param {object|null} [opts.scene]  [K7] three.js scene for the evacuation pod (hero wounded); without it no pod is drawn.
   *        [C1-4] also the scene of the objective pins in the world
   * @param {{ setMarkers(list: object[]): void }|null} [opts.minimap]  [C1-4] Minimap: objective marks (needs update(dt) every frame)
   * @param {object|null} [opts.world]  [C1-4] world (fog, heightAt) for the objective markers; default scenario.world
   */
  constructor({ parent = document.body, scenario = null, coop = null, scene = null, minimap = null, world = null, team = coop?.localTeam ?? 0, campaign = {}, onNext = null,
    onRetry = null, onMenu = null, submit = null, onCameraLook = null, characters = null, getSimTime = null } = {}) {
    this.team = team;
    this.coop = coop;
    this.campaign = { ...campaign };
    this.submit = submit;
    this.onCameraLook = onCameraLook;
    this.getSimTime = getSimTime;
    this.scenario = null;
    this.characters = characters ?? {};
    this.charactersGiven = !!characters;
    this.heroes = new Map();                 // slot → { slot, team, state, character }
    this.outcome = null;                     // { outcome, reason } once the scenario ended
    this.hintTimer = 0;
    this.voice = new CampaignVoice(); // [D3]
    this.wasPaused = false;           // [D3] world.paused seen last frame (pause stops the dubbing)
    this.disposed = false;
    this.handlers = new Map(EVENTS.map((type) => [type, (p) => this.#on(type, p)]));

    // two layers: the right column lies UNDER #hud-root (its pop-ups such as the help stay above it), dialog / hint / end above it
    this.sideRoot = document.createElement('div');
    this.sideRoot.className = 'chud-root chud-under';
    parent.appendChild(this.sideRoot);
    this.root = document.createElement('div');
    this.root.className = 'chud-root';
    parent.appendChild(this.root);
    this.side = document.createElement('div');
    this.side.className = 'chud-side';
    this.sideRoot.appendChild(this.side);
    this.bottom = document.createElement('div');
    this.bottom.className = 'chud-bottom';
    this.root.appendChild(this.bottom);
    this.hintEl = document.createElement('div');
    this.hintEl.className = 'chud-hint';
    this.hintEl.hidden = true;
    this.hintEl.setAttribute('role', 'status');
    this.bottom.appendChild(this.hintEl);
    this.#buildCoach(); // [UPR2b] tutorial guide hint (look of the hint, above the bottom HUD)

    this.timers = new MissionTimers({ parent: this.side, now: () => this.#now() });
    if (coop) { // [K7] panel between the timers and the objectives
      ensureCoopCss();
      this.coopPanel = new CoopPanel({
        parent: this.side, localTeam: () => this.#team(), partnerTeam: coop.partnerTeam ?? null,
        partnerName: () => coop.session?.state?.partner?.name ?? '',
        submit: (cmd) => this.#submit(cmd), characters: () => this.characters,
      });
    }
    this.pods = scene ? new EvacPods({ scene, heightAt: (x, z) => this.scenario?.world?.heightAt?.(x, z) ?? 0 }) : null; // [K7]
    this.objectives = new ObjectivesPanel({ parent: this.side, onFocus: (m) => this.onCameraLook?.(m) });
    // [C1-4] objective pins in the world + marks on the minimap (only with a scene / minimap; ticked by update(dt))
    this.markers = scene || minimap ? new ObjectiveMarkers({ scene, world: world ?? scenario?.world ?? null, minimap }) : null;
    this.dialog = new DialogBox({ parent: this.bottom, characters: this.characters, onSkip: () => this.#skip() });
    this.dialog.setTeam(this.#team());
    // [K7] co-op: the host's Next / Retry go through the session (page reload on both sides), everybody's Menu leaves it
    const sess = coop?.session ?? null;
    const host = (coop?.role ?? sess?.role ?? 'host') === 'host';
    this.end = new MissionEnd({
      parent: this.root, coop: coop ? { isHost: host } : null,
      // requestNext / requestRetry return false on failure (no exception): throw so MissionEnd unlocks its buttons
      onNext: sess && host ? (id) => { if (sess.requestNext(id) === false) throw new Error('coop next failed'); } : onNext,
      onRetry: sess && host ? () => { if (sess.requestRetry() === false) throw new Error('coop retry failed'); } : onRetry,
      onMenu: sess ? () => { try { sess.leave(); } catch (err) { console.error('[CampaignHud] leave failed', err); } return onMenu?.(); } : onMenu,
    });
    this.unsubLang = onLanguageChange(() => this.#refresh());
    if (scenario) this.attach(scenario);
  }

  /** (Re)subscribes to a scenario and applies its current state (snapshot): objectives, timers, running dialog, heroes, outcome */
  attach(scenario) {
    this.detach();
    this.scenario = scenario ?? null;
    this.outcome = null;
    this.end.hide();
    if (!scenario) return;
    for (const [type, fn] of this.handlers) scenario.on(type, fn);
    this.dialog.setTeam(this.#team());
    this.#loadCharacters(scenario);
    this.coopPanel?.attach(scenario); // [K7] hidden until scenario.coopStatus exists
    let snap = null;
    try { snap = scenario.snapshot(); } catch (err) { console.error('[CampaignHud] snapshot failed', err); }
    if (!snap) return;
    this.campaign.campaignId ??= snap.campaignId;
    this.campaign.missionId ??= snap.missionId;
    this.voice.load(this.campaign.campaignId, this.campaign.missionId); // [D3] decode this mission's dubbing
    this.objectives.setAll(snap.objectives);
    this.markers?.setAll(snap.objectives);
    this.timers.setAll(snap.timers);
    this.heroes.clear();
    for (const h of snap.heroes ?? []) this.heroes.set(h.slot, h);
    this.coopPanel?.setHeroes(this.heroes);
    if (snap.dialog) this.dialog.show(snap.dialog); else this.dialog.hide();
    if (snap.skipVotes) this.dialog.setVotes(snap.skipVotes); // [K7] vote count after a restore ({ teams, needed })
    this.outcome = snap.outcome ?? null;
  }

  /** [C1-4] Every frame (render loop): fog check + animation of the objective markers. Without scene / minimap it does nothing. */
  update(dt) {
    this.markers?.tick(dt);
    const paused = this.scenario?.world?.paused === true; // [D3] a paused game does not talk on
    if (paused && !this.wasPaused) this.voice.stop();
    this.wasPaused = paused;
  }

  /**
   * [UPR2b] Lasting hint of the tutorial guide (TutorialCoach): look of the scenario hint, placed ABOVE the bottom HUD (never
   * covers the info panel), stays until replaced or null; hidden by the mission end. Functions are re-run on a language change.
   * @param {(() => string)|null} text  instruction text ('' = only the line), null hides the guide hint
   * @param {{ line?: (() => string|null)|null, onSkipStep?: (() => void)|null, onCancel?: (() => void)|null, pulse?: boolean }} [opts]
   *        line = subtitle of the guide line playing (null = none); onSkipStep / onCancel = show the "Skip step" / "Cancel tutorial"
   *        buttons; pulse = fade in again
   */
  setCoachHint(text, { line = null, onSkipStep = null, onCancel = null, pulse = false } = {}) {
    if (this.disposed) return;
    const wasOff = !this.coachFn;
    this.coachFn = typeof text === 'function' ? text : null;
    this.coachLineFn = this.coachFn ? line : null;
    this.coachSkipStep = this.coachFn ? onSkipStep : null;
    this.coachCancel = this.coachFn ? onCancel : null;
    this.#paintCoach();
    if (this.coachFn && (pulse || wasOff)) this.pulseCoachHint();
  }

  /** [UPR2b] Fades the guide hint in again (the guide's idle reminder) */
  pulseCoachHint() {
    if (this.disposed || this.coachEl.hidden) return;
    this.coachEl.classList.remove('show');
    void this.coachEl.offsetWidth;           // restart the fade-in (event time only)
    this.coachEl.classList.add('show');
  }

  /** Unsubscribes from the scenario (the panels keep their last state until the next attach) */
  detach() {
    this.voice?.stop(); // [D3]
    if (this.scenario)for (const [type, fn] of this.handlers) this.scenario.off(type, fn);
    this.scenario = null;
    this.coopPanel?.detach(); // [K7]
  }

  /**
   * End of the mission. `result` = Match result (`result.scenario = { outcome, reason }`) or directly `{ outcome, reason }`;
   * optional `bonus` (ids of the bonus objectives done; default from the panel). Writes the progress (CampaignProgress.record)
   * on victory. Calling it again while the screen is open does nothing.
   * @returns {{ recorded: boolean, unlockedNext: string|null }|null}
   */
  showEnd(result = {}) {
    if (this.disposed || this.end.visible) return null;
    const sc = result.scenario ?? result;
    const outcome = sc.outcome ?? this.outcome?.outcome ?? 'defeat';
    const reason = sc.reason ?? this.outcome?.reason ?? outcome;
    this.dialog.hide();
    this.voice.stop(); // [D3]
    this.coachFn = null; // [UPR2b] the guide is over with the mission
    this.#paintCoach();
    this.#hideHint();
    const recorded = this.end.show({
      outcome, reason, campaignId: this.campaign.campaignId, missionId: this.campaign.missionId, difficulty: this.campaign.difficulty,
      bonus: result.bonus ?? this.objectives.doneBonus(), objectives: this.objectives.list(), nextMissionId: this.campaign.nextMissionId ?? null,
    });
    this.#mountTesterPanel();
    return recorded;
  }

  /** [TM1] Tester mode: rating, note and download inside the mission end card, above its buttons (nothing without a recorded game) */
  #mountTesterPanel() {
    this.testerPanel?.dispose();
    this.testerPanel = null;
    const actions = this.end.el?.querySelector('.chud-end-actions');
    if (!tester.session || !actions) return;
    this.testerPanel = new TesterEndPanel(tester);
    this.testerPanel.mount(actions.parentNode, actions);
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.detach();
    this.unsubLang?.();
    this.coachActionsEl.removeEventListener('click', this.onCoachClick); // [UPR2b]
    this.coachFn = this.coachLineFn = this.coachSkipStep = this.coachCancel = this.onCoachClick = null;
    this.#hideHint();
    this.coachWrap.remove(); // [UPR2b]
    this.voice.dispose(); // [D3]
    this.dialog.dispose();
    this.objectives.dispose();
    this.timers.dispose();
    this.coopPanel?.dispose(); // [K7]
    this.pods?.dispose();      // [K7]
    this.markers?.dispose();   // [C1-4]
    this.testerPanel?.dispose(); // [TM1]
    this.testerPanel = null;
    this.end.dispose();
    this.root.remove();
    this.sideRoot.remove();
    this.heroes.clear();
    this.submit = this.onCameraLook = this.getSimTime = this.coop = null;
  }

  // ---------- internals ----------
  #team() { return typeof this.team === 'function' ? this.team() : this.team; }

  #submit(cmd) {
    const submit = this.submit ?? window.steelMen?.commandBus?.submit?.bind(window.steelMen.commandBus);
    submit?.(cmd);
  }

  #now() {
    if (this.getSimTime) return this.getSimTime();
    const sc = this.scenario;
    if (typeof sc?.simTime === 'function') return sc.simTime();
    const tick = sc?.world?.tick;
    if (Number.isFinite(tick)) return tick / SIM.tickRate;
    return performance.now() / 1000;
  }

  #skip() {
    this.#submit(scnSkipCommand(this.#team()));
  }

  #loadCharacters(scenario) {
    if (this.charactersGiven) return;
    const own = scenario?.data?.characters;
    if (own && Object.keys(own).length) { this.#setCharacters(own); return; }
    fetchCharacters().then((c) => { if (!this.disposed && !this.charactersGiven) this.#setCharacters(c); });
  }

  #setCharacters(c) {
    this.characters = c ?? {};
    this.dialog.characters = this.characters;
    this.dialog.refresh();
  }

  #on(type, p) {
    switch (type) {
      case 'dialogLine': this.dialog.show(p); this.voice.playLine(p); break; // [D3]
      case 'dialogEnd': this.dialog.hide(); this.voice.stop(); break;       // [D3]
      case 'objective': this.objectives.update(p); this.markers?.update(p); break;
      case 'timer': this.timers.update(p); break;
      case 'hint': this.#showText(() => t(p.textKey), p.seconds); break;
      case 'skipVotes': this.dialog.setVotes(p); break;
      case 'cameraLook':
        if (p.teams && !p.teams.includes(this.#team())) break;
        this.onCameraLook?.({ x: p.x, z: p.z });
        break;
      case 'hero': this.#hero(p); break;
      case 'missionEnd':
        this.outcome = { outcome: p.outcome, reason: p.reason };
        this.dialog.hide();
        this.voice.stop(); // [D3]
        this.coachFn = null; // [UPR2b] the guide hint goes with the mission
        this.#paintCoach();
        this.#hideHint();
        break;
      default: break;
    }
  }

  #hero(p) {
    const prev = this.heroes.get(p.slot);
    this.heroes.set(p.slot, { ...prev, ...p });
    this.coopPanel?.setHeroes(this.heroes);
    if (p.state !== 'wounded' && p.state !== 'dead') return;
    // [K7] co-op: a wounded hero is evacuated by a drop pod (visual) – x, z come with the event
    if (p.state === 'wounded' && this.coop) this.pods?.spawn(p.x, p.z);
    const id = this.heroes.get(p.slot)?.character ?? p.slot;
    const key = p.state === 'wounded' ? (this.coop ? 'campaignUi.heroEvac' : 'campaignUi.heroWounded') : 'campaignUi.heroDead';
    this.#showText(() => {
      const ch = this.characters[id];
      const name = ch?.nameKey && t(ch.nameKey) !== ch.nameKey ? t(ch.nameKey) : id;
      return t(key, { name });
    }, NOTICE_S);
  }

  /** hint / notice line above the dialog; replaces the previous one. `text` = function returning the translated text (re-run on a language change) */
  #showText(text, seconds) {
    this.hintFn = text;
    this.hintEl.textContent = text();
    this.hintEl.hidden = false;
        this.hintEl.classList.remove('show');
    void this.hintEl.offsetWidth;            // restart the fade-in (event time only)
    this.hintEl.classList.add('show');
    clearTimeout(this.hintTimer);
    this.hintTimer = setTimeout(() => this.#hideHint(), (seconds > 0 ? seconds : HINT_FALLBACK_S) * 1000);
  }

  #hideHint() {
    clearTimeout(this.hintTimer);
    this.hintTimer = 0;
    this.hintEl.hidden = true;
    this.hintEl.textContent = '';
    this.hintFn = null;
  }

  /**
   * [UPR2b] Guide hint: subtitle line, instruction, buttons "Skip step" / "Cancel tutorial". Own centred strip ABOVE the bottom HUD:
   * its bottom edge = --chud-bottom-reserve (top of the bottom frame blocks and of the tallest centre info panel, 24 + 320 base px)
   * + a gap, all in --chud-u (= --hud-u, so HUD scaling / compact modes follow). Layout inline: campaign-hud.css is not touched.
   */
  #buildCoach() {
    this.coachFn = this.coachLineFn = this.coachSkipStep = this.coachCancel = null;
    this.coachWrap = document.createElement('div');
    this.coachWrap.className = 'chud-coach-wrap';
    this.coachWrap.style.cssText = 'position: absolute; left: 0; width: 100%; bottom: calc(var(--chud-bottom-reserve) + 8 * var(--chud-u));'
      + ' display: flex; justify-content: center; box-sizing: border-box; padding: 0 calc(80 * var(--chud-u)); pointer-events: none;';
    this.coachEl = document.createElement('div');
    this.coachEl.className = 'chud-hint chud-coach';
    this.coachEl.hidden = true;
    this.coachEl.setAttribute('role', 'status');
    this.coachLineEl = document.createElement('div');
    this.coachLineEl.className = 'chud-coach-line';
    this.coachLineEl.style.cssText = 'font-weight: 400; font-style: italic; opacity: 0.85; margin-bottom: 4px;';
    this.coachTextEl = document.createElement('div');
    this.coachTextEl.className = 'chud-coach-text';
    this.coachActionsEl = document.createElement('div');
    this.coachActionsEl.className = 'chud-coach-actions';
    this.coachActionsEl.style.cssText = 'display: flex; justify-content: center; gap: 10px; margin-top: 6px;';
    const btnCss = 'pointer-events: auto; cursor: pointer; padding: 1px 10px; font: inherit; font-size: 0.8em; font-weight: 400;'
      + ' color: inherit; background: transparent; border: 1px solid var(--chud-neon);';
    this.coachSkipStepEl = document.createElement('button');
    this.coachSkipStepEl.type = 'button';
    this.coachSkipStepEl.className = 'chud-coach-skipstep';
    this.coachSkipStepEl.dataset.act = 'step';
    this.coachSkipStepEl.style.cssText = btnCss;
    this.coachCancelEl = document.createElement('button');
    this.coachCancelEl.type = 'button';
    this.coachCancelEl.className = 'chud-coach-cancel';
    this.coachCancelEl.dataset.act = 'cancel';
    this.coachCancelEl.style.cssText = btnCss;
    this.coachActionsEl.append(this.coachSkipStepEl, this.coachCancelEl);
    this.coachActionsEl.addEventListener('click', this.onCoachClick = (e) => {
      const act = e.target.closest?.('button')?.dataset.act;
      if (!act) return;
      e.stopPropagation();
      if (act === 'step') this.coachSkipStep?.(); else this.coachCancel?.();
    });
    this.coachEl.append(this.coachLineEl, this.coachTextEl, this.coachActionsEl);
    this.coachWrap.appendChild(this.coachEl);
    this.root.appendChild(this.coachWrap);
  }

  /** [UPR2b] Repaints the guide hint (own place, so a timed hint does not hide it); hidden by the mission end */
  #paintCoach() {
    if (!this.coachEl) return;
    const show = !!this.coachFn && !this.end?.visible && !this.disposed;
    this.coachEl.hidden = !show;
    if (!show) return;
    const line = this.coachLineFn?.() ?? null;
    this.coachLineEl.textContent = line ?? '';
    this.coachLineEl.hidden = !line;
    const text = this.coachFn() ?? '';
    this.coachTextEl.textContent = text;
    this.coachTextEl.hidden = !text;
    this.coachSkipStepEl.hidden = !this.coachSkipStep;
    this.coachSkipStepEl.textContent = t('tutorial.skipStep');
    this.coachSkipStepEl.title = t('tutorial.skipStep.title');
    this.coachCancelEl.hidden = !this.coachCancel;
    this.coachCancelEl.textContent = t('tutorial.cancel');
    this.coachCancelEl.title = t('tutorial.cancel.title');
    this.coachActionsEl.hidden = !this.coachSkipStep && !this.coachCancel;
  }

  #refresh() {
    this.#paintCoach(); // [UPR2b]
    if (this.hintFn && !this.hintEl.hidden) this.hintEl.textContent = this.hintFn();
    this.objectives.refresh();
    this.timers.refresh();
    this.dialog.refresh();
    this.coopPanel?.refresh(); // [K7]
    this.end.refresh();
  }
}
