// STEEL MEN: Crew - building in the Defense mode, the player's side (block C76; simulation C74 src/sim/structures.js).
//
//   BuildControl  (no three.js, no DOM) the build bar and the context actions: reads the frame's actions (input), aims
//                 the placement / the context target from the eye (aim), puts the build ops into the tick's command
//                 (fill) and listens to the simulation's answers (onEvent). The HUD, the touch buttons and the hologram
//                 read its fields; nothing here changes the simulation.
//   BuildPreview  the hologram (one shared box + edges + turret arrow, green / red by checkPlace) and the reach ring on the
//                 ground round the own mech, plus the outline of the structure a context action would act on.
//
// Rules are never copied: the hologram's colour, the snapped footprint and the deny reason come from checkPlace of C74
// on the simulation the view reads (a network client: the mirror - the same checks as the host, a snapshot late).
// full = false every frame, the cut-off flood fill (full = true) only when the rounded place / rotation / type or the
// structures changed.
//
// Command (C74 note "API pro C76", coordinator 2026-12-11): an op acts on its edge in the simulation, so it is HELD in the
// command until the simulation answers for the own mech (WORK_START / BUILD_DENIED / STRUCTURE_REMOVED / WORK_END) but at
// least NET_SESSION.cmdRedundancy ticks (a lost packet must not lose it) and at most control.holdMaxSeconds; then one tick
// 0 before the next op. A place the local check already refuses is not sent (the deny reason shows at once).
//
// In the bar: fire buttons / touch "Place" = place, energy preset keys 1-3 / D-pad = type, RB / lock = next type, wheel /
// rotate key / pad A / touch = quarter turn, buildMenu or pad B = close. While the bar is open the arena drops fire, lock
// and energy presets from the command (suppress). Out of the bar: repair key / pad A / touch = repair the aimed structure,
// demolish key / pad B / touch held demolishHoldSeconds = demolish the aimed own one, pad B = cancel the own work.

import * as THREE from 'three';
import { DEFENSE_BUILD_VIEW, NET_SESSION } from '../config.js';
import { EV, SURFACE } from '../sim/events.js';
import { TEAM } from '../sim/world.js';
import { castSegment, createHit } from '../sim/raycast.js';
import { PHASE } from '../sim/ArenaSim.js';
import { STRUCTURE_KIND, distToBox } from '../sim/defenseWorld.js';
import {
  BUILD_OP, BUILD_DENY, BUILD_ROTATIONS, WORK, checkPlace, createPlace, structureOfObstacle,
} from '../sim/structures.js';

const EPS = 1e-6;
const QUARTER = Math.PI / 2;

/** What a context action on the aimed structure would do (BuildControl.targetAction) */
export const TARGET_ACTION = Object.freeze({ NONE: 0, REPAIR: 1, DEMOLISH: 2, BOTH: 3 });

/** BUILD_DENY code -> i18n key part (defense.build.deny.<key>); unknown codes = 'generic' */
export const DENY_KEY = Object.freeze(Object.fromEntries(Object.entries(BUILD_DENY).map(([k, v]) => [v,
  k.toLowerCase().replace(/_([a-z])/g, (_, c) => c.toUpperCase())])));

const hit = createHit();

export class BuildControl {
  /**
   * @param {object} sim  ArenaSim the view reads (client: the mirror)
   * @param {{ cfg?: object, onSound?: (id: string) => void }} [opts]  cfg = DEFENSE_BUILD_VIEW; onSound = a UI sound id
   *   (DEFENSE_AUDIO.build.open / deny: the bar opened, a local refusal)
   */
  constructor(sim, { cfg = DEFENSE_BUILD_VIEW, onSound = null } = {}) {
    this.sim = sim;
    this.cfg = cfg;
    this.onSound = onSound;
    this.build = sim.world.defense?.build ?? null;
    this.types = this.build ? this.build.types : [];
    this.place = createPlace();      // footprint of the hologram (after snapping)
    this.wantX = 0; this.wantZ = 0;  // rounded wanted centre (what the command sends)
    // last place / rotation / type / structures version the cut-off check (full) ran for, and its code
    this.full = { valid: false, x: 0, z: 0, rot: 0, type: 0, ver: 0, code: BUILD_DENY.OK };
    this.minHoldTicks = Math.max(1, NET_SESSION.cmdRedundancy | 0);
    this.maxHoldTicks = Math.max(this.minHoldTicks, Math.ceil(cfg.control.holdMaxSeconds / sim.dt));
    // touch buttons (TouchSource.setBuildUi), refreshed by aim()
    this.touchUi = { toggle: false, open: false, typeCount: this.types.length, selected: 0, placeOk: false,
      repair: false, demolish: false };
    this.stats = { built: 0 };       // own structures finished this round (round statistics)
    this.reset();
  }

  /** The simulation builds at all (map with a build section and the match option on: C74 sim.structures) */
  get available() { return !!this.sim.structures && !!this.build; }

  /** New round: bar closed, nothing held */
  reset() {
    this.open = false;
    this.type = 0;
    this.rot = 0;
    this.code = BUILD_DENY.NO_BUILD;   // checkPlace of the hologram (OK = green)
    this.full.valid = false;
    this.target = -1;                  // structure slot aimed at (-1 none)
    this.targetAction = TARGET_ACTION.NONE;
    this.targetFar = false;            // aimed, but out of reach for its action
    this.op = BUILD_OP.NONE;           // op held in the command
    this.opTicks = 0;
    this.opAnswered = false;
    this.gap = false;                  // one tick 0 due before the next op
    this.pending = BUILD_OP.NONE;      // requested, not yet in the command
    this.pendingTarget = -1;
    this.cmdType = 0; this.cmdX = 0; this.cmdZ = 0; this.cmdRot = 0; this.cmdTarget = -1;
    this.prevFire = true;              // no place on the first frame (a held fire button)
    this.demolishHeld = 0;             // s the demolish button is held on an own structure
    this.demolishDone = false;
    this.denyCode = -1;                // last refusal (own) for the HUD, -1 none
    this.denyTimer = 0;
    this.denySeq = 0;                  // + 1 per refusal (the HUD restarts its line)
    this.suppress = false;             // the bar takes fire / lock / energy presets this frame
    this.stats.built = 0;
  }

  /** The own mech can build now (alive, round running, structures on) */
  canAct() {
    const sim = this.sim;
    const p = sim.player;
    return this.available && sim.phase === PHASE.PLAYING && !!p && p.alive && !(sim.winnerTeam >= 0);
  }

  /** Opens / closes the bar (sound on opening) */
  setOpen(on) {
    if (on === this.open) return;
    this.open = on;
    this.full.valid = false;
    if (on) this.onSound?.('open');
  }

  /**
   * The frame's actions (call once per frame before the ticks run). a = InputManager.actions; dt = frame seconds.
   * Sets `suppress` (the arena then drops fire / lock / energy presets from this frame's command).
   */
  input(a, dt) {
    const fire = a.fireLeft || a.fireRight || a.fireLeftPressed || a.fireRightPressed;
    const fireEdge = fire && !this.prevFire;
    this.prevFire = fire;
    if (this.denyTimer > 0) this.denyTimer = Math.max(0, this.denyTimer - dt);
    if (!this.canAct()) {
      this.setOpen(false);
      this.suppress = false;
      this.pending = BUILD_OP.NONE;   // review C76 #8: a request never outlives death / the round (no stale op later)
      this.demolishHeld = 0;
      this.demolishDone = false;
      return;
    }
    const n = this.types.length;
    if (a.buildMenu) this.setOpen(!this.open);
    if (this.open) {
      this.suppress = true;
      if (a.buildCancel) { this.setOpen(false); return; }
      if (a.buildSelect >= 0 && a.buildSelect < n) this.type = a.buildSelect;
      if (a.buildCycle !== 0 && n > 0) this.type = (((this.type + a.buildCycle) % n) + n) % n;
      if (a.buildRotate !== 0) this.rot = (((this.rot + a.buildRotate) % BUILD_ROTATIONS) + BUILD_ROTATIONS) % BUILD_ROTATIONS;
      if (fireEdge || a.buildPlace) this.requestBuild();
      this.demolishHeld = 0;
      return;
    }
    this.suppress = false;
    const p = this.sim.player;
    if (a.buildCancel && p.work !== WORK.NONE) this.request(BUILD_OP.CANCEL, -1);
    const t = this.target;
    const act = this.targetAction;
    if (a.buildRepair && t >= 0 && (act & TARGET_ACTION.REPAIR) && !this.targetFar) this.request(BUILD_OP.REPAIR, t);
    if (a.buildDemolish && t >= 0 && (act & TARGET_ACTION.DEMOLISH) && !this.targetFar) {
      this.demolishHeld += dt;
      if (!this.demolishDone && this.demolishHeld >= this.cfg.control.demolishHoldSeconds) {
        this.demolishDone = true;
        this.request(BUILD_OP.DEMOLISH, t);
      }
    } else {
      this.demolishHeld = 0;
      if (!a.buildDemolish) this.demolishDone = false;
    }
  }

  /** Demolish hold progress 0..1 (HUD) */
  get demolishShare() {
    return this.demolishDone ? 0 : Math.min(1, this.demolishHeld / Math.max(EPS, this.cfg.control.demolishHoldSeconds));
  }

  /** Place the hologram: refused locally = the reason at once (nothing sent), else a BUILD op */
  requestBuild() {
    if (this.code !== BUILD_DENY.OK) { this.showDeny(this.code); return; }
    this.cmdType = this.type;
    this.cmdX = this.wantX;
    this.cmdZ = this.wantZ;
    this.cmdRot = this.rot;
    this.pending = BUILD_OP.BUILD;
    this.pendingTarget = -1;
  }

  request(op, target) {
    this.pending = op;
    this.pendingTarget = target;
  }

  /** Refusal line for the HUD; sound = also the deny sound (a local refusal - the host's EV.BUILD_DENIED is voiced by
   *  ArenaAudio, review C76 #7) */
  showDeny(code, sound = true) {
    this.denyCode = code;
    this.denyTimer = this.cfg.control.denySeconds;
    this.denySeq++;
    if (sound) this.onSound?.('deny');
  }

  /** Not aiming this frame (spectator / overview): nothing offered, no target (review C76 #12) */
  clearAim() {
    const ui = this.touchUi;
    ui.toggle = false; ui.open = false; ui.placeOk = false; ui.repair = false; ui.demolish = false;
    this.target = -1;
    this.targetAction = TARGET_ACTION.NONE;
    this.targetFar = false;
    this.code = BUILD_DENY.DEAD;
  }

  /**
   * Hologram place and the context target from the eye (call once per frame after input, before drawing).
   * (ex, ey, ez) = eye in the world, yaw / pitch = view angles (yaw 0 = -Z, + = left; pitch + = up).
   */
  aim(ex, ey, ez, yaw, pitch) {
    const sim = this.sim;
    const ui = this.touchUi;
    const can = this.canAct();
    ui.toggle = can;
    ui.open = can && this.open;
    ui.selected = this.type;
    ui.typeCount = this.types.length;
    this.target = -1;
    this.targetAction = TARGET_ACTION.NONE;
    this.targetFar = false;
    if (!can) { ui.placeOk = false; ui.repair = false; ui.demolish = false; this.code = BUILD_DENY.DEAD; return; }
    const cp = Math.cos(pitch);
    const dx = -Math.sin(yaw) * cp, dy = Math.sin(pitch), dz = -Math.cos(yaw) * cp;
    const L = this.cfg.aimRayLength;
    castSegment(sim, ex, ey, ez, ex + dx * L, ey + dy * L, ez + dz * L, TEAM.NONE, hit);
    if (hit.surface === SURFACE.OBSTACLE) {
      const slot = structureOfObstacle(sim, hit.index);
      const s = slot >= 0 ? sim.structures.list[slot] : null;
      if (s && s.active) this.aimStructure(s);
    }
    if (this.open) this.aimPlace(ex, ey, ez, dx, dy, dz, yaw);
    ui.placeOk = this.open && this.code === BUILD_DENY.OK;
    ui.repair = !this.open && (this.targetAction & TARGET_ACTION.REPAIR) !== 0 && !this.targetFar;
    ui.demolish = !this.open && (this.targetAction & TARGET_ACTION.DEMOLISH) !== 0 && !this.targetFar;
  }

  /** Context target: repair (finished, damaged, any owner) / demolish (own); far = out of the op's reach */
  aimStructure(s) {
    const sim = this.sim;
    const p = sim.player;
    let act = TARGET_ACTION.NONE;
    if (s.done && s.hp < s.maxHp - EPS) act |= TARGET_ACTION.REPAIR;
    if (s.owner === sim.playerIndex) act |= TARGET_ACTION.DEMOLISH;
    this.target = s.slot;
    this.targetAction = act;
    const d = distToBox(p.x, p.z, s.box);
    const reach = act === TARGET_ACTION.DEMOLISH ? this.build.placeMax
      : act === TARGET_ACTION.REPAIR ? this.build.repair.range
        : Math.max(this.build.placeMax, this.build.repair.range);
    this.targetFar = d > reach;
  }

  /** Ground point along the view, clamped to placeMin..placeMax from the mech, rounded; checkPlace of C74 */
  aimPlace(ex, ey, ez, dx, dy, dz, yaw) {
    const sim = this.sim;
    const p = sim.player;
    const h = this.cfg.hologram;
    let gx, gz;
    if (dy < -EPS && ey > 0) {
      const t = ey / -dy;
      gx = ex + dx * t; gz = ez + dz * t;
    } else {
      gx = ex - Math.sin(yaw) * this.build.placeMax;
      gz = ez - Math.cos(yaw) * this.build.placeMax;
    }
    let ox = gx - p.x, oz = gz - p.z;
    let d = Math.sqrt(ox * ox + oz * oz);
    if (d < EPS) { ox = -Math.sin(yaw); oz = -Math.cos(yaw); d = 1; }
    const lo = this.build.placeMin + h.rangeMargin, hi = this.build.placeMax - h.rangeMargin;
    const want = d < lo ? lo : d > hi ? hi : d;
    const step = h.step;
    this.wantX = Math.round((p.x + (ox / d) * want) / step) * step;
    this.wantZ = Math.round((p.z + (oz / d) * want) / step) * step;
    const me = sim.playerIndex;
    this.place.hw = 0;   // an early refusal leaves no footprint: the hologram then uses the wanted centre
    let code = checkPlace(sim, me, this.type, this.wantX, this.wantZ, this.rot, this.place, false);
    if (code === BUILD_DENY.OK) {
      const f = this.full;
      const ver = sim.structures.version;
      if (!f.valid || f.x !== this.wantX || f.z !== this.wantZ || f.rot !== this.rot || f.type !== this.type || f.ver !== ver) {
        f.valid = true; f.x = this.wantX; f.z = this.wantZ; f.rot = this.rot; f.type = this.type; f.ver = ver;
        f.code = checkPlace(sim, me, this.type, this.wantX, this.wantZ, this.rot, this.place, true);
      }
      code = f.code;
    }
    this.code = code;
  }

  /** The tick's build fields of the command (call for every tick the own mech is steered) */
  fill(cmd) {
    if (this.op !== BUILD_OP.NONE) {
      this.opTicks++;
      if ((this.opAnswered && this.opTicks > this.minHoldTicks) || this.opTicks > this.maxHoldTicks) {
        this.op = BUILD_OP.NONE;
        this.gap = true;
      }
    }
    if (this.op === BUILD_OP.NONE) {
      if (this.gap) this.gap = false;
      else if (this.pending !== BUILD_OP.NONE && this.available) {
        this.op = this.pending;
        this.cmdTarget = this.pendingTarget;
        this.pending = BUILD_OP.NONE;
        this.opTicks = 1;
        this.opAnswered = false;
      }
    }
    cmd.buildOp = this.op;
    cmd.buildType = this.cmdType;
    cmd.buildX = this.cmdX;
    cmd.buildZ = this.cmdZ;
    cmd.buildRot = this.cmdRot;
    cmd.buildTarget = this.cmdTarget;
  }

  /** A tick the player does not steer (pause, boot): nothing held, nothing sent */
  fillIdle(cmd) {
    this.op = BUILD_OP.NONE;
    this.pending = BUILD_OP.NONE;
    this.gap = false;
    cmd.buildOp = BUILD_OP.NONE;
    cmd.buildTarget = -1;
  }

  /** Simulation events: answers to the held op, refusals of the own mech, own finished structures */
  onEvent(e) {
    const me = this.sim.playerIndex;
    switch (e.type) {
      case EV.BUILD_DENIED:
        if (e.a !== me) break;
        this.opAnswered = true;
        this.showDeny(e.b, false);
        break;
      case EV.WORK_START: if (e.a === me) this.opAnswered = true; break;
      case EV.WORK_END: if (e.a === me && this.op === BUILD_OP.CANCEL) this.opAnswered = true; break;
      case EV.STRUCTURE_REMOVED: if (e.d === me && this.op === BUILD_OP.DEMOLISH) this.opAnswered = true; break;
      case EV.STRUCTURE_DONE: if (e.b === me) this.stats.built++; break;
      default: break;
    }
  }
}

// ---------------------------------------------------------------------------------------------------- hologram

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const Y_AXIS = new THREE.Vector3(0, 1, 0);

export class BuildPreview {
  /**
   * @param {THREE.Scene} scene
   * @param {object} sim
   * @param {BuildControl} control
   * @param {object} [cfg] DEFENSE_BUILD_VIEW
   */
  constructor(scene, sim, control, cfg = DEFENSE_BUILD_VIEW) {
    this.scene = scene;
    this.sim = sim;
    this.control = control;
    this.cfg = cfg;
    const h = cfg.hologram;
    this.okColor = new THREE.Color(h.okColor);
    this.badColor = new THREE.Color(h.badColor);
    this.group = new THREE.Group();
    this.group.name = 'buildPreview';
    this.boxGeo = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
    this.edgeGeo = new THREE.EdgesGeometry(this.boxGeo);
    this.fillMat = new THREE.MeshBasicMaterial({ color: h.okColor, transparent: true, opacity: h.opacity,
      depthWrite: false });
    this.edgeMat = new THREE.LineBasicMaterial({ color: h.okColor, transparent: true, opacity: h.edgeOpacity });
    this.fill = new THREE.Mesh(this.boxGeo, this.fillMat);
    this.edges = new THREE.LineSegments(this.edgeGeo, this.edgeMat);
    this.arrowGeo = new THREE.ConeGeometry(0.35, 1, 6).rotateX(-Math.PI / 2).translate(0, 0, -0.5);   // points to -Z
    this.arrow = new THREE.Mesh(this.arrowGeo, this.fillMat);
    this.fill.renderOrder = 2;
    this.edges.renderOrder = 3;
    this.group.add(this.fill, this.edges, this.arrow);
    this.group.visible = false;
    // context outline: the aimed structure (repair / demolish colour)
    this.targetMat = new THREE.LineBasicMaterial({ color: h.rangeColor, transparent: true, opacity: h.edgeOpacity });
    this.targetEdges = new THREE.LineSegments(this.edgeGeo, this.targetMat);
    this.targetEdges.visible = false;
    this.targetEdges.renderOrder = 3;
    // reach ring round the own mech (placeMax)
    const build = sim.world.defense?.build;
    const R = build ? build.placeMax : 1;
    this.ringGeo = new THREE.RingGeometry(Math.max(0, R - h.rangeBand), R, h.rangeSegments).rotateX(-Math.PI / 2);
    this.ringMat = new THREE.MeshBasicMaterial({ color: h.rangeColor, transparent: true, opacity: h.rangeOpacity,
      depthWrite: false, side: THREE.DoubleSide });
    this.ring = new THREE.Mesh(this.ringGeo, this.ringMat);
    this.ring.renderOrder = 1;
    this.ring.visible = false;
    scene.add(this.group, this.targetEdges, this.ring);
    this.shownOk = null;
  }

  /** alpha = interpolation between ticks (the ring follows the own mech) */
  update(alpha) {
    const c = this.control;
    const sim = this.sim;
    const p = sim.player;
    const h = this.cfg.hologram;
    // QA C76: hidden while the own mech works (the hologram covered the growing structure)
    const show = c.open && c.canAct() && c.types.length > 0 && p.work === WORK.NONE;
    this.group.visible = show;
    this.ring.visible = show;
    if (show) {
      const pl = c.place;
      const T = c.types[c.type];
      const ok = c.code === BUILD_DENY.OK;
      if (ok !== this.shownOk) {
        this.shownOk = ok;
        const col = ok ? this.okColor : this.badColor;
        this.fillMat.color.copy(col);
        this.edgeMat.color.copy(col);
      }
      // footprint after the snap (checkPlace out); before a valid result (e.g. RANGE early) the wanted centre
      const odd = c.rot & 1;
      const hw = pl.hw > 0 ? pl.hw : (odd ? T.d : T.w) / 2;
      const hd = pl.hd > 0 ? pl.hd : (odd ? T.w : T.d) / 2;
      const x = pl.hw > 0 ? pl.x : c.wantX;
      const z = pl.hw > 0 ? pl.z : c.wantZ;
      this.fill.position.set(x, h.lift, z);
      this.fill.scale.set(hw * 2, T.h, hd * 2);
      this.edges.position.copy(this.fill.position);
      this.edges.scale.copy(this.fill.scale);
      const turret = T.kind === STRUCTURE_KIND.TURRET;
      this.arrow.visible = turret;
      if (turret) {
        // the front of a turret = the structure's yaw of its quarter turn (its head turns anyway: a hint only)
        _q.setFromAxisAngle(Y_AXIS, c.rot * QUARTER);
        _p.set(0, 0, -hd - h.arrowLength * 0.5).applyQuaternion(_q);
        this.arrow.position.set(x + _p.x, h.lift + h.arrowLift, z + _p.z);
        this.arrow.quaternion.copy(_q);
        this.arrow.scale.setScalar(h.arrowLength);
      }
      const px = p.prevX + (p.x - p.prevX) * alpha, pz = p.prevZ + (p.z - p.prevZ) * alpha;
      this.ring.position.set(px, h.rangeY, pz);
    }
    const t = !c.open && c.target >= 0 && c.targetAction !== TARGET_ACTION.NONE ? sim.structures.list[c.target] : null;
    this.targetEdges.visible = !!t && t.active;
    if (t && t.active) {
      const b = t.box;
      _p.set((b.minX + b.maxX) / 2, 0, (b.minZ + b.maxZ) / 2);
      const g = h.targetGrow;
      _s.set(b.maxX - b.minX + g, t.h + g, b.maxZ - b.minZ + g);
      _m.compose(_p, _q.identity(), _s);
      this.targetEdges.matrixAutoUpdate = false;
      this.targetEdges.matrix.copy(_m);
      this.targetMat.color.set(c.targetFar ? h.badColor
        : (c.targetAction & TARGET_ACTION.REPAIR) ? this.cfg.hologram.okColor : h.rangeColor);
    }
  }

  dispose() {
    this.scene.remove(this.group, this.targetEdges, this.ring);
    for (const g of [this.boxGeo, this.edgeGeo, this.arrowGeo, this.ringGeo]) g.dispose();
    for (const m of [this.fillMat, this.edgeMat, this.targetMat, this.ringMat]) m.dispose();
  }
}
