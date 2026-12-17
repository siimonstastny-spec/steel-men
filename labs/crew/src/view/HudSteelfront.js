// STEEL MEN: Crew - Steelfront HUD (block C123). Reads the simulation only (src/sim/steelfront.js, reinforce.js); DOM made once,
// touched only when a value changes. Parts:
//   - top centre: per team (own first) the main building's HP bar + number, a lock mark while it cannot be damaged, and one
//     row of pips per lane (one pip per structure of that team in the lane; a destroyed one goes dark);
//   - own money (sf.hud.money; [C127] the first item of the top centre box) and the "+N" popups of EV.MONEY (pool of STEELFRONT_HUD.rewardMax, reused);
//   - centre: the respawn countdown while the own mech waits (sf.hud.respawn / sf.hud.respawnLift), the "protected" mark after
//     an own hit on a main building that did nothing (EV.SF_PROTECTED), notices (a main building can be damaged now:
//     EV.SF_CORE_EXPOSED own / enemy) and the match end line (EV.SF_DESTROYED of a main building).
//
//   - [C124] a row under the main buildings' bars (top centre; round 2 - under the money it covered the stats panel): the countdown to the next tank wave (sf.hud.wave), highlighted for a moment when a wave
//     starts (EV.SF_WAVE); the "+N" of a unit kill comes as EV.MONEY like every other payment.
//
//   - [C127] (UI block): the money moved into the top centre box (it covered the stats panel top left, QA C123) with the
//     reason of each "+N" (EV.MONEY.u = KILL kind + 1: kill / near / tower / generator / tank / camp / boss); the lane pips
//     ordered from the main building outward and facing each other (own block: generator .. tower 1 toward the centre,
//     enemy block mirrored; a generator pip is round), the core mark says protected / vulnerable; a boss row (respawn
//     countdown only when the own team killed it or saw it die - SteelfrontVision.seesPoint - else "?"); a stack of
//     notices (tower / generator down, a main building vulnerable, boss killed by whom, the own mech destroyed by whom);
//     the minimap (SteelfrontMinimap, created by setArena(arenaData) from Arena.js).
//
//   const h = new HudSteelfront(root, t, sim);   h.setArena(arenaData);   h.setNames(names);   h.onEvent(e);
//   - [C147] the money figure on a dark plate (readable over every cockpit frame / team colour) and, under it, the own
//     arm shield bars (one per shield mount, stored HP share; hidden without an arm shield).
//
//   h.update(dt);   h.reset();   h.dispose();   h.minimap (or null)
import { EV } from '../sim/events.js';
import { SF_KIND, KILL, MONEY_REASON, coreOf, coreExposed, moneyOf } from '../sim/steelfront.js';
import { JUNGLE_KIND, bossLeft } from '../sim/steelfrontJungle.js';   // [C127] boss respawn row
import { SteelfrontMinimap } from './SteelfrontMinimap.js';            // [C127]
import { nextWaveSeconds } from '../sim/vehicles.js';   // [C124]
import { REINF, reinforceSeconds, reinforceState } from '../sim/reinforce.js';
import { STEELFRONT_HUD as H } from '../config/steelfront.js';
import { ARENA_HUD } from '../config.js';
import { el } from './dom.js';
import { AssemblyPanel } from '../ui/AssemblyPanel.js';   // [C126] assembly: prompt, mounting / repair line, the panel

// respawn line keys (>= 0 = whole seconds left)
const RESPAWN_NONE = -1, RESPAWN_LIFT = -2, RESPAWN_FORCE = -3;

/** [C127] Boss knowledge of the own team (boss row) */
export const BOSS_STATE = Object.freeze({ UP: 0, KNOWN: 1, UNKNOWN: 2 });

/**
 * [C127] i18n key of a payment's reason (sf.hud.why.*), null = none shown. reason = EV.MONEY.b (MONEY_REASON), kindPlusOne =
 * EV.MONEY.u (KILL kind + 1, 0 unknown). Near a kill = "nearby" whatever was killed.
 */
export function rewardReasonKey(reason, kindPlusOne) {
  if (reason === MONEY_REASON.NEARBY) return 'sf.hud.why.nearby';
  if (reason === MONEY_REASON.ASSIST) return 'sf.hud.why.assist';   // [C148] damaged it, any distance
  switch (Math.round(kindPlusOne) - 1) {
    case KILL.MECH: return 'sf.hud.why.mech';
    case KILL.TOWER: return 'sf.hud.why.tower';
    case KILL.GENERATOR: return 'sf.hud.why.generator';
    case KILL.UNIT: return 'sf.hud.why.unit';
    case KILL.MONSTER: return 'sf.hud.why.camp';
    case KILL.BOSS: return 'sf.hud.why.boss';
    default: return null;
  }
}

/** [C148] Rank of a payment for the figure over the crosshair: plain (nearby / team), assist, own kill / last hit */
export const GAIN_RANK = Object.freeze({ PLAIN: 0, ASSIST: 1, LAST: 2 });
const GAIN_ASSIST_KEY = 'sf.hud.gainAssist';

/** [C148] GAIN_RANK of a payment's reason (EV.MONEY.b) */
export function gainRankOf(reason) {
  if (reason === MONEY_REASON.LAST_HIT || reason === MONEY_REASON.KILL) return GAIN_RANK.LAST;
  return reason === MONEY_REASON.ASSIST ? GAIN_RANK.ASSIST : GAIN_RANK.PLAIN;
}

/** [C127] m:ss of whole seconds (boss row) */
export function clockText(seconds, perMinute = 60) {
  const s = Math.max(0, Math.ceil(seconds));
  return `${Math.floor(s / perMinute)}:${String(s % perMinute).padStart(2, '0')}`;
}

const CSS = `
.smc-sf { position: absolute; top: 6px; left: 50%; transform: translateX(-50%); width: max-content; max-width: calc(100% - 20px); display: flex; gap: 4px 22px; align-items: flex-start;
  flex-wrap: wrap; justify-content: center;
  pointer-events: none; font: 600 12px/1.2 ui-monospace, Consolas, monospace; color: #e6e9ec; text-shadow: 0 1px 2px #000; }
.smc-sf-team { display: flex; flex-direction: column; align-items: center; gap: 3px; }
.smc-sf-core { display: flex; align-items: center; gap: 6px; }
.smc-sf-bar { background: rgba(0,0,0,0.45); border: 1px solid rgba(255,255,255,0.25); }
.smc-sf-fill { height: 100%; }
.smc-sf-lock { opacity: 0.85; }
.smc-sf-lock.smc-off { visibility: hidden; }
.smc-sf-lane { display: flex; align-items: center; gap: 3px; }
.smc-sf-lane b { min-width: 1.6em; font-weight: 600; opacity: 0.75; }
.smc-sf-enemy .smc-sf-lane, .smc-sf-enemy .smc-sf-core { flex-direction: row-reverse; }
.smc-sf-enemy .smc-sf-lane b { text-align: right; }
.smc-sf-pip { width: 7px; height: 7px; border-radius: 1px; }
.smc-sf-pip.smc-gen { border-radius: 50%; }
.smc-sf-lock.smc-exposed { color: #ffb74d; }
.smc-sf-money { position: relative; pointer-events: none; font: 700 15px/1.2 ui-monospace, Consolas, monospace;
  color: #ffd75e; text-shadow: 0 1px 2px #000; white-space: nowrap; flex: 0 0 100%; text-align: center; }
.smc-sf-cash { display: inline-block; padding: 1px 8px; border-radius: 3px; background: var(--smc-sf-cash-bg);
  color: var(--smc-sf-cash-fg); text-shadow: 0 0 2px #000, 0 0 2px #000, 0 1px 2px #000; }
.smc-sf-arm { flex: 0 0 100%; display: flex; justify-content: center; align-items: center; gap: 5px; font-size: 11px;
  color: var(--smc-sf-arm-fg); }
.smc-sf-arm.smc-off { display: none; }
.smc-sf-arm span { padding: 0 4px; border-radius: 2px; background: var(--smc-sf-cash-bg); }
@media (max-width: 820px), (max-height: 420px) { .smc-sf-bar { width: 56px !important; } .smc-sf { gap: 3px 12px; } }
.smc-sf-pop { position: absolute; left: calc(50% + 80px); top: 0; white-space: nowrap; color: #ffe9a0; font-size: 13px; display: none; }
.smc-sf-gain { position: absolute; left: 50%; top: 50%; scale: var(--smc-hud-s, 1); transform-origin: 50% 100%; display: none;
  pointer-events: none; font-family: ui-monospace, Consolas, monospace; font-weight: 800; white-space: nowrap; text-align: center;
  text-shadow: 0 0 6px #000, 0 2px 3px #000; }
.smc-sf-boss { flex: 0 0 100%; text-align: center; font-size: 12px; color: #d6b8e8; white-space: nowrap; }
.smc-sf-boss.smc-off { display: none; }
.smc-sf-wave { flex: 0 0 100%; text-align: center; font-size: 12px; color: #c9d1d8; font-weight: 600; white-space: nowrap; }
.smc-sf-wave.smc-off { display: none; }
.smc-sf-wave.smc-flash { color: #ffb74d; }
.smc-sf-mid { position: absolute; top: 34%; left: 50%; transform: translateX(-50%); display: flex; flex-direction: column;
  align-items: center; gap: 6px; pointer-events: none; font: 700 16px/1.25 ui-monospace, Consolas, monospace; color: #e6e9ec;
  text-shadow: 0 1px 3px #000; text-align: center; }
.smc-sf-mid > div { display: none; }
.smc-sf-mid > div.smc-on { display: block; }
.smc-sf-prot { color: #9fe8ff; }
.smc-sf-note { color: #ffb74d; }
.smc-sf-note.smc-good { color: #8be28b; }
.smc-sf-end { font-size: 22px; }
`;

export class HudSteelfront {
  /**
   * @param {HTMLElement} root  the HUD root
   * @param {(key: string, p?: object) => string} t  i18n
   * @param {object} sim  ArenaSim (or a network mirror) with sim.steelfront
   */
  constructor(root, t, sim) {
    this.sim = sim;
    this.t = t;
    this.root = root;   // [C127] the minimap goes here (setArena)
    const S = sim.steelfront;
    const lanes = sim.world.steelfront.lanes;
    this.style = el('style', '', root);
    this.style.textContent = CSS;
    this.box = el('div', 'smc-sf', root);
    this.box.style.zIndex = String(H.zIndex);
    const own = sim.player.team;
    this.own = own;
    // [C127] money + popups: the first item of the top centre box (top left it covered the stats panel, QA C123)
    this.moneyNode = el('div', 'smc-sf-money', this.box);
    // [C147] user: 'tohle zobrazení na horní liště pro merkur není vůbec vidět' (yellow figure over the Mercury cockpit's
    // yellow frame): the figure sits on a dark plate in every cockpit / team colour (STEELFRONT_HUD.cash)
    this.box.style.setProperty('--smc-sf-cash-bg', H.cash.background);
    this.box.style.setProperty('--smc-sf-cash-fg', H.cash.color);
    this.box.style.setProperty('--smc-sf-arm-fg', H.armShield.labelColor);
    this.moneyText = el('span', 'smc-sf-cash', this.moneyNode, '');
    // [C147] own arm shield bars (one per shield mount; user: 'nevidím ... že by laser shield svítil při zásahu') - under
    // the money; rebuilt when the assembly changes the own mech's arms (def changes), hidden without an arm shield
    this.armNode = el('div', 'smc-sf-arm smc-off', this.box);
    const armKey = 'sf.hud.armShield';
    const armLabel = t(armKey);
    if (armLabel !== armKey) el('span', '', this.armNode, armLabel);   // shown once the i18n has the key
    this.armBars = [];   // { k: mount, fill, shown (0..1000 steps, -1 = force) }
    this.armDef = null;
    this.teams = [own, own === 0 ? 1 : 0].map((team) => {
      const node = el('div', team === own ? 'smc-sf-team' : 'smc-sf-team smc-sf-enemy', this.box);
      const core = el('div', 'smc-sf-core', node);
      const lock = el('span', 'smc-sf-lock', core, t('sf.hud.locked'));
      const bar = el('div', 'smc-sf-bar', core);
      bar.style.width = `${H.barWidthPx}px`;
      bar.style.height = `${H.barHeightPx}px`;
      const fill = el('div', 'smc-sf-fill', bar);
      fill.style.background = H.teamColors[team % H.teamColors.length];
      const num = el('span', '', core, '');
      // pips: structures of this team per lane, each pip remembers its structure index. [C127] ordered by the distance to
      // the team's main building (nearest = the generator first): the own row reads generator .. tower 1 toward the centre,
      // the enemy row is reversed by CSS (tower 1 .. generator) - the two blocks face each other
      const pips = [];
      const coreK = coreOf(sim, team);
      const cx = coreK >= 0 ? S.list[coreK].x : 0, cz = coreK >= 0 ? S.list[coreK].z : 0;
      const dist = (s) => (s.x - cx) * (s.x - cx) + (s.z - cz) * (s.z - cz);
      for (let l = 0; l < lanes.length; l++) {
        const row = el('div', 'smc-sf-lane', node);
        el('b', '', row, this.laneName(lanes[l].id));
        const inLane = [];
        for (let i = 0; i < S.list.length; i++) if (S.list[i].team === team && S.list[i].lane === l) inLane.push(i);
        inLane.sort((a, b) => dist(S.list[a]) - dist(S.list[b]));
        for (const i of inLane) {
          const pip = el('div', S.list[i].kind === SF_KIND.GENERATOR ? 'smc-sf-pip smc-gen' : 'smc-sf-pip', row);
          pips.push({ index: i, node: pip, alive: null });
        }
      }
      return { team, core: coreK, lock, fill, num, pips, hp: -1, locked: null };
    });
    for (const T of this.teams) for (const p of T.pips) p.color = H.teamColors[T.team % H.teamColors.length];
    this.money = null;
    // [C124] next tank wave countdown (whole seconds; t() only when it changes), -1 = none shown. [C124 round 2] its own row
    // under the main buildings' bars (top centre): under the money it covered the stats panel (ARMOR row, QA verify-c124)
    this.waveNode = el('div', 'smc-sf-wave smc-off', this.box, '');
    this.waveShown = -1;
    this.waveFlash = 0;
    // [C127] boss row: per boss place { k, tier, state (BOSS_STATE), shown (whole s / -1 up / -2 unknown) }
    this.bosses = [];
    const camps = sim.jungle?.camps ?? [];
    for (let k = 0; k < camps.length; k++) {
      if (camps[k].kind === JUNGLE_KIND.BOSS) this.bosses.push({ k, tier: camps[k].tier, state: BOSS_STATE.UP, shown: null });
    }
    this.bossNode = el('div', this.bosses.length > 0 ? 'smc-sf-boss' : 'smc-sf-boss smc-off', this.box, '');
    this.names = null;      // [C127] mech names (setNames), null = team words only
    this.minimap = null;    // [C127] setArena
    this.wasAlive = true;   // [C127] own mech destroyed notice
    this.pops = [];
    for (let k = 0; k < H.rewardMax; k++) this.pops.push({ node: el('div', 'smc-sf-pop', this.moneyNode), life: 0, rank: 0 });
    this.popSeq = 0;
    // [C143] the money gain over the crosshair: ONE node, payments within gain.mergeSeconds add up into one figure
    this.gainNode = el('div', 'smc-sf-gain', root);
    this.gainNode.style.zIndex = String(H.gain.zIndex);
    this.gainNode.style.marginTop = `${-H.gain.offsetPx}px`;
    this.gainNode.style.translate = '-50% -100%';
    this.gainSum = 0; this.gainAge = 1e9; this.gainRank = GAIN_RANK.PLAIN; this.gainPulse = 0;
    this.gainOpacity = 1; this.gainScaled = false;
    this.gainAbove = null;
    // centre lines
    this.mid = el('div', 'smc-sf-mid', root);
    this.mid.style.zIndex = String(H.zIndex);
    this.respawnNode = el('div', '', this.mid, '');
    this.protNode = el('div', 'smc-sf-prot', this.mid, t('sf.hud.protected'));
    // [C127] a stack of notices (newest on top, the oldest line is reused)
    this.notes = [];
    for (let k = 0; k < H.noticeMax; k++) this.notes.push({ node: el('div', 'smc-sf-note', this.mid, ''), life: 0, rank: 0 });
    this.noteSeq = 0;
    this.endNode = el('div', 'smc-sf-end', this.mid, '');
    this.respawnShown = RESPAWN_FORCE;   // forces the first update
    this.protTimer = 0;
    this.ended = false;
    // [C126] the assembly (null without one): Arena.js drives its input / command through hud.steelfront.assembly
    this.assembly = sim.shop ? new AssemblyPanel(root, t, sim) : null;
  }

  /** Lane label: sf.hud.lane.<id> when the i18n has it, else the id in capitals */
  laneName(id) {
    const key = `sf.hud.lane.${id}`;
    const s = this.t(key);
    return s === key ? String(id).toUpperCase() : s;
  }

  /** [C127] The arena data (the minimap's outline): Arena.js after the HUD exists; once */
  setArena(arena) {
    if (this.minimap || !arena) return;
    this.minimap = new SteelfrontMinimap(this.root, this.sim, arena);
  }

  /** [C127] Mech names (Arena.js mechNames, kept up to date there) for the notices; null = team words */
  setNames(names) { this.names = Array.isArray(names) ? names : null; }

  /** [C127] Who: the mech's name, else the team word (own / enemy) */
  whoText(mech) {
    const n = this.names?.[mech];
    if (n) return n;
    const m = this.sim.mechs[mech];
    return this.t(m && m.team === this.own ? 'sf.hud.teamOwn' : 'sf.hud.teamEnemy');
  }

  /** A simulation event of this tick (only the Steelfront ones are read) */
  onEvent(e) {
    const me = this.sim.playerIndex;
    this.assembly?.onEvent(e);   // [C126]
    if (e.type === EV.MONEY) {
      if (e.a === me && e.c > 0) {
        const why = rewardReasonKey(e.b, e.u);
        this.popup(e.c, why && this.t(why) !== why ? why : null);   // [C148] a key the i18n lacks yet: no reason shown
        // [C143] r2: own kills are "big" too (not nearby / team); [C148] an assist in between
        this.gain(e.c, gainRankOf(e.b));
      }
    } else if (e.type === EV.SF_PROTECTED) {
      if (e.d === me) { this.protTimer = H.protectedSeconds; this.protNode.classList.add('smc-on'); }
    } else if (e.type === EV.SF_CORE_EXPOSED) {
      this.note(this.t(e.a === this.own ? 'sf.hud.ownCoreExposed' : 'sf.hud.enemyCoreExposed'), e.a !== this.own);
    } else if (e.type === EV.SF_WAVE) {   // [C124] a wave started: the countdown line lights up
      this.waveFlash = H.waveFlashSeconds;
      this.waveNode.classList.add('smc-flash');
    } else if (e.type === EV.SF_DESTROYED && e.c === SF_KIND.CORE) {
      this.ended = true;
      this.endNode.textContent = this.t(e.b === this.own ? 'sf.hud.lost' : 'sf.hud.won');
      this.endNode.classList.add('smc-on');
    } else if (e.type === EV.SF_DESTROYED) {   // [C127] a tower / generator fell (lane named)
      const s = this.sim.steelfront.list[e.a];
      const lane = s && s.lane >= 0 ? this.laneName(this.sim.world.steelfront.lanes[s.lane].id) : '';
      const ownSide = e.b === this.own;
      const key = e.c === SF_KIND.GENERATOR ? (ownSide ? 'sf.hud.ownGeneratorDown' : 'sf.hud.enemyGeneratorDown')
        : (ownSide ? 'sf.hud.ownTowerDown' : 'sf.hud.enemyTowerDown');
      this.note(this.t(key, { lane }), !ownSide);
    } else if (e.type === EV.SF_BOSS_KILLED) {   // [C127] who killed it; the countdown is known when we did or saw it
      const B = this.bosses.find((b) => b.k === e.a);
      if (B) {
        const seen = e.b === this.own || (this.minimap?.vision.seesPoint(e.x, e.y + H.bossSeeHeight, e.z) ?? false);
        B.state = seen ? BOSS_STATE.KNOWN : BOSS_STATE.UNKNOWN;
        B.shown = null;
      }
      const tier = B ? B.tier : 0;
      if (e.d >= 0) this.note(this.t('sf.hud.bossKilled', { n: tier, name: this.whoText(e.d) }), e.b === this.own);
      else this.note(this.t('sf.hud.bossDied', { n: tier }), false);
    } else if (e.type === EV.SF_BOSS_SPAWN) {   // [C127] back on its place (a public event)
      const B = this.bosses.find((b) => b.k === e.a);
      if (B) { B.state = BOSS_STATE.UP; B.shown = null; }
    }
  }

  /** "+N" popup (+ [C127] its reason, i18n key or null): the oldest pool entry is reused */
  popup(amount, whyKey = null) {
    let pick = this.pops[0];
    for (let k = 1; k < this.pops.length; k++) if (this.pops[k].rank < pick.rank) pick = this.pops[k];
    pick.rank = ++this.popSeq;
    pick.life = H.rewardSeconds;
    const n = Math.round(amount);
    pick.node.textContent = whyKey ? this.t('sf.hud.rewardWhy', { n, why: this.t(whyKey) }) : this.t('sf.hud.reward', { n });
    pick.node.style.display = 'block';
  }

  /**
   * [C143] A payment into the figure over the crosshair: within mergeSeconds of the previous one it is added (a last hit
   * in the sum makes the whole figure big); otherwise a new figure. Text / style only here, the fade runs in update().
   */
  gain(amount, rank) {
    const G = H.gain, n = this.gainNode;
    if (this.gainAge > G.mergeSeconds) { this.gainSum = 0; this.gainRank = GAIN_RANK.PLAIN; }
    this.gainSum += Math.round(amount);
    if (rank > this.gainRank) this.gainRank = rank;   // [C148] the highest payment of the sum names the figure
    this.gainAge = 0;
    this.gainPulse = 0;
    const r = this.gainRank;
    // [C148] 'ASISTENCE +N ₵' between the plain figure and the last hit (size, colour); without the i18n key: plain text
    const assistKey = r === GAIN_RANK.ASSIST && this.t(GAIN_ASSIST_KEY) !== GAIN_ASSIST_KEY;
    n.textContent = this.t(r === GAIN_RANK.LAST ? 'sf.hud.gainLast' : assistKey ? GAIN_ASSIST_KEY : 'sf.hud.gain', { n: this.gainSum });
    n.style.fontSize = `${r === GAIN_RANK.LAST ? G.lastHitFontPx : r === GAIN_RANK.ASSIST ? G.assistFontPx : G.fontPx}px`;
    n.style.color = r === GAIN_RANK.LAST ? G.lastHitColor : r === GAIN_RANK.ASSIST ? G.assistColor : G.color;
    n.style.opacity = '1'; this.gainOpacity = 1;
    n.style.display = 'block';
    this.placeGain();
  }

  /**
   * [C143 r3] Where the figure goes (once per payment; the only layout read): over the crosshair centre by offsetPx; when
   * that would reach the top row (`.smc-sf`, which grows with its rows) it goes UNDER the crosshair centre instead
   * (belowPx), so it never covers the top row.
   */
  placeGain() {
    const G = H.gain, n = this.gainNode;
    const cy = this.root.clientHeight / 2;
    const h = n.offsetHeight * (1 + G.pulse);   // unscaled height (offsetHeight ignores the HUD scale; the pulse is added)
    const limit = this.box.offsetTop + this.box.offsetHeight + G.gapPx;
    const above = cy - G.offsetPx - h >= limit;
    if (above === this.gainAbove) return;
    this.gainAbove = above;
    n.style.marginTop = `${above ? -G.offsetPx : G.belowPx}px`;
    n.style.translate = above ? "-50% -100%" : "-50% 0";
    n.style.transformOrigin = above ? "50% 100%" : "50% 0";
  }

  /** [C143] Per frame: the figure's pulse and fade (no allocation) */
  updateGain(dt) {
    if (this.gainAge > H.gain.seconds) return;
    const G = H.gain;
    this.gainAge += dt;
    this.gainPulse += dt;
    const n = this.gainNode;
    if (this.gainAge > G.seconds) { n.style.display = 'none'; return; }
    const half = G.seconds / 2;
    // opacity: only in the second half, in steps of 5 % and only when it changed; pulse: transform only while it runs
    const o = this.gainAge < half ? 1 : Math.round(Math.max(0, 1 - (this.gainAge - half) / half) * 20) / 20;
    if (o !== this.gainOpacity) { this.gainOpacity = o; n.style.opacity = String(o); }
    const p = 1 - this.gainPulse / G.pulseSeconds;
    if (p > 0) { this.gainScaled = true; n.style.transform = `scale(${1 + G.pulse * p})`; }
    else if (this.gainScaled) { this.gainScaled = false; n.style.transform = ""; }
  }

  /** [C127] A notice line (good = green: a gain of the own team); the oldest line is reused, the newest on top */
  note(text, good = false) {
    let pick = this.notes[0];
    for (let k = 1; k < this.notes.length; k++) if (this.notes[k].rank < pick.rank) pick = this.notes[k];
    pick.rank = ++this.noteSeq;
    pick.life = H.noticeSeconds;
    pick.node.textContent = text;
    pick.node.classList.toggle('smc-good', good);
    pick.node.classList.add('smc-on');
    // newest first: put it right after the respawn / protected lines (DOM order = shown order)
    this.mid.insertBefore(pick.node, this.protNode.nextSibling);
  }

  /** Per frame: bars, pips, money, countdown when they changed; popup / mark timers */
  update(dt) {
    const sim = this.sim;
    const S = sim.steelfront;
    for (let k = 0; k < this.teams.length; k++) {
      const T = this.teams[k];
      const c = T.core >= 0 ? S.list[T.core] : null;
      const hp = c ? Math.ceil(Math.max(0, c.alive ? c.hp : 0)) : 0;
      if (hp !== T.hp) {
        T.hp = hp;
        T.num.textContent = String(hp);
        T.fill.style.width = `${c ? Math.max(0, Math.min(1, hp / c.maxHp)) * 100 : 0}%`;
      }
      // [C127] the mark says both states: protected (lock) / vulnerable (sf.hud.exposed); none once it fell
      const locked = !coreExposed(sim, T.team) && !!c?.alive;
      const mark = !c?.alive ? 0 : locked ? 1 : 2;
      if (mark !== T.locked) {
        T.locked = mark;
        T.lock.classList.toggle('smc-off', mark === 0);
        T.lock.classList.toggle('smc-exposed', mark === 2);
        if (mark !== 0) T.lock.textContent = this.t(mark === 1 ? 'sf.hud.locked' : 'sf.hud.exposed');
      }
      for (let p = 0; p < T.pips.length; p++) {
        const pip = T.pips[p];
        const alive = S.list[pip.index].alive;
        if (alive === pip.alive) continue;
        pip.alive = alive;
        pip.node.style.background = alive ? pip.color : H.pipOff;
      }
    }
    const money = moneyOf(sim, sim.playerIndex);
    if (money !== this.money) { this.money = money; this.moneyText.textContent = this.t('sf.hud.money', { n: money }); }
    this.updateArmShield();   // [C147]
    for (let k = 0; k < this.pops.length; k++) {
      const p = this.pops[k];
      if (p.life <= 0) continue;
      p.life -= dt;
      if (p.life <= 0) { p.node.style.display = 'none'; continue; }
      const age = 1 - p.life / H.rewardSeconds;
      p.node.style.transform = `translateY(${-age * H.rewardRisePx}px)`;
      p.node.style.opacity = String(1 - age);
    }
    // respawn countdown of the own mech (unlimited reinforcements: DOWN = waiting the delay, QUEUED / ARRIVING = the lift)
    // (round 2) a number key: whole seconds left, RESPAWN_LIFT riding, RESPAWN_NONE hidden - t() only when it changes
    const st = reinforceState(sim, sim.playerIndex);
    let key = RESPAWN_NONE;
    if (!this.ended && st === REINF.DOWN) key = Math.ceil(reinforceSeconds(sim, sim.playerIndex));
    else if (!this.ended && (st === REINF.QUEUED || st === REINF.ARRIVING)) key = RESPAWN_LIFT;
    if (key !== this.respawnShown) {
      this.respawnShown = key;
      this.respawnNode.textContent = key >= 0 ? this.t('sf.hud.respawn', { s: key })
        : key === RESPAWN_LIFT ? this.t('sf.hud.respawnLift') : '';
      this.respawnNode.classList.toggle('smc-on', key !== RESPAWN_NONE);
    }
    // [C124] next wave: whole seconds left (hidden without waves / after the end)
    const ws = nextWaveSeconds(sim);
    const wkey = ws < 0 || this.ended ? -1 : Math.ceil(ws);
    if (wkey !== this.waveShown) {
      this.waveShown = wkey;
      this.waveNode.classList.toggle('smc-off', wkey < 0);
      if (wkey >= 0) this.waveNode.textContent = this.t('sf.hud.wave', { s: wkey });
    }
    if (this.waveFlash > 0) { this.waveFlash -= dt; if (this.waveFlash <= 0) this.waveNode.classList.remove('smc-flash'); }
    if (this.protTimer > 0) { this.protTimer -= dt; if (this.protTimer <= 0) this.protNode.classList.remove('smc-on'); }
    for (let k = 0; k < this.notes.length; k++) {   // [C127]
      const n = this.notes[k];
      if (n.life > 0) { n.life -= dt; if (n.life <= 0) n.node.classList.remove('smc-on'); }
    }
    // [C127] the own mech destroyed (once per death): by whom
    const alive = !!sim.player?.alive;
    if (this.wasAlive && !alive && !this.ended) {
      const k = sim.player?.killer ?? -1;
      this.note(k >= 0 && k !== sim.playerIndex ? this.t('sf.hud.destroyedBy', { name: this.whoText(k) }) : this.t('sf.hud.destroyed'));
    }
    this.wasAlive = alive;
    this.updateBosses();
    this.updateGain(dt);   // [C143]
    this.minimap?.update(dt);   // [C127]
    this.assembly?.update(dt);   // [C126]
  }

  /** [C127] Boss row: per boss "stands" / m:ss until it comes back (known) / "?" - text only when a shown value changed */
  updateBosses() {
    if (this.bosses.length === 0) return;
    let changed = false;
    for (let b = 0; b < this.bosses.length; b++) {
      const B = this.bosses[b];
      const left = bossLeft(this.sim, B.k);
      if (B.state !== BOSS_STATE.UP && left <= 0 && this.sim.jungle?.up[B.k] === 1) B.state = BOSS_STATE.UP;   // a mirror missed the event
      const shown = this.ended ? -3 : B.state === BOSS_STATE.UP ? -1 : B.state === BOSS_STATE.UNKNOWN ? -2 : Math.ceil(left);
      if (shown !== B.shown) { B.shown = shown; changed = true; }
    }
    if (!changed) return;
    if (this.ended) { this.bossNode.classList.add('smc-off'); return; }
    this.bossNode.classList.remove('smc-off');
    let text = '';
    for (let b = 0; b < this.bosses.length; b++) {
      const B = this.bosses[b];
      const v = B.shown === -1 ? this.t('sf.hud.bossUp') : B.shown === -2 ? this.t('sf.hud.bossUnknown') : clockText(B.shown, ARENA_HUD.secondsPerMinute);
      text += `${b > 0 ? H.bossSeparator : ''}${this.t('sf.hud.boss', { n: B.tier, t: v })}`;
    }
    this.bossNode.textContent = text;
  }

  /**
   * [C147] Own arm shield bars: stored HP / the mount's pool (the same share raised and lowered, C145); a bar per shield
   * mount, rebuilt only when the own mech's definition changes (assembly). DOM touched only when a bar's step changes.
   */
  updateArmShield() {
    const m = this.sim.mechs[this.sim.playerIndex];
    if (!m) return;
    const A = H.armShield;
    if (m.def !== this.armDef) {
      this.armDef = m.def;
      for (const b of this.armBars) b.bar.remove();
      this.armBars.length = 0;
      const mounts = m.def.mounts;
      for (let k = 0; k < mounts.length; k++) {
        if (!(mounts[k].shieldHp > 0)) continue;
        const bar = el('div', 'smc-sf-bar', this.armNode);
        bar.style.width = `${A.barWidthPx}px`;
        bar.style.height = `${A.barHeightPx}px`;
        const fill = el('div', 'smc-sf-fill', bar);
        fill.style.background = A.color;
        this.armBars.push({ k, bar, fill, shown: -1 });
      }
      this.armNode.classList.toggle('smc-off', this.armBars.length === 0);
    }
    for (let j = 0; j < this.armBars.length; j++) {
      const b = this.armBars[j];
      const max = m.def.mounts[b.k].shieldHp;
      const share = m.alive && max > 0 ? Math.max(0, Math.min(1, m.armShieldHp[b.k] / max)) : 0;
      const step = Math.round(share * A.steps);
      if (step === b.shown) continue;
      b.shown = step;
      b.fill.style.width = `${(step / A.steps) * 100}%`;
    }
  }

  /** [C127] Touch screen (the minimap small in the corner): Arena.js every frame, acts on a change */
  setCompact(on) { this.minimap?.setCompact(on); }

  /** New round: everything is read again */
  reset() {
    for (const T of this.teams) { T.hp = -1; T.locked = null; for (const p of T.pips) p.alive = null; }
    this.money = null;
    for (const b of this.armBars) b.shown = -1;   // [C147] read again
    this.waveShown = -2;   // [C124] forces the next update
    this.waveFlash = 0; this.waveNode.classList.remove('smc-flash');
    for (const p of this.pops) { p.life = 0; p.node.style.display = 'none'; }
    this.gainAge = 1e9; this.gainSum = 0; this.gainRank = GAIN_RANK.PLAIN; this.gainNode.style.display = 'none';   // [C143]
    this.respawnShown = RESPAWN_FORCE;   // forces the first update
    this.respawnNode.classList.remove('smc-on');
    this.protTimer = 0; this.protNode.classList.remove('smc-on');
    for (const n of this.notes) { n.life = 0; n.node.classList.remove('smc-on'); }   // [C127]
    this.ended = false; this.endNode.classList.remove('smc-on');
    for (const B of this.bosses) { B.state = BOSS_STATE.UP; B.shown = null; }   // [C127] every boss stands at the start
    this.wasAlive = true;
    this.minimap?.reset();      // [C127]
    this.assembly?.reset();   // [C126]
  }

  dispose() {
    this.assembly?.dispose();   // [C126]
    this.minimap?.dispose();    // [C127]
    this.box.remove();          // [C127] the money node is inside it
    this.mid.remove();
    this.gainNode.remove();   // [C143]
    this.style.remove();
  }
}
