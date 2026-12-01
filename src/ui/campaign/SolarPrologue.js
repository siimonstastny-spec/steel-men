// Steel Men – PRO1 prologue "One Sun": ~60 s 3D cutscene before the campaigns (world, the swelling Sun, the Directive, arks, quotas).
// Same engine as the SOL1 solar interlude (SolarScene + overlay classes of solar.css), own full-screen overlay + own
// WebGLRenderer, thrown away after the end (forceContextLoss). Shots, Sun, planet heat, arks, the faint Sun → Mercury beam
// and the six narrator sentences come from data/campaign/prologue.json. Solo only (nothing is synchronised); skippable after
// SOLAR_PROLOGUE.skipAfterMs. Texts are i18n keys (prologue.n1..n6, prologue.button, prologue.skip, prologue.title).
//   const p = new SolarPrologue({ parent: document.body });
//   await p.play();                       // never rejects; resolves after the end / skip / error
//   p.dispose();
//   SolarPrologue.shouldAutoPlay()        // true until the first automatic play happened (localStorage), ?prologue=1 / 0 override
//   SolarPrologue.debugPlay()             // plays regardless of "seen" (window.steelMen.prologue)
//   isSolarPrologueOpen()                 // true while the overlay exists
// Pure UI: performance.now allowed, nothing touches the simulation.
import * as THREE from 'three';
import { SOLAR_PROLOGUE as P, SOLAR_INTERLUDE as S, KEYBINDINGS } from '../../config.js';
import { t } from '../../i18n/i18n.js';
import { SolarScene } from './solar/SolarScene.js';
import { playFile, stopFile, preloadFiles, currentVoice, duckEffects, audioTime } from '../../audio/Sound.js';
import { rendererOptions, renderPixelRatio, createFrameGate, onGraphicsChange } from '../../core/Graphics.js'; // [GFX1]

const PASS_THROUGH_KEY = /^F\d{1,2}$/;   // F-keys (F5 reload, F11 fullscreen, F12 devtools) are never swallowed
const DEFAULT_SKIP_KEYS = ['Space'];     // KEYBINDINGS.skipDialog fallback
const POS_EPS_PX = 0.3;                  // a planet tag moves only when it changed more than this

let openCount = 0;
/** True while a prologue overlay is on screen. */
export function isSolarPrologueOpen() { return openCount > 0; }

let dataPromise = null;
function loadData() {
  if (!dataPromise) {
    dataPromise = fetch(P.dataUrl)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .catch((e) => { console.warn('[PRO1] prologue.json not loaded', e); return null; })
      .then((d) => (d && Array.isArray(d.shots) && d.shots.length ? d : null));
  }
  return dataPromise;
}

function urlMode() {
  try {
    const v = new URLSearchParams(window.location.search).get(P.urlParam);
    return v === '1' ? 'always' : v === '0' ? 'never' : null;
  } catch { return null; }
}
function readSeen() { try { return localStorage.getItem(P.seenStorageKey) === '1'; } catch { return false; } }
function markSeen() { try { localStorage.setItem(P.seenStorageKey, '1'); } catch { /* private mode: shows again next time */ } }

const wait = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms)));
const yieldTask = () => new Promise((r) => setTimeout(r, 0));
const now = () => performance.now();
const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);

const _proj = new THREE.Vector3();

export class SolarPrologue {
  /** @param {{ parent?: HTMLElement }} [opts] */
  constructor({ parent = document.body } = {}) {
    this.parent = parent;
    this.root = null;
    this.canvas = null;
    this.renderer = null;
    this.solar = null;
    this.black = null;
    this.narration = null;
    this.titleEl = null;
    this.skipBtn = null;
    this.tags = [];            // { el, planet, atS, untilS, on, x, y }
    this._data = null;
    this._darkenFrom = Infinity; // scene time the slow fade to black starts (data darkenFromS; Infinity = fade over fadeOutMs at the end)
    this._raf = 0;
    this._gate = null;       // [GFX1] FPS cap of this loop (createFrameGate)
    this._offGfx = null;     // [GFX1] onGraphicsChange unsubscribe
    this._revealAt = 0;
    this._playing = false;
    this._disposed = false;
    this._finished = false;
    this._finishResolve = null;
    this._skipping = false;
    this._skipTimer = 0;
    this._fading = false;
    this._skipShown = false;
    this._titleOn = false;
    this._lines = [];          // narrator: { atS, key, file, state 0 wait / 1 showing / 2 done, endS }
    this._lineIdx = 0;
    this._narrKeys = [];       // playFile keys that may still play (stopped in teardown)
    this._w = 1; this._h = 1;
    this._tanHalfFov = Math.tan(THREE.MathUtils.degToRad(S.render.fov) / 2);
    this._onKey = this._onKey.bind(this);
    this._onKeyUp = this._onKeyUp.bind(this);
    this._onPointer = this._onPointer.bind(this);
    this._onResize = this._onResize.bind(this);
    this._onSkipClick = this._onSkipClick.bind(this);
    this._frame = this._frame.bind(this);
  }

  /** prologue.json promise (cached; null when missing / broken). */
  static load() { return loadData(); }

  /** Automatic first play: not seen yet (localStorage), or ?prologue=1; never with ?prologue=0. */
  static shouldAutoPlay() {
    const mode = urlMode();
    if (mode === 'never') return false;
    if (mode === 'always') return true;
    return !readSeen();
  }

  /** Plays the prologue even if already seen and without marking it (debug entry: window.steelMen.prologue). */
  static async debugPlay() {
    const p = new SolarPrologue();
    try { await p.play({ force: true }); } finally { p.dispose(); }
  }

  /** Plays the prologue. Resolves after the end / skip (also on errors, console.warn); never rejects. */
  async play({ force = false } = {}) {
    if (this._playing || this._disposed) return;
    this._playing = true;
    if (!force) markSeen(); // before any await: a crash / early dispose never loops the prologue
    try {
      const data = await loadData();
      if (!data || this._disposed) return;
      this._data = data;
      this._darkenFrom = Number.isFinite(Number(data.darkenFromS)) ? Number(data.darkenFromS) : Infinity;
      await this._run(data);
    } catch (e) {
      console.warn('[PRO1] prologue failed', e);
    } finally {
      this._teardown();
      this._playing = false;
    }
  }

  // --- flow ---------------------------------------------------------------------------------------------------------
  async _run(data) {
    const tm = P.timing;
    this._finished = false;
    const finished = new Promise((r) => { this._finishResolve = r; });
    this._createDom(data);
    openCount++;
    try { document.activeElement?.blur?.(); } catch { /* nothing focused */ }
    window.addEventListener('keydown', this._onKey, true);
    window.addEventListener('keyup', this._onKeyUp, true);
    window.addEventListener('resize', this._onResize);
    requestAnimationFrame(() => this.root?.classList.add('is-open'));
    await wait(tm.fadeInMs);
    if (this._aborted()) { await this._outro(); return; }

    this._w = Math.max(1, window.innerWidth);
    this._h = Math.max(1, window.innerHeight);
    this.renderer = new THREE.WebGLRenderer(rendererOptions({ canvas: this.canvas }, this._w, this._h)); // [GFX1] AA by setting + auto-off
    this._offGfx = onGraphicsChange(this._onResize); // resolution cap changed meanwhile → resize the buffer (effects are read at build)
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = S.render.exposure;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.setClearColor(0x000000, 1);
    this.solar = new SolarScene(this._entry(data), 'prologue', { prologue: data });
    this._onResize();
    const narrLoad = this._prepareNarration(data);
    await this.solar.build(async () => { await yieldTask(); if (this._aborted()) throw new Error('aborted'); }).catch((e) => {
      if (e?.message !== 'aborted') throw e;
    });
    await narrLoad; // small MP3s, decoded while the scene was built (never rejects)
    if (this._aborted()) { await this._outro(); return; }
    this.renderer.compile(this.solar.scene, this.solar.camera);
    this.renderer.render(this.solar.scene, this.solar.camera);

    this._gate = createFrameGate();
    this._revealAt = now();
    this._raf = requestAnimationFrame(this._frame);
    this.black.style.transitionDuration = `${tm.revealMs}ms`;
    this.black.classList.remove('is-on');
    const safety = setTimeout(() => this._finish(), (this.solar.duration * P.safetyFactor + tm.safetyExtraS) * 1000); // hidden tab: no animation frames
    await finished;
    clearTimeout(safety);
    if (this._disposed) return;
    this._stopNarration();
    await this._outro();
  }

  /** Entry for SolarScene: the END state of the prologue (the scene animates from the start state to it). */
  _entry(data) {
    let maxSun = 0;
    for (const sh of data.shots) if (Array.isArray(sh.sun)) maxSun = Math.max(maxSun, Number(sh.sun[0]) || 0, Number(sh.sun[1]) || 0);
    return {
      sun: clamp01(maxSun * (Number(data.sunVisualMul) || 1)),
      focus: 'earth', planets: data.planetsEnd || {}, beam: 0, arks: 1, arksFrom: data.arksFrom || ['earth'],
    };
  }

  /** Black overlay → menu: drops the renderer, fades the overlay out (teardown removes it afterwards). */
  async _outro() {
    this._stopRenderer();
    if (this._disposed || !this.root) return;
    this.root.style.transitionDuration = `${P.timing.outroMs}ms`;
    this.root.classList.remove('is-open');
    await wait(P.timing.outroMs);
  }

  _aborted() { return this._disposed || this._finished; }

  _finish() {
    if (this._finished) return;
    this._finished = true;
    const r = this._finishResolve;
    this._finishResolve = null;
    r?.();
  }

  // --- frame --------------------------------------------------------------------------------------------------------
  _frame() {
    this._raf = 0;
    if (!this.renderer || !this.solar || this._disposed) return;
    const tNow = now();
    const sol = this.solar;
    // [GFX1] FPS cap: skipped rAFs only wait; gate.dt covers them, so scene time (sentence times) runs at the same speed
    if (this._gate.shouldRender(tNow)) {
      const dt = Math.min(P.dtMaxS, Math.max(0, this._gate.dt));
      if (!this._finished) sol.update(dt);
      this.renderer.render(sol.scene, sol.camera);
      if (!this._finished) this._updateOverlay(tNow);
    }
    if (!this._finished && sol.time >= sol.duration) this._finish();
    this._raf = requestAnimationFrame(this._frame);
  }

  _updateOverlay(tNow) {
    const sol = this.solar;
    const time = sol.time;
    if (!this._skipShown && tNow - this._revealAt >= P.skipAfterMs) { this._skipShown = true; this.skipBtn.classList.add('is-on'); }
    if (!this._titleOn && time >= (Number(this._data.titleAtS) || Infinity)) { this._titleOn = true; this.titleEl.classList.add('is-on'); }
    if (this._darkenFrom < sol.duration) { // [PRO1-4] slow fade to full black over the end of the last shot (data darkenFromS)
      if (!this._skipping && time >= this._darkenFrom) {
        if (!this._fading) {
          this._fading = true;
          this.root.classList.add('is-ending');
          this.black.style.transition = 'none';
        }
        this.black.style.opacity = clamp01((time - this._darkenFrom) / (sol.duration - this._darkenFrom)).toFixed(3);
      }
    } else if (!this._fading && !this._skipping && time >= sol.duration - P.timing.fadeOutMs / 1000) {
      this._fading = true;
      this.root.classList.add('is-ending');
      this.black.style.transitionDuration = `${P.timing.fadeOutMs}ms`;
      this.black.classList.add('is-on');
    }
    this._updateNarration(time);
    this._updateTags(time);
  }

  _updateTags(time) {
    const sol = this.solar;
    const cam = sol.camera;
    for (let i = 0; i < this.tags.length; i++) {
      const g = this.tags[i];
      const on = time >= g.atS && time < g.untilS;
      if (on !== g.on) { g.on = on; g.el.classList.toggle('is-on', on); }
      if (!g.on) continue;
      const pos = sol.planetPosition(g.planet);
      if (!pos) continue;
      _proj.copy(pos).project(cam);
      const behind = _proj.z > 1;
      const dist = Math.max(0.001, cam.position.distanceTo(pos));
      const rpx = (sol.planetRadius(g.planet) / (dist * this._tanHalfFov)) * (this._h / 2);
      const x = (_proj.x * 0.5 + 0.5) * this._w;
      const y = (-_proj.y * 0.5 + 0.5) * this._h - rpx - P.label.offsetPx;
      if (Math.abs(x - g.x) > POS_EPS_PX || Math.abs(y - g.y) > POS_EPS_PX) {
        g.x = x; g.y = y;
        g.el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
      }
      g.el.style.visibility = behind ? 'hidden' : '';
    }
  }

  // --- DOM ----------------------------------------------------------------------------------------------------------
  _createDom(data) {
    const root = document.createElement('div');
    root.className = 'solar-overlay solar-prologue';
    root.style.transitionDuration = `${P.timing.fadeInMs}ms`;
    root.innerHTML = `
      <canvas class="solar-canvas"></canvas>
      <div class="solar-vignette"></div>
      <div class="prologue-tags"></div>
      <div class="solar-narration"></div>
      <div class="prologue-title"></div>
      <button type="button" class="prologue-skip"></button>
      <div class="solar-black is-on"></div>`;
    this.parent.appendChild(root);
    this.root = root;
    this.canvas = root.querySelector('.solar-canvas');
    this.narration = root.querySelector('.solar-narration');
    this.titleEl = root.querySelector('.prologue-title');
    this.skipBtn = root.querySelector('.prologue-skip');
    this.black = root.querySelector('.solar-black');
    this.titleEl.textContent = t('prologue.title');
    this.titleEl.style.transitionDuration = `${P.title.fadeInMs}ms`;
    this.skipBtn.textContent = t('prologue.skip');
    const tagsEl = root.querySelector('.prologue-tags');
    for (const l of data.labels || []) {
      const el = document.createElement('div');
      el.className = 'prologue-tag';
      el.textContent = t(`solar.planet.${l.planet}`);
      el.style.transitionDuration = `${P.label.fadeInMs}ms`;
      tagsEl.appendChild(el);
      this.tags.push({ el, planet: l.planet, atS: Number(l.atS) || 0, untilS: Number(l.untilS) || Infinity, on: false, x: -1e9, y: -1e9 });
    }
    root.addEventListener('pointerdown', this._onPointer);
    this.skipBtn.addEventListener('click', this._onSkipClick);
  }

  // --- narration (one sentence per shot) ------------------------------------------------------------------------------
  /** Collects the sentences (subtitle key + voice file) from the shots; returns the preload promise (never rejects). */
  _prepareNarration(data) {
    const N = P.narration;
    const voice = currentVoice();
    const files = [];
    let t0 = 0;
    this._lines.length = 0;
    this._lineIdx = 0;
    for (const sh of data.shots) {
      const nr = sh.narration;
      if (nr?.key) {
        const file = voice ? N.file.replace('{n}', String(nr.n)).replace('{voice}', voice) : null;
        if (file) files.push(file);
        this._lines.push({ atS: t0 + (Number(nr.atS) || 0), key: nr.key, file, state: 0, endS: 0, capS: t0 + (Number(sh.durationS) || 0) });
      }
      t0 += Number(sh.durationS) || 0;
    }
    return files.length ? preloadFiles(files).catch(() => 0) : Promise.resolve();
  }

  _updateNarration(time) {
    const N = P.narration;
    const lines = this._lines;
    // a showing sentence ends when its time is up (or when the next one starts)
    for (let i = 0; i < this._lineIdx; i++) {
      const l = lines[i];
      if (l.state === 1 && time >= l.endS) { l.state = 2; if (i === this._lineIdx - 1) this.narration.classList.remove('is-on'); }
    }
    const l = lines[this._lineIdx];
    if (!l || time < l.atS) return;
    this._lineIdx++;
    let sec = 0;
    if (l.file) {
      try { sec = playFile(l.file, l.file, N.event); } catch (e) { console.warn('[PRO1] narration failed', e); }
    }
    if (sec > 0) { this._narrKeys.push(l.file); duckEffects(N.duckGain, audioTime() + sec); }
    this.narration.textContent = t(l.key);
    const silentS = Math.max(N.silentTextS, this.narration.textContent.length / N.silentCharsPerS);
    l.endS = time + (sec > 0 ? sec + N.textHoldS : Math.min(silentS, Math.max(N.silentTextS, l.capS - time)));
    l.state = 1;
    this.narration.classList.add('is-on');
  }

  _stopNarration() {
    for (const k of this._narrKeys) { try { stopFile(k); } catch { /* audio already gone */ } }
    this._narrKeys.length = 0;
    this.narration?.classList.remove('is-on');
  }

  // --- input --------------------------------------------------------------------------------------------------------
  _skipReady() {
    return this._revealAt > 0 && !this._finished && !this._skipping && now() - this._revealAt >= P.skipAfterMs;
  }

  _skip() {
    if (!this._skipReady()) return;
    this._skipping = true;
    this._stopNarration();
    this.root.classList.add('is-ending');
    this.skipBtn.classList.remove('is-on');
    this.black.style.transition = '';
    this.black.style.transitionDuration = `${P.skipFadeMs}ms`;
    this.black.style.opacity = '1';
    this.black.classList.add('is-on');
    this._skipTimer = setTimeout(() => { this._skipTimer = 0; this._finish(); }, P.skipFadeMs);
  }

  _onKey(e) {
    if (!this.root) return;
    if (PASS_THROUGH_KEY.test(e.code) || e.ctrlKey || e.metaKey) return;
    // every other keydown stays with the prologue while it is open (the menu / game never see it)
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.repeat) return;
    const keys = KEYBINDINGS.skipDialog ?? DEFAULT_SKIP_KEYS;
    if (e.code === 'Escape' || keys.includes(e.code)) this._skip();
  }

  _onKeyUp(e) {
    if (!this.root || PASS_THROUGH_KEY.test(e.code) || e.ctrlKey || e.metaKey) return;
    e.preventDefault(); // Space on a focused menu button must not click it on release
    e.stopImmediatePropagation();
  }

  _onPointer(e) {
    e.preventDefault?.();
    e.stopPropagation?.();
  }

  _onSkipClick(e) {
    e.stopPropagation?.();
    this._skip();
  }

  _onResize() {
    this._w = Math.max(1, window.innerWidth);
    this._h = Math.max(1, window.innerHeight);
    if (!this.renderer) return;
    const pr = Math.min(renderPixelRatio(this._w, this._h), S.render.maxPixelRatio); // [GFX1] setting (Mpx cap…) + own extra cap
    this.renderer.setDrawingBufferSize(this._w, this._h, pr); // canvas CSS size comes from solar.css
    this.solar?.setSize(this._w, this._h, pr);
  }

  // --- cleanup ------------------------------------------------------------------------------------------------------
  _stopRenderer() {
    if (this._raf) cancelAnimationFrame(this._raf);
    this._raf = 0;
    if (this._offGfx) { this._offGfx(); this._offGfx = null; }
    this._gate = null;
    if (this.solar) { this.solar.dispose(); this.solar = null; }
    if (this.renderer) {
      this.renderer.dispose();
      this.renderer.forceContextLoss();
      this.renderer = null;
    }
  }

  _teardown() {
    if (this._skipTimer) { clearTimeout(this._skipTimer); this._skipTimer = 0; }
    this._finish();
    this._stopRenderer();
    this._stopNarration();
    window.removeEventListener('keydown', this._onKey, true);
    window.removeEventListener('keyup', this._onKeyUp, true);
    window.removeEventListener('resize', this._onResize);
    if (this.root) {
      this.root.removeEventListener('pointerdown', this._onPointer);
      this.skipBtn?.removeEventListener('click', this._onSkipClick);
      this.root.remove();
      this.root = null;
      openCount = Math.max(0, openCount - 1);
    }
    this.canvas = null; this.narration = null; this.titleEl = null; this.skipBtn = null; this.black = null;
    this.tags.length = 0; this._lines.length = 0; this._lineIdx = 0;
    this._titleOn = false; this._skipShown = false; this._fading = false; this._skipping = false; this._revealAt = 0;
  }

  /** Frees everything (also ends a running play(); its promise resolves). */
  dispose() {
    this._disposed = true;
    this._teardown();
  }
}
