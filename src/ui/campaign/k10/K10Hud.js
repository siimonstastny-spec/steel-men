// Steel Men – [K10] HUD chips of VORTEX / COUNT (docs/notes/k10-w2.md), styled like the K5 chips (campaign.css `.k5-*`):
//   vortex chip  – phase (forming / active) + time to full strength;
//   charges chip – "defused n/total" + countdown of the nearest armed charge (red under COUNT_FX.urgentSeconds);
//   camp chip    – GROW stage n/N, waiting / paused, countdown (W1 event `camp`);
//   banner       – vortex rising, charges armed, a charge defused / exploded, camp grew / waiting / done, clan joined
//                  (COUNT_FX.warnShowSeconds, events only).
// DOM built once; texts via t(); clock = simulation time. dispose() removes the DOM.
import { t } from '../../../i18n/i18n.js';
import { formatClock } from '../MissionTimers.js';
import { COUNT_FX as FX, ChargeStore, simSeconds } from './shared.js';

const ARMED = 0;
const DEFUSED = 1;

function chip(id) {
  const el = document.createElement('div');
  el.className = 'k5-chip';
  el.dataset.id = id;
  el.dataset.level = '0';
  el.hidden = true;
  el.innerHTML = '<i class="k5-ico"></i><span class="k5-name"></span><span class="k5-state"></span><b class="k5-time"></b>';
  return { el, name: el.querySelector('.k5-name'), state: el.querySelector('.k5-state'), time: el.querySelector('.k5-time'), shown: -2 };
}

export class K10Hud {
  /** @param {{ store: ChargeStore, parent?: HTMLElement }} opts */
  constructor({ store, parent = document.body }) {
    this.store = store;
    this.sc = null;
    this.disposed = false;
    this.root = document.createElement('div');
    this.root.className = 'k5-root k10-hud';
    this.root.setAttribute('role', 'status');
    this.chipsEl = document.createElement('div');
    this.chipsEl.className = 'k5-chips';
    this.vortex = chip('vortex');
    this.charges = chip('charges');
    this.camp = chip('camp');
    this.chipsEl.append(this.vortex.el, this.charges.el, this.camp.el);
    this.cState = { id: null, stage: 0, stages: 0, paused: false, waiting: false, done: false, left: 0, ref: 0, hasLeft: false };
    this.warnEl = document.createElement('div');
    this.warnEl.className = 'k5-warn';
    this.warnEl.hidden = true;
    this.warnEl.setAttribute('role', 'alert');
    this.root.append(this.chipsEl, this.warnEl);
    parent.appendChild(this.root);
    this.vState = { on: false, phase: '', left: 0, ref: 0, hasLeft: false };
    this.warnLeft = 0;
    this.warnKey = null;
    this.storeVersion = -1;
    this.#retext();
  }

  attach(scenario) {
    this.sc = scenario ?? null;
    this.vState.on = false;
    this.cState.id = null;
    this.#hideWarn();
    this.storeVersion = -1;
    this.#renderVortex();
    this.#renderCamp();
  }

  retranslate() {
    this.#retext();
    this.storeVersion = -1;
    this.vortex.shown = -2;
    this.charges.shown = -2;
    this.camp.shown = -2;
    this.#renderVortex();
    this.#renderCamp();
    if (this.warnKey && !this.warnEl.hidden) this.warnEl.textContent = t(this.warnKey);
  }

  #retext() {
    this.root.setAttribute('aria-label', t('k10.hud.aria'));
    this.vortex.name.textContent = t('k10.mech.vortex');
    this.charges.name.textContent = t('k10.charges.name');
    this.camp.name.textContent = t('k10.mech.camp');
  }

  /**
   * GROW `camp` event / snapshot entry (k10/grow.js, docs/notes/k10-w1.md): the chip shows the camp that changed last
   * (stage n/N, waiting / paused, countdown to the next stage or to the forced close); banners only for events.
   */
  setCamp(p, fromEvent) {
    if (!p) return;
    const c = this.cState;
    const same = c.id === p.id;
    const wasStage = same ? c.stage : -1;
    const wasWaiting = same && c.waiting;
    const wasDone = same && c.done;
    c.id = p.id;
    c.stage = p.stage | 0;
    c.stages = p.stages | 0;
    c.paused = Boolean(p.paused);
    c.waiting = Boolean(p.waiting);
    c.done = Boolean(p.done);
    const left = c.waiting && Number.isFinite(p.forceIn) ? p.forceIn : p.secondsLeft;
    c.hasLeft = !c.done && !c.paused && Number.isFinite(left) && left >= 0;
    if (c.hasLeft) { c.left = left; c.ref = simSeconds(this.sc); }
    this.camp.shown = -2;
    this.#renderCamp();
    if (!fromEvent || !same) return;
    if (c.done && !wasDone) this.warn('mars.mech.camp.done', 1);
    else if (c.stage > wasStage) this.warn('mars.mech.camp.grew', 1);
    else if (c.waiting && !wasWaiting) this.warn('mars.mech.camp.waiting', 2);
  }

  /** clanJoins `clanJoined` event { clan, team, units, structures } (scripts/clanJoins.js) */
  clanJoined() { this.warn('mars.mech.clan.joined', 1); }

  #renderCamp() {
    const c = this.cState;
    const chip = this.camp;
    chip.el.hidden = c.id === null || c.stages <= 0;
    if (chip.el.hidden) return;
    chip.el.dataset.level = c.waiting ? '2' : (c.done ? '0' : '1');
    const key = c.waiting ? 'k10.camp.waiting' : (c.paused ? 'k10.camp.paused' : 'k10.camp.state');
    chip.state.textContent = t(key, { n: c.stage, total: c.stages });
    if (!c.hasLeft) chip.time.textContent = '';
  }

  /** `mechanic` event / snapshot entry of the vortex; banner only for events */
  setVortex(p, fromEvent) {
    const v = this.vState;
    const wasOn = v.on;
    const wasPhase = v.phase;
    v.on = p.on !== false;
    v.phase = typeof p.phase === 'string' ? p.phase : '';
    v.hasLeft = Number.isFinite(p.secondsLeft) && p.secondsLeft >= 0;
    if (v.hasLeft) { v.left = p.secondsLeft; v.ref = simSeconds(this.sc); }
    this.vortex.shown = -2;
    this.#renderVortex();
    if (fromEvent && v.on && (!wasOn || v.phase !== wasPhase) && v.phase === 'forming') this.warn('k10.warn.vortex', 1);
  }

  #renderVortex() {
    const v = this.vState;
    const c = this.vortex;
    c.el.hidden = !v.on;
    if (!v.on) return;
    c.el.dataset.level = v.phase === 'active' ? '2' : '1';
    const key = `k10.phase.vortex.${v.phase}`;
    const text = t(key);
    c.state.textContent = text === key ? v.phase : text;
    if (!v.hasLeft) c.time.textContent = '';
  }

  /** A `charge` event changed record `rec` (prev = state before, −1 new); banner for armed / defused / exploded */
  chargeChanged(rec, prev) {
    if (prev < 0 && rec.state === ARMED) this.warn('k10.warn.armed', 2);
    else if (prev === ARMED && rec.state === DEFUSED) this.warn('k10.warn.defused', 1);
    else if (prev === ARMED && rec.state !== ARMED) this.warn('k10.warn.exploded', 2);
  }

  warn(key, level) {
    if (this.warnKey === key && !this.warnEl.hidden) { this.warnLeft = FX.warnShowSeconds; return; } // burst of one kind
    this.warnKey = key;
    this.warnEl.textContent = t(key);
    this.warnEl.dataset.level = String(level);
    this.warnEl.hidden = false;
    this.warnEl.classList.remove('show');
    void this.warnEl.offsetWidth; // restart the CSS animation
    this.warnEl.classList.add('show');
    this.warnLeft = FX.warnShowSeconds;
  }

  #hideWarn() {
    this.warnEl.hidden = true;
    this.warnEl.classList.remove('show');
    this.warnLeft = 0;
    this.warnKey = null;
  }

  update(dt) {
    if (this.disposed) return;
    if (this.warnLeft > 0) { this.warnLeft -= dt; if (this.warnLeft <= 0) this.#hideWarn(); }
    if (!this.sc) return;
    const now = simSeconds(this.sc);
    const v = this.vState;
    if (v.on && v.hasLeft) {
      const sec = Math.ceil(Math.max(0, v.left - (now - v.ref)));
      if (sec !== this.vortex.shown) { this.vortex.shown = sec; this.vortex.time.textContent = formatClock(sec); }
    }
    const c = this.cState;
    if (c.id !== null && c.hasLeft) {
      const sec = Math.ceil(Math.max(0, c.left - (now - c.ref)));
      if (sec !== this.camp.shown) { this.camp.shown = sec; this.camp.time.textContent = formatClock(sec); }
    }
    this.#renderCharges(now);
  }

  #renderCharges(now) {
    const list = this.store.list;
    const c = this.charges;
    if (this.storeVersion !== this.store.version) {
      this.storeVersion = this.store.version;
      let total = 0;
      let defused = 0;
      for (let i = 0; i < list.length; i++) { total++; if (list[i].state === DEFUSED) defused++; }
      c.el.hidden = total === 0;
      c.state.textContent = t('k10.charges.state', { n: defused, total });
      c.shown = -2;
    }
    if (c.el.hidden) return;
    let min = Infinity;
    for (let i = 0; i < list.length; i++) if (list[i].state === ARMED) min = Math.min(min, ChargeStore.left(list[i], now));
    const sec = min === Infinity ? -1 : Math.ceil(min);
    if (sec === c.shown) return;
    c.shown = sec;
    c.time.textContent = sec < 0 ? '' : formatClock(sec);
    c.el.dataset.level = sec < 0 ? '0' : (sec <= FX.urgentSeconds ? '2' : '1');
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.root.remove();
    this.sc = null;
  }
}
