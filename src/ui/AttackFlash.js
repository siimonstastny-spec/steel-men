// Steel Men – [C1-attackFlash] red frame around the screen when the local player is attacked.
// DOM + CSS only (pointer-events: none). Fed by GameSounds.onAttacked(kind, unit); the flash is throttled
// (ATTACK_FLASH.minGapSec of real time) and restarted by re-adding a CSS class – no allocation per call.
// Presentation only: never touches the simulation.
import { ATTACK_FLASH } from '../config.js';

export class AttackFlash {
  constructor() {
    this.cooldown = 0;
    this.enabled = ATTACK_FLASH.enabled;
    const c = ATTACK_FLASH;
    this.style = document.createElement('style');
    this.style.textContent =
      `.attack-flash{position:fixed;inset:0;pointer-events:none;opacity:0;z-index:${c.zIndex};` +
      `box-shadow:inset 0 0 ${c.widthVmin}vmin ${c.widthVmin / 3}vmin rgba(${c.color},1);}` +
      `.attack-flash.on{animation:attack-flash-fade ${c.durationSec}s ease-out;}` +
      `@keyframes attack-flash-fade{0%{opacity:${c.strength}}100%{opacity:0}}`;
    document.head.appendChild(this.style);
    this.el = document.createElement('div');
    this.el.className = 'attack-flash';
    document.body.appendChild(this.el);
    this.onEnd = () => this.el.classList.remove('on');
    this.el.addEventListener('animationend', this.onEnd);
  }

  /** Call every rendered frame with the real frame time (s) */
  update(dt) {
    if (this.cooldown > 0) this.cooldown -= dt;
  }

  /** GameSounds.onAttacked listener: (kind 'building' | 'harvester' | 'unit', unit) */
  trigger() {
    if (!this.enabled || this.cooldown > 0) return;
    this.cooldown = ATTACK_FLASH.minGapSec;
    this.el.classList.remove('on');
    void this.el.offsetWidth; // restart the animation
    this.el.classList.add('on');
  }

  dispose() {
    this.el.removeEventListener('animationend', this.onEnd);
    this.el.remove();
    this.style.remove();
  }
}
