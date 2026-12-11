// STEEL MEN: Crew - the other mechs (enemies, later allies): grey boxes from the hit zones (MECH_SHAPE.parts) plus a
// few details (MECH_VIEW.details), all mechs in ONE InstancedMesh (per-instance matrix + colour, one draw call).
// Interpolated between simulation ticks: legs swing with speed, the torso twists, the arms pitch with the aim.
// Parts darken with damage and flash when hit; a shot-off arm falls to the ground as debris; a destroyed mech tips
// over and stays as a dark wreck. The local player's own mech is not drawn (cockpit view).
// RTS models (block C2M): with a ModelLibrary, a mech switches from its boxes to a MechModel (type per mech, team paint)
// as soon as the library has loaded that type; the same pose, damage, flash, shot-off arms and wreck are applied to it.
// No allocation per frame (scratch matrices / colours, typed arrays for the debris); a model is created once, an arm
// piece once per shot-off arm (event, not per frame).

// [C18] Cosmetics (looks only): a model mech wears the pieces of its cosmetics map - models.cosmetics[mechIndex] when the arena
// passes it, else the table of the round (src/cosmetics/matchCosmetics.js) by the mech's balance id - from a CosmeticLibrary owned
// here (created on the first mech that wears anything). The own mech is not drawn (cockpit), so its cosmetics never are.
// Lowest graphics (effect scale below COSMETICS_VIEW.hideFarBelowEffectScale): mechs farther than hideDistance show none.

// [C57] Animation from the RTS clips: once the page's AnimLibrary (src/anim/AnimLibrary.js, skeleton + data/animation.json)
// has loaded, each model mech gets a MechAnimator: stand / walk / run from its speed, and per arm the attack clip of its
// weapon driven by the arm state of the simulation (raise, wind-up, last shot, beam - ArmTracker reads the sim arm, so bots
// and other players over the network look the same). Arms hang at rest and come up to attack; the aim pitch tilts the raised
// arm. Until the library is there (or without it) the old fixed pose (modelArmRaiseDeg) stays. A wreck keeps its last pose.
// Far / off-screen mechs recompute the pose less often (GRAPHICS.anim, ANIM_VIEW; off-screen only after setCamera()).

// [C60] Defense (world rule armBreaks): an arm at 0 HP breaks instead of falling off (PART_DESTROYED with u = 1 -> no
// debris). It stays drawn and hangs: animated models need nothing extra (ArmTracker sees the dead sim arm -> its layer goes
// off -> rest pose = hanging), the fixed pose sets its raise to 0, boxes droop it by brokenArmDroopDeg around the shoulder.
// emitSparks() (ArenaView, after update) throws small spark bursts from a broken arm and welding sparks at a mech that is
// servicing at the building, through EffectsView (batched, scaled by the effect density). After EV.ARM_RESTORED the sim
// arm lives again and everything is normal by itself (the look reads the sim state every frame). isArmBroken() (armState.js) is the rule.

// [C62] V2 parts: each mech is drawn with the V2 parts of its loadout - the model KEY (src/view/assets/mechModelKey.js) of its
// type (models.types) + the loadout parts of models.parts (per mech index, from the match balance entry's modelLoadout -
// network: net.balance; the compiled sim def does not carry them); without a loadout (bots of data/balance.json) the
// faction's arm per weapon type. The keys are requested from the ModelLibrary in the constructor (only these are loaded).
// (Not to be confused with cfg.modelParts / this.modelPart = sim part -> model part of the damage look.)

import * as THREE from 'three';
import { clamp, lerp, lerpAngle, DEG_TO_RAD } from '../sim/math.js';
import { TEAM } from '../sim/world.js';   // [C20] paint team in a free for all
import { PHASE } from '../sim/ArenaSim.js';   // [C21] round over: no leg swing in place
import { effectScale, animGraphics } from '../core/Graphics.js';
import { ANIM_VIEW } from '../config/anim.js';   // [C57] until config.js re-exports it
import { getAnimLibrary } from '../anim/AnimLibrary.js';
import { ArmTracker } from '../anim/ArmTracker.js';
import { createArmInput } from '../anim/armPhase.js';
import { resetToRest } from '../anim/rest.js';
import { COSMETICS_VIEW } from '../config/cosmetics.js';   // [C18] until config.js re-exports it
import { CosmeticLibrary } from '../cosmetics/CosmeticLibrary.js';
import { matchCosmeticsFor } from '../cosmetics/matchCosmetics.js';
import { isArmBroken } from './armState.js';   // [C60]
import { mechModelKey, modelPartsFor } from './assets/mechModelKey.js';   // [C62]
import { armSetOf } from './assets/armSet.js';   // [C71] attack clips by the drawn arm set
import { mechShown } from '../sim/reinforce.js';   // [C67] team deathmatch: hidden before the first ride
import { BUNKER_VIEW } from '../config.js';   // [C68] shaft depth
import { groundAt } from '../sim/barriers.js';       // [C68] sunken bunker floor / ramps

const FRAME = Object.freeze({ ROOT: 0, LEG_L: 1, LEG_R: 2, TORSO: 3, ARMS: 4 });
const FRAME_BY_NAME = { legL: FRAME.LEG_L, legR: FRAME.LEG_R, torso: FRAME.TORSO, arms: FRAME.ARMS };

// scratch
const _m = new THREE.Matrix4();
const _tmp = new THREE.Matrix4();
const _frames = [new THREE.Matrix4(), new THREE.Matrix4(), new THREE.Matrix4(), new THREE.Matrix4(), new THREE.Matrix4()];
const _zero = new THREE.Matrix4().makeScale(0, 0, 0);
const _c = new THREE.Color();
const _p = new THREE.Vector3();
const _broken = new THREE.Matrix4();   // [C60] frame of a broken (hanging) arm in box mode

/** [C20] Paint team of mech i: a team match paints the teams as they are; a free for all paints the viewer's relation
 *  (TEAM.PLAYER = the viewer's own team, TEAM.HOSTILE = everyone else - each mech is its own team there) */
function paintTeam(sim, i) {
  const team = sim.mechs[i].team;
  if (sim.match?.ffa !== true) return team;
  return team === sim.mechs[sim.playerIndex]?.team ? TEAM.PLAYER : TEAM.HOSTILE;
}
const _s = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _dq = new THREE.Quaternion();
const _e = new THREE.Euler();
// [C57] off-screen test (setCamera)
const _frustum = new THREE.Frustum();
const _projView = new THREE.Matrix4();
const _sphere = new THREE.Sphere();

/** Rotation about local X around a pivot at height h (legs at the hip, arms at the shoulder) into out */
function pivotX(out, angle, h) {
  out.makeRotationX(angle);
  out.setPosition(0, h * (1 - Math.cos(angle)), -h * Math.sin(angle));
  return out;
}

export class MechsView {
  /**
   * @param {THREE.Scene} scene
   * @param {object} sim    ArenaSim
   * @param {object} cfg    MECH_VIEW
   * @param {object} shape  MECH_SHAPE
   * @param {object} rng    view PRNG (sim/Rng.js instance owned by the view; never the simulation's)
   * @param {{ library: object, types: string[], cosmetics?: (object|null)[] }} [models]  ModelLibrary (shared, not disposed
   *   here) and the model type id per mech index; null = boxes only. [C18] cosmetics = { slot: id } | null per mech index
   *   (missing: the round's table of src/cosmetics/matchCosmetics.js by balance mech id)
   */
  constructor(scene, sim, cfg, shape, rng, models = null) {
    this.scene = scene;
    this.sim = sim;
    this.cfg = cfg;
    this.rng = rng;
    this.library = models?.library ?? null;
    this.modelTypes = models?.types ?? [];
    this.cosmeticsByIndex = Array.isArray(models?.cosmetics) ? models.cosmetics : null;   // [C18]
    this.cosmeticLibrary = null;     // [C18] created on the first mech that wears anything, disposed here
    this.hideFar2 = COSMETICS_VIEW.hideDistance * COSMETICS_VIEW.hideDistance;
    this.slots = [];   // mech indices drawn here
    for (let i = 0; i < sim.mechs.length; i++) if (i !== sim.playerIndex) this.slots.push(i);
    this.paint = this.slots.map((i) => paintTeam(sim, i));   // [C20] paint team per slot (free for all: viewer relation)

    // box list per mech: hit zones + details (shared by every mech of this shape)
    const partIndex = (id) => shape.parts.findIndex((p) => p.id === id);
    this.boxes = [];
    const addBox = (part, frame, box, detail, color) => {
      const [x0, y0, z0, x1, y1, z1] = box;
      const local = new THREE.Matrix4().makeScale(x1 - x0, y1 - y0, z1 - z0);
      local.setPosition((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
      this.boxes.push({ part, frame, local, detail, color: color != null ? new THREE.Color(color) : null,
        role: shape.parts[part].role });
    };
    shape.parts.forEach((p, i) => {
      let frame = FRAME.TORSO;
      if (p.frame === 'legs') frame = (p.box[0] + p.box[3]) / 2 < 0 ? FRAME.LEG_L : FRAME.LEG_R;
      else if (p.role === 'arm') frame = FRAME.ARMS;
      addBox(i, frame, p.box, false, null);
    });
    for (const d of cfg.details) {
      const pi = partIndex(d.part);
      if (pi < 0) continue;
      addBox(pi, FRAME_BY_NAME[d.frame] ?? FRAME.TORSO, d.box, true, d.color ?? cfg.detailColor);
    }
    this.partCount = shape.parts.length;

    this.teamColors = cfg.teamColors.map((c) => new THREE.Color(c));
    this.damagedColor = new THREE.Color(cfg.damagedColor);
    this.destroyedColor = new THREE.Color(cfg.destroyedColor);
    this.flashColor = new THREE.Color(cfg.flashColor);

    const perMech = this.boxes.length;
    this.debrisBase = this.slots.length * perMech;
    const cap = this.debrisBase + cfg.debrisMax;
    this.geometry = new THREE.BoxGeometry(1, 1, 1);
    this.material = new THREE.MeshLambertMaterial({ color: 0xffffff });
    this.mesh = new THREE.InstancedMesh(this.geometry, this.material, cap);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    for (let i = 0; i < cap; i++) { this.mesh.setMatrixAt(i, _zero); this.mesh.setColorAt(i, this.destroyedColor); }
    scene.add(this.mesh);

    const n = this.slots.length;
    this.slotOf = new Int16Array(sim.mechs.length).fill(-1);
    this.slots.forEach((mi, s) => { this.slotOf[mi] = s; });
    this.phase = new Float32Array(n);
    this.deathTime = new Float32Array(n);
    this.flash = new Float32Array(n * this.partCount);
    // debris: position, rotation (quaternion), scale, velocity, angular velocity (rad/s), colour team
    const dm = cfg.debrisMax;
    this.dPos = new Float32Array(dm * 3);
    this.dQuat = new Float32Array(dm * 4);
    this.dScale = new Float32Array(dm * 3);
    this.dVel = new Float32Array(dm * 3);
    this.dAng = new Float32Array(dm * 3);
    this.dState = new Uint8Array(dm);    // 0 free, 1 falling, 2 resting
    this.dTeam = new Uint8Array(dm);
    this.dNext = 0;

    // models: one MechModel per slot once its type is loaded; sim part index -> model part name; model arm debris
    this.models = new Array(n).fill(null);
    this.modelPart = shape.parts.map((p) => cfg.modelParts[p.id] ?? null);
    this.modelColors = cfg.modelTeamColors.map((c) => new THREE.Color(c));
    this.armRaise = cfg.modelArmRaiseDeg * DEG_TO_RAD;
    this.mDebris = [];     // { obj, vx, vy, vz, ax, ay, az, falling } (pool of debrisMax, oldest replaced)
    this.mDebrisNext = 0;
    // [C57] animation: animator per slot (once the library and the model are there), arm trackers / inputs per slot and side,
    // sim arm index per side (-1 = no weapon there), frames since the last pose update and the time gathered meanwhile
    this.animators = new Array(n).fill(null);
    this.trackers = this.slots.map(() => [new ArmTracker(), new ArmTracker()]);
    this.armInputs = this.slots.map(() => [createArmInput(), createArmInput()]);
    this.armSide = this.slots.map((mi) => this.armSidesOf(sim.mechs[mi]));
    this.animWait = new Uint8Array(n);
    this.animDt = new Float32Array(n);
    this.camera = null;
    // [C60] spark timers per slot: [left arm, right arm, service]; the sim part index of each model side (-1 = none)
    this.sparkT = new Float32Array(n * 3);
    this.sidePart = ['armL', 'armR'].map((side) => this.modelPart.indexOf(side));
    this.brokenDroop = (cfg.brokenArmDroopDeg ?? 0) * DEG_TO_RAD;
    // [C62] model key per slot (V2 parts of the mech's loadout; a bot without one: the faction's arm per weapon type) and
    // start loading exactly these (the library loads nothing else)
    this.loadoutParts = Array.isArray(models?.parts) ? models.parts : [];   // [C62] loadout parts per mech index (match balance)
    this.modelKeys = this.slots.map((mi) => this.modelKeyFor(mi, this.modelTypes[mi]));
    if (this.library) for (const k of this.modelKeys) if (k) this.library.requestMech(k);
    // [C67] team deathmatch: slotDef = the definition the slot's model was built for (a change -> changeLoadout);
    // choiceKeys = model key per loadout choice (setLoadoutModels; null = the start model stays)
    this.typeOfDef = null;
    this.partsOfDef = null;
    this.slotDef = this.slots.map((mi) => sim.mechs[mi].def);
    this.choiceKeys = this.slots.map(() => null);
    this.reset();
  }

  /**
   * [C62] Model key of mech index mi drawn as model type `type`: the loadout parts (models.parts, from the match balance),
   * else the arms per weapon type (mechModelKey.js modelPartsFor). ArenaView uses it for the own cockpit arms too, so the
   * cockpit and the other players see the same parts. Allocates: construction / once per own key only.
   */
  modelKeyFor(mi, type) {
    if (!type) return null;
    const m = this.sim.mechs[mi];
    if (!m) return null;
    const [l, r] = this.armSidesOf(m);
    return mechModelKey(type, modelPartsFor(this.loadoutParts[mi] ?? null,
      l >= 0 ? m.arms[l].weapon?.type : null, r >= 0 ? m.arms[r].weapon?.type : null));
  }

  /** [C57] Sim arm index on the model's left / right arm ([-1, -1] = none); the arm's part index -> model part (modelPart) */
  armSidesOf(m) {
    const out = [-1, -1];
    m.arms.forEach((a, i) => {
      const side = this.modelPart[a.mount?.part];
      if (side === 'armL') out[0] = i;
      else if (side === 'armR') out[1] = i;
    });
    return out;
  }

  /** [C57] Camera of the view: off-screen mechs then update their animation less often (optional; ArenaView may call it) */
  setCamera(camera) {
    this.camera = camera ?? null;
  }

  /** [C57] The slot's animator, created when both the model and the animation library are ready (null = fixed pose) */
  animatorFor(s, model) {
    const a = this.animators[s];
    if (a !== null) return a || null;   // false = creating it failed once: the slot keeps the fixed pose
    const lib = getAnimLibrary();
    if (!lib) return null;
    let created = null;
    try {
      resetToRest(model.root);   // the mixer keeps the pose it finds as the "original" one: start from the rest pose
      model.setArmRaise('armL', 0);
      model.setArmRaise('armR', 0);
      created = lib.createAnimator(model);
      const m = this.sim.mechs[this.slots[s]];
      const [l, r] = this.armSide[s];
      // [C71] + the arm set the model draws: attack clips by set (as RTS), else by weapon type
      created.setWeapons(l >= 0 ? m.arms[l].weapon?.type : null, r >= 0 ? m.arms[r].weapon?.type : null,
        armSetOf(model.mechType, 'armL'), armSetOf(model.mechType, 'armR'));
    } catch (err) {
      // an unexpected model tree / broken data must not throw every frame and stop the game loop
      console.warn(`[anim] mech ${this.slots[s]}: animator failed, fixed pose kept:`, err);
      created?.dispose();
      this.animators[s] = false;
      return null;
    }
    this.animators[s] = created;
    return created;
  }

  reset() {
    this.phase.fill(0);
    this.deathTime.fill(0);
    this.flash.fill(0);
    this.dState.fill(0);
    this.dNext = 0;
    this.sparkT?.fill(0);   // [C60]
    for (const pair of this.trackers ?? []) { pair[0].reset(); pair[1].reset(); }   // [C57]
    for (let i = this.debrisBase; i < this.mesh.count; i++) this.mesh.setMatrixAt(i, _zero);
    this.mesh.instanceMatrix.needsUpdate = true;
    this.clearModelDebris();
  }

  clearModelDebris() {
    for (const d of this.mDebris) d.obj.removeFromParent();   // pieces share the library's geometry / materials
    this.mDebris.length = 0;
    this.mDebrisNext = 0;
  }

  /** The slot's model, created the first time its type is loaded (null = draw boxes) */
  modelFor(s) {
    const model = this.models[s];
    if (model || !this.library) return model;
    const mi = this.slots[s];
    const type = this.modelKeys[s];   // [C62] model key (requested in the constructor)
    if (!type || !this.library.hasMech(type)) return null;
    const team = this.paint[s];
    const created = this.library.createMech(type, this.modelColors[team] ?? this.modelColors[this.modelColors.length - 1]);
    if (!created) return null;
    created.root.rotation.order = 'YXZ';   // yaw of the legs, then the wreck's tilt
    this.scene.add(created.root);
    this.models[s] = created;
    // [C18] what this mech wears (the enemy's / other player's cosmetics are visible to everyone)
    const worn = this.cosmeticsOf(mi);
    if (worn) {
      this.cosmeticLibrary ??= new CosmeticLibrary();
      created.setCosmetics(worn, this.cosmeticLibrary);
    }
    // its boxes are no longer drawn
    const base = s * this.boxes.length;
    for (let b = 0; b < this.boxes.length; b++) this.mesh.setMatrixAt(base + b, _zero);
    return created;
  }

  /** [C18] Cosmetics { slot: id } of mech index mi or null (the arena's list, else the round's table by balance mech id) */
  cosmeticsOf(mi) {
    const own = this.cosmeticsByIndex?.[mi];
    if (own !== undefined && this.cosmeticsByIndex) return own && typeof own === 'object' ? own : null;
    return matchCosmeticsFor(this.sim.mechs[mi]?.def?.id);
  }

  /** A mech part was hit (EV.HIT_MECH) */
  onHit(mechIndex, part) {
    const s = this.slotOf[mechIndex];
    if (s >= 0) this.flash[s * this.partCount + part] = this.cfg.flashSeconds;
  }

  /**
   * A part was destroyed (EV.PART_DESTROYED): a shot-off arm falls as debris.
   * [C60] broken = the event's u === 1 (Defense, armsBreak): the arm stays on and hangs, nothing falls.
   */
  onPartDestroyed(mechIndex, part, broken = false) {
    const s = this.slotOf[mechIndex];
    if (s < 0 || broken) return;
    const m = this.sim.mechs[mechIndex];
    if (m.def.parts[part].role !== 'arm') return;
    const c = this.cfg;
    const model = this.models[s];
    if (model) { this.dropModelArm(model, m, this.modelPart[part]); return; }
    const base = s * this.boxes.length;
    for (let b = 0; b < this.boxes.length; b++) {
      if (this.boxes[b].part !== part) continue;
      this.mesh.getMatrixAt(base + b, _m);   // the box where it was drawn last frame
      _m.decompose(_p, _q, _s);
      const k = this.dNext;
      this.dNext = (this.dNext + 1) % c.debrisMax;
      this.dPos[k * 3] = _p.x; this.dPos[k * 3 + 1] = _p.y; this.dPos[k * 3 + 2] = _p.z;
      this.dQuat[k * 4] = _q.x; this.dQuat[k * 4 + 1] = _q.y; this.dQuat[k * 4 + 2] = _q.z; this.dQuat[k * 4 + 3] = _q.w;
      this.dScale[k * 3] = _s.x; this.dScale[k * 3 + 1] = _s.y; this.dScale[k * 3 + 2] = _s.z;
      // outward from the mech, a little up, tumbling
      let ox = _p.x - m.x, oz = _p.z - m.z;
      const ol = Math.hypot(ox, oz) || 1;
      ox /= ol; oz /= ol;
      this.dVel[k * 3] = ox * c.debrisSpeed;
      this.dVel[k * 3 + 1] = c.debrisUp;
      this.dVel[k * 3 + 2] = oz * c.debrisSpeed;
      const spin = c.debrisSpinDeg * DEG_TO_RAD;
      this.dAng[k * 3] = this.rng.range(-spin, spin);
      this.dAng[k * 3 + 1] = this.rng.range(-spin, spin);
      this.dAng[k * 3 + 2] = this.rng.range(-spin, spin);
      this.dState[k] = 1;
      this.dTeam[k] = this.paint[s];
    }
  }

  /** A model arm falls off: a copy of it starts at the arm's last drawn place and tumbles outwards (event, rare) */
  dropModelArm(model, m, side) {
    const node = side ? model.nodes[side] : null;
    if (!node) return;
    const c = this.cfg;
    const piece = model.armPiece(side);
    node.updateWorldMatrix(true, false);
    node.matrixWorld.decompose(piece.position, piece.quaternion, _s);
    let d = this.mDebris[this.mDebrisNext];
    if (d) d.obj.removeFromParent();
    else { d = { obj: null, vx: 0, vy: 0, vz: 0, ax: 0, ay: 0, az: 0, falling: false }; this.mDebris.push(d); }
    this.mDebrisNext = (this.mDebrisNext + 1) % c.debrisMax;
    d.obj = piece;
    let ox = piece.position.x - m.x, oz = piece.position.z - m.z;
    const ol = Math.hypot(ox, oz) || 1;
    d.vx = (ox / ol) * c.debrisSpeed; d.vy = c.debrisUp; d.vz = (oz / ol) * c.debrisSpeed;
    const spin = c.debrisSpinDeg * DEG_TO_RAD;
    d.ax = this.rng.range(-spin, spin); d.ay = this.rng.range(-spin, spin); d.az = this.rng.range(-spin, spin);
    d.falling = true;
    this.scene.add(piece);
  }

  updateModelDebris(dt) {
    const c = this.cfg;
    for (let k = 0; k < this.mDebris.length; k++) {
      const d = this.mDebris[k];
      if (!d.falling) continue;
      const o = d.obj;
      d.vy -= c.debrisGravity * dt;
      o.position.x += d.vx * dt;
      o.position.y += d.vy * dt;
      o.position.z += d.vz * dt;
      _e.set(d.ax * dt, d.ay * dt, d.az * dt);
      o.quaternion.multiply(_dq.setFromEuler(_e));
      const rest = c.modelDebrisRest + groundAt(this.sim.world.arena, o.position.x, o.position.z);   // [C68] floor / ramp
      if (o.position.y <= rest) { o.position.y = rest; d.falling = false; }
    }
  }

  /** Pose, damage and flash of a slot's model (no allocation) */
  poseModel(model, s, m, x, z, legYaw, twist, pitch, swing, fall, dt = 0, alpha = 1, speed = 0, liftY = 0) {
    const c = this.cfg;
    const root = model.root;
    const live = m.alive || m.arriving > 0;   // [C67] a mech riding up its lift is whole (not a wreck)
    root.position.set(x, -c.fallSink * fall + liftY, z);
    root.rotation.set(c.fallTiltDeg * DEG_TO_RAD * fall, legYaw, 0);
    const animator = this.animatorFor(s, model);
    if (animator) {
      model.setYaw(0, twist);   // legs / torso relative to the turned root; legs and arms come from the clips
      if (live) this.animate(animator, s, m, dt, alpha, speed, pitch, x, z);   // a wreck keeps its last pose
    } else {
      model.setPose(0, twist, this.armRaise + pitch, swing);   // [C2M] fixed pose until the animation library is loaded
      // [C60] a broken arm hangs (raise 0) instead of aiming
      if (m.armsBreak === true) {
        for (let k = 0; k < 2; k++) {
          const pi = this.sidePart[k];
          if (pi >= 0 && isArmBroken(m, pi)) model.setArmRaise(k === 0 ? 'armL' : 'armR', 0);
        }
      }
    }
    const fBase = s * this.partCount;
    for (let pi = 0; pi < this.partCount; pi++) {
      const part = this.modelPart[pi];
      if (!part) continue;
      const hp = m.partHp[pi];
      if (m.def.parts[pi].role === 'arm') model.setPartVisible(part, hp > 0 || m.armsBreak === true);   // [C60] broken stays
      model.setDamage(part, live ? 1 - hp / m.def.parts[pi].hp : 1);
      model.setFlash(part, live ? clamp(this.flash[fBase + pi] / c.flashSeconds, 0, 1) : 0);
    }
    model.setDamage('legs', live ? 0 : 1);   // the pelvis has no HP of its own: dark only on the wreck
  }

  /** [C57] Arm state -> animator; far / off-screen mechs recompute every N-th frame (the time gathered is not lost) */
  animate(animator, s, m, dt, alpha, speed, pitch, x, z) {
    const sim = this.sim;
    const g = animGraphics();
    const V = ANIM_VIEW;
    const trackers = this.trackers[s];
    const inputs = this.armInputs[s];
    const sides = this.armSide[s];
    // network client: the other mechs are an interpolated snapshot sample (NetMirror.view), older than sim.tick and not on
    // the own prediction's alpha - observe at the sample's tick and draw at the render clock
    const nv = sim.netView;
    const net = !!nv && nv.valid;
    for (let k = 0; k < 2; k++) {
      const ai = sides[k];
      const arm = ai >= 0 ? m.arms[ai] : null;
      // a shot-off arm has arm.alive false (sim / snapshot): its layer goes off
      if (net) { trackers[k].observe(arm, nv.sampleTick); trackers[k].fillAt(inputs[k], nv.drawnTick, sim.dt); }
      else { trackers[k].observe(arm, sim.tick); trackers[k].fill(inputs[k], alpha, sim.dt); }
    }
    // how often: near and on screen = every frame
    let every = 1;
    let near = true;
    if (g) {
      const own = sim.mechs[sim.playerIndex];
      const cx = this.camera ? this.camera.position.x : own ? own.x : x;
      const cz = this.camera ? this.camera.position.z : own ? own.z : z;
      near = (x - cx) * (x - cx) + (z - cz) * (z - cz) <= V.farDistance * V.farDistance;
      if (!near) every = g.farEvery;
      if (this.camera) {
        _sphere.center.set(x, V.offscreenRadius, z);
        _sphere.radius = V.offscreenRadius;
        if (!_frustum.intersectsSphere(_sphere)) every = Math.max(every, g.offscreenEvery);
      }
    }
    animator.leanEnabled = near || !g || g.farLean;
    this.animDt[s] += Math.min(dt, V.maxFrameDt);
    if (++this.animWait[s] < every) return;
    animator.update(this.animDt[s], speed, pitch, inputs[0], inputs[1]);
    this.animWait[s] = 0;
    this.animDt[s] = 0;
  }

  /** [C67] Slot s not drawn this frame (team deathmatch: the mech waits below ground before its first ride) */
  hideSlot(s) {
    const model = this.models[s];
    if (model) { model.root.visible = false; return; }
    const base = s * this.boxes.length;
    for (let b = 0; b < this.boxes.length; b++) this.mesh.setMatrixAt(base + b, _zero);
  }

  /**
   * [C67] Model key of loadout definition `def` of mech index mi (team deathmatch choices): the balance entry's model type
   * and V2 parts (models.typeOfDef / partsOfDef from the arena), else the slot's start type; arms per the def's mounts.
   * Construction only (allocates).
   */
  keyForDef(mi, def) {
    const type = this.typeOfDef?.(def.id) ?? this.modelTypes[mi];
    if (!type) return null;
    const side = [null, null];
    for (const mount of def.mounts ?? []) {
      const p = this.modelPart[mount.part];
      if (p === 'armL') side[0] = mount.weapon?.type ?? null;
      else if (p === 'armR') side[1] = mount.weapon?.type ?? null;
    }
    const parts = this.partsOfDef ? this.partsOfDef(def.id) : (this.loadoutParts[mi] ?? null);
    return mechModelKey(type, modelPartsFor(parts ?? null, side[0], side[1]));
  }

  /**
   * [C67] Team deathmatch: how a loadout choice looks - typeOfDef(balance id) -> model type, partsOfDef(balance id) -> V2
   * parts (the arena knows the match balance). The model key of every choice is requested now, so a respawn in another
   * loadout finds it loaded. Call once after construction (Arena.js); without it a slot keeps its start model.
   */
  setLoadoutModels(typeOfDef, partsOfDef) {
    const r = this.sim.reinforce;
    if (!r) return;
    this.typeOfDef = typeof typeOfDef === 'function' ? typeOfDef : null;
    this.partsOfDef = typeof partsOfDef === 'function' ? partsOfDef : null;
    this.choiceKeys = this.slots.map((mi, s) => (r.defs[mi]?.length > 1
      ? r.defs[mi].map((def, k) => (k === 0 ? this.modelKeys[s] : this.keyForDef(mi, def))) : null));
    if (this.library) for (const keys of this.choiceKeys) for (const k of keys ?? []) if (k) this.library.requestMech(k);
  }

  /**
   * [C67] Slot s now plays another loadout (sim.reinforce applied a choice; a mirror got it from the host): the model of
   * that loadout replaces the old one (boxes until the library has it), the animator and arm sides follow. Rare (a respawn).
   */
  changeLoadout(s, m) {
    const oldDef = this.slotDef[s];
    this.slotDef[s] = m.def;
    const k = this.sim.reinforce ? this.sim.reinforce.choice[this.slots[s]] : -1;
    const key = this.choiceKeys[s]?.[k] ?? this.modelKeys[s];
    this.armSide[s] = this.armSidesOf(m);
    // review S5: cosmetics go with the loadout (the round's table by balance id, cosmeticsOf) - other ones = a new model
    const sameWear = this.cosmeticsByIndex || matchCosmeticsFor(oldDef?.id) === matchCosmeticsFor(m.def.id);
    if (key === this.modelKeys[s] && sameWear) {   // same look: only the weapons of the animation may differ
      const a = this.animators[s];
      if (a) a.setWeapons(this.armSide[s][0] >= 0 ? m.arms[this.armSide[s][0]].weapon?.type : null,
        this.armSide[s][1] >= 0 ? m.arms[this.armSide[s][1]].weapon?.type : null,
        armSetOf(a.model.mechType, 'armL'), armSetOf(a.model.mechType, 'armR'));   // [C71] same model = same arm sets
      return;
    }
    this.modelKeys[s] = key;
    if (this.animators[s]) this.animators[s].dispose();
    this.animators[s] = null;
    const old = this.models[s];
    if (old) { old.root.removeFromParent(); old.dispose(); }
    this.models[s] = null;
    this.trackers[s][0].reset(); this.trackers[s][1].reset();
  }

  /**
   * [C67] Own model key of the current loadout choice (ArenaView.refreshOwnLoadout after a respawn): the choice's key as for
   * any mech (keyForDef), choice 0 = null (the caller keeps its start key). Allocates (a respawn).
   */
  ownKeyForChoice(mi, def) {
    const k = this.sim.reinforce ? this.sim.reinforce.choice[mi] : 0;
    return k > 0 ? this.keyForDef(mi, def) : null;
  }

  /** [C67] Seconds of a lift ride (team deathmatch rules; 1 outside it - nobody rides then) */
  get liftSeconds() {
    const s = this.sim.match?.tdm?.liftSeconds;
    return s > 0 ? s : 1;
  }

  /** dt = frame seconds, alpha = interpolation between the previous and the current tick */
  update(dt, alpha) {
    const c = this.cfg;
    const sim = this.sim;
    const mesh = this.mesh;
    const perMech = this.boxes.length;
    const swingMax = c.legSwingDeg * DEG_TO_RAD;
    const frozen = sim.phase !== PHASE.PLAYING;   // [C21] ArenaView passes alpha 1 then (no tick to interpolate to)
    // [C18] lowest graphics: cosmetics of far mechs are hidden (distance from the own mech; no own mech = all shown)
    const own = sim.mechs[sim.playerIndex];
    const hideFar = !!own && this.cosmeticLibrary !== null && effectScale() < COSMETICS_VIEW.hideFarBelowEffectScale;
    if (this.camera) {   // [C57] off-screen test of the animation (camera matrices of the last render are close enough)
      _projView.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse);
      _frustum.setFromProjectionMatrix(_projView);
    }
    for (let s = 0; s < this.slots.length; s++) {
      const m = sim.mechs[this.slots[s]];
      const x = lerp(m.prevX, m.x, alpha);
      const z = lerp(m.prevZ, m.z, alpha);
      const legYaw = lerpAngle(m.prevLegYaw, m.legYaw, alpha);
      const twist = lerpAngle(m.prevTwist, m.twist, alpha);
      const pitch = lerp(m.prevPitch, m.pitch, alpha);
      let swing = 0;
      let fall = 0;
      // [C67] team deathmatch: not drawn before its first ride of the round (it waits below ground); while riding it rises
      // from below ground to the floor (the platform of C68 BunkerView goes with it)
      if (!mechShown(sim, this.slots[s])) { this.hideSlot(s); continue; }
      if (m.def !== this.slotDef[s]) this.changeLoadout(s, m);   // [C67] a respawn in another loadout: its model
      const riding = m.arriving > 0;
      // [C68] + the ground under the mech (sunken bunker floor / ramp, barriers.js groundAt; 0 elsewhere) and the ride
      // starts BUNKER_VIEW.shaftDepth under the floor (the shaft model of BunkerView)
      const liftY = groundAt(sim.world.arena, x, z)
        + (riding ? -BUNKER_VIEW.shaftDepth * clamp(m.arriving / this.liftSeconds, 0, 1) : 0);
      if (riding) {
        this.deathTime[s] = 0;
      } else if (m.alive) {
        this.deathTime[s] = 0;
        // walking and side-stepping both swing the legs; [C21] round over (the sim stands still, speeds frozen): no
        // walking in place
        const speed = frozen ? 0 : Math.hypot(m.speed, m.strafeSpeed);
        this.phase[s] += (speed * dt * Math.PI) / c.stepLength;
        swing = Math.sin(this.phase[s]) * swingMax * clamp(speed / c.swingSpeedRef, 0, 1);
      } else {
        this.deathTime[s] += dt;
        const t = clamp(this.deathTime[s] / c.fallSeconds, 0, 1);
        fall = t * t * (3 - 2 * t);   // smoothstep
      }

      const fBase = s * this.partCount;
      for (let pi = 0; pi < this.partCount; pi++) if (this.flash[fBase + pi] > 0) this.flash[fBase + pi] -= dt;
      const model = this.modelFor(s);
      if (model) {
        if (model.hasCosmetics) {
          if (!hideFar) model.setCosmeticsVisible(true);
          else model.setCosmeticsVisible((x - own.x) * (x - own.x) + (z - own.z) * (z - own.z) <= this.hideFar2);
        }
        // [C57] signed speed for the walk / run clips (side steps count; backwards plays the walk backwards)
        const moveSpeed = frozen || !m.alive ? 0 : (m.speed < 0 ? -1 : 1) * Math.hypot(m.speed, m.strafeSpeed);
        model.root.visible = true;   // [C67] shown again after hideSlot
        this.poseModel(model, s, m, x, z, legYaw, twist, pitch, swing, fall, dt, alpha, moveSpeed, liftY);
        continue;
      }

      const root = _frames[FRAME.ROOT];
      root.makeRotationY(legYaw);
      if (fall > 0) root.multiply(_tmp.makeRotationX(c.fallTiltDeg * DEG_TO_RAD * fall));
      root.setPosition(x, -c.fallSink * fall + liftY, z);
      _frames[FRAME.LEG_L].multiplyMatrices(root, pivotX(_tmp, swing, c.hipHeight));
      _frames[FRAME.LEG_R].multiplyMatrices(root, pivotX(_tmp, -swing, c.hipHeight));
      _frames[FRAME.TORSO].multiplyMatrices(root, _tmp.makeRotationY(twist));
      _frames[FRAME.ARMS].multiplyMatrices(_frames[FRAME.TORSO], pivotX(_tmp, pitch, c.shoulderHeight));
      const breaks = m.armsBreak === true;   // [C60]
      if (breaks) _broken.multiplyMatrices(_frames[FRAME.TORSO], pivotX(_tmp, -this.brokenDroop, c.shoulderHeight));

      const team = this.teamColors[this.paint[s]] ?? this.teamColors[this.teamColors.length - 1];
      const base = s * perMech;
      for (let b = 0; b < perMech; b++) {
        const box = this.boxes[b];
        const hp = m.partHp[box.part];
        if (box.role === 'arm' && hp <= 0 && !breaks) { mesh.setMatrixAt(base + b, _zero); continue; }   // shot off
        // [C60] a broken arm hangs from the shoulder (droop) instead of following the aim
        const frame = breaks && box.frame === FRAME.ARMS && isArmBroken(m, box.part) ? _broken : _frames[box.frame];
        _m.multiplyMatrices(frame, box.local);
        mesh.setMatrixAt(base + b, _m);
        if ((!m.alive && !riding) || hp <= 0) _c.copy(this.destroyedColor);
        else if (this.flash[fBase + box.part] > 0) _c.copy(this.flashColor);
        else {
          _c.copy(box.detail ? box.color : team);
          if (!box.detail) _c.lerp(this.damagedColor, (1 - hp / m.def.parts[box.part].hp) * c.damagedTint);
        }
        mesh.setColorAt(base + b, _c);
      }
    }
    this.updateDebris(dt);
    this.updateModelDebris(dt);
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }

  /**
   * [C60] Spark bursts (call after update(), once per frame): a broken arm sparks now and then, a mech servicing at the
   * building throws welding sparks in front of its torso. effects = EffectsView (burst() is batched and scaled by the
   * effect density). No allocation; positions = where the arm was drawn (model node / its first box).
   */
  emitSparks(dt, effects) {
    if (!effects) return;
    const c = this.cfg;
    const sim = this.sim;
    const perMech = this.boxes.length;
    for (let s = 0; s < this.slots.length; s++) {
      const m = sim.mechs[this.slots[s]];
      const t3 = s * 3;
      if (!m.alive) { this.sparkT[t3] = 0; this.sparkT[t3 + 1] = 0; this.sparkT[t3 + 2] = 0; continue; }
      if (m.armsBreak === true) {
        for (let k = 0; k < 2; k++) {
          const pi = this.sidePart[k];
          if (pi < 0 || !isArmBroken(m, pi)) { this.sparkT[t3 + k] = 0; continue; }
          this.sparkT[t3 + k] += dt;
          if (this.sparkT[t3 + k] < c.brokenSparkEvery) continue;
          this.sparkT[t3 + k] = 0;
          if (!this.armPosition(s, pi, k, perMech)) continue;
          effects.burst(_p.x, _p.y, _p.z, c.brokenSparks);
        }
      }
      if (m.servicing === true) {
        this.sparkT[t3 + 2] += dt;
        if (this.sparkT[t3 + 2] < c.serviceSparkEvery) continue;
        this.sparkT[t3 + 2] = 0;
        // in front of the torso (yaw = legYaw + twist; yaw 0 faces -Z, + = left, as in sim/aim.js)
        const yaw = m.legYaw + m.twist;
        effects.burst(m.x - Math.sin(yaw) * c.serviceSparkAhead, c.serviceSparkHeight,
          m.z - Math.cos(yaw) * c.serviceSparkAhead, c.serviceSparks);
      } else this.sparkT[t3 + 2] = 0;
    }
  }

  /** [C60] World position of slot s's arm part pi (model side k) as last drawn -> _p; false when unknown */
  armPosition(s, pi, k, perMech) {
    const model = this.models[s];
    if (model) {
      const node = model.nodes[k === 0 ? 'armL' : 'armR'];
      if (!node) return false;
      _p.setFromMatrixPosition(node.matrixWorld);   // updated by the last render (a frame old is close enough)
      return true;
    }
    const base = s * perMech;
    for (let b = 0; b < perMech; b++) {
      const box = this.boxes[b];
      if (box.part !== pi || box.detail) continue;
      this.mesh.getMatrixAt(base + b, _m);
      _p.setFromMatrixPosition(_m);
      return true;
    }
    return false;
  }

  updateDebris(dt) {
    const c = this.cfg;
    const mesh = this.mesh;
    for (let k = 0; k < c.debrisMax; k++) {
      const st = this.dState[k];
      const idx = this.debrisBase + k;
      if (st === 0) { mesh.setMatrixAt(idx, _zero); continue; }
      const i3 = k * 3, i4 = k * 4;
      _q.set(this.dQuat[i4], this.dQuat[i4 + 1], this.dQuat[i4 + 2], this.dQuat[i4 + 3]);
      if (st === 1) {
        this.dVel[i3 + 1] -= c.debrisGravity * dt;
        this.dPos[i3] += this.dVel[i3] * dt;
        this.dPos[i3 + 1] += this.dVel[i3 + 1] * dt;
        this.dPos[i3 + 2] += this.dVel[i3 + 2] * dt;
        _e.set(this.dAng[i3] * dt, this.dAng[i3 + 1] * dt, this.dAng[i3 + 2] * dt);
        _q.multiply(_dq.setFromEuler(_e));
        this.dQuat[i4] = _q.x; this.dQuat[i4 + 1] = _q.y; this.dQuat[i4 + 2] = _q.z; this.dQuat[i4 + 3] = _q.w;
        // lies down once its centre is about half its thinnest side above the ground
        const rest = Math.min(this.dScale[i3], this.dScale[i3 + 1], this.dScale[i3 + 2]) / 2
          + groundAt(this.sim.world.arena, this.dPos[i3], this.dPos[i3 + 2]);   // [C68] bunker floor / ramp
        if (this.dPos[i3 + 1] <= rest) { this.dPos[i3 + 1] = rest; this.dState[k] = 2; }
      }
      _p.set(this.dPos[i3], this.dPos[i3 + 1], this.dPos[i3 + 2]);
      _s.set(this.dScale[i3], this.dScale[i3 + 1], this.dScale[i3 + 2]);
      _m.compose(_p, _q, _s);
      mesh.setMatrixAt(idx, _m);
      _c.copy(this.teamColors[this.dTeam[k]] ?? this.destroyedColor).lerp(this.damagedColor, c.damagedTint);
      mesh.setColorAt(idx, _c);
    }
  }

  dispose() {
    this.clearModelDebris();
    for (let s = 0; s < this.animators.length; s++) { this.animators[s]?.dispose(); this.animators[s] = null; }   // [C57]
    for (let s = 0; s < this.models.length; s++) { this.models[s]?.dispose(); this.models[s] = null; }
    this.cosmeticLibrary?.dispose();   // [C18] after the models that wore its pieces
    this.cosmeticLibrary = null;
    this.scene.remove(this.mesh);
    this.mesh.dispose();
    this.geometry.dispose();
    this.material.dispose();
  }
}
