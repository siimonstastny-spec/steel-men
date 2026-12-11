// STEEL MEN: Crew - visual alerts on the HUD glass (block C59): short strips under the top panels (text alert.<id>, colour
// and icon by class: critical red + blinking, warning orange, info = the cockpit glass colour), permanent status marks of
// the own mech while the state lasts (shield down, left / right arm lost, enemy lock - blinking while locked, armour
// critical), a red pulsing screen edge while the armour is critical, and the big round-end text (VICTORY / DEFEAT).
// The announcer (src/audio/Announcer.js) decides what and when: show() for each accepted alert, the marks from its status.
//
//   hud.alerts.show(id, cls, banner)          // Announcer onShow
//   hud.alerts.setSource(announcer)           // status / lockLevel read in update()
//   hud.alerts.setOptions(settings.audio)     // alertStrips (strips + banner), alertVignette
//   hud.alerts.setLevel(level) / setGlow(c)   // HUD level ('clear' = critical strips only), glass colour
//   hud.alerts.setHint(on)                    // take-control hint up: everything hidden (not crossing it)
//   hud.alerts.update(dt); reset(); dispose();
// DOM is made once and recycled; update() touches the DOM only when a timer runs out or a status changes.
import { HUD_ALERTS } from '../config.js';
import { effectScale } from '../core/Graphics.js';
import { ALERT_STATUS } from '../audio/Announcer.js';
import { el } from './dom.js';
import { HUD_ALERTS_CSS } from './hudAlertsStyles.js';

/** Banner colour by the round-end announcement id (others: draw) */
const BANNER_KIND = Object.freeze({ victory: 'win', missionComplete: 'win', defeat: 'lose', missionFailed: 'lose' });

/** Permanent marks: status bit, i18n key, class colour */
const MARKS = [
  { bit: ALERT_STATUS.ARMOR_CRITICAL, key: 'alert.mark.armor', cls: 'critical' },
  { bit: ALERT_STATUS.SHIELD_DOWN, key: 'alert.mark.shield', cls: 'warning' },
  { bit: ALERT_STATUS.ARM_LEFT, key: 'alert.mark.armLeft', cls: 'warning' },
  { bit: ALERT_STATUS.ARM_RIGHT, key: 'alert.mark.armRight', cls: 'warning' },
  { bit: ALERT_STATUS.LOCKED_ON, key: 'alert.mark.lock', cls: 'critical', lock: true },
];

export class HudAlerts {
  /**
   * @param {HTMLElement} root  HUD root (its --smc-hud-t scales the strips)
   * @param {(key: string, params?: object) => string} t
   */
  constructor(root, t) {
    this.t = t;
    this.style = el('style', '', root);
    this.style.textContent = HUD_ALERTS_CSS;
    this.vignette = el('div', 'smc-alert-vignette', root);
    this.box = el('div', 'smc-alerts', root);
    const marks = el('div', 'smc-alert-marks', this.box);
    this.marks = MARKS.map((m) => {
      const node = el('span', 'smc-alert-mark', marks, t(m.key));
      node.dataset.cls = m.cls;
      return { ...m, node };
    });
    this.strips = [];
    for (let i = 0; i < HUD_ALERTS.maxStrips; i++) {
      const node = el('div', 'smc-alert', this.box);
      el('span', 'smc-alert-icon', node);
      const text = el('span', 'smc-alert-text', node, '');
      this.strips.push({ node, text, id: null, left: 0 });
    }
    this.banner = el('div', 'smc-alert-banner', root, '');
    this.bannerLeft = 0;
    this.source = null;          // { status, lockLevel } (the Announcer)
    this.stripsOn = true;
    this.vignetteOn = true;
    this.allClasses = true;      // HUD level shows every class
    this.statusV = -1;
    this.lockV = -1;
    this.hint = false;           // setHint: the take-control hint covers the alert area
    this.hiddenV = false;        // box hidden now (banner or hint)
  }

  /** The announcer whose status / lockLevel the marks show */
  setSource(source) { this.source = source; }

  /** settings.audio: alertStrips (strips + round-end banner; the marks always show), alertVignette */
  setOptions(audio) {
    this.stripsOn = audio?.alertStrips !== false;
    this.vignetteOn = audio?.alertVignette !== false;
    if (!this.stripsOn) this.#hideStrips();
    this.statusV = -1;   // vignette re-evaluated
  }

  /** HUD level: 'full' / 'light' show every class, 'clear' (visor only) only critical strips */
  setLevel(level) {
    this.allClasses = HUD_ALERTS.levelsAll.includes(level);
  }

  /**
   * The "click to take control" hint is up (Hud.update, aim.showHint): strips, marks and banner are hidden so they do not
   * cross it (they keep running and show again when control is taken). Cheap to call every frame.
   */
  setHint(on) {
    on = on === true;
    if (on === this.hint) return;
    this.hint = on;
    this.#applyHidden();
  }

  /** Info colour = the cockpit glass glow (CSS colour) */
  setGlow(color) {
    if (!color) return;
    this.box.style.setProperty('--smc-alert-info', color);
    this.banner.style.setProperty('--smc-alert-info', color);
  }

  /**
   * An accepted alert (Announcer onShow): a strip (the same id refreshes its strip; otherwise a free one or the one
   * closest to its end), plus the big text for a round end (banner).
   */
  show(id, cls, banner) {
    if (!this.stripsOn) return;
    if (banner) {
      // the banner takes the strips' place: no strip of the same text, the strips (and marks) hidden while it shows
      for (const s of this.strips) { s.left = 0; s.id = null; s.node.classList.remove('smc-on'); }
      this.banner.textContent = this.t(`alert.banner.${id}`);
      this.banner.dataset.kind = BANNER_KIND[id] ?? 'draw';
      this.banner.classList.add('smc-on');
      this.bannerLeft = HUD_ALERTS.bannerSec;
      this.#applyHidden();
      return;
    }
    if (!this.allClasses && cls !== 'critical') return;
    let strip = null;
    for (const s of this.strips) if (s.id === id) { strip = s; break; }
    if (!strip) {
      for (const s of this.strips) if (!strip || s.left < strip.left) strip = s;
      strip.id = id;
      strip.text.textContent = this.t(`alert.${id}`);
      strip.node.dataset.cls = cls;
    }
    strip.left = HUD_ALERTS.showSec[cls] ?? HUD_ALERTS.showSec.info;
    strip.node.classList.add('smc-on');
  }

  update(dt) {
    for (let i = 0; i < this.strips.length; i++) {
      const s = this.strips[i];
      if (s.left <= 0) continue;
      s.left -= dt;
      if (s.left <= 0) { s.node.classList.remove('smc-on'); s.id = null; }
    }
    if (this.bannerLeft > 0) {
      this.bannerLeft -= dt;
      if (this.bannerLeft <= 0) { this.banner.classList.remove('smc-on'); this.#applyHidden(); }
    }
    const status = this.source ? this.source.status : 0;
    const lock = this.source ? this.source.lockLevel : 0;
    if (status === this.statusV && lock === this.lockV) return;
    this.statusV = status;
    this.lockV = lock;
    for (let i = 0; i < this.marks.length; i++) {
      const m = this.marks[i];
      const on = (status & m.bit) !== 0;
      m.node.classList.toggle('smc-on', on);
      if (m.lock) m.node.classList.toggle('smc-blink', on && lock >= 2);
    }
    const scale = effectScale();
    const vig = this.vignetteOn && (status & ALERT_STATUS.ARMOR_CRITICAL) !== 0 && scale >= HUD_ALERTS.vignetteMinScale;
    if (vig) this.vignette.style.setProperty('--smc-vig', String(HUD_ALERTS.vignetteMax * Math.min(1, scale)));
    this.vignette.classList.toggle('smc-on', vig);
  }

  /** New round: everything hidden */
  reset() {
    this.#hideStrips();
    this.statusV = -1;
    this.lockV = -1;
  }

  #hideStrips() {
    for (const s of this.strips) { s.left = 0; s.id = null; s.node.classList.remove('smc-on'); }
    this.bannerLeft = 0;
    this.banner.classList.remove('smc-on');
    this.#applyHidden();
  }

  /** Strip box hidden while the banner shows or the hint is up; the banner hidden under the hint (DOM only on change) */
  #applyHidden() {
    const hidden = this.hint || this.bannerLeft > 0;
    if (hidden !== this.hiddenV) { this.hiddenV = hidden; this.box.classList.toggle('smc-hidden', hidden); }
    this.banner.classList.toggle('smc-hidden', this.hint);
  }

  dispose() {
    this.source = null;
    for (const n of [this.style, this.vignette, this.box, this.banner]) n.remove();
  }
}
