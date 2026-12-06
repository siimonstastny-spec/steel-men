// STEEL MEN: Crew - pause and round-over overlay of the arena (DOM over everything).
//   pause:      Continue · Restart · Exit
//   round over: result (victory / mech destroyed), round stats, Restart · Exit
// Large touch targets; texts only through t(key).

import { el } from '../view/dom.js';
import { RESULT } from '../sim/match.js';

export class PauseOverlay {
  /**
   * @param {HTMLElement} parent arena root
   * @param {(key: string, params?: object) => string} t
   * @param {object} cfg  ARENA_HUD (percent, secondsPerMinute)
   * @param {{ onResume: () => void, onRestart: () => void, onExit: () => void }} handlers
   */
  constructor(parent, t, cfg, { onResume, onRestart, onExit }) {
    this.t = t;
    this.cfg = cfg;
    this.root = el('div', 'smc-overlay', parent);
    const dialog = el('div', 'smc-dialog', this.root);
    this.title = el('h2', '', dialog, '');
    this.stats = el('div', 'smc-stats', dialog, '');
    this.resumeBtn = el('button', 'smc-btn', dialog, t('arena.pause.resume'));
    this.restartBtn = el('button', 'smc-btn', dialog, t('arena.pause.restart'));
    this.exitBtn = el('button', 'smc-btn', dialog, t('arena.pause.exit'));
    for (const b of [this.resumeBtn, this.restartBtn, this.exitBtn]) b.type = 'button';
    this.handlers = { onResume, onRestart, onExit };
    this.onResumeClick = () => this.handlers.onResume();
    this.onRestartClick = () => this.handlers.onRestart();
    this.onExitClick = () => this.handlers.onExit();
    // the overlay must not leak pointer events to the game's input layer below
    this.stop = (e) => e.stopPropagation();
    this.resumeBtn.addEventListener('click', this.onResumeClick);
    this.restartBtn.addEventListener('click', this.onRestartClick);
    this.exitBtn.addEventListener('click', this.onExitClick);
    this.root.addEventListener('pointerdown', this.stop);
    this.root.addEventListener('mousedown', this.stop);
    this.mode = null;
  }

  get visible() { return this.mode !== null; }

  showPause() {
    this.mode = 'pause';
    this.title.textContent = this.t('arena.pause.title');
    this.stats.textContent = '';
    this.stats.style.display = 'none';
    this.resumeBtn.style.display = '';
    this.root.classList.add('smc-on');
    this.resumeBtn.focus({ preventScroll: true });
  }

  /** @param {object} sim ArenaSim (round stats) */
  showRoundOver(sim) {
    this.mode = 'over';
    const t = this.t;
    const s = sim.stats;
    const { percent, secondsPerMinute } = this.cfg;
    const secs = Math.floor(sim.roundSeconds());
    const time = `${Math.floor(secs / secondsPerMinute)}:${String(secs % secondsPerMinute).padStart(2, '0')}`;
    this.title.textContent = t(sim.result === RESULT.WIN ? 'arena.over.win' : 'arena.over.title');
    this.stats.textContent = '';
    const lines = [
      [t('arena.hud.kills'), String(s.kills)],
      [t('arena.hud.accuracy'), `${Math.round(sim.accuracy() * percent)} %`],
      [t('arena.over.shots'), `${s.hits} / ${s.shots}`],
      [t('arena.over.damageDealt'), String(Math.round(s.damageDealt))],
      [t('arena.over.damageTaken'), String(Math.round(s.damageTaken))],
      [t('arena.over.partsDestroyed'), String(s.partsDestroyed)],
      [t('arena.hud.time'), time],
    ];
    for (const [label, value] of lines) {
      const row = el('div', 'smc-row', this.stats);
      el('span', 'smc-label', row, label);
      el('span', '', row, value);
    }
    this.stats.style.display = '';
    this.resumeBtn.style.display = 'none';
    this.root.classList.add('smc-on');
    this.restartBtn.focus({ preventScroll: true });
  }

  /** Keyboard focus to the main button (Continue in the pause, Restart at round over) */
  focusDefault() {
    (this.mode === 'pause' ? this.resumeBtn : this.restartBtn).focus({ preventScroll: true });
  }

  hide() {
    this.mode = null;
    this.root.classList.remove('smc-on');
  }

  dispose() {
    this.resumeBtn.removeEventListener('click', this.onResumeClick);
    this.restartBtn.removeEventListener('click', this.onRestartClick);
    this.exitBtn.removeEventListener('click', this.onExitClick);
    this.root.removeEventListener('pointerdown', this.stop);
    this.root.removeEventListener('mousedown', this.stop);
    this.root.remove();
  }
}
