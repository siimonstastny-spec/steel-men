// STEEL MEN: Crew - HUD of the Defense mode (block C25, DOM like the rest of the PoC HUD). Created by Hud when the
// simulation has sim.defense; reads sim.defense / sim.core / sim.monsters, never writes them.
//   - panel under the top centre: wave number, monsters left in the wave (or the countdown of the break), the
//     building's HP bar, the boss' HP bar while a boss lives
//   - banner: "Wave 5" (+ "Boss!"), "BOSS - Tyrant Warden", "Wave 5 repelled", "The building has fallen - wave N",
//     "A new portal has opened!" (from the change of the open portals, portalState.js)
//   - "The building is under attack!" after a hit (not more often than DEFENSE_HUD.coreWarnRepeatSeconds)
//   - respawn countdown while the own mech is down (alone: over the building overview; with allies: over the spectator view)
//   - "Blocked" under the crosshair and a blue arc towards the strike when the own arm shield stopped a monster
//   - the lock bracket over a locked monster (ArenaView.markers[sim.mechs.length])
//   - [C60] service at the building: in the zone (with something to repair) the prompt "Service [key]"; while servicing
//     the "SERVICE" box with the progress (most damaged part / total, both as a share of the repair cap) and how to end
//     it; "Arm broken" while an own arm is broken (Defense keeps it on - not the same as shot off). servicePrompt = the
//     prompt is shown (Arena may show the touch context button from it, TouchSource.setServiceButton).
// [C76] building (only when the simulation builds: C74 sim.structures): the own points (panel row) with "+N" popups
//   (crystal pick-up, wave bonus, refund), the build bar while it is open (types: name, cost, own limit; greyed with the
//   reason when out of points / at the limit; the selected one shows the hologram's deny reason), the work box while the
//   own mech builds / repairs (progress, "moving interrupts"), the last refusal or why the work ended (short line), the
//   context prompt at an aimed structure (repair / hold to demolish + its hold progress). The build side's state comes
//   from BuildControl (attachBuild, view/BuildPreview.js); key labels from setBuildKeys (Arena, '' = touch).
// [C78] upgrades: the build bar's second tab (branches: level / levels open, next price or why locked) in the same slot,
//   its refusal in the build line, "upgrades unlocked" / "upgrades lost" as a banner (attachUpgrades, src/game/UpgradeControl.js).
// [C109] Monster Hunter knock-down (only with world.defense.pin): while the own mech lies under a monster the
//   "KNOCKED DOWN" box (how to get free: melee strike when an arm can, else shoot the jaws / endure; the release bar =
//   the monster's lost share of pin.releaseShare x maxHp) with stop marks lighting up when the torso hits ±pin.twist;
//   an icon over each downed ally (ArenaView.markers[i].pin / pinX / pinY) and a short line when an ally goes down /
//   the own mech or an ally is freed. Look: ARENA_DEFENSE.hunter.view.pin (sim.rules.defense.hunter.view.pin).
// DOM is written only when a shown value changes.

import { angleDiff, yawOf } from '../sim/math.js';
import { WORK, WORK_END } from '../sim/structures.js';   // [C76]
import { TARGET_ACTION, DENY_KEY } from './BuildPreview.js';
import { UPGRADE_DENY_KEY } from '../game/UpgradeControl.js';   // [C78] upgrade refusal -> defense.upgrade.deny.<key>
import { UPGRADE_DENY } from '../sim/upgrades.js';              // [C134] the full repair item: NOTHING
import { EV } from '../sim/events.js';
import { pinProgress, MONSTER_STATE } from '../sim/monsters.js';   // [C109] release bar on the host (a client reads mech.pinShare); [C134] EMERGE
import { SIG } from '../sim/monsterSig.js';         // [C112] the import-free part
import { getRenderSettings } from '../core/Graphics.js';   // [C113] reduceFlashes (proposed setting)
import { WEAPON_KIND } from '../sim/world.js';      // [C109] a melee arm: the "throw it off" hint
import { twistLimit } from '../sim/mech.js';         // [C109] torso stop marks at the simulation's limit
import { LOCK } from '../sim/lock.js';
import { DEFENSE_PHASE, respawnLeft, respawnWaitsForBreak, readyCounts, huntTier, huntKilled } from '../sim/defense.js';   // [C78] waits for the break, [C79] ready, [C105] tier, [C134] killed monsters (the wave's type is no longer shown)
import { PHASE } from '../sim/ArenaSim.js';
import { el } from './dom.js';
import { openPortalMask, newlyOpened } from './portalState.js';
import { inServiceZone, needsRepair } from '../sim/service.js';   // [C60] pure reads of the service rule
import { glassTapeBox } from './cockpit/hudFit.js';   // [C79 QA] the drawn heading tape's box (drawing units)

const RAD_TO_DEG = 180 / Math.PI;
const MARKER_STEP_PX = 2;
const LOCK_CLASS = ['smc-lock-search', 'smc-lock-on'];
const DOWN_CLASS = 'smc-def-down';   // HUD root while the own mech waits for the respawn
// [C76 QA] hudFit.js boxes the build slot / refusal line keep clear of (HudDefense.fitBuild)
const SLOT_SIDE_BOXES = Object.freeze(['glassL', 'glassR', 'ringL', 'ringR', 'earL', 'earR', 'armL', 'armR']);
const SLOT_BOTTOM_BOXES = Object.freeze(['glassL', 'glassR', 'ringL', 'ringR', 'centerBtn']);
const DENY_ABOVE_BOXES = Object.freeze(['tape', 'centre', 'def']);
const PROMPT_KINDS = 8;             // [C76] prompt values 0..7 (TARGET_ACTION + 4 far) - part of the prompt's change key
const PROMPT_REFUND_SPAN = 65536;    // [C76] refunds below this fit under the prompt / target part of the key
const RESPAWN_WAITS_BREAK = -2;   // [C78] v.respawn: the wreck waits for the end of the wave (no countdown)
// [C113] ranged signatures' cockpit (updateRanged)
const OPACITY_STEPS = 50;            // blinding / ink opacity in this many steps (a DOM write only on a change)
const INK_GOLDEN = 2.399963;         // ink blobs: golden angle (rad) round the glass centre ...
const INK_SPREAD = 0.32;             // ... out to this share of the screen ...
const INK_HALF_W = 17, INK_HALF_H = 13;   // ... a blob's half size in % (arenaStyles .smc-def-ink i: 34 x 26 vmin, about)
const clamp01 = (v) => (v > 0 ? (v < 1 ? v : 1) : 0);
// [C78 QA] cost-line keys of an upgrade item besides a price (prices are >= 0)
const UPG_COST_NONE = -1, UPG_COST_MAX = -2, UPG_COST_FIRST = -3, UPG_COST_BOSS = -4;
const UPG_COST_NOTHING = -5;   // [C134] the full repair: nothing to repair now
const _tape = { half: 0, y0: 0, y1: 0 };   // [C79 QA] glassTapeBox result (fitBuild)
const _slotAcc = { y0: 0, y1: 0, limit: 0 };   // [v48 QA fix] rows of the shown slot boxes (updateBuild -> placeSlot)
const partRoom = (p) => Math.max(0, p.b - p.t);   // [C79 QA] height of a part of the top band (placeTop)
const BUILD_KEY_NAMES =Object.freeze(['menu', 'rotate', 'repair', 'demolish']);   // [C76] setBuildKeys fields
// [C76] why the own work ended -> i18n defense.build.end.<key> (done / the player's own cancel: no line)
const WORK_END_KEY = Object.freeze({
  [WORK_END.MOVE]: 'move', [WORK_END.LOST]: 'lost', [WORK_END.NO_POINTS]: 'noPoints', [WORK_END.RANGE]: 'range',
  [WORK_END.SERVICE]: 'service',
});

export class HudDefense {
  /**
   * @param {HTMLElement} root   HUD root
   * @param {HTMLElement} cross  crosshair container
   * @param {(key: string, params?: object) => string} t
   * @param {object} sim         ArenaSim (sim.defense present)
   * @param {object} hud         ARENA_HUD (percent, marker sizes)
   * @param {object} cfg         DEFENSE_HUD
   */
  constructor(root, cross, t, sim, hud, cfg) {
    this.root = root;
    this.t = t;
    this.sim = sim;
    this.hud = hud;
    this.cfg = cfg;
    const panel = el('div', 'smc-panel smc-def', root);
    this.waveEl = el('div', 'smc-def-wave', panel, '');
    this.statusEl = el('div', 'smc-def-status', panel, '');
    const coreRow = el('div', 'smc-row', panel);
    el('span', 'smc-label', coreRow, t('defense.core'));
    this.coreText = el('span', '', coreRow, '');
    const coreBar = el('div', 'smc-bar smc-def-core', panel);
    this.coreFill = el('div', 'smc-fill', coreBar);
    // [C105] Monster Hunter: no building (row / bar hidden); "Wave N - monster", the wave monster's HP in the boss bar,
    // the own points row (createBuild's, without build types) for the upgrades
    this.hunter = !!sim.world.defense.hunter;
    if (this.hunter) { coreRow.style.display = 'none'; coreBar.style.display = 'none'; }
    this.bossBox = el('div', 'smc-def-boss', panel);
    this.bossName = el('div', 'smc-label', this.bossBox, '');
    const bossBar = el('div', 'smc-bar', this.bossBox);
    this.bossFill = el('div', 'smc-fill', bossBar);
    this.panel = panel;

    this.banner = el('div', 'smc-def-banner', root);
    this.bannerMain = el('div', '', this.banner, '');
    this.bannerSub = el('div', 'smc-def-banner-sub', this.banner, '');
    this.warn = el('div', 'smc-def-warn', root, t('defense.coreHit'));
    this.respawnEl = el('div', 'smc-def-respawn', root, '');
    this.blocked = el('div', 'smc-def-blocked', cross, t('defense.blocked'));
    this.blockArc = el('div', 'smc-hitdir smc-def-blockdir', cross);
    this.lockBox = el('div', 'smc-marker smc-def-mmark', root);
    // [C60] service: prompt in the zone, the SERVICE box while servicing, "arm broken" line (inline styles: the arena
    // stylesheet is not part of the block; DEFENSE_HUD.service holds the look)
    this.serviceKey = '';
    this.servicePrompt = false;   // the prompt is shown (in the zone, something to repair, not servicing)
    this.serviceButton = false;   // prompt or servicing: Arena feeds TouchSource.setServiceButton from it
    this.svcPromptEl = el('div', 'smc-def-svc-prompt', root, '');
    this.svcBox = el('div', 'smc-def-svc', root);
    this.svcTitle = el('div', 'smc-def-svc-title', this.svcBox, t('hud.servicing'));
    const svcBar = el('div', 'smc-bar smc-def-svc-bar', this.svcBox);
    this.svcFill = el('div', 'smc-fill', svcBar);
    this.svcText = el('div', 'smc-def-svc-text', this.svcBox, '');
    this.svcHint = el('div', 'smc-def-svc-hint', this.svcBox, '');
    this.armBrokenEl = el('div', 'smc-def-armbroken', root, t('hud.armBroken'));
    this.styleService(cfg.service);
    this.createFirst(cfg.first);   // [C79] first countdown + 'ready'

    this.bossNames = sim.world.defense.types.map((ty) => t(`monster.${ty.id}`));
    this.portalMsg = t('defense.portalOpened');
    this.buildUi = null;   // [C76] built only when the simulation builds
    this.buildCtl = null;
    this.upgCtl = null;   // [C78] attachUpgrades
    this.upgUi = null;
    this.buildKeys ={ menu: '', rotate: '', repair: '', demolish: '' };
    // [C76 QA] slot of the build boxes from the HUD fit (fitBuild); slotDirty = place the shown boxes again this frame
    this.slot = { fitted: false, top: 0, band: 0, width: 0, t: 1, denyTop: 0, denyBottom: 0, altTop: -1, altBand: 0, altWidth: 0 };
    this.slotDirty = false;
    // [v48 QA fix] the shown slot boxes' rows (CSS px of the HUD root, after placeSlot) for Hud.placeAux: the torso / legs
    // slot rows (.smc-aux) move under them or hide; seq changes on every change (on show / hide / re-place only)
    this.slotUsed = { on: false, y0: 0, y1: 0, limit: 0, seq: 0 };
    // [C79 QA] top band (placeTop): the last fit, a re-place pending, the take-control hint shown, the panel's height
    this.fitArgs = { f: null, w: 0, h: 0, hs: 1 };
    this.topDirty = false;
    this.aimHint = root.querySelector('.smc-hint:not(.smc-spectate)');   // Hud's (created before this panel)
    this.hintOn = false;
    this.panelH = -1;
    this.bands = [{ t: 0, b: 0 }, { t: 0, b: 0 }];   // placeTop: parts of the band above / below the hint
    // [C76 QA C77 B1] touch: the open build bar's type icon row (CSS px, setTouchBarBand) splits the band like the hint
    this.barBand = { on: false, y0: 0, y1: 0 };
    this.panelBottom = 0;   // [C76 QA C77 B2] the real Defense panel's bottom at the last fit (CSS px, 0 = not shown)
    this.glass = null;     // the glass HUD of the last fit (its real heading tape), null = DOM HUD (level full)
    this.glassDy = 0;      // its tape shift used by that fit (a change -> fitBuild again)
    this.panelRo = typeof ResizeObserver === 'function'
      ? new ResizeObserver((entries) => this.panelResized(entries[entries.length - 1].contentRect.height)) : null;
    this.panelRo?.observe(panel);
    this.barCompact = false;   // setBarCompact (placeSlot of the bar)
    // [C105] Monster Hunter: the points row and the upgrade tab's slot (no build types)
    if (((sim.structures && sim.world.defense.build) || (this.hunter && sim.upgrades)) && cfg.build) this.createBuild(panel, cfg.build);
    this.pinUi = this.hunter && sim.world.defense.pin ? this.createPin(root) : null;   // [C109]
    // [C112] signature warnings (a type with a signature in the data, on or off: the dev switch may turn it on)
    this.sigUi = this.hunter && sim.world.defense.types.some((tp) => !!tp.sig) ? this.createSig(root) : null;
    // [C113] ranged signatures' cockpit (a type with rangedSignature data, on or off: the dev switch may turn it on)
    this.rangedUi = this.hunter && sim.rules.defense?.hunter?.view?.ranged && sim.world.defense.types.some((tp) => !!tp.rsig)
      ? this.createRanged(root) : null;
    this.reset();
  }

  // ------------------------------------------------------------------------------------------------ [C113] ranged signatures
  createRanged(root) {
    const look = this.sim.rules.defense.hunter.view.ranged;
    const ui = { look, blindOp: -1, inkOp: -1, inkN: -1, slow: null, lock: null };
    // the white blinding and the ink lie under the HUD's text (first children: drawn first)
    ui.blind = el('div', 'smc-def-blind', null, null);
    ui.ink = el('div', 'smc-def-ink', null, null);
    root.insertBefore(ui.ink, root.firstChild);
    root.insertBefore(ui.blind, root.firstChild);
    ui.spots = [];
    const n = Math.max(0, look.inkSpots | 0);
    for (let i = 0; i < n; i++) {   // a fixed pattern over the glass (golden angle round the centre)
      const s = el('i', null, ui.ink, null);
      const a = i * INK_GOLDEN, r = INK_SPREAD * Math.sqrt((i + 0.5) / Math.max(1, n));
      s.style.left = `${(50 + Math.cos(a) * r * 100 - INK_HALF_W).toFixed(1)}%`;
      s.style.top = `${(50 + Math.sin(a) * r * 100 - INK_HALF_H).toFixed(1)}%`;
      ui.spots.push(s);
    }
    ui.row = el('div', 'smc-def-rstat', root, null);
    ui.slowEl = el('span', 'smc-slow', ui.row, this.t('hunter.ranged.slow'));
    ui.lockEl = el('span', 'smc-lock', ui.row, this.t('hunter.ranged.shieldLock'));
    return ui;
  }

  resetRanged() {
    const ui = this.rangedUi;
    if (!ui) return;
    ui.blindOp = -1; ui.inkOp = -1; ui.inkN = -1; ui.slow = null; ui.lock = null;
    this.updateRanged(0, true);
  }

  /**
   * [C113] The own mech's statuses (simulation fields; a client's own mech: the predictor): white blinding fading with
   * mech.blind (x blindReducedShare with the 'reduce flashes' graphics setting), ink blobs (fewer and fainter as mech.ink
   * fades), the "slowed" / "shield locked" icons. Touches the DOM only when a value changes.
   */
  updateRanged(dt, off = false) {
    const ui = this.rangedUi;
    if (!ui) return;
    const p = this.sim.player;
    const live = !off && p.alive && this.sim.phase === PHASE.PLAYING;
    const L = ui.look;
    const reduce = getRenderSettings().reduceFlashes === true;   // proposed setting (note C113): absent = false
    const blind = live ? clamp01(p.blind) * L.blindMaxOpacity * (reduce ? L.blindReducedShare : 1) : 0;
    const bo = Math.round(blind * OPACITY_STEPS) / OPACITY_STEPS;
    if (bo !== ui.blindOp) { ui.blindOp = bo; ui.blind.style.opacity = String(bo); }
    const ink = live ? clamp01(p.ink) : 0;
    const io = Math.round(ink * L.inkMaxOpacity * OPACITY_STEPS) / OPACITY_STEPS;
    if (io !== ui.inkOp) { ui.inkOp = io; ui.ink.style.opacity = String(io); }
    const nIn = Math.ceil(ink * ui.spots.length);
    if (nIn !== ui.inkN) {
      ui.inkN = nIn;
      for (let i = 0; i < ui.spots.length; i++) ui.spots[i].style.display = i < nIn ? '' : 'none';
    }
    const slow = live && p.slowT > 0, lock = live && p.lockT > 0;
    if (slow !== ui.slow) { ui.slow = slow; ui.slowEl.style.display = slow ? '' : 'none'; }
    if (lock !== ui.lock) { ui.lock = lock; ui.lockEl.style.display = lock ? '' : 'none'; }
  }

  disposeRanged() {
    const ui = this.rangedUi;
    if (!ui) return;
    ui.blind.remove(); ui.ink.remove(); ui.row.remove();
    this.rangedUi = null;
  }

  // ------------------------------------------------------------------------------------------------ [C112] signatures
  createSig(root) {
    const ui = { look: this.sim.rules.defense?.hunter?.view?.sig ?? null, time: 0, kind: -1, lit: null };
    ui.box = el('div', 'smc-def-sig', root, '');
    ui.under = this.t('hunter.sig.under');
    ui.tentacles = this.t('hunter.sig.tentacles');
    return ui;
  }

  resetSig() {
    const ui = this.sigUi;
    if (!ui) return;
    ui.kind = -1; ui.lit = null; ui.time = 0;
    ui.box.style.display = 'none';
  }

  /**
   * [C112] The warning over the sight: "Under you!" while a burrower digs after the own mech / the own mech stands in a
   * burst's or a surfacing's warn circle; "Tentacles!" while a pull aims / flies at it or drags it. Blinks at hudBlinkHz.
   */
  updateSig(dt) {
    const ui = this.sigUi;
    if (!ui) return;
    const sim = this.sim;
    const p = sim.player;
    const me = sim.playerIndex;
    let kind = 0;   // 0 none, 1 under, 2 tentacles
    if (p.alive && sim.phase === PHASE.PLAYING) {
      if (p.pulledBy >= 0) kind = 2;
      const list = sim.monsters.list;
      const types = sim.world.defense.types;
      const mechR = sim.rules.mech.radius;
      for (let i = 0; i < list.length && kind === 0; i++) {
        const m = list[i];
        if (!m.alive || !(m.sig > 0)) continue;
        const s = m.sig;
        if ((s === SIG.PULL_AIM || s === SIG.PULL_SHOT) && m.sigTarget === me) kind = 2;
        else if (s === SIG.BURROW_UNDER && m.sigTarget === me) kind = 1;
        else if (s === SIG.BURROW_WARN || s === SIG.DIVE_WARN) {
          const g = types[m.type]?.sig;
          const r = (s === SIG.BURROW_WARN && g ? g.atk.radius * (m.scale ?? 1) : m.radius) + mechR;
          const dx = p.x - m.x, dz = p.z - m.z;
          if (dx * dx + dz * dz <= r * r) kind = 1;
        }
      }
    }
    if (kind !== ui.kind) {
      ui.kind = kind;
      ui.time = 0;
      if (kind > 0) ui.box.textContent = kind === 1 ? ui.under : ui.tentacles;
    }
    ui.time += dt;
    const hz = ui.look?.hudBlinkHz ?? 0;
    const lit = kind > 0 && (!(hz > 0) || ((ui.time * hz * 2) | 0) % 2 === 0);
    if (lit !== ui.lit) { ui.lit = lit; ui.box.style.display = lit ? '' : 'none'; }
  }

  disposeSig() {
    if (!this.sigUi) return;
    this.sigUi.box.remove();
    this.sigUi = null;
  }

  // ------------------------------------------------------------------------------------------------ [C109] knock-down
  createPin(root) {
    const t = this.t;
    const ui = { look: this.sim.rules.defense?.hunter?.view?.pin ?? null };
    ui.box = el('div', 'smc-def-pin', root);
    const head = el('div', 'smc-def-pin-head', ui.box);
    ui.stopL = el('span', 'smc-def-pin-stop', head, '◀');
    el('span', 'smc-def-pin-title', head, t('hunter.pin.title'));
    ui.stopR = el('span', 'smc-def-pin-stop', head, '▶');
    ui.hint = el('div', 'smc-def-pin-hint', ui.box, '');
    const bar = el('div', 'smc-bar smc-def-pin-bar', ui.box);
    ui.fill = el('div', 'smc-fill', bar);
    ui.line = el('div', 'smc-def-pin-line', root, '');
    ui.icons = this.sim.mechs.map(() => el('div', 'smc-def-pin-icon', root, t('hunter.pin.icon')));
    ui.hintMelee = t('hunter.pin.hintMelee');
    ui.hintShoot = t('hunter.pin.hintShoot');
    return ui;
  }

  resetPin() {
    const ui = this.pinUi;
    if (!ui) return;
    ui.on = null; ui.melee = null; ui.fillStep = -1; ui.stopLOn = null; ui.stopROn = null;
    ui.stopL.classList.remove('smc-on'); ui.stopR.classList.remove('smc-on');
    ui.stopTimerL = 0; ui.stopTimerR = 0; ui.lineTimer = 0;
    ui.box.style.display = 'none';
    ui.line.style.display = 'none';
    ui.iconOn = ui.icons.map((e) => { e.style.display = 'none'; return false; });
    ui.iconX = ui.icons.map(() => 1e9);
    ui.iconY = ui.icons.map(() => 1e9);
  }

  /** [C109] Short line under the banner (an ally knocked down / freed) for the look's allyLineSeconds */
  showPinLine(text) {
    const ui = this.pinUi;
    ui.line.textContent = text;
    ui.line.style.display = '';
    ui.lineTimer = ui.look?.allyLineSeconds ?? 0;
  }

  onPinEvent(e) {
    const ui = this.pinUi;
    if (!ui) return;
    const sim = this.sim;
    const me = sim.playerIndex;
    const m = sim.mechs[e.a];
    if (!m || m.team !== sim.player.team) return;
    if (e.type === EV.MECH_PINNED) {
      if (e.a !== me) this.showPinLine(this.t('hunter.pin.allyDown'));
    } else if (e.type === EV.MECH_RELEASED) {
      if (e.a === me && e.d >= 0 && e.d !== me) this.showPinLine(this.t('hunter.pin.freedBy'));
      else if (e.a !== me && e.d === me) this.showPinLine(this.t('hunter.pin.youFreed'));
    }
  }

  /** [C109] Own knock-down box, the torso stop marks, the ally icons and the line timer (DOM only on change) */
  updatePin(dt, torsoYaw, markers) {
    const ui = this.pinUi;
    if (!ui) return;
    const sim = this.sim;
    const p = sim.player;
    const on = p.alive && p.downed > 0 && sim.phase === PHASE.PLAYING;
    if (on !== ui.on) { ui.on = on; ui.box.style.display = on ? '' : 'none'; }
    if (on) {
      let melee = false;   // a living melee arm: the throw-off is in the player's hands
      for (let i = 0; i < p.arms.length; i++) if (p.arms[i].alive && p.arms[i].weapon.kind === WEAPON_KIND.melee) melee = true;
      if (melee !== ui.melee) { ui.melee = melee; ui.hint.textContent = melee ? ui.hintMelee : ui.hintShoot; }
      const mon = p.pinnedBy >= 0 ? sim.monsters.list[p.pinnedBy] : null;
      const share = p.pinShare !== undefined ? p.pinShare : (mon ? pinProgress(sim, mon) : 0);
      const steps = ui.look?.progressSteps ?? this.hud.percent;
      const f = Math.round(share * steps);
      if (f !== ui.fillStep) { ui.fillStep = f; ui.fill.style.transform = `scaleX(${f / steps})`; }
      // the aim ran into the ±twist stop: that side's mark lights up for stopFlashSeconds
      const rel = angleDiff(p.legYaw, torsoYaw);
      const hold = ui.look?.stopFlashSeconds ?? 0;
      const lim = twistLimit(sim, p) * (ui.look?.stopAtShare ?? 1);   // the same limit as the simulation / PlayerController
      if (rel >= lim) ui.stopTimerL = hold;   // + = turned left (angleDiff: counter-clockwise)
      if (rel <= -lim) ui.stopTimerR = hold;
    }
    ui.stopTimerL = Math.max(0, ui.stopTimerL - dt);
    ui.stopTimerR = Math.max(0, ui.stopTimerR - dt);
    const sl = on && ui.stopTimerL > 0, sr = on && ui.stopTimerR > 0;
    if (sl !== ui.stopLOn) { ui.stopLOn = sl; ui.stopL.classList.toggle('smc-on', sl); }
    if (sr !== ui.stopROn) { ui.stopROn = sr; ui.stopR.classList.toggle('smc-on', sr); }
    if (ui.lineTimer > 0) {
      ui.lineTimer -= dt;
      if (ui.lineTimer <= 0) ui.line.style.display = 'none';
    }
    for (let i = 0; i < ui.icons.length; i++) {
      const mk = markers ? markers[i] : null;
      const show = !!mk && mk.pin === true;
      if (show !== ui.iconOn[i]) { ui.iconOn[i] = show; ui.icons[i].style.display = show ? '' : 'none'; }
      if (!show) continue;
      const x = Math.round(mk.pinX), y = Math.round(mk.pinY);
      if (x !== ui.iconX[i] || y !== ui.iconY[i]) {
        ui.iconX[i] = x; ui.iconY[i] = y;
        ui.icons[i].style.transform = `translate(${x}px, ${y}px) translate(-50%, -100%)`;
      }
    }
  }

  disposePin() {
    const ui = this.pinUi;
    if (!ui) return;
    ui.box.remove();
    ui.line.remove();
    for (const e of ui.icons) e.remove();
    this.pinUi = null;
  }

  // ------------------------------------------------------------------------------------------------ [C76] building

  /** DOM of the building HUD (inline styles: DEFENSE_HUD.build) */
  createBuild(panel, bc) {
    const t = this.t;
    const build = this.sim.world.defense.build;
    const ui = {};
    const pointsRow = el('div', 'smc-row', panel);
    el('span', 'smc-label', pointsRow, t('defense.points'));
    ui.points = el('span', '', pointsRow, '');
    ui.points.style.color = bc.pointsColor;
    const text = (e, top, size = bc.fontPx) => {
      const s = e.style;
      s.position = 'absolute'; s.left = '50%'; s.top = `${top * 100}%`; s.transform = 'translateX(-50%)';
      s.transformOrigin = 'top center';   // fitBuild scales the slot boxes from their top edge
      s.pointerEvents = 'none'; s.textAlign = 'center'; s.display = 'none'; s.whiteSpace = 'nowrap';
      s.fontSize = `${size}px`; s.color = bc.textColor; s.textShadow = bc.textShadow;
    };
    const boxed = (e) => {
      e.style.padding = bc.padding; e.style.borderRadius = `${bc.radiusPx}px`; e.style.background = bc.background;
    };
    // "+N" popups (a small pool, rising and fading)
    ui.pops = [];
    for (let i = 0; i < bc.popsMax; i++) {
      const p = el('div', 'smc-def-pop', this.root, '');
      text(p, bc.popTop, bc.fontPx + 2);
      p.style.color = bc.popColor;
      p.style.fontWeight = 'bold';
      ui.pops.push({ e: p, timer: 0, px: -1, op: -1 });
    }
    ui.popNext = 0;
    // the build bar: title + one item per type
    ui.bar = el('div', 'smc-def-buildbar', this.root);
    text(ui.bar, bc.barTop);
    boxed(ui.bar);
    ui.barTitle = el('div', '', ui.bar, t('defense.build.title'));
    ui.barTitle.style.fontSize = `${bc.smallFontPx}px`;
    const row = el('div', '', ui.bar);
    row.style.display = 'flex'; row.style.gap = `${bc.gapPx}px`; row.style.justifyContent = 'center';
    ui.items = (build?.types ?? []).map((T, i) => {   // [C105] Monster Hunter: no build (no items, the bar never opens)
      const item = el('div', '', row);
      const s = item.style;
      s.width = `${bc.itemWidthPx}px`; s.padding = '2px 4px'; s.borderRadius = `${bc.radiusPx}px`;
      s.border = bc.idleBorder; s.whiteSpace = 'normal';
      const name = el('div', '', item, `${i + 1} · ${t(`defense.build.type.${T.id}`)}`);
      name.style.fontWeight = 'bold';
      const cost = el('div', '', item, '');
      cost.style.fontSize = `${bc.smallFontPx}px`;
      const why = el('div', '', item, '');
      why.style.fontSize = `${bc.smallFontPx}px`;
      why.style.color = bc.denyColor;
      return { item, cost, why, shownCost: -1, shownWhy: null, shownSel: null, shownOff: null };
    });
    ui.barHint = el('div', '', ui.bar, '');
    ui.barHint.style.fontSize = `${bc.smallFontPx}px`;
    ui.barHint.style.opacity = '0.75';
    // work box (build / repair progress)
    ui.work = el('div', 'smc-def-work', this.root);
    text(ui.work, bc.workTop);
    boxed(ui.work);
    ui.work.style.minWidth = `${bc.workWidthPx}px`;
    ui.workTitle = el('div', '', ui.work, '');
    const wbar = el('div', 'smc-bar', ui.work);
    ui.workFill = el('div', 'smc-fill', wbar);
    ui.workFill.style.transformOrigin = 'left center';
    ui.workHint = el('div', '', ui.work, t('defense.build.moveCancels'));
    ui.workHint.style.fontSize = `${bc.smallFontPx}px`;
    ui.workHint.style.opacity = '0.75';
    // refusal / end of work line
    ui.deny = el('div', 'smc-def-deny', this.root, '');
    text(ui.deny, bc.denyTop);
    boxed(ui.deny);
    ui.deny.style.color = bc.denyColor;
    // context prompt at an aimed structure (+ the demolish hold bar)
    ui.prompt = el('div', 'smc-def-bprompt', this.root);
    text(ui.prompt, bc.promptTop);
    boxed(ui.prompt);
    ui.promptText = el('div', '', ui.prompt, '');
    const hbar = el('div', 'smc-bar', ui.prompt);
    ui.holdFill = el('div', 'smc-fill', hbar);
    ui.holdFill.style.background = bc.holdColor;
    ui.holdFill.style.transformOrigin = 'left center';
    ui.holdBar = hbar;
    this.buildUi = ui;
    this.buildCfg = bc;
  }

  /** [C76] The player's build side (BuildControl of ArenaView; null = none). Called by the arena once. */
  attachBuild(ctl) {
    this.buildCtl = ctl ?? null;
    this.denySeq = this.buildCtl ? this.buildCtl.denySeq : 0;   // no old refusal shown
  }

  /**
   * [C78] The player's upgrade side (src/game/UpgradeControl.js; null = none). Called by the arena once, after
   * attachBuild. The upgrade tab: title, one item per branch (name, level / levels open, next price or why it is
   * locked), a key / touch hint; it takes the build bar's slot under the crosshair group (fitBuild / placeSlot).
   */
  attachUpgrades(ctl) {
    this.upgCtl = ctl ?? null;
    if (!this.upgCtl || !this.buildUi || this.upgUi) return;
    const t = this.t;
    const bc = this.buildCfg;
    const ui = {};
    ui.bar = el('div', 'smc-def-upgbar', this.root);
    const s = ui.bar.style;
    s.position = 'absolute'; s.left = '50%'; s.top = `${bc.barTop * 100}%`; s.transform = 'translateX(-50%)';
    s.transformOrigin = 'top center'; s.pointerEvents = 'none'; s.textAlign = 'center'; s.display = 'none';
    s.whiteSpace = 'nowrap'; s.fontSize = `${bc.fontPx}px`; s.color = bc.textColor; s.textShadow = bc.textShadow;
    s.padding = bc.padding; s.borderRadius = `${bc.radiusPx}px`; s.background = bc.background;
    const title = el('div', '', ui.bar, t('defense.upgrade.title'));
    title.style.fontSize = `${bc.smallFontPx}px`;
    ui.title = title;
    const row = el('div', '', ui.bar);
    row.style.display = 'flex'; row.style.gap = `${bc.gapPx}px`; row.style.justifyContent = 'center';
    // [C134] Monster Hunter: the full repair is one more item after the branches (UpgradeControl.repairIndex)
    const labels = this.upgCtl.branches.map((B) => t(`defense.upgrade.branch.${B.id}`));
    if (this.upgCtl.repairIndex >= 0) labels.push(t('hunter.repair.name'));
    ui.items = labels.map((label, i) => {
      const item = el('div', '', row);
      const st = item.style;
      st.width = `${bc.itemWidthPx}px`; st.padding = '2px 4px'; st.borderRadius = `${bc.radiusPx}px`;
      st.border = bc.idleBorder; st.whiteSpace = 'normal';
      const base = `${i + 1} · ${label}`;
      const name = el('div', '', item, base);
      name.style.fontWeight = 'bold';
      const level = el('div', '', item, '');
      level.style.fontSize = `${bc.smallFontPx}px`;
      const cost = el('div', '', item, '');
      cost.style.fontSize = `${bc.smallFontPx}px`;
      // shownCost: number key of the cost line (price, or UPG_COST_* why locked) - the text is formatted on change only
      return { item, name, base, level, cost, shownLevel: -1, shownOpen: -1, shownCost: UPG_COST_NONE, shownSel: null,
        shownOff: null };
    });
    this.upgCompact = false;
    ui.hint = el('div', '', ui.bar, '');
    ui.hint.style.fontSize = `${bc.smallFontPx}px`;
    ui.hint.style.opacity = '0.75';
    this.upgUi = ui;
    this.upgDenySeq = this.upgCtl.denySeq;
    this.upgNoticeSeq = this.upgCtl.notice.seq;
  }

  /** [C78] Upgrade tab of this frame (inside updateBuild); returns whether it is shown */
  updateUpgrades() {
    const ui = this.upgUi;
    const ctl = this.upgCtl;
    if (!ui || !ctl) return false;
    const t = this.t;
    const v = this.v;
    const bc = this.buildCfg;
    const open = ctl.open && this.sim.phase === PHASE.PLAYING;
    if (open !== v.uOpen) {
      v.uOpen = open; ui.bar.style.display = open ? 'block' : 'none'; v.uHint = null;
      this.slotDirty = true;
    }
    if (open) {
      const unlocked = ctl.unlocked;
      const max = ctl.maxLevel;
      for (let i = 0; i < ui.items.length; i++) {
        const it = ui.items[i];
        if (ctl.isRepair(i)) { this.updateRepairItem(it, i); continue; }   // [C134]
        const lv = ctl.levelOf(i);
        const cap = Math.min(unlocked, max);
        if (lv !== it.shownLevel || cap !== it.shownOpen) {
          it.shownLevel = lv; it.shownOpen = cap;
          it.level.textContent = t('defense.upgrade.level', { n: lv, open: cap });
          if (this.upgCompact) this.upgName(it);
        }
        const deny = ctl.denyOf(i);
        // next price, or why the next level cannot be bought (locked until a boss / the maximum): a number key first,
        // the text only when it changed (QA C78 B: no t() per frame)
        const cost = lv >= max ? UPG_COST_MAX : lv >= unlocked ? (unlocked === 0 ? UPG_COST_FIRST : UPG_COST_BOSS) : ctl.costOf(i);
        if (cost !== it.shownCost) {
          it.shownCost = cost;
          it.cost.textContent = cost === UPG_COST_MAX ? t('defense.upgrade.deny.max')
            : cost === UPG_COST_FIRST ? t('defense.upgrade.lockedFirst', { n: this.sim.upgrades.def.firstUnlockWave })
              : cost === UPG_COST_BOSS ? t('defense.upgrade.lockedBoss') : t('defense.build.cost', { n: cost });
          this.slotDirty = true;
        }
        const sel = i === ctl.branch;
        if (sel !== it.shownSel) { it.shownSel = sel; it.item.style.border = sel ? bc.selectedBorder : bc.idleBorder; }
        const off = deny !== 0;
        if (off !== it.shownOff) { it.shownOff = off; it.item.style.opacity = off ? String(bc.disabledOpacity) : '1'; }
      }
      if (v.uHint === null) {
        const k = this.buildKeys;
        v.uHint = 1;
        ui.hint.textContent = k.menu ? t('defense.upgrade.hintKeys', { menu: k.menu }) : t('defense.upgrade.hintTouch');
        this.slotDirty = true;
      }
    }
    // refusal line (the build bar's line) and the unlocked / lost notice (banner)
    if (ctl.denySeq !== this.upgDenySeq) {
      this.upgDenySeq = ctl.denySeq;
      this.showBuildLine(t(`defense.upgrade.deny.${UPGRADE_DENY_KEY[ctl.denyCode] ?? 'generic'}`));
    }
    const n = ctl.notice;
    if (n.seq !== this.upgNoticeSeq) {
      this.upgNoticeSeq = n.seq;
      if (n.key) this.showBanner(t(n.key, n.params), '');
    }
    return open;
  }

  /**
   * [C134] The full repair item of the upgrade tab (Monster Hunter): "everything to max" instead of a level, its fixed price
   * or "nothing to repair"; selection border and dimming as the branches. DOM only on change.
   */
  updateRepairItem(it, i) {
    const ctl = this.upgCtl;
    const bc = this.buildCfg;
    const t = this.t;
    if (it.shownLevel !== 0) {
      it.shownLevel = 0; it.shownOpen = 0; it.repair = true;
      it.level.textContent = t('hunter.repair.level');
      if (this.upgCompact) this.upgName(it);
    }
    const deny = ctl.denyOf(i);
    const cost = deny === UPGRADE_DENY.NOTHING ? UPG_COST_NOTHING : ctl.costOf(i);
    if (cost !== it.shownCost) {
      it.shownCost = cost;
      it.cost.textContent = cost === UPG_COST_NOTHING ? t('defense.upgrade.deny.nothing') : t('defense.build.cost', { n: cost });
      this.slotDirty = true;
    }
    const sel = i === ctl.branch;
    if (sel !== it.shownSel) { it.shownSel = sel; it.item.style.border = sel ? bc.selectedBorder : bc.idleBorder; }
    const off = deny !== 0;
    if (off !== it.shownOff) { it.shownOff = off; it.item.style.opacity = off ? String(bc.disabledOpacity) : '1'; }
  }

  /** [C76] Key labels for the build hints ({ menu, rotate, repair, demolish }; '' = touch / unbound) */
  setBuildKeys(keys) {
    const k = this.buildKeys;
    let changed = false;
    for (const name of BUILD_KEY_NAMES) {
      const v = typeof keys?.[name] === 'string' ? keys[name] : '';
      if (v !== k[name]) { k[name] = v; changed = true; }
    }
    if (changed && this.v) { this.v.bHint = null; this.v.bPrompt = null; this.v.uHint = null; }   // [C78] uHint
  }

  /**
   * [C76 QA] Places the build boxes by the HUD fit (Hud.refit -> Arena hud.onRefit; hudFit.js boxes, CSS px), so they
   * cover neither the heading tape nor the arm readouts at any view / HUD level / HUD size:
   * - slot under the crosshair group (bar, work box, prompt - never two at once): from cross.y1 + gap down to the glass
   *   arm readouts (levels light / clear) or the view's bottom edge (level full: the DOM arm boxes are in the cross box);
   *   each box is scaled to fit that band and the view width (placeSlot), not below DEFENSE_HUD.build.minScale;
   * - refusal line: just above the crosshair group (cross.y0 - gap), between it and the tape.
   * Before the first fit the boxes keep their DEFENSE_HUD.build tops (shares of the HUD height).
   * @param {object} f  hudFit createHudFit() result (boxes, t)
   * @param {number} w  view width, CSS px
   * @param {number} h  view height, CSS px
   * @param {number} [hs]  [C78 QA] HUD size (settings hudScale, Hud.fitIn.hudScale; the glass tape is drawn at it)
   */
  fitBuild(f, w, h, hs = 1, glass = undefined) {
    const ui = this.buildUi;
    if (!f?.boxes || (!ui && !this.firstUi)) return;
    // [C79 QA] the last fit: the Defense panel's ResizeObserver / the glass tape's shift place the top band again with it
    if (glass !== undefined) this.glass = glass;   // (a re-place passes none: the last one stays)
    this.fitArgs.f = f; this.fitArgs.w = w; this.fitArgs.h = h; this.fitArgs.hs = hs;
    const F = this.hud.fit;
    const B = f.boxes;
    const S = this.slot;
    const cx = w / 2;
    S.top = B.cross.y1 + F.gapPx;
    let bottom = h - F.edgePx;
    if (B.armL.on) bottom = Math.min(bottom, B.armL.y0);
    if (B.armR.on) bottom = Math.min(bottom, B.armR.y0);
    // QA C76 (re-check 2): side boxes in the slot's height band (glass sides with speedometer / armour figure, touch
    // control targets, console ears) narrow it to the gap between them; one across the middle ends the band above it
    for (let i = 0; i < SLOT_BOTTOM_BOXES.length; i++) {
      const b = B[SLOT_BOTTOM_BOXES[i]];
      if (b?.on && b.x0 < cx && b.x1 > cx && b.y0 > S.top && b.y0 < bottom) bottom = b.y0;
    }
    let half = cx - F.edgePx;
    for (let i = 0; i < SLOT_SIDE_BOXES.length; i++) {
      const b = B[SLOT_SIDE_BOXES[i]];
      if (!b?.on || b.y1 <= S.top || b.y0 >= bottom) continue;
      if (b.x1 <= cx) half = Math.min(half, cx - b.x1 - F.gapPx);
      else if (b.x0 >= cx) half = Math.min(half, b.x0 - cx - F.gapPx);
    }
    S.band = Math.max(0, bottom - F.gapPx - S.top);
    S.width = Math.max(0, 2 * half);
    S.t = f.t;
    // re-check 3: second slot under the glass sides, above the arm readouts (used when the bar does not fit between
    // the sides even compact at minScale); none when the glass sides are off or reach below the arm readouts
    S.altTop = -1; S.altBand = 0; S.altWidth = 0;
    if (B.glassL.on || B.glassR.on) {
      const top = Math.max(B.glassL.on ? B.glassL.y1 : 0, B.glassR.on ? B.glassR.y1 : 0) + F.gapPx;
      let bot = h - F.edgePx;
      if (B.armL.on) bot = Math.min(bot, B.armL.y0);
      if (B.armR.on) bot = Math.min(bot, B.armR.y0);
      bot -= F.gapPx;
      if (top > S.top && bot > top) {
        let ah = cx - F.edgePx;
        for (let i = 0; i < SLOT_SIDE_BOXES.length; i++) {
          const b = B[SLOT_SIDE_BOXES[i]];
          if (!b?.on || b.y1 <= top || b.y0 >= bot) continue;
          if (b.x1 <= cx) ah = Math.min(ah, cx - b.x1 - F.gapPx);
          else if (b.x0 >= cx) ah = Math.min(ah, b.x0 - cx - F.gapPx);
        }
        S.altTop = top; S.altBand = bot - top; S.altWidth = Math.max(0, 2 * ah);
      }
    }
    // top band (refusal line, [C79] first countdown block): above the crosshair group, below the tape / centre panel /
    // Defense panel over the middle (re-check 2).
    // [C79 QA] hudFit estimates the Defense panel's height (ARENA_HUD.fit.defHeightPx); the real panel (POINTS row of
    // C76, boss bar) may be taller, and GlassHud.measureAvoid moves the tape under the REAL panel: both are pushed down by
    // the difference (measured here, on refit / panel resize only)
    const pr = this.panel.getBoundingClientRect();
    const rootTop = this.root.getBoundingClientRect().top;
    const realBottom = pr.height > 0 ? pr.bottom - rootTop : 0;
    const panelDrop = B.def?.on ? Math.max(0, realBottom - B.def.y1) : 0;
    this.panelBottom = realBottom;   // [C76 QA C77 B2] Arena keeps the touch build buttons under it
    const clearUnits = this.cfg.build?.tapeClearUnits ?? 0;
    let above = F.edgePx;
    const realTape = !!(this.glass?.cfg?.tape && this.glass.k > 0);   // [C79 QA re-check 1] measured below instead
    for (let i = 0; i < DENY_ABOVE_BOXES.length; i++) {
      const id = DENY_ABOVE_BOXES[i];
      if (id === 'tape' && realTape) continue;
      const b = B[id];
      if (!b?.on || !(b.x0 < cx && b.x1 > cx && b.y1 < B.cross.y0)) continue;
      // the tape's legs marker may hang under its fit box (QA 800x360): DEFENSE_HUD.build.tapeClearUnits more (glass units,
      // [C78 QA] x the HUD size hs like the tape itself - hudFit.js draws the tape box at hs around its line)
      const extra = id === 'tape' ? clearUnits * hs * f.k : 0;
      // the tape moves under the real panel wherever the panel is (GlassHud.measureAvoid ignores x), the panel itself too
      const drop = id === 'tape' || id === 'def' ? panelDrop : 0;
      above = Math.max(above, b.y1 + drop + extra + F.gapPx);
    }
    // [C79 QA re-check 1] the glass HUD's REAL heading tape (legs marker included): its current shift under the panel
    // (GlassHud.tapeDy, measured by the glass itself), its HUD size and scale - the same box hudFit.js draws, but where
    // the glass really draws it (on Předpolí's Venus glass the estimate above still ended over the diamond)
    const g = this.glass;
    this.glassDy = g ? g.tapeDy : 0;
    if (realTape) {
      glassTapeBox(g.cfg, _tape);
      const T = g.cfg.tape;
      // the canvas fills the HUD root (top 0); + tapeClearUnits like the estimate (a marker below the box, Earth glass)
      const bottom = (T.y + g.tapeDy + (_tape.y1 - T.y + clearUnits) * g.sc) * g.k;
      above = Math.max(above, bottom + F.gapPx);
    }
    S.denyTop = above;
    S.denyBottom = Math.max(above, B.cross.y0 - F.gapPx);
    S.fitted = true;
    this.placeTop();
    if (ui) this.slotDirty = true;
  }

  /**
   * [C76 QA C77 B1] Touch: the open build bar's type icon row (y0..y1, CSS px of the HUD root) - the first countdown block
   * ('Tap: ready' button) and the refusal line keep out of it (placeTop). Call every frame; a re-place on change only.
   */
  setTouchBarBand(on, y0, y1) {
    const b = this.barBand;
    if (b.on === on && (!on || (b.y0 === y0 && b.y1 === y1))) return;
    b.on = on; b.y0 = y0; b.y1 = y1;
    this.topDirty = true;
  }

  /** [C79 QA] The Defense panel changed its height (boss bar, rows): the band under it again with the last fit */
  panelResized(height) {
    if (height === this.panelH) return;
    this.panelH = height;
    const a = this.fitArgs;
    if (a.f) this.fitBuild(a.f, a.w, a.h, a.hs);
  }

  /**
   * [C79 QA] The top band between the heading tape (its real bottom, legs marker included) / Defense panel and the
   * crosshair group (fitBuild): the first countdown block and the refusal line, never over each other, the tape, the
   * panel or the take-control hint (PC before the pointer lock: it splits the band in a part above and below it).
   * - refusal line: in the lowest part where it fits at its minScale (else the tallest), at the part's bottom;
   * - block: the FULL block ("First wave in 0:38" + ready + build hint) wherever it fits at DEFENSE_HUD.first.fullMinScale
   *   or more (re-check 1, coordinator: the players should see the countdown); else compact (only the 'ready' row; the
   *   panel says the time) at minScale or more; the upper part first, then the lower; fits nowhere -> hidden (the panel
   *   still counts down; with a refusal line it comes back when the line goes). Never overflows its part.
   * Layout reads on change only (topDirty: refit, a box shown / hidden, the block's rows, the hint toggled, the panel
   * resized, the glass tape moved).
   */
  placeTop() {
    this.topDirty = false;
    const S = this.slot;
    if (!S.fitted) return;
    const F = this.hud.fit;
    const fu = this.firstUi;
    const deny = this.buildUi?.deny ?? null;
    const denyOn = !!deny && deny.style.display !== 'none';
    const firstOn = !!fu && fu.on;
    if (!denyOn && !firstOn) return;
    const P = this.bands;   // parts of the band: [0] above the hint (or all of it), [1] below the hint
    P[0].t = S.denyTop; P[0].b = S.denyBottom;
    let np = 1;
    const hint = this.aimHint;
    let h0 = 0, h1 = 0;
    if (this.hintOn && hint) {
      const hr = hint.getBoundingClientRect();
      const rt = this.root.getBoundingClientRect().top;
      if (hr.height > 0) { h0 = hr.top - rt; h1 = hr.bottom - rt; }
    } else if (this.barBand.on) {   // [C76 QA C77 B1] touch: the open bar's type icons (no hint on touch)
      h0 = this.barBand.y0; h1 = this.barBand.y1;
    }
    if (h1 > h0 && h1 > P[0].t && h0 < P[0].b) {
      P[1].t = h1 + F.gapPx; P[1].b = S.denyBottom;
      P[0].b = h0 - F.gapPx;
      np = 2;
    }
    const W = Math.max(1, this.root.clientWidth - 2 * F.edgePx);
    // refusal line
    let di = -1, dh = 0, dsc = 1;
    if (denyOn) {
      const lh = deny.offsetHeight, lw = deny.offsetWidth;   // untransformed size
      const dmin = this.buildCfg.minScale;
      if (lh > 0 && lw > 0) {
        for (let k = np - 1; k >= 0 && di < 0; k--) if (partRoom(P[k]) >= lh * dmin) di = k;
        // fits nowhere: below the hint (at its top, overflowing towards the crosshair group, never into the hint / tape)
        if (di < 0) di = np > 1 ? 1 : 0;
        dsc = Math.max(dmin, Math.min(S.t, partRoom(P[di]) / lh, W / lw));
        dh = lh * dsc;
      }
    }
    // first countdown block: full, then compact; in the upper part first
    let fk = -1, fh = 0;
    if (firstOn) {
      if (fu.box.style.display === 'none') fu.box.style.display = 'flex';   // hidden before: measurable again
      for (let mode = 0; mode < 2 && fk < 0; mode++) {
        const compact = mode === 1;
        if (fu.compact !== compact) this.setFirstCompact(compact);
        const bh = fu.box.offsetHeight, bw = fu.box.offsetWidth;
        if (!(bh > 0) || !(bw > 0)) break;
        const need = compact ? fu.cfg.minScale : fu.cfg.fullMinScale;
        for (let k = 0; k < np && fk < 0; k++) {
          const r = partRoom(P[k]) - (k === di ? dh + F.gapPx : 0);
          const sc = Math.min(S.t, r / bh, W / bw);
          if (sc < need) continue;
          fk = k;
          fh = bh * sc;
          fu.box.style.top = `${P[k].t}px`;
          fu.box.style.transformOrigin = 'top center';
          fu.box.style.transform = `translateX(-50%) scale(${sc})`;
        }
      }
      const disp = fk >= 0 ? 'flex' : 'none';
      if (fu.box.style.display !== disp) fu.box.style.display = disp;
    }
    if (denyOn && dh > 0) {   // at the part's bottom (the crosshair group / the hint), under the block in that part
      const dt = Math.max(P[di].t + (fk === di ? fh + F.gapPx : 0), P[di].b - dh);
      deny.style.top = `${dt}px`;
      deny.style.transformOrigin = 'top center';
      deny.style.transform = `translateX(-50%) scale(${dsc})`;
    }
  }

  /** [C79 QA] Compact first countdown block: only the 'ready' row (+ the count beside it), no time / build lines */
  setFirstCompact(on) {
    const fu = this.firstUi;
    fu.compact = on;
    fu.time.style.display = on ? 'none' : '';
    fu.build.style.display = on || !this.sim.structures ? 'none' : 'block';
    fu.box.style.flexDirection = on ? 'row' : 'column';
  }

  /**
   * [C76 QA] One slot box (shown) at the fitted slot: scaled down to the band / width (layout read: on change only).
   * [v48 QA fix] acc (optional): its rows are added (y0 = min top, y1 = max bottom, limit = bottom of the band it is in)
   */
  placeSlot(e, acc = null) {
    const S = this.slot;
    if (!S.fitted || e.style.display === 'none') return;
    let bh = e.offsetHeight, bw = e.offsetWidth;   // untransformed size
    // a bar that would have to shrink (height or width) goes compact: no title / per-type reasons, narrower items
    // (the refusal line still tells why)
    if (e === this.buildUi.bar) {
      if (this.barCompact) { this.setBarCompact(false); bh = e.offsetHeight; bw = e.offsetWidth; }
      if (bh > 0 && (S.band / bh < S.t || S.width / bw < S.t)) {
        this.setBarCompact(true); bh = e.offsetHeight; bw = e.offsetWidth;
      }
    } else if (this.upgUi && e === this.upgUi.bar) {   // [C78 QA] the upgrade tab the same way (800x360)
      if (this.upgCompact) { this.setUpgCompact(false); bh = e.offsetHeight; bw = e.offsetWidth; }
      if (bh > 0 && (S.band / bh < S.t || S.width / bw < S.t)) {
        this.setUpgCompact(true); bh = e.offsetHeight; bw = e.offsetWidth;
      }
    }
    if (!(bh > 0) || !(bw > 0)) return;
    const min = this.buildCfg.minScale;
    let sc = Math.min(S.t, S.band / bh, S.width / bw);
    let top = S.top;
    let limit = S.top + S.band;
    // does not fit between the glass sides even so: the slot under the sides, above the arm readouts (if it is better)
    if (sc < min && S.altTop >= 0) {
      const alt = Math.min(S.t, S.altBand / bh, S.altWidth / bw);
      if (alt > sc) { sc = alt; top = S.altTop; limit = S.altTop + S.altBand; }
    }
    const scale = Math.max(min, sc);
    e.style.top = `${top}px`;
    e.style.transform = `translateX(-50%) scale(${scale})`;
    if (acc) {
      acc.y0 = Math.min(acc.y0, top);
      acc.y1 = Math.max(acc.y1, top + bh * scale);
      acc.limit = Math.max(acc.limit, limit);
    }
  }

  /** [C76 QA] Compact build bar (small views): no title, no reason row per type */
  setBarCompact(on) {
    const ui = this.buildUi;
    this.barCompact = on;
    ui.barTitle.style.display = on ? 'none' : '';
    const iw = `${on ? this.buildCfg.compactItemWidthPx : this.buildCfg.itemWidthPx}px`;
    for (let i = 0; i < ui.items.length; i++) {
      ui.items[i].why.style.display = on ? 'none' : '';
      ui.items[i].item.style.width = iw;
    }
  }

  /**
   * [C78 QA] Compact upgrade tab (small views): no title, no hint, no level row (the level goes behind the name),
   * narrower items - as the compact build bar
   */
  setUpgCompact(on) {
    const ui = this.upgUi;
    this.upgCompact = on;
    ui.title.style.display = on ? 'none' : '';
    ui.hint.style.display = on ? 'none' : '';
    const iw = `${on ? this.buildCfg.compactItemWidthPx : this.buildCfg.itemWidthPx}px`;
    for (let i = 0; i < ui.items.length; i++) {
      const it = ui.items[i];
      it.level.style.display = on ? 'none' : '';
      it.item.style.width = iw;
      this.upgName(it);
    }
  }

  /** [C78 QA] Item name: "1 · Damage", compact "1 · Damage 2/4" (on change only) */
  upgName(it) {
    // [C134] the full repair has no level: its name alone
    it.name.textContent = this.upgCompact && !it.repair ? `${it.base} ${it.shownLevel}/${it.shownOpen}` : it.base;
  }

  /** [C76] "+N" popup (n > 0) */
  popPoints(n) {
    const ui = this.buildUi;
    if (!ui || !(n > 0)) return;
    const p = ui.pops[ui.popNext];
    ui.popNext = (ui.popNext + 1) % ui.pops.length;
    p.timer = this.buildCfg.popSeconds;
    p.px = -1; p.op = -1;   // rewritten on the next frame
    p.e.textContent = this.t('defense.crystal.pick', { n: Math.round(n) });
    p.e.style.display = 'block';
  }

  /** [C76] Building HUD of this frame */
  updateBuild(dt) {
    const ui = this.buildUi;
    if (!ui) return;
    const sim = this.sim;
    const v = this.v;
    const t = this.t;
    const bc = this.buildCfg;
    const me = sim.playerIndex;
    const p = sim.player;
    const d = sim.defense;
    const build = sim.world.defense.build;
    const ctl = this.buildCtl;
    const upgOpen = this.updateUpgrades();   // [C78] the upgrade tab takes the slot (no work box / prompt meanwhile)
    // points
    const pts = Math.floor((d.points?.[me] ?? 0) + 1e-6);
    if (pts !== v.bPoints) { v.bPoints = pts; ui.points.textContent = String(pts); }
    // popups
    for (let i = 0; i < ui.pops.length; i++) {
      const pop = ui.pops[i];
      if (pop.timer <= 0) continue;
      pop.timer -= dt;
      if (pop.timer <= 0) { pop.e.style.display = 'none'; continue; }
      // review C76 #9: whole px and opacity steps, written only when they change (no strings every frame)
      const k = 1 - pop.timer / bc.popSeconds;
      const px = Math.round(k * bc.popRisePx);
      const op = Math.round(Math.min(1, bc.popFadeRate * (1 - k)) * bc.popOpacitySteps);
      if (px !== pop.px) { pop.px = px; pop.e.style.transform = `translate(-50%, ${-px}px)`; }
      if (op !== pop.op) { pop.op = op; pop.e.style.opacity = String(op / bc.popOpacitySteps); }
    }
    const playing = sim.phase === PHASE.PLAYING && p.alive;
    // bar
    // QA C76: the bar shares the slot under the crosshair with the work box - hidden while the own mech works
    const open = !!ctl && ctl.open && playing && p.work === WORK.NONE;
    if (open !== v.bOpen) {
      v.bOpen = open; ui.bar.style.display = open ? 'block' : 'none'; v.bHint = null;
      this.slotDirty = true;
    }
    if (open) {
      const st = sim.structures;
      for (let i = 0; i < ui.items.length; i++) {
        const T = build.types[i];
        const it = ui.items[i];
        const count = st.counts[me * st.groups + T.group];
        const max = build.groups[T.group].max;
        if (count !== it.shownCost) {
          it.shownCost = count;
          it.cost.textContent = `${t('defense.build.cost', { n: T.cost })} · ${t('defense.build.limit', { n: count, max })}`;
        }
        let why = '';
        if (count >= max) why = 'limit';
        else if ((d.points?.[me] ?? 0) < T.cost - 1e-6) why = 'points';
        else if (i === ctl.type && ctl.code !== 0) why = DENY_KEY[ctl.code] ?? 'generic';
        if (why !== it.shownWhy) {
          it.shownWhy = why; it.why.textContent = why ? t(`defense.build.deny.${why}`) : '';
          this.slotDirty = true;   // the bar's height may change
        }
        const sel = i === ctl.type;
        if (sel !== it.shownSel) { it.shownSel = sel; it.item.style.border = sel ? bc.selectedBorder : bc.idleBorder; }
        const off = why === 'limit' || why === 'points';
        if (off !== it.shownOff) { it.shownOff = off; it.item.style.opacity = off ? String(bc.disabledOpacity) : '1'; }
      }
      if (v.bHint === null) {
        const k = this.buildKeys;
        v.bHint = 1;
        ui.barHint.textContent = k.rotate ? t('defense.build.hintKeys', { rotate: k.rotate, menu: k.menu })
          : t('defense.build.hintTouch');
        this.slotDirty = true;
      }
    }
    // work box
    const work = playing ? p.work : WORK.NONE;
    const s = work !== WORK.NONE && p.workSlot >= 0 ? sim.structures.list[p.workSlot] : null;
    const working = !!s && s.active && !upgOpen;
    if (working !== v.bWork || (working && work !== v.bWorkKind)) {
      v.bWork = working;
      v.bWorkKind = work;
      ui.work.style.display = working ? 'block' : 'none';
      this.slotDirty = true;
      if (working) {
        ui.workTitle.textContent = work === WORK.REPAIR ? t('defense.build.repair')
          : t('defense.build.progress', { name: t(`defense.build.type.${build.types[s.type].id}`) });
        ui.workFill.style.background = work === WORK.REPAIR ? bc.repairColor : bc.barColor;
      }
      v.bWorkFill = -1;
    }
    if (working) {
      const share = work === WORK.REPAIR ? (s.maxHp > 0 ? s.hp / s.maxHp : 1) : s.progress;
      const f = Math.round(Math.max(0, Math.min(1, share)) * this.hud.percent);
      if (f !== v.bWorkFill) { v.bWorkFill = f; ui.workFill.style.transform = `scaleX(${f / this.hud.percent})`; }
    }
    // refusal / end of work
    if (this.denyTimer > 0) {
      this.denyTimer -= dt;
      if (this.denyTimer <= 0) { ui.deny.style.display = 'none'; this.topDirty = true; }   // [C79 QA] the block may come back
    }
    if (ctl && ctl.denySeq !== this.denySeq) {
      this.denySeq = ctl.denySeq;
      this.showBuildLine(t(`defense.build.deny.${DENY_KEY[ctl.denyCode] ?? 'generic'}`));
    }
    // context prompt (out of the bar)
    let prompt = 0;   // 0 none, 1 repair, 2 demolish, 3 both, + 4 far
    if (ctl && playing && !ctl.open && !upgOpen && ctl.target >= 0 && ctl.targetAction !== TARGET_ACTION.NONE && !working) {
      prompt = ctl.targetAction + (ctl.targetFar ? 4 : 0);
    }
    const tgt = prompt ? sim.structures.list[ctl.target] : null;
    const refund = tgt ? Math.round(tgt.done ? tgt.cost * build.refundShare : tgt.cost) : 0;
    // review C76 #10: target and prompt above the refund's 16 bits (no collision at refund >= 1000)
    const key = prompt ? (ctl.target * PROMPT_KINDS + prompt) * PROMPT_REFUND_SPAN + refund : 0;
    if (key !== v.bPrompt) {
      v.bPrompt = key;
      ui.prompt.style.display = prompt ? 'block' : 'none';
      if (prompt) {
        const k = this.buildKeys;
        const lines = [];
        if (prompt & 4) lines.push(t('defense.build.deny.far'));
        else {
          if (prompt & TARGET_ACTION.REPAIR) lines.push(k.repair ? t('defense.build.repairPrompt', { key: k.repair }) : t('defense.build.repair'));
          if (prompt & TARGET_ACTION.DEMOLISH) {
            lines.push(k.demolish ? t('defense.build.demolishPrompt', { key: k.demolish, n: refund })
              : t('defense.build.demolish', { n: refund }));
          }
        }
        ui.promptText.textContent = lines.join(' · ');
      }
      this.slotDirty = true;
    }
    const hold = prompt && !(prompt & 4) && (prompt & TARGET_ACTION.DEMOLISH) ? ctl.demolishShare : 0;
    const hf = Math.round(hold * this.hud.percent);
    if (hf !== v.bHold) {
      v.bHold = hf;
      ui.holdBar.style.display = hf > 0 ? 'block' : 'none';
      ui.holdFill.style.transform = `scaleX(${hf / this.hud.percent})`;
    }
    // [C76 QA] a slot box appeared / changed size: place the shown ones by the HUD fit (fitBuild)
    if (this.slotDirty) {
      this.slotDirty = false;
      const a = _slotAcc;   // [v48 QA fix] where the shown boxes ended up (Hud.placeAux keeps the slot rows off them)
      a.y0 = Infinity; a.y1 = -Infinity; a.limit = 0;
      this.placeSlot(ui.bar, a);
      this.placeSlot(ui.work, a);
      this.placeSlot(ui.prompt, a);
      if (this.upgUi) this.placeSlot(this.upgUi.bar, a);   // [C78]
      this.setSlotUsed(a);
    }
  }

  /**
   * [v48 QA fix] Stores the rows the shown slot boxes take (acc: placeSlot result; none shown = y1 < y0) and bumps
   * slotUsed.seq when they changed (Hud.update -> placeAux then moves / hides the torso / legs slot rows).
   */
  setSlotUsed(acc) {
    const u = this.slotUsed;
    const on = acc.y1 > acc.y0;
    if (on === u.on && (!on || (acc.y0 === u.y0 && acc.y1 === u.y1 && acc.limit === u.limit))) return;
    u.on = on;
    u.y0 = on ? acc.y0 : 0; u.y1 = on ? acc.y1 : 0; u.limit = on ? acc.limit : 0;
    u.seq++;
  }

  /** [C76] Short line above the crosshair group (refusal / why the work ended; fitBuild places it) */
  showBuildLine(text) {
    const ui = this.buildUi;
    if (!ui) return;
    ui.deny.textContent = text;
    ui.deny.style.display = 'block';
    this.placeTop();   // its width / height follow the text (on change only); [C79 QA] with the first countdown block
    this.denyTimer = this.buildCfg.lineSeconds;
  }

  /** [C76] Building events of the own mech: points popups, why the own work ended */
  onBuildEvent(e) {
    if (!this.buildUi) return;
    const me = this.sim.playerIndex;
    switch (e.type) {
      case EV.CRYSTAL_PICK: if (e.b === me) this.popPoints(e.c); break;
      case EV.POINTS: if (e.a === me) this.popPoints(e.c); break;
      case EV.WORK_END: {
        if (e.a !== me) break;
        const key = WORK_END_KEY[e.b];
        if (key) this.showBuildLine(this.t(`defense.build.end.${key}`));
        break;
      }
      case EV.STRUCTURE_DESTROYED: if (e.b === me) this.showBuildLine(this.t('defense.build.destroyed')); break;
      default: break;
    }
  }

  /** [C60] Inline look of the service elements (DEFENSE_HUD.service; positions as shares of the HUD root) */
  styleService(sc) {
    if (!sc) return;
    const place = (e, top) => {
      const s = e.style;
      s.position = 'absolute'; s.left = '50%'; s.top = `${top * 100}%`; s.transform = 'translateX(-50%)';
      s.pointerEvents = 'none'; s.textAlign = 'center'; s.display = 'none';
      s.fontSize = `${sc.fontPx}px`; s.color = sc.textColor; s.textShadow = sc.textShadow;
    };
    place(this.svcPromptEl, sc.promptTop);
    place(this.svcBox, sc.boxTop);
    place(this.armBrokenEl, sc.armBrokenTop);
    const ps = this.svcPromptEl.style;
    ps.padding = sc.padding; ps.borderRadius = `${sc.radiusPx}px`; ps.background = sc.background;
    const bs = this.svcBox.style;
    bs.padding = sc.padding; bs.borderRadius = `${sc.radiusPx}px`; bs.background = sc.background;
    bs.minWidth = `${sc.boxWidthPx}px`;
    this.svcTitle.style.color = sc.titleColor;
    this.svcTitle.style.letterSpacing = sc.titleSpacing;
    this.svcFill.style.background = sc.barColor;
    this.svcFill.style.transformOrigin = 'left center';
    this.svcHint.style.opacity = String(sc.hintOpacity);
    this.svcHint.style.fontSize = `${sc.hintFontPx}px`;
    this.armBrokenEl.style.color = sc.armBrokenColor;
    this.armBrokenEl.style.fontSize = `${sc.hintFontPx}px`;
  }

  /**
   * [C60] Label of the service key for the prompt / hint (e.g. "V"; '' = touch / no key: the texts without a key).
   * Called by Arena from the resolved KEYBINDINGS (coordinator wiring); safe to call any time.
   */
  // ------------------------------------------------------------------------------------------------ [C79] first countdown

  /**
   * The first countdown's block (wave 0): "First wave in 0:38", the 'ready' prompt (a button: a tap calls onReady - the
   * touch way to be ready; keys / pad come through the input layer), "Ready 1 / 2" with more humans, the build hint.
   * Inline styles from DEFENSE_HUD.first. readyButton = the prompt offers 'ready' now (Arena may use it).
   */
  createFirst(fc) {
    this.firstUi = null;
    this.onReady = null;      // set by Arena: the own 'ready' (touch tap on the prompt)
    this.readyKey = '';
    this.readyButton = false;
    this.readyOut = { on: false, ready: 0, need: 0, own: false, shortened: false };
    if (!fc) return;
    const t = this.t;
    const box = el('div', 'smc-def-first', this.root);
    const s = box.style;
    s.position = 'absolute'; s.left = '50%'; s.top = `${fc.top * 100}%`; s.transform = 'translateX(-50%)';
    s.display = 'none'; s.flexDirection = 'column'; s.alignItems = 'center'; s.gap = `${fc.gapPx}px`;
    s.pointerEvents = 'none'; s.textAlign = 'center'; s.whiteSpace = 'nowrap';
    s.color = fc.textColor; s.textShadow = fc.textShadow;
    const time = el('div', '', box, '');
    time.style.fontSize = `${fc.fontPx}px`;
    time.style.letterSpacing = '0.05em';
    const ready = el('div', '', box, '');
    const rs = ready.style;
    rs.fontSize = `${fc.subFontPx}px`; rs.padding = fc.padding; rs.borderRadius = `${fc.radiusPx}px`;
    rs.background = fc.background;
    const count = el('div', '', box, '');
    count.style.fontSize = `${fc.subFontPx}px`;
    const build = el('div', '', box, this.sim.structures ? t('defense.first.build') : '');
    build.style.fontSize = `${fc.subFontPx}px`;
    build.style.color = fc.buildColor;
    build.style.display = this.sim.structures ? 'block' : 'none';
    this.onReadyTap = (e) => {
      if (!this.readyButton) return;
      e.preventDefault();
      e.stopPropagation();
      this.onReady?.();
    };
    ready.addEventListener('pointerdown', this.onReadyTap);
    this.firstUi = { box, time, ready, count, build, cfg: fc, compact: false };
    this.resetFirst();
  }

  /** [C79] Label of the 'ready' key for the prompt ('' = touch: "tap: ready") */
  setReadyKey(label) {
    const k = typeof label === 'string' ? label : '';
    if (k === this.readyKey) return;
    this.readyKey = k;
    if (this.firstUi) this.firstUi.state = -1;   // text again on the next update
  }

  resetFirst() {
    const f = this.firstUi;
    this.readyButton = false;
    if (!f) return;
    f.on = false; f.secs = -1; f.state = -1; f.counted = -1;
    f.box.style.display = 'none';
  }

  /** [C79] The first countdown block (DOM only on change) */
  updateFirst() {
    const f = this.firstUi;
    if (!f) return;
    const sim = this.sim;
    const t = this.t;
    const rc = readyCounts(sim, this.readyOut);
    const on = rc.on && sim.phase === PHASE.PLAYING && sim.core?.alive !== false;
    if (on !== f.on) { f.on = on; f.box.style.display = on ? 'flex' : 'none'; this.topDirty = true; }   // [C79 QA] placeTop
    if (!on) { this.readyButton = false; return; }
    const secs = Math.max(0, Math.ceil(sim.defense.timer));
    if (secs !== f.secs) {
      f.secs = secs;
      const spm = f.cfg.secondsPerMinute;
      const ss = secs % spm;
      // [C134 QA] Monster Hunter: "First encounter in" (no "wave")
      f.time.textContent = t(this.hunter ? 'hunter.first.in' : 'defense.first.in', { time: `${Math.floor(secs / spm)}:${ss < 10 ? '0' : ''}${ss}` });
    }
    // 0 = offer 'ready' (key / tap), 1 = own ready, waiting for the others, 2 = everyone ready (short countdown)
    const state = rc.shortened ? 2 : rc.own ? 1 : 0;
    if (state !== f.state) {
      f.state = state;
      this.topDirty = true;   // [C79 QA] another text width
      const key = this.readyKey;
      f.ready.textContent = state === 0 ? (key ? t('defense.ready.prompt', { key }) : t('defense.ready.promptTouch'))
        : state === 1 ? t('defense.ready.waiting') : t('defense.ready.all');
      const rs = f.ready.style;
      rs.pointerEvents = state === 0 ? 'auto' : 'none';
      rs.cursor = state === 0 ? 'pointer' : '';
      rs.border = state === 0 ? f.cfg.readyBorder : 'none';
      rs.color = state === 0 ? f.cfg.readyColor : state === 1 ? f.cfg.waitColor : f.cfg.readyColor;
    }
    this.readyButton = state === 0;
    const counted = rc.need > 1 ? rc.ready * 256 + rc.need : 0;   // one number per shown text (need < 256 mechs)
    if (counted !== f.counted) {
      f.counted = counted;
      this.topDirty = true;   // [C79 QA]
      f.count.style.display = counted ? 'block' : 'none';
      if (counted) f.count.textContent = t('defense.ready.count', { n: rc.ready, m: rc.need });
    }
  }

  setServiceKey(label) {
    const k = typeof label === 'string' ? label : '';
    if (k === this.serviceKey) return;
    this.serviceKey = k;
    if (this.v) { this.v.svcPrompt = null; this.v.svcOn = null; }   // texts again on the next update
  }

  reset() {
    this.v = { wave: -1, status: 1e9, coreFill: -1, boss: -2, bossFill: -1, respawn: -2, down: null,
      lockOn: false, lock: 0, lx: 1e9, ly: 1e9, size: -1, arcDeg: 1e9,
      svcPrompt: null, svcOn: null, svcWorst: -1, svcTotal: -1, armBroken: null,   // [C60]
      bPoints: -1, bOpen: null, bHint: null, bWork: null, bWorkKind: -1, bWorkFill: -1, bPrompt: -1, bHold: -1,   // [C76]
      uOpen: null, uHint: null };   // [C78]
    this.denyTimer = 0;   // [C76] build line left (s)
    this.denySeq = this.buildCtl ? this.buildCtl.denySeq : 0;
    const uu = this.upgUi;   // [C78] upgrade tab hidden, no old refusal / notice shown
    if (uu) {
      uu.bar.style.display = 'none';
      for (const it of uu.items) { it.shownLevel = -1; it.shownOpen = -1; it.shownCost = UPG_COST_NONE; it.shownSel = null; it.shownOff = null; }
    }
    if (this.upgCtl) { this.upgDenySeq = this.upgCtl.denySeq; this.upgNoticeSeq = this.upgCtl.notice.seq; }
    const bu = this.buildUi;
    if (bu) {
      for (const pop of bu.pops) { pop.timer = 0; pop.e.style.display = 'none'; }
      for (const e of [bu.bar, bu.work, bu.deny, bu.prompt]) e.style.display = 'none';
      for (const it of bu.items) { it.shownCost = -1; it.shownWhy = null; it.shownSel = null; it.shownOff = null; }
    }
    this.servicePrompt = false;
    this.serviceButton = false;
    this.coreHitTimer = 0;
    this.bannerTimer = 0;
    this.bannerSticky = false;
    this.warnTimer = 0;
    this.warnNext = 0;
    this.blockTimer = 0;
    this.blockX = 0; this.blockZ = 0;
    this.clock = 0;
    this.portalMask = -1;   // open portals last seen (-1 = not read yet: no banner for the starting ones)
    this.portalHold = 0;    // s the "new portal" message still joins the next banner
    this.bannerBaseSub = '';
    for (const e of [this.banner, this.warn, this.respawnEl, this.blocked, this.blockArc, this.bossBox, this.lockBox]) {
      e.classList.remove('smc-on');
    }
    this.lockBox.classList.remove(...LOCK_CLASS);
    this.coreFill.parentElement.classList.remove('smc-def-hit');
    this.root.classList.remove(DOWN_CLASS);
    for (const e of [this.svcPromptEl, this.svcBox, this.armBrokenEl]) e.style.display = 'none';   // [C60]
    this.resetFirst();   // [C79]
    this.resetPin();     // [C109]
    this.resetSig();     // [C112]
    this.resetRanged();  // [C113]
  }

  /** [C60] Service prompt / SERVICE box / broken-arm line (DOM only on change) */
  updateService(p) {
    const sim = this.sim;
    const v = this.v;
    const t = this.t;
    const svc = sim.world.defense.service;
    const playing = sim.phase === PHASE.PLAYING && sim.core?.alive !== false;
    const on = playing && p.alive && p.servicing === true;
    const prompt = !!svc && playing && p.alive && !on && inServiceZone(sim.world.defense, p.x, p.z)
      && needsRepair(p, svc);
    this.servicePrompt = prompt;
    this.serviceButton = prompt || on;   // touch context button: start in the zone, end while servicing
    const key = this.serviceKey;
    if (prompt !== v.svcPrompt) {
      v.svcPrompt = prompt;
      this.svcPromptEl.style.display = prompt ? 'block' : 'none';
      if (prompt) this.svcPromptEl.textContent = key ? t('hud.servicePrompt', { key }) : t('hud.servicePromptTouch');
    }
    if (on !== v.svcOn) {
      v.svcOn = on;
      this.svcBox.style.display = on ? 'block' : 'none';
      if (on) this.svcHint.textContent = key ? t('hud.serviceEnd', { key }) : t('hud.serviceEndTouch');
      v.svcWorst = -1; v.svcTotal = -1;
    }
    if (on) {
      // shares of the repair cap: the most damaged part and all parts together (whole percent)
      const parts = p.def.parts;
      const cap = svc ? svc.cap : 1;
      let worst = 1, sum = 0, max = 0;
      for (let i = 0; i < parts.length; i++) {
        const top = cap * parts[i].hp;
        const hp = Math.max(0, Math.min(top, p.partHp[i]));
        if (top > 0 && hp / top < worst) worst = hp / top;
        sum += hp; max += top;
      }
      const P = this.hud.percent;
      const w = Math.round(worst * P);
      const total = max > 0 ? Math.round((sum / max) * P) : P;
      if (w !== v.svcWorst || total !== v.svcTotal) {
        v.svcWorst = w; v.svcTotal = total;
        this.svcFill.style.transform = `scaleX(${total / P})`;
        this.svcText.textContent = t('hud.serviceProgress', { worst: w, total });
      }
    }
    let broken = false;
    if (p.alive && p.armsBreak === true) {
      for (let i = 0; i < p.arms.length; i++) if (!p.arms[i].alive) { broken = true; break; }
    }
    if (broken !== v.armBroken) {
      v.armBroken = broken;
      this.armBrokenEl.style.display = broken ? 'block' : 'none';
    }
  }

  /** sub = its own second line; a pending "new portal" message is appended to it (see update) */
  showBanner(main, sub, sticky = false) {
    if (this.bannerSticky) return;   // "the building has fallen" stays
    this.bannerMain.textContent = main;
    this.bannerBaseSub = sub;
    const extra = this.portalHold > 0 && main !== this.portalMsg && !sticky ? this.portalMsg : '';
    this.bannerSub.textContent = sub && extra ? `${sub} – ${extra}` : (sub || extra);
    this.banner.classList.add('smc-on');
    this.bannerTimer = this.cfg.bannerSeconds;
    this.bannerSticky = sticky;
  }

  onEvent(e) {
    const t = this.t;
    const me = this.sim.playerIndex;
    this.onBuildEvent(e);   // [C76]
    if (e.type === EV.MECH_PINNED || e.type === EV.MECH_RELEASED) this.onPinEvent(e);   // [C109]
    switch (e.type) {
      case EV.WAVE_START:
        if (this.hunter) {   // [C105] + its size class (tier) when it grew
          // [C134] "Monster approaching" - no number, no name (user 2026-12-15: "dopředu nebudeme psát, které to je")
          const def = this.sim.world.defense;
          const tier = huntTier(def, e.a);
          this.showBanner(t('hunter.approaching'), tier > 0 ? t('hunter.tier', { n: tier + 1 }) : '');
        } else this.showBanner(t('defense.wave', { n: e.a }), e.c > 0 ? t('defense.boss') : '');
        break;
      case EV.BOSS_SPAWN:
        this.showBanner(t('defense.bossBanner', { name: this.bossNames[e.b] ?? '' }), '');
        break;
      case EV.WAVE_CLEARED:   // [C134] Monster Hunter: "Monster down" (no wave number)
        this.showBanner(this.hunter ? t('hunter.down') : t('defense.waveCleared', { n: e.a }), '');
        break;
      case EV.CORE_HIT:
        if (this.clock >= this.warnNext) {
          this.warnNext = this.clock + this.cfg.coreWarnRepeatSeconds;
          this.warn.classList.add('smc-on');
        }
        if (this.warn.classList.contains('smc-on')) this.warnTimer = this.cfg.coreWarnSeconds;
        this.coreFill.parentElement.classList.add('smc-def-hit');
        this.coreHitTimer = this.cfg.blockedSeconds;
        break;
      case EV.CORE_DESTROYED:
        this.bannerSticky = false;
        this.showBanner(t('defense.coreDestroyed', { n: e.a }), '', true);
        this.warn.classList.remove('smc-on');
        break;
      case EV.MONSTER_BLOCKED:
        if (e.a === me) {
          this.blockTimer = this.cfg.blockedSeconds;
          this.blockX = e.u; this.blockZ = e.v;
          this.v.arcDeg = 1e9;
          this.blocked.classList.add('smc-on');
          this.blockArc.classList.add('smc-on');
        }
        break;
      default: break;
    }
  }

  /**
   * @param {number} dt
   * @param {number} torsoYaw  view yaw (world)
   * @param {Array} [markers]  ArenaView.markers (the monster lock entry at index sim.mechs.length)
   */
  update(dt, torsoYaw, markers) {
    const sim = this.sim;
    const d = sim.defense;
    const v = this.v;
    const t = this.t;
    const PERCENT = this.hud.percent;
    this.clock += dt;

    // wave / status: in the break the coming wave and its countdown, while active the monsters left in it
    const breakPhase = d.phase === DEFENSE_PHASE.BREAK && sim.core?.alive !== false;
    // [C134] Monster Hunter: "Killed monsters: X" (huntKilled: waves cleared) instead of "Wave N - <monster>" (user
    // 2026-12-15: "na hud bude jen 'killed monster X'"); the key is the count (a number: no string per frame)
    const wave = this.hunter ? huntKilled(d) : breakPhase ? d.wave + 1 : d.wave;
    if (wave !== v.wave) {
      v.wave = wave;
      this.waveEl.textContent = this.hunter ? t('hunter.killed', { n: wave }) : t('defense.wave', { n: wave });
    }
    // status key: -1 - seconds of the break, else the monsters left (a number: no string per frame)
    // [C105] Monster Hunter: no count while the hunt runs (its HP bar says it), 0 = empty line
    const leftInWave = this.hunter ? 0 : Math.max(0, d.waveTotal - d.killed);
    const status = breakPhase ? -1 - Math.ceil(d.timer) : leftInWave;
    if (status !== v.status) {
      v.status = status;
      // [C134] Monster Hunter: "Another encounter ETA X s" instead of "Next wave in X s"
      this.statusEl.textContent = breakPhase ? t(this.hunter ? 'hunter.encounterIn' : 'defense.waveIn', { s: Math.ceil(d.timer) })
        : (this.hunter ? '' : t('defense.alive', { n: leftInWave }));
    }

    // building HP
    const core = sim.core;
    if (core) {
      const fill = core.maxHp > 0 ? Math.round((core.hp / core.maxHp) * PERCENT) : 0;
      if (fill !== v.coreFill) {
        v.coreFill = fill;
        this.coreFill.style.transform = `scaleX(${fill / PERCENT})`;
        this.coreText.textContent = `${fill} %`;
        this.coreFill.parentElement.classList.toggle('smc-def-low', fill < this.cfg.coreLowPercent);
      }
    }
    if (this.coreHitTimer > 0) {
      this.coreHitTimer -= dt;
      if (this.coreHitTimer <= 0) this.coreFill.parentElement.classList.remove('smc-def-hit');
    }

    // boss bar: the living boss with the most HP
    let boss = -1, bossShare = 0;
    if (this.hunter) {   // [C105] the living monster with the most HP (one per wave; a dying one of the last wave never)
      // [C134 QA] not while it is still coming (rising out of the sea, EMERGE): its name only once it is on the map
      // (user 2026-12-15: "dopředu nebudeme psát, které to je")
      const list = sim.monsters.list;
      let best = -1;
      for (let i = 0; i < list.length; i++) {
        const m = list[i];
        if (!m.alive || m.state === MONSTER_STATE.EMERGE || m.maxHp <= best) continue;
        best = m.maxHp; boss = m.type; bossShare = m.hp / m.maxHp;
      }
    } else if (d.bossAlive > 0) {
      const list = sim.monsters.list;
      let best = -1;
      for (let i = 0; i < list.length; i++) {
        const m = list[i];
        if (!m.alive || !m.boss || m.maxHp <= best) continue;
        best = m.maxHp; boss = m.type; bossShare = m.hp / m.maxHp;
      }
    }
    if (boss !== v.boss) {
      v.boss = boss;
      this.bossBox.classList.toggle('smc-on', boss >= 0);
      if (boss >= 0) this.bossName.textContent = this.bossNames[boss] ?? '';
    }
    if (boss >= 0) {
      const f = Math.round(bossShare * PERCENT);
      if (f !== v.bossFill) { v.bossFill = f; this.bossFill.style.transform = `scaleX(${f / PERCENT})`; }
    }

    // a portal opened: the second line of a banner already shown, else its own banner. The message stays pending for
    // portalHoldSeconds, so a banner coming right after it (a network client gets the open mask a snapshot before the
    // WAVE_CLEARED event) carries it as its second line instead of wiping it - the same in either order
    const pm = openPortalMask(sim, sim.world.defense.portals.length);
    if (this.portalMask >= 0 && newlyOpened(this.portalMask, pm) >= 0 && !this.bannerSticky) {
      this.portalHold = this.cfg.portalHoldSeconds;
      if (this.bannerTimer > 0) this.showBanner(this.bannerMain.textContent, this.bannerBaseSub);
      else this.showBanner(this.portalMsg, '');
    }
    this.portalMask = pm;
    if (this.portalHold > 0) this.portalHold -= dt;

    // banner / warning timers
    if (this.bannerTimer > 0 && !this.bannerSticky) {
      this.bannerTimer -= dt;
      if (this.bannerTimer <= 0) this.banner.classList.remove('smc-on');
    }
    if (this.warnTimer > 0) {
      this.warnTimer -= dt;
      if (this.warnTimer <= 0) this.warn.classList.remove('smc-on');
    }

    // respawn countdown of the own mech (hidden once the round is over: it would stand frozen under the end card)
    const p = sim.player;
    const left = p.alive ? -1 : respawnLeft(sim, sim.playerIndex);
    const secs = left < 0 ? -1 : Math.ceil(left);
    const down = secs >= 0;
    if (down !== v.down) {
      v.down = down;
      // own mech down (wreck, building overview): crosshair, weapon labels and own instruments hide, as for a spectator
      this.root.classList.toggle(DOWN_CLASS, down);
    }
    // C78 "respawn only between waves": a wreck in a running wave waits for the break (respawnLeft is 0 meanwhile)
    const waits = down && respawnWaitsForBreak(sim, sim.playerIndex);
    const shown = sim.phase === PHASE.PLAYING ? (waits ? RESPAWN_WAITS_BREAK : secs) : -1;
    if (shown !== v.respawn) {
      v.respawn = shown;
      const on = shown >= 0 || shown === RESPAWN_WAITS_BREAK;
      this.respawnEl.classList.toggle('smc-on', on);
      if (shown === RESPAWN_WAITS_BREAK) this.respawnEl.textContent = t('defense.respawn.waitBreak');
      else if (shown >= 0) this.respawnEl.textContent = t('defense.respawn', { s: shown });
    }

    this.updateService(p);   // [C60]
    this.updateFirst();      // [C79]
    // [C79 QA] the take-control hint toggled (no layout read: a class test) -> the top band again
    const hintOn = this.aimHint ? this.aimHint.classList.contains('smc-on') : false;
    if (hintOn !== this.hintOn) { this.hintOn = hintOn; this.topDirty = true; }
    // [C79 QA re-check 1] the glass moved its tape (its own re-measure of the Defense panel): the band again
    const fa = this.fitArgs;
    if (this.glass && this.glass.tapeDy !== this.glassDy && fa.f) this.fitBuild(fa.f, fa.w, fa.h, fa.hs);
    if (this.topDirty) this.placeTop();
    this.updateBuild(dt);    // [C76]
    this.updatePin(dt, torsoYaw, markers);   // [C109]
    this.updateSig(dt);                      // [C112]
    this.updateRanged(dt);                   // [C113]

    // blocked: label + arc towards where the strike came from
    if (this.blockTimer > 0) {
      this.blockTimer -= dt;
      if (this.blockTimer <= 0) { this.blocked.classList.remove('smc-on'); this.blockArc.classList.remove('smc-on'); }
      else {
        const rel = angleDiff(torsoYaw, yawOf(this.blockX - p.x, this.blockZ - p.z));
        const deg = Math.round(-rel * RAD_TO_DEG);
        if (deg !== v.arcDeg) { v.arcDeg = deg; this.blockArc.style.transform = `rotate(${deg}deg)`; }
      }
    }

    // lock bracket over the locked monster
    const mk = markers ? markers[sim.mechs.length] : null;
    const on = !!mk && mk.on;
    if (on !== v.lockOn) { v.lockOn = on; this.lockBox.classList.toggle('smc-on', on); }
    const lock = on ? p.lockState : LOCK.NONE;
    if (lock !== v.lock) {
      if (v.lock > 0) this.lockBox.classList.remove(LOCK_CLASS[v.lock - 1]);
      if (lock > 0) this.lockBox.classList.add(LOCK_CLASS[lock - 1]);
      v.lock = lock;
    }
    if (!on) return;
    const h = this.hud;
    let size = mk.height * mk.pxPerM * this.cfg.lockMarkerShare;
    size = Math.round(Math.min(h.markerMaxPx, Math.max(h.markerMinPx, size)) / MARKER_STEP_PX) * MARKER_STEP_PX;
    if (size !== v.size) { v.size = size; this.lockBox.style.width = `${size}px`; this.lockBox.style.height = `${size}px`; }
    const x = Math.round(mk.x - size / 2), y = Math.round(mk.y - size / 2);
    if (x !== v.lx || y !== v.ly) { v.lx = x; v.ly = y; this.lockBox.style.transform = `translate(${x}px, ${y}px)`; }
  }

  dispose() {
    this.root.classList.remove(DOWN_CLASS);
    this.panelRo?.disconnect();   // [C79 QA]
    this.panelRo = null;
    this.fitArgs.f = null;
    this.glass = null;
    for (const e of [this.panel, this.banner, this.warn, this.respawnEl, this.blocked, this.blockArc, this.lockBox,
      this.svcPromptEl, this.svcBox, this.armBrokenEl]) e.remove();   // [C60] service elements
    if (this.firstUi) {   // [C79]
      this.firstUi.ready.removeEventListener('pointerdown', this.onReadyTap);
      this.firstUi.box.remove();
      this.firstUi = null;
    }
    this.onReady = null;
    const bu = this.buildUi;   // [C76] (the points row goes with the panel)
    if (bu) {
      for (const pop of bu.pops) pop.e.remove();
      for (const e of [bu.bar, bu.work, bu.deny, bu.prompt]) e.remove();
    }
    this.disposePin();   // [C109]
    this.disposeSig();   // [C112]
    this.disposeRanged();   // [C113]
    this.upgUi?.bar.remove();   // [C78]
    this.upgUi = null;
    this.upgCtl = null;
    this.buildCtl = null;
  }
}
