// STEEL MEN: Crew - Steelfront end-of-match board (block C127). Fills the round-over card of the arena
// (src/game/PauseOverlay.js: its title and stats box; its Restart = "again with the same setup" and Exit = menu buttons
// stay as they are): the winner, the match length, then per team a table - per pilot / bot: mech kills, deaths,
// structures destroyed, tanks, monsters (+ bosses), money earned, and the loadout at the end (tiers + part names).
// The counters are the simulation's (src/sim/steelfront.js sim.steelfront.stats); on a network client they are not mirrored
// (protocol: host only, see docs/notes/c127-steelfront-ui.md) - there the board shows kills from the mirrored mech stats
// and '–' for the rest. DOM made when shown (round over only), one <style> per board, dispose() removes it.
//
//   const b = new SteelfrontResult(t, { secondsPerMinute });
//   b.show(overlay, sim, { names, live, note });   b.dispose();

import { RESULT } from '../sim/match.js';
import { steelfrontStats } from '../sim/steelfront.js';
import { SHOP_SLOTS, shopItems, loadoutItem } from '../sim/steelfrontShop.js';
import { partName } from './HangarFormat.js';
import { el } from '../view/dom.js';

const NO_VALUE = '–';

const CSS = `
.smc-sfres { width: 100%; border-collapse: collapse; font-size: 12px; margin: 2px 0 6px; }
.smc-sfres th { text-align: right; font-weight: 400; opacity: 0.7; padding: 2px 4px; white-space: nowrap; }
.smc-sfres th:first-child, .smc-sfres td:first-child { text-align: left; }
.smc-sfres td { text-align: right; padding: 2px 4px; white-space: nowrap; font-variant-numeric: tabular-nums; }
.smc-sfres tr.smc-me td { font-weight: 700; }
.smc-sfres tr.smc-kit td { text-align: left; font-size: 11px; opacity: 0.75; padding-top: 0; white-space: normal; }
.smc-sfres .smc-sfres-team td { padding-top: 8px; font-weight: 700; }
`;

/** Table columns: header i18n key, value of row r (number | string) */
const COLUMNS = Object.freeze([
  ['sf.over.col.kills', 'kills'],
  ['sf.over.col.deaths', 'deaths'],
  ['sf.over.col.structures', 'structures'],
  ['sf.over.col.units', 'units'],
  ['sf.over.col.monsters', 'monsters'],
  ['sf.over.col.earned', 'earned'],
]);

/**
 * Rows of the board, one per mech (pure: tests read it). live = the simulation's counters are real (single player / host).
 * @returns {Array<{ index, team, name, me, kills, deaths, structures, units, monsters, bosses, earned, kit: Array<{ tier, id }> }>}
 */
export function steelfrontRows(sim, names = null, live = true) {
  const st = steelfrontStats(sim);
  const rows = [];
  for (let i = 0; i < sim.mechs.length; i++) {
    const m = sim.mechs[i];
    const real = live && !!st;
    const kit = [];
    if (sim.shop) {
      const items = shopItems(sim, m.team) ?? [];
      for (let k = 0; k < SHOP_SLOTS.length; k++) {
        const it = items[loadoutItem(sim, i, k)];
        kit.push(it ? { tier: it.tier | 0, id: it.id } : { tier: 0, id: '' });
      }
    }
    rows.push({
      index: i, team: m.team, name: names?.[i] || String(i + 1), me: i === sim.playerIndex,
      kills: real ? st.kills[i] : (m.stats?.kills ?? null),
      deaths: real ? st.deaths[i] : null,
      structures: real ? st.structures[i] : null,
      units: real ? st.units[i] : null,
      monsters: real ? st.monsters[i] : null,
      bosses: real ? st.bosses[i] : null,
      earned: real ? st.earned[i] : null,
      kit,
    });
  }
  return rows;
}

export class SteelfrontResult {
  /**
   * @param {(key: string, p?: object) => string} t
   * @param {{ secondsPerMinute: number }} cfg  ARENA_HUD
   */
  constructor(t, cfg) {
    this.t = t;
    this.cfg = cfg;
    this.style = null;
  }

  /**
   * Writes the board into the card (call right after overlay.showRoundOver(sim, ...)): replaces its title and stats.
   * @param {object} overlay  PauseOverlay (title, stats, root)
   * @param {object} sim
   * @param {{ names?: string[], live?: boolean, note?: string }} o  names = Arena.js mechNames; live = the counters are real
   */
  show(overlay, sim, { names = null, live = true, note = '' } = {}) {
    const t = this.t;
    if (!this.style) {
      this.style = el('style', '', overlay.root);
      this.style.textContent = CSS;
    }
    const own = sim.player.team;
    // a network mirror may not carry winnerTeam: the own result decides then
    const winner = sim.winnerTeam >= 0 ? sim.winnerTeam
      : sim.result === RESULT.WIN ? own : sim.result === RESULT.LOSE ? (own === 0 ? 1 : 0) : -1;
    // [C127 QA] no winner (time limit, everyone left): a neutral title, not "defeat"
    overlay.title.textContent = t(winner < 0 ? 'sf.over.draw' : winner === own ? 'sf.over.won' : 'sf.over.lost');
    const box = overlay.stats;
    box.textContent = '';
    const secs = Math.floor(sim.roundSeconds());
    const per = this.cfg.secondsPerMinute;
    const time = `${Math.floor(secs / per)}:${String(secs % per).padStart(2, '0')}`;
    const head = el('div', 'smc-row', box);
    el('span', 'smc-label', head, t('sf.over.winner', { team: this.teamName(winner, own) }));
    el('span', '', head, t('sf.over.time', { t: time }));
    const rows = steelfrontRows(sim, names, live);
    const parts = sim.shop?.catalog?.parts ?? {};
    const table = el('table', 'smc-sfres', box);
    const hr = el('tr', '', table);
    el('th', '', hr, t('net.over.pilot'));
    for (const [key] of COLUMNS) el('th', '', hr, t(key));
    for (const team of [own, own === 0 ? 1 : 0]) {
      const tr = el('tr', 'smc-sfres-team', table);
      const td = el('td', '', tr, this.teamName(team, own));
      td.colSpan = COLUMNS.length + 1;
      const list = rows.filter((r) => r.team === team).sort((a, b) => (b.kills ?? 0) - (a.kills ?? 0) || (b.earned ?? 0) - (a.earned ?? 0));
      for (const r of list) {
        const row = el('tr', r.me ? 'smc-me' : '', table);
        el('td', '', row, `${r.me ? '▶ ' : ''}${r.name}`);
        for (const [, key] of COLUMNS) {
          let v = r[key];
          let s = v === null || v === undefined ? NO_VALUE : String(v);
          if (key === 'monsters' && Number.isFinite(r.bosses) && r.bosses > 0) s = t('sf.over.monstersBosses', { n: v, b: r.bosses });
          el('td', '', row, s);
        }
        if (r.kit.length > 0) {
          const kr = el('tr', 'smc-kit', table);
          const kd = el('td', '', kr, r.kit.map((k) => this.kitText(k, parts)).join(' · '));
          kd.colSpan = COLUMNS.length + 1;
        }
      }
    }
    if (!live) el('div', 'smc-row', box, t('sf.over.hostOnly'));
    if (note) el('div', 'smc-row', box, note);
  }

  /** One slot of the loadout: "T2 Name" (basic: the basic word) */
  kitText(k, parts) {
    const t = this.t;
    const tier = k.tier > 0 ? t('sf.shop.tier', { n: k.tier }) : t('sf.shop.basic');
    const p = parts[k.id];
    return p ? `${tier} ${partName(p)}` : tier;
  }

  /** "Our team" / "Enemy team" (none: a draw word) */
  teamName(team, own) {
    if (!(team >= 0)) return this.t('sf.over.noWinner');
    return this.t(team === own ? 'sf.hud.teamOwn' : 'sf.hud.teamEnemy');
  }

  dispose() {
    this.style?.remove();
    this.style = null;
  }
}
