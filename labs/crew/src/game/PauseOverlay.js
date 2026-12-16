// STEEL MEN: Crew - pause and round-over overlay of the arena (DOM over everything).
//   pause:      Continue · Settings (block C11, opens PauseSettings over the game) · Restart · Exit
//   round over: result (victory / mech destroyed), round stats, Restart · Exit
//   network (block C7): pause / round over without Restart on a client, scoreboard per team, a message with Exit only
//   block C20: free-for-all scoreboard (one list, the winner first) and who destroyed each wreck
//   block C26: Defense - pause and round over list the defenders (monster kills · damage to monsters · deaths) and the
//   wave reached; the round-over title says the building fell at wave n
//   block C78: Defense with building - a points column (row.points) and the own points earned / spent / on upgrades and
//   structures built (defense.build from Arena.js defenseInfo)
//   block C87: a human's row starts with its pilot portrait (row.portrait; unknown = silhouette, bots none)
// Large touch targets; texts only through t(key).

import { el } from '../view/dom.js';
import { RESULT } from '../sim/match.js';
import { portraitFaceEl } from '../portraits/html.js';   // [C87] pilot portraits in the scoreboard

const NO_VALUE = '–';   // [C78] a statistic not known here (another mech's points on a network client)

export class PauseOverlay {
  /**
   * @param {HTMLElement} parent arena root
   * @param {(key: string, params?: object) => string} t
   * @param {object} cfg  ARENA_HUD (percent, secondsPerMinute)
   * @param {{ onResume: () => void, onRestart: () => void, onExit: () => void, onSettings?: () => void }} handlers
   *   onSettings missing = no Settings button
   */
  constructor(parent, t, cfg, { onResume, onRestart, onExit, onSettings = null }) {
    this.t = t;
    this.cfg = cfg;
    this.root = el('div', 'smc-overlay', parent);
    // [C137] the RTS in-game menu look (match.css .match-card in the universal frame .p9.sym of frame2.css). The frame
    // stays, its body scrolls inside a short landscape screen (-fit, menu.css; RTS .match-scroll). Button order
    // unchanged; Continue = primary, Exit = danger (the RTS hazard stripe of Leave / Surrender)
    this.dialog = el('div', 'smc-dialog p9 sym', this.root);
    const dialog = el('div', 'smc-dialog-body smc-dialog-fit', this.dialog);
    this.title = el('h2', '', dialog, '');
    this.stats = el('div', 'smc-stats', dialog, '');
    this.resumeBtn = el('button', 'smc-btn primary', dialog, t('arena.pause.resume'));
    this.settingsBtn = onSettings ? el('button', 'smc-btn', dialog, t('arena.pause.settings')) : null;
    this.restartBtn = el('button', 'smc-btn', dialog, t('arena.pause.restart'));
    this.exitBtn = el('button', 'smc-btn danger', dialog, t('arena.pause.exit'));
    for (const b of [this.resumeBtn, this.settingsBtn, this.restartBtn, this.exitBtn]) if (b) b.type = 'button';
    this.handlers = { onResume, onRestart, onExit, onSettings };
    this.onResumeClick = () => this.handlers.onResume();
    this.onSettingsClick = () => this.handlers.onSettings?.();
    this.onRestartClick = () => this.handlers.onRestart();
    this.onExitClick = () => this.handlers.onExit();
    // the overlay must not leak pointer events to the game's input layer below
    this.stop = (e) => e.stopPropagation();
    this.resumeBtn.addEventListener('click', this.onResumeClick);
    this.settingsBtn?.addEventListener('click', this.onSettingsClick);
    this.restartBtn.addEventListener('click', this.onRestartClick);
    this.exitBtn.addEventListener('click', this.onExitClick);
    this.root.addEventListener('pointerdown', this.stop);
    this.root.addEventListener('mousedown', this.stop);
    this.mode = null;
  }

  get visible() { return this.mode !== null; }

  /**
   * @param {{ canRestart?: boolean, scoreboard?: Array|null, defense?: { wave: number }|null }} [o] canRestart false = no
   *   Restart button (network client); [C26] Defense: scoreboard of the defenders + the wave reached
   */
  showPause({ canRestart = true, scoreboard = null, defense = null } = {}) {
    this.mode = 'pause';
    this.#look(null);
    this.title.textContent = this.t('arena.pause.title');
    this.stats.textContent = '';
    this.stats.style.display = 'none';
    if (defense && scoreboard) {
      this.#defenseBoard(scoreboard, defense);
      this.stats.style.display = '';
    }
    this.resumeBtn.style.display = '';
    if (this.settingsBtn) this.settingsBtn.style.display = '';
    this.restartBtn.style.display = canRestart ? '' : 'none';
    this.root.classList.add('smc-on');
    this.resumeBtn.focus({ preventScroll: true });
  }

  /** Keyboard focus back on the Settings button (the Settings layer was closed) */
  focusSettings() { (this.settingsBtn ?? this.resumeBtn).focus({ preventScroll: true }); }

  /**
   * @param {object} sim ArenaSim (round stats)
   * @param {{ canRestart?: boolean, note?: string, scoreboard?: Array<{ name: string, team: number, kills: number,
   *           damage: number, alive: boolean, me: boolean, killer?: number, winner?: boolean }>|null, loseKey?: string }} [o]
   *   network match (block C7): canRestart false = only the host starts the next round (note says so),
   *   scoreboard = one row per mech (by team), loseKey = title of a lost round
   */
  showRoundOver(sim, { canRestart = true, note = '', scoreboard = null, loseKey = 'arena.over.title', defense = null, tdm = null } = {}) {
    this.mode = 'over';
    const t = this.t;
    const s = sim.stats;
    const { percent, secondsPerMinute } = this.cfg;
    const secs = Math.floor(sim.roundSeconds());
    const time = `${Math.floor(secs / secondsPerMinute)}:${String(secs % secondsPerMinute).padStart(2, '0')}`;
    this.title.textContent = t(sim.result === RESULT.WIN ? 'arena.over.win' : loseKey);
    this.#look(sim.result === RESULT.WIN ? 'won' : 'lost');
    this.stats.textContent = '';
    if (defense) {   // [C26] Defense: the building fell - the wave reached, the defenders, the own monster numbers
      // key proposed by C24 (C25 adds it); [C105] Monster Hunter: every pilot down (defenseResult().hunter)
      // [C134] Monster Hunter: the monsters killed, not the wave (user 2026-12-15: "monster" instead of "wave")
      this.title.textContent = defense.hunter === true ? t('hunter.lost', { n: defense.killed ?? 0 })
        : t('defense.coreDestroyed', { n: defense.wave });
      if (scoreboard) this.#defenseBoard(scoreboard, defense);
      this.#lines([
        [t('defense.stat.kills'), String(s.monsterKills ?? 0)],
        [t('defense.stat.bosses'), String(s.bossKills ?? 0)],
        [t('defense.stat.damage'), String(Math.round(s.monsterDamage ?? 0))],
        [t('defense.stat.deaths'), String(s.deaths ?? 0)],
        [t('arena.hud.time'), time],
      ]);
      const b = defense.build;
      if (b) {   // [C78] building: own points earned / spent (of that on upgrades), own structures finished
        this.#lines([
          [t('defense.stat.pointsEarned'), String(b.earned)],
          [t('defense.stat.pointsSpent'), String(b.spent)],
          [t('defense.stat.upgradesSpent'), String(b.upgrades)],
        ]);
        el('div', 'smc-row', this.stats, t('defense.result.structures', { n: b.structures }));
      }
      this.#finishOver(note, canRestart);
      return;
    }
    if (scoreboard) this.#scoreboard(scoreboard, sim.match?.ffa === true, tdm);
    const lines = [
      [t('arena.hud.kills'), String(s.kills + (s.targetsDestroyed ?? 0))],
      [t('arena.hud.accuracy'), `${Math.round(sim.accuracy() * percent)} %`],
      [t('arena.over.shots'), `${s.hits} / ${s.shots}`],
      [t('arena.over.damageDealt'), String(Math.round(s.damageDealt))],
      [t('arena.over.damageTaken'), String(Math.round(s.damageTaken))],
      [t('arena.over.partsDestroyed'), String(s.partsDestroyed)],
      [t('arena.hud.time'), time],
    ];
    this.#lines(lines);
    this.#finishOver(note, canRestart);
  }

  /**
   * [C137] RTS look of the card for the current mode: the title coloured like the RTS end screen (won = accent neon,
   * lost = red-tinted) and the primary (lit) button = the one that gets the focus: Continue in the pause, Restart at
   * round over. Only classes: arenaStyles.js draws them.
   * @param {'won'|'lost'|null} result
   */
  #look(result) {
    this.dialog.classList.toggle('smc-won', result === 'won');
    this.dialog.classList.toggle('smc-lost', result === 'lost');
    this.restartBtn.classList.toggle('primary', this.mode === 'over');
  }

  /** Label / value rows into the stats box */
  #lines(lines) {
    for (const [label, value] of lines) {
      const row = el('div', 'smc-row', this.stats);
      el('span', 'smc-label', row, label);
      el('span', '', row, value);
    }
  }

  /** Round-over card: the note, buttons (no Continue / Settings), shown with the focus on Restart or Exit */
  #finishOver(note, canRestart) {
    if (note) el('div', 'smc-row', this.stats, note);
    this.stats.style.display = '';
    this.resumeBtn.style.display = 'none';
    if (this.settingsBtn) this.settingsBtn.style.display = 'none';
    this.restartBtn.style.display = canRestart ? '' : 'none';
    this.root.classList.add('smc-on');
    (canRestart ? this.restartBtn : this.exitBtn).focus({ preventScroll: true });
  }

  /**
   * [C26] Defense scoreboard: the wave reached, then the defenders (one list, by monster kills): pilot · kills ·
   * damage to monsters · deaths. Rows from Arena.js scoreboard() (monsterKills, monsterDamage, deaths).
   */
  #defenseBoard(rows, defense) {
    const t = this.t;
    const build = !!defense.build;   // [C78] building on: + the points column (row.points, null = not known here: '–')
    // [C134] Monster Hunter: "Monsters killed" instead of "Wave reached"
    this.#lines([defense?.hunter === true ? [t('hunter.score.killed'), String(defense.killed ?? 0)]
      : [t('defense.score.wave'), String(defense.wave)]]);
    const head = el('div', 'smc-row', this.stats);
    el('span', 'smc-label', head, t(defense?.hunter === true ? 'hunter.score.hunters' : 'defense.score.defenders'));   // [C105]
    el('span', 'smc-label', head, `${t('defense.score.columns')}${build ? ` · ${t('net.stats.points')}` : ''}`);
    const order = rows.slice().sort((a, b) => (b.monsterKills - a.monsterKills) || (b.monsterDamage - a.monsterDamage));
    for (const r of order) {
      const row = el('div', 'smc-row', this.stats);
      this.#nameCell(row, r, `${r.me ? '▶ ' : ''}${r.name}${r.alive ? '' : ' ✕'}`);
      const pts = build ? ` · ${Number.isFinite(r.points) ? r.points : NO_VALUE}` : '';
      el('span', '', row, `${r.monsterKills ?? 0} · ${Math.round(r.monsterDamage ?? 0)} · ${r.deaths ?? 0}${pts}`);
    }
  }

  /** Network match: a message with only Exit (the host left, the host ended the match) */
  showMessage(title, text = '') {
    this.mode = 'message';
    this.#look(null);
    this.title.textContent = title;
    this.stats.textContent = text;
    this.stats.style.display = text ? '' : 'none';
    this.resumeBtn.style.display = 'none';
    if (this.settingsBtn) this.settingsBtn.style.display = 'none';
    this.restartBtn.style.display = 'none';
    this.root.classList.add('smc-on');
    this.exitBtn.focus({ preventScroll: true });
  }

  /**
   * Scoreboard rows: per team a header, then pilot · kills · damage dealt (a destroyed mech is marked with who destroyed
   * it, row.killer = row index). [C20] Free for all (ffa): the winner (row.winner) first, then one list by kills and
   * damage - no teams.
   */
  #scoreboard(rows, ffa = false, tdm = null) {
    // [C67] statistics table (PLAN kap. 1 2026-12-11): one row per pilot - kills · deaths · damage dealt · parts destroyed ·
    // accuracy; by team (free for all: one list, the winner first), sorted by kills then damage; own row ▶ and marked
    const t = this.t;
    const head = el('div', 'smc-row smc-label', this.stats);
    el('span', '', head, t('net.over.pilot'));
    el('span', '', head, t('stats.columns'));
    const byScore = (a, b) => (b.kills - a.kills) || (b.damage - a.damage);
    if (ffa) {
      const winner = rows.find((r) => r.winner);
      el('div', 'smc-row smc-label', this.stats,
        winner ? t('net.over.winner', { name: winner.name }) : t('net.over.ffa'));
      const order = rows.slice().sort((a, b) => (b.winner - a.winner) || byScore(a, b));
      for (const r of order) this.#scoreRow(r, rows, false);
      return;
    }
    const teams = tdm ? tdm.left.length : 2;
    for (let team = 0; team < teams; team++) {
      const name = team === 0 ? t('net.lobby.teamA') : team === 1 ? t('net.lobby.teamB') : t('tdm.team', { n: team + 1 });
      // [C67] team deathmatch: reinforcements used / left of the team
      el('div', 'smc-row smc-label', this.stats, tdm
        ? t('stats.teamReinforcements', { team: name, used: Math.max(0, tdm.start - Math.max(0, tdm.left[team])), left: Math.max(0, tdm.left[team]) })
        : name);
      const order = rows.filter((r) => r.team === team).sort(byScore);
      for (const r of order) this.#scoreRow(r, rows, !!tdm);
    }
  }

  /**
   * One statistics row; in a round without respawn a wreck says who destroyed it ([C20] row.killer -> rows[killer].name).
   * [C67] values: kills · deaths · damage · parts destroyed · accuracy (hits / shots, '–' without a shot).
   */
  #scoreRow(r, rows, respawns) {
    const killer = !respawns && !r.alive && Number.isInteger(r.killer) && r.killer >= 0 ? rows[r.killer] : null;
    const by = killer && killer !== r ? ` (${this.t('net.over.killedBy', { name: killer.name })})` : '';
    const row = el('div', r.me ? 'smc-row smc-score-me' : 'smc-row', this.stats);
    if (r.me) row.style.fontWeight = 'bold';
    this.#nameCell(row, r, `${r.me ? '▶ ' : ''}${r.name}${r.alive || respawns ? '' : ' ✕'}${by}`);
    const acc = r.shots > 0 ? this.t('stats.accuracy', { n: Math.round((r.hits / r.shots) * this.cfg.percent) }) : this.t('stats.noShots');
    el('span', '', row, `${r.kills} · ${r.deaths ?? 0} · ${Math.round(r.damage)} · ${r.parts ?? 0} · ${acc}`);
  }

  /** [C87] Name cell of a row: the pilot's portrait (row.portrait: id, '' = silhouette, null = a bot: none) + the text */
  #nameCell(row, r, text) {
    const cell = el('span', '', row);
    if (typeof r.portrait === 'string') portraitFaceEl(cell, r.portrait || null, { size: 'score' });
    cell.appendChild(document.createTextNode(text));
    return cell;
  }

  /** Keyboard focus to the main button (Continue in the pause, Restart at round over, Exit in a message) */
  focusDefault() {
    const restart = this.restartBtn.style.display !== 'none';
    (this.mode === 'pause' ? this.resumeBtn : restart && this.mode === 'over' ? this.restartBtn : this.exitBtn)
      .focus({ preventScroll: true });
  }

  hide() {
    this.mode = null;
    this.root.classList.remove('smc-on');
  }

  dispose() {
    this.resumeBtn.removeEventListener('click', this.onResumeClick);
    this.settingsBtn?.removeEventListener('click', this.onSettingsClick);
    this.restartBtn.removeEventListener('click', this.onRestartClick);
    this.exitBtn.removeEventListener('click', this.onExitClick);
    this.root.removeEventListener('pointerdown', this.stop);
    this.root.removeEventListener('mousedown', this.stop);
    this.root.remove();
  }
}
