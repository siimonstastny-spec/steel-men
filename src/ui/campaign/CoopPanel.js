// Steel Men – [K7] in-game co-op panel (right column of CampaignHud, between timers and objectives): state of the partner's hero,
// send resources to the partner (a few presets, command scnGive), send a reinforcement to a partner without a base (scnReinforce,
// cost + cooldown from world.scenario.coopStatus). UI only: reads the scenario, writes only the two commands through `submit`.
// Without `scenario.coopStatus` (engine not ready) the panel stays hidden – never an error. DOM is written only when a value changed.
import { SIM } from '../../config.js';
import { t } from '../../i18n/i18n.js';
import { scnGiveCommand, scnReinforceCommand } from '../../game/commands/scenarioCommands.js';
import { COOP_UI, ensureCoopCss, esc } from './coopShared.js';

const RESOURCES = ['ore', 'energy'];
const HERO_STATES = ['alive', 'wounded', 'dead', 'none'];
const HIDDEN_BLOCKS = ['notCoop', 'noForces', 'noDropPoint']; // reinforceBlocked values that hide the reinforcement row

export class CoopPanel {
  /**
   * @param {object} opts
   * @param {HTMLElement} opts.parent
   * @param {number|(() => number)} opts.localTeam
   * @param {number|(() => number)|null} [opts.partnerTeam]  default: `partner` of coopStatus()
   * @param {() => string} [opts.partnerName]  name of the partner player (from the session)
   * @param {(cmd: object) => void} opts.submit  commandBus.submit
   * @param {() => object} [opts.characters]  characters.json (hero names)
   */
  constructor({ parent, localTeam, partnerTeam = null, partnerName = null, submit, characters = null }) {
    ensureCoopCss();
    this.localTeam = localTeam;
    this.partnerTeam = partnerTeam;
    this.partnerName = partnerName;
    this.submit = submit;
    this.characters = characters;
    this.scenario = null;
    this.heroes = null;            // Map slot → hero (owned by CampaignHud)
    this.collapsed = false;
    this.timer = 0;
    this.last = null;              // last painted values (compare before touching the DOM)
    this.disposed = false;
    this.el = document.createElement('section');
    this.el.className = 'chud-coop';
    this.el.hidden = true;
    parent.appendChild(this.el);
    this._onClick = (e) => this.#click(e);
    this.el.addEventListener('click', this._onClick);
    this._onAnim = (e) => e.target.classList?.remove('sent');
    this.el.addEventListener('animationend', this._onAnim);
    this.#build();
  }

  /** Starts reading the scenario; call again with another scenario after a restore */
  attach(scenario) {
    this.detach();
    this.scenario = scenario ?? null;
    this.last = null;
    if (!scenario) return;
    this.#poll();
    this.timer = setInterval(() => this.#poll(), COOP_UI.statusPollMs);
  }

  detach() {
    clearInterval(this.timer);
    this.timer = 0;
    this.scenario = null;
    this.el.hidden = true;
  }

  /** CampaignHud passes its hero map (slot → { slot, team, state, character }) whenever it changes */
  setHeroes(heroes) {
    this.heroes = heroes;
    this.#paintHero();
  }

  /** Language change */
  refresh() {
    this.#build();
    this.last = null;
    this.#poll();
    this.#paintHero();
  }

  #team(v) { return typeof v === 'function' ? v() : v; }

  #build() {
    const give = COOP_UI.givePresets.map((p, i) => {
      const [res] = Object.keys(p);
      return `<button type="button" class="chud-btn chud-coop-give" data-give="${i}" data-res="${res}">${esc(t(`campaignUi.coop.give.${res}`, { n: p[res] }))}</button>`;
    }).join('');
    this.el.innerHTML = `
      <header class="chud-coop-head">
        <h3>${esc(t('campaignUi.coop.title'))}</h3>
        <span class="chud-coop-partner" data-r="partner"></span>
        <button type="button" class="chud-obj-toggle" data-act="toggle" aria-label="${esc(t('campaignUi.coop.toggle'))}" title="${esc(t('campaignUi.coop.toggle'))}"></button>
      </header>
      <div class="chud-coop-body">
        <p class="chud-coop-hero" data-r="hero" hidden></p>
        <div class="chud-coop-row">
          <span class="chud-coop-label">${esc(t('campaignUi.coop.giveTitle'))}</span>
          <div class="chud-coop-btns">${give}</div>
        </div>
        <div class="chud-coop-row" data-r="reinforceRow" hidden>
          <span class="chud-coop-label">${esc(t('campaignUi.coop.reinforceTitle'))}</span>
          <div class="chud-coop-btns"><button type="button" class="chud-btn chud-coop-reinforce" data-act="reinforce"></button></div>
          <small class="chud-coop-note" data-r="reinforceNote"></small>
        </div>
      </div>`;
    this.el.classList.toggle('collapsed', this.collapsed);
    this.partnerEl = this.el.querySelector('[data-r="partner"]');
    this.heroEl = this.el.querySelector('[data-r="hero"]');
    this.reinforceRow = this.el.querySelector('[data-r="reinforceRow"]');
    this.reinforceBtn = this.el.querySelector('[data-act="reinforce"]');
    this.reinforceNote = this.el.querySelector('[data-r="reinforceNote"]');
    this.giveBtns = [...this.el.querySelectorAll('[data-give]')];
    this.#paintPartner();
  }

  #status() {
    const sc = this.scenario;
    if (typeof sc?.coopStatus !== 'function') return null;
    try { return sc.coopStatus(this.#team(this.localTeam)) ?? null; } catch (err) { console.error('[CoopPanel] coopStatus failed', err); return null; }
  }

  #partner(status) {
    const p = this.#team(this.partnerTeam);
    return Number.isInteger(p) ? p : (Number.isInteger(status?.partner) ? status.partner : null);
  }

  #poll() {
    if (this.disposed) return;
    const st = this.#status();
    if (!st) { this.el.hidden = true; return; }
    this.el.hidden = false;
    const eco = this.scenario?.world?.economy;
    const team = this.#team(this.localTeam);
    const have = {};
    for (const r of RESOURCES) {
      let n = Infinity;
      try { const v = eco?.amount?.(team, r); if (Number.isFinite(v)) n = v; } catch { /* keep: no cap known */ }
      have[r] = n;
    }
    const cost = st.reinforceCost && typeof st.reinforceCost === 'object' ? st.reinforceCost : null;
    let afford = true;
    try { if (cost && eco?.canAfford) afford = !!eco.canAfford(team, cost); } catch { afford = true; }
    const cd = Math.max(0, Math.ceil((Number(st.reinforceReadyInTicks) || 0) / SIM.tickRate));
    // coopStatus().reinforceBlocked: null | why not; HIDDEN_BLOCKS = the row makes no sense at all, the others are shown as the reason
    const blocked = typeof st.reinforceBlocked === 'string' ? st.reinforceBlocked : null;
    const view = {
      canGive: !!st.canGive,
      give: COOP_UI.givePresets.map((p) => { const [r] = Object.keys(p); return !st.canGive || have[r] < p[r]; }),
      needs: !!st.partnerNeedsReinforce && !HIDDEN_BLOCKS.includes(blocked),
      blocked,
      cd, afford,
      cost: cost ? JSON.stringify(cost) : '',
      name: this.partnerName?.() ?? '',
    };
    const key = JSON.stringify(view);
    if (key === this.last) return;
    this.last = key;
    this.giveBtns.forEach((b, i) => { b.disabled = view.give[i]; });
    this.reinforceRow.hidden = !view.needs;
    this.reinforceBtn.disabled = !view.needs || view.blocked !== null || view.cd > 0 || !view.afford || !st.canGive;
    const costText = cost ? RESOURCES.filter((r) => cost[r] > 0).map((r) => t(`campaignUi.coop.cost.${r}`, { n: cost[r] })).join(', ') : '';
    this.reinforceBtn.textContent = t('campaignUi.coop.reinforce');
    const reasonKey = view.blocked ? `campaignUi.coop.blocked.${view.blocked}` : null;
    const reason = reasonKey && t(reasonKey, { s: view.cd }) !== reasonKey ? t(reasonKey, { s: view.cd }) : '';
    if (reason) this.reinforceNote.textContent = reason;                       // the reason the reinforcement cannot go now
    else if (view.cd > 0) this.reinforceNote.textContent = t('campaignUi.coop.reinforceCooldown', { s: view.cd });
    else this.reinforceNote.textContent = costText ? t('campaignUi.coop.reinforceCost', { cost: costText }) : '';
    this.reinforceNote.dataset.warn = reason || (!view.afford && view.cd === 0) ? '1' : '';
    this.#paintPartner();
    this.#paintHero(st);
  }

  #paintPartner() {
    const name = this.partnerName?.() ?? '';
    this.partnerEl.textContent = name;
  }

  #hero() {
    if (!this.heroes) return null;
    const team = this.#partner(this.#cachedStatus);
    for (const h of this.heroes.values()) if (h.team === team) return h;
    return null;
  }

  #paintHero(status = null) {
    this.#cachedStatus = status ?? this.#cachedStatus;
    const h = this.#hero();
    if (!h) { this.heroEl.hidden = true; return; }
    const ch = this.characters?.()?.[h.character];
    const name = ch?.nameKey && t(ch.nameKey) !== ch.nameKey ? t(ch.nameKey) : (h.character ?? h.slot);
    const state = HERO_STATES.includes(h.state) ? h.state : 'none';
    this.heroEl.hidden = false;
    this.heroEl.dataset.state = state;
    this.heroEl.textContent = t('campaignUi.coop.hero', { name, state: t(`campaignUi.coop.heroState.${state}`) });
  }

  #cachedStatus = null;

  #click(e) {
    const btn = e.target.closest?.('button');
    if (!btn || btn.disabled) return;
    const team = this.#team(this.localTeam);
    if (btn.dataset.act === 'toggle') {
      this.collapsed = !this.collapsed;
      this.el.classList.toggle('collapsed', this.collapsed);
      return;
    }
    const to = this.#partner(this.#status());
    if (!Number.isInteger(to)) return;
    if (btn.dataset.give !== undefined) {
      const p = COOP_UI.givePresets[Number(btn.dataset.give)];
      if (!p) return;
      this.submit?.(scnGiveCommand(team, to, p.ore ?? 0, p.energy ?? 0));
    } else if (btn.dataset.act === 'reinforce') {
      this.submit?.(scnReinforceCommand(team, to));
    } else return;
    btn.classList.remove('sent');
    void btn.offsetWidth;                     // restart the flash (event time only)
    btn.classList.add('sent');
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    clearInterval(this.timer);
    this.el.removeEventListener('click', this._onClick);
    this.el.removeEventListener('animationend', this._onAnim);
    this.el.remove();
    this.scenario = this.heroes = this.submit = this.characters = this.partnerName = null;
  }
}
