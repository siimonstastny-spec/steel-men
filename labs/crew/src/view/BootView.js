// STEEL MEN: Crew - picture of the cockpit start-up (block C9): an overlay of DOM layers above the arena (HUD / cockpit stay
// below): the viewport shutter (two armour plates) closed at first, the steps of the start with their lamps, the diagnostics
// (the real parts of the loadout light up green), the energy split, a bar; then the shutter opens. The same overlay shows the
// shutdown (lights go out, alarm when destroyed, the shutter closes). Logic is src/game/BootSequence.js; this class only draws
// its `model` and feeds it time. Follows the graphics settings (effectScale: full = scanlines + glow + pulses, mid = no scanlines /
// glow, low = no animation), works on a phone in landscape and on a PC. dispose() removes the DOM, listeners and timers.
//
//   const view = new BootView(containerEl, boot, { t });   // boot = BootSequence; container: the arena root (position: absolute / relative)
//   await boot.finish();                                   // the shutter has opened (the overlay hides itself)
//   await boot.shutdown('destroyed');                      // the overlay wakes up by itself and plays the shutdown
//   view.dispose();
//
// It also publishes the dashboard light level as the CSS variable --smb-lights (0..1) on the container: the HUD / cockpit layers may use
// it (opacity: var(--smb-lights)) to come on gradually. Removed again in dispose().
//
// Block C19: with a 3D cockpit attached (attachScene(view)) the armour is the cockpit model's shutter (view.setShutter 0 open .. 1
// closed) and the cabin lights / instrument screens come on step by step (view.setCockpitPower); the DOM plates go away (once the
// arena has drawn its first picture: sceneDrawn()) and the panel becomes see-through text in a corner, so the plates stay visible.
// Without a scene (dev page, before the arena view exists) the DOM plates are the armour, as before.
// Block C39: the dark DOM plates stay until the target's real cockpit is laid out (target.cockpitReady) and drawn with its
// shutter still closed; a cockpit that comes later (or never) leaves the darkness, which then opens as the DOM shutter.
// The target's shutterSpec (cockpit layout) sets the shutter times of the sequence (boot.setShutterTiming).
//
//   bootView.attachScene(arenaView, { onChange: () => { needsDraw = true; }, drawn: false });   // values pushed at once
//   bootView.sceneDrawn();                                                                    // after the arena's first draw
import { BOOT_PHASE, BOOT_VIEW } from '../config.js';
import { effectScale, onGraphicsChange } from '../core/Graphics.js';
import { BOOT_PART, BOOT_STATE } from '../game/BootSequence.js';

const MS = 1000;
const PERCENT = 100;
const LIGHT_DECIMALS = 100;

const CSS = `
.smb-root { position: absolute; inset: 0; z-index: ${BOOT_VIEW.zIndex}; overflow: hidden; font-family: inherit; color: #e6e9ec;
  font-size: ${BOOT_VIEW.fontPx}px; user-select: none; -webkit-user-select: none; touch-action: none; cursor: pointer; }
.smb-root[hidden] { display: none; }
.${BOOT_VIEW.containerClass} ${BOOT_VIEW.hideWhileBooting} { visibility: hidden; }
.smb-plate { position: absolute; left: 0; right: 0; height: 50.5%; background: ${BOOT_VIEW.shutterColor};
  background-image: repeating-linear-gradient(90deg, rgba(255,255,255,0.03) 0 2px, rgba(0,0,0,0.06) 2px 6px), linear-gradient(180deg, #232930, ${BOOT_VIEW.shutterColor}); will-change: transform; }
.smb-plate.top { top: 0; border-bottom: 3px solid ${BOOT_VIEW.shutterEdge}; }
.smb-plate.bot { bottom: 0; border-top: 3px solid ${BOOT_VIEW.shutterEdge}; background-image: repeating-linear-gradient(90deg, rgba(255,255,255,0.03) 0 2px, rgba(0,0,0,0.06) 2px 6px), linear-gradient(0deg, #232930, ${BOOT_VIEW.shutterColor}); }
.smb-panel { position: absolute; left: 50%; top: 50%; width: min(94vw, 880px); transform: translate(-50%, -50%); box-sizing: border-box;
  display: flex; flex-direction: column; gap: 10px; padding: 12px 16px; }
.smb-title { text-transform: uppercase; letter-spacing: 0.22em; font-size: 0.9em; color: ${BOOT_VIEW.accent}; }
.smb-cols { display: grid; grid-template-columns: minmax(150px, 5fr) minmax(190px, 6fr); gap: 16px; align-items: start; }
.smb-steps { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 5px; }
.smb-step { display: grid; grid-template-columns: 14px 1fr auto; gap: 8px; align-items: center; padding: 3px 6px; border-left: 2px solid #3d4650; color: #6e7882;
  text-transform: uppercase; letter-spacing: 0.08em; font-size: 0.85em; }
.smb-led { width: 10px; height: 10px; border-radius: 50%; background: #2a3138; border: 1px solid #4a5560; }
.smb-step.active { color: #e6e9ec; border-left-color: ${BOOT_VIEW.accent}; }
.smb-step.active .smb-led { background: ${BOOT_VIEW.accent}; box-shadow: 0 0 8px ${BOOT_VIEW.accent}; }
.smb-step.done { color: #c9d4dc; border-left-color: ${BOOT_VIEW.ok}; }
.smb-step.done .smb-led { background: ${BOOT_VIEW.ok}; border-color: ${BOOT_VIEW.ok}; }
.smb-step.warn { color: ${BOOT_VIEW.warn}; border-left-color: ${BOOT_VIEW.warn}; }
.smb-step.warn .smb-led { background: ${BOOT_VIEW.warn}; border-color: ${BOOT_VIEW.warn}; }
.smb-step.failed { color: ${BOOT_VIEW.bad}; border-left-color: ${BOOT_VIEW.bad}; }
.smb-step.failed .smb-led { background: ${BOOT_VIEW.bad}; border-color: ${BOOT_VIEW.bad}; }
.smb-diag { display: flex; flex-direction: column; gap: 8px; }
.smb-mech { display: grid; grid-template-columns: 1fr 1.3fr 1fr; grid-template-areas: "armL torso armR" ". legs ."; gap: 5px; }
.smb-part { display: flex; flex-direction: column; gap: 1px; padding: 4px 6px; border: 1px solid #3d4650; background: rgba(20, 24, 29, 0.8); min-height: 40px; box-sizing: border-box; color: #6e7882; }
.smb-part[data-slot="armL"] { grid-area: armL; } .smb-part[data-slot="torso"] { grid-area: torso; }
.smb-part[data-slot="armR"] { grid-area: armR; } .smb-part[data-slot="legs"] { grid-area: legs; }
.smb-part-slot { font-size: 0.7em; text-transform: uppercase; letter-spacing: 0.1em; opacity: 0.8; }
.smb-part-name { font-size: 0.85em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.smb-part.checking { border-color: ${BOOT_VIEW.accent}; color: #e6e9ec; }
.smb-part.ok { border-color: ${BOOT_VIEW.ok}; color: #d6f5da; background: rgba(40, 90, 50, 0.35); box-shadow: inset 0 0 10px rgba(95, 209, 107, 0.25); }
.smb-part.warn { border-color: ${BOOT_VIEW.warn}; color: #ffe2b3; background: rgba(110, 76, 20, 0.35); }
.smb-part.bad { border-color: ${BOOT_VIEW.bad}; color: #ffc9c2; background: rgba(120, 30, 24, 0.4); }
.smb-energy { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; opacity: 0; }
.smb-energy.on { opacity: 1; }
.smb-energy-item { display: flex; flex-direction: column; gap: 2px; font-size: 0.7em; text-transform: uppercase; letter-spacing: 0.08em; color: #8f9aa5; }
.smb-energy-bar { height: 6px; background: rgba(255,255,255,0.12); position: relative; overflow: hidden; }
.smb-energy-fill { position: absolute; inset: 0; background: ${BOOT_VIEW.accent}; transform-origin: 0 50%; }
.smb-bar { height: 8px; background: rgba(255,255,255,0.12); position: relative; overflow: hidden; border: 1px solid #3d4650; }
.smb-bar-fill { position: absolute; inset: 0; background: ${BOOT_VIEW.accent}; transform-origin: 0 50%; box-shadow: 0 0 10px ${BOOT_VIEW.accent}; }
.smb-msg { min-height: 1.4em; font-size: 0.85em; letter-spacing: 0.06em; text-transform: uppercase; color: #aab4be; }
.smb-msg.warn { color: ${BOOT_VIEW.warn}; } .smb-msg.bad { color: ${BOOT_VIEW.bad}; }
.smb-hint { font-size: 0.7em; letter-spacing: 0.1em; text-transform: uppercase; color: #6e7882; min-height: 1.2em; }
.smb-lamps { position: absolute; left: 50%; bottom: max(8px, env(safe-area-inset-bottom)); transform: translateX(-50%); display: flex; gap: 6px; }
.smb-lamp { width: 14px; height: 5px; background: #20262c; border: 1px solid #3d4650; }
.smb-lamp.on { background: ${BOOT_VIEW.accent}; border-color: ${BOOT_VIEW.accent}; }
.smb-scan { position: absolute; inset: 0; pointer-events: none; display: none;
  background: repeating-linear-gradient(0deg, rgba(0,0,0,0) 0 2px, rgba(0,0,0,0.18) 2px 3px); }
.smb-alarm-tint { position: absolute; inset: 0; pointer-events: none; opacity: 0; background: radial-gradient(ellipse at center, rgba(255, 40, 30, 0) 30%, rgba(255, 40, 30, 0.55) 100%); }
.smb-root.smb-alarm .smb-alarm-tint { opacity: 1; }
.smb-fx-full .smb-scan { display: block; }
.smb-fx-full .smb-step.active .smb-led, .smb-fx-mid .smb-step.active .smb-led { animation: smb-blink 0.8s steps(2, jump-none) infinite; }
.smb-fx-full .smb-step.stall .smb-led, .smb-fx-mid .smb-step.stall .smb-led { animation: smb-blink 0.35s steps(2, jump-none) infinite; }
.smb-fx-full .smb-root.smb-alarm .smb-alarm-tint, .smb-fx-full.smb-alarm .smb-alarm-tint, .smb-fx-mid.smb-alarm .smb-alarm-tint { animation: smb-alarm 0.7s ease-in-out infinite alternate; }
@keyframes smb-blink { 0% { opacity: 1; } 100% { opacity: 0.25; } }
@keyframes smb-alarm { 0% { opacity: 0.2; } 100% { opacity: 1; } }
.smb-dark .smb-plate { background: ${BOOT_VIEW.darkColor}; background-image: none; border: 0; }
.smb-3d .smb-plate, .smb-3d .smb-scan { display: none; }
.smb-3d .smb-panel { left: max(10px, env(safe-area-inset-left)); top: max(8px, env(safe-area-inset-top)); transform: none;
  width: min(44vw, ${BOOT_VIEW.scenePanelMaxPx}px); gap: 6px; padding: 4px 6px; font-size: 0.85em; text-shadow: 0 1px 2px #000, 0 0 6px rgba(0, 0, 0, 0.85); }
.smb-3d .smb-cols { grid-template-columns: 1fr; gap: 8px; }
.smb-3d .smb-step { border-left-color: rgba(61, 70, 80, 0.6); }
.smb-3d .smb-part { background: rgba(10, 12, 15, 0.3); min-height: 0; }
@media (max-width: 700px) { .smb-cols { grid-template-columns: 1fr; } }
@media (max-height: 520px) { .smb-panel { gap: 6px; padding: 6px 12px; } .smb-cols { gap: 10px; } .smb-step { padding: 1px 6px; } .smb-part { min-height: 32px; padding: 2px 6px; } .smb-title { font-size: 0.8em; } }
`;

const el = (tag, cls, parent, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  if (parent) parent.appendChild(e);
  return e;
};

export class BootView {
  /**
   * @param {HTMLElement} container  the arena root (the overlay fills it)
   * @param {import('../game/BootSequence.js').BootSequence} boot
   * @param {{ t?: (key: string, params?: object) => string, expectScene?: boolean }} [options]  expectScene (C19): a 3D cockpit will be
   *   attached (the arena): until then the plates are plain darkness (the cabin is off), not armour - the armour is the 3D shutter
   */
  constructor(container, boot, { t = (k) => k, expectScene = false } = {}) {
    this.container = container;
    this.boot = boot;
    this.t = t;
    this.disposed = false;
    this.raf = 0;
    this.last = 0;
    this.lastLights = -1;
    this.shownPhase = null;
    this.cache = new Map();           // node -> last text (writes only on change)
    this.partNodes = [];
    this.partKey = '';
    this.energyDone = false;
    this.fx = 'full';
    this.scene = null;                // [C19] 3D cockpit (setShutter / setCockpitPower), null = the DOM plates are the armour
    this.onSceneChange = null;
    this.sceneShutter = -1;           // last values pushed to the scene (pushes only on change)
    this.scenePower = -1;

    const root = el('div', expectScene ? 'smb-root smb-dark' : 'smb-root');
    this.root = root;
    root.appendChild(el('style', null, null, CSS));
    this.plateTop = el('div', 'smb-plate top', root);
    this.plateBot = el('div', 'smb-plate bot', root);
    this.panel = el('div', 'smb-panel', root);
    el('div', 'smb-title', this.panel, t('boot.title'));
    const cols = el('div', 'smb-cols', this.panel);
    this.stepList = el('ul', 'smb-steps', cols);
    this.stepNodes = boot.model.steps.map((s) => {
      const li = el('li', 'smb-step', this.stepList);
      el('span', 'smb-led', li);
      el('span', 'smb-step-name', li, t(`boot.step.${s.id}`));
      return { li, pct: el('span', 'smb-step-pct', li, '') };
    });
    const diag = el('div', 'smb-diag', cols);
    this.mech = el('div', 'smb-mech', diag);
    this.energy = el('div', 'smb-energy', diag);
    this.energyFills = ['shield', 'weapons', 'move'].map((k) => {
      const item = el('div', 'smb-energy-item', this.energy);
      el('span', null, item, t(`boot.energy.${k}`));
      const bar = el('div', 'smb-energy-bar', item);
      return el('div', 'smb-energy-fill', bar);
    });
    const bar = el('div', 'smb-bar', this.panel);
    this.barFill = el('div', 'smb-bar-fill', bar);
    this.msg = el('div', 'smb-msg', this.panel, '');
    this.hint = el('div', 'smb-hint', this.panel, '');
    this.lamps = el('div', 'smb-lamps', root);
    this.lampNodes = Array.from({ length: BOOT_VIEW.lightCount }, () => el('span', 'smb-lamp', this.lamps));
    el('div', 'smb-scan', root);
    el('div', 'smb-alarm-tint', root);
    container.appendChild(root);
    container.classList.add(BOOT_VIEW.containerClass);   // [C19] the HUD stats under the corner panel hide while the overlay is shown

    // tap / any key skips the animation once everything is loaded
    this.onSkip = () => { if (!this.disposed) this.boot.skip(); };
    root.addEventListener('pointerdown', this.onSkip);
    window.addEventListener('keydown', this.onSkip);

    this.#applyFx();
    this.offGraphics = onGraphicsChange(() => this.#applyFx());
    this.tick = (now) => { this.raf = 0; this.#tick(now); };   // only the rAF callback clears the id (the interval tick must not start a second chain)
    this.timer = setInterval(() => this.#tick(performance.now()), BOOT_VIEW.intervalMs);   // also runs in a hidden tab
    this.#tick(performance.now());
  }

  /** Graphics settings: full effects / mid / none (class on the root; CSS decides) */
  #applyFx() {
    const s = effectScale();
    const fx = s >= BOOT_VIEW.fxFull ? 'full' : (s >= BOOT_VIEW.fxMid ? 'mid' : 'low');
    this.fx = fx;
    this.root.className = this.root.className.replace(/\bsmb-fx-\w+/g, '').trim();
    this.root.classList.add(`smb-fx-${fx}`);
  }

  /**
   * [C19] The 3D cockpit takes over the armour: target.setShutter(0 open .. 1 closed) and target.setCockpitPower(0..1) follow the
   * sequence from now on (the current values are pushed at once); onChange() is called after every push (the arena redraws).
   * drawn = the arena has already drawn the cockpit (a new round): the DOM plates go at once, else after sceneDrawn().
   * @param {{ setShutter: (k: number) => void, setCockpitPower: (k: number) => void }} target  the ArenaView
   * @param {{ onChange?: () => void, drawn?: boolean }} [o]
   */
  attachScene(target, { onChange = null, drawn = false } = {}) {
    if (this.disposed) return;
    this.scene = target;
    this.onSceneChange = onChange;
    this.sceneShutter = -1;
    this.scenePower = -1;
    this.boot.setShutterTiming?.(target.shutterSpec);   // [C39] the opening of the cockpit's layout
    this.#pushScene(this.boot.model);
    if (drawn) this.sceneDrawn();
  }

  /**
   * [C19] The arena has drawn the (closed) 3D cockpit: the DOM plates are no longer needed, the panel turns into corner text.
   * [C39] Only while the shutter is still fully closed and the target says its real cockpit is laid out (cockpitReady,
   * when it has the flag); otherwise the dark DOM plates stay (they open as the shutter when no model came in time).
   * Returns true when the 3D cockpit took over.
   */
  sceneDrawn() {
    const target = this.scene;
    if (!target || this.disposed) return false;
    if (this.root.classList.contains('smb-3d')) return true;
    if (target.cockpitReady === false || this.boot.model.shutter !== 0 || this.boot.phase === BOOT_PHASE.OPEN) return false;
    this.boot.setShutterTiming?.(target.shutterSpec);   // [C39] the model that loaded may be a fallback of another layout
    this.root.classList.add('smb-3d');
    return true;
  }

  /** [C19] Shutter and cabin power of the 3D cockpit from the model (no allocation; pushes only changed values) */
  #pushScene(m) {
    const target = this.scene;
    if (!target) return;
    let closed = 1 - m.shutter;
    if (this.fx === 'low' && closed > 0 && closed < 1) {   // fewer redraws: the shutter moves in a few steps, it still opens fully
      closed = Math.ceil(closed * BOOT_VIEW.lowFxShutterSteps) / BOOT_VIEW.lowFxShutterSteps;
    }
    let power = m.lights;
    if (m.phase === BOOT_PHASE.LOADING) {   // the cabin comes on step by step: share of the steps that are through
      let through = 0;
      for (let i = 0; i < m.steps.length; i++) if (m.steps[i].state === BOOT_STATE.DONE || m.steps[i].state === BOOT_STATE.WARN) through++;
      power = m.steps.length > 0 ? through / m.steps.length : m.lights;
    }
    closed = Math.round(closed * BOOT_VIEW.scenePrecision) / BOOT_VIEW.scenePrecision;
    power = Math.round(power * BOOT_VIEW.scenePrecision) / BOOT_VIEW.scenePrecision;
    let changed = false;
    if (closed !== this.sceneShutter) { this.sceneShutter = closed; target.setShutter(closed); changed = true; }
    if (power !== this.scenePower) { this.scenePower = power; target.setCockpitPower(power); changed = true; }
    if (changed) this.onSceneChange?.();
  }

  #text(node, value) {
    if (this.cache.get(node) === value) return;
    this.cache.set(node, value);
    node.textContent = value;
  }

  #tick(now) {
    if (this.disposed) return;
    const phase = this.boot.phase;
    const active = phase === BOOT_PHASE.LOADING || phase === BOOT_PHASE.READY || phase === BOOT_PHASE.OPENING || phase === BOOT_PHASE.SHUTDOWN;
    if (!active) {
      if (this.shownPhase !== phase) { this.boot.update(0); this.#render(); }   // once per change: OPEN hides the overlay, FAILED shows the fault, OFF keeps the last picture
      this.last = 0;
      return;
    }
    if (this.last > 0 && now - this.last < BOOT_VIEW.rafMinMs) { this.#schedule(); return; }
    const dt = this.last > 0 ? (now - this.last) / MS : 0;
    this.last = now;
    this.boot.update(dt);
    this.#render();
    this.#schedule();
  }

  #schedule() {
    if (!this.raf && !this.disposed) this.raf = requestAnimationFrame(this.tick);
  }

  // ---------------------------------------------------------------------------------------------------------------- drawing

  #render() {
    const m = this.boot.model;
    const t = this.t;
    const hidden = m.phase === BOOT_PHASE.OPEN;
    this.shownPhase = m.phase;
    this.#pushScene(m);   // [C19] before hiding: the open state (shutter 0, power 1) reaches the 3D cockpit too
    if (this.root.hidden !== hidden) {
      this.root.hidden = hidden;
      this.container.classList.toggle(BOOT_VIEW.containerClass, !hidden);   // [C19] HUD stats come back with the open shutter
      if (hidden) { this.container.style.setProperty('--smb-lights', '1'); this.lastLights = 1; }
    }
    if (hidden) return;
    this.root.hidden = false;
    this.root.classList.toggle('smb-alarm', m.alarm);
    // shutter plates and panel
    const shift = m.shutter * PERCENT;
    this.plateTop.style.transform = `translateY(${-shift}%)`;
    this.plateBot.style.transform = `translateY(${shift}%)`;
    this.panel.style.opacity = String(Math.max(0, 1 - m.shutter * 2.5));
    // dashboard lights for the layers below
    const lights = Math.round(m.lights * LIGHT_DECIMALS) / LIGHT_DECIMALS;
    if (lights !== this.lastLights) { this.lastLights = lights; this.container.style.setProperty('--smb-lights', String(lights)); }
    const lit = Math.round(m.lights * this.lampNodes.length);
    for (let i = 0; i < this.lampNodes.length; i++) this.lampNodes[i].classList.toggle('on', i < lit);
    // steps
    for (let i = 0; i < this.stepNodes.length; i++) {
      const s = m.steps[i];
      const n = this.stepNodes[i];
      const cls = `smb-step ${s.state}${s.stalled ? ' stall' : ''}`;
      if (n.li.className !== cls) n.li.className = cls;
      const pct = s.state === BOOT_STATE.DONE ? 'OK' : (s.state === BOOT_STATE.WARN ? '!' : (s.state === BOOT_STATE.FAILED ? 'X'
        : (s.state === BOOT_STATE.ACTIVE ? `${Math.floor(s.progress * PERCENT)}%` : '')));
      this.#text(n.pct, pct);
    }
    this.#renderParts(m);
    this.barFill.style.transform = `scaleX(${m.progress})`;
    // message and hint
    let msg = '';
    let kind = '';
    if (m.phase === BOOT_PHASE.FAILED) { msg = t('boot.failed', { step: t(`boot.step.${m.errorStep}`), error: m.error ?? '' }); kind = 'bad'; }
    else if (m.phase === BOOT_PHASE.SHUTDOWN || m.phase === BOOT_PHASE.OFF) { msg = t(`boot.shutdown.${m.reason}`); kind = m.alarm ? 'bad' : 'warn'; }
    else if (m.stalled) { msg = t(m.stallCycles % 2 === 1 ? 'boot.stalled' : 'boot.stalled2'); kind = 'warn'; }
    else if (m.steps.some((s) => s.state === BOOT_STATE.WARN)) { msg = t('boot.degraded'); kind = 'warn'; }   // before "ready": a start with a failed optional step says so
    else if (m.phase === BOOT_PHASE.READY || m.phase === BOOT_PHASE.OPENING) msg = t('boot.ready');
    this.#text(this.msg, msg);
    const cls = `smb-msg ${kind}`.trim();
    if (this.msg.className !== cls) this.msg.className = cls;
    this.#text(this.hint, m.skippable ? t('boot.skip') : '');
  }

  /** The parts of the diagnostics (built when the data arrives or changes) and their states */
  #renderParts(m) {
    const key = m.parts.map((p) => `${p.slot}|${p.name}|${p.hp}`).join(';');
    if (key !== this.partKey) {
      this.partKey = key;
      this.mech.textContent = '';
      this.cache.clear();
      this.partNodes = m.parts.map((p) => {
        const node = el('div', 'smb-part', this.mech);
        node.dataset.slot = p.slot;
        el('span', 'smb-part-slot', node, this.#slotLabel(p.slot));
        el('span', 'smb-part-name', node, p.name);
        return node;
      });
    }
    for (let i = 0; i < this.partNodes.length; i++) {
      const cls = `smb-part ${m.parts[i].state}`;
      if (this.partNodes[i].className !== cls) this.partNodes[i].className = cls;
    }
    const allOn = m.parts.length > 0 && m.parts.every((p) => p.state !== BOOT_PART.OFF && p.state !== BOOT_PART.CHECKING);
    const showEnergy = !!m.energy && allOn && m.phase !== BOOT_PHASE.SHUTDOWN && m.phase !== BOOT_PHASE.OFF;
    this.energy.classList.toggle('on', showEnergy);
    if (m.energy && !this.energyDone) {
      this.energyDone = true;
      const e = m.energy;
      this.energyFills[0].style.transform = `scaleX(${e.shield})`;
      this.energyFills[1].style.transform = `scaleX(${e.weapons})`;
      this.energyFills[2].style.transform = `scaleX(${e.move})`;
    }
  }

  #slotLabel(slot) {
    const key = `loadout.slot.${slot}`;
    const s = this.t(key);
    return s === key ? slot : s;
  }

  /** Removes the overlay, its listeners, timers and the --smb-lights variable */
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    clearInterval(this.timer);
    cancelAnimationFrame(this.raf);
    this.root.removeEventListener('pointerdown', this.onSkip);
    window.removeEventListener('keydown', this.onSkip);
    this.offGraphics?.();
    this.container.style.removeProperty('--smb-lights');
    this.container.classList.remove(BOOT_VIEW.containerClass);   // [C19]
    this.root.remove();
    this.cache.clear();
    this.partNodes = [];
    this.scene = null;   // [C19] the arena view keeps its last shutter / power (the next sequence or the open cockpit takes over)
    this.onSceneChange = null;
  }
}
