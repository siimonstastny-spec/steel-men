// Steel Men – in-game cutscene presentation (K5): letterbox bars, subtitles, smooth camera moves, skip button + key, skip votes.
// Reads `world.scenario` events `cinematic { on, id, steps, seconds, skippable?, letterbox?, skipped? }`,
// `cinematicStep { id, index, x, z, zoom, titleKey, seconds, speaker? }`, `skipVotes { teams, needed }`.
// The simulation runs on (lockstep); the cutscene only drives the camera and the UI. While it runs:
//   - the HUD is hidden (class `k5-cine` on <html>, rules in campaign.css `/* [K5] */`),
//   - the player's camera commands are blocked: OrbitControls are disabled, held keys are cleared and the camera is set
//     ABSOLUTELY every frame (so edge scroll / right-drag / minimap jumps never show) – call update() after
//     edgeScroll.update() and before controls.update(),
//   - skip = command `scnSkip { team }` (key = KEYBINDINGS.skipDialog like the dialog box).
// After the end the camera glides back to where the player left it, then control returns.
// [M05] Local mode (mission intro before the simulation starts, MissionIntro.js): playLocal() runs the same presentation on
// the visual clock with no scenario events and no commands (skip ends it on this client only); holdLocal(text) keeps the
// last shot with a waiting line (co-op: the others are still watching); endLocal() returns the camera.
import * as THREE from 'three';
import { t, onLanguageChange } from '../../i18n/i18n.js';
import { KEYBINDINGS } from '../../config.js';
import { clampToMap } from '../../core/CameraBounds.js';
import { scnSkipCommand } from '../../game/commands/scenarioCommands.js';
import { uiConst, smooth01 } from './k5/shared.js';

const DEFAULT_SKIP_KEYS = ['Space'];                       // KEYBINDINGS.skipDialog (existing binding of the dialog skip)
const MOVE_FRACTION = uiConst('cineMoveFraction', 0.7);    // camera move takes this share of the step length …
const MOVE_MIN_S = uiConst('cineMoveMin', 0.6);            // … at least / at most (seconds)
const MOVE_MAX_S = uiConst('cineMoveMax', 4);
const RETURN_S = uiConst('cineReturnSeconds', 1.2);        // glide back to the player's view
const DEFAULT_STEP_S = uiConst('cineDefaultStepSeconds', 4);
const BARS_MS = uiConst('cineBarsMs', 700);                // = letterbox CSS transition (campaign.css)

const keyLabel = (code) => String(code ?? '').replace(/^(Key|Digit)/, '').replace(/^Numpad(\d)$/, 'Num $1');
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const isTyping = (el) => !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));

const IDLE = 0;
const RUN = 1;
const RETURN = 2;

export class Cinematic {
  /**
   * @param {{ parent?: HTMLElement, camera: THREE.PerspectiveCamera, cameraCtl?: { controls?: object, keys?: { down?: Set }, edgeScroll?: object },
   *   commandBus?: { submit: (cmd: object) => void }, localTeam?: number|(() => number) }} opts
   *   cameraCtl: `controls` (OrbitControls, also window.steelMen.controls) and `keys` (CameraKeys) of main.js
   */
  constructor({ parent = document.body, camera, cameraCtl = {}, commandBus = null, localTeam = 0 }) {
    this.camera = camera;
    this.controls = cameraCtl.controls ?? window.steelMen?.controls ?? null;
    this.keys = cameraCtl.keys ?? null;
    this.commandBus = commandBus;
    this.localTeam = localTeam;
    this.sc = null;
    this.state = IDLE;
    this.skippable = true;
    this.votes = null;               // { teams, needed }
    this.subFn = null;               // () => { who, text } re-run on a language change
    this.prevEnabled = true;
    this.hideTimer = 0;
    this.disposed = false;
    // camera state: the player's view (saved at start) and the moving look-at point
    this.saved = new THREE.Vector3();        // controls.target at start
    this.dir = new THREE.Vector3();          // unit vector target → camera at start
    this.savedDist = 1;
    this.fromX = 0; this.fromZ = 0; this.fromD = 1;
    this.toX = 0; this.toZ = 0; this.toD = 1;
    this.curX = 0; this.curZ = 0; this.curD = 1;
    this.t = 0;
    this.dur = 1;
    this.characters = {};
    this.local = null;               // [M05] { steps, index, left, onStep, resolve, done } while playLocal() runs

    this.el = document.createElement('div');
    this.el.className = 'k5-root k5-cine';
    this.el.hidden = true;
    this.el.setAttribute('aria-label', t('k5.cine.aria'));
    this.el.innerHTML = '<div class="k5-bar k5-bar-top"></div><div class="k5-bar k5-bar-bottom">'
      + '<p class="k5-sub" aria-live="polite"><b class="k5-sub-who"></b><span class="k5-sub-text"></span></p>'
      + '<button type="button" class="k5-skip"></button></div>';
    parent.appendChild(this.el);
    this.subEl = this.el.querySelector('.k5-sub');
    this.whoEl = this.el.querySelector('.k5-sub-who');
    this.textEl = this.el.querySelector('.k5-sub-text');
    this.skipEl = this.el.querySelector('.k5-skip');
    this._onSkipClick = () => this.#requestSkip();
    this.skipEl.addEventListener('click', this._onSkipClick);
    this._onKey = (e) => this.#key(e);
    this._onCine = (p) => this.#onCinematic(p);
    this._onStep = (p) => this.#onStep(p);
    this._onVotes = (p) => this.#onVotes(p);
    this.unsubLang = onLanguageChange(() => this.#retranslate());
  }

  get active() { return this.state === RUN; }

  /** (Re)subscribes; a scenario that already runs a cutscene (restore) is picked up from `k5cine.snapshot()` when it offers one */
  attach(scenario) {
    this.detach();
    this.sc = scenario ?? null;
    this.characters = scenario?.data?.characters ?? this.characters;
    if (!scenario?.k5cine && !scenario?.k5) return;
    scenario.on('cinematic', this._onCine);
    scenario.on('cinematicStep', this._onStep);
    scenario.on('skipVotes', this._onVotes);
    let snap = null;
    try { snap = scenario.k5cine?.snapshot?.(); } catch (err) { console.error('[Cinematic] snapshot failed', err); }
    // k5cine.snapshot() = null or the running cutscene { id, index, skippable, letterbox, x, z, zoom, titleKey, speaker, stepSecondsLeft, votes, needed }
    if (snap && this.state === IDLE) {
      this.#onCinematic({ on: true, skippable: snap.skippable, letterbox: snap.letterbox, id: snap.id });
      this.#onStep({ ...snap, seconds: snap.stepSecondsLeft });
      if (Array.isArray(snap.votes) && snap.needed > 1) this._onVotes({ teams: snap.votes, needed: snap.needed });
    }
  }

  detach() {
    if (this.sc) {
      this.sc.off('cinematic', this._onCine);
      this.sc.off('cinematicStep', this._onStep);
      this.sc.off('skipVotes', this._onVotes);
    }
    this.sc = null;
  }

  /** Per frame (after edgeScroll.update, before controls.update): moves the camera while a cutscene runs / returns */
  update(dt) {
    if (this.state === IDLE || this.disposed) return;
    const ctl = this.controls;
    if (!ctl) return;
    this.keys?.down?.clear?.();                 // no held WASD moves the camera under the cutscene
    const lc = this.local;
    if (lc && !lc.done && this.state === RUN) {  // [M05] local timeline on the visual clock
      lc.left -= dt;
      if (lc.left <= 0) {
        if (lc.index + 1 < lc.steps.length) this.#localStep(lc.index + 1);
        else this.#localDone('done');
      }
    }
    this.t += dt;
    const e = smooth01(this.t / this.dur);
    this.curX = this.fromX + (this.toX - this.fromX) * e;
    this.curZ = this.fromZ + (this.toZ - this.fromZ) * e;
    this.curD = this.fromD + (this.toD - this.fromD) * e;
    ctl.target.set(this.curX, this.saved.y, this.curZ);
    this.camera.position.set(this.curX + this.dir.x * this.curD, this.saved.y + this.dir.y * this.curD, this.curZ + this.dir.z * this.curD);
    clampToMap(this.camera, ctl);
    if (this.state === RETURN && this.t >= this.dur) this.#finishReturn();
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.detach();
    this.unsubLang?.();
    clearTimeout(this.hideTimer);
    window.removeEventListener('keydown', this._onKey, true);
    this.skipEl.removeEventListener('click', this._onSkipClick);
    document.documentElement.classList.remove('k5-cine');
    if (this.controls && this.state !== IDLE) this.controls.enabled = this.prevEnabled;
    this.state = IDLE;
    this.el.remove();
    this.commandBus = this.camera = this.controls = this.keys = null;
  }

  // ---------- [M05] local playback (mission intro, no simulation) ----------
  /**
   * Plays steps [{ x, z, zoom, seconds, titleKey, speaker, demo }] (points already resolved) on this client only.
   * onStep(step | null) is told every step (null at the end). Resolves 'done' or 'skipped'; the shot stays until endLocal().
   * @returns {Promise<'done'|'skipped'>}
   */
  playLocal({ steps, skippable = true, letterbox = true, onStep = null }) {
    if (this.state === RUN || !steps?.length || !this.controls) return Promise.resolve('done');
    return new Promise((resolve) => {
      this.local = { steps, index: 0, left: 0, onStep, resolve, done: false };
      this.#start({ on: true, skippable, letterbox });
      this.#localStep(0);
    });
  }

  /** Keeps the last shot with a waiting line (no skip button) until endLocal() */
  holdLocal(text) {
    const lc = this.local;
    if (!lc || this.state !== RUN) return;
    this.skippable = false;
    this.#paintSkip();
    if (lc.holding) { this.subFn = () => ({ who: '', text }); this.#paintSub(); return; } // progress update: no new fade-in
    lc.holding = true;
    this.#setSub(() => ({ who: '', text }));
  }

  /** Ends the local playback: camera back to the player's view, HUD back */
  endLocal() {
    if (!this.local) return;
    this.#localDone('skipped');
    this.local = null;
    this.#end();
  }

  #localStep(i) {
    const lc = this.local;
    const s = lc.steps[i];
    lc.index = i;
    lc.left = s.seconds > 0 ? s.seconds : DEFAULT_STEP_S;
    this.#onStep(s);
    try { lc.onStep?.(s); } catch (err) { console.error('[Cinematic] intro step', err); }
  }

  #localDone(result) {
    const lc = this.local;
    if (!lc || lc.done) return;
    lc.done = true;
    this.skippable = false;           // a second Space press is no longer swallowed
    this.#paintSkip();
    try { lc.onStep?.(null); } catch (err) { console.error('[Cinematic] intro end', err); }
    lc.resolve(result);
  }

  // ---------- events ----------
  #onCinematic(p) {
    if (!p) return;
    if (p.on) this.#start(p); else this.#end();
  }

  #start(p) {
    clearTimeout(this.hideTimer);
    if (this.state === RUN) return;
    const ctl = this.controls;
    if (!ctl) return;
    if (this.state === IDLE) {          // (a returning camera keeps the player's view saved before)
      this.saved.copy(ctl.target);
      this.dir.copy(this.camera.position).sub(ctl.target);
      this.savedDist = Math.max(1, this.dir.length());
      this.dir.multiplyScalar(1 / this.savedDist);
      this.prevEnabled = ctl.enabled;
      this.curX = this.saved.x; this.curZ = this.saved.z; this.curD = this.savedDist;
    }
    ctl.enabled = false;
    this.state = RUN;
    this.skippable = p.skippable !== false;
    this.votes = null;
    this.fromX = this.toX = this.curX; this.fromZ = this.toZ = this.curZ; this.fromD = this.toD = this.curD;
    this.t = 0; this.dur = 1;
    this.el.hidden = false;
    this.el.classList.toggle('no-bars', p.letterbox === false);
    void this.el.offsetWidth;           // reflow so the bars slide in (event time only)
    this.el.classList.add('on');
    document.documentElement.classList.add('k5-cine');
    this.#clearSub();
    this.#paintSkip();
    window.addEventListener('keydown', this._onKey, true); // capture: the key never reaches the dialog box (no double scnSkip)
  }

  /** `skipVotes`: during a cutscene a new dialog line resets the dialog's votes (`teams: []`) – that must not wipe the cutscene's votes */
  #onVotes(p) {
    if (this.state !== RUN || !p) return;
    if (!p.teams?.length && this.votes?.teams?.length) return;   // keep real votes, only a vote-less reset is ignored
    this.votes = p;
    this.#paintSkip();
  }

  #onStep(p) {
    if (this.state !== RUN || !p) return;
    this.fromX = this.curX; this.fromZ = this.curZ; this.fromD = this.curD;
    if (Number.isFinite(p.x)) this.toX = p.x;
    if (Number.isFinite(p.z)) this.toZ = p.z;
    const zoom = p.zoom > 0 ? p.zoom : 1;     // zoom 2 = twice as close (camera distance of the player's view ÷ zoom)
    const ctl = this.controls;
    this.toD = Math.min(ctl.maxDistance ?? Infinity, Math.max(ctl.minDistance ?? 0, this.savedDist / zoom));
    const stepS = p.seconds > 0 ? p.seconds : DEFAULT_STEP_S;
    this.dur = Math.min(MOVE_MAX_S, Math.max(MOVE_MIN_S, stepS * MOVE_FRACTION));
    this.t = 0;
    const speaker = p.speaker ?? null;
    const titleKey = p.titleKey ?? null;
    if (titleKey) this.#setSub(() => ({ who: this.#speakerName(speaker), text: t(titleKey) }));
    else this.#clearSub();
  }

  #end() {
    if (this.state !== RUN) return;
    this.state = RETURN;
    window.removeEventListener('keydown', this._onKey, true);
    document.documentElement.classList.remove('k5-cine');   // HUD comes back at once
    this.el.classList.remove('on');
    this.#clearSub();
    this.fromX = this.curX; this.fromZ = this.curZ; this.fromD = this.curD;
    this.toX = this.saved.x; this.toZ = this.saved.z; this.toD = this.savedDist;
    this.t = 0; this.dur = RETURN_S;
    this.hideTimer = setTimeout(() => { if (!this.disposed) this.el.hidden = true; }, BARS_MS);
  }

  #finishReturn() {
    this.state = IDLE;
    if (this.controls) this.controls.enabled = this.prevEnabled;
  }

  // ---------- subtitles / skip ----------
  #speakerName(id) {
    if (!id) return '';
    const ch = this.characters?.[id];
    const name = ch?.nameKey ? t(ch.nameKey) : '';
    return name && name !== ch.nameKey ? name : '';
  }

  #setSub(fn) {
    this.subFn = fn;
    this.#paintSub();
    this.subEl.classList.remove('show');
    void this.subEl.offsetWidth;        // restart the fade-in (event time only)
    this.subEl.classList.add('show');
  }

  #paintSub() {
    const s = this.subFn?.();
    this.whoEl.textContent = s?.who ?? '';
    this.textEl.textContent = s?.text ?? '';
    this.subEl.hidden = !s;
  }

  #clearSub() {
    this.subFn = null;
    this.subEl.classList.remove('show');
    this.whoEl.textContent = this.textEl.textContent = '';
    this.subEl.hidden = true;
  }

  #team() { return typeof this.localTeam === 'function' ? this.localTeam() : this.localTeam; }
  #skipKeys() { return KEYBINDINGS.skipDialog ?? DEFAULT_SKIP_KEYS; }

  #paintSkip() {
    this.skipEl.hidden = !this.skippable;
    if (!this.skippable) return;
    const needed = this.votes?.needed ?? 1;
    const count = this.votes?.teams?.length ?? 0;
    const team = this.#team();
    const mine = needed > 1 && team != null && !!this.votes?.teams?.includes(team);
    const keys = this.#skipKeys();
    const kbd = keys.length && !mine ? ` <kbd>${esc(keyLabel(keys[0]))}</kbd>` : '';
    this.skipEl.disabled = mine;
    const label = esc(mine ? t('campaignUi.skipWaiting') : t('campaignUi.skip'));
    this.skipEl.innerHTML = `${label}${needed > 1 ? ` <span class="k5-skip-votes">${count}/${needed}</span>` : ''}${kbd}`;
    this.skipEl.title = needed > 1 ? t('campaignUi.skipVotesHint') : t('campaignUi.skip');
  }

  #requestSkip() {
    if (this.state !== RUN || !this.skippable || this.skipEl.disabled) return;
    if (this.local) { this.#localDone('skipped'); return; } // [M05] local intro: this client only, no command
    this.commandBus?.submit(scnSkipCommand(this.#team()));
  }

  #key(e) {
    if (!this.skippable) return;      // a non-skippable cutscene leaves the key to the dialog box
    if (e.repeat || e.ctrlKey || e.altKey || e.metaKey || isTyping(e.target)) return;
    if (!this.#skipKeys().includes(e.code)) return;
    if (e.target?.closest?.('button, a, summary')) return; // Space on a focused button already clicks it
    e.preventDefault();
    e.stopImmediatePropagation();   // DialogBox (bubble phase on window) must not send a second scnSkip for the same key press
    this.#requestSkip();
  }

  #retranslate() {
    this.el.setAttribute('aria-label', t('k5.cine.aria'));
    if (this.subFn) this.#paintSub();
    if (this.state === RUN) this.#paintSkip();
  }
}
