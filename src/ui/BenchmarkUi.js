// Steel Men – [GFX3] UI of the graphics test: the panel while it runs (+ the shield that keeps the player out of the scene),
// the question before it starts, the offer in the main menu, the result window and the message of an aborted test.
// Texts only through t() (gfx.benchmark.*). The logic is in src/core/GraphicsBenchmark.js, the scene in src/game/BenchmarkScene.js.
//   const panel = new BenchmarkPanel({ onCancel, onHidden });  panel.update(info, now);  panel.dispose();
//   await presentBenchmarkOutcome(pendingBenchmarkResult());   // main menu after the reload: the result / the reason
//   await offerBenchmarkIfDue();                                // main menu: the one-off offer (Run / Later)
//   await confirmBenchmarkStart('settings');                    // the Settings button
import { GRAPHICS } from '../config.js';
import { t } from '../i18n/i18n.js';
import { isGraphicsTestOfferDue, markGraphicsTestOffered } from '../core/Profile.js';
import { requestBenchmark, clearBenchmarkResult, applyBenchmarkPreset, pendingBenchmarkResult } from '../core/GraphicsBenchmark.js';
import { choiceDialog } from './ChoiceDialog.js';

const B = GRAPHICS.benchmark;
const MS = GRAPHICS.frameGate.msPerSecond;
const ALLOWED_KEYS = /^(F5|F11|F12)$/;   // everything else is swallowed while the test runs (F10 would pause the game…)
const ABORT_REASONS = ['cancel', 'hidden', 'error'];

const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};
const presetName = (id) => t(`settings.graphics.${id}`);
/** Another dialog (ChoiceDialog / ConfirmDialog / the result window) is on screen: ChoiceDialog would answer "cancel" at once */
const dialogOpen = () => document.querySelector('.confirm-backdrop') !== null;

/** Panel of the running test: "Graphics test – Full (1/3)", the phase, "Esc = cancel". Also swallows the player's input and
 *  reports a hidden tab / lost focus (onHidden) and Esc (onCancel). dispose() removes everything. */
export class BenchmarkPanel {
  /** @param {{onCancel: () => void, onHidden: () => void, parent?: HTMLElement}} opts */
  constructor({ onCancel, onHidden, parent = document.body }) {
    this.onCancel = onCancel;
    this.onHidden = onHidden;
    this.shield = el('div', 'bench-shield');
    this.panel = el('div', 'bench-panel');
    this.title = el('b', 'bench-title');
    this.status = el('span', 'bench-status');
    this.hint = el('small', 'bench-hint', t('gfx.benchmark.cancelHint'));
    this.panel.append(this.title, this.status, this.hint);
    this.shield.appendChild(this.panel);
    parent.appendChild(this.shield);
    this.lastPreset = ''; this.lastIndex = -1; this.lastPhase = '';   // compared one by one: no string is built per frame
    this.lastWrite = 0;
    this.blurTimer = 0;
    this.onKey = (e) => {
      if (e.code === 'Escape') { if (!e.repeat) this.onCancel?.(); } else if (ALLOWED_KEYS.test(e.code)) return;
      e.preventDefault();
      e.stopImmediatePropagation();   // no other keydown listener of the page sees the key
    };
    this.onContext = (e) => e.preventDefault();
    this.onVisibility = () => { if (document.hidden) this.onHidden?.(); };   // a hidden tab ends the test at once
    // lost window focus ends it only when it stays lost for blurGraceMs (a short flicker does not)
    this.onBlur = () => this.#watchFocus();
    this.onFocus = () => { clearTimeout(this.blurTimer); this.blurTimer = 0; };
    window.addEventListener('keydown', this.onKey, true);
    this.shield.addEventListener('contextmenu', this.onContext);
    document.addEventListener('visibilitychange', this.onVisibility);
    window.addEventListener('blur', this.onBlur);
    window.addEventListener('focus', this.onFocus);
    if (!document.hasFocus()) this.#watchFocus();   // the page may have no focus from the start (no blur event then)
  }

  #watchFocus() {
    if (this.blurTimer) return;
    this.blurTimer = setTimeout(() => {
      this.blurTimer = 0;
      if (!document.hasFocus()) this.onHidden?.();
    }, B.blurGraceMs);
  }

  /**
   * @param {{preset: string, index: number, total: number, phase: string, leftMs: number}} info the run now
   * @param {number} now rAF / performance time in ms; the text is rewritten when the phase changes or every panelUpdateMs
   */
  update({ preset, index, total, phase, leftMs }, now) {
    const same = preset === this.lastPreset && index === this.lastIndex && phase === this.lastPhase;
    if (same && now - this.lastWrite < B.panelUpdateMs) return;
    this.lastPreset = preset; this.lastIndex = index; this.lastPhase = phase;
    this.lastWrite = now;
    this.title.textContent = t('gfx.benchmark.progress', { preset: presetName(preset), n: index + 1, total });
    this.status.textContent = t(`gfx.benchmark.phase.${phase}`, { seconds: Math.max(0, Math.ceil(leftMs / MS)) });
  }

  dispose() {
    window.removeEventListener('keydown', this.onKey, true);
    document.removeEventListener('visibilitychange', this.onVisibility);
    window.removeEventListener('blur', this.onBlur);
    window.removeEventListener('focus', this.onFocus);
    clearTimeout(this.blurTimer);
    this.shield?.removeEventListener('contextmenu', this.onContext);
    this.shield?.remove();
    this.shield = this.panel = this.title = this.status = this.hint = null;
    this.onCancel = this.onHidden = null;
  }
}

/**
 * The question before a test (it takes up to a minute and the page reloads): true = start it now (the test state is saved and
 * the page reloads – this call does not return in a useful way then). `origin` = where it was started from.
 */
export async function confirmBenchmarkStart(origin = 'settings') {
  const answer = await choiceDialog({
    messageKey: 'gfx.benchmark.confirm',
    choices: [{ id: 'back', labelKey: 'gfx.benchmark.back' }, { id: 'run', labelKey: 'gfx.benchmark.start' }],
    cancelId: 'back',
  });
  if (answer !== 'run') return false;
  markGraphicsTestOffered();
  return requestBenchmark(origin);
}

/** The one-off offer in the main menu (until Run or Later was chosen): Run starts the test, Later never asks again */
export async function offerBenchmarkIfDue() {
  if (!isGraphicsTestOfferDue() || dialogOpen()) return false;   // another dialog is up: ask later, the offer is not dealt with
  const answer = await choiceDialog({
    messageKey: 'gfx.benchmark.offer',
    choices: [{ id: 'later', labelKey: 'gfx.benchmark.later' }, { id: 'run', labelKey: 'gfx.benchmark.run' }],
    cancelId: 'later',
  });
  markGraphicsTestOffered();
  return answer === 'run' ? requestBenchmark('menu') : false;
}

/** The result window: the table of the tested presets, the recommendation; Promise<'apply' | 'keep'> (Esc = keep) */
export function showBenchmarkResult(outcome) {
  return new Promise((resolve) => {
    const backdrop = el('div', 'confirm-backdrop');
    const dialog = el('div', 'confirm-dialog p9 sym bench-result');
    dialog.setAttribute('role', 'alertdialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.appendChild(el('h3', 'bench-result-title', t('gfx.benchmark.result.title')));
    const table = el('table', 'bench-table');
    const head = el('tr');
    ['preset', 'result', 'avg', 'low'].forEach((c) => head.appendChild(el('th', '', t(`gfx.benchmark.col.${c}`))));
    table.appendChild(head);
    for (const r of outcome.results) {
      const row = el('tr', r.passed ? 'pass' : 'fail');
      row.append(el('td', '', presetName(r.preset)), el('td', '', t(r.passed ? 'gfx.benchmark.passed' : 'gfx.benchmark.failed')),
        el('td', '', String(Math.round(r.avgFps))), el('td', '', String(Math.round(r.lowFps))));
      table.appendChild(row);
    }
    dialog.appendChild(table);
    dialog.appendChild(el('p', 'bench-recommended', t('gfx.benchmark.recommended', { preset: presetName(outcome.recommended) })));
    if (outcome.belowMinimum) {
      dialog.appendChild(el('p', 'bench-warn', t('gfx.benchmark.belowMinimum', { preset: presetName(outcome.recommended), fps: B.targetFps })));
    }
    if (GRAPHICS.qualities.includes(outcome.original)) {
      dialog.appendChild(el('p', 'menu-muted small', t('gfx.benchmark.current', { preset: presetName(outcome.original) })));
    }
    const buttons = el('div', 'confirm-buttons');
    const keep = el('button', '', t('gfx.benchmark.keep'));
    const apply = el('button', '', t('gfx.benchmark.apply'));
    keep.type = apply.type = 'button';
    buttons.append(keep, apply);
    dialog.appendChild(buttons);
    backdrop.appendChild(dialog);
    const close = (id) => {
      window.removeEventListener('keydown', onKey, true);
      backdrop.remove();
      resolve(id);
    };
    const onKey = (e) => {
      if (e.code === 'Escape') close('keep');
      else if (e.code === 'Enter' || e.code === 'NumpadEnter') document.activeElement?.click?.();
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    keep.addEventListener('click', () => close('keep'));
    apply.addEventListener('click', () => close('apply'));
    window.addEventListener('keydown', onKey, true);
    document.body.appendChild(backdrop);
    apply.focus();
  });
}

/**
 * Main menu after the test's last reload: shows the result (Use / Keep original) or the short message of a cancelled / aborted
 * test, then forgets the outcome. Returns the preset that was applied, '' when nothing changed.
 * @param {object | null} [outcome] pendingBenchmarkResult() (read here when omitted)
 */
export async function presentBenchmarkOutcome(outcome = pendingBenchmarkResult()) {
  if (!outcome || dialogOpen()) return '';   // another dialog is up: the outcome stays stored and is shown at the next menu
  let applied = '';
  if (outcome.aborted) {
    const reason = ABORT_REASONS.includes(outcome.aborted) ? outcome.aborted : 'error';
    await choiceDialog({ messageKey: `gfx.benchmark.aborted.${reason}`, choices: [{ id: 'ok', labelKey: 'gfx.benchmark.close' }], cancelId: 'ok' });
  } else if (await showBenchmarkResult(outcome) === 'apply') {
    applyBenchmarkPreset(outcome.recommended);
    applied = outcome.recommended;
  }
  clearBenchmarkResult();
  return applied;
}
