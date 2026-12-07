// STEEL MEN: Crew - "Achievement unlocked: <name>" toasts over the menu (block C33). Never during a match: the menu pauses it
// while the arena is shown (setPaused) and the queue waits. Several unlocked at once come one after another (ACHIEVEMENT_TOAST:
// at most maxVisible stacked, gapSeconds apart, each for showSeconds). A click on a toast calls onOpen (the Achievements screen).
//
//   const toast = new AchievementToast({ host: document.body, onOpen: () => ... });
//   toast.push(['mp_first_win', 'mp_triple']); toast.setPaused(true | false); toast.clear(); toast.dispose();
import { ACHIEVEMENT_TOAST } from '../config/achievements.js';
import { t } from '../i18n/i18n.js';

const esc = (s) => String(s).replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

export class AchievementToast {
  /** @param {{ host?: HTMLElement, onOpen?: () => void }} [opts]  host = where the stack lives (default document.body) */
  constructor({ host = document.body, onOpen = null } = {}) {
    this.onOpen = onOpen;
    this.queue = [];
    this.paused = false;
    this.gap = 0;              // timer: the next toast may appear when it fires
    this.timers = new Set();   // every pending timer (dispose clears them)
    this.root = document.createElement('div');
    this.root.className = 'ach-toasts';
    this.root.setAttribute('role', 'status');
    this.root.setAttribute('aria-live', 'polite');
    this.onClick = (e) => { if (e.target.closest('.ach-toast')) this.onOpen?.(); };
    this.root.addEventListener('click', this.onClick);
    host.append(this.root);
  }

  /** Queues the unlocked achievement ids (in their order) */
  push(ids) {
    if (!this.root || !Array.isArray(ids)) return;
    for (const id of ids) if (typeof id === 'string' && !this.queue.includes(id)) this.queue.push(id);
    this.#pump();
  }

  /** true = the arena is shown: nothing appears (the stack is hidden), the queue waits; false = go on */
  setPaused(paused) {
    this.paused = !!paused;
    if (!this.root) return;
    this.root.hidden = this.paused;
    this.#pump();
  }

  /** Removes every toast and forgets the queue */
  clear() {
    for (const id of this.timers) clearTimeout(id);
    this.timers.clear();
    this.gap = 0;
    this.queue.length = 0;
    if (this.root) this.root.innerHTML = '';
  }

  dispose() {
    this.clear();
    this.root?.removeEventListener('click', this.onClick);
    this.root?.remove();
    this.root = null;
  }

  #later(seconds, fn) {
    const id = setTimeout(() => { this.timers.delete(id); fn(); }, seconds * 1000);
    this.timers.add(id);
    return id;
  }

  #pump() {
    const T = ACHIEVEMENT_TOAST;
    if (!this.root || this.paused || this.gap || this.queue.length === 0) return;
    if (this.root.querySelectorAll('.ach-toast:not(.out)').length >= T.maxVisible) return;
    this.#show(this.queue.shift());
    this.gap = this.#later(T.gapSeconds, () => { this.gap = 0; this.#pump(); });
  }

  #show(id) {
    const T = ACHIEVEMENT_TOAST;
    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'ach-toast';
    el.style.setProperty('--ach-fade', `${T.fadeSeconds}s`);
    el.innerHTML = `<span class="ach-toast-badge" aria-hidden="true"></span>
      <span class="ach-toast-text"><small>${esc(t('achievements.toast'))}</small><b>${esc(t(`achievement.${id}.name`))}</b></span>`;
    this.root.append(el);
    this.#later(0, () => el.classList.add('in'));   // next task: the fade-in transition runs
    this.#later(T.showSeconds, () => {
      el.classList.remove('in');
      el.classList.add('out');
      this.#later(T.fadeSeconds, () => { el.remove(); this.#pump(); });
    });
  }
}
