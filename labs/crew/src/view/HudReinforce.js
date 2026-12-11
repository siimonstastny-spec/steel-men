// STEEL MEN: Crew - team deathmatch HUD (block C67): reinforcements of every team at the top of the screen, the own
// team first (left), one bar + number per team in its colour. A count blinks after a loss (EV.REINFORCEMENT_LOST); at or
// below TDM_HUD.lowReinforcements the own team's count shows the warning line once (text tdm.hud.low). A team out of
// the round (EV.TEAM_OUT) is struck through. Reads the simulation only (sim/reinforce.js reinforcementsLeft); DOM made once,
// touched only when a number / state changes.
//
//   const r = new HudReinforce(root, t, sim);   r.onEvent(e);   r.update(dt);   r.reset();   r.dispose();
import { EV } from '../sim/events.js';
import { reinforcementsLeft } from '../sim/reinforce.js';
import { TDM_HUD } from '../config.js';
import { el } from './dom.js';

const CSS = `
.smc-tdm { position: absolute; top: 6px; left: 50%; transform: translateX(-50%); display: flex; gap: 14px; align-items: center;
  pointer-events: none; font: 600 13px/1.2 ui-monospace, Consolas, monospace; color: #e6e9ec; text-shadow: 0 1px 2px #000; }
.smc-tdm-team { display: flex; flex-direction: column; align-items: center; gap: 2px; }
.smc-tdm-team.smc-out { opacity: 0.35; text-decoration: line-through; }
.smc-tdm-num { min-width: 2.5em; text-align: center; }
.smc-tdm-num.smc-blink { animation: smc-tdm-blink ${TDM_HUD.blinkSeconds / 4}s steps(2, start) 4; }
.smc-tdm-bar { background: rgba(0,0,0,0.45); border: 1px solid rgba(255,255,255,0.25); }
.smc-tdm-fill { height: 100%; }
.smc-tdm-low { position: absolute; top: 100%; left: 50%; transform: translateX(-50%); margin-top: 4px; white-space: nowrap;
  color: #ffb74d; display: none; }
.smc-tdm-low.smc-on { display: block; }
@keyframes smc-tdm-blink { to { visibility: hidden; } }
`;

export class HudReinforce {
  /**
   * @param {HTMLElement} root  the HUD root
   * @param {(key: string, p?: object) => string} t  i18n
   * @param {object} sim  ArenaSim (or a network mirror) with sim.reinforce
   */
  constructor(root, t, sim) {
    this.sim = sim;
    this.t = t;
    const r = sim.reinforce;
    this.start = Math.max(1, sim.match.tdm?.reinforcements ?? 1);
    this.style = el('style', '', root);
    this.style.textContent = CSS;
    this.box = el('div', 'smc-tdm', root);
    this.box.style.zIndex = String(TDM_HUD.zIndex);
    // own team first, then the others by id
    const own = sim.player.team;
    this.order = [own];
    for (let team = 0; team < r.teams; team++) if (team !== own) this.order.push(team);
    this.rows = this.order.map((team) => {
      const node = el('div', 'smc-tdm-team', this.box);
      const num = el('div', 'smc-tdm-num', node, '');
      const bar = el('div', 'smc-tdm-bar', node);
      bar.style.width = `${TDM_HUD.barWidthPx}px`;
      bar.style.height = `${TDM_HUD.barHeightPx}px`;
      const fill = el('div', 'smc-tdm-fill', bar);
      fill.style.background = team === own ? TDM_HUD.ownColor
        : (r.teams > 2 ? TDM_HUD.teamColors[team % TDM_HUD.teamColors.length] : TDM_HUD.enemyColor);
      return { team, node, num, fill, value: -1, out: false };
    });
    this.low = el('div', 'smc-tdm-low', this.box, t('tdm.hud.low', { n: TDM_HUD.lowReinforcements }));
    this.lowShown = false;
  }

  /** A simulation event of this tick: a loss blinks the team's count; a team out is struck through */
  onEvent(e) {
    if (e.type !== EV.REINFORCEMENT_LOST && e.type !== EV.TEAM_OUT) return;
    const row = this.rowOf(e.a);
    if (!row) return;
    if (e.type === EV.REINFORCEMENT_LOST) {
      row.num.classList.remove('smc-blink'); void row.num.offsetWidth; row.num.classList.add('smc-blink');
    } else if (!row.out) { row.out = true; row.node.classList.add('smc-out'); }
  }

  /** The row of team t (null = not shown); a loop, no closure per event */
  rowOf(t) {
    for (let k = 0; k < this.rows.length; k++) if (this.rows[k].team === t) return this.rows[k];
    return null;
  }

  /** Per frame: numbers / bars when they changed; the low warning once for the own team */
  update() {
    const sim = this.sim;
    for (let k = 0; k < this.rows.length; k++) {
      const row = this.rows[k];
      const v = reinforcementsLeft(sim, row.team);
      if (v === row.value) continue;
      row.value = v;
      row.num.textContent = String(Math.max(0, v));
      row.fill.style.width = `${Math.max(0, Math.min(1, v / this.start)) * 100}%`;
      const out = sim.reinforce.out[row.team] === 1;
      if (out !== row.out) { row.out = out; row.node.classList.toggle('smc-out', out); }
    }
    const own = this.rows[0].value;
    const low = own >= 0 && own <= TDM_HUD.lowReinforcements;
    if (low !== this.lowShown) { this.lowShown = low; this.low.classList.toggle('smc-on', low); }
  }

  /** New round: everything is read again */
  reset() {
    for (const row of this.rows) { row.value = -1; row.out = false; row.node.classList.remove('smc-out'); row.num.classList.remove('smc-blink'); }
    this.lowShown = false;
    this.low.classList.remove('smc-on');
  }

  dispose() {
    this.box.remove();
    this.style.remove();
  }
}
