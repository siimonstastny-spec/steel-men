// STEEL MEN: Crew - DOM instruments over the world (PoC; later real cockpit instruments). HP + round stats (top left),
// torso / legs indicator (top centre), crosshair with the aim-target marker, lock ring, hit marker, zone label, damage
// direction arcs and the arm status beside it, enemy markers over the world (HudCombat). Block C4: heat gauge, energy
// triangle, shield, own parts schematic and radar sit in the cockpit console at the bottom centre (CockpitInstruments),
// between the thumb zones. DOM is touched only when a shown value changes (no per-frame layout / string churn).

import { EV, EV_FLAG } from '../sim/events.js';
import { MODE } from '../sim/match.js';
import { LOCK, lockWeapon } from '../sim/lock.js';
import { el } from './dom.js';
import { HudCombat } from './HudCombat.js';
import { CockpitInstruments } from './CockpitInstruments.js';
import { HudDefense } from './HudDefense.js';   // [C25] Defense mode (wave, building, boss, respawn, blocked, monster lock)
import { HudReinforce } from './HudReinforce.js';   // [C67] team deathmatch reinforcements
import { HudSteelfront } from './HudSteelfront.js';   // [C123] Steelfront: main buildings, lanes, money, respawn
import { HudMission } from './HudMission.js';   // [C92] campaign mission: objective, arrow, notices, subtitles
import { hudWeaponName } from './weaponLabel.js';
import { MAP_WATER_WARNING } from '../config.js';   // [C106] deep-water alert
import { COCKPIT_LAYOUTS,DEFENSE_HUD, COCKPIT_DATA, CONTROLS_DEFAULTS, CONTROLS_RANGES, CROSSHAIR_COLOR_VALUES, CROSSHAIR_SHAPES, HUD_SCALE } from '../config.js';
import { crosshairSvg } from './arenaStyles.js';   // [C38] crosshair shapes
import { GlassHud } from './cockpit/GlassHud.js';   // [C32] HUD levels light / clear: instruments on the visor glass
import { GlassHudVenus } from './cockpit/GlassHudVenus.js';   // [C37] the Venus variant (layout venus)
import { GlassHudMercury } from './cockpit/GlassHudMercury.js';   // [C41] the Mercury variant (layout mercury)
import { GlassHudMars } from './cockpit/GlassHudMars.js';   // [C44] the Mars variant (layout mars)
import { qualityTier } from './cockpit/screens.js';
import { effectScale } from '../core/Graphics.js';
import { createHudFit, createHudFitInput, fitAuxBox, fitHud } from './cockpit/hudFit.js';   // [C46] HUD size by the view, overlaps
import { AUX_KIND, AUX_SLOTS, auxWeaponOf } from '../sim/auxWeapons.js';   // [C85 QA fix] slot rows under the crosshair
import { activeOf } from '../sim/activeAbilities.js';   // [C86] ability rows under the crosshair
import { deepRadiusAt } from '../sim/barriers.js';      // [C134] the island's irregular deep edge (deep-water warning)
import { HudAlerts } from './HudAlerts.js';   // [C59] alert strips, status marks, round-end banner (the Announcer feeds them)
import { weaponLostKey } from './armState.js';   // [C60 QA] a dead arm: broken (Defense) / destroyed

const ARM_STATE = Object.freeze({ READY: 0, RELOADING: 1, OVERHEATED: 2, DESTROYED: 3 });

export class Hud {
  /**
   * @param {HTMLElement} parent  arena root
   * @param {(key: string, params?: object) => string} t
   * @param {object} sim          ArenaSim
   * @param {object} cfg          ARENA_HUD
   * @param {{ onEnergy?: (shield: number, weapons: number, move: number) => void }} [opts]  energy triangle drag
   */
  constructor(parent, t, sim, cfg, { onEnergy = null } = {}) {
    this.sim = sim;
    this.cfg = cfg;
    this.t = t;
    const root = el('div', 'smc-hud', parent);
    this.root = root;

    // top left: HP + stats
    const tl = el('div', 'smc-panel smc-tl', root);
    this.tlPanel = tl;   // [C46] compact form (smc-tl-compact) on short views (hudFit)
    // smc-own: the own mech's readouts, hidden while spectating (C21: a destroyed player saw its leftover armour)
    const hpRow = el('div', 'smc-row smc-own', tl);
    el('span', 'smc-label', hpRow, t('arena.hud.hp'));
    this.hpText = el('span', '', hpRow, '');
    const hpBar = el('div', 'smc-bar smc-hp smc-own', tl);
    this.hpFill = el('div', 'smc-fill', hpBar);
    this.duel = sim.match.mode !== MODE.TARGETS;   // duel / free for all (C20): enemy mechs standing
    this.statTargets = this.statRow(tl, t(this.duel ? 'arena.hud.enemies' : 'arena.hud.targets'));
    this.statKills = this.statRow(tl, t('arena.hud.kills'));
    this.statAcc = this.statRow(tl, t('arena.hud.accuracy'));
    this.statTime = this.statRow(tl, t('arena.hud.time'));
    // [C20] time left of a round with a time limit (network team / free-for-all rounds); no row without one
    this.statLeft = sim.timeLeft() >= 0 ? this.statRow(tl, t('arena.hud.timeLeft')) : null;

    // cockpit console (block C4): heat, energy, shield, schematic, radar, lock
    this.instruments = new CockpitInstruments(root, t, sim, cfg, { onEnergy });

    // top centre: torso / legs
    const tc = el('div', 'smc-panel smc-tc', root);
    this.tcPanel = tc;
    this.glass = null;          // [C32] GlassHud (levels light / clear)
    this.glassStyle = null;     // [C37] the glass style it was built for
    el('div', 'smc-label', tc, t('arena.hud.legs'));
    this.twistBox = el('div', 'smc-twist', tc);
    this.twistBox.style.width = `${cfg.twistIndicatorPx}px`;
    el('div', 'smc-twist-torso', this.twistBox);
    this.legsMark = el('div', 'smc-twist-legs', this.twistBox);

    // crosshair
    const cross = el('div', 'smc-cross', root);
    // [C38] crosshair shape + colour (setLook); the box is centred on the crosshair point
    this.crossShape = el('div', 'smc-cross-shape', cross);
    const half = CROSSHAIR_SHAPES.size / 2;
    Object.assign(this.crossShape.style, { left: `${-half}px`, top: `${-half}px`, width: `${CROSSHAIR_SHAPES.size}px`, height: `${CROSSHAIR_SHAPES.size}px` });
    this.scale = 1;             // [C38] HUD size: shapes ...
    this.textScale = 1;         // ... and text (never below HUD_SCALE.minTextScale)
    this.crosshair = null;      // [C38] shape / colour setting drawn now (null = not yet)
    this.crosshairColor = null;
    this.crossKey = '';         // shape + resolved colour of the markup in crossShape
    this.glow = COCKPIT_DATA.glass.glow;   // [C38] the cockpit's glass glow ('cockpit' crosshair colour)
    this.drawCrosshair();
    this.lockRing = el('div', 'smc-lockring', cross);   // block C4: lock progress around the crosshair
    this.hasLock = lockWeapon(sim.player) !== null;
    // [C16] "pilot · lv. N" of the mech being locked / locked (setLockLabels; network only), above the crosshair
    this.lockLabels = null;
    this.lockLabel = el('div', 'smc-lock-label', cross);
    this.lockLabel.style.bottom = `${cfg.lockLabelAbovePx}px`;
    this.aimMark = el('div', 'smc-aim', cross);
    this.hitMark = el('div', 'smc-hitmark', cross);
    // side by the mount (an empty mount leaves its side empty), not by the arm's place in the list
    this.arms = sim.player.arms.map((arm) => {
      const box = el('div', `smc-arm ${arm.mount.index === 0 ? 'smc-arm-l' : 'smc-arm-r'}`, cross);
      // [C70] name of the arm part (as in the workshop); a weapon without a part: the name of its type
      const name = el('div', '', box, hudWeaponName(arm.weapon, 'frame'));
      const bar = el('div', 'smc-bar', box);
      const fill = el('div', 'smc-fill', bar);
      const state = el('div', '', box, '');
      return { box, name, fill, state, fillV: -1, stateV: -1, ammoV: -1, blockedV: null };
    });

    this.damage = el('div', 'smc-damage', root);
    this.hint = el('div', 'smc-hint', root, t('arena.hud.clickToAim'));
    // [C20] spectator: whom the destroyed player watches and how to switch (root class smc-spectating meanwhile)
    this.spectateBox = el('div', 'smc-hint smc-spectate', root);
    this.spectateName = el('div', '', this.spectateBox, '');
    el('div', 'smc-label', this.spectateBox, t('arena.spectate.hint'));
    // [C85 QA fix] torso / legs slot rows: in the crosshair group (every HUD level / cockpit), placed by fitAuxBox
    this.auxBox = el('div', 'smc-aux', cross);
    this.auxBox.style.display = 'none';
    this.auxTop = NaN;            // shown top (CSS px below the crosshair point)
    this.auxTriVersion = -1;      // instruments.triVersion the rows were placed for
    this.auxSlotSeq = -1;         // [v48 QA fix] defense.slotUsed.seq the rows were placed for
    this.combat = new HudCombat(this.instruments.schematicSlot, cross, root, t, sim, cfg, this.auxBox);
    // [C25] Defense: its own panel; no enemy mechs to count (the row is hidden), kills = monster kills
    this.defense = sim.defense ? new HudDefense(root, cross, t, sim, cfg, DEFENSE_HUD) : null;
    if (this.defense) this.statTargets.parentElement.style.display = 'none';
    // [C67]; [C123] Steelfront has unlimited reinforcements: its own HUD (core HP, lanes, money, respawn countdown) instead
    this.reinforce = sim.reinforce && !sim.steelfront ? new HudReinforce(root, t, sim) : null;
    this.steelfront = sim.steelfront ? new HudSteelfront(root, t, sim) : null;
    this.mission = sim.campaign ? new HudMission(root, t, sim) : null;   // [C92] (Arena feeds its notices)

    // [C46] HUD size by the view + fit of the panels / glass sides (hudFit.js): resize(), setHudLevel(), setLook()
    this.fitIn = createHudFitInput();
    this.fitIn.defense = !!this.defense;
    // [C70] glyphs of the longest arm name (the glass arm readout boxes in hudFit are as wide as the part names)
    this.fitIn.armChars = this.arms.reduce((m, a) => Math.max(m, a.name.textContent.length), 0);
    this.fitIn.auxRows = this.auxRowCount();   // [C85 QA fix]
    // stat rows shown besides the armour row (targets hidden in Defense, time left only with a time limit)
    let rows = 0;
    for (const row of [this.statTargets, this.statKills, this.statAcc, this.statTime, this.statLeft]) {
      if (row && row.parentElement.style.display !== 'none') rows++;
    }
    this.fitIn.statRows = rows;
    this.fit = createHudFit();
    // [C46 QA] safe-area insets for the fit (the CSS keeps max(10px, env(safe-area-inset-*)); measured on resize)
    this.safeProbe = el('div', 'smc-safe-probe', root);
    this.input = null;          // InputManager (control layout, touchActive) from resize()
    this.sized = false;         // a view size is known
    this.fitTouch = null;       // touchActive the fit was made for

    this.alerts = new HudAlerts(root, t);   // [C59] Arena: alerts.setSource(announcer), setOptions(settings.audio)
    this.onRefit = null;   // [C65] (fitIn, fit) => void after every refit (the rear view frame's place)

    this.hitTimer = 0;
    this.damageTimer = 0;
    this.reset();
  }

  /**
   * [C46] View size (CSS px) and the input (its control layout and touch state); call after input.resize on every
   * resize / orientation change. The DOM HUD scales with the view, the panels and glass sides keep clear of each other.
   */
  resize(w, h, input) {
    this.fitIn.w = Math.max(1, w);
    this.fitIn.h = Math.max(1, h);
    const cs = getComputedStyle(this.safeProbe);   // resize only
    this.fitIn.insetT = parseFloat(cs.paddingTop) || 0;
    this.fitIn.insetR = parseFloat(cs.paddingRight) || 0;
    this.fitIn.insetB = parseFloat(cs.paddingBottom) || 0;
    this.fitIn.insetL = parseFloat(cs.paddingLeft) || 0;
    this.input = input ?? null;
    this.sized = true;
    this.refit();
  }

  /** [C46] Lays the HUD out for the current view, level, HUD size and touch state (resize-time only) */
  refit() {
    if (!this.sized) return;
    const o = this.fitIn, f = this.fit;
    const L = this.input?.layout ?? null;
    o.controls = L;
    o.touchOn = !!this.input?.touchActive;
    o.mirror = !!L?.mirror;
    this.fitTouch = o.touchOn;
    fitHud(o, f);
    const st = this.root.style;
    st.setProperty('--smc-hud-s', String(f.s));
    st.setProperty('--smc-hud-t', String(f.t));
    st.setProperty('--smc-hud-tc', String(f.t / f.s));
    st.setProperty('--smc-tl-s', String(f.tl.scale));
    st.setProperty('--smc-tl-dx', `${f.tl.dx}px`);
    st.setProperty('--smc-def-s', String(f.def.scale));
    st.setProperty('--smc-def-dx', `${f.def.dx}px`);
    st.setProperty('--smc-def-top', `${f.def.top}px`);
    this.tlPanel.classList.toggle('smc-tl-compact', f.tl.compact);
    this.glass?.setFit(f.glass, f.armDy);
    this.v.aimX = 1e9;   // the aim marker offset is divided by the crosshair group's scale: place it again
    this.placeAux(false);   // [C85 QA fix]
    this.onRefit?.(o, f);   // [C65] the rear view frame keeps clear of the new layout (Arena -> ArenaView.setRearLayout)
  }

  /**
   * [C85 QA fix] Rows the torso / legs slots need under the crosshair: one per slot with a weapon, + the howitzer's
   * "impact in" line when a slot holds a shell weapon. 0 = no slot weapons (no rows, no box).
   */
  auxRowCount() {
    const p = this.sim.player;
    let n = 0, shell = false;
    for (let k = 0; k < AUX_SLOTS; k++) {
      const w = auxWeaponOf(p, k);
      if (!w && !activeOf(this.sim.world.act, p, k)) continue;   // [C86] an ability slot has its row too
      n++;
      if (w && w.behavior === AUX_KIND.SHELL) shell = true;
    }
    return n + (shell ? 1 : 0);
  }

  /**
   * [C85 QA fix] Places the slot rows for the current fit and energy triangle (fitAuxBox: under the crosshair group, or
   * above it when the triangle + its icons would be under them). Resize / level change / triangle move only.
   * @param {boolean} notify  tell onRefit when the rows moved (a triangle move outside refit)
   */
  placeAux(notify) {
    this.auxTriVersion = this.instruments.triVersion;
    const used = this.defense?.slotUsed ?? null;
    if (used) this.auxSlotSeq = used.seq;
    if (!this.sized) return;
    const f = this.fit;
    fitAuxBox(this.fitIn, f, this.instruments.triRect);
    let on = f.boxes.aux.on;
    let auxTop = f.auxTop;
    // [v48 QA fix] Defense: a shown slot box (build bar, upgrade tab, work box, prompt; HudDefense.placeSlot) takes the
    // band under the crosshair group - the rows move just under it, or hide while it is shown when they would not fit
    // above the band's bottom (small views). boxes.aux keeps the fit's place (the slot boxes are placed from it).
    if (on && used?.on) {
      const A = f.boxes.aux, gap = this.cfg.fit.gapPx;
      if (A.y0 < used.y1 + gap && A.y1 + gap > used.y0) {
        const y0 = used.y1 + gap;
        if (y0 + (A.y1 - A.y0) <= used.limit) auxTop = y0 - this.fitIn.h / 2;
        else on = false;
      }
    }
    const top = on ? auxTop / f.s : NaN;   // inside the crosshair group (scaled by s)
    const moved = top !== this.auxTop && !(Number.isNaN(top) && Number.isNaN(this.auxTop));
    this.auxBox.style.display = on ? '' : 'none';
    if (on) this.auxBox.style.top = `${top}px`;
    this.auxTop = top;
    if (notify && moved) this.onRefit?.(this.fitIn, f);
  }

  /**
   * [C32] HUD level routing: 'full' = instruments on the cockpit screens (mask console), today's twist panel and arm
   * boxes; 'light' / 'clear' = the glass HUD shows heading / legs, heat, shield, triangle, sonar and both arms, so the
   * DOM twist panel and arm boxes hide and the triangle's hit area moves onto the glass.
   * @param {string} level             'full' | 'light' | 'clear'
   * @param {{ glow: string }} glass   the faction's glass style
   */
  setHudLevel(level, glass) {
    const onGlass = level !== 'full';
    // [C37] the glass variant follows the cockpit layout (glass.layout -> COCKPIT_LAYOUTS[..].glass); another style
    // (cockpit set switch) rebuilds it
    if (this.glass && (!onGlass || glass !== this.glassStyle)) {
      this.glass.dispose();
      this.glass = null;
    }
    if (onGlass && !this.glass) {
      const kind = COCKPIT_LAYOUTS[glass?.layout]?.glass;
      const Variant = kind === 'venus' ? GlassHudVenus : kind === 'mercury' ? GlassHudMercury
        : kind === 'mars' ? GlassHudMars : GlassHud;   // [C41] mercury, [C44] mars
      this.glass = new Variant(this.root, this.t, this.sim, this.cfg, glass, qualityTier(effectScale()));
      this.glass.setScale(this.scale, this.textScale);   // [C38]
    }
    this.glassStyle = onGlass ? glass : null;
    this.instruments.setGlass(this.glass);
    this.tcPanel.style.display = onGlass ? 'none' : '';
    for (const a of this.arms) a.box.style.display = onGlass ? 'none' : '';
    // [C38] the 'cockpit' crosshair colour follows the glass glow of the cockpit in use (any level)
    const glow = glass?.glow ?? COCKPIT_DATA.glass.glow;
    if (glow !== this.glow) { this.glow = glow; this.drawCrosshair(); }
    this.alerts.setLevel(level);   // [C59] 'clear' = critical strips only
    this.alerts.setGlow(glow);     // [C59] info strips in the cockpit's glass colour
    // [C46] the fit depends on the level (glass or console), the cockpit layout and the control target shape
    this.fitIn.level = level;
    this.fitIn.cockpit = glass?.layout ?? COCKPIT_DATA.layout;
    this.fitIn.ring = glass?.ring ?? COCKPIT_DATA.glass.ring;
    this.refit();
  }

  /**
   * [C38] HUD look from settings.controls: size (hudScale: the DOM HUD by CSS variables, the glass HUD by setScale),
   * crosshair shape and colour. Call at the start and on a settings change (it touches the DOM only when a value changed).
   * [C46] The DOM HUD size = view factor x hudScale (refit); the glass keeps hudScale (it follows the view by itself).
   * @param {{ hudScale?: number, crosshair?: string, crosshairColor?: string }} controls
   */
  setLook(controls) {
    const R = CONTROLS_RANGES.hudScale;
    const raw = Number.isFinite(controls.hudScale) ? controls.hudScale : CONTROLS_DEFAULTS.hudScale;
    const s = Math.min(R.max, Math.max(R.min, raw));
    if (s !== this.scale) {
      this.scale = s;
      this.textScale = Math.max(s, HUD_SCALE.minTextScale);
      this.glass?.setScale(s, this.textScale);
      this.fitIn.hudScale = s;
      this.refit();
    }
    this.crosshair = controls.crosshair ?? CONTROLS_DEFAULTS.crosshair;
    this.crosshairColor = controls.crosshairColor ?? CONTROLS_DEFAULTS.crosshairColor;
    this.drawCrosshair();
  }

  /** [C65] HUD colour in effect (the crosshair colour; 'cockpit' = the cockpit's glass glow): the rear view frame */
  get lookColor() {
    return CROSSHAIR_COLOR_VALUES[this.crosshairColor] ?? this.glow ?? COCKPIT_DATA.glass.glow;
  }

  /** [C38] Crosshair markup of the chosen shape in the resolved colour (only when one of them changed) */
  drawCrosshair() {
    const shape = this.crosshair ?? CONTROLS_DEFAULTS.crosshair;
    const color = CROSSHAIR_COLOR_VALUES[this.crosshairColor] ?? this.glow;
    const key = `${shape}|${color}`;
    if (key === this.crossKey) return;
    this.crossKey = key;
    this.crossShape.innerHTML = crosshairSvg(shape, color);
  }

  statRow(parent, label) {
    const row = el('div', 'smc-row', parent);
    el('span', 'smc-label', row, label);
    return el('span', '', row, '');
  }

  /** Forget cached values (new round) */
  reset() {
    this.v = { hp: -1, hpFill: -1, legs: 1e9, alive: -1, kills: -1, acc: -1, time: -1,
      aimX: 1e9, aimY: 1e9, aimOn: null, hint: null, lock: -1, lockStep: -1, spectate: null, left: -1, lockLabel: '' };
    this.lockLabel.textContent = '';
    this.lockLabel.classList.remove('smc-on');
    this.spectateBox.classList.remove('smc-on');
    this.root.classList.remove('smc-spectating');
    this.lockRing.removeAttribute('data-state');
    this.instruments?.reset();
    this.glass?.reset();   // [C32]
    for (const a of this.arms) {
      a.fillV = -1; a.stateV = -1; a.ammoV = -1; a.blockedV = null;
      a.box.classList.remove('smc-lost', 'smc-blocked');
    }
    this.hitTimer = 0;
    this.damageTimer = 0;
    this.beamInGate = 0;
    this.beamOutGate = 0;
    this.hitMark.classList.remove('smc-on', 'smc-kill', 'smc-weak');
    this.damage.classList.remove('smc-on');
    this.combat?.reset();
    this.defense?.reset();   // [C25]
    this.reinforce?.reset(); // [C67]
    this.steelfront?.reset();   // [C123]
    this.mission?.reset();   // [C92]
    this.alerts?.reset();    // [C59]
  }

  /**
   * [C16] Labels per mech index shown beside the lock ring while that mech is being locked / locked (network: "pilot · lv. N"
   * of the humans, '' = none, e.g. bots). null = no labels (single player). Monster locks (Defense) never match an index.
   */
  setLockLabels(labels) {
    this.lockLabels = Array.isArray(labels) ? labels.map((s) => (typeof s === 'string' ? s : '')) : null;
    this.v.lockLabel = null;   // re-evaluated on the next update
  }

  /** [C82] Co-op pilot names over the other humans' mechs (per mech index, '' = none): HudCombat.setNameplates */
  setNameplates(names) {
    this.combat.setNameplates(names);
  }

  /**
   * [C67] The own mech came back in another loadout (team deathmatch respawn, QA C67): weapon names by the crosshair, the
   * console instruments and the glass HUD read its arms again; the glass fit follows the longest name. Rare (a respawn).
   */
  refreshLoadout() {
    const p = this.sim.player;
    for (let i = 0; i < this.arms.length && i < p.arms.length; i++) {
      const a = this.arms[i];
      a.name.textContent = hudWeaponName(p.arms[i].weapon, 'frame');
      a.fillV = -1; a.stateV = -1; a.ammoV = -1; a.blockedV = null;
    }
    this.instruments.painter?.refreshArmLabels(this.sim);
    this.glass?.refreshArmLabels?.(this.sim);
    this.fitIn.armChars = this.arms.reduce((m, a) => Math.max(m, a.name.textContent.length), 0);
    this.fitIn.auxRows = this.auxRowCount();   // [C85 QA fix] the new loadout's slot weapons
    this.refit();
  }

  /** [C20] Spectator banner: name of the watched mech's pilot, null = not watching (call on change only is fine) */
  setSpectate(name) {
    const v = this.v;
    if (name === v.spectate) return;
    v.spectate = name;
    const on = typeof name === 'string';
    if (on) this.spectateName.textContent = this.t('arena.spectate.watching', { name });
    this.spectateBox.classList.toggle('smc-on', on);
    this.root.classList.toggle('smc-spectating', on);
  }

  /** Hit marker; kill wins over [C61] weak (a monster's weak spot), weak over a plain hit (none is downgraded while it shows) */
  showHit(kill, weak = false) {
    const cl = this.hitMark.classList;
    if (kill) {
      this.hitTimer = this.cfg.hitMarkerSeconds * this.cfg.killMarkerFactor;
      cl.remove('smc-weak');
      cl.add('smc-on', 'smc-kill');
    } else if (cl.contains('smc-kill')) {
      // keep the kill marker
    } else if (weak) {
      this.hitTimer = this.cfg.hitMarkerSeconds * this.cfg.weakMarkerFactor;
      cl.add('smc-on', 'smc-weak');
    } else if (!cl.contains('smc-weak')) {
      this.hitTimer = this.cfg.hitMarkerSeconds;
      cl.add('smc-on');
    }
  }

  onEvent(e) {
    const me = this.sim.playerIndex;
    // laser beam hits come every tick: let one through per beamRepeatSeconds, separately for beams on me / by me
    if ((e.f & EV_FLAG.BEAM) && (e.type === EV.HIT_MECH || e.type === EV.HIT_TARGET || e.type === EV.HIT_MONSTER)) {
      const incoming = e.type === EV.HIT_MECH && e.a === me;
      if (incoming) {
        if (this.beamInGate > 0) return;
        this.beamInGate = this.cfg.beamRepeatSeconds;
      } else if (e.d === me) {
        if (this.beamOutGate > 0) return;
        this.beamOutGate = this.cfg.beamRepeatSeconds;
      } else return;   // beams between other mechs: nothing on the HUD
    }
    switch (e.type) {
      case EV.HIT_TARGET: if (e.d === me) this.showHit(false); break;
      case EV.TARGET_DESTROYED: if (e.d === me) this.showHit(true); break;
      case EV.HIT_MECH:
        if (e.a === me) {
          this.damageTimer = this.cfg.damageFlashSeconds;
          this.damage.classList.add('smc-on');
        } else if (e.d === me) this.showHit(false);
        break;
      case EV.MECH_DESTROYED: if (e.d === me && e.a !== me) this.showHit(true); break;
      case EV.HIT_MONSTER: if (e.d === me) this.showHit(false, (e.f & EV_FLAG.WEAK) !== 0); break;   // [C25], [C61] weak spot
      case EV.MONSTER_KILLED: if (e.d === me) this.showHit(true); break;
      default: break;
    }
    this.combat.onEvent(e);
    this.defense?.onEvent(e);
    this.reinforce?.onEvent(e);   // [C67]
    this.steelfront?.onEvent(e);   // [C123]
  }

  /**
   * @param {number} dt         frame seconds
   * @param {object} aim        { twist (predicted), torsoYaw (view yaw), markerX, markerY (px from the crosshair), showHint,
   *                            energy (PlayerController.energy: the split target for the triangle) }
   * @param {Array} [markers]   ArenaView.markers (enemy markers, per mech index)
   */
  update(dt, aim, markers) {
    const sim = this.sim;
    const p = sim.player;
    const v = this.v;

    if (this.beamInGate > 0) this.beamInGate -= dt;
    if (this.beamOutGate > 0) this.beamOutGate -= dt;
    if (this.hitTimer > 0) {
      this.hitTimer -= dt;
      if (this.hitTimer <= 0) this.hitMark.classList.remove('smc-on', 'smc-kill', 'smc-weak');
    }
    if (this.damageTimer > 0) {
      this.damageTimer -= dt;
      if (this.damageTimer <= 0) this.damage.classList.remove('smc-on');
    }

    const PERCENT = this.cfg.percent;
    const hp = Math.ceil(p.hp);
    if (hp !== v.hp) { v.hp = hp; this.hpText.textContent = hp; }
    const hpFill = Math.round((p.hp / p.maxHp) * PERCENT);
    if (hpFill !== v.hpFill) { v.hpFill = hpFill; this.hpFill.style.transform = `scaleX(${hpFill / PERCENT})`; }

    if (aim.energy) this.instruments.update(aim.torsoYaw, aim.energy);
    this.glass?.update(aim, markers, performance.now());   // [C32]
    // [C85 QA fix] the energy triangle was placed again (console layout / glass): the slot rows keep clear of it
    if (this.instruments.triVersion !== this.auxTriVersion) this.placeAux(true);

    // lock ring: progress while locking, full + coloured when locked (data-state = LOCK value)
    if (this.hasLock) {
      const st = p.lockState;
      if (st !== v.lock) { v.lock = st; this.lockRing.dataset.state = String(st); }
      const w = lockWeapon(p);
      const steps = this.cfg.lockRingSteps;
      const step = w && st !== LOCK.NONE ? Math.round((p.lockProgress / w.lockTime) * steps) : 0;
      if (step !== v.lockStep) {
        v.lockStep = step;
        this.lockRing.style.setProperty('--p', `${(step / steps) * PERCENT}%`);
      }
      // [C16] who is being locked (network pilots); DOM only when the text changes
      const label = this.lockLabels && st !== LOCK.NONE ? (this.lockLabels[p.lockTarget] ?? '') : '';
      if (label !== v.lockLabel) {
        v.lockLabel = label;
        this.lockLabel.textContent = label;
        this.lockLabel.classList.toggle('smc-on', label !== '');
      }
    }

    // legs marker: where the legs point relative to the torso (= view direction)
    const half = this.cfg.twistIndicatorPx / 2;
    const legs = Math.round((aim.twist / p.def.twistMax) * half);
    if (legs !== v.legs) { v.legs = legs; this.legsMark.style.transform = `translateX(${legs}px)`; }

    // duel: enemies standing / total; targets: targets standing / total
    // [C94 QA] campaign: neutral sides (mech.neutral, sides.js) fight each other, not the player - not counted as enemies
    const alive = !this.duel ? sim.targetsAlive() : sim.campaign ? hostileMechs(sim, true) : sim.enemiesAlive();
    if (alive !== v.alive) {
      v.alive = alive;
      this.statTargets.textContent = `${alive} / ${!this.duel ? sim.targets.length : sim.campaign ? hostileMechs(sim, false) : sim.enemiesTotal()}`;
    }
    // [C15] targets counted apart from mech kills; [C25] monsters too
    const kills = sim.stats.kills + (sim.stats.targetsDestroyed ?? 0) + (sim.stats.monsterKills ?? 0);
    if (kills !== v.kills) {
      v.kills = kills;
      // mission goal (block C8): "3 / 6"
      const goal = sim.match.goalKills;
      this.statKills.textContent = goal > 0 ? `${Math.min(kills, goal)} / ${goal}` : kills;
    }
    const acc = Math.round(sim.accuracy() * PERCENT);
    if (acc !== v.acc) { v.acc = acc; this.statAcc.textContent = `${acc} %`; }
    const secs = Math.floor(sim.roundSeconds());
    if (secs !== v.time) { v.time = secs; this.statTime.textContent = formatTime(secs, this.cfg.secondsPerMinute); }
    if (this.statLeft) {
      const left = Math.ceil(sim.timeLeft());
      if (left !== v.left) { v.left = left; this.statLeft.textContent = formatTime(left, this.cfg.secondsPerMinute); }
    }

    for (let i = 0; i < this.arms.length; i++) this.updateArm(this.arms[i], p.arms[i], p.overheated);
    this.combat.update(dt, aim.torsoYaw, markers);
    this.defense?.update(dt, aim.torsoYaw, markers);   // [C25]
    // [v48 QA fix] a Defense slot box was shown / hidden / placed again: the slot rows keep clear of it (no refit)
    if (this.defense && this.defense.slotUsed.seq !== this.auxSlotSeq) this.placeAux(false);
    this.reinforce?.update();   // [C67]
    this.steelfront?.update(dt);   // [C123]
    this.mission?.update(dt, aim.torsoYaw);   // [C92]
    this.alerts.update(dt);   // [C59]
    this.#deepWaterWarning(p);   // [C106]
    if (this.defense || this.reinforce) {   // [C25] spawn protection after a respawn: the armour bar blinks (C67: TDM too)
      const prot = (p.protect ?? 0) > 0;
      if (prot !== v.protect) { v.protect = prot; this.hpFill.parentElement.classList.toggle('smc-def-protect', prot); }
    }

    const minPx = this.cfg.aimMarkerMinPx;
    const aimOn = Math.abs(aim.markerX) >= minPx || Math.abs(aim.markerY) >= minPx;
    if (aimOn !== v.aimOn) { v.aimOn = aimOn; this.aimMark.style.visibility = aimOn ? 'visible' : 'hidden'; }
    if (aimOn) {
      const ax = Math.round(aim.markerX), ay = Math.round(aim.markerY);
      if (ax !== v.aimX || ay !== v.aimY) {
        v.aimX = ax; v.aimY = ay;
        // [C38] screen px inside the scaled crosshair group: divided by its scale ([C46] view x HUD size, fit.s) so the
        // marker stays on its point
        const s = this.fit.s;
        this.aimMark.style.transform = `translate(${ax / s}px, ${ay / s}px)`;
      }
    }
    if (aim.showHint !== v.hint) {
      v.hint = aim.showHint;
      this.hint.classList.toggle('smc-on', aim.showHint);
      this.alerts.setHint(aim.showHint);   // [C59] alert strips / banner do not cross the take-control hint
    }
    // [C46] touch became active (first touch): the control targets / buttons appear, lay the HUD out again
    if (this.input && this.input.touchActive !== this.fitTouch) this.refit();
  }

  /**
   * [C106] Island map: the own mech within water.warnWidth of its deep-water boundary shows the alert strip
   * alert.deepWater (refreshed every frame while there, it fades out after leaving). View only: the simulation's
   * boundary (barriers.js clampToIsland) and the network know nothing of it. No allocation.
   */
  #deepWaterWarning(p) {
    const w = this.sim.world.arena.water;
    if (!w || w.warnWidth <= 0 || !p.alive) return;
    const lim = deepRadiusAt(w, p.x, p.z) - this.sim.rules.mech.radius - w.warnWidth;   // [C134] the irregular edge
    if (p.x * p.x + p.z * p.z >= lim * lim) this.alerts.show(MAP_WATER_WARNING.alertId, MAP_WATER_WARNING.alertClass, false);
  }

  updateArm(view, arm, overheated) {
    const w = arm.weapon;
    const PERCENT = this.cfg.percent;
    let fill;
    let state;
    if (!arm.alive) { fill = 0; state = ARM_STATE.DESTROYED; }
    else if (arm.reloadTimer > 0) { fill = 1 - arm.reloadTimer / w.reloadTime; state = ARM_STATE.RELOADING; }
    else if (overheated) { fill = 0; state = ARM_STATE.OVERHEATED; }
    else {
      // laser (no fire interval): full while ready
      fill = w.fireInterval > 0 ? 1 - Math.max(0, arm.cooldown) / w.fireInterval : 1;
      state = ARM_STATE.READY;
    }
    const f = Math.round(fill * PERCENT);
    if (f !== view.fillV) { view.fillV = f; view.fill.style.transform = `scaleX(${f / PERCENT})`; }
    const ammo = w.magazine > 0 ? arm.ammo : -1;
    if (state !== view.stateV || ammo !== view.ammoV) {
      const t = this.t;
      if (state === ARM_STATE.DESTROYED) view.state.textContent = t(weaponLostKey(this.sim.player));   // [C60 QA] broken in Defense
      else if (state === ARM_STATE.RELOADING) view.state.textContent = t('arena.hud.reloading');
      else if (state === ARM_STATE.OVERHEATED) view.state.textContent = t('arena.hud.overheat');
      else view.state.textContent = ammo >= 0 ? `${t('arena.hud.ready')} ${ammo}` : t('arena.hud.ready');
      if ((state === ARM_STATE.DESTROYED) !== (view.stateV === ARM_STATE.DESTROYED)) {
        view.box.classList.toggle('smc-lost', state === ARM_STATE.DESTROYED);
      }
      view.stateV = state; view.ammoV = ammo;
    }
    const blocked = state === ARM_STATE.OVERHEATED;
    if (blocked !== view.blockedV) { view.blockedV = blocked; view.box.classList.toggle('smc-blocked', blocked); }
  }

  dispose() {
    this.alerts.dispose();     // [C59]
    this.defense?.dispose();   // [C25] (its elements live in this root / the crosshair)
    this.reinforce?.dispose(); // [C67]
    this.steelfront?.dispose();   // [C123]
    this.mission?.dispose();   // [C92]
    this.glass?.dispose();     // [C32]
    this.glass = null;
    this.instruments.dispose();
    this.combat.dispose();     // [C82] name tags
    this.root.remove();
  }
}

/** [C94 QA] Campaign: mechs hostile to the player (not its team, not a neutral side); alive = standing in the match now */
function hostileMechs(sim, alive) {
  const team = sim.player.team;
  let n = 0;
  for (let i = 0; i < sim.mechs.length; i++) {
    const m = sim.mechs[i];
    if (m.team === team || m.neutral === true) continue;
    if (!alive || (m.alive && m.offstage !== true)) n++;
  }
  return n;
}

function formatTime(secs, secondsPerMinute) {
  const m = Math.floor(secs / secondsPerMinute);
  const s = secs % secondsPerMinute;
  return `${m}:${s < 10 ? '0' : ''}${s}`;
}
