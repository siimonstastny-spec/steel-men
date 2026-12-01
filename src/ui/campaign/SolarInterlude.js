// Steel Men – SOL1 solar interlude: a short 3D look at the solar system after Continue on a campaign mission loading
// screen (solo campaign; co-op: both partners after the common Continue). Shows how far the HELIOVRT story is (swelling Sun, planet states, arks, the beam once revealed) and ends
// on the mission's planet with a caption. Own full-screen overlay + own WebGLRenderer, thrown away after the end.
//   const si = new SolarInterlude({ parent: document.body });
//   if (SolarInterlude.shouldPlay({ campaignId, missionId })) await si.play({ campaignId, missionId }); // never rejects
//   si.dispose();
//   isSolarInterludeOpen() – true while the overlay exists (main.js pauses drawing the game and its input)
//   SolarInterlude.load() – promise of solar.json (cached; shouldPlay() is exact once it resolved)
//   SolarInterlude.debugPlay(campaignId, missionId) – plays regardless of "seen" (window.steelMen.solar)
// Pure UI: Math.random / performance.now allowed, nothing touches the simulation. Data: data/campaign/solar.json.
import * as THREE from 'three';
import { SOLAR_INTERLUDE as S } from '../../config.js';
import { t } from '../../i18n/i18n.js';
import { SolarScene } from './solar/SolarScene.js';
import { playFile, stopFile, preloadFiles, currentVoice, duckEffects, audioTime } from '../../audio/Sound.js';
import { rendererOptions, renderPixelRatio, createFrameGate, onGraphicsChange } from '../../core/Graphics.js'; // [GFX1]

// Not skippable (user decision 2026-12-01): in the co-op campaign both players watch it before tick 0 and must
// finish together; the end is wall-clock (reveal + duration), so slow frames do not stretch it on one machine.
const PASS_THROUGH_KEY = /^F\d{1,2}$/; // F-keys (F5 reload, F11 fullscreen, F12 devtools) are never swallowed
const LABEL_EPS_PX = 0.25;            // reticle moves only when it changed more than this

let openCount = 0;
/** True while an interlude overlay is on screen. */
export function isSolarInterludeOpen() { return openCount > 0; }

let dataCache = null;
let dataPromise = null;
function loadData() {
  if (!dataPromise) {
    dataPromise = fetch(S.dataUrl)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .catch((e) => { console.warn('[SOL1] solar.json not loaded', e); return { campaigns: {} }; })
      .then((d) => { dataCache = d && typeof d === 'object' ? d : { campaigns: {} }; return dataCache; });
  }
  return dataPromise;
}
loadData(); // small file: fetched right away so shouldPlay() is exact long before the first mission starts

const entryOf = (data, campaignId, missionId) => data?.campaigns?.[campaignId]?.[missionId] ?? null;
const seenId = (campaignId, missionId) => `${campaignId}:${missionId}`;
function urlMode() {
  try {
    const v = new URLSearchParams(window.location.search).get(S.urlParam);
    return v === '1' ? 'always' : v === '0' ? 'never' : null;
  } catch { return null; }
}
function readSeen() {
  try { const a = JSON.parse(localStorage.getItem(S.seenStorageKey) || '[]'); return Array.isArray(a) ? a : []; } catch { return []; }
}
function markSeen(id) {
  try {
    const a = readSeen();
    if (!a.includes(id)) { a.push(id); localStorage.setItem(S.seenStorageKey, JSON.stringify(a)); }
  } catch { /* private mode / quota: shows again next time, harmless */ }
}

const wait = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms)));
const yieldTask = () => new Promise((r) => setTimeout(r, 0));
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const now = () => performance.now();

const _proj = new THREE.Vector3();

export class SolarInterlude {
  /** @param {{ parent?: HTMLElement }} [opts] */
  constructor({ parent = document.body } = {}) {
    this.parent = parent;
    this.root = null;
    this.renderer = null;
    this.solar = null;
    this._raf = 0;
    this._gate = null;       // [GFX1] FPS cap of this loop (createFrameGate)
    this._offGfx = null;     // [GFX1] onGraphicsChange unsubscribe
    this._playing = false;
    this._disposed = false;
    this._finished = false;
    this._finishResolve = null;
    this._revealAt = 0;
    this._labelOn = false;
    this._captionOn = false;
    this._narrState = 0;     // [SOL1-N] 0 none, 1 waiting for atS, 2 showing, 3 done
    this._narrFile = null;   // voice file (null = subtitle only)
    this._narrKey = null;    // playFile key while the voice may play (stopped in teardown)
    this._narrEndS = 0;      // scene time the subtitle hides
    this._lx = -1e9; this._ly = -1e9; this._lr = -1;
    this._w = 1; this._h = 1;
    this._tanHalfFov = Math.tan(THREE.MathUtils.degToRad(S.render.fov) / 2);
    this._onKey = this._onKey.bind(this);
    this._onPointer = this._onPointer.bind(this);
    this._onResize = this._onResize.bind(this);
    this._frame = this._frame.bind(this);
  }

  /** solar.json promise (cached). */
  static load() { return loadData(); }

  /**
   * false when the mission is not in solar.json, the player has already seen it, or ?solar=0.
   * ignoreSeen: co-op plays it every time on both sides (one partner may have seen it, the other not).
   */
  static shouldPlay({ campaignId, missionId } = {}, { ignoreSeen = false } = {}) {
    const mode = urlMode();
    if (mode === 'never') return false;
    if (dataCache && !entryOf(dataCache, campaignId, missionId)) return false;
    if (mode === 'always' || ignoreSeen) return true;
    return !readSeen().includes(seenId(campaignId, missionId));
  }

  /** Plays one interlude even if already seen (debug entry: window.steelMen.solar). */
  static async debugPlay(campaignId, missionId) {
    const si = new SolarInterlude();
    try { await si.play({ campaignId, missionId }, { force: true }); } finally { si.dispose(); }
  }

  /**
   * Plays the interlude of a mission. Resolves after the end (also when the mission has no entry);
   * never rejects (errors → console.warn).
   */
  async play({ campaignId, missionId } = {}, { force = false } = {}) {
    if (this._playing || this._disposed) return;
    this._playing = true;
    try {
      const data = await loadData();
      const entry = entryOf(data, campaignId, missionId);
      if (!entry || this._disposed) return;
      if (!force) markSeen(seenId(campaignId, missionId));
      await this._run(entry, campaignId, missionId);
    } catch (e) {
      console.warn('[SOL1] solar interlude failed', e);
    } finally {
      this._teardown();
      this._playing = false;
    }
  }

  // --- flow ---------------------------------------------------------------------------------------------------------
  async _run(entry, campaignId, missionId) {
    const tm = S.timing;
    this._finished = false;
    const finished = new Promise((r) => { this._finishResolve = r; });
    this._createDom(entry);
    openCount++;
    window.addEventListener('keydown', this._onKey, true);
    window.addEventListener('resize', this._onResize);
    // fade the black overlay in over the loading screen
    requestAnimationFrame(() => this.root?.classList.add('is-open'));
    await wait(tm.fadeInMs);
    if (this._aborted()) { await this._outro(); return; }

    // renderer + scene (texture painting yields between planets)
    this._w = Math.max(1, window.innerWidth);
    this._h = Math.max(1, window.innerHeight);
    this.renderer = new THREE.WebGLRenderer(rendererOptions({ canvas: this.canvas }, this._w, this._h)); // [GFX1] AA by setting + auto-off
    this._offGfx = onGraphicsChange(this._onResize); // resolution cap changed meanwhile → resize the buffer (effects are read at build)
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = S.render.exposure;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.setClearColor(0x000000, 1);
    this.solar = new SolarScene(entry, missionId);
    this._fillTexts(entry);
    const narrLoad = this._prepareNarration(entry, campaignId, missionId);
    const label = this.root.querySelector('.solar-label');           // [SOL1-2] label width is part of the framing safe zone
    this.solar.setLabelWidth(label?.offsetWidth || S.reticle.labelFallbackPx);
    this._onResize();
    await this.solar.build(async () => { await yieldTask(); if (this._aborted()) throw new Error('aborted'); }).catch((e) => {
      if (e?.message !== 'aborted') throw e;
    });
    await narrLoad; // small MP3, decoded while the scene was built (never rejects)
    if (this._aborted()) { await this._outro(); return; }
    this.renderer.compile(this.solar.scene, this.solar.camera);
    this.renderer.render(this.solar.scene, this.solar.camera);

    // reveal and run
    this._gate = createFrameGate();
    this._revealAt = now();
    this._raf = requestAnimationFrame(this._frame);
    this.black.style.transitionDuration = `${tm.revealMs}ms`;
    this.black.classList.remove('is-on');
    const safety = setTimeout(() => this._finish(), (this.solar.duration + 6) * 1000); // hidden tab: no animation frames
    await finished;
    clearTimeout(safety);
    if (this._disposed) return;

    // fade to black, drop the renderer, then fade the overlay out to the game
    this.root.classList.add('is-ending');
    const outMs = tm.fadeOutMs;
    this.black.style.transitionDuration = `${outMs}ms`;
    this.black.classList.add('is-on');
    await wait(outMs);
    await this._outro();
  }

  /** Black overlay → game: drops the renderer, fades the overlay out (teardown removes it afterwards). */
  async _outro() {
    this._stopRenderer();
    if (this._disposed || !this.root) return;
    this.root.style.transitionDuration = `${S.timing.outroMs}ms`;
    this.root.classList.remove('is-open');
    await wait(S.timing.outroMs);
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
    // [GFX1] FPS cap: skipped rAFs only wait; the wall-clock end is still checked every rAF (co-op sync), gate.dt covers skipped frames
    if (this._gate.shouldRender(tNow)) {
      const dt = Math.min(S.render.dtMaxS, Math.max(0, this._gate.dt));
      if (!this._finished) sol.update(dt);
      this.renderer.render(sol.scene, sol.camera);
      this._updateOverlay();
    }
    if (!this._finished && (sol.time >= sol.duration || tNow - this._revealAt >= sol.duration * 1000)) this._finish();
    this._raf = requestAnimationFrame(this._frame);
  }

  _updateOverlay() {
    const sol = this.solar;
    const tm = S.timing;
    if (!this._captionOn && sol.time >= tm.captionAtS) { this._captionOn = true; this.caption.classList.add('is-on'); }
    if (!this._labelOn && sol.time >= sol.moveSeconds - tm.labelLeadS) { this._labelOn = true; this.reticle.classList.add('is-on'); }
    if (this._narrState === 1 && sol.time >= S.narration.atS) this._startNarration(sol.time);
    else if (this._narrState === 2 && sol.time >= this._narrEndS) { this._narrState = 3; this.narration.classList.remove('is-on'); }
    if (!this._labelOn) return;
    const cam = sol.camera;
    _proj.copy(sol.focusPos).project(cam);
    const behind = _proj.z > 1;
    const x = (_proj.x * 0.5 + 0.5) * this._w;
    const y = (-_proj.y * 0.5 + 0.5) * this._h;
    const dist = Math.max(0.001, cam.position.distanceTo(sol.focusPos));
    const r = (sol.focusRadius / (dist * this._tanHalfFov)) * (this._h / 2);
    if (Math.abs(x - this._lx) > LABEL_EPS_PX || Math.abs(y - this._ly) > LABEL_EPS_PX || Math.abs(r - this._lr) > LABEL_EPS_PX) {
      this._lx = x; this._ly = y; this._lr = r;
      this.reticle.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
      this.reticle.style.setProperty('--r', `${(r * S.reticle.ringScale + S.reticle.ringPadPx).toFixed(1)}px`);
    }
    this.reticle.style.visibility = behind ? 'hidden' : '';
    if (this._labelLeft !== sol.labelLeft) { this._labelLeft = sol.labelLeft; this.reticle.classList.toggle('is-left', sol.labelLeft); } // [SOL1-3]
  }

  // --- DOM ----------------------------------------------------------------------------------------------------------
  _createDom(entry) {
    const root = document.createElement('div');
    root.className = 'solar-overlay';
    root.style.transitionDuration = `${S.timing.fadeInMs}ms`;
    root.innerHTML = `
      <canvas class="solar-canvas"></canvas>
      <div class="solar-vignette"></div>
      <div class="solar-reticle"><div class="solar-ring"></div>
        <div class="solar-label"><span class="solar-label-name"></span><span class="solar-label-sub"></span></div></div>
      <div class="solar-narration"></div>
      <div class="solar-caption"><div class="solar-act"></div><div class="solar-line"></div></div>
      <div class="solar-black is-on"></div>`;
    this.parent.appendChild(root);
    this.root = root;
    this.canvas = root.querySelector('.solar-canvas');
    this.reticle = root.querySelector('.solar-reticle');
    this.caption = root.querySelector('.solar-caption');
    this.narration = root.querySelector('.solar-narration');
    this.black = root.querySelector('.solar-black');
    root.addEventListener('pointerdown', this._onPointer);
  }

  _fillTexts(entry) {
    const sol = this.solar;
    const focus = sol.focusKey;
    const planetName = t(`solar.planet.${focus}`);
    const state = entry.planets?.[focus] || 'normal';
    let sub = '';
    if (focus === 'belt' && sol.beam >= 1) sub = t('solar.node');
    else if (state !== 'normal') sub = t(`solar.state.${state}`);
    this.root.querySelector('.solar-label-name').textContent = planetName;
    this.root.querySelector('.solar-label-sub').textContent = sub;
    this.root.querySelector('.solar-act').textContent = entry.act ? t(`solar.act.${entry.act}`) : '';
    const parts = [planetName, t('solar.sun', { pct: sol.sunPercent })];
    if (entry.captionKey) parts.push(t(entry.captionKey));
    this.root.querySelector('.solar-line').innerHTML = parts.map((p) => `<span>${esc(p)}</span>`).join('<i class="solar-dot">·</i>');
  }

  // --- narration [SOL1-N] -------------------------------------------------------------------------------------------
  /** Subtitle text + voice file of the entry; returns the preload promise (resolves also when nothing / missing). */
  _prepareNarration(entry, campaignId, missionId) {
    this._narrState = 0;
    this._narrFile = null;
    if (!entry.narrationKey) return Promise.resolve();
    this.narration.textContent = t(entry.narrationKey);
    this._narrState = 1;
    const voice = currentVoice();
    if (!voice) return Promise.resolve();
    this._narrFile = S.narration.file.replace('{campaign}', campaignId).replace('{mission}', missionId).replace('{voice}', voice);
    return preloadFiles([this._narrFile]).catch(() => 0);
  }

  _startNarration(sceneTime) {
    const N = S.narration;
    let sec = 0;
    if (this._narrFile) {
      try { sec = playFile(this._narrFile, this._narrFile, N.event); } catch (e) { console.warn('[SOL1] narration failed', e); }
    }
    if (sec > 0) { this._narrKey = this._narrFile; duckEffects(N.duckGain, audioTime() + sec); }
    const silentS = Math.max(N.silentTextS, (this.narration.textContent || '').length / N.silentCharsPerS);
    this._narrEndS = sceneTime + (sec > 0 ? sec + N.textHoldS : Math.min(silentS, Math.max(N.silentTextS, this.solar.duration - sceneTime)));
    this._narrState = 2;
    this.narration.classList.add('is-on');
  }

  // --- input --------------------------------------------------------------------------------------------------------
  _onKey(e) {
    if (!this.root) return;
    if (PASS_THROUGH_KEY.test(e.code) || e.ctrlKey || e.metaKey) return;
    // every other keydown stays with the interlude while it is open (the game and the loading screen never see it);
    // keyup is not listened to, so keys held before the overlay opened are released normally in the game
    e.preventDefault();
    e.stopImmediatePropagation();
  }

  /** Clicks are swallowed too (not skippable). */
  _onPointer(e) {
    e.preventDefault?.();
    e.stopPropagation?.();
  }

  _onResize() {
    this._w = Math.max(1, window.innerWidth);
    this._h = Math.max(1, window.innerHeight);
    if (!this.renderer) return;
    const pr = Math.min(renderPixelRatio(this._w, this._h), S.render.maxPixelRatio); // [GFX1] setting (Mpx cap…) + own extra cap
    this.renderer.setDrawingBufferSize(this._w, this._h, pr); // canvas CSS size comes from solar.css
    const label = this.root?.querySelector('.solar-label');           // font sizes use vw → re-measure
    if (label?.offsetWidth) this.solar?.setLabelWidth(label.offsetWidth);
    this.solar?.setSize(this._w, this._h, pr);
    this._lr = -1;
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
    this._finish();
    this._stopRenderer();
    if (this._narrKey) { try { stopFile(this._narrKey); } catch { /* audio already gone */ } }
    this._narrKey = null; this._narrFile = null; this._narrState = 0;
    window.removeEventListener('keydown', this._onKey, true);
    window.removeEventListener('resize', this._onResize);
    if (this.root) {
      this.root.removeEventListener('pointerdown', this._onPointer);
      this.root.remove();
      this.root = null;
      openCount = Math.max(0, openCount - 1);
    }
    this.canvas = null; this.reticle = null; this.caption = null; this.narration = null; this.black = null;
    this._labelOn = false; this._captionOn = false; this._labelLeft = undefined; this._lx = -1e9; this._ly = -1e9; this._lr = -1;
  }

  /** Frees everything (also ends a running play(); its promise resolves). */
  dispose() {
    this._disposed = true;
    this._teardown();
  }
}
