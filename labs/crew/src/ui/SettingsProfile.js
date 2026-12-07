// STEEL MEN: Crew - Settings -> Profile tab (block C34): the transfer code of the player's progress (pilots with their progress,
// cosmetics), to continue on another device. The field shows the code of this device; pasting another code and pressing Load checks
// it (src/core/ProfileTransfer.js), asks with a summary and imports it (Profile.js applyTransferData: backup first, settings stay).
// A refused code puts the field back to this device's code and says why. The import is immediate: it has nothing to do with the
// settings draft and its Save button. "Restore previous progress" swaps the backup back in (with a confirmation).
//
// Used by SettingsScreen: the panel container is <div data-role="profile-panel">; mount(el) after every render of the screen,
// unmount() when another tab opens, invalidate() when the tab is opened (a fresh code), dispose() with the screen.
import {
  applyTransferData, getProfileBackupInfo, getTransferData, previewTransferData, restoreProfileBackup, setPilotFactions,
} from '../core/Profile.js';
import { decodeTransfer, encodeTransfer, normalizeTransferText } from '../core/ProfileTransfer.js';
import { getLanguage, t } from '../i18n/i18n.js';
import { choiceDialog } from './ChoiceDialog.js';
import { ensureHangarData, hangarDataNow } from './HangarContext.js';
import { esc, money } from './HangarFormat.js';
import { pilotFactionName, pilotLevel } from './PilotFormat.js';

const KIND = Object.freeze({ OK: 'ok', WARN: 'warn', INFO: 'info' });
const DATE_FORMAT = Object.freeze({ dateStyle: 'medium', timeStyle: 'short' });

/** A savedAt / backup time in the player's language */
function formatDate(iso) {
  const d = new Date(iso ?? NaN);
  if (!Number.isFinite(d.getTime())) return t('settings.profile.unknownDate');
  try {
    return d.toLocaleString(getLanguage(), DATE_FORMAT);
  } catch {
    return d.toLocaleString();
  }
}

/** "Alpha (Faction, Level 3, 1 200 credits), Bravo (...)" of a preview summary */
function pilotsText(summary) {
  if (summary.pilots.length === 0) return t('settings.profile.noPilots');
  const d = hangarDataNow();
  return summary.pilots.map((p) => t('settings.profile.pilotLine', {
    name: p.name,
    faction: pilotFactionName(p.faction, d?.catalog ?? null) || t('settings.profile.unknownFaction'),
    level: pilotLevel(p, d?.progression ?? null),
    credits: money(p.credits),
  })).join(', ');
}

export class SettingsProfile {
  constructor() {
    this.root = null;
    this.code = null;        // this device's code; null = being generated, '' = generating failed
    this.pending = false;    // a code is being generated
    this.job = 0;            // generation counter: an old result after invalidate() is thrown away
    this.message = null;     // { key, params, kind } under the field
    this.busy = false;       // an import / restore is running (buttons off)
    this.disposed = false;
    this.onClick = (e) => this.#onClick(e);
  }

  /** The tab was opened: the code is generated again, old messages go */
  invalidate() {
    this.job++;
    this.code = null;
    this.pending = false;
    this.message = null;
  }

  /** Binds the panel to its container (after every render of the Settings screen) and fills it */
  mount(root) {
    this.unmount();
    if (!root || this.disposed) return;
    this.root = root;
    root.addEventListener('click', this.onClick);
    this.#render();
    if (this.code === null && !this.pending) this.#generate();
  }

  unmount() {
    this.root?.removeEventListener('click', this.onClick);
    this.root = null;
  }

  dispose() {
    this.disposed = true;
    this.job++;
    this.unmount();
  }

  // ---------- drawing ----------

  #field() { return this.root?.querySelector('[data-role="profile-code"]') ?? null; }

  #render() {
    if (!this.root) return;
    const backup = getProfileBackupInfo();
    this.root.innerHTML = `
      <p class="menu-muted small">${t('settings.profile.intro')}</p>
      <div class="row-label">${t('settings.profile.code')}</div>
      <textarea class="profile-code" data-role="profile-code" rows="3" spellcheck="false" autocomplete="off" autocapitalize="off" autocorrect="off"
        aria-label="${esc(t('settings.profile.code'))}" placeholder="${esc(t('settings.profile.preparing'))}"></textarea>
      <p class="profile-message small" data-role="profile-message" role="status" aria-live="polite" hidden></p>
      <div class="menu-actions left profile-actions">
        <button class="menu-btn" data-profile="copy">${t('settings.profile.copy')}</button>
        <button class="menu-btn" data-profile="load">${t('settings.profile.load')}</button>
      </div>
      <p class="menu-muted small">${t('settings.profile.hint')}</p>
      ${backup ? `<div class="profile-backup">
        <button class="menu-btn" data-profile="restore">${t('settings.profile.restore')}</button>
        <small class="menu-muted">${esc(t('settings.profile.backupFrom', { date: formatDate(backup.backedUpAt) }))}</small></div>` : ''}`;
    this.#resetField();
    this.#syncMessage();
    this.#syncButtons();
  }

  /** The field back to this device's code (a refused / cancelled paste) */
  #resetField() {
    const f = this.#field();
    if (f) f.value = this.code ?? '';
  }

  #say(key, kind = KIND.INFO, params = {}) {
    this.message = key ? { key, kind, params } : null;
    this.#syncMessage();
  }

  #syncMessage() {
    const el = this.root?.querySelector('[data-role="profile-message"]');
    if (!el) return;
    el.hidden = !this.message;
    el.textContent = this.message ? t(this.message.key, this.message.params) : '';
    el.className = `profile-message small ${this.message ? `is-${this.message.kind}` : ''}`;
  }

  #syncButtons() {
    if (!this.root) return;
    const ready = this.code !== null;
    const f = this.#field();
    if (f) { f.disabled = !ready; f.readOnly = this.busy; }
    for (const b of this.root.querySelectorAll('[data-profile]')) {
      b.disabled = this.busy || !ready || (b.dataset.profile === 'copy' && !this.code);
    }
  }

  #setBusy(on) {
    this.busy = on;
    this.#syncButtons();
  }

  // ---------- actions ----------

  async #generate() {
    const job = ++this.job;
    this.pending = true;
    this.code = null;
    this.#render();
    let code = '';
    try {
      code = await encodeTransfer(getTransferData());
    } catch {
      code = '';
    }
    if (job !== this.job || this.disposed) return;
    this.pending = false;
    this.code = code;
    if (!code) this.message = { key: 'settings.profile.error.encode', kind: KIND.WARN, params: {} };
    this.#render();
  }

  #onClick(e) {
    const btn = e.target.closest('[data-profile]');
    if (!btn || btn.disabled) return;
    const action = btn.dataset.profile;
    if (action === 'copy') this.#copy();
    else if (action === 'load') this.#load();
    else if (action === 'restore') this.#restore();
  }

  /** Copies this device's code (the field shows it again); without the Clipboard API the text is selected for a manual copy */
  async #copy() {
    if (!this.code) return;
    this.#resetField();
    try {
      await navigator.clipboard.writeText(this.code);
      this.#say('settings.profile.copied', KIND.OK);
    } catch {
      const f = this.#field();
      f?.focus();
      f?.select();
      this.#say('settings.profile.copyManual', KIND.WARN);
    }
  }

  /** The panel is no longer on screen (disposed, another tab, Settings left / hidden): an async step must stop here */
  #gone() {
    return this.disposed || !this.root?.isConnected || !!this.root.closest('[hidden]');
  }

  /** A refused code: the field back to this device's code + the reason */
  #refuse(error) {
    this.#resetField();
    this.#say(`settings.profile.error.${error}`, KIND.WARN);
  }

  async #load() {
    if (this.busy || this.code === null) return;
    const text = this.#field()?.value ?? '';
    if (this.code && normalizeTransferText(text) === this.code) { this.#resetField(); this.#say('settings.profile.same'); return; }
    this.#setBusy(true);
    try {
      // the catalog first: a pilot of an unknown faction must be refused now, not dropped quietly at the next start
      const hangar = await ensureHangarData().catch(() => null);
      if (hangar) setPilotFactions(hangar.catalog.factionIds, hangar.catalog.config.start.faction);
      const decoded = await decodeTransfer(text);
      if (this.#gone()) return;   // the tab / Settings was left while waiting: no dialog over another screen
      if (!decoded.ok) { this.#refuse(decoded.error); return; }
      const preview = previewTransferData(decoded.data, { savedAt: decoded.savedAt });
      if (this.#gone()) return;
      if (!preview.ok) { this.#refuse(preview.error); return; }
      if (preview.summary.same) { this.#resetField(); this.#say('settings.profile.sameData'); return; }
      const s = preview.summary;
      const choice = await choiceDialog({
        messageKey: 'settings.profile.confirm',
        params: { date: formatDate(s.savedAt), pilots: pilotsText(s), cosmetics: s.cosmetics },
        choices: [
          { id: 'cancel', labelKey: 'common.cancel' },
          { id: 'load', labelKey: 'settings.profile.load', danger: true },
        ],
        cancelId: 'cancel',
        defaultId: 'cancel',
      });
      if (this.#gone()) return;
      if (choice !== 'load') { this.#resetField(); this.#say(null); return; }
      if (!applyTransferData(decoded.data)) { this.#refuse('failed'); return; }
      this.message = { key: 'settings.profile.loaded', kind: KIND.OK, params: {} };
      this.busy = false;
      await this.#generate();
    } finally {
      this.#setBusy(false);
    }
  }

  /** Swaps the backup of the last import back in (asks first) */
  async #restore() {
    const info = getProfileBackupInfo();
    if (!info || this.busy) return;
    this.#setBusy(true);
    try {
      const choice = await choiceDialog({
        messageKey: 'settings.profile.restore.confirm',
        params: { date: formatDate(info.backedUpAt) },
        choices: [
          { id: 'cancel', labelKey: 'common.cancel' },
          { id: 'restore', labelKey: 'settings.profile.restore', danger: true },
        ],
        cancelId: 'cancel',
        defaultId: 'cancel',
      });
      if (this.#gone() || choice !== 'restore') return;
      if (!restoreProfileBackup()) { this.#say('settings.profile.error.failed', KIND.WARN); return; }
      this.message = { key: 'settings.profile.restored', kind: KIND.OK, params: {} };
      this.busy = false;
      await this.#generate();
    } finally {
      this.#setBusy(false);
    }
  }
}
