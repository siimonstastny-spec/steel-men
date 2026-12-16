// STEEL MEN: Crew - Defense upgrades, the player's side (block C78 part B; simulation src/sim/upgrades.js, part A).
//
// The upgrade tab is the second tab of the build bar (BuildControl, view/BuildPreview.js, block C76): the build action
// (key B, pad LB, touch "Build") cycles closed -> structures -> upgrades -> closed. A destroyed mech (no building) opens
// the upgrade tab straight away (user 2026-12-11: buying while dead is allowed). In the tab: energy preset keys 1-3 /
// D-pad / touch icons = branch, RB = next branch, fire buttons / touch "Buy" = buy the next level of the branch, pad B /
// the build action = close. While the tab is open it takes fire, lock and energy presets (suppress), like the build bar.
//
// No three.js, no DOM: reads the simulation the view reads (a network client: the mirror), puts the purchase into the
// tick's command (fill: cmd.upgrade = branch + 1, held until the simulation answers - UPGRADE / UPGRADE_DENIED of the own
// mech - but at least NET_SESSION.cmdRedundancy ticks and at most cfg.holdMaxSeconds, then one tick 0: the simulation buys
// on the edge) and listens to the simulation's events (onEvent). The HUD (HudDefense) and the touch buttons read its
// fields. A purchase the local check already refuses (locked, maximum, points) is not sent: the reason shows at once.

import { DEFENSE_UPGRADE_UI, NET_SESSION } from '../config.js';
import { EV } from '../sim/events.js';
import { PHASE } from '../sim/ArenaSim.js';
import { UPGRADE_DENY, upgradeLevel, upgradesUnlocked, nextUpgradeCost, UPGRADE_REPAIR_OP, fullRepairNeeded, fullRepairCost }
  from '../sim/upgrades.js';   // [C134] the Monster Hunter full repair

// [C134] Monster Hunter full repair (data upgrades.repair): one more item after the branches in the same tab (key / D-pad /
// touch icon n + 1, RB cycles to it, fire / "Buy" buys it); the command carries UPGRADE_REPAIR_OP. Fixed price, refused
// locally with nothing to repair (UPGRADE_DENY.NOTHING) or without the points. Defense has no repair item (no data).

/** UPGRADE_DENY code -> i18n key part (defense.upgrade.deny.<key>); unknown = 'generic' */
export const UPGRADE_DENY_KEY = Object.freeze(Object.fromEntries(Object.entries(UPGRADE_DENY).map(([k, v]) => [v, k.toLowerCase()])));

export class UpgradeControl {
  /**
   * @param {object} sim  ArenaSim the view reads (client: the mirror)
   * @param {{ cfg?: object, onSound?: (key: string) => void }} [opts]  cfg = DEFENSE_UPGRADE_UI; onSound = a key of
   *   cfg.sounds (open, buy, deny, unlocked, lost)
   */
  constructor(sim, { cfg = DEFENSE_UPGRADE_UI, onSound = null } = {}) {
    this.sim = sim;
    this.cfg = cfg;
    this.onSound = onSound;
    this.branches = sim.upgrades ? sim.upgrades.def.branches : [];
    // [C134] the full repair item (index after the branches; -1 none) and the items of the tab
    this.repairIndex = sim.upgrades?.def.repair ? this.branches.length : -1;
    this.count = this.branches.length + (this.repairIndex >= 0 ? 1 : 0);
    this.minHoldTicks = Math.max(1, NET_SESSION.cmdRedundancy | 0);
    this.maxHoldTicks = Math.max(this.minHoldTicks, Math.ceil(cfg.holdMaxSeconds / sim.dt));
    // touch buttons (TouchSource.setBuildUi, same shape as BuildControl.touchUi) while the tab is open
    this.touchUi = { toggle: true, open: true, typeCount: this.count, selected: 0, placeOk: false,
      repair: false, demolish: false };
    // touch while the tab is closed and the build bar offers no toggle (own mech destroyed): only the toggle (it opens
    // the upgrade tab straight away)
    this.closedUi = { toggle: true, open: false, typeCount: 0, selected: -1, placeOk: false, repair: false, demolish: false };
    // own points spent on upgrades this round (round statistics); [C134] repairs / repairSpent: full repairs bought (apart)
    this.stats = { spent: 0, repairs: 0, repairSpent: 0 };
    this.notice = { key: '', params: {}, timer: 0, seq: 0 };   // last "unlocked" / "lost" notice for the HUD
    this.reset();
  }

  /** The match has upgrades (Defense with building, data upgrades) */
  get available() { return !!this.sim.upgrades; }

  /** New round: tab closed, nothing held, statistics and notices cleared */
  reset() {
    this.open = false;
    this.branch = 0;
    this.op = 0;
    this.opTicks = 0;
    this.opAnswered = false;
    this.gap = false;
    this.pending = 0;
    this.prevFire = true;     // no purchase on the first frame (a held fire button)
    this.denyCode = -1;       // last refusal for the HUD (-1 none)
    this.denyTimer = 0;
    this.denySeq = 0;
    this.suppress = false;
    this.stats.spent = 0;
    this.stats.repairs = 0;
    this.stats.repairSpent = 0;
    this.notice.key = '';
    this.notice.timer = 0;
  }

  /** Buying makes sense now: the round runs (the own mech may be destroyed - buying while dead is allowed) */
  canBuy() {
    const sim = this.sim;
    return this.available && sim.phase === PHASE.PLAYING && !(sim.winnerTeam >= 0) && !!sim.player;
  }

  /** Touch buttons to offer this frame (TouchSource.setBuildUi): the tab's, the toggle alone, or the build bar's */
  touchUiWith(build) {
    if (this.open) return this.touchUi;
    if (this.canBuy() && !(build?.touchUi.toggle)) return this.closedUi;
    return build ? build.touchUi : this.closedUi;
  }

  /** Opens / closes the tab (sound on opening) */
  setOpen(on) {
    if (on === this.open) return;
    this.open = on;
    if (on) this.onSound?.('open');
  }

  /** Level / levels open / next price of branch b for the own mech (HUD) */
  levelOf(b) { return b === this.repairIndex ? 0 : upgradeLevel(this.sim, this.sim.playerIndex, b); }
  get unlocked() { return upgradesUnlocked(this.sim); }
  costOf(b) { return b === this.repairIndex ? fullRepairCost(this.sim) : nextUpgradeCost(this.sim, this.sim.playerIndex, b); }
  get maxLevel() { return this.sim.upgrades ? this.sim.upgrades.def.maxLevel : 0; }
  /** [C134] item b is the full repair */
  isRepair(b) { return b >= 0 && b === this.repairIndex; }

  /** Why buying branch b would be refused now (UPGRADE_DENY code, 0 = it may be bought) - the simulation's order */
  denyOf(b) {
    const sim = this.sim;
    if (sim.winnerTeam >= 0) return UPGRADE_DENY.ROUND;
    if (b === this.repairIndex) {   // [C134] the full repair (upgrades.js buyRepair's order)
      if (!fullRepairNeeded(sim, sim.playerIndex)) return UPGRADE_DENY.NOTHING;
      return sim.defense.points[sim.playerIndex] >= this.costOf(b) ? 0 : UPGRADE_DENY.POINTS;
    }
    const lv = this.levelOf(b);
    if (lv >= this.maxLevel) return UPGRADE_DENY.MAX;
    if (lv >= this.unlocked) return UPGRADE_DENY.LOCKED;
    if (!(sim.defense.points[sim.playerIndex] >= this.costOf(b))) return UPGRADE_DENY.POINTS;
    return 0;
  }

  /**
   * The frame's actions (once per frame before the ticks run, BEFORE BuildControl.input): a = InputManager.actions,
   * build = the BuildControl (or null). Takes the build action when it moves to / from the upgrade tab and every build
   * edge while the tab is open (cleared in `a`, so BuildControl does not see them). Sets `suppress`.
   */
  input(a, dt, build) {
    const fire = a.fireLeft || a.fireRight || a.fireLeftPressed || a.fireRightPressed;
    const fireEdge = fire && !this.prevFire;
    this.prevFire = fire;
    this.idle(dt);
    if (!this.canBuy()) {
      this.setOpen(false);
      this.pending = 0;
      return;
    }
    if (a.buildMenu) {
      if (this.open) { this.setOpen(false); a.buildMenu = false; }
      else if (build?.open) { build.setOpen(false); this.setOpen(true); a.buildMenu = false; }
      else if (!build || !build.canAct()) { this.setOpen(true); a.buildMenu = false; }
      // else: BuildControl opens the structures tab
    }
    if (!this.open) return;
    this.suppress = true;
    const n = this.count;   // [C134] branches + the full repair
    if (a.buildCancel) this.setOpen(false);
    else {
      if (a.buildSelect >= 0 && a.buildSelect < n) this.branch = a.buildSelect;
      if (a.buildCycle !== 0 && n > 0) this.branch = (((this.branch + a.buildCycle) % n) + n) % n;
      if (fireEdge || a.buildPlace) this.request(this.branch);
    }
    a.buildMenu = false;
    a.buildSelect = -1;
    a.buildCycle = 0;
    a.buildRotate = 0;
    a.buildPlace = false;
    a.buildCancel = false;
    a.buildRepair = false;
    this.touchUi.selected = this.branch;
    this.touchUi.placeOk = this.denyOf(this.branch) === 0;
  }

  /** A frame the player does not steer (pause, boot) or before input: timers run, nothing taken */
  idle(dt) {
    this.suppress = false;
    if (this.denyTimer > 0) this.denyTimer = Math.max(0, this.denyTimer - dt);
    if (this.notice.timer > 0) this.notice.timer = Math.max(0, this.notice.timer - dt);
  }

  /** Buy the next level of branch b: refused locally = the reason at once (nothing sent), else held in the command */
  request(b) {
    const code = this.denyOf(b);
    if (code !== 0) { this.showDeny(code, true); return; }
    this.pending = b === this.repairIndex ? UPGRADE_REPAIR_OP : b + 1;   // [C134]
  }

  /** A refusal line in the HUD (+ sound) */
  showDeny(code, sound) {
    this.denyCode = code;
    this.denyTimer = this.cfg.denySeconds;
    this.denySeq++;
    if (sound) this.onSound?.('deny');
  }

  /** A notice line in the HUD (i18n key + parameters) */
  showNotice(key, params) {
    const n = this.notice;
    n.key = key;
    n.params = params;
    n.timer = this.cfg.noticeSeconds;
    n.seq++;
  }

  /** The purchase of this tick's command (held, see the header) */
  fill(cmd) {
    if (this.op !== 0) {
      this.opTicks++;
      if ((this.opAnswered && this.opTicks > this.minHoldTicks) || this.opTicks > this.maxHoldTicks) {
        this.op = 0;
        this.gap = true;
      }
    }
    if (this.op === 0) {
      if (this.gap) this.gap = false;
      else if (this.pending !== 0 && this.available) {
        this.op = this.pending;
        this.pending = 0;
        this.opTicks = 1;
        this.opAnswered = false;
      }
    }
    cmd.upgrade = this.op;
  }

  /** A tick the player does not steer: nothing held, nothing sent */
  fillIdle(cmd) {
    this.op = 0;
    this.pending = 0;
    this.gap = false;
    cmd.upgrade = 0;
  }

  /** Simulation events: answers to the held purchase, unlocked levels, levels lost at the own death */
  onEvent(e) {
    const me = this.sim.playerIndex;
    switch (e.type) {
      case EV.UPGRADE:
        if (e.a !== me) break;
        this.opAnswered = true;
        this.stats.spent += Number.isFinite(e.v) ? e.v : 0;
        this.onSound?.('buy');
        break;
      case EV.HUNT_REPAIR:   // [C134] the full repair bought (a = mech, v = points paid)
        if (e.a !== me) break;
        this.opAnswered = true;
        this.stats.repairs++;
        this.stats.repairSpent += Number.isFinite(e.v) ? e.v : 0;
        this.onSound?.('buy');
        break;
      case EV.UPGRADE_DENIED:
        if (e.a !== me) break;
        this.opAnswered = true;
        this.showDeny(e.b, true);
        break;
      case EV.UPGRADES_UNLOCKED:   // a = levels open now, b = before, c = wave
        this.showNotice('defense.upgrade.unlocked', { from: e.b + 1, to: e.a });
        this.onSound?.('unlocked');
        break;
      case EV.UPGRADES_LOST:       // a = mech, b = levels lost, c = points lost
        if (e.a !== me) break;
        this.showNotice('defense.upgrade.lost', { levels: e.b, points: Math.round(e.c) });
        this.onSound?.('lost');
        break;
      default: break;
    }
  }
}
