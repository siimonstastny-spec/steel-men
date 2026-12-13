// STEEL MEN: Crew - faint outlines of the touch zones (they sit over the cockpit levers and triggers, the cockpit does
// the rest) and the floating joystick. Shown only once touch is in use. Reads TouchSource.view and the control layout.
// [C76] Building buttons (Defense): build toggle, in the bar the type icons / rotate / place, out of it repair / demolish
// at the aimed structure - each shown only while TouchSource offers it (view.build).
// [C78] The build bar's upgrade tab (enableUpgrades / setUpgradeTab): the same icons and buttons, branch names, "Buy".

import { el } from './dom.js';
import { STORAGE_PREFIX, TOUCH_HINT, CONTROL_LAYOUT } from '../config.js';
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
    // [C85] torso / legs slot buttons: shown only while TouchSource offers them (view.auxAvail)
    this.aux = [el('div', 'smc-zone smc-zone-aux', this.root, t('arena.touch.auxTorso')),
      el('div', 'smc-zone smc-zone-aux', this.root, t('arena.touch.auxLegs'))];
    for (const e of this.aux) e.style.display = 'none';
    this.lastAux = [null, null, null, null];   // offered 0, offered 1, held 0, held 1
    // [C76] building buttons (shown only while TouchSource offers them: view.build); type icons get their labels from
    // setBuildTypeLabels (the arena: structure names)
    this.buildToggleText = { closed: t('arena.touch.build'), open: t('arena.touch.buildClose') };
    this.bToggle = el('div', 'smc-zone smc-zone-build', this.root, this.buildToggleText.closed);
    this.bRotate = el('div', 'smc-zone smc-zone-build', this.root, t('arena.touch.rotate'));
    this.bPlace = el('div', 'smc-zone smc-zone-build', this.root, t('arena.touch.place'));
    this.bRepair = el('div', 'smc-zone smc-zone-build', this.root, t('arena.touch.repair'));
    this.bDemolish = el('div', 'smc-zone smc-zone-build', this.root, t('arena.touch.demolish'));
    this.bTypes = [];
    for (const e of [this.bToggle, this.bRotate, this.bPlace, this.bRepair, this.bDemolish]) e.style.display = 'none';
    this.lastBuild = { toggle: null, open: null, rotate: null, place: null, repair: null, demolish: null, count: -1,
      selected: -2, placeOk: null, held: 0, typeHeld: -2 };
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
      sa: null, sv: null,     // [C60] service offered / held
      shL: null, shR: null };  // [C108] fire button of a shield arm (label = the shield)
    this.fireText = [t('arena.touch.fireLeft'), t('arena.touch.fireRight')];
    this.shieldText = t('arena.touch.shield');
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
    if (L.aux) for (let k = 0; k < this.aux.length; k++) placeCircle(this.aux[k], L.aux[k]);   // [C85]
    this.placeBuildButtons();   // [C76]
    const r = L.joystickRadius;
    this.joyBase.style.width = this.joyBase.style.height = `${r * 2}px`;
    const k = r * L.joystickKnobShare;
    this.joyKnob.style.width = this.joyKnob.style.height = `${k}px`;
    this.knobHalf = k / 2;
    this.last.bx = this.last.kx = 1e9;
    this.rings?.layout(L);
  }

  /**
   * [C76] Building buttons at their layout circles; [C76 QA C77 B2] also after a HUD fit (Arena hud.onRefit moves rotate /
   * demolish off the HUD boxes: controlLayout clearBuildButtons)
   */
  placeBuildButtons() {
    const L = this.layout;
    if (!L.build) return;
    placeCircle(this.bToggle, L.build.toggle);
    placeCircle(this.bRotate, L.build.rotate);
    placeCircle(this.bPlace, L.build.place);
    placeCircle(this.bRepair, L.build.repair);
    placeCircle(this.bDemolish, L.build.demolish);
    this.lastBuild.count = -1;   // type icons placed again on the next update
  }

  update() {
    if (!this.shown) return;
    const tv = this.tv;
    const s = this.last;
    if (this.hintState !== 'done' && !tv.onFoot) this.updateHint(tv);   // [C94] no fire hint on foot
    if (tv.onFoot !== s.foot) {   // [C94] on foot (TouchSource.setOnFoot): no weapon buttons, only joystick, look, pause
      s.foot = tv.onFoot === true;
      const vis = s.foot ? 'hidden' : '';
      this.fireLeft.style.visibility = this.fireRight.style.visibility = this.center.style.visibility = vis;
      if (s.foot && this.hintState === 'showing') { this.hintState = 'idle'; this.hint.style.display = 'none'; }
    }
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
    if (tv.shieldArm) {   // [C108] a shield arm's fire button raises the shield while held: show it (DOM only on change)
      const l = tv.shieldArm[0] === true, r = tv.shieldArm[1] === true;
      if (l !== s.shL) { s.shL = l; this.fireLeft.textContent = l ? this.shieldText : this.fireText[0]; this.fireLeft.classList.toggle('smc-zone-shield', l); }
      if (r !== s.shR) { s.shR = r; this.fireRight.textContent = r ? this.shieldText : this.fireText[1]; this.fireRight.classList.toggle('smc-zone-shield', r); }
    }
    if (tv.center !== s.c) { s.c = tv.center; this.center.classList.toggle('smc-on', tv.center); }
    if (tv.pause !== s.p) { s.p = tv.pause; this.pause.classList.toggle('smc-on', tv.pause); }
    // [C60] service context button
    if (tv.serviceAvail !== s.sa) { s.sa = tv.serviceAvail; this.service.style.display = tv.serviceAvail ? '' : 'none'; }
    if (tv.service !== s.sv) { s.sv = tv.service; this.service.classList.toggle('smc-on', tv.service); }
    if (tv.auxAvail) {   // [C85] torso / legs slot buttons (DOM only on change)
      const la = this.lastAux;
      for (let k = 0; k < this.aux.length; k++) {
        const on = tv.auxAvail[k] === true, held = tv.auxHeld[k] === true;
        if (on !== la[k]) { la[k] = on; this.aux[k].style.display = on ? '' : 'none'; }
        if (held !== la[k + 2]) { la[k + 2] = held; this.aux[k].classList.toggle('smc-on', held); }
      }
    }
    if (tv.build) this.updateBuild(tv.build);   // [C76]
  }

  /** [C76] Labels of the build bar's type icons (structure names, in type order) */
  setBuildTypeLabels(labels) {
    this.buildLabels = labels;   // [C78] restored when the upgrade tab closes
    if (!this.upg?.on) this.#typeLabels(labels);
  }

  /**
   * [C78] The build bar has an upgrade tab (Defense upgrades): the toggle in the structures tab says "Upgrades" (the
   * build action moves on to that tab); labels = branch names (icon order = branch order)
   */
  enableUpgrades(labels) {
    this.upg = { on: false, labels };
    this.buildToggleText.open = this.t('arena.touch.upgrades');
    this.lastBuild.open = null;
  }

  /**
   * [C78] The upgrade tab is open (call every frame; DOM only on change): branch icons, "Buy" instead of "Place", no
   * rotate, the toggle closes the bar
   */
  setUpgradeTab(on) {
    const u = this.upg;
    if (!u || u.on === on) return;
    u.on = on;
    this.#typeLabels(on ? u.labels : (this.buildLabels ?? []));
    this.bPlace.textContent = this.t(on ? 'arena.touch.buy' : 'arena.touch.place');
    this.buildToggleText.open = this.t(on ? 'arena.touch.buildClose' : 'arena.touch.upgrades');
    this.lastBuild.open = null;
    this.lastBuild.rotate = null;
  }

  /** [C76 / C78] Type icon labels (structures or upgrade branches) */
  #typeLabels(labels) {
    for (let i = 0; i < labels.length; i++) {
      if (!this.bTypes[i]) {
        const e = el('div', 'smc-zone smc-zone-build', this.root, '');
        e.style.display = 'none';
        e.style.fontSize = `${CONTROL_LAYOUT.build.typeFontPx}px`;
        this.bTypes.push(e);
      }
      this.bTypes[i].textContent = labels[i];
    }
    this.lastBuild.count = -1;
  }

  /** [C76] Shows / hides one build button (DOM only on change; key = its entry in lastBuild) */
  showBuildButton(e, on, key) {
    const s = this.lastBuild;
    if (s[key] === on) return;
    s[key] = on;
    e.style.display = on ? '' : 'none';
  }

  /** [C76] Building buttons: shown while offered, lit while held; type icons placed for the offered count */
  updateBuild(b) {
    const s = this.lastBuild;
    const L = this.layout.build;
    this.showBuildButton(this.bToggle, b.toggle, 'toggle');
    this.showBuildButton(this.bRotate, b.open && !this.upg?.on, 'rotate');   // [C78] the upgrade tab has no rotate
    this.showBuildButton(this.bPlace, b.open, 'place');
    this.showBuildButton(this.bRepair, !b.open && b.repair, 'repair');
    this.showBuildButton(this.bDemolish, !b.open && b.demolish, 'demolish');
    if (b.open !== s.open) {
      s.open = b.open;
      this.bToggle.textContent = b.open ? this.buildToggleText.open : this.buildToggleText.closed;
    }
    if (b.placeOk !== s.placeOk) { s.placeOk = b.placeOk; this.bPlace.style.opacity = b.placeOk ? '1' : '0.5'; }
    const h = b.held;
    const held = (h.toggle ? 1 : 0) | (h.rotate ? 2 : 0) | (h.place ? 4 : 0) | (h.repair ? 8 : 0) | (h.demolish ? 16 : 0);
    if (held !== s.held) {
      s.held = held;
      this.bToggle.classList.toggle('smc-on', h.toggle);
      this.bRotate.classList.toggle('smc-on', h.rotate);
      this.bPlace.classList.toggle('smc-on', h.place);
      this.bRepair.classList.toggle('smc-on', h.repair);
      this.bDemolish.classList.toggle('smc-on', h.demolish);
    }
    const count = b.open && L ? Math.min(b.typeCount, this.bTypes.length) : 0;
    if (count !== s.count) {
      s.count = count;
      for (let i = 0; i < this.bTypes.length; i++) {
        const on = i < count;
        this.bTypes[i].style.display = on ? '' : 'none';
        if (on) placeCircle(this.bTypes[i], L.types[i]);
      }
      s.selected = -2;
    }
    if (b.selected !== s.selected || b.typeHeld !== s.typeHeld) {
      s.selected = b.selected;
      s.typeHeld = b.typeHeld;
      for (let i = 0; i < count; i++) this.bTypes[i].classList.toggle('smc-on', i === b.selected || i === b.typeHeld);
    }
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
