// STEEL MEN: Crew - the Settings screen over the paused arena (block C11). Hosts the menu's SettingsScreen (same tabs, same
// draft + Save) in a layer above the pause card. Save writes the profile; Arena.js listens to onSettingsChange and applies the
// changes to the running arena. Back / Esc return to the pause card (unsaved changes ask Save / Discard / Back first).
// The SettingsScreen is created when the layer opens and disposed when it closes: no window listeners while playing.

import { INGAME_SETTINGS } from '../config.js';
import { SettingsScreen } from '../ui/SettingsScreen.js';
import { el } from '../view/dom.js';

export class PauseSettings {
  /**
   * @param {HTMLElement} parent arena root
   * @param {{ onClose?: () => void }} [handlers]  onClose: the layer was left by the player (Back / Esc), not by close()
   */
  constructor(parent, { onClose = null } = {}) {
    this.onClose = onClose;
    this.root = el('div', 'smc-settings-layer', parent);
    this.root.style.zIndex = String(INGAME_SETTINGS.zIndex);
    // [C137] the RTS look of Settings opened from the in-game menu: the universal frame (.p9.sym, frame2.css) like the
    // menu's .menu-frame; the frame stays, the card inside scrolls (menu.css smc-settings-*)
    this.frame = el('div', 'smc-settings-frame p9 sym', this.root);
    this.card = el('section', 'menu-card settings smc-settings-card', this.frame);
    this.screen = null;
    // the layer must not leak pointer events to the game's input layer below
    this.stop = (e) => e.stopPropagation();
    this.root.addEventListener('pointerdown', this.stop);
    this.root.addEventListener('mousedown', this.stop);
    // Esc = Back (a key capture or a dialog of the Settings screen handles Esc first: they stop the event in the capture phase)
    this.onKey = (e) => {
      if (e.code !== 'Escape' || e.repeat || !this.screen) return;
      e.preventDefault();
      this.screen.requestLeave();
    };
  }

  get visible() { return this.screen !== null; }

  /** Opens the layer on the first tab with the saved values */
  show() {
    if (this.screen) return;
    this.screen = new SettingsScreen(this.card, { inGame: true, onBack: () => this.#leave() });
    this.screen.open();
    this.root.classList.add('smc-on');
    window.addEventListener('keydown', this.onKey);
    this.card.querySelector('.tab.on')?.focus({ preventScroll: true });
  }

  /** The player left the screen (Back, Esc): closed, the pause card is told */
  #leave() {
    if (!this.close()) return;
    this.onClose?.();
  }

  /** Closes the layer at once, unsaved changes are dropped (round over, exit, dispose). Returns false when it was closed already. */
  close() {
    if (!this.screen) return false;
    window.removeEventListener('keydown', this.onKey);
    this.screen.dispose();
    this.screen = null;
    this.card.textContent = '';
    this.root.classList.remove('smc-on');
    return true;
  }

  dispose() {
    this.close();
    this.root.removeEventListener('pointerdown', this.stop);
    this.root.removeEventListener('mousedown', this.stop);
    this.root.remove();
  }
}
