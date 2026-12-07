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

import * as THREE from 'three';
import { clamp, lerp, lerpAngle, DEG_TO_RAD } from '../sim/math.js';
import { TEAM } from '../sim/world.js';   // [C20] paint team in a free for all
import { PHASE } from '../sim/ArenaSim.js';   // [C21] round over: no leg swing in place
import { effectScale } from '../core/Graphics.js';
import { COSMETICS_VIEW } from '../config/cosmetics.js';   // [C18] until config.js re-exports it
import { CosmeticLibrary } from '../cosmetics/CosmeticLibrary.js';
import { matchCosmeticsFor } from '../cosmetics/matchCosmetics.js';

const FRAME = Object.freeze({ ROOT: 0, LEG_L: 1, LEG_R: 2, TORSO: 3, ARMS: 4 });
const FRAME_BY_NAME = { legL: FRAME.LEG_L, legR: FRAME.LEG_R, torso: FRAME.TORSO, arms: FRAME.ARMS };

// scratch
const _m = new THREE.Matrix4();
const _tmp = new THREE.Matrix4();
const _frames = [new THREE.Matrix4(), new THREE.Matrix4(), new THREE.Matrix4(), new THREE.Matrix4(), new THREE.Matrix4()];
const _zero = new THREE.Matrix4().makeScale(0, 0, 0);
const _c = new THREE.Color();
const _p = new THREE.Vector3();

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
    this.reset();
  }

  reset() {
    this.phase.fill(0);
    this.deathTime.fill(0);
    this.flash.fill(0);
    this.dState.fill(0);
    this.dNext = 0;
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
    const type = this.modelTypes[mi];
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

  /** A part was destroyed (EV.PART_DESTROYED): a shot-off arm falls as debris */
  onPartDestroyed(mechIndex, part) {
    const s = this.slotOf[mechIndex];
    if (s < 0) return;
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
      if (o.position.y <= c.modelDebrisRest) { o.position.y = c.modelDebrisRest; d.falling = false; }
    }
  }

  /** Pose, damage and flash of a slot's model (no allocation) */
  poseModel(model, s, m, x, z, legYaw, twist, pitch, swing, fall) {
    const c = this.cfg;
    const root = model.root;
    root.position.set(x, -c.fallSink * fall, z);
    root.rotation.set(c.fallTiltDeg * DEG_TO_RAD * fall, legYaw, 0);
    model.setPose(0, twist, this.armRaise + pitch, swing);   // legs / torso relative to the turned root
    const fBase = s * this.partCount;
    for (let pi = 0; pi < this.partCount; pi++) {
      const part = this.modelPart[pi];
      if (!part) continue;
      const hp = m.partHp[pi];
      if (m.def.parts[pi].role === 'arm') model.setPartVisible(part, hp > 0);
      model.setDamage(part, m.alive ? 1 - hp / m.def.parts[pi].hp : 1);
      model.setFlash(part, m.alive ? clamp(this.flash[fBase + pi] / c.flashSeconds, 0, 1) : 0);
    }
    model.setDamage('legs', m.alive ? 0 : 1);   // the pelvis has no HP of its own: dark only on the wreck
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
    for (let s = 0; s < this.slots.length; s++) {
      const m = sim.mechs[this.slots[s]];
      const x = lerp(m.prevX, m.x, alpha);
      const z = lerp(m.prevZ, m.z, alpha);
      const legYaw = lerpAngle(m.prevLegYaw, m.legYaw, alpha);
      const twist = lerpAngle(m.prevTwist, m.twist, alpha);
      const pitch = lerp(m.prevPitch, m.pitch, alpha);
      let swing = 0;
      let fall = 0;
      if (m.alive) {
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
        this.poseModel(model, s, m, x, z, legYaw, twist, pitch, swing, fall);
        continue;
      }

      const root = _frames[FRAME.ROOT];
      root.makeRotationY(legYaw);
      if (fall > 0) root.multiply(_tmp.makeRotationX(c.fallTiltDeg * DEG_TO_RAD * fall));
      root.setPosition(x, -c.fallSink * fall, z);
      _frames[FRAME.LEG_L].multiplyMatrices(root, pivotX(_tmp, swing, c.hipHeight));
      _frames[FRAME.LEG_R].multiplyMatrices(root, pivotX(_tmp, -swing, c.hipHeight));
      _frames[FRAME.TORSO].multiplyMatrices(root, _tmp.makeRotationY(twist));
      _frames[FRAME.ARMS].multiplyMatrices(_frames[FRAME.TORSO], pivotX(_tmp, pitch, c.shoulderHeight));

      const team = this.teamColors[this.paint[s]] ?? this.teamColors[this.teamColors.length - 1];
      const base = s * perMech;
      for (let b = 0; b < perMech; b++) {
        const box = this.boxes[b];
        const hp = m.partHp[box.part];
        if (box.role === 'arm' && hp <= 0) { mesh.setMatrixAt(base + b, _zero); continue; }   // shot off
        _m.multiplyMatrices(_frames[box.frame], box.local);
        mesh.setMatrixAt(base + b, _m);
        if (!m.alive || hp <= 0) _c.copy(this.destroyedColor);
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
        const rest = Math.min(this.dScale[i3], this.dScale[i3 + 1], this.dScale[i3 + 2]) / 2;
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
    for (let s = 0; s < this.models.length; s++) { this.models[s]?.dispose(); this.models[s] = null; }
    this.cosmeticLibrary?.dispose();   // [C18] after the models that wore its pieces
    this.cosmeticLibrary = null;
    this.scene.remove(this.mesh);
    this.mesh.dispose();
    this.geometry.dispose();
    this.material.dispose();
  }
}
