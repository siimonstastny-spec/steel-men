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
// DOM is written only when a shown value changes.

import { angleDiff, yawOf } from '../sim/math.js';
import { EV } from '../sim/events.js';
import { LOCK } from '../sim/lock.js';
import { DEFENSE_PHASE, respawnLeft } from '../sim/defense.js';
import { PHASE } from '../sim/ArenaSim.js';
import { el } from './dom.js';
import { openPortalMask, newlyOpened } from './portalState.js';
import { inServiceZone, needsRepair } from '../sim/service.js';   // [C60] pure reads of the service rule

const RAD_TO_DEG = 180 / Math.PI;
const MARKER_STEP_PX = 2;
const LOCK_CLASS = ['smc-lock-search', 'smc-lock-on'];
const DOWN_CLASS = 'smc-def-down';   // HUD root while the own mech waits for the respawn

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

    this.bossNames = sim.world.defense.types.map((ty) => t(`monster.${ty.id}`));
    this.portalMsg = t('defense.portalOpened');
    this.reset();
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
  setServiceKey(label) {
    const k = typeof label === 'string' ? label : '';
    if (k === this.serviceKey) return;
    this.serviceKey = k;
    if (this.v) { this.v.svcPrompt = null; this.v.svcOn = null; }   // texts again on the next update
  }

  reset() {
    this.v = { wave: -1, status: 1e9, coreFill: -1, boss: -2, bossFill: -1, respawn: -2, down: null,
      lockOn: false, lock: 0, lx: 1e9, ly: 1e9, size: -1, arcDeg: 1e9,
      svcPrompt: null, svcOn: null, svcWorst: -1, svcTotal: -1, armBroken: null };   // [C60]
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
    switch (e.type) {
      case EV.WAVE_START:
        this.showBanner(t('defense.wave', { n: e.a }), e.c > 0 ? t('defense.boss') : '');
        break;
      case EV.BOSS_SPAWN:
        this.showBanner(t('defense.bossBanner', { name: this.bossNames[e.b] ?? '' }), '');
        break;
      case EV.WAVE_CLEARED:
        this.showBanner(t('defense.waveCleared', { n: e.a }), '');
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
    const wave = breakPhase ? d.wave + 1 : d.wave;
    if (wave !== v.wave) { v.wave = wave; this.waveEl.textContent = t('defense.wave', { n: wave }); }
    // status key: -1 - seconds of the break, else the monsters left (a number: no string per frame)
    const leftInWave = Math.max(0, d.waveTotal - d.killed);
    const status = breakPhase ? -1 - Math.ceil(d.timer) : leftInWave;
    if (status !== v.status) {
      v.status = status;
      this.statusEl.textContent = breakPhase ? t('defense.waveIn', { s: Math.ceil(d.timer) })
        : t('defense.alive', { n: leftInWave });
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
    if (d.bossAlive > 0) {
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
    const shown = sim.phase === PHASE.PLAYING ? secs : -1;
    if (shown !== v.respawn) {
      v.respawn = shown;
      this.respawnEl.classList.toggle('smc-on', shown >= 0);
      if (shown >= 0) this.respawnEl.textContent = t('defense.respawn', { s: shown });
    }

    this.updateService(p);   // [C60]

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
    for (const e of [this.panel, this.banner, this.warn, this.respawnEl, this.blocked, this.blockArc, this.lockBox,
      this.svcPromptEl, this.svcBox, this.armBrokenEl]) e.remove();   // [C60] service elements
  }
}
