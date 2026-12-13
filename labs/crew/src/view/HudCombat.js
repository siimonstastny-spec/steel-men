// STEEL MEN: Crew - combat instruments of the HUD (block C2, DOM for the PoC; later cockpit instruments):
//   - schematic of the own mech: one box per part (laid out from the part boxes, front view from behind), coloured by
//     its HP share (ok / damaged / critical / destroyed)
//   - hit zone label under the crosshair when the player hits a mech part, "destroyed: <part>" messages
//   - damage direction: arcs around the crosshair pointing to where hits came from (turn with the view)
//   - enemy markers: a bracket + distance over every mech in sight (projected by ArenaView.updateMarkers); the lock
//     target's marker shows the lock state, markerAt() finds a tapped marker (block C4 tap-to-lock)
//   - [C82] co-op: the other humans' pilot names over their mechs (setNameplates; anchors by ArenaView.updateNameplates);
//     not markers, so markerAt() never finds them (no tap-to-lock on allies)
// DOM is written only when a shown value changes (rounded), never per frame for idle elements.

import { angleDiff, yawOf } from '../sim/math.js';
import { EV, EV_FLAG, SURFACE } from '../sim/events.js';   // [C85] SURFACE: STUNNED of the own mech
import { el } from './dom.js';
import { isArmBroken, PART_STATE_BROKEN } from './armState.js';   // [C60] Defense: broken arm != shot off
import { AUX_KIND, AUX_SLOTS, AUX_STATUS } from '../sim/auxWeapons.js';   // [C85] torso / legs slot readout
import { auxReadout, activeReadout } from './cockpit/hudValues.js';
import { AUX_HUD } from '../config.js';
import { ACT_STATUS } from '../sim/activeAbilities.js';   // [C86] active abilities on the slot rows
import { ACTIVE_HUD } from '../config.js';   // [C86] active abilities: HUD keys
import { VEHICLE_HUD } from '../config.js';   // [C95] vehicle brackets
import { AIRCRAFT_HUD } from '../config.js';   // [C97] aircraft brackets (src/config/aircraft.js)
import { VEHICLE_LOCK } from '../sim/monsterRef.js';   // [C95] a locked vehicle's bracket

// [C85] i18n key parts of the slot readout: AUX_KIND -> arena.aux.kind.<key>, AUX_STATUS -> arena.aux.status.<key>
const AUX_KIND_KEYS = Object.freeze(['shot', 'missile', 'shell', 'ray', 'area']);
const AUX_STATUS_KEYS = Object.freeze(['none', 'ready', 'firing', 'cooldown', 'empty', 'busy', 'broken', 'stop', 'arc']);
const AUX_READY_CLASS = 'smc-aux-ready';   // the row while the slot is ready (arenaStyles.js)
const AUX_DIM_CLASS = 'smc-aux-dim';       // ... while it is not (opacity AUX_HUD.dimOpacity)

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
   * @param {HTMLElement} [auxPanel]  [C85 QA fix] where the torso / legs slot rows go (Hud: .smc-aux in the crosshair
   *                                  group; the schematic panel is hidden since C10)
   */
  constructor(panel, cross, root, t, sim, cfg, auxPanel = panel) {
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
    // [C108] "shield raised" under the crosshair while a raised arm shield covers (hidden otherwise; always built: a team
    // deathmatch respawn may bring a loadout with a shield arm)
    this.shieldEl = el('div', 'smc-shield-up', cross, t('arena.hud.shieldUp'));
    this.shieldEl.style.display = 'none';
    this.shieldOn = false;
    this.partMsg = el('div', 'smc-partmsg', root, '');
    this.arcs = [];
    for (let i = 0; i < cfg.hitDirSlots; i++) {
      this.arcs.push({ el: el('div', 'smc-hitdir', cross), timer: 0, sx: 0, sz: 0, deg: 1e9, op: -1 });
    }
    this.nextArc = 0;
    this.mechHeight = sim.rules.mech.height;
    // [C97] a neutral side's mech (sides.js m.neutral: campaign civilians / gangs) gets the neutral bracket colour of the
    // vehicles (VEHICLE_HUD.colors.neutral) instead of the enemy one; a lock state's class colour wins while locked
    this.markers = sim.mechs.map((m) => {
      const box = el('div', 'smc-marker', root);
      const dist = el('div', 'smc-marker-dist', box, '');
      const neutral = m.neutral === true ? VEHICLE_HUD.colors.neutral : '';
      if (neutral) box.style.borderColor = neutral;
      return { box, dist, on: false, x: 1e9, y: 1e9, size: -1, d: -1, lock: 0, neutral };
    });
    // [C95] campaign vehicles: a bracket per vehicle in its side's colour (ArenaView markers.vehicles; no lock, no tap)
    const vh = VEHICLE_HUD;
    this.vehMarkers = (sim.vehicles?.list ?? []).map((veh) => {
      const box = el('div', 'smc-marker', root);
      if (veh.air) box.style.borderRadius = AIRCRAFT_HUD.markerRadius;   // [C97] an aircraft: a round bracket
      const dist = el('div', 'smc-marker-dist', box, '');
      return { box, dist, on: false, x: 1e9, y: 1e9, size: -1, d: -1, side: '', lock: 0 };
    });
    this.vehHud = vh;
    // [C82] co-op pilot name tags (setNameplates): per mech index, the element made on the first name, then reused
    this.root = root;
    this.tags = sim.mechs.map(() => ({ el: null, text: null, name: '', on: false, x: 1e9, y: 1e9 }));
    // [C85] torso / legs slot rows ([C85 QA fix] in auxPanel, under the crosshair): "<slot>: <kind> · <ammo> · <status>",
    // shown while the slot holds a weapon; text only when a shown value changes
    this.auxRead = { weapon: null, status: 0, ammo: 0, maxAmmo: 0, cooldown: 0 };
    // [C86] a slot without a weapon shows its active ability: "<slot>: <ability> · <status / time>"
    this.actRead = { ability: null, kind: 0, status: 0, cooldown: 0, active: 0 };
    this.aux = [];
    for (let k = 0; k < AUX_SLOTS; k++) {
      const row = el('div', `smc-aux-row ${AUX_DIM_CLASS}`, auxPanel, '');
      row.style.display = 'none';
      this.aux.push({ el: row, weapon: undefined, name: '', key: '', status: -1, ammo: -1, cd: -1 });
    }
    // [C85 fix, review defect 6] key label per slot (setAuxKeys: remapped KEYBINDINGS ability1 / ability2; '' = touch)
    this.auxKeys = ['', ''];
    // [C85 fix, review defect 5] howitzer: "impact in {s} s" after an own shell (AUX_FIRE c = flight time)
    this.impactEl = el('div', 'smc-aux-impact', auxPanel, '');
    this.impactEl.style.display = 'none';
    this.impactTimer = 0;
    this.impactShown = -1;
    this.reset();
  }

  /**
   * [C82] Names shown over the mechs (index = mech index, '' / missing = none): Arena gives the other humans' pilot
   * names in co-op, nothing elsewhere. Placed at ArenaView's markers[i].tag anchors. Call on change only (a new round).
   */
  setNameplates(names) {
    const cfg = this.cfg;
    for (let i = 0; i < this.tags.length; i++) {
      const g = this.tags[i];
      let name = Array.isArray(names) && typeof names[i] === 'string' ? names[i].trim() : '';
      if (name.length > cfg.nameplateMaxChars) name = name.slice(0, cfg.nameplateMaxChars - 1) + cfg.nameplateEllipsis;
      if (name === g.name) continue;
      g.name = name;
      if (name && !g.el) {   // zero-size anchor moved by transform; the scaled text hangs centred above it (CSS)
        g.el = el('div', 'smc-nameplate', this.root);
        g.text = el('div', 'smc-nameplate-text', g.el, '');
      }
      if (g.el) g.text.textContent = name;
      if (!name && g.on) { g.on = false; g.el.classList.remove('smc-on'); }
    }
  }

  /** [C82] Removes the name tags (the rest lives in the HUD root, removed by Hud.dispose) */
  dispose() {
    for (const g of this.tags) { g.el?.remove(); g.el = null; g.text = null; g.name = ''; g.on = false; }
  }

  reset() {
    for (const p of this.parts) { p.el.classList.remove(...PART_STATE); p.state = -1; }
    this.zoneTimer = 0;
    this.msgTimer = 0;
    this.zoneLabel.classList.remove('smc-on');
    this.partMsg.classList.remove('smc-on', 'smc-own');
    for (const a of this.arcs) { a.timer = 0; a.op = -1; a.el.style.opacity = '0'; }
    for (const m of this.markers) { m.on = false; m.lock = 0; m.box.classList.remove('smc-on', ...LOCK_CLASS); }
    for (const m of this.vehMarkers) { m.on = false; m.lock = 0; m.box.classList.remove('smc-on', ...LOCK_CLASS); }   // [C95]
    for (const g of this.tags) { g.on = false; g.el?.classList.remove('smc-on'); }   // [C82] names stay (setNameplates)
    for (const v of this.aux) { v.weapon = undefined; v.status = -1; v.ammo = -1; v.cd = -1; }   // [C85] rewritten next update
    this.impactTimer = 0;   // [C85 fix]
    if (this.impactShown !== -1) { this.impactShown = -1; this.impactEl.style.display = 'none'; }
  }

  /**
   * [C85 fix, review defect 6] Labels of the torso / legs slot keys (Arena: the first bound code of KEYBINDINGS ability1
   * / ability2 through keyLabel, '' on touch / unbound). Called every frame; the rows' names change only when a label does.
   */
  setAuxKeys(torso, legs) {
    for (let k = 0; k < this.aux.length; k++) {
      const key = (k === 0 ? torso : legs) || '';
      if (key === this.auxKeys[k]) continue;
      this.auxKeys[k] = key;
      this.aux[k].weapon = undefined;   // the name is rebuilt by the next updateAux
    }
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
    } else if (e.type === EV.STUNNED && e.b === SURFACE.MECH && e.a === me) {   // [C85] an EMP stunned the own mech
      this.showMessage(this.t('arena.hud.stunned', { s: Math.ceil(e.c) }), true);
    } else if (e.type === EV.AUX_FIRE && e.b === me && e.d === AUX_KIND.SHELL && e.c > 0 && !(e.f & EV_FLAG.PREDICTED)) {
      this.impactTimer = e.c;   // [C85 fix] own howitzer shell: count down to its landing (the newest shell)
    }
  }

  /** [C85] Torso / legs slot rows of the own mech (DOM only when a shown value changes) */
  updateAux(p) {
    const rules = this.sim.world.aux;
    const r = this.auxRead;
    const ar = this.actRead;
    for (let k = 0; k < this.aux.length; k++) {
      const v = this.aux[k];
      auxReadout(rules, p, k, r);
      if (!r.weapon) activeReadout(this.sim.world.act, p, k, ar); else ar.ability = null;   // [C86]
      const shown = r.weapon ?? ar.ability;
      if (shown !== v.weapon) {
        v.weapon = shown;
        v.el.style.display = shown ? '' : 'none';
        // [C85 fix] the key from the bindings ({key}); without one (touch / unbound) the text without it
        const key = this.auxKeys[k];
        const weapon = r.weapon ? this.t(`arena.aux.kind.${AUX_KIND_KEYS[r.weapon.behavior]}`)
          : ar.ability ? this.t(`arena.act.kind.${ACTIVE_HUD.kindKeys[ar.kind]}`) : '';   // [C86]
        v.name = !shown ? '' : key ? this.t(`arena.aux.slot${k}`, { key, weapon }) : this.t(`arena.aux.slot${k}NoKey`, { weapon });
        v.status = -1;
      }
      if (!shown) continue;
      if (!r.weapon) { this.#activeRow(v, ar); continue; }   // [C86]
      const step = AUX_HUD.cooldownStep;
      const cd = r.status === AUX_STATUS.COOLDOWN ? Math.ceil(r.cooldown / step) : 0;
      if (r.status === v.status && r.ammo === v.ammo && cd === v.cd) continue;
      if ((r.status === AUX_STATUS.READY) !== (v.status === AUX_STATUS.READY)) {
        const ready = r.status === AUX_STATUS.READY;
        v.el.classList.toggle(AUX_READY_CLASS, ready);
        v.el.classList.toggle(AUX_DIM_CLASS, !ready);
      }
      v.status = r.status; v.ammo = r.ammo; v.cd = cd;
      const status = this.t(`arena.aux.status.${AUX_STATUS_KEYS[r.status]}`, { s: cd * step });
      v.el.textContent = this.t('arena.aux.line', { slot: v.name, ammo: r.ammo, max: r.maxAmmo, status });
    }
  }

  /**
   * [C86] Row of an active ability: status + the seconds of the cooldown / of the running cloak or jump (rounded to
   * AUX_HUD.cooldownStep; DOM only when a shown value changes). i18n arena.act.line / arena.act.status.<key>.
   */
  #activeRow(v, ar) {
    const step = AUX_HUD.cooldownStep;
    const time = ar.status === ACT_STATUS.COOLDOWN ? ar.cooldown : ar.status === ACT_STATUS.ACTIVE ? ar.active : 0;
    const cd = Math.ceil(time / step);
    if (ar.status === v.status && cd === v.cd) return;
    if (ar.status !== v.status) {   // ready / running = bright, else dim
      const ready = ar.status === ACT_STATUS.READY || ar.status === ACT_STATUS.ACTIVE;
      v.el.classList.toggle(AUX_READY_CLASS, ready);
      v.el.classList.toggle(AUX_DIM_CLASS, !ready);
    }
    v.status = ar.status; v.cd = cd;
    const status = this.t(`arena.act.status.${ACTIVE_HUD.statusKeys[ar.status]}`, { s: cd * step });
    v.el.textContent = this.t('arena.act.line', { slot: v.name, status });
  }

  /**
   * [C95] Vehicle brackets (ArenaView.updateVehicleMarkers: per vehicle index on / x / y / dist / pxPerM / height / side):
   * sized from the vehicle's height, coloured by side (VEHICLE_HUD.colors, inline: no style sheet change); DOM only on change
   */
  #updateVehicleMarkers(list) {
    const cfg = this.cfg;
    const vh = this.vehHud;
    for (let i = 0; i < this.vehMarkers.length; i++) {
      const v = this.vehMarkers[i];
      const mk = list ? list[i] : null;
      const on = !!mk && mk.on;
      if (on !== v.on) { v.on = on; v.box.classList.toggle('smc-on', on); }
      const p = this.sim.player;   // the locked vehicle's bracket shows the lock state, as a mech marker
      const lock = VEHICLE_LOCK + i === p.lockTarget ? p.lockState : 0;
      if (lock !== v.lock) {
        if (v.lock > 0) v.box.classList.remove(LOCK_CLASS[v.lock - 1]);
        if (lock > 0) v.box.classList.add(LOCK_CLASS[lock - 1]);
        v.lock = lock;
        // the lock colour of the style sheet while locking / locked (the inline side colour would hide it)
        v.box.style.borderColor = lock > 0 || !v.side ? '' : (vh.colors[v.side] ?? vh.colors.enemy);
      }
      if (!on) continue;
      if (mk.side !== v.side) {
        if (v.side) v.box.classList.remove(vh.sideClass + v.side);
        v.side = mk.side;
        v.box.classList.add(vh.sideClass + mk.side);
        const color = vh.colors[mk.side] ?? vh.colors.enemy;
        if (v.lock === 0) v.box.style.borderColor = color;
        v.dist.style.color = color;
      }
      let size = mk.height * mk.pxPerM * vh.heightShare;
      size = Math.round(Math.min(cfg.markerMaxPx, Math.max(cfg.markerMinPx, size)) / MARKER_STEP_PX) * MARKER_STEP_PX;
      if (size !== v.size) { v.size = size; v.box.style.width = `${size}px`; v.box.style.height = `${size}px`; }
      const x = Math.round(mk.x - size / 2), y = Math.round(mk.y - size / 2);
      if (x !== v.x || y !== v.y) { v.x = x; v.y = y; v.box.style.transform = `translate(${x}px, ${y}px)`; }
      const d = Math.round(mk.dist);
      if (d !== v.d) { v.d = d; v.dist.textContent = this.t('arena.hud.distance', { m: d }); }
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

    this.updateAux(p);   // [C85]
    {   // [C108] raised shield covers (damage.js: from raisedCoverFrom of the raise)
      const on = p.alive && p.shieldRaise >= this.sim.world.damage.raisedCoverFrom;
      if (on !== this.shieldOn) { this.shieldOn = on; this.shieldEl.style.display = on ? '' : 'none'; }
    }
    // [C85 fix, review defect 5] own howitzer shell in flight: "impact in {s} s" in whole AUX_HUD.impactStep steps
    if (this.impactTimer > 0) this.impactTimer = Math.max(0, this.impactTimer - dt);
    const ist = AUX_HUD.impactStep;
    const shown = this.impactTimer > 0 ? Math.ceil(this.impactTimer / ist) : -1;
    if (shown !== this.impactShown) {
      if (this.impactShown === -1) this.impactEl.style.display = '';
      if (shown === -1) this.impactEl.style.display = 'none';
      else this.impactEl.textContent = this.t('arena.aux.impactIn', { s: shown * ist });
      this.impactShown = shown;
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
        if (v.neutral) v.box.style.borderColor = lock > 0 ? '' : v.neutral;   // [C97]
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

    this.#updateVehicleMarkers(markers?.vehicles ?? null);   // [C95]

    // [C82] co-op pilot name tags (only mechs with a name; the anchor from ArenaView.updateNameplates)
    const step = cfg.nameplateStepPx;
    for (let i = 0; i < this.tags.length; i++) {
      const g = this.tags[i];
      if (!g.el || !g.name) continue;
      const mk = markers ? markers[i] : null;
      const on = !!mk && mk.tag === true && mk.tagDist <= cfg.nameplateMaxDistance;
      if (on !== g.on) { g.on = on; g.el.classList.toggle('smc-on', on); }
      if (!on) continue;
      const x = Math.round(mk.tagX / step) * step, y = Math.round(mk.tagY / step) * step;
      if (x !== g.x || y !== g.y) { g.x = x; g.y = y; g.el.style.transform = `translate(${x}px, ${y}px)`; }
    }
  }
}
