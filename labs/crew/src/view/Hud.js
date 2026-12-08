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
import { COCKPIT_LAYOUTS, DEFENSE_HUD, COCKPIT_DATA, CONTROLS_DEFAULTS, CONTROLS_RANGES, CROSSHAIR_COLOR_VALUES, CROSSHAIR_SHAPES, HUD_SCALE } from '../config.js';
import { crosshairSvg } from './arenaStyles.js';   // [C38] crosshair shapes
import { GlassHud } from './cockpit/GlassHud.js';   // [C32] HUD levels light / clear: instruments on the visor glass
import { GlassHudVenus } from './cockpit/GlassHudVenus.js';   // [C37] the Venus variant (layout venus)
import { GlassHudMercury } from './cockpit/GlassHudMercury.js';   // [C41] the Mercury variant (layout mercury)
import { GlassHudMars } from './cockpit/GlassHudMars.js';   // [C44] the Mars variant (layout mars)
import { qualityTier } from './cockpit/screens.js';
import { effectScale } from '../core/Graphics.js';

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
    this.aimMark = el('div', 'smc-aim', cross);
    this.hitMark = el('div', 'smc-hitmark', cross);
    // side by the mount (an empty mount leaves its side empty), not by the arm's place in the list
    this.arms = sim.player.arms.map((arm) => {
      const box = el('div', `smc-arm ${arm.mount.index === 0 ? 'smc-arm-l' : 'smc-arm-r'}`, cross);
      // name by the weapon type, not the id (workshop weapons are w_<Set>, block C6)
      const label = cfg.weaponLabelByType[arm.weapon.type] ?? cfg.weaponLabelFallback;
      const name = el('div', '', box, t(`arena.weapon.${label}`));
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
    this.combat = new HudCombat(this.instruments.schematicSlot, cross, root, t, sim, cfg);
    // [C25] Defense: its own panel; no enemy mechs to count (the row is hidden), kills = monster kills
    this.defense = sim.defense ? new HudDefense(root, cross, t, sim, cfg, DEFENSE_HUD) : null;
    if (this.defense) this.statTargets.parentElement.style.display = 'none';

    this.hitTimer = 0;
    this.damageTimer = 0;
    this.reset();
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
  }

  /**
   * [C38] HUD look from settings.controls: size (hudScale: the DOM HUD by CSS variables, the glass HUD by setScale),
   * crosshair shape and colour. Call at the start and on a settings change (it touches the DOM only when a value changed).
   * @param {{ hudScale?: number, crosshair?: string, crosshairColor?: string }} controls
   */
  setLook(controls) {
    const R = CONTROLS_RANGES.hudScale;
    const raw = Number.isFinite(controls.hudScale) ? controls.hudScale : CONTROLS_DEFAULTS.hudScale;
    const s = Math.min(R.max, Math.max(R.min, raw));
    if (s !== this.scale) {
      this.scale = s;
      this.textScale = Math.max(s, HUD_SCALE.minTextScale);
      const st = this.root.style;
      st.setProperty('--smc-hud-s', String(s));
      st.setProperty('--smc-hud-t', String(this.textScale));
      st.setProperty('--smc-hud-tc', String(this.textScale / s));
      this.glass?.setScale(s, this.textScale);
      this.v.aimX = 1e9;   // the aim marker offset is divided by the scale: place it again
    }
    this.crosshair = controls.crosshair ?? CONTROLS_DEFAULTS.crosshair;
    this.crosshairColor = controls.crosshairColor ?? CONTROLS_DEFAULTS.crosshairColor;
    this.drawCrosshair();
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
      aimX: 1e9, aimY: 1e9, aimOn: null, hint: null, lock: -1, lockStep: -1, spectate: null, left: -1 };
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
    this.hitMark.classList.remove('smc-on', 'smc-kill');
    this.damage.classList.remove('smc-on');
    this.combat?.reset();
    this.defense?.reset();   // [C25]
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

  showHit(kill) {
    if (kill) {
      this.hitTimer = this.cfg.hitMarkerSeconds * this.cfg.killMarkerFactor;
      this.hitMark.classList.add('smc-on', 'smc-kill');
    } else if (!this.hitMark.classList.contains('smc-kill')) {
      this.hitTimer = this.cfg.hitMarkerSeconds;
      this.hitMark.classList.add('smc-on');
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
      case EV.HIT_MONSTER: if (e.d === me) this.showHit(false); break;      // [C25]
      case EV.MONSTER_KILLED: if (e.d === me) this.showHit(true); break;
      default: break;
    }
    this.combat.onEvent(e);
    this.defense?.onEvent(e);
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
      if (this.hitTimer <= 0) this.hitMark.classList.remove('smc-on', 'smc-kill');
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
    }

    // legs marker: where the legs point relative to the torso (= view direction)
    const half = this.cfg.twistIndicatorPx / 2;
    const legs = Math.round((aim.twist / p.def.twistMax) * half);
    if (legs !== v.legs) { v.legs = legs; this.legsMark.style.transform = `translateX(${legs}px)`; }

    // duel: enemies standing / total; targets: targets standing / total
    const alive = this.duel ? sim.enemiesAlive() : sim.targetsAlive();
    if (alive !== v.alive) {
      v.alive = alive;
      this.statTargets.textContent = `${alive} / ${this.duel ? sim.enemiesTotal() : sim.targets.length}`;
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
    if (this.defense) {   // [C25] spawn protection after a respawn: the armour bar blinks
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
        // [C38] screen px inside the scaled crosshair group: divided by the HUD size so the marker stays on its point
        this.aimMark.style.transform = `translate(${ax / this.scale}px, ${ay / this.scale}px)`;
      }
    }
    if (aim.showHint !== v.hint) { v.hint = aim.showHint; this.hint.classList.toggle('smc-on', aim.showHint); }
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
      if (state === ARM_STATE.DESTROYED) view.state.textContent = t('arena.hud.weaponDestroyed');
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
    this.defense?.dispose();   // [C25] (its elements live in this root / the crosshair)
    this.glass?.dispose();     // [C32]
    this.glass = null;
    this.instruments.dispose();
    this.root.remove();
  }
}

function formatTime(secs, secondsPerMinute) {
  const m = Math.floor(secs / secondsPerMinute);
  const s = secs % secondsPerMinute;
  return `${m}:${s < 10 ? '0' : ''}${s}`;
}
