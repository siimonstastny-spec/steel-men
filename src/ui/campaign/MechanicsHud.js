// Steel Men – HUD of the K5 mechanics: one chip per active mechanic (icon, name, phase, countdown to the next change)
// and a warning banner (heat / storm incoming, front advancing). Reads `world.scenario.k5`: `mechanic` events
// `{ id, on, phase, secondsLeft?, … }`; after a restore (attach) the state comes from `k5.snapshot()`.
// The DOM structure is built once; events change attributes / texts, the countdown writes its text only when the shown
// second changes. The clock is the simulation time (pause and game speed are right). Texts only through i18n `t()`.
import { t, onLanguageChange } from '../../i18n/i18n.js';
import { formatClock } from './MissionTimers.js';
import { MECHANIC_IDS, phaseLevel, bandOfPhase, simSeconds, uiConst } from './k5/shared.js';

const WARN_SHOW_S = uiConst('warnShowSeconds', 5);       // warning banner time (visual seconds)
const BOTTOM_VAR = '--k5-mech-bottom';                    // read by hud.css (.hud-econ-alerts)

export class MechanicsHud {
  /** @param {{ parent?: HTMLElement }} opts */
  constructor({ parent = document.body } = {}) {
    this.sc = null;
    this.warnLeft = 0;
    this.warnFn = null;           // () => text, re-run on a language change
    this.disposed = false;
    this.root = document.createElement('div');
    this.root.className = 'k5-root k5-mech';
    this.root.hidden = true;
    this.root.setAttribute('role', 'status');
    this.root.setAttribute('aria-label', t('k5.hud.aria'));
    this.chipsEl = document.createElement('div');
    this.chipsEl.className = 'k5-chips';
    this.warnEl = document.createElement('div');
    this.warnEl.className = 'k5-warn';
    this.warnEl.hidden = true;
    this.warnEl.setAttribute('role', 'alert');
    this.root.append(this.chipsEl, this.warnEl);
    parent.appendChild(this.root);

    this.chips = new Map();       // id → chip record (fixed set, built once)
    this.list = [];               // the same records as an array (frame loop without iterator objects)
    for (const id of MECHANIC_IDS) {
      const el = document.createElement('div');
      el.className = 'k5-chip';
      el.dataset.id = id;
      el.dataset.level = '0';
      el.hidden = true;
      el.innerHTML = '<i class="k5-ico"></i><span class="k5-name"></span><span class="k5-state"></span><b class="k5-time"></b>';
      this.chipsEl.appendChild(el);
      const chip = {
        id, el, nameEl: el.querySelector('.k5-name'), stateEl: el.querySelector('.k5-state'), timeEl: el.querySelector('.k5-time'),
        on: false, phase: '', left: 0, ref: 0, hasLeft: false, shown: -1, band: -1, bands: 0,
      };
      this.chips.set(id, chip);
      this.list.push(chip);
    }
    this._onMechanic = (p) => this.#onMechanic(p);
    this.unsubLang = onLanguageChange(() => this.#retranslate());
    // bottom edge of the chips + warning → CSS var, so the economy alerts (hud.css) stack below instead of overlapping
    this._publishBottom = () => this.#publishBottom();
    this.resizeObs = typeof ResizeObserver === 'function' ? new ResizeObserver(this._publishBottom) : null;
    this.resizeObs?.observe(this.root);
    window.addEventListener('resize', this._publishBottom);
  }

  /** (Re)subscribes to a scenario; state from `k5.snapshot()` (also after a restore) */
  attach(scenario) {
    this.detach();
    this.sc = scenario ?? null;
    for (const c of this.chips.values()) { c.on = false; c.phase = ''; c.hasLeft = false; }
    this.#hideWarn();
    if (scenario?.k5 || scenario?.k5cine) {
      scenario.on('mechanic', this._onMechanic);
      let snap = null;
      try { snap = scenario.k5?.snapshot?.(); } catch (err) { console.error('[MechanicsHud] snapshot failed', err); }
      if (Array.isArray(snap)) for (const p of snap) this.#set(p, false);
    }
    this.#render();
  }

  detach() {
    if (this.sc) this.sc.off('mechanic', this._onMechanic);
    this.sc = null;
  }

  /** Per frame: countdown texts + warning timer (dt = frame seconds) */
  update(dt) {
    if (this.disposed) return;
    if (this.warnLeft > 0) { this.warnLeft -= dt; if (this.warnLeft <= 0) this.#hideWarn(); }
    if (!this.sc || this.root.hidden) return;
    const now = simSeconds(this.sc);
    for (let i = 0; i < this.list.length; i++) {
      const c = this.list[i];
      if (!c.on || !c.hasLeft) continue;
      const sec = Math.ceil(Math.max(0, c.left - (now - c.ref)));
      if (sec !== c.shown) { c.shown = sec; c.timeEl.textContent = formatClock(sec); }
    }
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.detach();
    this.unsubLang?.();
    this.resizeObs?.disconnect();
    this.resizeObs = null;
    window.removeEventListener('resize', this._publishBottom);
    document.documentElement.style.removeProperty(BOTTOM_VAR);
    this.root.remove();
    this.chips.clear();
    this.warnFn = null;
  }

  // ---------- internals ----------
  /** Layout change only (ResizeObserver / window resize), never per frame */
  #publishBottom() {
    if (this.disposed) return;
    const bottom = this.root.hidden ? 0 : Math.ceil(this.root.getBoundingClientRect().bottom);
    document.documentElement.style.setProperty(BOTTOM_VAR, `${bottom}px`);
  }

  #onMechanic(p) {
    const c = p ? this.chips.get(p.id) : null;
    if (!c) return;
    const wasOn = c.on;
    const wasPhase = c.phase;
    const wasBand = c.band;
    this.#set(p, true);
    this.#render();
    if (!c.on) return;
    this.#warn(c, wasOn, wasPhase, wasBand);
  }

  /** Stores the state of one mechanic (event / snapshot entry) */
  #set(p, fromEvent) {
    const c = p ? this.chips.get(p.id) : null;
    if (!c) return;
    c.on = p.on !== false;
    c.phase = typeof p.phase === 'string' ? p.phase : '';
    c.band = Number.isFinite(p.band) ? p.band : -1;       // front: burnt strips / strips (events carry them)
    c.bands = Number.isFinite(p.bands) ? p.bands : 0;
    c.hasLeft = Number.isFinite(p.secondsLeft) && p.secondsLeft >= 0;
    if (c.hasLeft) { c.left = p.secondsLeft; c.ref = simSeconds(this.sc); }
    c.shown = -1;
    if (!fromEvent) c.timeEl.textContent = '';
  }

  /** Warning banner for a change of state (events only, never for the snapshot) */
  #warn(c, wasOn, wasPhase, wasBand) {
    const changed = !wasOn || c.phase !== wasPhase || c.band !== wasBand;
    if (!changed) return;
    let key = null;
    if (c.id === 'sun') key = c.phase === 'warning' ? 'k5.warn.sun' : (c.phase === 'burn' ? 'k5.warn.sunBurn' : null);
    else if (c.id === 'storm') key = c.phase === 'warning' ? 'k5.warn.storm' : (c.phase === 'storm' ? 'k5.warn.stormOn' : null);
    else if (c.id === 'front' && c.phase !== 'done') key = 'k5.warn.front';
    if (!key) return;
    const level = c.id === 'front' || c.phase === 'burn' || c.phase === 'storm' ? 2 : 1;
    this.warnFn = () => t(key);
    this.warnEl.textContent = this.warnFn();
    this.warnEl.dataset.level = String(level);
    this.warnEl.hidden = false;
    this.warnEl.classList.remove('show');
    void this.warnEl.offsetWidth;    // restart the CSS animation (event time only)
    this.warnEl.classList.add('show');
    this.warnLeft = WARN_SHOW_S;
  }

  #hideWarn() {
    this.warnLeft = 0;
    this.warnFn = null;
    this.warnEl.hidden = true;
    this.warnEl.textContent = '';
    let any = false;
    for (const c of this.chips.values()) any = any || c.on;
    this.root.hidden = !any;
  }

  #stateText(c) {
    if (c.id === 'front' && c.phase !== 'done' && c.band >= 0 && c.bands > 0) return t('k5.phase.front.band', { n: c.band, total: c.bands });
    const n = bandOfPhase(c.phase);                       // condition-style phase `band:<n>` (FakeScenario of older tests)
    if (c.id === 'front' && n >= 0) return t('k5.phase.front.band', { n, total: c.bands || '?' });
    const key = `k5.phase.${c.id}.${c.phase}`;
    const text = c.phase ? t(key) : '';
    return text && text !== key ? text : (c.phase ? t('k5.phase.other', { phase: c.phase }) : '');
  }

  #render() {
    let any = false;
    for (const c of this.chips.values()) {
      c.el.hidden = !c.on;
      if (!c.on) continue;
      any = true;
      c.el.dataset.level = String(phaseLevel(c.id, bandOfPhase(c.phase) >= 0 ? 'advancing' : c.phase));
      c.el.dataset.phase = c.phase;
      c.nameEl.textContent = t(`k5.mech.${c.id}`);
      c.stateEl.textContent = this.#stateText(c);
      c.timeEl.hidden = !c.hasLeft;
    }
    this.root.hidden = !any && this.warnEl.hidden;
  }

  #retranslate() {
    this.root.setAttribute('aria-label', t('k5.hud.aria'));
    this.#render();
    if (this.warnFn && !this.warnEl.hidden) this.warnEl.textContent = this.warnFn();
  }
}
