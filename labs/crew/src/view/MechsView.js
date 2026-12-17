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

// [C57] Animation from the RTS clips: [C121] once the RigLibrary (src/anim/v2/RigLibrary.js: MechRig + MechClips + data/rts/anim.json)
// has loaded, each model mech gets a MechAnimatorV2: stand / walk / run from its speed, and per arm the attack clip of its
// weapon driven by the arm state of the simulation (raise, wind-up, last shot, beam - ArmTracker reads the sim arm, so bots
// and other players over the network look the same). Arms hang at rest and come up to attack; the aim pitch tilts the raised
// arm. Until the library is there (or without it) the old fixed pose (modelArmRaiseDeg) stays. A wreck keeps its last pose.
// Far / off-screen mechs recompute the pose less often (GRAPHICS.anim, ANIM_VIEW; off-screen only after setCamera()).
// [C121] Now the RTS MechRig kit (src/anim/v2/RigLibrary.js + MechAnimatorV2.js): gait walk / run (run = sim sprinting),
// turn on the spot, aim_<mount> holds + aim pitch on the shoulder, melee variant = the sim's arm.meleeVariant, shield
// L3 clips (shieldRaise / Hold / Lower, Mars shieldMars*), hover legs from MechClips; every frame up to
// GRAPHICS.anim.farDistance, thinner only beyond it; leg IK near only. muzzleWorld() = drawn muzzle of a mech's arm.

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

// [C84] Hover legs (MechAnimatorV2.hover): the legs play hover_* clips from the drawn motion (hoverMotion), a hit staggers
// them (hover_hit), a hover wreck does not tip over - it keeps animating hover_death (falls, holds) and its wreck burst
// waits for the landing (holdsWreckBurst / emitLandings, ArenaView). isHover(mi) tells the audio to skip the steps.

import * as THREE from 'three';
import { approach, clamp, lerp, lerpAngle, DEG_TO_RAD } from '../sim/math.js';
import { TEAM } from '../sim/world.js';   // [C20] paint team in a free for all
import { PHASE } from '../sim/ArenaSim.js';   // [C21] round over: no leg swing in place
import { effectScale, animGraphics } from '../core/Graphics.js';
import { ANIM_VIEW, ANIM_RIG } from '../config/anim.js';   // [C57] until config.js re-exports it; [C133] ANIM_RIG.airDefaultClips
import { getAnimLibrary } from '../anim/v2/RigLibrary.js';   // [C121]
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
import { steelfrontFogOf } from './steelfrontVision.js';   // [C142] Steelfront fog of war: an unseen enemy is not drawn
import { respawnWaitsForBreak } from '../sim/defense.js';   // [C76 x C78] a wreck waiting for the break stays
import { BUNKER_VIEW } from '../config.js';   // [C68] shaft depth
import { groundAt } from '../sim/barriers.js';       // [C68] sunken bunker floor / ramps
import { ACT_MOVE, FLIGHT_PHASE, activeOf, flightPhase, hiddenFrom } from '../sim/activeAbilities.js';   // [C86]
import { ACTIVE_VIEW } from '../config.js';   // [C86] active abilities: cloak materials, jet flame
import { dealPaints, paintsApply } from '../sim/paint.js';   // [C136] palette paint (co-op / Practice / free for all)
import { campaignTeamColors, loadPaintPalette, loadSidePaints, paintColor, paintIndex, paintPaletteNow, sidePaintsNow } from '../cosmetics/paints.js';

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

// [C86] cloak: how a slot is drawn (0 normal, 1 ally / own half transparent, 2 enemy shimmer) and the mesh collector
const CLOAK_DRAW = Object.freeze({ NONE: 0, ALLY: 1, ENEMY: 2 });
let _collectInto = null;
function collectMesh(o) {
  if (o.isMesh && !Array.isArray(o.material)) _collectInto.push(o);
}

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
    this.fog = steelfrontFogOf(sim);   // [C142] null outside Steelfront (SteelfrontView steps it every frame)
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
    this.landed = new Uint8Array(n).fill(1);   // [C84] 0 = a hover wreck's burst waits for its landing (emitLandings)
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
    this.hiddenCompiled = false;   // [C95 QA] compileHidden() done
    this.modelPart = shape.parts.map((p) => cfg.modelParts[p.id] ?? null);
    this.modelColors = cfg.modelTeamColors.map((c) => new THREE.Color(c));
    // [C136] paint per slot: the team colour (team modes), or where the palette paints (src/sim/paint.js paintsApply) the
    // colour of data/paints.json dealt by #applyPaints - every model of the slot is created with it (modelFor), so a model
    // swap (C67 respawn choice, C126 Steelfront assembly) keeps it. mechPaint = palette index per mech index (null = team colours)
    this.slotColor = this.slots.map((mi, s) => (this.modelColors[this.paint[s]] ?? this.modelColors[this.modelColors.length - 1]).clone());
    this.paintIds = Array.isArray(models?.paints) ? models.paints : null;   // [C136] per mech index: human id ('' = default) / null = bot
    this.mechPaint = null;
    this.ownPaintHex = null;   // [C136] the viewer's own colour (cockpit arms / frame: ArenaView) or null = team colour
    this.paintDisposed = false;
    this.painted = false;      // [C136] palette / side colours applied (paintHexOf answers)
    this.teamPaints = null;    // [C136] campaign: colour per team (data/campaign/sides.json) - vehicles / aircraft use it too
    if (paintsApply(sim.match)) {
      const pal = paintPaletteNow();
      if (pal) this.#applyPaints(pal);
      else loadPaintPalette().then((p) => { if (!this.paintDisposed) this.#applyPaints(p); });
    } else if (sim.match?.campaign) {
      // [C136] campaign (user 2026-12-16 "jako v RTS"): every mission side its colour, the own mech the pilot's paint
      const sides = sidePaintsNow();
      const pal = paintPaletteNow();
      if (sides && pal) this.#applySides(sides, pal);
      else Promise.all([loadSidePaints(), loadPaintPalette()]).then(([sd, p]) => { if (!this.paintDisposed) this.#applySides(sd, p); });
    }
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
    this.shieldLift = -1;     // [C108] raised-shield pose (rad, data/animation.json shield.procedural.external), read lazily
    this.shieldInward = 0;
    this.shieldTwist = 0;   // [C108 QA 2] rotation.y of armL (armR mirrored)
    this.shieldEase = 0;    // drawn raise = 1 - (1 - shieldUp)^p (0 = smoothstep)
    this.shieldPosed = new Uint8Array(n * 2);   // [C108] per slot and side: the shield pose was applied last frame
    // [C109] knocked down (Monster Hunter mech.downed): lies back by pin.external.tiltDeg, sinks by sinkM (data/animation.json
    // pin, read lazily like the shield pose; -1 = not read yet), blended over blendSeconds per slot (0..1)
    this.pinTilt = -1;
    this.pinSink = 0;
    this.pinBlend = 0;
    this.pinShift = 0;   // [C109 QA] m: eyeHeight x pivotShare (forward slide x sin(lie))
    this.downBlend = new Float32Array(n);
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
    // [C86] active abilities: two SHARED cloak materials (ally / enemy shimmer: the enemy's opacity pulses once per frame),
    // per slot the meshes swapped to one of them (collected at the cloak start: the model's meshes + cosmetics), the model
    // they were collected from, how the slot is drawn now (CLOAK_DRAW); jet flame timers
    const V = ACTIVE_VIEW;
    this.cloakAlly = new THREE.MeshBasicMaterial({ color: V.cloakAllyColor, transparent: true, opacity: V.cloakAllyOpacity,
      depthWrite: false });
    this.cloakEnemy = new THREE.MeshBasicMaterial({ color: V.cloakEnemyColor, transparent: true, opacity: V.shimmerMin,
      depthWrite: false });
    this.cloakMeshes = this.slots.map(() => []);
    this.cloakModel = this.slots.map(() => null);
    this.cloakDraw = new Uint8Array(n);
    this.cloakTime = 0;
    this.flameT = new Float32Array(n);
    this.reset();
  }

  /**
   * [C86] How slot s's mech is drawn now: an enemy hidden from the viewer (activeAbilities.js hiddenFrom) shimmers, a
   * cloaked mech of the viewer's team is half transparent, else normal
   */
  cloakDrawOf(m) {
    if (!m.alive || !(m.cloak > 0) || !m.cloaked) return CLOAK_DRAW.NONE;
    const own = this.sim.mechs[this.sim.playerIndex];
    const team = own ? own.team : -1;
    if (m.team === team) return CLOAK_DRAW.ALLY;   // free for all: every mech is its own team (only the own one)
    return hiddenFrom(m, team) ? CLOAK_DRAW.ENEMY : CLOAK_DRAW.NONE;
  }

  /**
   * [C86] Swaps slot s's model meshes to the cloak material of `draw` (every frame while cloaked: MechModel may have set a
   * damage / flash material meanwhile - that one becomes the mesh's base) or back to their base materials (draw NONE).
   * The base is kept in mesh.userData.cloakBase (no allocation per frame; the list is collected at the cloak start).
   */
  applyCloak(s, model, draw) {
    const was = this.cloakDraw[s];
    if (draw === CLOAK_DRAW.NONE && was === CLOAK_DRAW.NONE) return;
    const list = this.cloakMeshes[s];
    if (draw !== CLOAK_DRAW.NONE && (was === CLOAK_DRAW.NONE || this.cloakModel[s] !== model)) {
      this.restoreCloak(s);
      list.length = 0;
      _collectInto = list;
      model.root.traverse(collectMesh);
      _collectInto = null;
      this.cloakModel[s] = model;
    }
    this.cloakDraw[s] = draw;
    if (draw === CLOAK_DRAW.NONE) { this.restoreCloak(s); return; }
    const mat = draw === CLOAK_DRAW.ALLY ? this.cloakAlly : this.cloakEnemy;
    for (let i = 0; i < list.length; i++) {
      const o = list[i];
      if (o.material !== this.cloakAlly && o.material !== this.cloakEnemy) o.userData.cloakBase = o.material;
      o.material = mat;
    }
  }

  /** [C86] Slot s's meshes back to their base materials (cloak over, a model change, dispose) */
  restoreCloak(s) {
    const list = this.cloakMeshes[s];
    for (let i = 0; i < list.length; i++) {
      const o = list[i];
      const base = o.userData.cloakBase;
      if (base && (o.material === this.cloakAlly || o.material === this.cloakEnemy)) o.material = base;
      o.userData.cloakBase = null;
    }
    list.length = 0;
    this.cloakModel[s] = null;
    this.cloakDraw[s] = CLOAK_DRAW.NONE;
  }

  /**
   * [C86] Jet flame of flying jetpack mechs (call after update(), once per frame, like emitSparks): a small spark burst
   * under the feet every ACTIVE_VIEW.flameEvery s (longer on low graphics: / effect density), only near the camera and
   * not for a hidden enemy. effects = EffectsView (burst() is batched and scaled by the effect density). No allocation.
   */
  emitFlames(dt, effects) {
    if (!effects) return;
    const V = ACTIVE_VIEW;
    const sim = this.sim;
    const R = sim.world.act;
    if (!R) return;
    const scale = effectScale();
    if (!(scale > 0)) return;
    const every = V.flameEvery / scale;
    const cx = this.camera ? this.camera.position.x : 0, cz = this.camera ? this.camera.position.z : 0;
    const far2 = V.flameNearDistance * V.flameNearDistance;
    for (let s = 0; s < this.slots.length; s++) {
      const m = sim.mechs[this.slots[s]];
      if (!m.alive || m.actMove !== ACT_MOVE.FLIGHT || this.cloakDraw[s] === CLOAK_DRAW.ENEMY) { this.flameT[s] = 0; continue; }
      if (this.camera && (m.x - cx) * (m.x - cx) + (m.z - cz) * (m.z - cz) > far2) continue;
      this.flameT[s] -= dt;
      if (this.flameT[s] > 0) continue;
      this.flameT[s] = every;
      const y = groundAt(sim.world.arena, m.x, m.z) + m.alt - V.flameDrop;
      effects.burst(m.x, y, m.z, V.flameSparks);
    }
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
      resetToRest(model.root);   // [C121] MechAnimatorV2 reads the pelvis / torsoBase / leg positions as rest: start from it
      model.setArmRaise('armL', 0);
      model.setArmRaise('armR', 0);
      created = lib.createAnimator(model);
      const m = this.sim.mechs[this.slots[s]];
      const [l, r] = this.armSide[s];
      // [C71] + the arm set the model draws: attack clips by set (as RTS), else by weapon type
      created.setWeapons(l >= 0 ? m.arms[l].weapon?.type : null, r >= 0 ? m.arms[r].weapon?.type : null,
        armSetOf(model.mechType, 'armL'), armSetOf(model.mechType, 'armR'));
      // [C108 clips] the shield arm's Raise / Hold / Lower clips ([C121] approved L3 pose of MechClips.glb, Mars plate
      // shieldMars*; data shield.useClips; a missing clip = procedural pose)
      const SH = lib.data?.shield;
      if (SH?.useClips === true && m.def.hasShieldRaise) {
        for (const mt of m.def.mounts) {
          if (!mt.shieldRaise) continue;
          const k = this.sidePart[0] === mt.part ? 0 : this.sidePart[1] === mt.part ? 1 : -1;
          const side = k === 0 ? 'armL' : 'armR';
          if (k >= 0 && !created.setShieldClips(side)) {
            console.warn(`[anim] mech ${this.slots[s]}: shield clips of ${side} missing, procedural shield pose`);
          }
        }
      }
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
    this.landed?.fill(1);   // [C84]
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

  /**
   * [C136] Deals the palette (data/paints.json) to the mechs: humans their chosen id (models.paints; without the list the
   * viewer's mech = the default, every other = a bot), bots a distinct colour from the match seed (src/sim/paint.js - the
   * same on every peer). Re-paints the models already created (once, when the palette arrives after them).
   */
  #applyPaints(pal) {
    const n = this.sim.mechs.length;
    const humans = new Int16Array(n);
    for (let i = 0; i < n; i++) {
      const id = this.paintIds ? this.paintIds[i] : (i === this.sim.playerIndex ? '' : null);
      humans[i] = id == null ? -1 : paintIndex(pal, id);
    }
    this.mechPaint = dealPaints(this.sim.matchSeed, humans, pal.colors.length);
    this.ownPaintHex = pal.colors[this.mechPaint[this.sim.playerIndex]] ?? null;
    for (let s = 0; s < this.slots.length; s++) this.#repaintSlot(s, pal.colors[this.mechPaint[this.slots[s]]]);
    this.painted = true;
  }

  /**
   * [C136] Campaign: each slot in the colour of the mission side it started in (this.paint[s] = its team at the start; a
   * C100 side switch keeps the paint), from data/campaign/sides.json (campaignTeamColors); the viewer's own mech = the
   * pilot's paint (models.paints[playerIndex], data/paints.json). No side data: the team colours stay.
   */
  #applySides(sides, pal) {
    const cols = campaignTeamColors(sides, this.sim.match.campaign);
    if (!cols) return;
    this.teamPaints = cols;
    const own = this.paintIds ? this.paintIds[this.sim.playerIndex] : '';
    this.ownPaintHex = own != null && pal ? paintColor(pal, own) : null;
    for (let s = 0; s < this.slots.length; s++) {
      const c = cols[this.paint[s]];
      if (c != null) this.#repaintSlot(s, c);
    }
    this.painted = true;
  }

  /** [C136] Slot s's colour = hex; a model already created is re-painted */
  #repaintSlot(s, hex) {
    this.slotColor[s].setHex(hex);
    const model = this.models[s];
    if (!model) return;
    this.restoreCloak(s);   // [C86] its own materials back first (the cloak collects them again next frame)
    model.setTeamColor(this.slotColor[s]);
  }

  /** [C136] Paint colour (0xrrggbb) of mech index mi where the palette / the campaign sides paint, else null (team colours) */
  paintHexOf(mi) {
    if (!this.painted) return null;
    const s = this.slotOf[mi];
    return s >= 0 ? this.slotColor[s].getHex() : (mi === this.sim.playerIndex ? this.ownPaintHex : null);
  }

  /** The slot's model, created the first time its type is loaded (null = draw boxes) */
  modelFor(s) {
    const model = this.models[s];
    if (model || !this.library) return model;
    const mi = this.slots[s];
    const type = this.modelKeys[s];   // [C62] model key (requested in the constructor)
    if (!type || !this.library.hasMech(type)) return null;
    const created = this.library.createMech(type, this.slotColor[s]);   // [C136] team colour or the dealt palette paint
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

  /** A mech part was hit (EV.HIT_MECH); beam = a laser beam tick (EV_FLAG.BEAM: every tick, so no stagger) */
  onHit(mechIndex, part, beam = false) {
    const s = this.slotOf[mechIndex];
    if (s >= 0) {
      this.flash[s * this.partCount + part] = this.cfg.flashSeconds;
      // [C84] hover legs stagger (hover_hit) on a shot / blow; other legs: nothing. Not under a beam (it would restart
      // every time it ends: review C83 / C84)
      if (!beam && this.animators[s]) this.animators[s].hit();
    }
  }

  /** [C84] Slot s draws hover legs (its animator plays the hover_* clips) */
  isHoverSlot(s) {
    const a = this.animators[s];
    return !!a && a.hover === true;
  }

  /** [C84] Mech index mi (not the own one) is drawn with hover legs - no step sounds (ArenaAudio.setSteplessCheck) */
  isHover(mi) {
    const s = mi >= 0 && mi < this.slotOf.length ? this.slotOf[mi] : -1;
    return s >= 0 && this.isHoverSlot(s);
  }

  /**
   * [C84] The wreck burst of mech mi waits until its hover_death has landed (ArenaView EV.MECH_DESTROYED skips its burst,
   * emitLandings() throws it later); false = burst at once as before
   */
  holdsWreckBurst(mi) {
    const s = mi >= 0 && mi < this.slotOf.length ? this.slotOf[mi] : -1;
    if (s < 0 || !this.isHoverSlot(s)) return false;
    this.landed[s] = 0;
    return true;
  }

  /**
   * [C84] Delayed wreck bursts (call once per frame after update()): a hover wreck whose hover_death has landed
   * (deathTime >= animator.deathLandTime) bursts once at eye height, like ArenaView's EV.MECH_DESTROYED burst.
   * @param {object} effects  EffectsView
   * @param {number} sparks   burst count (ARENA_FX sparksPerWreck)
   * @param {number} height   m above the ground (MECH eyeHeight)
   */
  emitLandings(effects, sparks, height) {
    if (!effects) return;
    const sim = this.sim;
    for (let s = 0; s < this.slots.length; s++) {
      if (this.landed[s] !== 0) continue;
      const m = sim.mechs[this.slots[s]];
      if (m.alive || m.arriving > 0) { this.landed[s] = 1; continue; }   // revived before landing: no late burst
      const a = this.animators[s];
      if (a && this.deathTime[s] < a.deathLandTime) continue;
      this.landed[s] = 1;
      effects.burst(m.x, height + groundAt(sim.world.arena, m.x, m.z), m.z, sparks);
    }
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
  poseModel(model, s, m, x, z, legYaw, twist, pitch, swing, fall, dt = 0, alpha = 1, speed = 0, liftY = 0, lie = 0) {
    const c = this.cfg;
    const root = model.root;
    const live = m.alive || m.arriving > 0;   // [C67] a mech riding up its lift is whole (not a wreck)
    root.position.set(x, -c.fallSink * fall + liftY, z);
    // [C109] + lying back (lie > 0, alive: no fall) about the mech's own sideways axis (root order YXZ)
    root.rotation.set(c.fallTiltDeg * DEG_TO_RAD * fall + lie, legYaw, 0);
    const animator = this.animatorFor(s, model);
    if (animator) {
      model.setYaw(0, twist);   // legs / torso relative to the turned root; legs and arms come from the clips
      // [C84] hover legs: the drawn motion picks the legs clip; a hover wreck keeps animating (hover_death, then holds)
      animator.setDead(!live);
      animator.hoverMotion(x, z, legYaw);   // [C121] every mech: turn on the spot (+ hover legs clip choice)
      animator.setSprint(live && m.sprinting === true);   // [C121] Shift = run_<gait>
      this.airClip(animator, m, live);   // [C86] jetpack takeOff / fly / land clips of the ability data
      if (m.def.hasShieldRaise) this.shieldClips(animator, m);   // [C108 clips] before the animator's update
      if (live || animator.hover) this.animate(animator, s, m, dt, alpha, speed, pitch, x, z);   // a wreck keeps its last pose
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
    if (m.def.hasShieldRaise) this.shieldPose(model, s, m, !!animator);   // [C108] after the clips / the fixed pose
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

  /**
   * [C109] Drawn knock-down blend 0..1 (smoothstep) of slot s: towards 1 while mech m is alive and downed (sim / snapshot
   * mech.downed > 0), back to 0 after the release, over pin.external.blendSeconds (data/animation.json, read lazily; 0
   * until it is loaded). No allocation.
   */
  downOf(s, m, dt) {
    if (this.pinTilt < 0) {
      const lib = getAnimLibrary();
      if (!lib) return 0;
      const P = lib.data?.pin?.external;
      this.pinTilt = (Number.isFinite(P?.tiltDeg) ? P.tiltDeg : 0) * DEG_TO_RAD;
      this.pinSink = Number.isFinite(P?.sinkM) ? P.sinkM : 0;
      this.pinBlend = Number.isFinite(P?.blendSeconds) && P.blendSeconds > 0 ? P.blendSeconds : 0;
      this.pinShift = (Number.isFinite(P?.pivotShare) ? P.pivotShare : 0) * this.sim.rules.mech.eyeHeight;
    }
    const want = m.alive && m.downed > 0 ? 1 : 0;
    const b = this.pinBlend > 0 ? approach(this.downBlend[s], want, dt / this.pinBlend) : want;
    this.downBlend[s] = b;
    return b * b * (3 - 2 * b);
  }

  /**
   * [C108 clips] Shield raise of mech m (mech.shieldUp per mount) -> the animator's shield layer of the sides that play
   * the RTS clips (MechAnimatorV2.setShieldClips succeeded at creation; data shield.useClips). Before animate(). No allocation.
   */
  shieldClips(animator, m) {
    const mounts = m.def.mounts;
    for (let i = 0; i < mounts.length; i++) {
      const mt = mounts[i];
      if (!mt.shieldRaise) continue;
      const k = this.sidePart[0] === mt.part ? 0 : this.sidePart[1] === mt.part ? 1 : -1;
      const side = k === 0 ? 'armL' : 'armR';
      if (k >= 0 && animator.hasShieldClips(side)) animator.setShield(side, m.alive && m.shieldUp ? m.shieldUp[i] : 0);
    }
  }

  /**
   * [C108] Raised arm shield of mech m (sim / snapshot mech.shieldUp per mount): the shield arm's group goes up / forward
   * by liftDeg and towards the body's middle by inwardDeg (x smoothstep of the raise; data/animation.json
   * shield.procedural.external) - procedural until the RTS delivers ShieldRaise / ShieldHold clips. Absolute values: the
   * animator may skip frames (far mechs), so nothing accumulates; shieldPosed[slot x 2 + side] marks the pose (undone once on lowering). No allocation.
   */
  shieldPose(model, s, m, animated) {
    if (this.shieldLift < 0) {
      const lib = getAnimLibrary();
      if (!lib) return;   // the animation data is not loaded yet: arms as they are
      const PR = lib.data?.shield?.procedural;
      const P = PR?.external;
      this.shieldLift = (Number.isFinite(P?.liftDeg) ? P.liftDeg : 0) * DEG_TO_RAD;
      this.shieldInward = (Number.isFinite(P?.inwardDeg) ? P.inwardDeg : 0) * DEG_TO_RAD;
      this.shieldTwist = (Number.isFinite(P?.twistDeg) ? P.twistDeg : 0) * DEG_TO_RAD;   // [C108 QA 2] armL; armR mirrored
      this.shieldEase = Number.isFinite(PR?.easeOutPower) && PR.easeOutPower > 0 ? PR.easeOutPower : 0;   // 0 = smoothstep
    }
    const mounts = m.def.mounts;
    for (let i = 0; i < mounts.length; i++) {
      const mt = mounts[i];
      if (!mt.shieldRaise) continue;
      const k = this.sidePart[0] === mt.part ? 0 : this.sidePart[1] === mt.part ? 1 : -1;
      if (k < 0) continue;
      const an = animated ? this.animators[s] : null;
      if (an && an.hasShieldClips(k === 0 ? 'armL' : 'armR')) continue;   // [C108 clips] the clips pose this arm
      const g = k === 0 ? model.armL : model.armR;
      const u = m.alive && m.shieldUp ? m.shieldUp[i] : 0;
      const f = s * 2 + k;
      if (u > 0) {
        const r = this.shieldEase > 0 ? 1 - (1 - u) ** this.shieldEase : u * u * (3 - 2 * u);
        g.rotation.x = this.shieldLift * r;
        g.rotation.z = (k === 0 ? -1 : 1) * this.shieldInward * r;   // armL sits at model +x: towards -x is inwards
        g.rotation.y = (k === 0 ? 1 : -1) * this.shieldTwist * r;    // [C108 QA 2] the shield flat before the chest
        this.shieldPosed[f] = 1;
      } else if (this.shieldPosed[f] === 1) {   // lowered this frame: undo the pose once
        this.shieldPosed[f] = 0;
        g.rotation.z = 0;
        g.rotation.y = 0;   // nothing else turns the arm groups about y / z
        // with the animator the clips own rotation.x again from the next update (a wreck keeps its last pose: hang it);
        // the fixed pose (setPose / setArmRaise above, every frame) already set this frame's rotation.x
        if (animated) g.rotation.x = 0;
      }
    }
  }

  /**
   * [C86] Air layer of the animator: a running flight plays its ability's clips (data `clips`: takeOff over the climb share
   * of the flight, fly looped, land over the descent share); anything else = none (the layer eases out)
   */
  airClip(animator, m, live) {
    const R = this.sim.world.act;
    const phase = live ? flightPhase(R, m) : FLIGHT_PHASE.NONE;
    const a = phase !== FLIGHT_PHASE.NONE ? activeOf(R, m, m.actSlot) : null;
    const clips = a ? (a.clips ?? ANIM_RIG.airDefaultClips) : null;   // [C133] the RTS data has no clips any more
    if (!clips) { animator.setAir(null, 0, false); return; }
    const t = m.actDur > 0 ? m.actT / m.actDur : 1;
    const share = R.climbShare;
    if (phase === FLIGHT_PHASE.TAKE_OFF) animator.setAir(clips.takeOff, clamp(t / share, 0, 1), false);
    else if (phase === FLIGHT_PHASE.LAND) animator.setAir(clips.land, clamp((t - (1 - share)) / share, 0, 1), false);
    else animator.setAir(clips.fly, m.actT - share * m.actDur, true);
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
    // how often: [C121] every frame up to GRAPHICS.anim.farDistance (RTS fix after v52), thinner only beyond it; leg IK
    // only near (ANIM_VIEW.farDistance) and when the graphics level allows it
    let every = 1;
    let near = true;
    let ik = true;
    if (g) {
      const own = sim.mechs[sim.playerIndex];
      const cx = this.camera ? this.camera.position.x : own ? own.x : x;
      const cz = this.camera ? this.camera.position.z : own ? own.z : z;
      const d2 = (x - cx) * (x - cx) + (z - cz) * (z - cz);
      near = d2 <= V.farDistance * V.farDistance;
      ik = near && g.legIk !== false;
      const far = g.farDistance > 0 ? d2 > g.farDistance * g.farDistance : !near;
      if (far) {
        every = g.farEvery;
        if (this.camera) {
          _sphere.center.set(x, V.offscreenRadius, z);
          _sphere.radius = V.offscreenRadius;
          if (!_frustum.intersectsSphere(_sphere)) every = Math.max(every, g.offscreenEvery);
        }
      }
    }
    animator.leanEnabled = near || !g || g.farLean;
    animator.setView(ik);
    this.animDt[s] += Math.min(dt, V.maxFrameDt);
    if (++this.animWait[s] < every) return;
    animator.update(this.animDt[s], speed, pitch, inputs[0], inputs[1]);
    this.animWait[s] = 0;
    this.animDt[s] = 0;
  }

  /**
   * [C121] Drawn (animated) muzzle of arm `armIndex` of mech `mechIndex` into out (world, from the last drawn frame's
   * matrices; view only - the simulation's muzzle is unchanged). false = no animated model / no ranged mount: use the
   * sim muzzle. No allocation. [C139] the arm model's launch socket; the sim arm's firedTick picks the barrel of the shot.
   */
  muzzleWorld(mechIndex, armIndex, out) {
    for (let s = 0; s < this.slots.length; s++) {
      if (this.slots[s] !== mechIndex) continue;
      const a = this.animators[s];
      const model = this.models[s];
      if (!a || !model || !model.root.visible) return false;
      const k = this.armSide[s][0] === armIndex ? 0 : this.armSide[s][1] === armIndex ? 1 : -1;
      const fired = this.sim.mechs[mechIndex]?.arms?.[armIndex]?.firedTick ?? -1;   // [C139]
      return k >= 0 && a.muzzleWorld(k === 0 ? 'armL' : 'armR', out, fired);
    }
    return false;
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
    // [C126] a Steelfront assembly definition carries its own model type / V2 parts (its id is the team's kit id)
    const type = def.modelType ?? this.typeOfDef?.(def.id) ?? this.modelTypes[mi];
    if (!type) return null;
    const side = [null, null];
    for (const mount of def.mounts ?? []) {
      const p = this.modelPart[mount.part];
      if (p === 'armL') side[0] = mount.weapon?.type ?? null;
      else if (p === 'armR') side[1] = mount.weapon?.type ?? null;
    }
    const parts = def.modelLoadout ?? (this.partsOfDef ? this.partsOfDef(def.id) : (this.loadoutParts[mi] ?? null));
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
    const shopKey = this.sim.shop ? this.shopModelKey(s, m) : undefined;   // [C126] a part bought / swapped back
    if (shopKey === false) return;   // its model is still loading: the old one stays drawn (asked again next frame)
    const oldDef = this.slotDef[s];
    this.slotDef[s] = m.def;
    const k = this.sim.reinforce ? this.sim.reinforce.choice[this.slots[s]] : -1;
    const key = shopKey ?? this.choiceKeys[s]?.[k] ?? this.modelKeys[s];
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
    this.restoreCloak(s);   // [C86 review] its own materials back first (else dispose() would free the shared cloak ones)
    if (old) { old.root.removeFromParent(); old.dispose(); }
    this.models[s] = null;
    this.trackers[s][0].reset(); this.trackers[s][1].reset();
  }

  /**
   * [C126] Model key of slot s's Steelfront assembly definition (steelfrontShop.js: def.shopKey / modelType / modelLoadout):
   * the start key for the team's kit definition, keyForDef for a bought one (cached per definition: allocates once);
   * false = that model is not loaded yet (requested; the old model stays - no box flash); undefined = not a shop change.
   */
  shopModelKey(s, m) {
    const mi = this.slots[s];
    this.startKeys ??= this.modelKeys.slice();   // first change: the slots still have their start keys
    if (m.def === this.sim.shop.kitDef[mi]) return this.startKeys[s];
    if (!m.def.shopKey) return undefined;
    this.shopKeys ??= new Map();
    let e = this.shopKeys.get(m.def);
    if (!e) {
      const key = this.keyForDef(mi, m.def);
      e = { key, fail: `mech:${key}` };
      this.shopKeys.set(m.def, e);
    }
    if (!e.key) return undefined;
    const lib = this.library;
    if (lib && !lib.hasMech(e.key) && !lib.failed.has(e.fail)) { lib.requestMech(e.key); return false; }
    return e.key;
  }

  /**
   * [C67] Own model key of the current loadout choice (ArenaView.refreshOwnLoadout after a respawn): the choice's key as for
   * any mech (keyForDef), choice 0 = null (the caller keeps its start key). Allocates (a respawn).
   * [C126] a Steelfront assembly definition: its own key (keyForDef with def.modelLoadout); the kit definition = null.
   */
  ownKeyForChoice(mi, def) {
    if (def.shopKey) return this.keyForDef(mi, def);
    const k = this.sim.reinforce ? this.sim.reinforce.choice[mi] : 0;
    return k > 0 ? this.keyForDef(mi, def) : null;
  }

  /** [C67] Seconds of a lift ride (team deathmatch rules; 1 outside it - nobody rides then) */
  get liftSeconds() {
    const s = this.sim.match?.tdm?.liftSeconds ?? this.sim.defense?.lift?.liftSeconds;   // [C76] + Defense bunker lift
    return s > 0 ? s : 1;
  }

  /**
   * [C76] Defense bunker lift (C75): mech of slot s waits in the queue for a bay (dead, not riding, queued) - not drawn,
   * like mechShown of team deathmatch. Its wreck stays until the respawn delay is over (data/defense.json respawn): the
   * host queues it only then, a network client's mirror never clears `queued` (not in the snapshot), so the delay decides
   * there (deathTime grows while the wreck is drawn and stays once hidden). No death yet this round = round start:
   * everybody waits for the first ride.
   */
  /**
   * [C76] Defense lift stopped by the round's end (defense.js steps the bays only while the round runs): a mech caught
   * mid-ride is drawn at the floor, not hanging in the shaft under the end card (also BunkerView, ArenaView eye)
   */
  get liftStopped() {
    const sim = this.sim;
    return !sim.reinforce && !!sim.defense?.lift && sim.phase !== PHASE.PLAYING;
  }

  liftWaiting(s, m) {
    const sim = this.sim;
    const L = sim.defense?.lift;
    if (!L || m.alive || m.arriving > 0 || L.queued[this.slots[s]] !== 1) return false;
    // C78 "respawn only between waves": the wreck stays until the break (the host queues it only then; the client's
    // mirror would otherwise hide it after the plain delay) - the same on both
    if (respawnWaitsForBreak(sim, this.slots[s])) return false;
    const fell = this.deathTime[s];
    if (fell === 0 && !(m.stats.deaths > 0)) return true;
    const r = sim.world.defense?.respawn;
    const delay = r ? Math.min(r.base + r.perDeath * Math.max(0, (m.stats.deaths ?? 1) - 1), r.max) : 0;
    return fell >= delay;
  }

  /**
   * dt = frame seconds, alpha = interpolation between the previous and the current tick. [C103] cullCamera (optional):
   * the camera of the off-screen test instead of setCamera's (ArenaView: the lens overscan camera, LensPass.cullCamera,
   * so mechs at the curved screen's edge animate every frame); null = setCamera's camera.
   */
  update(dt, alpha, cullCamera = null) {
    const c = this.cfg;
    const sim = this.sim;
    const mesh = this.mesh;
    const perMech = this.boxes.length;
    const swingMax = c.legSwingDeg * DEG_TO_RAD;
    const frozen = sim.phase !== PHASE.PLAYING;   // [C21] ArenaView passes alpha 1 then (no tick to interpolate to)
    // [C86] the enemy cloak shimmer (one shared material: one opacity per frame)
    const V = ACTIVE_VIEW;
    this.cloakTime += dt;
    this.cloakEnemy.opacity = lerp(V.shimmerMin, V.shimmerMax, 0.5 + 0.5 * Math.sin(this.cloakTime * V.shimmerHz * 2 * Math.PI));
    // [C18] lowest graphics: cosmetics of far mechs are hidden (distance from the own mech; no own mech = all shown)
    const own = sim.mechs[sim.playerIndex];
    const hideFar = !!own && this.cosmeticLibrary !== null && effectScale() < COSMETICS_VIEW.hideFarBelowEffectScale;
    if (this.camera) {   // [C57] off-screen test of the animation (camera matrices of the last render are close enough)
      const fc = cullCamera ?? this.camera;   // [C103] the lens overscan view while the curve is drawn
      _projView.multiplyMatrices(fc.projectionMatrix, fc.matrixWorldInverse);
      _frustum.setFromProjectionMatrix(_projView);
    }
    for (let s = 0; s < this.slots.length; s++) {
      const m = sim.mechs[this.slots[s]];
      const legYaw = lerpAngle(m.prevLegYaw, m.legYaw, alpha);
      const twist = lerpAngle(m.prevTwist, m.twist, alpha);
      // [C109] knocked down: the body lies back by `lie`, the arms aim at the sim pitch relative to it
      const down = this.downOf(s, m, frozen ? 0 : dt);   // 0 until the animation data is read (pinTilt set)
      const lie = down > 0 ? this.pinTilt * down : 0;
      // [C109 QA] ... about its cockpit, not its feet: the model slides forward (under the monster) by the cockpit's
      // back travel x pin.external.pivotShare, so the cockpit stays where the own camera / the hold distance put it
      const shift = lie > 0 ? this.pinShift * Math.sin(lie) : 0;
      const x = lerp(m.prevX, m.x, alpha) - Math.sin(legYaw) * shift;
      const z = lerp(m.prevZ, m.z, alpha) - Math.cos(legYaw) * shift;
      const pitch = lerp(m.prevPitch, m.pitch, alpha) - lie;
      let swing = 0;
      let fall = 0;
      // [C67] team deathmatch: not drawn before its first ride of the round (it waits below ground); while riding it rises
      // from below ground to the floor (the platform of C68 BunkerView goes with it)
      if (!mechShown(sim, this.slots[s])) { this.hideSlot(s); continue; }
      if (this.fog && !this.fog.mechShown(this.slots[s])) { this.hideSlot(s); continue; }   // [C142] Steelfront fog of war
      if (this.liftWaiting(s, m)) { this.hideSlot(s); continue; }   // [C76] Defense: waits below for a bay
      if (m.def !== this.slotDef[s]) this.changeLoadout(s, m);   // [C67] a respawn in another loadout: its model
      const riding = m.arriving > 0;
      // [C68] + the ground under the mech (sunken bunker floor / ramp, barriers.js groundAt; 0 elsewhere) and the ride
      // starts BUNKER_VIEW.shaftDepth under the floor (the shaft model of BunkerView)
      // [C86] + the height over the ground (a jump, a roof; activeAbilities.js mech.alt)
      const liftY = groundAt(sim.world.arena, x, z) + lerp(m.prevAlt, m.alt, alpha)
        - this.pinSink * down   // [C109] lying: sunk by sinkM x the blend
        + (riding && !this.liftStopped ? -BUNKER_VIEW.shaftDepth * clamp(m.arriving / this.liftSeconds, 0, 1) : 0);
      // [C86] a jump / charge / fall moves the mech, not its legs: no steps
      const airborne = m.actMove !== ACT_MOVE.NONE || m.vy !== 0;
      if (riding) {
        this.deathTime[s] = 0;
      } else if (m.alive) {
        this.deathTime[s] = 0;
        // walking and side-stepping both swing the legs; [C21] round over (the sim stands still, speeds frozen): no
        // walking in place
        const speed = frozen || airborne ? 0 : Math.hypot(m.speed, m.strafeSpeed);
        this.phase[s] += (speed * dt * Math.PI) / c.stepLength;
        swing = Math.sin(this.phase[s]) * swingMax * clamp(speed / c.swingSpeedRef, 0, 1);
      } else {
        this.deathTime[s] += dt;
        // [C84] hover legs: hover_death drops the mech (no tip-over / sink of the whole model on top of it)
        if (!this.isHoverSlot(s)) {
          const t = clamp(this.deathTime[s] / c.fallSeconds, 0, 1);
          fall = t * t * (3 - 2 * t);   // smoothstep
        }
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
        const moveSpeed = frozen || !m.alive || airborne ? 0 : (m.speed < 0 ? -1 : 1) * Math.hypot(m.speed, m.strafeSpeed);
        model.root.visible = true;   // [C67] shown again after hideSlot
        this.poseModel(model, s, m, x, z, legYaw, twist, pitch, swing, fall, dt, alpha, moveSpeed, liftY, lie);
        this.applyCloak(s, model, this.cloakDrawOf(m));   // [C86] after poseModel (it may have set damage materials)
        continue;
      }
      if (this.cloakDrawOf(m) === CLOAK_DRAW.ENEMY) { this.hideSlot(s); continue; }   // [C86] box mode: a hidden enemy is not drawn

      const root = _frames[FRAME.ROOT];
      root.makeRotationY(legYaw);
      if (fall > 0) root.multiply(_tmp.makeRotationX(c.fallTiltDeg * DEG_TO_RAD * fall));
      if (lie > 0) root.multiply(_tmp.makeRotationX(lie));   // [C109] lying back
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

  /**
   * [C95 QA] Once every slot's model type has loaded: creates the models of the slots not drawn yet (campaign groups
   * waiting offstage for a trigger, team deathmatch mechs before their ride) and compiles their shaders, shown for the
   * compile only - a later spawn does not stall the frame (QA: 3 FPS at Z1's first ambush). ArenaView.draw calls it every
   * frame until done (cheap check, no allocation).
   */
  compileHidden(renderer, camera) {
    if (this.hiddenCompiled || !this.library) return;
    for (let s = 0; s < this.slots.length; s++) {
      const k = this.modelKeys[s];
      if (k && !this.models[s] && !this.library.hasMech(k)) return;   // still loading
    }
    this.hiddenCompiled = true;
    const fresh = [];   // once
    for (let s = 0; s < this.slots.length; s++) {
      if (this.models[s] || !this.modelKeys[s]) continue;
      const model = this.modelFor(s);
      if (model) { model.root.visible = true; fresh.push(model); }
    }
    if (fresh.length === 0) return;
    try { renderer.compile(this.scene, camera); } catch (err) { console.warn('[MechsView] compile:', err); } finally {
      for (const model of fresh) model.root.visible = false;   // update() shows the ones drawn
    }
  }

  dispose() {
    this.paintDisposed = true;   // [C136] a palette arriving later paints nothing
    for (let s = 0; s < this.slots.length; s++) this.restoreCloak(s);   // [C86] the models' own materials back first
    this.cloakAlly.dispose();
    this.cloakEnemy.dispose();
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
