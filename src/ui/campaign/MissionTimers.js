// Steel Men – visible mission timers (DESIGN 3.2 / 4.4: `timer { id, op, secondsLeft, labelKey, visible }`, snapshot().timers).
// Countdown = text update at most 4× per second (only when the displayed second changes); the DOM structure is rebuilt only
// on events. The clock is the SIMULATION time (`now()` in seconds, passed in by the facade) so pause and game speed are right.
import { t } from '../../i18n/i18n.js';

const POLL_MS = 250;            // countdown poll; the text is written only when the shown second changes
const WARN_BELOW_S = 10;        // below this the timer is highlighted
const EXPIRED_SHOW_S = 4;       // an expired timer stays on screen this long (simulation seconds)

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/** seconds → m:ss (h:mm:ss from one hour) */
export function formatClock(sec) {
  const s = Math.max(0, Math.ceil(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`;
}

export class MissionTimers {
  /** @param {{ parent: HTMLElement, now?: () => number }} opts  now: simulation clock in seconds (default: wall clock) */
  constructor({ parent, now = null }) {
    this.now = now ?? (() => performance.now() / 1000);
    this.timers = new Map();      // id → { id, labelKey, visible, running, expired, left, ref, hideAt }
    this.valueEls = new Map();    // id → text element of the countdown (only for the shown timers)
    this.shown = new Map();       // id → last written second text
    this.poll = 0;                // setInterval id (0 = idle)
    this.el = document.createElement('section');
    this.el.className = 'chud-timers';
    this.el.hidden = true;
    parent.appendChild(this.el);
  }

  /** Whole state at once (attach / restore): snapshot().timers = [{ id, running, expired, visible, labelKey, secondsLeft }] */
  setAll(list) {
    this.timers.clear();
    const ref = this.now();
    for (const x of list ?? []) {
      this.timers.set(x.id, {
        id: x.id, labelKey: x.labelKey ?? null, visible: !!x.visible, running: !!x.running, expired: !!x.expired,
        left: x.secondsLeft ?? 0, ref, hideAt: x.expired ? ref + EXPIRED_SHOW_S : 0,
      });
    }
    this.#render();
  }

  /** `timer { id, op: start|stop|restart|set|expired, secondsLeft, labelKey, visible }` event */
  update(ev) {
    if (!ev?.id) return;
    const ref = this.now();
    const prev = this.timers.get(ev.id);
    const x = prev ?? { id: ev.id, running: false, expired: false, hideAt: 0 };
    x.labelKey = ev.labelKey ?? x.labelKey ?? null;
    x.visible = !!ev.visible;
    x.left = ev.secondsLeft ?? 0;
    x.ref = ref;
    switch (ev.op) {
      case 'start': case 'restart': x.running = true; x.expired = false; break;
      case 'stop': x.running = false; break;
      case 'expired': x.running = false; x.expired = true; x.left = 0; x.hideAt = ref + EXPIRED_SHOW_S; break;
      default: break;             // 'set': keeps the running flag
    }
    this.timers.set(ev.id, x);
    this.#render();
  }

  /** Re-translates (language change) */
  refresh() { this.#render(); }

  #isShown(x, now) {
    if (!x.visible) return false;
    if (x.running) return true;
    if (x.expired) return now < x.hideAt;
    return x.left > 0;            // stopped with time left: shown paused
  }

  #remaining(x, now) { return x.running ? Math.max(0, x.left - (now - x.ref)) : x.left; }

  #render() {
    const now = this.now();
    this.valueEls.clear();
    this.shown.clear();
    let html = '';
    let running = false;
    for (const x of this.timers.values()) {
      if (!this.#isShown(x, now)) continue;
      running = running || x.running || x.expired;
      const label = x.labelKey ? t(x.labelKey) : '';
      const state = x.expired ? 'expired' : (x.running ? 'run' : 'paused');
      html += `<div class="chud-timer" data-id="${esc(x.id)}" data-state="${state}"><span class="chud-timer-label">${esc(label)}</span><b class="chud-timer-value"></b></div>`;
    }
    this.el.innerHTML = html;
    this.el.hidden = html === '';
    for (const row of this.el.children) {
      const id = row.dataset.id;
      this.valueEls.set(id, row.querySelector('.chud-timer-value'));
      this.#paint(this.timers.get(id), now, row);
    }
    if (running && !this.poll) this.poll = setInterval(() => this.#tick(), POLL_MS);
    else if (!running && this.poll) { clearInterval(this.poll); this.poll = 0; }
  }

  #paint(x, now, row) {
    const left = this.#remaining(x, now);
    const text = formatClock(left);
    const el = this.valueEls.get(x.id);
    if (this.shown.get(x.id) !== text) { this.shown.set(x.id, text); if (el) el.textContent = text; }
    row.classList.toggle('warn', x.running && left <= WARN_BELOW_S);
  }

  #tick() {
    const now = this.now();
    let rebuild = false;
    for (const row of this.el.children) {
      const x = this.timers.get(row.dataset.id);
      if (!x) continue;
      if (x.expired && now >= x.hideAt) rebuild = true;
      else this.#paint(x, now, row);
    }
    if (rebuild) this.#render();
  }

  dispose() {
    if (this.poll) clearInterval(this.poll);
    this.poll = 0;
    this.el.remove();
    this.timers.clear();
    this.valueEls.clear();
    this.shown.clear();
  }
}
