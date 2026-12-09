// STEEL MEN: Crew - the tester mode section of Settings -> Game (block TM2): the switch, how many games are stored and how
// big, "Export all" (.smtests bundle) and "Delete the logs" (asks first). An immediate action like the Profile tab: it has
// nothing to do with the settings draft and its Save button. SettingsScreen mounts it into <div data-role="tester-panel">
// after every render and unmounts it when the tab changes.
import { TESTER } from '../config.js';
import { t } from '../i18n/i18n.js';
import { choiceDialog } from '../ui/ChoiceDialog.js';
import { deleteAll, downloadAll, isEnabled, recoverAbandoned, setEnabled, summary } from './TestMode.js';

const MB = 1024 * 1024;
const MB_DECIMALS = 1;

export class SettingsPanel {
  constructor() {
    this.root = null;
    this.stats = null;      // { count, bytes, persistent } | null while loading
    this.message = '';
    this.busy = false;
    this.disposed = false;
    this.job = 0;
    this.onClick = (e) => this.#onClick(e);
    this.onChange = (e) => this.#onChange(e);
  }

  mount(root) {
    this.unmount();
    if (!root || this.disposed) return;
    this.root = root;
    root.addEventListener('click', this.onClick);
    root.addEventListener('change', this.onChange);
    this.#render();
    // the Settings screen also renders this tab inside the hidden menu: storage is touched only while the tab is really shown
    if (!root.closest('[hidden]')) this.#load();
  }

  /** The Settings screen was opened anew: the "applies from the next round" note goes */
  reset() { this.message = ''; }

  unmount() {
    this.root?.removeEventListener('click', this.onClick);
    this.root?.removeEventListener('change', this.onChange);
    this.root = null;
    this.job++;
  }

  dispose() { this.disposed = true; this.unmount(); }

  async #load() {
    const job = ++this.job;
    try {
      await recoverAbandoned();
      const s = await summary();
      if (job !== this.job || !this.root) return;
      this.stats = s;
    } catch (err) {
      console.warn('[crew] tester: summary failed', err);
      this.stats = { count: 0, bytes: 0, persistent: false };
    }
    this.#render();
  }

  #render() {
    if (!this.root) return;
    const on = isEnabled();
    const s = this.stats;
    const size = s ? (s.bytes / MB).toFixed(MB_DECIMALS) : '-';
    this.root.innerHTML = `
      <div class="row-label">${t('tester.settings.title')}</div>
      <label class="setting-row check"><input type="checkbox" data-role="tester-on" ${on ? 'checked' : ''}><span>${t('tester.settings.enable')}</span></label>
      <p class="menu-muted small">${t('tester.settings.hint')}</p>
      <p class="menu-muted small" data-role="tester-stats">${s ? t('tester.settings.stored', { count: s.count, mb: size, maxCount: TESTER.maxGames, maxMb: TESTER.maxBytes / MB }) : ''}</p>
      <p class="menu-warn small" ${s && s.persistent === false ? '' : 'hidden'}>${t('tester.settings.memoryOnly')}</p>
      <div class="menu-actions left">
        <button class="menu-btn" data-action="tester-export" ${this.busy || !s || s.count === 0 ? 'disabled' : ''}>${t('tester.settings.export')}</button>
        <button class="menu-btn" data-action="tester-delete" ${this.busy || !s || s.count === 0 ? 'disabled' : ''}>${t('tester.settings.delete')}</button>
      </div>
      <p class="menu-muted small" data-role="tester-message" ${this.message ? '' : 'hidden'}>${this.message}</p>`;
  }

  #onChange(e) {
    if (e.target.dataset?.role !== 'tester-on') return;
    setEnabled(e.target.checked);
    this.message = e.target.checked ? t('tester.settings.nextRound') : '';
    this.#render();
  }

  async #onClick(e) {
    const btn = e.target.closest('button');
    if (!btn || this.busy) return;
    if (btn.dataset.action === 'tester-export') {
      this.busy = true;
      this.#render();
      try {
        const n = await downloadAll();
        this.message = t('tester.settings.exported', { count: n });
      } catch (err) {
        console.warn('[crew] tester: export failed', err);
        this.message = t('tester.settings.failed');
      }
      this.busy = false;
      this.#render();
    } else if (btn.dataset.action === 'tester-delete') {
      const choice = TESTER.confirmDelete
        ? await choiceDialog({
          messageKey: 'tester.settings.deleteConfirm',
          choices: [{ id: 'back', labelKey: 'common.back' }, { id: 'delete', labelKey: 'tester.settings.delete', danger: true }],
          cancelId: 'back', defaultId: 'back',
        }) : 'delete';
      if (choice !== 'delete') return;
      await deleteAll().catch((err) => console.warn('[crew] tester: delete failed', err));
      this.message = t('tester.settings.deleted');
      this.stats = null;
      this.#render();
      this.#load();
    }
  }
}
