// STEEL MEN: Crew - forces landscape on touch devices while the arena runs.
//   lockLandscape()  call from the Play click (a user gesture): tries fullscreen + screen.orientation.lock('landscape'); failures are ignored
//                    (iOS cannot lock, Android only allows it in fullscreen).
//   activate() / deactivate()  the arena runs / is gone: while active on a touch device in portrait the full-screen overlay
//                    "rotate your phone" covers everything and onPortrait() is called once per turn to portrait (main.js pauses the game).
//                    Turning back removes the overlay; the player continues with the button of the arena's pause screen.
//   portraitBlocked  true while the overlay is shown
// The menu is not guarded: it is usable in both orientations. Visual / input layer only, not part of the simulation.
import { ORIENTATION } from '../config.js';
import { onLanguageChange, t } from '../i18n/i18n.js';

const ICON = '<svg class="orientation-icon" viewBox="0 0 64 64" width="96" height="96" aria-hidden="true">'
  + '<rect x="20" y="8" width="24" height="48" rx="4" fill="none" stroke="currentColor" stroke-width="3"/>'
  + '<circle cx="32" cy="50" r="2" fill="currentColor"/>'
  + '<path d="M50 14 a18 18 0 0 1 8 14 M58 28 l-1 -7 M58 28 l-6 -3" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"/>'
  + '</svg>';

export class OrientationGuard {
  /** @param {{parent?: HTMLElement, onPortrait?: () => void}} opts */
  constructor({ parent = document.body, onPortrait } = {}) {
    this.parent = parent;
    this.onPortrait = onPortrait;
    this.active = false;
    this.overlay = null;
    this.touchQuery = window.matchMedia(ORIENTATION.touchMedia);
    this.portraitQuery = window.matchMedia(ORIENTATION.portraitMedia);
    this.onChange = () => this.#update();
    this.portraitQuery.addEventListener('change', this.onChange);
    window.addEventListener('resize', this.onChange);
    this.offLanguage = onLanguageChange(() => this.#fillText());
  }

  get isTouch() { return this.touchQuery.matches; }
  get portraitBlocked() { return Boolean(this.overlay); }

  /** Tries fullscreen and the orientation lock (touch devices only); never throws, never rejects */
  async lockLandscape() {
    if (!this.isTouch) return;
    try {
      if (ORIENTATION.requestFullscreen && !document.fullscreenElement) await document.documentElement.requestFullscreen?.();
    } catch { /* refused (iOS, iframe): the overlay is the fallback */ }
    try {
      await screen.orientation?.lock?.(ORIENTATION.lockMode);
    } catch { /* not supported / not allowed outside fullscreen: ignored */ }
  }

  /** The arena runs: guard it */
  activate() {
    this.active = true;
    this.#update();
  }

  /** The arena is gone: no overlay, the lock is released */
  deactivate() {
    this.active = false;
    this.#update();
    try { screen.orientation?.unlock?.(); } catch { /* nothing locked */ }
  }

  #update() {
    const need = this.active && this.isTouch && this.portraitQuery.matches;
    if (need && !this.overlay) {
      this.#show();
      this.onPortrait?.();
    } else if (!need && this.overlay) {
      this.#hide();
    }
  }

  #show() {
    const el = document.createElement('div');
    el.className = 'orientation-overlay';
    el.setAttribute('role', 'alert');
    el.innerHTML = `${ICON}<p class="orientation-text"></p>`;
    this.overlay = el;
    this.#fillText();
    this.parent.appendChild(el);
  }

  #fillText() {
    const p = this.overlay?.querySelector('.orientation-text');
    if (p) p.textContent = t('orientation.rotate');
  }

  #hide() {
    this.overlay?.remove();
    this.overlay = null;
  }

  dispose() {
    this.portraitQuery.removeEventListener('change', this.onChange);
    window.removeEventListener('resize', this.onChange);
    if (typeof this.offLanguage === 'function') this.offLanguage();
    this.#hide();
  }
}
