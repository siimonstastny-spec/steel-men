// STEEL MEN: Crew - main menu (home, settings, credits). Cut down from the RTS MainMenu.js: the title and buttons
// Play / Settings / Credits / Back to STEEL MEN, version bottom right. Esc in a sub-screen = back. Touch friendly:
// large targets (menu.css), readable in landscape and portrait.
// Contract with main.js: callbacks onPlay() and onExitToRts(); show(screen) / showError(text) / dispose().
import { CREW_VERSION, GAME_NAME, GAME_NAME_SEPARATOR, MENU } from '../config.js';
import { onLanguageChange, t } from '../i18n/i18n.js';
import { SettingsScreen } from './SettingsScreen.js';

const esc = (s) => String(s).replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

export class MainMenu {
  /**
   * @param {HTMLElement} el  the #menu element
   * @param {{onPlay: () => void, onExitToRts: () => void}} opts
   */
  constructor(el, { onPlay, onExitToRts } = {}) {
    this.el = el;
    this.onPlay = onPlay;
    this.onExitToRts = onExitToRts;
    this.screen = MENU.defaultScreen;
    this.error = '';
    this.busy = false;     // the arena is being loaded: Play is disabled
    this.settingsScreen = null;
    this.onElClick = (e) => this.#onClick(e);
    this.onKeyDown = (e) => this.#onKey(e);
    el.addEventListener('click', this.onElClick);
    window.addEventListener('keydown', this.onKeyDown);
    this.offLanguage = onLanguageChange(() => this.#render());
    this.#render();
  }

  /** Switches the visible screen ('home' | 'settings' | 'credits'); false hides the whole menu */
  show(screen = this.screen) {
    const prev = this.screen;
    this.el.hidden = !screen;
    if (!screen) return;
    this.screen = screen;
    this.el.dataset.screen = screen; // frame width per screen (menu.css)
    for (const s of this.el.querySelectorAll('[data-screen]')) s.hidden = s.dataset.screen !== screen;
    if (screen === 'settings' && prev !== 'settings') this.settingsScreen?.open();
    if (screen === 'credits') this.el.querySelector('[data-screen="credits"] [data-action="home"]')?.focus();
  }

  /** Error line under the home buttons ('' = none), e.g. the arena module is missing or crashed */
  showError(text) {
    this.error = text ?? '';
    this.#syncError();
  }

  /** Disables Play while the arena is loading (busy) and shows the loading text on it */
  setBusy(busy) {
    this.busy = busy;
    const btn = this.el.querySelector('[data-action="play"]');
    if (!btn) return;
    btn.disabled = busy;
    btn.textContent = t(busy ? 'menu.loading' : 'menu.play');
  }

  #syncError() {
    const line = this.el.querySelector('[data-role="error"]');
    if (!line) return;
    line.textContent = this.error;
    line.hidden = !this.error;
  }

  #render() {
    const [brand, ...rest] = GAME_NAME.split(GAME_NAME_SEPARATOR);
    const sub = rest.join(GAME_NAME_SEPARATOR);
    this.el.innerHTML = `
      <div class="menu-bg"></div>
      <div class="menu-content">
        <div class="menu-frame p9 sym">
        <header class="menu-title">
          <h1>${esc(brand)}${sub ? `<span class="menu-title-crew">${esc(sub)}</span>` : ''}</h1>
          <p>${t('menu.title.tagline')}</p>
        </header>

        <nav class="menu-home" data-screen="home">
          <button class="menu-btn p9 cmp primary" data-action="play" ${this.busy ? 'disabled' : ''}>${t(this.busy ? 'menu.loading' : 'menu.play')}</button>
          <button class="menu-btn p9 cmp" data-action="settings">${t('menu.settings')}</button>
          <button class="menu-btn p9 cmp" data-action="credits">${t('menu.credits')}</button>
          <button class="menu-btn p9 cmp" data-action="rts">${t('menu.backToRts')}</button>
          <small class="menu-warn menu-error" data-role="error" role="alert" hidden></small>
          <small class="menu-version">${t('menu.version', { v: CREW_VERSION })}</small>
        </nav>

        <section class="menu-card settings" data-screen="settings"></section>

        <section class="menu-card credits" data-screen="credits">
          <h2>${t('credits.title')}</h2>
          <p class="credits-line">${t('credits.idea')}</p>
          <p class="credits-line">${t('credits.creator')}</p>
          <div class="menu-actions">
            <button class="menu-btn" data-action="home">${t('common.back')}</button>
          </div>
        </section>
        </div>
      </div>`;
    const settingsEl = this.el.querySelector('[data-screen="settings"]');
    if (this.settingsScreen) this.settingsScreen.attach(settingsEl);
    else this.settingsScreen = new SettingsScreen(settingsEl, { onBack: () => this.show(MENU.backScreen) });
    this.#syncError();
    this.show(this.screen);
  }

  #onClick(e) {
    const action = e.target.closest('button')?.dataset.action;
    if (action === 'play') this.onPlay?.();
    else if (action === 'settings') this.show('settings');
    else if (action === 'credits') this.show('credits');
    else if (action === 'rts') this.onExitToRts?.();
    else if (action === 'home') this.show(MENU.backScreen);
  }

  // Esc in a sub-screen = back (a dialog or a key capture in Settings handles Esc before this listener, see SettingsScreen)
  #onKey(e) {
    if (this.el.hidden || e.code !== 'Escape' || e.repeat || e.defaultPrevented) return;
    if (this.screen === 'settings') { e.preventDefault(); this.settingsScreen?.requestLeave(); }
    else if (this.screen !== MENU.backScreen) { e.preventDefault(); this.show(MENU.backScreen); }
  }

  dispose() {
    this.el.removeEventListener('click', this.onElClick);
    window.removeEventListener('keydown', this.onKeyDown);
    if (typeof this.offLanguage === 'function') this.offLanguage();
    this.settingsScreen?.dispose();
    this.settingsScreen = null;
    this.el.innerHTML = '';
  }
}
