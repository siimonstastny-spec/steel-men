// Steel Men – [NM3-W1] moving and glowing nodes of the V2 parts (docs/notes/nm3-w1.md). DISPLAY ONLY: reads the state of the
// mech (attacks, harpoon, reactor heat, blink, blast tick), writes nothing the simulation could read.
//
// The nodes are the loose joints of the part (MechV2Assets asset.movers): PART_MOTION.nodes says by node name what drives
// them, extras give the order in a chain (`chain`) and the stage (`glow_stage`). No part or faction is named here. Every
// drive is a function of the time since the last attack of the part (or of the mech's state), so nothing piles up:
//   recoil ram rivets        every shot of the burst (barrel i % count)
//   drillFeed drillSpin spike the melee hit; whip = keyed poses, link after link
//   finger                   closes and holds the growing orb, opens at the shot
//   coil stage aura          emission: charging coils, lenses by the damage ramp / ribs by the reactor heat, command ring
//   stomp                    one leg is lifted, lands at the hit and its ram fires (mech.blastTick)
//   harpoon winch drone      placed in the world after the joints (place): fly to their target and back
//   phaseRing dish           turn all the time
// Render side per drawn frame (robots in view only): pose() before the joints, place() after them. No allocation per frame.
import * as THREE from 'three';
import { PART_MOTION as M, PART_FX } from '../../config.js';
import { rampNow } from '../../game/Combat.js';

const TAU = Math.PI * 2;
const DEG = Math.PI / 180;
const LONG_AGO = -1e9;           // start time of "never attacked"
const TINY = 1e-6;
const HARPOON_REST = 0, HARPOON_OUT = 1, HARPOON_HELD = 2, HARPOON_BACK = 3;
const DRONE_RISE_SHARE = 0.25;   // share of the flight in which a drone leaves its cell along the cell's axis
const SPIN_UP = 0.15;            // s until the drill turns at full speed
const EVENT_WINDOW = 0.15;       // s after its moment an effect may still start (robot back in view: too late)
const LEG_SEGS = ['thigh', 'shin', 'foot'];

const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _c = new THREE.Vector3();
const _d = new THREE.Vector3();
const _axis = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _r = new THREE.Matrix4();

const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const smooth = (x) => { const k = clamp01(x); return k * k * (3 - 2 * k); };
const lerp = (a, b, k) => a + (b - a) * k;

/** Turns the +Y axis of matrix m (shortest way) to the unit vector dir and puts its origin at `at` */
function pointY(m, dir, at) {
  _axis.setFromMatrixColumn(m, 1);
  const len = _axis.length();
  if (len < TINY) { m.setPosition(at); return; }
  _axis.divideScalar(len);
  _r.makeRotationFromQuaternion(_q.setFromUnitVectors(_axis, dir));
  m.setPosition(0, 0, 0).premultiply(_r).setPosition(at);
}

/** Point of a unit effects aim at (middle of the body), or false when it is gone */
function bodyPoint(u, out) {
  if (!u?.position || u.removed) return false;
  out.copy(u.position);
  out.y += u.aimHeight ?? 1;
  return true;
}

/** Motion of a visual, or null when none of its parts has a driven node (rebuild only) */
export function createMechV2Motion(visual) {
  if (!M.enabled) return null;
  for (const s of visual.slotList) if (s.asset.movers.length) return new MechV2Motion(visual);
  return null;
}

/** Runtime of one mounted part with driven nodes */
class PartRig {
  constructor(slot) {
    const asset = slot.asset;
    const n = asset.joints.length;
    this.slot = slot;
    this.part = slot.part;
    this.movers = asset.movers;
    this.count = asset.moverCount;
    this.sign = asset.side === 'minusX' ? -1 : 1; // hinge axes of the mirrored arm file turn the other way
    slot.slide = new Float32Array(n);
    slot.turn = new Float32Array(n);
    slot.glow = new Float32Array(n).fill(1);
    this.rested = false;       // slide / turn are all 0
    // last attack of the part: start, attack time, time of the hit / first shot, shots, gap between them
    this.t0 = LONG_AGO; this.dur = 1; this.hit = 1; this.shots = 1; this.gap = 0; this.stats = null;
    this.hitDone = true;       // the one-off effect of the hit has been shown
    this.angle = 0;            // rad, turning node of the part (drill / winch / ring / dish)
    this.rate = 0;             // rad/s, drill
    this.acc = 0;              // spark accumulator
    this.has = (drive) => asset.moverCount[drive] > 0;
    this.socket = asset.sockets.findIndex((k) => /^socket_(Orb|Whip|Spike|Drill)_/i.test(k.name)); // effect point of the part
    this.beam = this.has('stage') ? { until: LONG_AGO, to: new THREE.Vector3(), unit: null, offset: new THREE.Vector3() } : null;
    this.harpoon = null;
    this.drones = null;
    const joints = (drive) => { const out = []; for (const m of this.movers) if (m.drive === drive) out[m.index] = m.joint; return out; };
    if (this.has('harpoon')) {
      this.harpoon = { joint: joints('harpoon')[0], phase: HARPOON_REST, t0: 0, tip: new THREE.Vector3(), from: new THREE.Vector3() };
    }
    if (this.has('drone')) {
      const list = joints('drone').filter((j) => j !== undefined);
      this.drones = {
        joints: list,
        pos: list.map(() => new THREE.Vector3()), aim: list.map(() => new THREE.Vector3()), out: new Uint8Array(list.length),
        goal: new THREE.Vector3(), shotTo: list.map(() => new THREE.Vector3()), shotSet: new Uint8Array(list.length), any: false,
      };
    }
    this.legs = this.has('stomp') ? this.#legs(asset) : null;
  }

  // Leg joints of both sides (0 = +x, 1 = −x) and the matrices that replace the rig nodes while a leg is lifted
  #legs(asset) {
    const side = (name) => ({
      joints: LEG_SEGS.map((seg) => asset.jointByName.get(`${seg}:${name}`) ?? -1),
      over: LEG_SEGS.map(() => new THREE.Matrix4()),
    });
    return { sides: [side('plusX'), side('minusX')], lifted: 0, lifting: false, fired: LONG_AGO, both: true, applied: false };
  }

  shotTime(i) { return this.hit + i * this.gap; }
}

export class MechV2Motion {
  constructor(visual) {
    this.visual = visual;
    this.mech = visual.mech;
    this.anim = visual.animV2;     // clock: simulated time (stamps) / drawn time (poses); own clock without a rig
    this.clock = 0;
    this.last = -1;                // drawn time of the last frame
    this.now = 0;
    this.dt = 0;
    this.fade = 0;                 // 0..1 how far the robot has faded away (phase legs; MechV2Visual.setCloaked)
    this.appear = 0;
    this.blinking = false;
    this.blast = this.mech.blastTick ?? -1;
    this.rigs = [];
    for (const s of visual.slotList) if (s.asset.movers.length) this.rigs.push(new PartRig(s));
    this.phase = this.rigs.find((r) => r.has('phaseRing')) ?? null;
    this.stomp = this.rigs.find((r) => r.legs) ?? null;
  }

  #stamp() { return this.anim ? this.anim.gameTime : this.clock; }

  #drawn() { return this.anim ? this.anim.consumed : this.clock; }

  #rigOf(part) {
    for (let i = 0; i < this.rigs.length; i++) if (this.rigs[i].part === part) return this.rigs[i];
    return null;
  }

  /** PartFx of the world's effects (null headless / without a world) */
  #fx() {
    const e = this.mech.world?.effects;
    return e && !e.headless ? e.partFx ?? null : null;
  }

  /** Faction that built the fusion `part` when the part is one of the moving ones, else null (Effects: colour of its shots) */
  makerOf(part) { return this.#rigOf(part)?.part.fusionMaker ?? null; }

  // ---------------------------------------------------------------- events (simulation step)

  /** One attack of a weapon part begins (ModularMech.#fireWeapon through MechV2MuzzleFx.attack) */
  attack(part, stats, duration, shots = 1) {
    const r = this.#rigOf(part);
    if (!r) return;
    r.t0 = this.#stamp();
    r.dur = Math.max(TINY, duration || 0);
    r.hit = r.dur * (stats.hitAt ?? 1);
    r.shots = Math.max(1, shots | 0);
    r.gap = stats.burstInterval ?? M.burstInterval;
    r.stats = stats;
    r.hitDone = false;
    if (r.legs) {
      const m = this.mech;
      r.legs.lifting = !(Math.abs(m.speed ?? 0) > M.stomp.maxSpeed) && !m.inFlight;
      if (r.legs.lifting) r.legs.lifted = 1 - r.legs.lifted;
    }
    if (r.drones) this.#launch(r.drones);
  }

  // The swarm heads for the mech's target (a point ahead without one); every shot then names the target of its drones
  #launch(D) {
    const m = this.mech;
    const t = m.faceTarget ?? m.order?.target ?? null;
    if (!bodyPoint(t, D.goal)) {
      D.goal.copy(m.position);
      D.goal.x += Math.sin(m.rotation.y) * M.drones.ahead;
      D.goal.z += Math.cos(m.rotation.y) * M.drones.ahead;
      D.goal.y += m.aimHeight ?? 1;
    }
    D.shotSet.fill(0);
    for (let i = 0; i < D.aim.length; i++) if (!D.out[i]) D.aim[i].copy(D.goal);
  }

  // Direction of a shot into out: towards `to`, else (projectile) along the drawn barrel; false = unknown
  #shotDir(part, index, from, to, out) {
    if (!to) return this.visual.muzzleWorld(part, index, _b, out);
    out.subVectors(to, from);
    const len = out.length();
    if (len < TINY) return false;
    out.divideScalar(len);
    return true;
  }

  /**
   * A shot of `part` is drawn (Effects.tracer / projectile): shot number, start and end point (null = a projectile that is
   * still to fly). @returns {boolean} true = the motion draws the shot itself (held beam)
   */
  shot(part, index, from, to) {
    const r = this.#rigOf(part);
    if (!r) return false;
    const fx = this.#fx();
    if (!fx) return false;
    const st = r.stats;
    if (r.drones && to) {
      const D = r.drones;
      const k = index % D.shotTo.length;
      D.shotTo[k].copy(to);
      D.shotSet[k] = 1;
      // the other drones of this shot fire too (the simulated shot is drawn from drone `index`)
      for (let i = k + r.shots; i < D.pos.length; i += r.shots) if (D.out[i]) fx.flash(D.pos[i], to, fx.colorOf(part), PART_FX.beam.width * 0.5, PART_FX.lance.seconds);
      return false;
    }
    if (r.beam && to && st?.beam === 'continuous') {
      if (!this.visual.poseFresh()) return false;
      const B = r.beam;
      const w = this.#rampWeapon(part);
      B.unit = w ? this.mech.world.entities.get(w.rampTarget) ?? null : null;
      B.to.copy(to);
      if (B.unit?.position) B.offset.subVectors(to, B.unit.position); else B.unit = null;
      B.until = this.#stamp() + r.dur + (st.cooldown ?? 0) + PART_FX.beam.gap;
      return true;
    }
    if (r.has('coil') && this.#shotDir(part, index, from, to, _d)) {
      _a.copy(from).addScaledVector(_d, PART_FX.rail.length);
      fx.flash(from, _a, fx.colorOf(part), PART_FX.rail.width, PART_FX.rail.seconds);
    } else if (r.has('ram') && this.#shotDir(part, index, from, to, _d)) {
      fx.emit(PART_FX.metalSpark, PART_FX.crack.sparks, from, _d, null);
    }
    return false;
  }

  /** Drawn start of shot `index` when it does not leave a socket (a drone in the air); false = the socket / muzzle rules */
  shotStart(slot, index, out) {
    for (let i = 0; i < this.rigs.length; i++) {
      const r = this.rigs[i];
      if (r.slot !== slot || !r.drones) continue;
      const k = index % r.drones.pos.length;
      if (!r.drones.out[k]) return false;
      out.copy(r.drones.pos[k]);
      return true;
    }
    return false;
  }

  /** Simulation step: own clock, blast of the stomp legs, fading of the phase legs */
  tick(dt) {
    this.clock += dt;
    const m = this.mech;
    if (this.stomp && m.blastTick !== this.blast) {
      this.blast = m.blastTick;
      const L = this.stomp.legs;
      L.fired = this.#stamp();
      L.both = !L.lifting;
    }
    if (!this.phase) return;
    const P = M.phase;
    const t = m.blinkT ?? -1;
    if (t >= 0 && !m.destroyed) {
      if (!this.blinking) { this.blinking = true; this.#blinkRing(); }
      this.fade = P.fade * clamp01(t);
    } else if (this.blinking) { // appeared at the landing point
      this.blinking = false;
      this.appear = P.appear;
      this.fade = P.fade;
      this.#blinkRing();
    } else if (this.fade > 0) {
      this.appear -= dt;
      this.fade = this.appear > 0 ? P.fade * (this.appear / P.appear) : 0;
    }
  }

  #blinkRing() {
    if (this.visual.shown) this.#fx()?.blink(this.mech, this.phase.part);
  }

  // ---------------------------------------------------------------- pose (render side, before the joint matrices)

  /** Shifts, turns and emission of every driven node for the drawn time. level = building quality level (detail range) */
  pose(level) {
    const now = this.#drawn();
    const d = this.last < 0 ? 0 : now - this.last;
    this.dt = d < 0 ? 0 : d > M.maxStep ? M.maxStep : d;
    this.last = now;
    this.now = now;
    const maxLod = M.maxLod[level] ?? 0;
    const alive = !this.mech.destroyed;
    for (let i = 0; i < this.rigs.length; i++) {
      const r = this.rigs[i];
      const lod = r.slot.drawnLod;
      const near = alive && lod <= maxLod;
      const t = now - r.t0;
      if (r.legs) this.#liftLeg(r, near ? t : -1);
      if (near) { this.#advance(r, t); r.rested = false; } else if (!r.rested) {
        r.slot.slide.fill(0);
        r.slot.turn.fill(0);
        r.rested = true;
      }
      const { slide, turn, glow } = r.slot;
      const lit = r.has('stage') ? this.#litStages(r) : 0;
      for (let k = 0; k < r.movers.length; k++) {
        const m = r.movers[k];
        if (near) this.#move(r, m, t, slide, turn);
        glow[m.joint] = alive ? this.#glow(r, m, t, lit) : 1;
      }
    }
  }

  // Turning nodes: angle integrated over the drawn time
  #advance(r, t) {
    const d = this.dt;
    let rate = 0;
    if (r.has('drillSpin')) {
      const full = M.drill.turnsPerSecond * TAU;
      const on = t >= 0 && t < r.hit + M.drill.hold;
      r.rate = on ? Math.min(full, r.rate + (full / SPIN_UP) * d) : Math.max(0, r.rate - (full / M.drill.spinDown) * d);
      rate = r.rate;
    } else if (r.harpoon) {
      const p = r.harpoon.phase;
      rate = TAU * (p === HARPOON_OUT ? M.winch.out : p === HARPOON_HELD ? M.winch.held : p === HARPOON_BACK ? M.winch.back : 0);
    } else if (r.has('phaseRing')) {
      rate = TAU * M.phaseRing.turnsPerSecond * (this.fade > 0 ? M.phaseRing.blinkFactor : 1);
    } else if (r.has('dish')) {
      rate = this.mech.active ? TAU * M.dish.turnsPerSecond : 0;
    }
    r.angle = (r.angle + rate * d) % TAU;
  }

  #move(r, m, t, slide, turn) {
    const j = m.joint;
    switch (m.drive) {
      case 'recoil': slide[j] = -m.travel * this.#recoil(r, m, t); break;
      case 'ram': slide[j] = -m.travel * this.#ram(r, t); break;
      case 'rivets': slide[j] = m.travel * this.#rivets(r, t); break;
      case 'drillFeed': slide[j] = m.travel * this.#thrust(t - r.hit, r.hit * M.drill.rise, M.drill.hold, M.drill.back); break;
      case 'spike': slide[j] = m.travel * this.#thrust(t - r.hit, M.spike.thrust, M.spike.hold, M.spike.back); break;
      case 'stomp': slide[j] = m.travel * this.#stompRam(r, r.slot.asset.joints[j].pivot.x >= 0 ? 0 : 1); break;
      case 'phaseRing': {
        const side = r.slot.asset.joints[j].pivot.x >= 0 ? 1 : -1;
        const hz = this.fade > 0 ? M.phaseRing.blinkBobHz : M.phaseRing.bobHz;
        turn[j] = r.angle * side;
        slide[j] = m.travel * M.phaseRing.bobShare * side * Math.sin(TAU * hz * this.now);
        break;
      }
      case 'drillSpin': case 'winch': case 'dish': turn[j] = r.angle; break;
      case 'finger': turn[j] = r.sign * DEG * this.#finger(r, t); break;
      case 'whip': turn[j] = r.sign * DEG * this.#whip(r, m.index, t); break;
      default: break; // harpoon, drone: place()
    }
  }

  // Share 0..1 the barrel is thrown back: the last shot of this barrel (twin barrels take turns)
  #recoil(r, m, t) {
    const n = r.count.recoil;
    for (let i = r.shots - 1; i >= 0; i--) {
      if (i % n !== m.index) continue;
      const u = t - r.shotTime(i);
      if (u < 0) continue;
      if (u < M.recoil.kick) return u / M.recoil.kick;
      return 1 - smooth((u - M.recoil.kick) / M.recoil.back);
    }
    return 0;
  }

  // Ram of the rivet gun: drawn back before every shot, slams forward with it
  #ram(r, t) {
    const R = M.ram;
    for (let i = 0; i < r.shots; i++) {
      const pull = Math.min(R.pull, R.pullShare * (i === 0 ? r.hit : r.gap));
      const u = r.shotTime(i) - t; // s until the shot
      if (u <= 0) continue;
      if (u > pull) return 0;
      return u > R.slam ? smooth((pull - u) / Math.max(TINY, pull - R.slam)) : u / R.slam;
    }
    return 0;
  }

  // Rivet row: one place forward after a shot, then back at once (the next rivet stands there)
  #rivets(r, t) {
    for (let i = r.shots - 1; i >= 0; i--) {
      const u = t - r.shotTime(i) - M.rivets.delay;
      if (u >= 0) return u < M.rivets.time ? smooth(u / M.rivets.time) : 0;
    }
    return 0;
  }

  // Out within `out` s before the hit (u = time since it), held, back
  #thrust(u, out, hold, back) {
    if (u < -out) return 0;
    if (u < 0) { const k = 1 + u / Math.max(TINY, out); return k * k; }
    return u < hold ? 1 : 1 - smooth((u - hold) / back);
  }

  #finger(r, t) {
    const F = M.finger;
    if (t < 0) return 0;
    const shut = r.hit * F.closeShare;
    if (t < shut) return F.closed * smooth(t / shut);
    if (t < r.hit) return lerp(F.closed, F.charged, smooth((t - shut) / (r.hit - shut)));
    const u = t - r.hit;
    if (u < F.flick) return lerp(F.charged, F.open, u / F.flick);
    return F.open * (1 - smooth((u - F.flick) / F.back));
  }

  // Whip: link i follows the link before it, the tip is on time (the crack lands at the hit)
  #whip(r, i, t) {
    const W = M.whip;
    const sway = W.swayDeg * Math.sin(TAU * W.swayHz * this.now + i * W.swayPhase);
    if (t < 0) return sway;
    const late = t + (r.count.whip - 1 - i) * W.linkDelay * clamp01(t / (r.hit * W.windup.at)); // the lead grows in the wind-up
    if (late > r.hit + W.back) return sway;
    const k = late / r.hit;
    const a = W.windup.deg[i] ?? 0;
    const b = W.wave.deg[i] ?? 0;
    const c = W.crack.deg[i] ?? 0;
    if (k < W.windup.at) return lerp(sway, a, smooth(k / W.windup.at));
    if (k < W.wave.at) return lerp(a, b, smooth((k - W.windup.at) / (W.wave.at - W.windup.at)));
    if (k < W.crack.at) return lerp(b, c, smooth((k - W.wave.at) / (W.crack.at - W.wave.at)));
    return lerp(c, sway, smooth((late - r.hit) / W.back));
  }

  #stompRam(r, side) {
    const L = r.legs;
    if (!L.both && side !== L.lifted) return 0;
    const S = M.stomp;
    const u = this.now - L.fired;
    if (u < 0) return 0;
    if (u < S.out) return u / S.out;
    return 1 - smooth((u - S.out - S.stay) / S.back);
  }

  /**
   * Stomp: the lifted leg (thigh up, knee bent, foot level) from the start of the attack to the landing at the hit. The
   * turned copies of the rig matrices go to V2Slot.over (only their rotation is used), null = the rig itself.
   */
  #liftLeg(r, t) {
    const L = r.legs;
    const S = M.stomp;
    const k = L.lifting && t >= 0 && t < r.hit ? t / r.hit : -1;
    const up = k < 0 ? 0 : k < S.up ? smooth(k / S.up) : k < S.hold ? 1 : 1 - ((k - S.hold) / (1 - S.hold)) ** 2;
    if (up <= 0 && !L.applied) return;
    L.applied = up > 0;
    _axis.setFromMatrixColumn(this.mech.matrixWorld, 0).normalize(); // the robot's side axis
    for (let i = 0; i < L.sides.length; i++) {
      const leg = L.sides[i];
      for (let k2 = 0; k2 < leg.joints.length; k2++) {
        const j = leg.joints[k2];
        if (j < 0) continue;
        const node = r.slot.nodes[j];
        if (!node || up <= 0 || i !== L.lifted || k2 === 2) { r.slot.over[j] = null; continue; }
        const angle = k2 === 0 ? -S.thighDeg : S.kneeDeg - S.thighDeg;
        r.slot.over[j] = leg.over[k2].makeRotationAxis(_axis, angle * DEG * up).multiply(node.matrixWorld);
      }
    }
  }

  // ---------------------------------------------------------------- emission

  #rampWeapon(part) {
    const ws = this.mech.weapons;
    if (ws) for (let i = 0; i < ws.length; i++) if (ws[i].part === part && ws[i].stats.ramp) return ws[i];
    return null;
  }

  // Lit stages 0 … count: lenses by the damage ramp of the part's weapon, ribs by the reactor heat
  #litStages(r) {
    const m = this.mech;
    const n = r.count.stage;
    const w = this.#rampWeapon(r.part);
    if (w) {
      const share = this.#rampShare(w);
      const firing = this.now - r.t0 < r.hit + (r.stats?.cooldown ?? 0) + M.glow.rampHold;
      return firing || share > 0 ? M.glow.firstStage + (n - M.glow.firstStage) * share : 0;
    }
    const a = m.reactorAbility;
    return a?.max > 0 ? n * clamp01((m.reactorHeat ?? 0) / a.max) : 0;
  }

  // 0..1 how far the damage ramp of a weapon has grown
  #rampShare(w) {
    const max = (w.stats.ramp.max ?? 1) - 1;
    return max > 0 ? clamp01((rampNow(this.mech.world, w) - 1) / max) : 0;
  }

  #glow(r, m, t, lit) {
    const G = M.glow;
    switch (m.drive) {
      case 'coil': {
        if (t >= 0 && t < r.hit) return lerp(G.idle, G.stage, clamp01((t / r.hit) * r.count.coil - m.index));
        const u = t - r.hit;
        return u >= 0 && u < G.coilFade ? lerp(G.coilShot, G.idle, u / G.coilFade) : G.idle;
      }
      case 'stage': return lerp(G.idle, G.stage, clamp01(lit - m.index));
      case 'aura': {
        const A = G.aura;
        return this.mech.active && this.mech.commandAura ? A.base + A.amp * Math.sin(TAU * A.hz * this.now) : A.off;
      }
      case 'whip': {
        const u = Math.abs(t - r.hit) / M.whip.glowTime;
        return u < 1 ? 1 + M.whip.glow * (1 - u) * ((m.index + 1) / r.count.whip) : 1;
      }
      default: return 1;
    }
  }

  // ---------------------------------------------------------------- placed nodes and held effects (render side, after the joints)

  /** Harpoon and drones in the world, effects that hang on the joints of this frame. Called for a drawn robot only */
  place() {
    const fx = this.#fx();
    if (fx && this.visual.batcher) this.visual.batcher.fx = fx;
    const alive = !this.mech.destroyed;
    for (let i = 0; i < this.rigs.length; i++) {
      const r = this.rigs[i];
      if (!r.slot.visible) continue;
      const t = this.now - r.t0;
      if (r.harpoon) this.#placeHarpoon(r, alive, fx);
      if (r.drones) this.#placeDrones(r, alive && !r.rested ? t : -1);
      if (fx && alive) this.#effects(r, t, fx);
    }
  }

  #placeHarpoon(r, alive, fx) {
    const H = r.harpoon;
    const C = M.harpoon;
    const state = this.mech.harpoon;
    const J = r.slot.world[H.joint];
    _a.setFromMatrixPosition(J); // the cell (rest place)
    const target = alive ? state?.target ?? null : null;
    if (target && bodyPoint(target, _b)) {
      _d.subVectors(_b, _a);
      const dist = _d.length();
      if (dist > TINY) _b.addScaledVector(_d, -((target.radius ?? 0) * C.embed) / dist);
      if (H.phase !== HARPOON_OUT && H.phase !== HARPOON_HELD) {
        H.phase = state.t < C.flight ? HARPOON_OUT : HARPOON_HELD; // robot seen later than the shot: it already holds
        H.t0 = this.now;
      }
      const k = H.phase === HARPOON_OUT ? (this.now - H.t0) / C.flight : 1;
      if (k >= 1) H.phase = HARPOON_HELD;
      H.tip.lerpVectors(_a, _b, clamp01(k));
    } else if (H.phase === HARPOON_OUT || H.phase === HARPOON_HELD) {
      H.phase = alive ? HARPOON_BACK : HARPOON_REST;
      H.t0 = this.now;
      H.from.copy(H.tip);
    }
    if (H.phase === HARPOON_BACK) {
      const k = (this.now - H.t0) / C.back;
      if (k >= 1) H.phase = HARPOON_REST;
      H.tip.lerpVectors(H.from, _a, smooth(k));
    }
    if (H.phase === HARPOON_REST) return;
    _d.subVectors(H.tip, _a);
    const len = _d.length();
    if (len < TINY) return;
    pointY(J, _d.divideScalar(len), H.tip);
    fx?.tether(_a, H.tip, r.part, H.phase === HARPOON_HELD);
  }

  #placeDrones(r, t) {
    const D = r.drones;
    const C = M.drones;
    const n = D.joints.length;
    const last = r.shotTime(r.shots - 1) + C.linger;
    if (t < 0 || t > last + n * C.backStagger + C.flyBack) {
      if (D.any) { D.out.fill(0); D.any = false; }
      return;
    }
    D.any = true;
    const follow = 1 - Math.exp(-C.follow * this.dt);
    const scale = r.slot.scale;
    for (let i = 0; i < n; i++) {
      const back = (t - last - i * C.backStagger) / C.flyBack;
      const w = back > 0 ? 1 - smooth(back) : smooth((t - i * C.stagger) / C.flyOut);
      const shot = i % r.shots;
      if (D.shotSet[shot]) D.aim[i].lerp(D.shotTo[shot], follow);
      D.out[i] = w > 0 ? 1 : 0;
      if (w <= 0) continue;
      const J = r.slot.world[D.joints[i]];
      const P = D.pos[i];
      _a.setFromMatrixPosition(J);
      _axis.setFromMatrixColumn(J, 1).normalize();
      _b.copy(_a).addScaledVector(_axis, C.rise * scale); // out of the cell
      if (w < DRONE_RISE_SHARE) P.lerpVectors(_a, _b, w / DRONE_RISE_SHARE);
      else {
        const k = (w - DRONE_RISE_SHARE) / (1 - DRONE_RISE_SHARE);
        const a = (i / n + C.ringTurns * this.now) * TAU;
        _c.copy(D.aim[i]);
        _c.x += Math.cos(a) * C.ring;
        _c.y += C.ringHeight;
        _c.z += Math.sin(a) * C.ring;
        P.lerpVectors(_b, _c, k);
        P.y += C.arc * Math.sin(Math.PI * k);
      }
      J.setPosition(P);
    }
  }

  // Effect point of the part (its orb / whip / spike / drill socket) into out, its +Y axis into dir
  #socket(r, out, dir) {
    if (r.socket < 0) return false;
    const k = r.slot.asset.sockets[r.socket];
    _r.multiplyMatrices(r.slot.world[k.joint], k.matrix);
    out.setFromMatrixPosition(_r);
    dir.setFromMatrixColumn(_r, 1).normalize();
    return true;
  }

  #effects(r, t, fx) {
    const scale = r.slot.scale;
    if (r.beam && this.now < r.beam.until) this.#heldBeam(r, fx);
    if (t < 0 || t > r.hit + 1) return;
    if (r.has('finger') && t < r.hit && this.#socket(r, _a, _d)) { // the orb grows between the fingers
      const O = PART_FX.orb;
      const size = lerp(O.from, O.to, smooth(t / r.hit)) * scale * (1 + O.pulse * Math.sin(TAU * O.pulseHz * this.now));
      const color = fx.colorOf(r.part);
      fx.ball(_a, size, color, O.strength);
      fx.ball(_a, size * O.halo, color, O.haloStrength);
      return;
    }
    if (r.has('drillFeed')) {
      const D = PART_FX.drill;
      if (t < r.hit || t > r.hit + M.drill.hold || !this.#socket(r, _a, _d)) return;
      r.acc += D.rate * this.dt;
      const count = Math.floor(r.acc);
      if (count > 0) { r.acc -= count; fx.emit(PART_FX.metalSpark, count, _a, _d.negate(), null); }
      return;
    }
    if (r.hitDone || t < r.hit) return;
    r.hitDone = true;
    if (t - r.hit > EVENT_WINDOW) return;
    if (r.has('spike') && this.#socket(r, _a, _d)) { // light runs out of the spike through the first enemy
      _b.copy(_a).addScaledVector(_d, (r.stats?.pierce?.length ?? 0) * PART_FX.lance.extra);
      fx.flash(_a, _b, fx.colorOf(r.part), PART_FX.lance.width, PART_FX.lance.seconds);
    } else if (r.has('whip') && this.#socket(r, _a, _d)) {
      const color = fx.colorOf(r.part);
      fx.pop(_a, PART_FX.crack.radius, color, PART_FX.crack.life);
      fx.emit(PART_FX.spark, PART_FX.crack.sparks, _a, _d, color);
    }
  }

  // Melter: one beam held between the shots, thicker as the ramp grows, its end stays on the target
  #heldBeam(r, fx) {
    const B = r.beam;
    const u = B.unit;
    if (u) {
      if (u.destroyed || u.dead || u.removed) { B.until = LONG_AGO; B.unit = null; return; }
      B.to.copy(u.position).add(B.offset);
    }
    if (!this.visual.muzzleWorld(r.part, 0, _a)) return;
    const w = this.#rampWeapon(r.part);
    const C = PART_FX.beam;
    const width = C.width + C.rampWidth * (w ? this.#rampShare(w) : 0);
    const color = fx.colorOf(r.part);
    fx.beam(_a, B.to, color, width);
    fx.ball(_a, width * C.muzzleBall, color, 1);
    fx.ball(B.to, width * C.impactScale, color, 1);
  }

  /** The slots go back to the rest pose (their visual drops them right after) */
  dispose() {
    for (const r of this.rigs) {
      r.slot.slide = r.slot.turn = r.slot.glow = null;
      if (r.legs) r.slot.over.fill(null);
      if (r.beam) r.beam.unit = null;
    }
    this.rigs.length = 0;
    this.phase = this.stomp = null;
  }
}
