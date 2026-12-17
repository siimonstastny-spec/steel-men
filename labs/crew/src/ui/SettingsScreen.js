// STEEL MEN: Crew - Settings screen (tabs: Game, Graphics, Audio, Controls, Keys, [C34] Profile = transfer code, an immediate action
// outside the draft: SettingsProfile.js). Edits go to a draft (SettingsDraft.js);
// the Save button writes them to the player profile (src/core/Profile.js) and applies them. Leaving with unsaved
// changes asks: Save / Discard / Back (ChoiceDialog.js). Cut down from the RTS settings screen.
import { graphicsPresetOf, graphicsPresetOptions } from '../core/Profile.js';
import { getAntialiasState, getDisplayInfo } from '../core/Graphics.js';
import {
  AIM_ASSIST_LEVELS, AUDIO_RANGE, AUDIO_VOLUMES, CONTROLS_RANGES, GRAPHICS, GYRO_MODES, GYRO_TARGETS, I18N, INGAME_SETTINGS, KEYBINDINGS, KEYS_FIXED, KEY_SLOTS,
  LEGS_MODES, MOUSE_BUTTONS, PERCENT_SCALE, SETTINGS_TABS, HUD_LEVELS,
  CROSSHAIRS, CROSSHAIR_COLORS, CROSSHAIR_COLOR_VALUES, HUD_SETTING_KEYS, COCKPIT_DATA,   // [C38] HUD section of the Game tab
} from '../config.js';
import { crosshairSvg } from '../view/arenaStyles.js';   // [C38] crosshair preview (the same drawing as the HUD)
import { onLanguageChange, t } from '../i18n/i18n.js';
import { REMAPPABLE, keyLabel, mouseCode } from './SettingsKeybindings.js';
import { SettingsDraft, fullscreenAvailable, isFullscreen } from './SettingsDraft.js';
import { choiceDialog } from './ChoiceDialog.js';
import { SettingsProfile } from './SettingsProfile.js';   // [C34] Profile tab: transfer code
import { SettingsPanel as TesterSettingsPanel } from '../tester/SettingsPanel.js';   // [TM2] tester mode section of the Game tab
import { ANNOUNCER_VOICES } from '../config.js';   // [C59] announcer voice options (Audio tab)
import { SUBTITLE_SIZES } from '../config.js';     // [C93] campaign radio / cutscene subtitle sizes (Audio tab)
import { ARENA_INTRO } from '../config.js';   // [C79] intro flyover modes (Game tab)
import { introMode, setIntroMode } from '../view/IntroFlyover.js';   // [C79] device storage, applies at once (not the draft)

const esc = (s) => String(s).replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

export class SettingsScreen {
  /**
   * @param {HTMLElement} el  container (the screen section inside the menu)
   * @param {{onBack?: () => void, inGame?: boolean}} opts  inGame (block C11): opened over the running arena from the pause menu -
   *   the tabs of INGAME_SETTINGS.hiddenTabs are left out, options that apply only in part at once carry a hint
   */
  constructor(el, { onBack, inGame = false } = {}) {
    this.onBack = onBack;
    this.inGame = inGame;
    this.tabs = inGame ? SETTINGS_TABS.filter((id) => !INGAME_SETTINGS.hiddenTabs.includes(id)) : SETTINGS_TABS;
    this.tab = this.tabs[0];
    this.listening = null;   // { action, slot } while waiting for a key / mouse button
    this.message = '';
    this.fullscreenRefused = false; // the browser / iframe refused requestFullscreen (hint shown in the Graphics tab)
    this.swallowClick = false;      // the click that ends a mouse press used to bind a mouse button must not press anything
    this.draft = new SettingsDraft();
    this.profilePanel = new SettingsProfile();   // [C34] an immediate action, outside the draft
    this.testerPanel = new TesterSettingsPanel();   // [TM2] immediate too (the switch is per device, not in the profile)
    this.onCaptureKey = (e) => this.#onKey(e);
    this.onCaptureMouse = (e) => this.#onMouse(e);
    this.onCaptureClick = (e) => { if (this.swallowClick) { e.preventDefault(); e.stopPropagation(); } };
    this.onContextMenu = (e) => { if (this.listening) e.preventDefault(); };
    window.addEventListener('keydown', this.onCaptureKey, true);
    window.addEventListener('mousedown', this.onCaptureMouse, true);
    window.addEventListener('click', this.onCaptureClick, true);
    window.addEventListener('contextmenu', this.onContextMenu, true);
    // Esc / F11 / the browser UI leave fullscreen without us: the switch follows the real state
    this.onFullscreenChange = () => { this.draft.syncFullscreen(isFullscreen()); this.render(); };
    document.addEventListener('fullscreenchange', this.onFullscreenChange);
    this.offLanguage = onLanguageChange(() => this.render());
    this.onElClick = (e) => this.#onClick(e);
    this.onElInput = (e) => this.#onInput(e);
    this.attach(el);
  }

  #detach() {
    if (!this.el) return;
    this.el.removeEventListener('click', this.onElClick);
    this.el.removeEventListener('input', this.onElInput);
    this.el.removeEventListener('change', this.onElInput);
  }

  /** Binds the screen to a (new) container, e.g. after the menu re-rendered itself; keeps the open tab */
  attach(el) {
    this.#detach();
    this.el = el;
    el.addEventListener('click', this.onElClick);
    el.addEventListener('input', this.onElInput);
    el.addEventListener('change', this.onElInput);
    this.render();
  }

  /** Called by the menu when the screen is opened */
  open() { this.listening = null; this.message = ''; this.fullscreenRefused = false; this.draft.discard(); this.profilePanel.invalidate(); this.testerPanel.reset(); this.render(); }

  /** Save button: applies the draft */
  save() {
    const wantFullscreen = this.draft.fullscreen;
    this.draft.commit();
    // Fullscreen needs a user gesture, so it is applied here (Save click), never on page load
    if (wantFullscreen !== isFullscreen()) {
      const result = wantFullscreen ? document.documentElement.requestFullscreen?.() : document.exitFullscreen?.();
      this.fullscreenRefused = false;
      Promise.resolve(result).catch(() => { this.fullscreenRefused = wantFullscreen; this.onFullscreenChange(); }); // refused: snap the switch back, say why
      this.draft.syncFullscreen(wantFullscreen); // optimistic; fullscreenchange corrects it
    }
    this.render();
  }

  /** Removes the document / window listeners */
  dispose() {
    document.removeEventListener('fullscreenchange', this.onFullscreenChange);
    window.removeEventListener('keydown', this.onCaptureKey, true);
    window.removeEventListener('mousedown', this.onCaptureMouse, true);
    window.removeEventListener('click', this.onCaptureClick, true);
    window.removeEventListener('contextmenu', this.onContextMenu, true);
    if (typeof this.offLanguage === 'function') this.offLanguage();
    this.profilePanel.dispose();
    this.testerPanel.dispose();   // [TM2]
    this.#detach();
  }

  /** Back button / any way out of the screen: unsaved changes ask Save / Discard / Back first */
  async requestLeave() {
    this.listening = null;
    if (this.draft.dirty) {
      const choice = await choiceDialog({
        messageKey: 'settings.unsaved.message',
        choices: [
          { id: 'back', labelKey: 'common.back' },
          { id: 'discard', labelKey: 'settings.discard', danger: true },
          { id: 'save', labelKey: 'settings.save' },
        ],
        cancelId: 'back',
        defaultId: 'save',
      });
      if (choice === 'back') { this.render(); return; }
      if (choice === 'save') this.save();
      else this.draft.discard();
    }
    this.onBack?.();
  }

  /** Enables the Save button only while there is something to save */
  #syncSave() {
    const dirty = this.draft.dirty;
    const btn = this.el.querySelector('[data-action="save"]');
    if (btn) btn.disabled = !dirty;
    const note = this.el.querySelector('[data-role="dirty-note"]');
    if (note) note.hidden = !dirty;
  }

  render() {
    this.el.innerHTML = `
      <h2>${t('settings.title')}</h2>
      <div class="tabs">${this.tabs.map((id) =>
        `<button class="tab ${id === this.tab ? 'on' : ''}" data-tab="${id}">${t(`settings.tab.${id}`)}</button>`).join('')}</div>
      <div class="tab-panel">${this.#panel()}</div>
      <p class="menu-warn small" data-role="dirty-note" ${this.draft.dirty ? '' : 'hidden'}>${t('settings.unsaved.note')}</p>
      <div class="menu-actions">
        <button class="menu-btn" data-action="back">${t('common.back')}</button>
        <button class="menu-btn primary" data-action="save" ${this.draft.dirty ? '' : 'disabled'}>${t('settings.save')}</button>
      </div>`;
    // [C34] the Profile panel fills its own container (it keeps its state across redraws)
    if (this.tab === 'profile') this.profilePanel.mount(this.el.querySelector('[data-role="profile-panel"]'));
    else this.profilePanel.unmount();
    if (this.tab === 'game') this.testerPanel.mount(this.el.querySelector('[data-role="tester-panel"]'));   // [TM2]
    else this.testerPanel.unmount();
  }

  #panel() {
    return { game: this.#game, graphics: this.#graphics, audio: this.#audio, controls: this.#controls, keys: this.#keys, profile: this.#profile }[this.tab].call(this);
  }

  /** [C34] Profile: the transfer code (src/ui/SettingsProfile.js draws it into this container) */
  #profile() {
    return '<div class="settings-profile" data-role="profile-panel"></div>';
  }

  // ---------- panels ----------

  /** Slider row bound to a draft path; `decimals` digits shown, or percent; [C64] `offText` shown instead of 0 */
  #slider(path, label, value, { min = 0, max = 1, step = 0.05, percent = false, decimals = 1, offText = '' } = {}) {
    const shown = this.#sliderText(value, percent, decimals, offText);
    return `<label class="setting-row"><span>${label}</span>
      <input type="range" data-path="${path}" data-type="number" data-percent="${percent}" data-decimals="${decimals}" data-off="${esc(offText)}" min="${min}" max="${max}" step="${step}" value="${value}">
      <output>${esc(shown)}</output></label>`;
  }

  /** Text beside a slider: percent / decimals; [C64] offText (when given) at 0 */
  #sliderText(value, percent, decimals, offText) {
    if (offText && value === 0) return offText;
    return percent ? `${Math.round(value * PERCENT_SCALE)} %` : value.toFixed(decimals);
  }

  #check(path, label, value) {
    return `<label class="setting-row check"><input type="checkbox" data-path="${path}" data-type="boolean" ${value ? 'checked' : ''}><span>${label}</span></label>`;
  }

  #game() {
    const lang = this.draft.language;
    // [C38] over the arena only INGAME_SETTINGS.gameSections (the HUD; language stays out)
    const show = (section) => !this.inGame || INGAME_SETTINGS.gameSections.includes(section);
    const language = show('language') ? `
      <label class="setting-row"><span>${t('settings.game.language')}</span>
        <select data-role="language">${I18N.languages.map((l) =>
          `<option value="${l}" ${l === lang ? 'selected' : ''}>${esc(I18N.names[l])}</option>`).join('')}</select></label>
      <p class="menu-muted small">${t('settings.game.profileNote')}</p>` : '';
    return `${language}${show('hud') ? this.#hudSection() : ''}${this.#introRow()}<div class="settings-tester" data-role="tester-panel"></div>`;   // [TM2] also over the arena
  }

  /** [C79] intro flyover of a Defense map: always / first time on the map / never (this device; applies at once) */
  #introRow() {
    const mode = introMode();
    return `
      <label class="setting-row"><span>${t('settings.game.intro')}</span>
        <select data-role="intro-flyover">${ARENA_INTRO.modes.map((m) =>
          `<option value="${m}" ${m === mode ? 'selected' : ''}>${esc(t(`settings.game.intro.${m}`))}</option>`).join('')}</select></label>
      <p class="menu-muted small">${t('settings.game.intro.hint')}</p>`;
  }

  /** [C38] HUD section of the Game tab: level, size, crosshair shape (with a preview in the chosen colour) and colour */
  #hudSection() {
    const c = this.draft.settings.controls;
    const select = (key, values, labelKey) => `
      <select data-path="controls.${key}" data-type="string">${values.map((m) =>
        `<option value="${m}" ${m === c[key] ? 'selected' : ''}>${esc(t(`${labelKey}.${m}`))}</option>`).join('')}</select>`;
    return `
      <div class="row-label settings-hud-title">${t('settings.game.hud')}</div>
      <label class="setting-row"><span>${t('settings.game.hudLevel')}</span>${select('hudLevel', HUD_LEVELS, 'settings.game.hudLevel')}</label>
      ${this.#slider('controls.hudScale', t('settings.game.hudScale'), c.hudScale, { ...CONTROLS_RANGES.hudScale, percent: true })}
      ${this.#slider('controls.lens', t('settings.game.lens'), c.lens,
        { ...CONTROLS_RANGES.lens, percent: true, offText: t('settings.game.lensOff') })}
      <p class="menu-muted small">${t('settings.game.lensHint')}</p>
      ${this.#check('controls.rearView', t('settings.game.rearView'), c.rearView)}
      <p class="menu-muted small">${t('settings.game.rearView.hint')}</p>
      ${this.#check('controls.healthBars', t('settings.game.healthBars'), c.healthBars)}
      <p class="menu-muted small">${t('settings.game.healthBars.hint')}</p>
      <label class="setting-row"><span>${t('settings.game.crosshair')}</span>${select('crosshair', CROSSHAIRS, 'settings.game.crosshair')}
        <span class="crosshair-preview" data-role="crosshair-preview" aria-hidden="true">${this.#crosshairPreview()}</span></label>
      <label class="setting-row"><span>${t('settings.game.crosshairColor')}</span>${select('crosshairColor', CROSSHAIR_COLORS, 'settings.game.crosshairColor')}</label>
      ${this.#check('audio.alertStrips', t('settings.audio.alertStrips'), this.draft.settings.audio.alertStrips)}
      ${this.#check('audio.alertVignette', t('settings.audio.alertVignette'), this.draft.settings.audio.alertVignette)}
      <div class="menu-actions left"><button class="menu-btn" data-action="reset-hud">${t('common.reset')}</button></div>`;
  }

  /** [C38] Crosshair preview markup in the draft's shape and colour ('cockpit' = the default cockpit glow: the screen
   *  does not know which cockpit the next match uses) */
  #crosshairPreview() {
    const c = this.draft.settings.controls;
    const color = CROSSHAIR_COLOR_VALUES[c.crosshairColor] ?? COCKPIT_DATA.glass.glow;
    return crosshairSvg(c.crosshair, color);
  }

  #graphics() {
    const current = this.draft.settings.graphics.quality;
    const adv = this.draft.settings.graphics.advanced;
    const fsOk = fullscreenAvailable();
    const detected = this.#detectedText();
    const advRows = Object.entries(GRAPHICS.advanced).map(([key, spec]) => {
      const label = t(`settings.graphics.adv.${key}`);
      if (spec.type === 'boolean') {
        return `<label class="setting-row check"><input type="checkbox" data-role="gfx-adv" data-key="${key}" ${adv[key] ? 'checked' : ''}><span>${label}</span></label>${spec.reload ? this.#reloadHint(key, adv[key]) : ''}`;
      }
      const opts = spec.values.map((v) => {
        const text = spec.percent ? `${Math.round(v * PERCENT_SCALE)} %` : t(`settings.graphics.adv.${key}.${v}`);
        return `<option value="${v}" ${v === adv[key] ? 'selected' : ''}>${esc(text)}</option>`;
      }).join('');
      const hint = this.inGame && INGAME_SETTINGS.nextStartOptions.includes(key)
        ? `<p class="menu-muted small">${t(`settings.graphics.adv.${key}.nextStart`)}</p>` : '';   // [C11] only part of it applies at once
      return `<label class="setting-row"><span>${label}</span><select data-role="gfx-adv" data-key="${key}">${opts}</select></label>${hint}`;
    }).join('');
    return `
      <label class="setting-row check" title="${esc(t('settings.graphics.fullscreen.hint'))}">
        <input type="checkbox" data-role="fullscreen" ${this.draft.fullscreen ? 'checked' : ''} ${fsOk ? '' : 'disabled'}>
        <span>${t('settings.graphics.fullscreen')}</span></label>
      <p class="menu-muted small" ${fsOk ? 'hidden' : ''}>${t('settings.graphics.fullscreen.unavailable')}</p>
      <p class="menu-warn" role="alert" ${this.fullscreenRefused ? '' : 'hidden'}>${t('settings.graphics.fullscreen.refused')}</p>
      <div class="row-label">${t('settings.graphics.quality')}</div>
      <div class="factions">${GRAPHICS.qualities.map((q) => `
        <button class="faction ${q === current ? 'on' : ''}" data-quality="${q}">
          <b>${t(`settings.graphics.${q}`)}</b><small>${t(`settings.graphics.${q}.hint`)}</small>
        </button>`).join('')}</div>
      <p class="menu-muted small gfx-custom" ${current === GRAPHICS.customQuality ? '' : 'hidden'}>${t('settings.graphics.custom')}</p>
      <p class="menu-muted small gfx-detected" ${detected ? '' : 'hidden'}>${esc(detected)}</p>
      <div class="row-label gfx-advanced-title">${t('settings.graphics.advanced')}</div>
      <div class="gfx-advanced">${advRows}</div>`;
  }

  /** The graphics card the game found (the WebGL renderer name); '' = unknown */
  #detectedText() {
    const d = getDisplayInfo();
    const gpu = d.gpuLabel || d.gpuName;
    return gpu ? t('settings.graphics.detected', { items: gpu }) : '';
  }

  /** Hint under an option that applies only when a renderer is created (GRAPHICS.advanced[key].reload; today antialias):
   *  changed vs. the main renderer -> "after reload"; on but switched off by the size rule -> "off automatically" */
  #reloadHint(key, value) {
    const state = getAntialiasState();
    if (state.option === null) return '';
    if (value !== state.option) return `<p class="menu-warn small">${t(`settings.graphics.adv.${key}.reload`)}</p>`;
    if (value && state.autoOff) return `<p class="menu-muted small">${t(`settings.graphics.adv.${key}.autoOff`)}</p>`;
    return '';
  }

  #audio() {
    const a = this.draft.settings.audio;
    return `
      ${AUDIO_VOLUMES.map((id) => this.#slider(`audio.${id}`, t(`settings.audio.${id}`), a[id], { ...AUDIO_RANGE, percent: true })).join('')}
      <label class="setting-row"><span>${t('settings.audio.voice')}</span>
        <select data-path="audio.voice" data-type="string">${ANNOUNCER_VOICES.map((v) =>
          `<option value="${v}" ${v === a.voice ? 'selected' : ''}>${esc(t(`settings.audio.voice.${v}`))}</option>`).join('')}</select></label>
      <p class="menu-muted small">${t('settings.audio.voiceNote')}</p>
      ${this.#check('audio.dub', t('settings.audio.dub'), a.dub)}
      ${this.#check('audio.radio', t('settings.audio.radio'), a.radio)}
      <label class="setting-row"><span>${t('settings.audio.subtitleSize')}</span>
        <select data-path="audio.subtitleSize" data-type="string">${SUBTITLE_SIZES.map((v) =>
          `<option value="${v}" ${v === a.subtitleSize ? 'selected' : ''}>${esc(t(`settings.audio.subtitleSize.${v}`))}</option>`).join('')}</select></label>
      <p class="menu-muted small">${t('settings.audio.dubNote')}</p>
      <p class="menu-muted small">${t('settings.audio.note')}</p>
      <div class="menu-actions left"><button class="menu-btn" data-action="reset-audio">${t('common.reset')}</button></div>`;
  }

  #controls() {
    const c = this.draft.settings.controls;
    const R = CONTROLS_RANGES;
    return `
      ${this.#slider('controls.mouseSensX', t('settings.controls.mouseSensX'), c.mouseSensX, R.mouseSensX)}
      ${this.#slider('controls.mouseSensY', t('settings.controls.mouseSensY'), c.mouseSensY, R.mouseSensY)}
      ${this.#check('controls.invertY', t('settings.controls.invertY'), c.invertY)}
      <label class="setting-row"><span>${t('settings.controls.legsMode')}</span>
        <select data-path="controls.legsMode" data-type="string">${LEGS_MODES.map((m) =>
          `<option value="${m}" ${m === c.legsMode ? 'selected' : ''}>${esc(t(`settings.controls.legsMode.${m}`))}</option>`).join('')}</select></label>
      <label class="setting-row"><span>${t('settings.controls.aimAssist')}</span>
        <select data-path="controls.aimAssist" data-type="string">${AIM_ASSIST_LEVELS.map((m) =>
          `<option value="${m}" ${m === c.aimAssist ? 'selected' : ''}>${esc(t(`settings.controls.aimAssist.${m}`))}</option>`).join('')}</select></label>
      ${this.#check('controls.touchFireButtons', t('settings.controls.touchFireButtons'), c.touchFireButtons)}
      ${this.#slider('controls.touchSens', t('settings.controls.touchSens'), c.touchSens, R.touchSens)}
      ${this.#slider('controls.touchScale', t('settings.controls.touchScale'), c.touchScale, R.touchScale)}
      ${this.#check('controls.leftHanded', t('settings.controls.leftHanded'), c.leftHanded)}
      <label class="setting-row"><span>${t('settings.controls.gyroMode')}</span>
        <select data-path="controls.gyroMode" data-type="string">${GYRO_MODES.map((m) =>
          `<option value="${m}" ${m === c.gyroMode ? 'selected' : ''}>${esc(t(`settings.controls.gyroMode.${m}`))}</option>`).join('')}</select></label>
      <label class="setting-row"><span>${t('settings.controls.gyroTarget')}</span>
        <select data-path="controls.gyroTarget" data-type="string">${GYRO_TARGETS.map((m) =>
          `<option value="${m}" ${m === c.gyroTarget ? 'selected' : ''}>${esc(t(`settings.controls.gyroTarget.${m}`))}</option>`).join('')}</select></label>
      ${this.#slider('controls.gyroSens', t('settings.controls.gyroSens'), c.gyroSens, R.gyroSens)}
      ${this.#slider('controls.walkBob', t('settings.controls.walkBob'), c.walkBob, { ...R.walkBob, percent: true })}
      ${this.#slider('controls.cabinMotion', t('settings.controls.cabinMotion'), c.cabinMotion, { ...R.cabinMotion, percent: true })}
      <p class="menu-muted small">${t('settings.controls.cabinMotionHint')}</p>
      <p class="menu-muted small">${t('settings.controls.note')}</p>
      <div class="menu-actions left"><button class="menu-btn" data-action="reset-controls">${t('common.reset')}</button></div>`;
  }

  #keys() {
    const rows = REMAPPABLE.map((action) => `
      <div class="key-row"><span>${t(`key.${action}`)}</span>
        ${Array.from({ length: KEY_SLOTS }, (_, slot) => {
          const listening = this.listening?.action === action && this.listening.slot === slot;
          const code = this.draft.keysOf(action)[slot];
          return `<button class="key-slot ${listening ? 'listening' : ''}" data-key-action="${action}" data-slot="${slot}" title="${esc(t(`key.slot${slot + 1}`))}">
            ${listening ? t('settings.keys.pressKey') : (code ? esc(keyLabel(code)) : `<i>${t('settings.keys.unbound')}</i>`)}</button>`;
        }).join('')}
      </div>`).join('');
    const fixed = KEYS_FIXED.map((action) => `
      <div class="key-row"><span>${t(`key.${action}`)}</span>
        ${KEYBINDINGS[action].map((code) => `<button class="key-slot" disabled>${esc(keyLabel(code))}</button>`).join('')}
      </div>`).join('');
    return `
      <p class="menu-muted small">${t('settings.keys.hint')}</p>
      <p class="menu-warn" data-role="key-message" ${this.message ? '' : 'hidden'}>${esc(this.message)}</p>
      ${rows}${fixed}
      <div class="menu-actions left"><button class="menu-btn" data-action="reset-keys">${t('settings.keys.resetKeys')}</button></div>`;
  }

  // ---------- events ----------

  #onClick(e) {
    const btn = e.target.closest('button');
    if (!btn) return;
    const d = btn.dataset;
    if (d.tab) {
      if (d.tab === 'profile' && this.tab !== 'profile') this.profilePanel.invalidate();   // [C34] a fresh code each time the tab opens
      this.tab = d.tab; this.listening = null; this.message = ''; this.render();
    }
    else if (d.action === 'back') this.requestLeave();
    else if (d.action === 'save') this.save();
    else if (d.keyAction !== undefined) {
      this.listening = { action: d.keyAction, slot: Number(d.slot) };
      this.message = '';
      this.render();
    } else if (d.action === 'reset-keys') { this.draft.resetKeys(); this.message = ''; this.render(); }
    else if (d.action === 'reset-controls') { this.draft.resetGroup('controls', HUD_SETTING_KEYS); this.render(); }   // [C38] HUD fields: Game tab
    else if (d.action === 'reset-hud') { this.draft.resetFields('controls', HUD_SETTING_KEYS); this.render(); }      // [C38]
    else if (d.action === 'reset-audio') { this.draft.resetGroup('audio'); this.render(); }
    else if (d.quality) { this.#setPreset(d.quality); this.render(); }
  }

  /** A preset button overwrites every advanced option */
  #setPreset(id) {
    this.draft.set('graphics.advanced', graphicsPresetOptions(id));
    this.draft.set('graphics.quality', id);
  }

  /** One advanced option changed by hand: the preset follows (Full / Reduced when it matches one, else Custom) */
  #setAdvanced(input) {
    const key = input.dataset.key;
    const spec = GRAPHICS.advanced[key];
    const value = spec.type === 'boolean' ? input.checked : spec.values.find((v) => String(v) === input.value);
    if (value === undefined) return;
    this.draft.set(`graphics.advanced.${key}`, value);
    this.draft.set('graphics.quality', graphicsPresetOf(this.draft.settings.graphics.advanced));
  }

  #onInput(e) {
    const target = e.target;
    if (target.dataset.role === 'language') { this.draft.set('language', target.value); this.#syncSave(); return; }
    if (target.dataset.role === 'gfx-adv') { this.#setAdvanced(target); this.render(); return; }
    if (target.dataset.role === 'fullscreen') { this.draft.fullscreen = target.checked; this.#syncSave(); return; }
    if (target.dataset.role === 'intro-flyover') { setIntroMode(target.value); return; }   // [C79] outside the draft
    const { path, type } = target.dataset;
    if (!path) return;
    const value = type === 'boolean' ? target.checked : type === 'number' ? Number(target.value) : target.value.trim();
    this.draft.set(path, value);
    if (type === 'number') {
      target.nextElementSibling.textContent = this.#sliderText(value, target.dataset.percent === 'true',
        Number(target.dataset.decimals), target.dataset.off ?? '');   // [C64] offText at 0
    }
    // [C59] a sample in the chosen voice; loaded on demand (the announcer pulls in the simulation modules the menu does not
    // need); the audio context may start after the await thanks to the page's earlier user activation
    if (path === 'audio.voice' && e.type === 'change') {
      import('../audio/Announcer.js').then((m) => m.previewAnnouncerVoice(value)).catch((err) => console.warn('[settings] voice preview', err));
    }
    if (path === 'controls.crosshair' || path === 'controls.crosshairColor') {   // [C38] the preview follows at once
      const preview = this.el.querySelector('[data-role="crosshair-preview"]');
      if (preview) preview.innerHTML = this.#crosshairPreview();
    }
    this.#syncSave();
  }

  /** Binds `code` to the slot that is waiting (validation message on a refusal) and ends listening */
  #bind(code) {
    const { action, slot } = this.listening;
    const problem = this.draft.validateKey(action, slot, code);
    if (problem) {
      this.message = this.#problemText(problem, code);
    } else {
      this.draft.setKey(action, slot, code);
      this.message = '';
    }
    this.listening = null;
    this.render();
  }

  // Captures the next key while a slot is waiting (capture phase: nothing else sees it)
  #onKey(e) {
    if (!this.listening || this.el.closest('[hidden]')) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.repeat) return;
    const { action, slot } = this.listening;
    if (e.code === 'Escape') { this.listening = null; this.render(); return; }
    if (e.code === 'Backspace' || e.code === 'Delete') { this.draft.setKey(action, slot, null); this.listening = null; this.render(); return; }
    this.#bind(e.code);
  }

  /** Stops waiting for a key without redrawing (a redraw under the pointer would swallow the click that is being made):
   *  only the waiting slot gets its label back */
  #cancelListening() {
    const { action, slot } = this.listening;
    this.listening = null;
    const btn = this.el.querySelector(`[data-key-action="${action}"][data-slot="${slot}"]`);
    if (!btn) return;
    btn.classList.remove('listening');
    const code = this.draft.keysOf(action)[slot];
    btn.innerHTML = code ? esc(keyLabel(code)) : `<i>${t('settings.keys.unbound')}</i>`;
  }

  // Captures the next mouse button (Mouse0 / Mouse1 / Mouse2) while a slot is waiting
  #onMouse(e) {
    if (!this.listening || this.el.closest('[hidden]') || !MOUSE_BUTTONS.includes(e.button)) return;
    if (!e.target.closest?.('[data-key-action]')) { this.#cancelListening(); return; } // a press anywhere else only cancels (and presses that button normally)
    e.preventDefault();
    e.stopPropagation();
    this.swallowClick = true;   // the click that follows this press must not press the button under the pointer
    window.addEventListener('mouseup', () => setTimeout(() => { this.swallowClick = false; }), { once: true, capture: true });
    this.#bind(mouseCode(e.button));
  }

  #problemText({ reason, other }, code) {
    const key = keyLabel(code) || code;
    if (reason === 'conflict') return t('settings.keys.conflict', { key, action: t(`key.${other}`) });
    return t('settings.keys.forbidden', { key });
  }
}
