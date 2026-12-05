// Steel Men – [UPR1] promotion animation: when a crew / vehicle / mech (= its crew) reaches a higher rank, its insignia
// (RankInsignia.js) appears above the unit, pops up, rises, glows and fades out (~2 s, config.js RANK_INSIGNIA.promotion).
// Detection is read-only (polls u.rank.index every pollIntervalSec like GameSounds; a mech follows its crew, a new crew resets the
// baseline so boarding never looks like a promotion). Drawn as pooled DOM elements projected from 3D like UnitOverlays (no
// allocation of elements while running, the SVG strings are cached per rank). Only units the local player can see (fog) are shown.
// Follows the graphics setting effectDensity (full: rise + glow ring, reduced: shorter, minimal: a short pop).
// Presentation only: never touches the simulation. API: new RankPromotion({ world, camera, dom }); update(dt); dispose().
import * as THREE from 'three';
import { RANK_INSIGNIA, HUD, TEAMS } from '../config.js';
import { effectCount, getRenderSettings } from '../core/Graphics.js';
import { rankInsigniaSvg } from './RankInsignia.js';

const P = RANK_INSIGNIA.promotion;
const _v = new THREE.Vector3();
const SETTLE_SHARE = 0.4; // share of the hold phase in which the overshoot settles to scale 1

const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const easeOut = (x) => 1 - (1 - x) * (1 - x);

export class RankPromotion {
  /** @param {object} deps { world, camera, dom (the canvas) } */
  constructor({ world, camera, dom }) {
    this.world = world;
    this.camera = camera;
    this.dom = dom;
    this.root = document.createElement('div');
    this.root.id = 'rank-promotions';
    this.root.style.zIndex = String(P.zIndex);
    document.body.appendChild(this.root);
    this.activeCount = 0;       // running slots (update skips the layout read when 0)
    this.slots = [];            // pool: { el, glow, icon, unit, t, dur, rise, ring, active }
    this.entries = new Map();   // unit -> { who, idx, gen } (rank baseline; who = crew / vehicle the rank belongs to)
    this.gen = 0;
    this.timer = 0;
    this.primed = false;        // the first poll only records the baseline
  }

  /** Pool size follows the effect density (changes live with the setting) */
  #ensurePool() {
    const want = effectCount(P.maxSimultaneous, P.minSimultaneous);
    while (this.slots.length < want) this.slots.push(this.#makeSlot());
  }

  #makeSlot() {
    const el = document.createElement('div');
    el.className = 'rpro';
    el.hidden = true;
    el.style.setProperty('--rpro-size', `${P.sizePx}px`);
    el.innerHTML = '<i class="rpro-ring"></i><span class="rpro-icon"></span>';
    this.root.appendChild(el);
    return { el, ring: el.firstChild, icon: el.lastChild, unit: null, t: 0, dur: 1, rise: 0, glow: false, active: false, lastIdx: -1 };
  }

  update(dt) {
    this.timer -= dt;
    if (this.timer <= 0) { this.timer = P.pollIntervalSec; this.#poll(); }
    if (!this.activeCount) return;
    const rect = this.dom.getBoundingClientRect();
    for (const s of this.slots) if (s.active) this.#tick(s, dt, rect);
  }

  // ---------- detection ----------

  #poll() {
    const w = this.world;
    this.gen++;
    const announce = this.primed;
    this.#scan(w.mechs, announce);
    this.#scan(w.vehicles, announce);
    this.#scan(w.crews, announce);
    this.primed = true;
    for (const u of this.entries.keys()) if (this.entries.get(u).gen !== this.gen) this.entries.delete(u); // left the world
  }

  #scan(list, announce) {
    if (!list) return;
    for (const u of list) {
      if (!u || u.destroyed || u.removed || u.inside || u.isStructure) continue;
      const who = u.isMech ? u.crew : u;
      const idx = who?.rank?.index ?? -1;
      if (idx < 0) continue; // no rank yet / no crew: no baseline (it is taken when it appears)
      let e = this.entries.get(u);
      if (!e) { e = { who, idx, gen: this.gen }; this.entries.set(u, e); continue; }
      e.gen = this.gen;
      if (e.who === who && idx > e.idx && announce && this.#seen(u)) this.#spawn(u, idx);
      e.who = who;
      e.idx = idx;
    }
  }

  /** Can the local player see the unit (own and allied units always; display only) */
  #seen(u) {
    const fog = this.world.fog;
    if (!fog?.isVisible) return true;
    try { return fog.isVisible(u); } catch { return true; }
  }

  #spawn(u, idx) {
    this.#ensurePool();
    let slot = null;
    for (const s of this.slots) {
      if (s.active && s.unit === u) { slot = s; break; } // promoted again: restart on the same slot
      if (!s.active && !slot) slot = s;
    }
    if (!slot) return; // pool full: this promotion is not drawn (it is only a visual cue)
    const fx = P.byDensity[getRenderSettings().effectDensity] ?? P.byDensity[P.fallbackDensity];
    slot.unit = u;
    slot.t = 0;
    slot.dur = fx.durationSec;
    slot.rise = fx.risePx;
    slot.glow = fx.glow;
    if (!slot.active) this.activeCount++;
    slot.active = true;
    if (slot.lastIdx !== idx) { slot.icon.innerHTML = rankInsigniaSvg(idx); slot.lastIdx = idx; }
    slot.el.style.setProperty('--rpro-glow', TEAMS[u.team]?.color ?? '');
    slot.ring.hidden = !fx.glow;
    slot.el.hidden = false;
  }

  // ---------- animation ----------

  #tick(s, dt, rect) {
    const u = s.unit;
    s.t += dt;
    const p = s.t / s.dur;
    if (p >= 1 || !u || u.destroyed || u.removed || u.inside) { this.#end(s); return; }
    // a unit that walks into the fog loses its sign (the time keeps running)
    if (u.visible === false || !this.#seen(u)) { s.el.hidden = true; return; }
    const scale = p < P.appearEnd
      ? P.startScale + (P.peakScale - P.startScale) * easeOut(p / P.appearEnd)
      : 1 + (P.peakScale - 1) * (1 - clamp01((p - P.appearEnd) / ((P.holdEnd - P.appearEnd) * SETTLE_SHARE)));
    const opacity = p < P.appearEnd ? p / P.appearEnd : p < P.holdEnd ? 1 : 1 - (p - P.holdEnd) / (1 - P.holdEnd);
    const top = (u.bodyHeight ?? (u.aimHeight ?? 0) * 2) + HUD.overlays.heightOffset[u.isMech ? 'mech' : u.isVehicle ? 'vehicle' : 'crew'] + P.heightOffset;
    _v.copy(u.position);
    _v.y += top;
    _v.project(this.camera);
    if (_v.z > 1 || _v.z < -1) { s.el.hidden = true; return; }
    const x = rect.left + ((_v.x + 1) / 2) * rect.width;
    const y = rect.top + ((1 - _v.y) / 2) * rect.height - P.clearancePx - s.rise * easeOut(p);
    s.el.hidden = false;
    s.el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -100%) scale(${scale.toFixed(3)})`;
    s.el.style.opacity = opacity.toFixed(3);
    if (s.glow) {
      s.ring.style.transform = `translate(-50%, -50%) scale(${(0.6 + p * 1.8).toFixed(3)})`;
      s.ring.style.opacity = ((1 - p) * (1 - p)).toFixed(3);
    }
  }

  #end(s) {
    if (s.active) this.activeCount--;
    s.active = false;
    s.unit = null;
    s.el.hidden = true;
  }

  dispose() {
    this.root.remove();
    this.slots.length = 0;
    this.activeCount = 0;
    this.entries.clear();
    this.world = null;
    this.camera = null;
    this.dom = null;
  }
}
