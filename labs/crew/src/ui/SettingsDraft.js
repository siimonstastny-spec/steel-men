// STEEL MEN: Crew - draft of the player settings edited in the Settings screen. Nothing reaches the profile
// (key bindings, language, volumes, graphics, controls) until commit() - the Save button. discard() throws the draft away.
import { SETTINGS_DEFAULTS } from '../config.js';
import { getControls, getSettings, replaceSetting, updateSettings } from '../core/Profile.js';
import { getLanguage, setLanguage } from '../i18n/i18n.js';
import { REMAPPABLE, defaultKeys, keybindingsDiff, resolveKeybindings, validateKey } from './SettingsKeybindings.js';

const clone = (v) => JSON.parse(JSON.stringify(v));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** True while the page is shown in browser fullscreen */
export const isFullscreen = () => !!document.fullscreenElement;
/** False when the browser forbids fullscreen (iframe without permission, unsupported) */
export const fullscreenAvailable = () => !!document.fullscreenEnabled;

export class SettingsDraft {
  constructor() { this.discard(); }

  /** (Re)starts the draft from the saved settings */
  discard() {
    const { keybindings, arena, ...rest } = getSettings();   // arena (battle setup) is edited on its own screen, a draft must never overwrite it
    this.settings = clone(rest);
    this.settings.controls = getControls();   // complete + clamped
    this.keys = resolveKeybindings(keybindings);
    // Fullscreen is browser state, not profile data (a browser only enters it from a user gesture): the draft starts
    // from the real state, the screen applies the wish on Save (SettingsScreen.save)
    this.fullscreen = isFullscreen();
    this.base = this.#snapshot();
  }

  #snapshot() { return JSON.stringify({ s: this.settings, k: this.keys, f: this.fullscreen }); }

  /** The real fullscreen state changed (Esc, F11, Save): draft and baseline both follow it, so the switch stays honest */
  syncFullscreen(on) {
    const wasDirty = this.dirty;
    this.fullscreen = on;
    const base = JSON.parse(this.base);
    base.f = on;
    this.base = JSON.stringify(base);
    return wasDirty;
  }

  get dirty() { return this.#snapshot() !== this.base; }

  /** Language shown in the selector (the saved one, or the detected one while none is saved) */
  get language() { return this.settings.language ?? getLanguage(); }

  /** Sets a value by dotted path ('controls.invertY') */
  set(path, value) {
    const keys = path.split('.');
    const last = keys.pop();
    const target = keys.reduce((obj, k) => (obj[k] ??= {}), this.settings);
    target[last] = value;
  }

  /** Puts one settings group back to the shipped defaults (in the draft only); [C38] fields in `keep` stay as they are
   *  (the HUD fields of settings.controls live in the Game tab, the Controls tab's reset leaves them) */
  resetGroup(key, keep = []) {
    const old = this.settings[key];
    this.settings[key] = clone(SETTINGS_DEFAULTS[key]);
    for (const k of keep) if (old && old[k] !== undefined) this.settings[key][k] = old[k];
  }

  /** [C38] Puts only `fields` of one settings group back to the shipped defaults (in the draft only) */
  resetFields(key, fields) {
    for (const k of fields) this.set(`${key}.${k}`, clone(SETTINGS_DEFAULTS[key][k]));
  }

  // ---------- key bindings ----------

  keysOf(action) { return [...this.keys[action]]; }

  /** @returns {null | {reason: 'forbidden'|'conflict', other?: string}} */
  validateKey(action, slot, code) { return validateKey(this.keys, action, slot, code); }

  setKey(action, slot, code) {
    const list = this.keysOf(action);
    while (list.length <= slot) list.push(null);
    list[slot] = code;
    this.keys[action] = list.filter(Boolean);
  }

  resetKeys() { for (const a of REMAPPABLE) this.keys[a] = defaultKeys(a); }

  // ---------- saving ----------

  /** Applies the draft: key bindings (only the remapped ones are stored), settings groups, language. Returns true when volumes changed. */
  commit() {
    const saved = getSettings();
    const audioChanged = !same(saved.audio, this.settings.audio);
    const diff = keybindingsDiff(this.keys);
    if (!same(saved.keybindings ?? {}, diff)) replaceSetting('keybindings', diff);
    // Everything else, only the groups that changed (listeners such as Graphics re-apply just those)
    const patch = {};
    for (const [k, v] of Object.entries(this.settings)) {
      if (k === 'language' || same(saved[k], v)) continue;
      patch[k] = clone(v);
    }
    if (Object.keys(patch).length) updateSettings(patch);
    if (this.settings.language && this.settings.language !== saved.language) setLanguage(this.settings.language);
    this.discard(); // new baseline = what was just saved
    return audioChanged;
  }
}
