// Steel Men – [V2R-W2b] shield cover of a V2 robot between swings (docs/notes/v2r-w2b.md, docs/notes/shield-anim.md).
// DISPLAY ONLY. A robot whose arm holds a shield (stats.json arm ability type in MECH_V2.shield.abilities) raises it in a
// fight while no weapon is about to attack: ShieldRaise_<side> → ShieldHold_<side> (loop) → ShieldLower_<side> before the
// next attack, when the fight ends (walking away, no attack order) and on death. Side = slot of the shield arm
// (L = leftArm = RobotSkeleton part18, R = rightArm = part13).
//
// The hidden simulation body never moves (its attack clips are simulation input): the clips are sampled here and the
// result goes only into the V2 pose. For the stand-in rig nodes of the torso and arms that a V2 joint follows, a private
// world matrix is computed: node local = slerp(node's animated rotation, clip rotation retargeted like
// AnimLibrary.retargetClip, weight) and parent × local up the chain from the topmost clip-driven node; MechV2Visual reads
// it instead of node.matrixWorld (V2Slot.over). The state advances by the simulation step in tick(dt) and is derived
// from the mech's state (order, attackLock, weapon cooldowns, destroyed) – read only, deterministic, no allocation per
// tick or frame.
import * as THREE from 'three';
import { MECH_V2 } from '../../config.js';
import { bindPart } from '../../anim/AnimLibrary.js';

const P = MECH_V2.shield;
const OFF = 0;
const RAISE = 1;
const HOLD = 2;
const LOWER = 3;
const ARM_SLOTS = ['leftArm', 'rightArm'];
const POSE_SLOTS = ['torso', 'leftArm', 'rightArm'];
const WEAPON_SLOTS = ['leftArm', 'rightArm', 'torso', 'legs'];
const MIN_FADE = 1e-3; // s: guards the fade rates against a zero setting
const samplers = new WeakMap(); // clip -> Map(skeleton node name -> quaternion interpolant)
const warned = new Set();

const _q = new THREE.Quaternion();
const _qc = new THREE.Quaternion();
const _p = new THREE.Vector3();

/** Quaternion samplers of a clip per skeleton node (built once per clip, shared by every robot) */
function samplerOf(clip) {
  let map = samplers.get(clip);
  if (!map) {
    map = new Map();
    for (const t of clip.tracks) {
      if (!t.name.endsWith('.quaternion')) continue;
      map.set(t.name.slice(0, t.name.lastIndexOf('.')), t.createInterpolant());
    }
    samplers.set(clip, map);
  }
  return map;
}

/** Slot of the mech's shield arm ('leftArm' | 'rightArm') or null – by the arm's ability types, not by its name */
export function shieldSlotOf(mech) {
  for (let i = 0; i < ARM_SLOTS.length; i++) {
    const abilities = mech.parts[ARM_SLOTS[i]]?.stats?.abilities;
    if (!abilities) continue;
    for (let k = 0; k < abilities.length; k++) if (P.abilities.includes(abilities[k].type)) return ARM_SLOTS[i];
  }
  return null;
}

/** Shield controller of a V2 visual, or null (no shield arm, no animation library, clips missing) */
export function createMechV2Shield(visual) {
  const mech = visual.mech;
  const lib = mech.animLib;
  if (!P.enabled || !lib) return null;
  const slot = shieldSlotOf(mech);
  if (!slot || !visual.slots[slot]) return null;
  const side = P.sides[slot];
  const clips = [lib.clips.get(`${P.clips.raise}${side}`), lib.clips.get(`${P.clips.hold}${side}`), lib.clips.get(`${P.clips.lower}${side}`)];
  if (clips.some((c) => !c)) {
    if (!warned.has(side)) { warned.add(side); console.warn(`[MechV2] shield clips ${P.clips.raise}${side} … missing in RobotSkeleton.glb`); }
    return null;
  }
  return new MechV2Shield(visual, lib, clips, slot);
}

export class MechV2Shield {
  constructor(visual, lib, [raise, hold, lower], slot = null) {
    this.visual = visual;
    this.slot = slot;     // slot of the shield arm
    this.mech = visual.mech;
    this.clips = [null, raise, hold, lower];             // by state
    this.samplers = [null, samplerOf(raise), samplerOf(hold), samplerOf(lower)];
    this.state = OFF;
    this.shown = RAISE;   // clip sampled (the last one while the weight fades out after OFF)
    this.t = 0;           // s into the current clip
    this.w = 0;           // blend weight of the cover over the running animation
    this.fadeRate = 0;    // 1/s of the current fade out
    this.active = false;  // V2Slot.over set
    this.force = null;    // console / test: true = cover wanted whatever the fight, false = never, null = from the mech
    this.entries = [];    // stand-in nodes to recompute, parents first: { node, bone, b, parent, local, world }
    this.targets = [];    // { s, j, world } V2 joints that read a recomputed node
    this.#build(lib);
  }

  // Allocates (rebuild only): the chains from the topmost clip-driven node down to every node a V2 joint follows
  #build(lib) {
    const m = this.mech;
    const keyed = { has: (bone) => this.samplers[RAISE].has(bone) || this.samplers[HOLD].has(bone) || this.samplers[LOWER].has(bone) }; // [V2R-W5] nodes keyed by any of the three clips
    const bound = new Map(); // stand-in node -> { bone, b } for clip-driven skeleton nodes
    for (const slot of POSE_SLOTS) {
      const part = m.parts[slot];
      if (!part) continue;
      for (const [bone, b] of bindPart(part.object, slot, lib, part.object.scale.x < 0)) {
        if (keyed.has(bone)) bound.set(b.object, { bone, b });
      }
    }
    const index = new Map(); // node -> entry index
    const chain = [];
    for (const slot of POSE_SLOTS) {
      const s = this.visual.slots[slot];
      if (!s) continue;
      for (let j = 0; j < s.nodes.length; j++) {
        const node = s.nodes[j];
        if (!node) continue;
        chain.length = 0;
        for (let o = node; o && o !== m; o = o.parent) chain.push(o);
        let top = -1;
        for (let k = chain.length - 1; k >= 0; k--) if (bound.has(chain[k])) { top = k; break; }
        if (top < 0) continue; // nothing above it is driven by the clips
        let parent = -1;
        for (let k = top; k >= 0; k--) {
          const o = chain[k];
          let i = index.get(o);
          if (i === undefined) {
            const bb = bound.get(o) ?? null;
            i = this.entries.length;
            this.entries.push({ node: o, bone: bb?.bone ?? null, b: bb?.b ?? null, parent, local: new THREE.Matrix4(), world: new THREE.Matrix4() });
            index.set(o, i);
          }
          parent = i;
        }
        this.targets.push({ s, j, world: this.entries[index.get(node)].world });
      }
    }
  }

  /** The mech wants the cover now (fight, no attack running or about to start, alive) – reads the mech only */
  #wanted() {
    const m = this.mech;
    if (this.force !== null) return this.force === true && !m.destroyed;
    if (m.destroyed || !m.active || m.bay || m.inFlight || m.attackLock > 0) return false;
    const o = m.order;
    if (o?.type !== 'attack') return false;
    const t = o.target;
    if (!t || t.destroyed || t.dead || t.removed) return false;
    // [V2R-W5] The shield arm's own weapon (shield bash) idles at cooldown 0 while no target is in its reach, which kept
    // the cover down for good: it counts only while it runs a cooldown, or when it is the mech's only weapon.
    let next = Infinity;       // s until the soonest other weapon is ready again
    let nextShield = Infinity; // the same for the weapons of the shield arm
    for (let i = 0; i < WEAPON_SLOTS.length; i++) {
      const slot = WEAPON_SLOTS[i];
      const part = m.parts[slot];
      if (!part?.alive) continue;
      const ws = part.weapons;
      if (slot === this.slot) {
        for (let k = 0; k < ws.length; k++) if (ws[k].cooldown < nextShield) nextShield = ws[k].cooldown;
      } else {
        for (let k = 0; k < ws.length; k++) if (ws[k].cooldown < next) next = ws[k].cooldown;
      }
    }
    if (next === Infinity) next = nextShield;                // the shield bash is all the mech has
    else if (nextShield > 0 && nextShield < next) next = nextShield;
    return next > P.lowerLead;
  }

  /** Simulation step dt (s): state machine Raise → Hold (loop) → Lower and the blend weight */
  tick(dt) {
    if (!(dt > 0)) return;
    const want = this.#wanted();
    const dRaise = this.clips[RAISE].duration;
    const dHold = this.clips[HOLD].duration;
    const dLower = this.clips[LOWER].duration;
    switch (this.state) {
      case OFF:
        if (want) { this.state = RAISE; this.t = 0; }
        break;
      case RAISE:
        this.t += dt;
        if (!want) { this.state = LOWER; this.t = dLower * Math.max(0, 1 - this.t / dRaise); }
        else if (this.t >= dRaise) { this.state = HOLD; this.t = 0; }
        break;
      case HOLD:
        this.t = dHold > 0 ? (this.t + dt) % dHold : 0;
        if (!want) { this.state = LOWER; this.t = 0; }
        break;
      default: // LOWER
        this.t += dt;
        if (want) { this.state = RAISE; this.t = dRaise * Math.max(0, 1 - this.t / dLower); }
        else if (this.t >= dLower) { this.state = OFF; this.t = dLower; }
    }
    // an attack that started anyway (the shield was not down in time) cuts the cover quickly – the attack clip must show;
    // a death lets the Lower clip play (a hulk's attackLock no longer counts down)
    const attacking = this.mech.attackLock > 0 && !this.mech.destroyed;
    if (attacking) this.state = OFF;
    if (this.state !== OFF) this.shown = this.state;
    const target = this.state === OFF ? 0 : 1;
    const rate = 1 / Math.max(MIN_FADE, attacking ? P.abortFade : P.fade);
    this.w = target > this.w ? Math.min(1, this.w + rate * dt) : Math.max(0, this.w - rate * dt);
  }

  /**
   * Render side (MechV2Visual.poseJoints, before the slots are posed): recomputes the chains with the cover pose blended
   * in and points the V2 joints at them; `on` = false (far level, quality) or weight 0 → the rig nodes as they are.
   */
  apply(on) {
    if (!on || this.w <= 0) { this.#release(); return; }
    const sampler = this.samplers[this.shown];
    const clip = this.clips[this.shown];
    const t = this.t < clip.duration ? this.t : clip.duration;
    const w = this.w;
    const list = this.entries;
    for (let i = 0; i < list.length; i++) {
      const e = list[i];
      const n = e.node;
      let local = n.matrix;
      const it = e.bone ? sampler.get(e.bone) : null;
      if (it) {
        // AnimLibrary.retargetClip: clip × skeleton rest⁻¹ × part rest, mirrored for a mirrored stand-in arm
        _qc.fromArray(it.evaluate(t)).multiply(e.b.skelRestInv).multiply(e.b.restQ);
        if (e.b.mirror) { _qc.y = -_qc.y; _qc.z = -_qc.z; }
        _q.copy(n.quaternion).slerp(_qc, w);
        _p.setFromMatrixPosition(n.matrix);
        local = e.local.compose(_p, _q, n.scale);
      }
      e.world.multiplyMatrices(e.parent >= 0 ? list[e.parent].world : n.parent.matrixWorld, local);
    }
    if (this.active) return;
    this.active = true;
    for (let i = 0; i < this.targets.length; i++) this.targets[i].s.over[this.targets[i].j] = this.targets[i].world;
  }

  #release() {
    if (!this.active) return;
    this.active = false;
    for (let i = 0; i < this.targets.length; i++) {
      const g = this.targets[i];
      if (g.s.over[g.j] === g.world) g.s.over[g.j] = null;
    }
  }

  /** Console / test: 'off' | 'raise' | 'hold' | 'lower' and the blend weight */
  get status() { return { state: ['off', 'raise', 'hold', 'lower'][this.state], t: this.t, w: this.w }; }

  dispose() {
    this.#release();
    this.entries.length = 0;
    this.targets.length = 0;
  }
}
