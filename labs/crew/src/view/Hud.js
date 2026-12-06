// STEEL MEN: Crew - DOM instruments over the world (PoC; later real cockpit instruments). Only the top and the centre
// of the screen: HP + round stats (top left), heat + torso / legs indicator (top centre), crosshair with the aim-target
// marker, hit marker and the arm status beside it. Nothing important sits under the thumbs.
// DOM is touched only when a shown value changes (no per-frame layout / string churn).

import { EV } from '../sim/events.js';
import { el } from './dom.js';

const SECONDS_PER_MINUTE = 60;
const PERCENT = 100;

export class Hud {
  /**
   * @param {HTMLElement} parent  arena root
   * @param {(key: string, params?: object) => string} t
   * @param {object} sim          ArenaSim
   * @param {object} cfg          ARENA_HUD
   */
  constructor(parent, t, sim, cfg) {
    this.sim = sim;
    this.cfg = cfg;
    this.t = t;
    const root = el('div', 'smc-hud', parent);
    this.root = root;

    // top left: HP + stats
    const tl = el('div', 'smc-panel smc-tl', root);
    const hpRow = el('div', 'smc-row', tl);
    el('span', 'smc-label', hpRow, t('arena.hud.hp'));
    this.hpText = el('span', '', hpRow, '');
    const hpBar = el('div', 'smc-bar smc-hp', tl);
    this.hpFill = el('div', 'smc-fill', hpBar);
    this.statTargets = this.statRow(tl, t('arena.hud.targets'));
    this.statKills = this.statRow(tl, t('arena.hud.kills'));
    this.statAcc = this.statRow(tl, t('arena.hud.accuracy'));
    this.statTime = this.statRow(tl, t('arena.hud.time'));

    // top centre: heat + torso / legs
    const tc = el('div', 'smc-panel smc-tc', root);
    this.heatBox = el('div', 'smc-heat', tc);
    const heatRow = el('div', 'smc-row', this.heatBox);
    el('span', 'smc-label', heatRow, t('arena.hud.heat'));
    el('span', 'smc-heat-warn', heatRow, t('arena.hud.overheat'));
    this.heatText = el('span', '', heatRow, '');
    const heatBar = el('div', 'smc-bar', this.heatBox);
    this.heatFill = el('div', 'smc-fill', heatBar);
    el('div', 'smc-label', tc, t('arena.hud.legs'));
    this.twistBox = el('div', 'smc-twist', tc);
    this.twistBox.style.width = `${cfg.twistIndicatorPx}px`;
    el('div', 'smc-twist-torso', this.twistBox);
    this.legsMark = el('div', 'smc-twist-legs', this.twistBox);

    // crosshair
    const cross = el('div', 'smc-cross', root);
    el('div', 'smc-cross-ring', cross);
    el('div', 'smc-cross-dot', cross);
    this.aimMark = el('div', 'smc-aim', cross);
    this.hitMark = el('div', 'smc-hitmark', cross);
    this.arms = sim.player.arms.map((arm, i) => {
      const box = el('div', `smc-arm ${i === 0 ? 'smc-arm-l' : 'smc-arm-r'}`, cross);
      const name = el('div', '', box, t(`arena.weapon.${arm.weapon.id}`));
      const bar = el('div', 'smc-bar', box);
      const fill = el('div', 'smc-fill', bar);
      const state = el('div', '', box, '');
      return { box, name, fill, state, fillV: -1, stateV: -1, ammoV: -1, blockedV: null };
    });

    this.damage = el('div', 'smc-damage', root);
    this.hint = el('div', 'smc-hint', root, t('arena.hud.clickToAim'));

    this.hitTimer = 0;
    this.damageTimer = 0;
    this.reset();
  }

  statRow(parent, label) {
    const row = el('div', 'smc-row', parent);
    el('span', 'smc-label', row, label);
    return el('span', '', row, '');
  }

  /** Forget cached values (new round) */
  reset() {
    this.v = { hp: -1, hpFill: -1, heat: -1, heatFill: -1, hot: null, legs: 1e9, alive: -1, kills: -1, acc: -1, time: -1,
      aimX: 1e9, aimY: 1e9, aimOn: null, hint: null };
    for (const a of this.arms) { a.fillV = -1; a.stateV = -1; a.ammoV = -1; a.blockedV = null; }
    this.hitTimer = 0;
    this.damageTimer = 0;
    this.hitMark.classList.remove('smc-on', 'smc-kill');
    this.damage.classList.remove('smc-on');
  }

  onEvent(e) {
    if (e.type === EV.HIT_TARGET) {
      this.hitTimer = this.cfg.hitMarkerSeconds;
      this.hitMark.classList.add('smc-on');
    } else if (e.type === EV.TARGET_DESTROYED) {
      this.hitTimer = this.cfg.hitMarkerSeconds * this.cfg.killMarkerFactor;
      this.hitMark.classList.add('smc-on', 'smc-kill');
    } else if (e.type === EV.PLAYER_HIT) {
      this.damageTimer = this.cfg.damageFlashSeconds;
      this.damage.classList.add('smc-on');
    }
  }

  /**
   * @param {number} dt         frame seconds
   * @param {object} aim        { twist (predicted), markerX, markerY (px from the crosshair), showHint }
   */
  update(dt, aim) {
    const sim = this.sim;
    const p = sim.player;
    const v = this.v;

    if (this.hitTimer > 0) {
      this.hitTimer -= dt;
      if (this.hitTimer <= 0) this.hitMark.classList.remove('smc-on', 'smc-kill');
    }
    if (this.damageTimer > 0) {
      this.damageTimer -= dt;
      if (this.damageTimer <= 0) this.damage.classList.remove('smc-on');
    }

    const hp = Math.ceil(p.hp);
    if (hp !== v.hp) { v.hp = hp; this.hpText.textContent = hp; }
    const hpFill = Math.round((p.hp / p.maxHp) * PERCENT);
    if (hpFill !== v.hpFill) { v.hpFill = hpFill; this.hpFill.style.transform = `scaleX(${hpFill / PERCENT})`; }

    const heatMax = sim.world.heat.max;
    const heatPct = Math.round((p.heat / heatMax) * PERCENT);
    if (heatPct !== v.heatFill) {
      v.heatFill = heatPct;
      this.heatFill.style.transform = `scaleX(${heatPct / PERCENT})`;
      this.heatText.textContent = `${heatPct} %`;
    }
    if (p.overheated !== v.hot) { v.hot = p.overheated; this.heatBox.classList.toggle('smc-hot', p.overheated); }

    // legs marker: where the legs point relative to the torso (= view direction)
    const half = this.cfg.twistIndicatorPx / 2;
    const legs = Math.round((aim.twist / sim.world.mech.twistMax) * half);
    if (legs !== v.legs) { v.legs = legs; this.legsMark.style.transform = `translateX(${legs}px)`; }

    const alive = sim.targetsAlive();
    if (alive !== v.alive) { v.alive = alive; this.statTargets.textContent = `${alive} / ${sim.targets.length}`; }
    const kills = sim.stats.kills;
    if (kills !== v.kills) { v.kills = kills; this.statKills.textContent = kills; }
    const acc = Math.round(sim.accuracy() * PERCENT);
    if (acc !== v.acc) { v.acc = acc; this.statAcc.textContent = `${acc} %`; }
    const secs = Math.floor(sim.roundSeconds());
    if (secs !== v.time) { v.time = secs; this.statTime.textContent = formatTime(secs); }

    for (let i = 0; i < this.arms.length; i++) this.updateArm(this.arms[i], p.arms[i], p.overheated);

    const minPx = this.cfg.aimMarkerMinPx;
    const aimOn = Math.abs(aim.markerX) >= minPx || Math.abs(aim.markerY) >= minPx;
    if (aimOn !== v.aimOn) { v.aimOn = aimOn; this.aimMark.style.visibility = aimOn ? 'visible' : 'hidden'; }
    if (aimOn) {
      const ax = Math.round(aim.markerX), ay = Math.round(aim.markerY);
      if (ax !== v.aimX || ay !== v.aimY) {
        v.aimX = ax; v.aimY = ay;
        this.aimMark.style.transform = `translate(${ax}px, ${ay}px)`;
      }
    }
    if (aim.showHint !== v.hint) { v.hint = aim.showHint; this.hint.classList.toggle('smc-on', aim.showHint); }
  }

  updateArm(view, arm, overheated) {
    const w = arm.weapon;
    let fill;
    let state;
    if (arm.reloadTimer > 0) { fill = 1 - arm.reloadTimer / w.reloadTime; state = 1; }
    else if (overheated) { fill = 0; state = 2; }
    else { fill = 1 - Math.max(0, arm.cooldown) / w.fireInterval; state = 0; }
    const f = Math.round(fill * PERCENT);
    if (f !== view.fillV) { view.fillV = f; view.fill.style.transform = `scaleX(${f / PERCENT})`; }
    const ammo = w.magazine > 0 ? arm.ammo : -1;
    if (state !== view.stateV || ammo !== view.ammoV) {
      view.stateV = state; view.ammoV = ammo;
      const t = this.t;
      if (state === 1) view.state.textContent = t('arena.hud.reloading');
      else if (state === 2) view.state.textContent = t('arena.hud.overheat');
      else view.state.textContent = ammo >= 0 ? `${t('arena.hud.ready')} ${ammo}` : t('arena.hud.ready');
    }
    const blocked = state === 2;
    if (blocked !== view.blockedV) { view.blockedV = blocked; view.box.classList.toggle('smc-blocked', blocked); }
  }

  dispose() {
    this.root.remove();
  }
}

function formatTime(secs) {
  const m = Math.floor(secs / SECONDS_PER_MINUTE);
  const s = secs % SECONDS_PER_MINUTE;
  return `${m}:${s < 10 ? '0' : ''}${s}`;
}
