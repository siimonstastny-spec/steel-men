// STEEL MEN: Crew - cutscene player of the campaign (block C93): the camera flies a baked path (cutsceneData.js) through the arena
// scene it is given, with fade in / out, letterbox bars, a title, subtitles (= radio messages at a time, a Radio of its own in
// the bottom bar) and a skip. Only the view: the simulation does not know about it (C92 pauses / holds the mission meanwhile).
//
//   await playCutscene('r1_intro', sceneContext);   // -> { played, skipped }; never rejects (missing / bad data = resolves at once)
//
// sceneContext (C92 / Arena builds it):
//   root       HTMLElement   arena root: the layer goes in; class CAMPAIGN_CUTSCENE.hudHiddenClass on it hides .smc-hud / .smc-touch
//   camera     THREE.PerspectiveCamera   posed every frame (position, lookAt, fov) - a camera of its own, not the cockpit's
//   arena      { id, size }  size = side of the square arena in metres (data/arenas/<id>.json `size`; units 'arena' use size / 2)
//   hideHud?   () => restore()   hides what the class cannot (the 3D cockpit, the HUD radio); the returned function shows it again
//   frames?    (cb(dt)) => off()  the host loop calls cb(dt) every frame and draws with `camera` itself; absent = the player runs
//                                 its own requestAnimationFrame loop (fps cap of the graphics settings) and draws with render()
//   render?    () => void     self-driven drawing; default renderer.render(scene, camera)
//   scene?, renderer?        only for the default render
//   data?, save?, base?      campaign data / save for the subtitle speakers, image URL prefix (dev pages: '../')
// Graphics: the path's sample rate follows the graphics quality (CAMPAIGN_CUTSCENE.samplesPerSecond), the own loop honours the
// fps cap (Graphics.createFrameGate); nothing else is drawn here.
import { CAMPAIGN_CUTSCENE } from '../../config/campaignUi.js';
import { CAMPAIGN_VOICE } from '../../config.js';   // [C114] the cutscene waits for its voice
import { PORTRAIT_IMAGE_BASE } from '../../config/portraits.js';
import { createFrameGate } from '../../core/Graphics.js';
import { getSettings } from '../../core/Profile.js';
import { t } from '../../i18n/i18n.js';
import { Radio } from './Radio.js';
import { bakeCutscene, loadCutscene, sampleCutscene } from './cutsceneData.js';

const OPACITY_STEPS = 50;
const TITLE_SECONDS = 3.5;     // title on screen (fades over fadeIn at its end)
const TOUCH = 'touch';
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

const CSS = `
.${CAMPAIGN_CUTSCENE.hudHiddenClass} .smc-hud, .${CAMPAIGN_CUTSCENE.hudHiddenClass} .smc-touch,
.${CAMPAIGN_CUTSCENE.hudHiddenClass} .smc-radio-hud { visibility: hidden !important; }
.smc-cut { position: absolute; inset: 0; overflow: hidden; pointer-events: auto; touch-action: none; user-select: none; -webkit-user-select: none; }
.smc-cut-bar { position: absolute; left: 0; right: 0; background: #000; }
.smc-cut-bar.top { top: 0; } .smc-cut-bar.bottom { bottom: 0; }
.smc-cut-title { position: absolute; left: 50%; top: 18%; transform: translateX(-50%); text-align: center; white-space: nowrap;
  color: #e6e9ec; text-shadow: 0 2px 6px #000; }
.smc-cut-title b { display: block; font-size: 30px; letter-spacing: 0.08em; font-weight: 600; }
.smc-cut-title small { display: block; font-size: 13px; letter-spacing: 0.22em; text-transform: uppercase; opacity: 0.85; }
.smc-cut-skip { position: absolute; right: calc(env(safe-area-inset-right, 0px) + 14px); top: calc(env(safe-area-inset-top, 0px) + 10px);
  display: flex; align-items: center; gap: 8px; padding: 4px 10px; font-size: 12px; letter-spacing: 0.06em; color: #e6e9ec;
  background: rgba(28, 31, 34, 0.55); border: 1px solid rgba(200, 205, 210, 0.25); opacity: 0.8; }
.smc-cut-skip.confirm { opacity: 1; border-color: #e6e9ec; }
.smc-cut-ring { width: 14px; height: 14px; border-radius: 50%; background: conic-gradient(#e6e9ec calc(var(--p, 0) * 1turn), rgba(255,255,255,0.15) 0); }
.smc-cut-fade { position: absolute; inset: 0; background: #000; pointer-events: none; }
`;

/** Graphics quality of the settings (CAMPAIGN_CUTSCENE.samplesPerSecond key) */
function qualityRate(cfg) {
  const q = getSettings()?.graphics?.quality;
  return cfg.samplesPerSecond[q] ?? cfg.samplesPerSecond.medium;
}

export class CutscenePlayer {
  /**
   * @param {object} o
   * @param {object} o.cutscene   cleanCutscene result
   * @param {object} o.ctx        sceneContext (see the file head)
   */
  constructor({ cutscene, ctx, cfg = CAMPAIGN_CUTSCENE }) {
    this.cs = cutscene;
    this.ctx = ctx;
    this.cfg = cfg;
    const half = Number.isFinite(ctx.arena?.size) && ctx.arena.size > 0 ? ctx.arena.size / 2 : 1;
    if (cutscene.units === 'arena' && !(ctx.arena?.size > 0)) console.warn('[crew] cutscene: arena size missing, units "arena" use 1 m');
    if (cutscene.arena && ctx.arena?.id && cutscene.arena !== ctx.arena.id) console.warn(`[crew] cutscene ${cutscene.id} is for ${cutscene.arena}, played on ${ctx.arena.id}`);
    this.route = bakeCutscene(cutscene, { half, samplesPerSecond: qualityRate(cfg) });
    this.cam = { px: 0, py: 0, pz: 0, lx: 0, ly: 0, lz: 0, fov: cutscene.fov };
    this.lastFov = -1;
    this.time = 0;
    this.endAt = this.route.seconds;   // [C114] end of the cutscene (moves while a dubbed line is still on air)
    this.voiced = false;               // [C114] a line of this cutscene got a voice
    this.started = false;
    this.done = false;
    this.skipped = false;
    this.skipAt = -1;
    this.nextSub = 0;
    this.hold = 0;              // seconds a skip key / pad button is held
    this.keysDown = 0;          // skip keys held now
    this.padHeld = true;        // a pad button held at the start does not count until released
    this.padDown = false;
    this.confirmUntil = -1;     // touch / click: "tap again to skip" shown until this time
    this.fadeQ = -1; this.titleQ = -1; this.holdQ = -1;
    this.restoreHud = null;
    this.offFrames = null;
    this.raf = 0;
    this.gate = null;
    this.resolve = null;
    this.finished = new Promise((r) => { this.resolve = r; });

    const layer = document.createElement('div');
    layer.className = 'smc-cut';
    layer.style.zIndex = String(cfg.zIndex);
    layer.style.display = 'none';
    const style = document.createElement('style');
    style.textContent = CSS;
    const barH = `${cfg.letterboxShare * 100}vh`;
    const top = document.createElement('div');
    top.className = 'smc-cut-bar top';
    top.style.height = barH;
    const bottom = document.createElement('div');
    bottom.className = 'smc-cut-bar bottom';
    bottom.style.height = barH;
    const title = document.createElement('div');
    title.className = 'smc-cut-title';
    if (cutscene.title) {
      const b = document.createElement('b');
      b.textContent = t(cutscene.title);
      title.appendChild(b);
    }
    if (cutscene.sub) {
      const s = document.createElement('small');
      s.textContent = t(cutscene.sub);
      title.appendChild(s);
    }
    const skip = document.createElement('div');
    skip.className = 'smc-cut-skip';
    const ring = document.createElement('span');
    ring.className = 'smc-cut-ring';
    const skipText = document.createElement('span');
    skip.append(ring, skipText);
    const fade = document.createElement('div');
    fade.className = 'smc-cut-fade';
    layer.append(style, top, bottom, title, skip, fade);
    ctx.root.appendChild(layer);
    this.layer = layer;
    this.titleEl = title;
    this.skipEl = skip;
    this.skipText = skipText;
    this.ringEl = ring;
    this.fadeEl = fade;
    this.#hint(false);
    // subtitles: a radio of its own in the bottom bar (the HUD radio is hidden meanwhile)
    this.radio = new Radio({ root: layer, data: ctx.data ?? null, save: ctx.save ?? null, placement: 'cutscene',
      base: ctx.base ?? PORTRAIT_IMAGE_BASE });

    this.onKeyDown = (e) => {
      if (!this.cfg.skipKeys.includes(e.code)) return;
      e.preventDefault();
      e.stopPropagation();   // Escape must not open the pause menu under the cutscene
      if (!e.repeat) this.keysDown++;
    };
    this.onKeyUp = (e) => {
      if (!this.cfg.skipKeys.includes(e.code)) return;
      e.preventDefault();
      e.stopPropagation();
      if (this.keysDown > 0) this.keysDown--;
      if (this.keysDown === 0) this.hold = 0;
    };
    this.onBlur = () => { this.keysDown = 0; this.hold = 0; };
    this.onPointer = (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.tap(e.pointerType === TOUCH);
    };
    this.loop = (now) => this.#selfFrame(now);
  }

  /** Shows the layer, hides the HUD, starts the frames */
  start() {
    if (this.started || this.done) return this.finished;
    this.started = true;
    this.layer.style.display = '';
    this.ctx.root.classList.add(this.cfg.hudHiddenClass);
    try { this.restoreHud = this.ctx.hideHud?.() ?? null; } catch (err) { console.warn('[crew] cutscene hideHud failed', err); }
    window.addEventListener('keydown', this.onKeyDown, true);
    window.addEventListener('keyup', this.onKeyUp, true);
    window.addEventListener('blur', this.onBlur);
    this.layer.addEventListener('pointerdown', this.onPointer);
    this.#pose();
    this.#visuals();
    if (typeof this.ctx.frames === 'function') {
      this.offFrames = this.ctx.frames((dt) => this.update(dt));
    } else {
      this.gate = createFrameGate();
      this.raf = requestAnimationFrame(this.loop);
    }
    return this.finished;
  }

  /** Playing (started, not done) */
  get active() { return this.started && !this.done; }

  /** Straight to the fade-out and the end */
  skip() {
    if (!this.active || this.skipAt >= 0) return;
    this.skipAt = this.time;
    this.skipped = true;
    this.radio.clear();
  }

  /**
   * A tap / click: the first one shows "tap again to skip" (CAMPAIGN_CUTSCENE.touchConfirmSeconds), the second skips.
   * (A mouse click works the same: one way for every pointer.)
   */
  tap() {
    if (!this.active) return;
    if (this.confirmUntil >= 0 && this.time <= this.confirmUntil) { this.skip(); return; }
    this.confirmUntil = this.time + this.cfg.touchConfirmSeconds;
    this.#hint(true);
  }

  /** Advances the cutscene one frame (host loop or the own one) */
  update(dt) {
    if (!this.active) return;
    const step = dt > 0 ? (dt > this.cfg.maxDt ? this.cfg.maxDt : dt) : 0;
    this.time += step;
    this.#pollPad();
    if (this.keysDown > 0 || this.padDown) {
      this.hold += step;
      if (this.hold >= this.cfg.skipHoldSeconds) this.skip();
    } else this.hold = 0;
    if (this.confirmUntil >= 0 && this.time > this.confirmUntil) { this.confirmUntil = -1; this.#hint(false); }
    // subtitles due now
    const subs = this.cs.subtitles;
    while (this.skipAt < 0 && this.nextSub < subs.length && subs[this.nextSub].at <= this.time) {
      this.radio.push(subs[this.nextSub]);
      this.nextSub++;
    }
    this.radio.update(step);
    this.#holdForVoice(step);
    this.#pose();
    this.#visuals();
    const c = this.cfg;
    const end = this.skipAt >= 0 ? this.skipAt + c.skipFadeSeconds + c.blackSeconds : this.endAt + c.blackSeconds;
    if (this.time >= end) this.#finish();
  }

  /**
   * [C114] The cutscene waits for its voice: while a dubbed line is still on air (or voiced lines wait in the queue) when the
   * fade-out should start, the end moves on - the camera rests at its last key, the fade-out starts once the radio is done
   * (at most CAMPAIGN_VOICE.cutsceneHoldMaxSec). Without the dub (no file / switched off) nothing changes.
   */
  #holdForVoice(step) {
    if (this.skipAt >= 0) return;
    const cur = this.radio.current;
    if (cur?.voice) this.voiced = true;
    const talking = (cur?.voice ?? 0) > 0 || (this.voiced && this.radio.pending > 0);
    const fadeStart = this.endAt - this.cs.fadeOut;
    if (!talking || this.time + step < fadeStart) return;
    if (this.endAt - this.route.seconds >= CAMPAIGN_VOICE.cutsceneHoldMaxSec) return;
    this.endAt = this.time + step + this.cs.fadeOut;
  }

  /** Camera of this frame onto ctx.camera */
  #pose() {
    const cam = this.ctx.camera;
    if (!cam) return;
    const s = sampleCutscene(this.route, this.time < this.route.seconds ? this.time : this.route.seconds, this.cam);
    cam.position.set(s.px, s.py, s.pz);
    cam.lookAt(s.lx, s.ly, s.lz);
    const fov = Math.round(s.fov * 100) / 100;
    if (fov !== this.lastFov && 'fov' in cam) {
      this.lastFov = fov;
      cam.fov = fov;
      cam.updateProjectionMatrix?.();
    }
  }

  /** Fade, title, hold ring */
  #visuals() {
    const c = this.cfg, cs = this.cs;
    let black;
    if (this.skipAt >= 0) black = clamp01((this.time - this.skipAt) / c.skipFadeSeconds);
    else {
      const fin = cs.fadeIn > 0 ? 1 - clamp01(this.time / cs.fadeIn) : 0;
      const fout = cs.fadeOut > 0 ? clamp01((this.time - (this.endAt - cs.fadeOut)) / cs.fadeOut) : (this.time >= this.endAt ? 1 : 0);   // [C114] endAt
      black = fin > fout ? fin : fout;
    }
    this.#opacity('fadeEl', 'fadeQ', black);
    const fadeT = cs.fadeIn > 0 ? cs.fadeIn : 1;
    this.#opacity('titleEl', 'titleQ', this.skipAt >= 0 ? 0 : clamp01((TITLE_SECONDS - this.time) / fadeT) * clamp01(this.time / fadeT + 0.001));
    const p = Math.round(clamp01(this.hold / c.skipHoldSeconds) * OPACITY_STEPS);
    if (p !== this.holdQ) {
      this.holdQ = p;
      this.ringEl.style.setProperty('--p', String(p / OPACITY_STEPS));
    }
  }

  #opacity(el, field, v) {
    const q = Math.round(v * OPACITY_STEPS);
    if (q === this[field]) return;
    this[field] = q;
    this[el].style.opacity = String(q / OPACITY_STEPS);
  }

  /** Skip hint: "hold to skip" / "tap again to skip" */
  #hint(confirm) {
    this.skipEl.classList.toggle('confirm', confirm);
    this.skipText.textContent = t(confirm ? 'campaign.cutscene.skipConfirm' : 'campaign.cutscene.skipHold');
  }

  #pollPad() {
    if (typeof navigator === 'undefined' || !navigator.getGamepads) return;
    const pads = navigator.getGamepads();
    let any = false;
    const btns = this.cfg.skipPadButtons;
    for (let i = 0; i < pads.length && !any; i++) {
      const p = pads[i];
      if (!p || !p.connected) continue;
      for (let b = 0; b < btns.length; b++) if (p.buttons[btns[b]]?.pressed) { any = true; break; }
    }
    if (!any) this.padHeld = false;
    this.padDown = any && !this.padHeld;
  }

  #selfFrame(now) {
    if (!this.active) return;
    this.raf = requestAnimationFrame(this.loop);
    if (!this.gate.shouldRender(now)) return;
    this.update(this.gate.dt);
    if (!this.active) return;
    try {
      if (typeof this.ctx.render === 'function') this.ctx.render();
      else this.ctx.renderer?.render?.(this.ctx.scene, this.ctx.camera);
    } catch (err) {
      console.warn('[crew] cutscene render failed', err);
      this.skip();
    }
  }

  #finish() {
    if (this.done) return;
    this.done = true;
    this.resolve({ played: true, skipped: this.skipped });
    this.dispose();
  }

  /** Removes the layer and the listeners, shows the HUD again (also when stopped from outside: the promise resolves skipped) */
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    if (!this.done) { this.done = true; this.resolve({ played: this.started, skipped: true }); }
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.offFrames?.();
    this.offFrames = null;
    window.removeEventListener('keydown', this.onKeyDown, true);
    window.removeEventListener('keyup', this.onKeyUp, true);
    window.removeEventListener('blur', this.onBlur);
    this.layer?.removeEventListener('pointerdown', this.onPointer);
    this.ctx.root?.classList.remove(this.cfg.hudHiddenClass);
    try { this.restoreHud?.(); } catch (err) { console.warn('[crew] cutscene restoreHud failed', err); }
    this.restoreHud = null;
    this.radio?.dispose();
    this.radio = null;
    this.layer?.remove();
    this.layer = null;
  }
}

/**
 * Plays a cutscene (C92's hook): loads data/campaign/cutscenes/<id>.json, plays it in the scene context, resolves when it ends
 * or is skipped. Never rejects: missing / bad data resolves at once with played false (the mission goes on).
 * opts.onStart(player) = the running player (tests, the arena's pause: player.dispose() stops it).
 */
export async function playCutscene(id, sceneContext, { onStart = null, cutscene = null } = {}) {
  let cs = cutscene;
  if (!cs) {
    const res = await loadCutscene(id);
    if (res.problems.length) console.warn('[crew] cutscene:', res.problems.join('; '));
    cs = res.cutscene;
  }
  if (!cs || !sceneContext?.root) return { played: false, skipped: false };
  const player = new CutscenePlayer({ cutscene: cs, ctx: sceneContext });
  const done = player.start();
  onStart?.(player);
  return done;
}
