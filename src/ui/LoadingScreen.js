// Steel Men – loading screen shown from the Start press until the match is ready (docs/notes/w6-loading.md).
// Text only for now; the background picture is set by LOADING.backgroundImage (CSS variable --loading-bg).
//   const loading = new LoadingScreen();
//   loading.show();                       // sync: overlay is in the DOM; `loading.painted` = Promise after the first paint
//   loading.begin(5); loading.step('map'); // "step 2/5: map", bar = steps done / steps
//   loading.setStatus(text); loading.hide();
// [LOADING] campaign look (docs/notes/loading-campaign.md, data/loading/README.md):
//   loading.setCampaign({ race, primary, accent, neon, emblem: { path, color } }); // heading + logo, character, faction spinner
//   await loading.waitForContinue();       // spinner → check mark, Continue button / KEYBINDINGS.loadingContinue
// [LOADING-MP] multiplayer / co-op (docs/notes/loading-mp-continue.md):
//   loading.setPlayers([{ name, state, self, color }]); // state 'loading' | 'ready' | 'continued' | 'left'; null clears
//   await loading.waitForContinue({ autoMs });          // resolves by itself after autoMs (countdown on the button)
import * as THREE from 'three';
import { t } from '../i18n/i18n.js';
import { KEYBINDINGS, LOADING } from '../config.js';
import { pickLoadingContent, spinnerKindOf, spinnerSvg } from './LoadingContent.js';

/** [LOADING] true while a loading screen covers the game (game keys / edge scrolling are ignored meanwhile) */
const openScreens = new Set(); // shown and not yet hiding (no DOM query per key / frame)
export const isLoadingScreenOpen = () => openScreens.size > 0;

/** [LOADING] Repeats of the key that answered Continue are eaten until it is released */
function swallowUntilKeyUp(code) {
  const eat = (e) => { if (e.code === code) { e.preventDefault(); e.stopImmediatePropagation(); } };
  const up = (e) => {
    if (e.code !== code) return;
    window.removeEventListener('keydown', eat, true);
    window.removeEventListener('keyup', up, true);
    window.removeEventListener('blur', onBlur);
  };
  const onBlur = () => up({ code }); // released outside the window
  window.addEventListener('keydown', eat, true);
  window.addEventListener('keyup', up, true);
  window.addEventListener('blur', onBlur);
}

export class LoadingScreen {
  /** @param {{parent?: HTMLElement}} [o] */
  constructor({ parent = document.body } = {}) {
    this.parent = parent;
    this.stepCount = 0;
    this.stepIndex = 0;
    this.fileBase = 0;          // files already counted by the three.js manager before show()
    this.painted = Promise.resolve();
    this.hideTimer = null;
    this.prevProgress = null;
    this.ourProgress = null;

    const el = document.createElement('div');
    el.className = 'loading-screen';
    el.hidden = true;
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    if (LOADING.backgroundImage) el.style.setProperty('--loading-bg', `url("${LOADING.backgroundImage}")`);
    this.titleEl = document.createElement('div');
    this.titleEl.className = 'loading-title';
    this.stepEl = document.createElement('div');
    this.stepEl.className = 'loading-step';
    const bar = document.createElement('div');
    bar.className = 'loading-bar';
    this.fillEl = document.createElement('div');
    this.fillEl.className = 'loading-fill';
    bar.appendChild(this.fillEl);
    this.filesEl = document.createElement('div');
    this.filesEl.className = 'loading-files';
    this.statusEl = document.createElement('div');
    this.statusEl.className = 'loading-status';
    const box = document.createElement('div');
    box.className = 'loading-box';
    this.cancelEl = document.createElement('button'); // [J2] only while a saved game is restored
    this.cancelEl.type = 'button';
    this.cancelEl.className = 'loading-cancel';
    this.cancelEl.hidden = true;
    this.onCancel = null;
    this.cancelEl.addEventListener('click', () => { this.cancelEl.disabled = true; this.onCancel?.(); });
    this.playersEl = document.createElement('ul'); // [LOADING-MP] human players and their loading state
    this.playersEl.className = 'loading-players';
    this.playersEl.hidden = true;
    this.playersSig = '';
    box.append(this.titleEl, this.stepEl, bar, this.filesEl, this.playersEl, this.statusEl, this.cancelEl);
    el.appendChild(box);
    // [LOADING] campaign look (setCampaign): heading + faction logo, character picture + line, spinner, Continue
    const camp = document.createElement('div');
    camp.className = 'loading-campaign';
    camp.innerHTML = `<div class="loading-heading"><span class="loading-heading-text"></span>
      <svg class="loading-emblem" viewBox="0 0 100 100" aria-hidden="true"><path fill-rule="evenodd"/></svg></div>
      <div class="loading-stage" hidden><div class="loading-portrait-wrap"><img class="loading-portrait" alt=""></div>
        <div class="loading-quote"><div class="loading-kind"></div><p class="loading-line"></p>
          <div class="loading-who"><span class="loading-name"></span><span class="loading-role"></span></div></div></div>
      <div class="loading-spinner"></div>
      <button type="button" class="loading-continue" hidden></button>`;
    el.appendChild(camp);
    const q = (sel) => camp.querySelector(sel);
    this.camp = {
      heading: q('.loading-heading-text'), emblem: q('.loading-emblem'), emblemPath: q('.loading-emblem path'),
      stage: q('.loading-stage'), portrait: q('.loading-portrait'), portraitWrap: q('.loading-portrait-wrap'), kind: q('.loading-kind'), line: q('.loading-line'),
      name: q('.loading-name'), role: q('.loading-role'), spinner: q('.loading-spinner'), cont: q('.loading-continue'),
    };
    this.campToken = 0;       // a newer show() / setCampaign() drops late content of an older one
    this.continueDone = null; // resolves a pending waitForContinue()
    this.camp.portrait.addEventListener('load', () => { this.camp.portrait.classList.add('is-loaded'); this.camp.portraitWrap.classList.add('is-loaded'); });
    this.camp.portrait.addEventListener('error', () => { this.camp.portraitWrap.style.display = 'none'; }); // the line stays alone
    this.camp.cont.addEventListener('click', () => this.continueDone?.(null, 'click'));
    parent.appendChild(el);
    this.el = el;
  }

  /**
   * [LOADING] Switches the shown overlay to the campaign look of `race`: colours (stats.json uiColor), logo (SVG path of
   * buildingStyles.json emblem), spinner kind + character from data/loading. show() switches back to the plain look.
   * @param {{race: string, primary?: string, accent?: string, neon?: string, emblem?: {path: string, color?: string}|null}} look
   */
  setCampaign(look) {
    if (this.el.hidden || !look) return;
    const token = ++this.campToken;
    const style = this.el.style;
    const vars = [['--faction-primary', look.primary], ['--faction-accent', look.accent], ['--faction-neon', look.neon ?? look.accent]];
    for (const [name, value] of vars) { if (value) style.setProperty(name, value); else style.removeProperty(name); }
    const c = this.camp;
    c.heading.textContent = t('loading.heading');
    c.emblemPath.setAttribute('d', look.emblem?.path ?? '');
    c.emblemPath.style.fill = look.emblem?.color ?? '';
    c.emblem.style.display = look.emblem?.path ? '' : 'none';
    c.spinner.innerHTML = '';
    this.el.classList.add('loading--campaign');
    spinnerKindOf(look.race).then((kind) => { if (token === this.campToken) c.spinner.innerHTML = spinnerSvg(kind); });
    pickLoadingContent(look.race).then((content) => {
      if (token !== this.campToken || !content) return;
      c.portrait.classList.remove('is-loaded');
      c.portraitWrap.classList.remove('is-loaded');
      c.portrait.style.display = '';
      c.portraitWrap.style.display = '';
      c.portrait.alt = content.name;
      c.portrait.src = content.image;
      c.kind.textContent = content.kind === 'tip' ? t('loading.tip') : '';
      c.kind.hidden = content.kind !== 'tip';
      c.line.replaceChildren(...content.segments.map((s) => {
        if (!s.key) return document.createTextNode(s.text);
        const kbd = document.createElement('kbd');
        kbd.textContent = s.key;
        return kbd;
      }));
      c.name.textContent = content.name;
      c.role.textContent = content.role;
      c.stage.hidden = false;
    });
  }

  /**
   * [LOADING-MP] Human players of a multiplayer / co-op match with their loading state (rows: colour, name, state).
   * Same list again = no DOM change. null / [] hides the list (show() clears it too).
   * @param {{name: string, state: 'loading'|'ready'|'continued'|'left', self?: boolean, color?: string}[]|null} list
   */
  setPlayers(list) {
    const rows = Array.isArray(list) ? list : [];
    const sig = rows.map((p) => `${p.name}|${p.state}|${p.self ? 1 : 0}|${p.color ?? ''}`).join('\n');
    if (sig === this.playersSig) return;
    this.playersSig = sig;
    this.playersEl.replaceChildren(...rows.map((p) => {
      const li = document.createElement('li');
      li.className = `loading-player is-${p.state}${p.self ? ' is-self' : ''}`;
      const dot = document.createElement('span');
      dot.className = 'loading-player-dot';
      if (p.color) dot.style.setProperty('--player-color', p.color);
      const name = document.createElement('span');
      name.className = 'loading-player-name';
      name.textContent = p.self ? t('loading.player.self', { name: p.name }) : p.name;
      const state = document.createElement('span');
      state.className = 'loading-player-state';
      state.textContent = t(`loading.player.${p.state}`);
      li.append(dot, name, state);
      return li;
    }));
    this.playersEl.hidden = rows.length === 0;
  }

  /**
   * [LOADING] Loading has ended: check mark, heading "Ready", Continue button. Resolves on the button or a
   * KEYBINDINGS.loadingContinue key (caught before the game sees it), or when the overlay is hidden / disposed.
   * [LOADING-MP] autoMs > 0: also resolves by itself after autoMs (the button counts down the last
   * LOADING.multiplayer.countdownMs). Resolves with 'key' | 'click' | 'auto' | undefined (hidden / disposed).
   * @param {{autoMs?: number}} [o]
   */
  waitForContinue({ autoMs = 0 } = {}) {
    if (this.el.hidden) return Promise.resolve();
    this.continueDone?.();
    this.#unwatchFiles();
    this.#setFill(1);
    const c = this.camp;
    this.el.classList.add('loading--ready');
    c.heading.textContent = t('loading.ready');
    c.cont.textContent = t('loading.continue');
    c.cont.hidden = false;
    c.cont.focus({ preventScroll: true });
    return new Promise((resolve) => {
      const onKey = (e) => {
        if (!KEYBINDINGS.loadingContinue.includes(e.code)) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        if (e.repeat || e.isComposing || e.ctrlKey || e.altKey || e.metaKey) return; // a held key / Alt+Enter is no answer
        finish(e.code, 'key');
      };
      // [LOADING-MP] automatic Continue: countdown on the button during the last countdownMs
      const mcfg = LOADING.multiplayer;
      const deadline = autoMs > 0 ? performance.now() + autoMs : 0;
      let lastShown = -1;
      const countdown = () => {
        const left = deadline - performance.now();
        if (left <= 0) { finish(null, 'auto'); return; }
        const secs = left <= mcfg.countdownMs ? Math.ceil(left / 1000) : 0;
        if (secs === lastShown) return;
        lastShown = secs;
        c.cont.textContent = secs ? t('loading.continueIn', { s: secs }) : t('loading.continue');
      };
      const timer = deadline ? setInterval(countdown, mcfg.countdownStepMs) : null;
      const finish = (code = null, reason = undefined) => {
        if (this.continueDone !== finish) return;
        this.continueDone = null;
        if (timer) clearInterval(timer);
        window.removeEventListener('keydown', onKey, true);
        if (code) swallowUntilKeyUp(code); // the rest of this key press must not reach the game (Space = skip dialog)
        c.cont.hidden = true;
        resolve(reason);
      };
      this.continueDone = finish;
      window.addEventListener('keydown', onKey, true);
      if (timer) countdown();
    });
  }

  #resetCampaign() {
    this.campToken++;
    this.continueDone?.();
    this.el.classList.remove('loading--campaign', 'loading--ready');
    const c = this.camp;
    c.cont.hidden = true;
    c.stage.hidden = true;
    c.portrait.classList.remove('is-loaded');
    c.portraitWrap.classList.remove('is-loaded');
    c.portrait.removeAttribute('src');
    c.spinner.innerHTML = '';
  }

  get visible() { return !this.el.hidden; }

  /** Shows the overlay at once (sync). `this.painted` resolves after it was drawn – await it before heavy work. */
  show() {
    clearTimeout(this.hideTimer);
    this.el.classList.remove('loading--hide');
    this.el.hidden = false;
    openScreens.add(this); // [LOADING]
    this.titleEl.textContent = t('loading.title');
    this.stepEl.textContent = '';
    this.statusEl.textContent = '';
    this.filesEl.textContent = '';
    this.stepCount = 0;
    this.stepIndex = 0;
    this.#setFill(null);
    this.onCancel = null;      // [J2]
    this.cancelEl.hidden = true;
    this.setPlayers(null);     // [LOADING-MP]
    this.#resetCampaign();     // [LOADING] plain look until setCampaign()
    this.#watchFiles();
    this.painted = new Promise((resolve) => {
      const done = () => { clearTimeout(timer); resolve(); };
      const timer = setTimeout(done, LOADING.paintTimeoutMs);
      requestAnimationFrame(() => requestAnimationFrame(done));
    });
    return this.painted;
  }

  /** Number of steps of this load (bar = finished steps / count); 0 = indeterminate bar */
  begin(count) {
    this.stepCount = Math.max(0, count | 0);
    this.stepIndex = 0;
    this.#setFill(this.stepCount ? 0 : null);
  }

  /** Next step: text t('loading.step.<key>') (+ "n/total"); the previous step counts as finished */
  step(key, params) {
    this.stepIndex++;
    const label = t(`loading.step.${key}`, params);
    this.stepEl.textContent = this.stepCount ? `${label} (${Math.min(this.stepIndex, this.stepCount)}/${this.stepCount})` : label;
    if (this.stepCount) this.#setFill((this.stepIndex - 1) / this.stepCount);
  }

  /** [J2] Replaces the title text (show() resets it) */
  setTitle(text) { this.titleEl.textContent = text ?? ''; }

  /**
   * [J2] Restoring a saved game: bar + "Restoring the battle NN %" (ratio 0..1); `onCancel` adds the cancel button.
   * setRestore(null) hides the button again. Files counter is not used by a restore.
   */
  setRestore(opts) {
    if (!opts) {
      this.onCancel = null;
      this.cancelEl.hidden = true;
      return;
    }
    if (typeof opts.onCancel === 'function') {
      this.onCancel = opts.onCancel;
      this.cancelEl.textContent = t('save.restoring.cancel');
      this.cancelEl.disabled = false;
      this.cancelEl.hidden = false;
      this.#unwatchFiles();
      this.filesEl.textContent = '';
    }
    if (typeof opts.ratio === 'number') {
      const ratio = Math.max(0, Math.min(1, opts.ratio));
      this.stepEl.textContent = t('save.restoring', { pct: Math.round(ratio * 100) });
      this.#setFill(ratio);
    }
  }

  /** Free text under the bar (e.g. "Waiting for players 1/2"); '' clears it */
  setStatus(text) { this.statusEl.textContent = text ?? ''; }

  /** Runs `work` (promise or function) as one step; resolves with its result */
  async track(key, work, params) {
    this.step(key, params);
    return typeof work === 'function' ? work() : work;
  }

  /** Fades out; no-op when not shown */
  hide() {
    this.continueDone?.(); // [LOADING] a pending waitForContinue() never hangs
    openScreens.delete(this);
    if (this.el.hidden) return;
    this.#unwatchFiles();
    this.#setFill(1);
    this.el.classList.add('loading--hide');
    clearTimeout(this.hideTimer);
    this.hideTimer = setTimeout(() => { this.el.hidden = true; this.el.classList.remove('loading--hide'); }, LOADING.fadeMs);
  }

  dispose() {
    this.continueDone?.(); // [LOADING]
    openScreens.delete(this);
    clearTimeout(this.hideTimer);
    this.#unwatchFiles();
    this.onCancel = null;
    this.el.remove();
  }

  #setFill(ratio) {
    this.fillEl.classList.toggle('indeterminate', ratio === null);
    this.fillEl.style.width = ratio === null ? '' : `${Math.round(Math.max(0, Math.min(1, ratio)) * 100)}%`;
  }

  // File counter: the three.js default manager sees every GLTF / texture load that uses it (JSON via fetch is not counted)
  #watchFiles() {
    this.#unwatchFiles();
    const mgr = THREE.DefaultLoadingManager;
    this.fileBase = mgr.itemsLoaded ?? 0;
    this.prevProgress = mgr.onProgress;
    this.ourProgress = (url, loaded, total) => {
      this.prevProgress?.(url, loaded, total);
      this.filesEl.textContent = t('loading.files', { loaded: Math.max(0, loaded - this.fileBase), total: Math.max(0, total - this.fileBase) });
    };
    mgr.onProgress = this.ourProgress;
  }

  #unwatchFiles() {
    const mgr = THREE.DefaultLoadingManager;
    if (this.ourProgress && mgr.onProgress === this.ourProgress) mgr.onProgress = this.prevProgress;
    this.ourProgress = null;
    this.prevProgress = null;
  }
}
