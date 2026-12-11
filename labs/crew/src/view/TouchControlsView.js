// STEEL MEN: Crew - faint outlines of the touch zones (they sit over the cockpit levers and triggers, the cockpit does
// the rest) and the floating joystick. Shown only once touch is in use. Reads TouchSource.view and the control layout.

import { el } from './dom.js';
import { STORAGE_PREFIX, TOUCH_HINT } from '../config.js';
import { ControlRings } from './cockpit/ControlRings.js';

const HINT_KEY = STORAGE_PREFIX + TOUCH_HINT.storageKey;

function hintSeen() {
  try { return localStorage.getItem(HINT_KEY) === '1'; } catch { return false; }
}

function rememberHint() {
  try { localStorage.setItem(HINT_KEY, '1'); } catch { /* storage blocked: the hint shows again next time */ }
}

function placeCircle(e, c, r = c.r) {
  e.style.left = `${c.x - r}px`;
  e.style.top = `${c.y - r}px`;
  e.style.width = `${r * 2}px`;
  e.style.height = `${r * 2}px`;
}

export class TouchControlsView {
  /**
   * @param {HTMLElement} parent arena root
   * @param {object} touchView   TouchSource.view
   * @param {object} layout      control layout (controlLayout.js)
   * @param {(key: string) => string} t
   */
  constructor(parent, touchView, layout, t) {
    this.tv = touchView;
    this.layout = layout;
    this.t = t;
    this.rings = null;          // [C32] control targets (HUD levels light / clear)
    this.root = el('div', 'smc-touch', parent);
    this.joyHint = el('div', 'smc-joy-hint', this.root);
    this.fireLeft = el('div', 'smc-zone', this.root, t('arena.touch.fireLeft'));
    this.fireRight = el('div', 'smc-zone', this.root, t('arena.touch.fireRight'));
    this.center = el('div', 'smc-zone', this.root, t('arena.touch.center'));
    this.pause = el('div', 'smc-zone', this.root, t('arena.touch.pause'));
    // [C60] service context button: shown only while TouchSource offers it (view.serviceAvail)
    this.service = el('div', 'smc-zone smc-zone-service', this.root, t('arena.touch.service'));
    this.service.style.display = 'none';
    this.joyBase = el('div', 'smc-joy-base', this.root);
    this.joyKnob = el('div', 'smc-joy-knob', this.root);
    // first-play hint "2x tap and hold = fire" (inline styles: the arena stylesheet is not part of this block)
    this.hint = el('div', 'smc-dt-hint', this.root, t('arena.touch.doubleTapHint'));
    const hs = this.hint.style;
    hs.position = 'absolute';
    hs.left = '50%';
    hs.top = `${TOUCH_HINT.topShare * 100}%`;
    hs.transform = 'translateX(-50%)';
    hs.maxWidth = '80%';
    hs.padding = '4px 12px';
    hs.borderRadius = '12px';
    hs.background = 'rgba(0, 0, 0, 0.35)';
    hs.color = 'rgba(230, 233, 236, 0.85)';
    hs.fontSize = `${TOUCH_HINT.fontPx}px`;
    hs.textAlign = 'center';
    hs.pointerEvents = 'none';
    hs.display = 'none';
    this.hintState = hintSeen() ? 'done' : 'idle';   // idle -> showing -> done
    this.hintEnd = 0;
    this.shown = false;
    this.last = { joy: null, kx: 1e9, ky: 1e9, bx: 1e9, by: 1e9, sprint: null, fl: null, fr: null, c: null, p: null,
      sa: null, sv: null };   // [C60] service offered / held
    this.setVisible(false);
  }

  setVisible(on) {
    this.shown = on;
    this.root.classList.toggle('smc-on', on);
  }

  /**
   * [C32] HUD level: 'full' = today's zone outlines (the mask console's levers do the rest); 'light' / 'clear' =
   * control targets of the faction's style on the glass instead of the joystick zone outline.
   * @param {string} level  'full' | 'light' | 'clear'
   * @param {{ sim: object, glass: { glow: string, ring: string }, tier: string }} opts
   */
  setHudLevel(level, opts) {
    const glass = level !== 'full';
    // [C37] another glass style (cockpit set switch: shape / colour) rebuilds the targets
    if (this.rings && (!glass || opts.glass !== this.ringStyle)) {
      this.rings.dispose();
      this.rings = null;
    }
    if (glass && !this.rings) {
      this.rings = new ControlRings(this.root, this.t, opts.sim, opts.glass, opts.tier, this.joyBase);
      this.rings.layout(this.layout);
    }
    this.ringStyle = glass ? opts.glass : null;
    this.joyHint.style.display = glass ? 'none' : '';
  }

  /** Layout changed (resize, settings) */
  resize() {
    const L = this.layout;
    placeCircle(this.joyHint, L.moveLever, L.joystickRadius);
    placeCircle(this.fireLeft, L.fireLeft);
    placeCircle(this.fireRight, L.fireRight);
    // the big L / R buttons exist only with settings.controls.touchFireButtons (the console triggers stay)
    this.fireLeft.style.display = this.fireRight.style.display = L.fireButtons ? '' : 'none';
    placeCircle(this.center, L.centerTorso);
    placeCircle(this.pause, L.pause);
    if (L.service) placeCircle(this.service, L.service);   // [C60]
    const r = L.joystickRadius;
    this.joyBase.style.width = this.joyBase.style.height = `${r * 2}px`;
    const k = r * L.joystickKnobShare;
    this.joyKnob.style.width = this.joyKnob.style.height = `${k}px`;
    this.knobHalf = k / 2;
    this.last.bx = this.last.kx = 1e9;
    this.rings?.layout(L);
  }

  update() {
    if (!this.shown) return;
    const tv = this.tv;
    const s = this.last;
    if (this.hintState !== 'done') this.updateHint(tv);
    this.rings?.update(performance.now());
    if (tv.joystick !== s.joy) {
      s.joy = tv.joystick;
      this.joyBase.style.visibility = tv.joystick ? 'visible' : 'hidden';
      this.joyKnob.style.visibility = tv.joystick ? 'visible' : 'hidden';
      this.joyHint.style.visibility = tv.joystick ? 'hidden' : 'visible';
    }
    if (tv.joystick) {
      const r = this.layout.joystickRadius;
      if (tv.baseX !== s.bx || tv.baseY !== s.by) {
        s.bx = tv.baseX; s.by = tv.baseY;
        this.joyBase.style.transform = `translate(${tv.baseX - r}px, ${tv.baseY - r}px)`;
      }
      if (tv.knobX !== s.kx || tv.knobY !== s.ky) {
        s.kx = tv.knobX; s.ky = tv.knobY;
        this.joyKnob.style.transform = `translate(${tv.knobX - this.knobHalf}px, ${tv.knobY - this.knobHalf}px)`;
      }
      if (tv.sprint !== s.sprint) { s.sprint = tv.sprint; this.joyKnob.classList.toggle('smc-sprint', tv.sprint); }
    }
    if (tv.fireLeft !== s.fl) { s.fl = tv.fireLeft; this.fireLeft.classList.toggle('smc-on', tv.fireLeft); }
    if (tv.fireRight !== s.fr) { s.fr = tv.fireRight; this.fireRight.classList.toggle('smc-on', tv.fireRight); }
    if (tv.center !== s.c) { s.c = tv.center; this.center.classList.toggle('smc-on', tv.center); }
    if (tv.pause !== s.p) { s.p = tv.pause; this.pause.classList.toggle('smc-on', tv.pause); }
    // [C60] service context button
    if (tv.serviceAvail !== s.sa) { s.sa = tv.serviceAvail; this.service.style.display = tv.serviceAvail ? '' : 'none'; }
    if (tv.service !== s.sv) { s.sv = tv.service; this.service.classList.toggle('smc-on', tv.service); }
  }

  /** Hint lifecycle: shown from the first drawn frame until the gesture was used or TOUCH_HINT.seconds ran out */
  updateHint(tv) {
    if (this.layout.fireButtons) { this.endHint(false); return; }   // the player has the buttons: nothing to teach
    const now = performance.now();
    if (this.hintState === 'idle') {
      this.hintState = 'showing';
      this.hintEnd = now + TOUCH_HINT.seconds * 1000;
      this.hint.style.display = 'block';
    }
    if (tv.doubleTapFired || now >= this.hintEnd) this.endHint(true);
  }

  endHint(remember) {
    this.hintState = 'done';
    this.hint.style.display = 'none';
    if (remember) rememberHint();
  }

  dispose() {
    this.rings?.dispose();
    this.rings = null;
    this.root.remove();
  }
}
