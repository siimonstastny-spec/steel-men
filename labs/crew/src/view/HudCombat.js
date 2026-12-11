// STEEL MEN: Crew - combat instruments of the HUD (block C2, DOM for the PoC; later cockpit instruments):
//   - schematic of the own mech: one box per part (laid out from the part boxes, front view from behind), coloured by
//     its HP share (ok / damaged / critical / destroyed)
//   - hit zone label under the crosshair when the player hits a mech part, "destroyed: <part>" messages
//   - damage direction: arcs around the crosshair pointing to where hits came from (turn with the view)
//   - enemy markers: a bracket + distance over every mech in sight (projected by ArenaView.updateMarkers); the lock
//     target's marker shows the lock state, markerAt() finds a tapped marker (block C4 tap-to-lock)
// DOM is written only when a shown value changes (rounded), never per frame for idle elements.

import { angleDiff, yawOf } from '../sim/math.js';
import { EV } from '../sim/events.js';
import { el } from './dom.js';
import { isArmBroken, PART_STATE_BROKEN } from './armState.js';   // [C60] Defense: broken arm != shot off

const RAD_TO_DEG = 180 / Math.PI;
const PART_STATE = ['smc-p-ok', 'smc-p-dmg', 'smc-p-crit', 'smc-p-dead', 'smc-p-broken'];   // [C60] 4 = broken arm (PART_STATE_BROKEN)
const MARKER_STEP_PX = 2;    // marker size is quantised to this (fewer layout changes)
const LOCK_CLASS = ['smc-lock-search', 'smc-lock-on'];   // marker of the lock target by LOCK state (SEARCH, LOCKED)

export class HudCombat {
  /**
   * @param {HTMLElement} panel   where the schematic goes (top-left panel)
   * @param {HTMLElement} cross   crosshair container (zone label, arcs)
   * @param {HTMLElement} root    HUD root (markers, messages)
   * @param {(key: string, params?: object) => string} t
   * @param {object} sim          ArenaSim
   * @param {object} cfg          ARENA_HUD
   */
  constructor(panel, cross, root, t, sim, cfg) {
    this.t = t;
    this.sim = sim;
    this.cfg = cfg;
    const player = sim.player;
    const parts = player.def.parts;

    // own mech schematic: part boxes in a front view (x right, y up), scaled to px
    let minX = Infinity, maxX = -Infinity, maxY = 0;
    for (const p of parts) {
      minX = Math.min(minX, p.box[0]); maxX = Math.max(maxX, p.box[3]); maxY = Math.max(maxY, p.box[4]);
    }
    const s = cfg.schematicPxPerM;
    this.schematic = el('div', 'smc-mech', panel);
    this.schematic.style.width = `${Math.round((maxX - minX) * s)}px`;
    this.schematic.style.height = `${Math.round(maxY * s)}px`;
    this.parts = parts.map((p) => {
      const d = el('div', 'smc-mp smc-p-ok', this.schematic);
      d.style.left = `${Math.round((p.box[0] - minX) * s)}px`;
      d.style.width = `${Math.max(1, Math.round((p.box[3] - p.box[0]) * s) - 1)}px`;
      d.style.top = `${Math.round((maxY - p.box[4]) * s)}px`;
      d.style.height = `${Math.max(1, Math.round((p.box[4] - p.box[1]) * s) - 1)}px`;
      return { el: d, state: 0 };
    });

    this.zoneLabel = el('div', 'smc-zone-label', cross, '');
    this.partMsg = el('div', 'smc-partmsg', root, '');
    this.arcs = [];
    for (let i = 0; i < cfg.hitDirSlots; i++) {
      this.arcs.push({ el: el('div', 'smc-hitdir', cross), timer: 0, sx: 0, sz: 0, deg: 1e9, op: -1 });
    }
    this.nextArc = 0;
    this.mechHeight = sim.rules.mech.height;
    this.markers = sim.mechs.map(() => {
      const box = el('div', 'smc-marker', root);
      const dist = el('div', 'smc-marker-dist', box, '');
      return { box, dist, on: false, x: 1e9, y: 1e9, size: -1, d: -1, lock: 0 };
    });
    this.reset();
  }

  reset() {
    for (const p of this.parts) { p.el.classList.remove(...PART_STATE); p.state = -1; }
    this.zoneTimer = 0;
    this.msgTimer = 0;
    this.zoneLabel.classList.remove('smc-on');
    this.partMsg.classList.remove('smc-on', 'smc-own');
    for (const a of this.arcs) { a.timer = 0; a.op = -1; a.el.style.opacity = '0'; }
    for (const m of this.markers) { m.on = false; m.lock = 0; m.box.classList.remove('smc-on', ...LOCK_CLASS); }
  }

  /**
   * Mech index of the shown enemy marker at screen point (x, y) (CSS px, HUD root), the box enlarged by margin px;
   * the nearest centre wins. -1 = none (block C4: tap-to-lock).
   */
  markerAt(x, y, margin) {
    let best = -1, bestD = Infinity;
    for (let i = 0; i < this.markers.length; i++) {
      const m = this.markers[i];
      if (!m.on) continue;
      const cx = m.x + m.size / 2, cy = m.y + m.size / 2;
      const half = m.size / 2 + margin;
      const dx = Math.abs(x - cx), dy = Math.abs(y - cy);
      if (dx > half || dy > half) continue;
      const d = dx * dx + dy * dy;
      if (d < bestD) { bestD = d; best = i; }
    }
    return best;
  }

  partName(mech, partIndex) {
    return this.t(`arena.part.${mech.def.parts[partIndex].id}`);
  }

  onEvent(e) {
    const sim = this.sim;
    const me = sim.playerIndex;
    if (e.type === EV.HIT_MECH) {
      if (e.a === me) {
        // where the shot came from: an arc pointing that way
        const a = this.arcs[this.nextArc];
        this.nextArc = (this.nextArc + 1) % this.arcs.length;
        a.timer = this.cfg.hitDirSeconds; a.sx = e.u; a.sz = e.v; a.deg = 1e9;
      } else if (e.d === me) {
        const m = sim.mechs[e.a];
        this.zoneLabel.textContent = this.partName(m, e.b);
        this.zoneLabel.dataset.role = m.def.parts[e.b].role;
        this.zoneLabel.classList.add('smc-on');
        this.zoneTimer = this.cfg.zoneLabelSeconds;
      }
    } else if (e.type === EV.PART_DESTROYED) {
      const m = sim.mechs[e.a];
      if (e.a === me) this.showMessage(this.t('arena.hud.ownPartDestroyed', { part: this.partName(m, e.b) }), true);
      else if (e.d === me) this.showMessage(this.t('arena.hud.partDestroyed', { part: this.partName(m, e.b) }), false);
    }
  }

  showMessage(text, own) {
    this.partMsg.textContent = text;
    this.partMsg.classList.toggle('smc-own', own);
    this.partMsg.classList.add('smc-on');
    this.msgTimer = this.cfg.partDestroyedSeconds;
  }

  /**
   * @param {number} dt
   * @param {number} torsoYaw  view yaw (world)
   * @param {Array} markers    ArenaView.markers (per mech index)
   */
  update(dt, torsoYaw, markers) {
    const cfg = this.cfg;
    const p = this.sim.player;

    // schematic
    const parts = p.def.parts;
    for (let i = 0; i < parts.length; i++) {
      const share = p.partHp[i] / parts[i].hp;
      const st = p.armsBreak === true && isArmBroken(p, i) ? PART_STATE_BROKEN   // [C60] kept on, not working
        : share <= 0 ? 3 : share < cfg.partCriticalBelow ? 2 : share < cfg.partDamagedBelow ? 1 : 0;
      const v = this.parts[i];
      if (st !== v.state) {
        if (v.state >= 0) v.el.classList.remove(PART_STATE[v.state]);
        v.el.classList.add(PART_STATE[st]);
        v.state = st;
      }
    }

    if (this.zoneTimer > 0) {
      this.zoneTimer -= dt;
      if (this.zoneTimer <= 0) this.zoneLabel.classList.remove('smc-on');
    }
    if (this.msgTimer > 0) {
      this.msgTimer -= dt;
      if (this.msgTimer <= 0) this.partMsg.classList.remove('smc-on');
    }

    // damage direction arcs (0° = ahead / top, clockwise = to the right)
    for (let i = 0; i < this.arcs.length; i++) {
      const a = this.arcs[i];
      if (a.timer <= 0) continue;
      a.timer -= dt;
      const op = a.timer > 0 ? Math.round((a.timer / cfg.hitDirSeconds) * 10) / 10 : 0;
      if (op !== a.op) { a.op = op; a.el.style.opacity = String(op); }
      if (a.timer <= 0) continue;
      const rel = angleDiff(torsoYaw, yawOf(a.sx - p.x, a.sz - p.z));   // + = to the left
      const deg = Math.round(-rel * RAD_TO_DEG);
      if (deg !== a.deg) { a.deg = deg; a.el.style.transform = `rotate(${deg}deg)`; }
    }

    // enemy markers (the lock target's marker shows the lock state)
    for (let i = 0; i < this.markers.length; i++) {
      const v = this.markers[i];
      const mk = markers ? markers[i] : null;
      const on = !!mk && mk.on && mk.dist <= cfg.markerMaxDistance;
      if (on !== v.on) { v.on = on; v.box.classList.toggle('smc-on', on); }
      const lock = i === p.lockTarget ? p.lockState : 0;
      if (lock !== v.lock) {
        if (v.lock > 0) v.box.classList.remove(LOCK_CLASS[v.lock - 1]);
        if (lock > 0) v.box.classList.add(LOCK_CLASS[lock - 1]);
        v.lock = lock;
      }
      if (!on) continue;
      let size = this.mechHeight * mk.pxPerM * cfg.markerHeightShare;
      size = Math.round(Math.min(cfg.markerMaxPx, Math.max(cfg.markerMinPx, size)) / MARKER_STEP_PX) * MARKER_STEP_PX;
      if (size !== v.size) { v.size = size; v.box.style.width = `${size}px`; v.box.style.height = `${size}px`; }
      const x = Math.round(mk.x - size / 2), y = Math.round(mk.y - size / 2);
      if (x !== v.x || y !== v.y) { v.x = x; v.y = y; v.box.style.transform = `translate(${x}px, ${y}px)`; }
      const d = Math.round(mk.dist);
      if (d !== v.d) { v.d = d; v.dist.textContent = this.t('arena.hud.distance', { m: d }); }
    }
  }
}
