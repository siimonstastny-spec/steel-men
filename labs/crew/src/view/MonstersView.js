// STEEL MEN: Crew - the monsters of the Defense mode (block C25), drawn from the simulation's pool (sim.monsters, read
// only, interpolated between ticks). Shapes come from src/view/assets/monsterShapes.js (family = type view.family);
// sizes always from the data (type height / radius, tier size).
//
// Batching: every piece of every family is an instance of one of a few InstancedMeshes keyed by geometry and lighting
// (box / ball / cone / cyl x lit / glow) - about 8 draw calls for all monsters, plus blob shadows (1) and the boss'
// ground warnings (2 per area-attack type). Each frame the batches are refilled compactly (mesh.count = pieces drawn).
//
// Per monster and frame: bones (pivot + rotation) from the state - walk cycle by its speed, the wind-up pose (limbs up,
// body rearing, claws / glow parts flaring to the warn colour, pulsing: the strike is readable), the strike, the
// recovery, death (falls forward, sinks, darkens, shrinks; particles via EffectsView), spawn (grows out of the portal),
// hit flash (monster.hitTick). Far monsters drop their detail pieces (graphics LOD), monsters off screen are skipped.
// No allocation per frame: scratch matrices / colours of the module, typed arrays per pool slot.
//
// [C80] Model families (monsterShapes.js `model`, GLB from MonsterModels.js): once loaded, every monster of such a
// family is ONE instance of the family's LOD mesh (one draw call per LOD for all of them). The rigid pieces are posed
// in the vertex shader: bone matrices per pool slot in a float data texture (row = slot, 4 texels per bone of
// MONSTER_BONES), per instance the skin colour, death darkening, slot, tier, wind-up warn and hit flash (attributes
// monA / monB); roles and tier colours / growth levels as uniforms - the same colouring rules as the pieces.
// Until the model is loaded (or without it) the procedural shape is drawn.
//
// [C119] Clean Defense models may carry (MonsterModels.js): two bones per vertex (monSkin: the shader blends the two
// bone matrices at the joints; off = rigid pieces, DEFENSE_VIEW.models.smoothJoints per effect density) and fixed part
// colours from the reference image with a tier tint mask (monPaintC / monPaintK: the tier colour only on the mask, at
// most half the model, DEFENSE_VIEW.maskShare; eyes / growths / glow keep the role colours). Shader variants by
// defines MON_SKIN2 / MON_PAINT - models without the attributes (Monster Hunter) compile exactly the old shader.
// Gait 'animal' (monsterShapes.js anim.animal, legs = chains leg -> shin -> paw): animalPose() below; anim.human
// (bipeds): torso twist and steps matched to the leg swing. docs/notes/c119-animal-motion.md.

import * as THREE from 'three';
import { clamp, lerp, lerpAngle, DEG_TO_RAD } from '../sim/math.js';
import { MONSTER_STATE, pinJitter } from '../sim/monsters.js';
import { HUNT_ATTACK } from '../sim/defenseWorld.js';   // [C107] which Monster Hunter attack (leap / bite poses)
import { EV, EV_FLAG } from '../sim/events.js';
import { weakSpotCenter } from '../sim/raycast.js';   // [C61] debug balls of the weak spots (same centre as the hit test)
import { DEFENSE_VIEW, GRAPHICS } from '../config.js';
import { getRenderSettings } from '../core/Graphics.js';
import { MONSTER_SHAPES, MONSTER_SHAPE_FALLBACK, MONSTER_BONES, MONSTER_ROLES } from './assets/monsterShapes.js';
import { MonsterModels } from './assets/MonsterModels.js';   // [C80]
import { HunterSigView } from './HunterSigView.js';           // [C112] signature moves (stand-ins until C111's clips)
import { HunterRangedView } from './HunterRangedView.js';     // [C113] ranged signatures (stand-ins until C111's clips)

const TAU = Math.PI * 2;
const GLOW_ROLES = new Set(['glow', 'claw']);
const ROLE = Object.freeze(Object.fromEntries(MONSTER_ROLES.map((r, i) => [r, i])));   // skin 0, dark 1, bone 2, glow 3, claw 4
const BONE_INDEX = Object.fromEntries(MONSTER_BONES.map((b, i) => [b, i]));
const BONES = MONSTER_BONES.length;
const ROOT = -1;
const SPEED_SMOOTH_PER_SEC = 8;   // walk cycle speed follows the measured speed (no stutter between ticks)
const TREMBLE_HZ = 13;            // wind-up tremble of the limbs ...
const TREMBLE_DEG = 2.5;          // ... at the end of the wind-up
const IDLE_SWAY_HZ = 0.35;        // standing monsters sway a little (not frozen statues)
const IDLE_SWAY_DEG = 1.5;
const SLOT_PHASE = 0.618;         // walk phase offset per pool slot (neighbours do not step in sync)

// scratch
const _m = new THREE.Matrix4();
const _t = new THREE.Matrix4();
const _s = new THREE.Matrix4();
const _root = new THREE.Matrix4();
const _frames = Array.from({ length: BONES }, () => new THREE.Matrix4());
const _e = new THREE.Euler();
const _c = new THREE.Color();
const _v = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _sc = new THREE.Vector3();
const _frustum = new THREE.Frustum();
const _pm = new THREE.Matrix4();
const _sphere = new THREE.Sphere();
const _poseX = new Float32Array(BONES);
const _poseZ = new Float32Array(BONES);
const _poseY = new Float32Array(BONES);   // body bob (unit heights)
const _poseR = new Float32Array(BONES);   // [C119] yaw about the bone's Y (spine flex, head / tail turn; rad)
const _ws = { x: 0, y: 0, z: 0, r: 0 };   // [C61] weak spot centre / radius (weakSpotCenter)
const _hp = { lift: 0, tilt: 0, fwd: 0 };  // [C107] huntPose result
const _jit = { yaw: 0, pitch: 0 };         // [C109] pinJitter result (head nod of a holding monster)

const smooth = (k) => k * k * (3 - 2 * k);
/** [C119] value of a [walk, trot, gallop] triple at trot share g1 and gallop share g2 */
const mix3 = (v, g1, g2) => lerp(lerp(v[0], v[1], g1), v[2], g2);
const easeOut = (k) => 1 - (1 - k) * (1 - k);
/** Pose value of a bone in a shape anim pose: number = X deg, [x, z] = X and Z deg; missing = 0 */
const poseXOf = (v) => (Array.isArray(v) ? v[0] : (v ?? 0)) * DEG_TO_RAD;
const poseZOf = (v) => (Array.isArray(v) ? (v[1] ?? 0) : 0) * DEG_TO_RAD;

/** Geometry of a shape piece (unit size 1; the cone points up +Y) */
function makeGeometry(kind, cfg, ballDetail) {
  switch (kind) {
    case 'box': return new THREE.BoxGeometry(1, 1, 1);
    case 'ball': return new THREE.IcosahedronGeometry(0.5, ballDetail);
    case 'cone': return new THREE.ConeGeometry(0.5, 1, cfg.geometry.coneSegments);
    case 'cyl': return new THREE.CylinderGeometry(0.5, 0.5, 1, cfg.geometry.cylSegments);
    default: return null;
  }
}

// [C80] model shader (MeshLambertMaterial + onBeforeCompile): bone matrix from the data texture, colour by role.
// texture2D with texel centres (not texelFetch) so it also compiles on WebGL1 (needs float textures there).
const MODEL_VERTEX_PARS = /* glsl */`
attribute vec3 monInfo;   // bone index, role index, growth tier (0 = always)
attribute vec4 monA;      // instance: skin rgb, death darkening share
attribute vec4 monB;      // instance: pool slot, tier index, wind-up warn share, hit flash share
uniform highp sampler2D monBones;
uniform vec2 monBonesSize;
uniform vec3 monTierBone[MON_TIERS];
uniform vec3 monTierGlow[MON_TIERS];
uniform float monTierGrowth[MON_TIERS];
uniform float monDark;
uniform float monClaw;
uniform vec3 monWarn;
uniform vec3 monFlash;
uniform vec3 monDie;
varying vec3 vMonColor;
varying float vMonGlow;
vec4 monTexel(float col, float row) { return texture2D(monBones, (vec2(col, row) + 0.5) / monBonesSize); }
mat4 monBoneMatrix() {
  float c = floor(monInfo.x + 0.5) * 4.0;
  float r = floor(monB.x + 0.5);
  return mat4(monTexel(c, r), monTexel(c + 1.0, r), monTexel(c + 2.0, r), monTexel(c + 3.0, r));
}
#ifdef MON_SKIN2
attribute vec2 monSkin;   // [C119] second bone index, its weight (two-bone blend at the joints)
uniform float monSkinOn;  // 1 = blend (graphics: DEFENSE_VIEW.models.smoothJoints), 0 = rigid pieces as before
mat4 monBoneMatrix2() {
  float c = floor(monSkin.x + 0.5) * 4.0;
  float r = floor(monB.x + 0.5);
  return mat4(monTexel(c, r), monTexel(c + 1.0, r), monTexel(c + 2.0, r), monTexel(c + 3.0, r));
}
#endif
#ifdef MON_PAINT
attribute vec3 monPaintC; // [C119] fixed colour of the part (linear), from the reference image
attribute vec2 monPaintK; // tier tint mask (-1 = role colour as before), baked shade
uniform vec4 monTierTint[MON_TIERS];   // tier tint colour, its share on the mask (DEFENSE_VIEW.maskShare)
uniform float monGlowIdle;              // [C119 QA] painted glow (image colour) x this, like the tier glow
#endif
`;
const MODEL_BEGIN_NORMAL = /* glsl */`
mat4 monM = monBoneMatrix();
#ifdef MON_SKIN2
if (monSkinOn > 0.5 && monSkin.y > 0.0) monM = monM * (1.0 - monSkin.y) + monBoneMatrix2() * monSkin.y;
#endif
vec3 objectNormal = mat3(monM) * normal;
`;
const MODEL_BEGIN_VERTEX = /* glsl */`
vec3 transformed = (monM * vec4(position, 1.0)).xyz;
int monTier = int(monB.y + 0.5);
if (monInfo.z > monTierGrowth[monTier] + 0.5) transformed = vec3(0.0);   // growth of a higher tier: collapsed
int monRole = int(monInfo.y + 0.5);
vec3 monC = monA.rgb;
vMonGlow = 0.0;
if (monRole == 1) monC *= monDark;
else if (monRole == 2) monC = monTierBone[monTier];
else if (monRole == 3) { monC = monTierGlow[monTier]; vMonGlow = 1.0; }
else if (monRole == 4) { monC = monTierBone[monTier] * monClaw; vMonGlow = 1.0; }
#ifdef MON_PAINT
if (monPaintK.x >= 0.0) {   // [C119] fixed part colour, the tier tint only on the mask, baked shade
  vec4 monTT = monTierTint[monTier];
  if (monRole == 3) monC = mix(monPaintC * monGlowIdle, monC, monTT.a * monPaintK.x);   // painted glow: image colour at
  else {                                                                                 // t1, shifted to the tier glow
    monC = mix(monPaintC, monTT.rgb, monTT.a * monPaintK.x) * monPaintK.y;
    if (monRole == 4) monC *= monClaw;
  }
}
#endif
monC = vMonGlow > 0.5 ? mix(monC, monWarn, monB.z) : mix(monC, monFlash, monB.w);
vMonColor = mix(monC, monDie, monA.w);
`;
const MODEL_FRAGMENT_PARS = /* glsl */`
varying vec3 vMonColor;
varying float vMonGlow;
`;

/** Defense graphics tier in effect (GRAPHICS.defense by the effect density setting) */
export function defenseGraphics() {
  const d = GRAPHICS.defense;
  return d[getRenderSettings().effectDensity] ?? d.full;
}

export class MonstersView {
  /**
   * @param {THREE.Scene} scene
   * @param {object} sim   ArenaSim with sim.monsters / sim.world.defense (or a stand-in with the same fields: dev page)
   * @param {{ cfg?: object, effects?: object, rng?: object }} [opts]  cfg = DEFENSE_VIEW, effects = EffectsView (death /
   *   hit particles; null = none), rng = the view's PRNG (sim/Rng.js; never the simulation's)
   */
  constructor(scene, sim, { cfg = DEFENSE_VIEW, effects = null, rng = null } = {}) {
    this.scene = scene;
    this.sim = sim;
    this.cfg = cfg;
    this.effects = effects;
    this.rng = rng;
    const def = sim.world.defense;
    this.def = def;
    const capacity = sim.monsters.list.length;
    this.capacity = capacity;
    const ballDetail = defenseGraphics().ballDetail;

    // batches: geometry x lit / glow, created on first use by a family
    this.geometries = {};
    this.litMat = new THREE.MeshLambertMaterial({ color: 0xffffff });
    this.glowMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    this.batches = [];            // { key, geo, glow, mesh, cap, n }
    this.batchByKey = new Map();
    this.families = new Map();    // family name -> compiled family
    const famCount = new Map();   // compiled family -> per batch piece count (capacity planning)
    this.typeFam = def.types.map((t) => {
      const name = MONSTER_SHAPES[t.view?.family] ? t.view.family : MONSTER_SHAPE_FALLBACK;
      let fam = this.families.get(name);
      if (!fam) { fam = this.compileFamily(MONSTER_SHAPES[name], ballDetail); this.families.set(name, fam); famCount.set(fam, fam.batchCount); }
      return fam;
    });
    // per batch: the most pieces any used family puts into it x the pool
    const maxPer = new Int32Array(this.batches.length);
    for (const counts of famCount.values()) for (let b = 0; b < counts.length; b++) maxPer[b] = Math.max(maxPer[b], counts[b]);
    for (let b = 0; b < this.batches.length; b++) {
      const bt = this.batches[b];
      bt.cap = Math.max(1, maxPer[b] * capacity);
      bt.mesh = new THREE.InstancedMesh(bt.geo, bt.glow ? this.glowMat : this.litMat, bt.cap);
      bt.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      for (let i = 0; i < bt.cap; i++) bt.mesh.setColorAt(i, _c.setRGB(1, 1, 1));   // creates instanceColor before the first draw
      bt.mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
      bt.mesh.frustumCulled = false;
      bt.mesh.count = 0;
      scene.add(bt.mesh);
    }

    // colours per type x tier and role; width stretch and effect scale per type
    this.flashColor = new THREE.Color(cfg.flashColor);
    this.warnColor = new THREE.Color(cfg.warnColor);
    this.dieColor = new THREE.Color(cfg.dieDarkColor);
    this.tierCfg = def.tiers.map((tr) => cfg.tiers[tr.view] ?? cfg.tiers[cfg.tierFallback]);
    this.palette = def.types.map((t) => this.tierCfg.map((tc) => {
      const skin = new THREE.Color(t.view?.color ?? 0x888888).lerp(_c.setHex(tc.tint), tc.tintShare);
      const dark = skin.clone().multiplyScalar(cfg.darkShare);
      const bone = new THREE.Color(tc.bone);
      const glow = new THREE.Color(tc.glow).multiplyScalar(cfg.glowIdle);
      const claw = bone.clone().multiplyScalar(cfg.clawIdle);
      return [skin, dark, bone, glow, claw];   // index = ROLE
    }));
    this.ichorColor = def.types.map((t) => new THREE.Color(t.view?.color ?? 0x888888).multiplyScalar(cfg.ichorDarkShare));
    this.width = def.types.map((t, i) => {
      const h = Math.max(1e-3, t.height);
      return clamp(t.radius / h / this.typeFam[i].footprint, cfg.widthMin, cfg.widthMax);
    });
    this.fxScale = def.types.map((t) => Math.max(0.5, t.view?.scale ?? 1));   // death particle count
    // death particle size / throw from the real height (C31: view.scale is relative to the thrall, whose size changed)
    // [C115 review] only a fallback now: the effects take the monster's real height (fxSizeOf; Monster Hunter by the wave)
    this.fxSize = def.types.map((t) => Math.max(0.5, t.height / cfg.fxRefHeight));

    // [C80] model families: the GLBs load in the background; until then (or without them) the procedural shape is drawn
    this.models = new MonsterModels();
    this.modelFams = [];                                   // compiled model families (with their LOD meshes)
    this.typeModel = def.types.map(() => null);            // per type: its compiled model family once loaded
    this.widthModel = new Float32Array(def.types.length);  // per type: sideways stretch of the model
    this.disposed = false;
    const wanted = new Map();                              // family name -> type indices
    def.types.forEach((t, i) => {
      const name = MONSTER_SHAPES[t.view?.family] ? t.view.family : MONSTER_SHAPE_FALLBACK;
      if (!MONSTER_SHAPES[name].model) return;
      if (!wanted.has(name)) wanted.set(name, []);
      wanted.get(name).push(i);
    });
    for (const [name, typeIdx] of wanted) {
      const shape = MONSTER_SHAPES[name];
      this.models.load(shape.model.file).then((model) => {
        if (!model || this.disposed) return;
        const mf = this.compileModelFamily(shape, model);
        if (!mf) return;
        this.modelFams.push(mf);
        for (const i of typeIdx) {
          const t = def.types[i];
          this.widthModel[i] = clamp(t.radius / Math.max(1e-3, t.height) / mf.footprint, cfg.widthMin, cfg.widthMax);
          this.typeModel[i] = mf;
        }
      }).catch((err) => console.warn(`[MonstersView] ${shape.model.file}: ${err?.message ?? err} - procedural shape stays`));
    }

    // blob shadows
    const bc = cfg.blob;
    this.blobGeo = new THREE.CircleGeometry(1, bc.segments).rotateX(-Math.PI / 2);
    this.blobMat = new THREE.MeshBasicMaterial({ color: bc.color, transparent: true, opacity: bc.opacity, depthWrite: false });
    this.blobs = new THREE.InstancedMesh(this.blobGeo, this.blobMat, capacity);
    this.blobs.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.blobs.frustumCulled = false;
    this.blobs.count = 0;
    this.blobs.renderOrder = -1;
    scene.add(this.blobs);

    // ground warnings of area strikes (boss): per area type a sector (fills during the wind-up) and its edge
    const wc = cfg.warn;
    this.warnFillMat = new THREE.MeshBasicMaterial({ color: wc.color, transparent: true, opacity: wc.fillOpacity, depthWrite: false });
    this.warnEdgeMat = new THREE.MeshBasicMaterial({ color: wc.color, transparent: true, opacity: wc.edgeOpacity, depthWrite: false });
    this.warnByType = def.types.map((t) => {
      const a = t.attack;
      if (!a || !a.area || !(a.range > 0)) return null;
      const reach = t.radius + a.range;
      const half = Math.min(Math.PI, a.halfArc ?? Math.PI);
      const start = Math.PI / 2 - half;   // CircleGeometry angle 90 deg = -Z after rotateX(-90 deg) = the front
      const fillGeo = new THREE.CircleGeometry(1, wc.segments, start, half * 2).rotateX(-Math.PI / 2);
      const inner = clamp(1 - wc.edgeWidth / reach, 0, 0.99);
      const edgeGeo = new THREE.RingGeometry(inner, 1, wc.segments, 1, start, half * 2).rotateX(-Math.PI / 2);
      const fill = new THREE.InstancedMesh(fillGeo, this.warnFillMat, wc.max);
      const edge = new THREE.InstancedMesh(edgeGeo, this.warnEdgeMat, wc.max);
      for (const mesh of [fill, edge]) {
        mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        mesh.frustumCulled = false;
        mesh.count = 0;
        mesh.renderOrder = -1;
        scene.add(mesh);
      }
      return { fill, edge, fillGeo, edgeGeo, n: 0 };
    });

    // [C107] Monster Hunter look of the attacks (rules.defense.hunter.view; null in a stand-in without it)
    this.hv = sim.rules?.defense?.hunter?.view ?? null;
    this.hunter = def.hunter ?? null;   // emergeSeconds / emergeDepth (null = Defense)
    this.pin = def.pin ?? null;         // [C109] knock-down rules (head jitter; null = no pin section / Defense)
    this.splashColor = new THREE.Color(this.hv?.splashColor ?? 0xffffff);
    // [C112] signature moves' stand-ins / effects (a type with signature data; null otherwise - nothing changes)
    this.sigView = this.hv?.sig && def.types.some((t) => !!t.sig) ? new HunterSigView(scene, sim, effects, rng) : null;
    // [C113] ranged signatures' effects (a type with rangedSignature data; null otherwise - nothing changes)
    this.rangedView = this.hv?.ranged && sim.monsters?.fx && def.types.some((t) => !!t.rsig)
      ? new HunterRangedView(scene, sim, effects) : null;

    // per pool slot animation state
    this.animId = new Int32Array(capacity);
    this.phase = new Float32Array(capacity);
    this.speedSm = new Float32Array(capacity);
    this.lastX = new Float32Array(capacity);   // drawn position of the last frame: the walk speed is measured from it
    this.lastZ = new Float32Array(capacity);   // (works the same on a network client, whose mirror keeps prevX = x)
    this.time = 0;
    this.drawn = 0;   // monsters drawn last frame (debug / dev page)
  }

  /** Bones in parent-first order, pieces with their batch and local matrix (unit space relative to their bone) */
  compileFamily(shape, ballDetail) {
    const cfg = this.cfg;
    const bones = [];
    const boneIdx = new Int8Array(BONES).fill(-1);
    for (const name of Object.keys(shape.bones)) {
      const b = shape.bones[name];
      const bi = BONE_INDEX[name];
      if (bi === undefined) continue;
      const parent = b.parent === 'root' || !b.parent ? ROOT : BONE_INDEX[b.parent];
      const pAt = parent === ROOT ? [0, 0, 0] : shape.bones[b.parent].at;
      bones.push({ index: bi, parent, rel: [b.at[0] - pAt[0], b.at[1] - pAt[1], b.at[2] - pAt[2]], at: b.at });
      boneIdx[bi] = bones.length - 1;
    }
    const a = shape.anim;
    const windX = new Float32Array(BONES), windZ = new Float32Array(BONES);
    const attX = new Float32Array(BONES), attZ = new Float32Array(BONES);
    for (const name of MONSTER_BONES) {
      const i = BONE_INDEX[name];
      windX[i] = poseXOf(a.windup?.[name]); windZ[i] = poseZOf(a.windup?.[name]);
      attX[i] = poseXOf(a.attack?.[name]); attZ[i] = poseZOf(a.attack?.[name]);
    }
    // [C111] Monster Hunter: pose in a leap (anim.leap, null = none: Defense families stay as they were)
    let leapX = null, leapZ = null;
    if (a.leap) {
      leapX = new Float32Array(BONES); leapZ = new Float32Array(BONES);
      for (const name of MONSTER_BONES) {
        const i = BONE_INDEX[name];
        leapX[i] = poseXOf(a.leap[name]); leapZ[i] = poseZOf(a.leap[name]);
      }
    }
    const parts = [];
    const batchCount = [];
    for (const p of shape.parts) {
      const bi = BONE_INDEX[p.b];
      if (bi === undefined || boneIdx[bi] < 0) continue;
      const glow = GLOW_ROLES.has(p.m);
      const key = `${p.g}:${glow ? 'glow' : 'lit'}`;
      let batch = this.batchByKey.get(key);
      if (batch === undefined) {
        let geo = this.geometries[p.g];
        if (!geo) { geo = makeGeometry(p.g, cfg, ballDetail); if (!geo) continue; this.geometries[p.g] = geo; }
        batch = this.batches.length;
        this.batches.push({ key, geo, glow, mesh: null, cap: 0, n: 0 });
        this.batchByKey.set(key, batch);
      }
      while (batchCount.length <= batch) batchCount.push(0);
      batchCount[batch]++;
      const at = shape.bones[p.b].at;
      const r = p.r ?? [0, 0, 0];
      _e.set(r[0] * DEG_TO_RAD, r[1] * DEG_TO_RAD, r[2] * DEG_TO_RAD);
      const local = new THREE.Matrix4().compose(
        _v.set(p.p[0] - at[0], p.p[1] - at[1], p.p[2] - at[2]), _q.setFromEuler(_e), _sc.set(p.s[0], p.s[1], p.s[2]));
      const flags = p.f ?? '';
      parts.push({
        bone: bi, batch, local, role: ROLE[p.m] ?? ROLE.skin, glow, tier: p.t ?? 0,
        detail: flags.includes('d') || (p.t ?? 0) > 0, grow: flags.includes('g'),
        color: p.c != null ? new THREE.Color(p.c).multiplyScalar(cfg.glowIdle) : null,
      });
    }
    // [C119] gait 'animal' without leg chains (procedural fallback) moves like 'quad'; anim.human (bipeds): torso twist
    // and a step length that follows the leg swing (hipY = leg pivot height, unit)
    const hu = a.human ?? null;
    const legAt = shape.bones.legL?.at ?? shape.bones.legR?.at;
    return {
      footprint: shape.footprint, quad: shape.gait === 'quad' || shape.gait === 'animal', bones, parts, batchCount,
      animal: null,   // [C119] leg chains of a model family (compileModelFamily)
      human: hu ? { twist: (hu.twist ?? 0) * DEG_TO_RAD, headYaw: hu.headYaw ?? 0, matchStride: !!hu.matchStride,
        hipY: legAt ? legAt[1] : 0 } : null,
      anim: a, windX, windZ, attX, attZ,
      legSwing: a.legSwing * DEG_TO_RAD, armSwing: a.armSwing * DEG_TO_RAD, sway: a.sway * DEG_TO_RAD,
      lean: a.lean * DEG_TO_RAD, tailSway: (a.tailSway ?? 0) * DEG_TO_RAD,
      leapX, leapZ,
      // [C111] wing beat (anim.flap { deg, hz }: z roll of armL / armR, opposite; 0 = none)
      flapDeg: (a.flap?.deg ?? 0) * DEG_TO_RAD, flapHz: a.flap?.hz ?? 0,
    };
  }

  /**
   * [C80] A model family: bones (pivots + parents) from the GLB in parent-first order, anim / gait from the shape
   * (+ shape.model.anim), no procedural parts; one InstancedMesh per LOD sharing one material and one bone texture.
   * @returns compiled family (as compileFamily) + .model { tex, data, mat, lods: [{ mesh, a, b, n }] }, or null
   */
  compileModelFamily(shape, model) {
    const bonesDef = {};
    let left = Object.keys(model.bones);
    while (left.length) {
      const next = left.filter((n) => { const p = model.bones[n].parent; return p === 'root' || p in bonesDef; });
      if (!next.length) { console.warn(`[MonstersView] ${model.file}: bone parents ${left.join(', ')} unresolved`); return null; }
      for (const n of next) bonesDef[n] = model.bones[n];
      left = left.filter((n) => !(n in bonesDef));
    }
    const anim = { ...shape.anim, ...(shape.model.anim ?? {}) };
    const fam = this.compileFamily({ footprint: shape.model.footprint, gait: shape.gait, bones: bonesDef, anim, parts: [] }, 0);
    for (const bn of fam.bones) bn.inv = new THREE.Matrix4().makeTranslation(-bn.at[0], -bn.at[1], -bn.at[2]);
    if (shape.gait === 'animal' && anim.animal) fam.animal = this.compileAnimal(anim.animal, bonesDef);   // [C119]
    const cap = this.capacity;
    const texW = BONES * 4;   // 4 texels (matrix columns) per bone of MONSTER_BONES, one row per pool slot
    const data = new Float32Array(texW * cap * 4);
    const tex = new THREE.DataTexture(data, texW, cap, THREE.RGBAFormat, THREE.FloatType);
    tex.minFilter = THREE.NearestFilter;
    tex.magFilter = THREE.NearestFilter;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    const mat = this.makeModelMaterial(tex, texW, cap, model);
    const lods = model.lods.map((geo) => {
      const a = new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4);
      const b = new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4);
      a.setUsage(THREE.DynamicDrawUsage);
      b.setUsage(THREE.DynamicDrawUsage);
      geo.setAttribute('monA', a);
      geo.setAttribute('monB', b);
      const mesh = new THREE.InstancedMesh(geo, mat, cap);   // instance matrices stay identity (pose in the shader)
      mesh.frustumCulled = false;
      mesh.count = 0;
      // in the scene right away with count 0: three 0.160 builds the program in setProgram() before it looks at the
      // instance count, so the shader compiles on the next frame after loading (before a model monster is drawn),
      // not in the middle of a wave. The program is shared by every model family (customProgramCacheKey).
      this.scene.add(mesh);
      return { mesh, a, b, n: 0 };
    });
    fam.model = { tex, data, mat, lods };
    return fam;
  }

  /**
   * [C119] Gait 'animal' of a model family: per leg with a chain leg -> shin -> paw in the model, the rest geometry in
   * the side plane (y, z of the unit space; x stays): lengths hip -> knee -> paw pivot, rest angles, the knee's bend
   * side, the toe point on the ground (paw pivot - anim.animal.toe ahead) and the paw vector to it. Angles a: the
   * direction (-cos a, -sin a) in (y, z) - 0 = straight down, + = forward, the same sense as a pose rotation about X.
   * @returns { cfg, legs: [...], sac } or null (no chain in the model: moves like 'quad')
   */
  compileAnimal(an, bonesDef) {
    const B = BONE_INDEX;
    const ang = (dy, dz) => Math.atan2(-dz, -dy);
    const legs = [];
    for (const [leg, shin, paw, fore] of [['legL', 'shinL', 'pawL', true], ['legR', 'shinR', 'pawR', true],
      ['legBL', 'shinBL', 'pawBL', false], ['legBR', 'shinBR', 'pawBR', false]]) {
      const P = bonesDef[leg]?.at, K = bonesDef[shin]?.at, W = bonesDef[paw]?.at;
      if (!P || !K || !W || bonesDef[shin].parent !== leg || bonesDef[paw].parent !== shin) continue;
      const L1 = Math.hypot(K[1] - P[1], K[2] - P[2]);
      const L2 = Math.hypot(W[1] - K[1], W[2] - K[2]);
      if (L1 < 1e-4 || L2 < 1e-4) { console.warn(`[MonstersView] ${leg}: degenerate leg chain - 'quad' gait`); continue; }
      const a1r = ang(K[1] - P[1], K[2] - P[2]);
      const a2r = ang(W[1] - K[1], W[2] - K[2]);
      const phr = ang(W[1] - P[1], W[2] - P[2]);
      const toe = an.toe?.[fore ? 0 : 1] ?? 0;
      const fz = W[2] - toe;   // toe point on the ground (y 0)
      legs.push({
        leg: B[leg], shin: B[shin], paw: B[paw], name: leg, fore,
        py: P[1], pz: P[2], L1, L2, a1r, a2r, bend: a1r - phr >= 0 ? 1 : -1,
        fz, oy: -W[1], oz: fz - W[2],   // paw vector: paw pivot -> toe point
        fold: (an.fold?.[fore ? 0 : 1] ?? 0) * DEG_TO_RAD,
        off: this.cfg.animalGait.offsets[leg],
      });
    }
    if (legs.length < 4) return null;
    const ar3 = (v, d) => (Array.isArray(v) ? [v[0] ?? d, v[1] ?? v[0] ?? d, v[2] ?? v[1] ?? v[0] ?? d] : [v ?? d, v ?? d, v ?? d]);
    return {
      legs,
      stride: ar3(an.stride, 0.5), duty: ar3(an.duty, 0.65), lift: ar3(an.lift, 0.05),
      gaitAt: Array.isArray(an.gaitAt) ? an.gaitAt : null,
      bob: an.bob ?? 0, roll: (an.roll ?? 0) * DEG_TO_RAD, yaw: (an.yaw ?? 0) * DEG_TO_RAD,
      pitch: (an.pitch ?? 0) * DEG_TO_RAD, headNod: (an.headNod ?? 0) * DEG_TO_RAD, headYaw: an.headYaw ?? 0,
      tailYaw: (an.tailYaw ?? 0) * DEG_TO_RAD, tailLift: (an.tailLift ?? 0) * DEG_TO_RAD,
      armSwing: (an.armSwing ?? 0) * DEG_TO_RAD,
      sac: bonesDef.sac && an.sac ? { bob: an.sac.bob ?? 0, roll: (an.sac.roll ?? 0) * DEG_TO_RAD, lag: an.sac.lag ?? 0 } : null,
      g1: 0, g2: 0,   // scratch: trot / gallop share of the monster being posed
    };
  }

  /** [C119] Trot / gallop share (0..1 each) of an animal at walk share `walk` -> an.g1 / an.g2; returns an */
  animalGaitOf(an, walk) {
    if (!an.gaitAt) { an.g1 = 0; an.g2 = 0; return an; }
    const b = Math.max(1e-3, this.cfg.animalGait.gaitBlend);
    an.g1 = smooth(clamp((walk - an.gaitAt[0] + b) / (2 * b), 0, 1));
    an.g2 = smooth(clamp((walk - an.gaitAt[1] + b) / (2 * b), 0, 1));
    return an;
  }

  /** [C80] Lambert material of a model family: the model shader chunks + its uniforms (tier colours from the config) */
  makeModelMaterial(tex, texW, rows, model = null) {
    const cfg = this.cfg;
    const tiers = this.tierCfg;
    const skin2 = !!model?.skin;    // [C119] two-bone weights in the model (monSkin)
    const paint = !!model?.paint;   // [C119] fixed part colours + tint mask (monPaintC / monPaintK)
    const uniforms = {
      monBones: { value: tex },
      monBonesSize: { value: new THREE.Vector2(texW, rows) },
      monTierBone: { value: tiers.map((tc) => new THREE.Color(tc.bone)) },
      monTierGlow: { value: tiers.map((tc) => new THREE.Color(tc.glow).multiplyScalar(cfg.glowIdle)) },
      monTierGrowth: { value: tiers.map((tc) => tc.growth ?? 0) },
      monDark: { value: cfg.darkShare },
      monClaw: { value: cfg.clawIdle },
      monWarn: { value: this.warnColor },
      monFlash: { value: this.flashColor },
      monDie: { value: this.dieColor },
    };
    if (skin2) uniforms.monSkinOn = { value: 1 };
    if (paint) {
      const ms = cfg.maskShare ?? {};
      uniforms.monTierTint = {
        value: this.def.tiers.map((tr, i) => {
          const c = new THREE.Color(tiers[i].tint);
          return new THREE.Vector4(c.r, c.g, c.b, ms[tr.view] ?? ms[cfg.tierFallback] ?? 0);
        }),
      };
      uniforms.monGlowIdle = { value: cfg.glowIdle };   // painted glow parts at rest (as the tier glow)
    }
    const mat = new THREE.MeshLambertMaterial({ color: 0xffffff });
    mat.defines = { MON_TIERS: tiers.length };
    if (skin2) mat.defines.MON_SKIN2 = 1;
    if (paint) mat.defines.MON_PAINT = 1;
    mat.userData.monUniforms = uniforms;   // [C119] monSkinOn follows the graphics setting (update)
    mat.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, uniforms);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>\n${MODEL_VERTEX_PARS}`)
        .replace('#include <beginnormal_vertex>', MODEL_BEGIN_NORMAL)
        .replace('#include <begin_vertex>', MODEL_BEGIN_VERTEX);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>\n${MODEL_FRAGMENT_PARS}`)
        .replace('#include <color_fragment>', '#include <color_fragment>\n\tdiffuseColor.rgb = vMonColor;')
        .replace('#include <opaque_fragment>', '\toutgoingLight = mix(outgoingLight, diffuseColor.rgb, vMonGlow);\n\t#include <opaque_fragment>');
    };
    mat.customProgramCacheKey = () => `smc-monster-model-${tiers.length}${skin2 ? '-skin2' : ''}${paint ? '-paint' : ''}`;
    return mat;
  }

  /** New round: forget animation state */
  reset() {
    this.animId.fill(0);
    this.phase.fill(0);
    this.speedSm.fill(0);
    for (const b of this.batches) b.mesh.count = 0;
    for (const mf of this.modelFams) for (const L of mf.model.lods) { L.mesh.count = 0; L.n = 0; }   // [C80]
    this.blobs.count = 0;
    for (const w of this.warnByType) if (w) { w.fill.count = 0; w.edge.count = 0; }
    this.sigView?.reset();   // [C112]
    this.rangedView?.reset();   // [C113]
  }

  /** One simulation event (ArenaView forwards every event of the tick): particles of hits and deaths */
  onEvent(e) {
    this.sigView?.onEvent(e);   // [C112] signature phases (warn circles, crash sparks, tentacle shots)
    this.rangedView?.onEvent(e);   // [C113] roar / flash shows, impact / flyer particles
    const fx = this.effects;
    if (!fx) return;
    const cfg = this.cfg;
    switch (e.type) {
      case EV.HIT_MONSTER: {
        if ((e.f & EV_FLAG.BEAM) && this.rng && this.rng.next() > cfg.beamIchorShare) break;   // beams hit every tick
        const col = this.ichorColor[e.b];
        if (col) fx.splat(e.x, e.y, e.z, cfg.hitIchor, col);
        break;
      }
      case EV.MONSTER_KILLED: {
        const t = this.def.types[e.b];
        if (!t) break;
        const mk = this.sim.monsters.list[e.a];   // [C115] its real height (Monster Hunter: by the wave) while it is in its slot
        const y = (mk && mk.id === e.u ? mk.height : t.height) * 0.5;
        const k = this.fxScale[e.b];
        const boss = e.v === 1;
        fx.splat(e.x, y, e.z, (boss ? cfg.bossDeathIchor : cfg.deathIchor) * k, this.ichorColor[e.b], this.fxSizeOf(e.a, e.u, e.b));
        fx.burst(e.x, y, e.z, (boss ? cfg.bossDeathSparks : cfg.deathSparks) * k);
        break;
      }
      case EV.MONSTER_FIRE: {
        const m = this.sim.monsters.list[e.a];
        const t = m ? this.def.types[m.type] : null;
        if (t) fx.splat(e.x, e.y, e.z, cfg.fireIchor, this.palette[m.type][m.tier][ROLE.glow]);
        break;
      }
      case EV.MONSTER_SPAWN: {   // [C107] the wave's monster breaks the sea's surface (Monster Hunter rise)
        const t = this.def.types[e.b];
        if (!t?.hunt || !this.hv || !(this.hunter?.emergeSeconds > 0)) break;
        fx.splat(e.x, this.hv.fxHeight, e.z, this.hv.emergeSplash * this.fxScale[e.b], this.splashColor,
          this.fxSizeOf(e.a, e.u, e.b));   // [C115 review] its real size
        break;
      }
      default: break;
    }
  }

  /**
   * [C115 review] Particle size of the monster in `slot` with id `id`: from its real height (Monster Hunter: by the wave),
   * the type's (this.fxSize) when the slot holds another monster / none yet (a network client before its record)
   */
  fxSizeOf(slot, id, type) {
    const m = this.sim.monsters.list[slot];
    return m && m.id === id ? Math.max(0.5, m.height / this.cfg.fxRefHeight) : this.fxSize[type];
  }

  /** [C107] Monster Hunter: height of the drawn body over the ground, its pitch (rad) and forward thrust (m) this frame */
  huntPose(m, type, st, k, out) {
    out.lift = 0; out.tilt = 0; out.fwd = 0;
    out.sy = 1; out.sw = 1; out.hide = false;   // [C112] height / width factors, hidden (signature moves)
    const hv = this.hv;
    if (!hv || !type.hunt) return out;
    const at = m.atk >= 0 ? type.attacks[m.atk] : null;
    if (st === MONSTER_STATE.EMERGE) {
      const H = this.hunter;
      out.lift = -(H?.emergeDepth ?? 1) * m.height * (1 - smooth(k));
    } else if (st === MONSTER_STATE.LEAP && at) {
      out.lift = 4 * at.arcHeight * (m.scale ?? 1) * k * (1 - k);   // [C115] x its size by the wave (as stepLeap)
      out.tilt = (at.arcHeight > 0 ? (1 - 2 * k) * hv.leapTiltDeg : -hv.lungeTiltDeg) * DEG_TO_RAD;
    } else if (st === MONSTER_STATE.DYING) {
      out.lift = m.y;   // killed in the air / while rising: to the ground (simulation y; no arc any more)
    } else if (st === MONSTER_STATE.BITE_HOLD) {   // [C109] bent over the knocked-down mech, jaws on its cockpit
      const pv = hv.pin;
      out.fwd = (pv?.holdThrustShare ?? 0) * m.radius;
      out.tilt = -(pv?.holdTiltDeg ?? 0) * DEG_TO_RAD;
    } else if (at && at.hunt === HUNT_ATTACK.LEAP && st === MONSTER_STATE.WINDUP) {
      out.lift = -hv.crouchShare * m.height * smooth(k);   // crouches for the leap
    } else if (at && at.hunt === HUNT_ATTACK.BITE) {   // the whole body thrusts (models with a jaw: C110)
      const L = hv.biteLungeShare * m.radius;
      if (st === MONSTER_STATE.WINDUP) out.fwd = -hv.biteWindupBackShare * L * smooth(k);
      else if (st === MONSTER_STATE.ATTACK) out.fwd = L * easeOut(k);
      else if (st === MONSTER_STATE.RECOVER) out.fwd = L * (1 - smooth(k));
    }
    if (m.sig > 0 && this.sigView) this.sigView.pose(m, type, out);   // [C112] ball / sinking / hidden (stand-ins)
    if (m.atk >= 0 && this.rangedView) this.rangedView.pose(m, type, st, k, out);   // [C113] a ranged signature's wind-up swell
    return out;
  }

  /**
   * @param {number} dt       frame seconds
   * @param {number} alpha    interpolation between the previous and the current tick (1 when frozen)
   * @param {THREE.Camera} [camera]  for the frustum test and the detail LOD (null = draw everything in full detail)
   * @param {boolean} [frozen]  round over: the state is drawn as it is, no walk cycle / sway / tremble
   */
  update(dt, alpha, camera = null, frozen = false) {
    const sim = this.sim;
    const cfg = this.cfg;
    const pool = sim.monsters;
    const list = pool.list;
    const types = this.def.types;
    const tickDt = sim.dt;
    const rules = sim.rules.defense;
    const g = defenseGraphics();
    const lod2 = g.lodDistance * g.lodDistance;
    const blobsOn = g.blobShadows;
    if (!frozen) this.time += dt;
    const time = this.time;
    const pulse = cfg.warnPulseMin + (1 - cfg.warnPulseMin) * (0.5 + 0.5 * Math.sin(time * TAU * cfg.warnPulseHz));
    let camX = 0, camZ = 0, camY = 0;
    if (camera) {
      _pm.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      _frustum.setFromProjectionMatrix(_pm);
      camX = camera.position.x; camY = camera.position.y; camZ = camera.position.z;
    }
    for (let b = 0; b < this.batches.length; b++) this.batches[b].n = 0;
    const skinOn = (cfg.models.smoothJoints?.[getRenderSettings().effectDensity] ?? true) ? 1 : 0;   // [C119]
    for (let f = 0; f < this.modelFams.length; f++) {   // [C80]
      const md = this.modelFams[f].model;
      const lods = md.lods;
      for (let l = 0; l < lods.length; l++) lods[l].n = 0;
      const su = md.mat.userData.monUniforms?.monSkinOn;
      if (su) su.value = skinOn;
    }
    for (let w = 0; w < this.warnByType.length; w++) if (this.warnByType[w]) this.warnByType[w].n = 0;
    let nb = 0;
    let drawn = 0;
    const bc = cfg.blob;

    for (let slot = 0; slot < list.length; slot++) {
      const m = list[slot];
      if (!m.active) { this.animId[slot] = 0; continue; }
      const x = lerp(m.prevX, m.x, alpha);
      const z = lerp(m.prevZ, m.z, alpha);
      if (this.animId[slot] !== m.id) {
        this.animId[slot] = m.id;
        this.phase[slot] = slot * SLOT_PHASE * TAU;
        this.speedSm[slot] = 0;
        this.lastX[slot] = x; this.lastZ[slot] = z;
      }
      const type = types[m.type];
      if (!type) continue;
      const mf = this.typeModel[m.type];   // [C80] loaded model family, else the procedural one
      const fam = mf ?? this.typeFam[m.type];
      const tier = this.tierCfg[m.tier] ?? this.tierCfg[0];
      const yaw = lerpAngle(m.prevYaw, m.yaw, alpha);

      // walk cycle by the speed of the drawn position since the last frame, smoothed (0 once the round is frozen)
      const moved = Math.hypot(x - this.lastX[slot], z - this.lastZ[slot]);
      this.lastX[slot] = x; this.lastZ[slot] = z;
      if (!frozen) {
        if (dt > 0 && moved <= cfg.jumpMeters && m.state !== MONSTER_STATE.LEAP) {   // [C107] no walk cycle in a leap
          this.speedSm[slot] += (moved / dt - this.speedSm[slot]) * Math.min(1, dt * SPEED_SMOOTH_PER_SEC);
        }
        const walkNow = clamp(this.speedSm[slot] / Math.max(1e-3, (m.speed || type.speed) * cfg.speedRefShare), 0, 1);
        const zs = m.height * tier.size * (mf ? this.widthModel[m.type] : this.width[m.type]);   // unit -> m along z
        if (fam.animal) {   // [C119] one cycle (2 pi) = the stride of the gait: the paws keep their ground point
          const an = this.animalGaitOf(fam.animal, walkNow);
          const stride = mix3(an.stride, an.g1, an.g2) * lerp(cfg.animalGait.strideMin, 1, walkNow);
          this.phase[slot] += (this.speedSm[slot] * dt * TAU) / Math.max(1e-3, stride * zs);
        } else if (fam.human?.matchStride && fam.human.hipY > 0) {
          // [C119] half a cycle (pi) = one step = the ground the swinging leg covers: 2 hipY sin(swing)
          const sw = fam.legSwing * Math.max(walkNow, cfg.humanStepMin);
          this.phase[slot] += (this.speedSm[slot] * dt * Math.PI) / Math.max(1e-3, 2 * fam.human.hipY * Math.sin(sw) * zs);
        } else {
          const step = Math.max(1e-3, fam.anim.stepShare * m.height);
          this.phase[slot] += (this.speedSm[slot] * dt * Math.PI) / step;
        }
      } else this.speedSm[slot] = 0;
      const walk = clamp(this.speedSm[slot] / Math.max(1e-3, (m.speed || type.speed) * cfg.speedRefShare), 0, 1);

      // size: data height x tier size; spawn growth; death shrink
      let size = m.height * tier.size;
      const now = frozen ? 0 : alpha * tickDt;
      if (Number.isFinite(m.spawnTick) && m.spawnTick >= 0) {
        const age = (sim.tick - m.spawnTick) * tickDt + now;
        if (age < cfg.spawnSeconds) size *= lerp(cfg.spawnScaleFrom, 1, smooth(clamp(age / cfg.spawnSeconds, 0, 1)));
      }
      // state progress (0..1) at this frame
      const st = m.state;
      const left = Math.max(0, m.timer - now);
      let k = 0;
      // [C107] Monster Hunter: the times of its current attack (wind-up / recovery / flight), the rise out of the sea
      const hat = type.hunt && m.atk >= 0 ? type.attacks[m.atk] : null;
      if (st === MONSTER_STATE.WINDUP) k = 1 - left / Math.max(1e-3, hat ? hat.windup : type.attack.windup);
      else if (st === MONSTER_STATE.ATTACK) k = 1 - left / Math.max(1e-3, rules.strikeSeconds);
      else if (st === MONSTER_STATE.RECOVER) k = 1 - left / Math.max(1e-3, hat ? hat.recover : type.attack.recover);
      else if (st === MONSTER_STATE.DYING) k = 1 - left / Math.max(1e-3, rules.dyingSeconds);
      else if (st === MONSTER_STATE.LEAP && hat) k = 1 - left / Math.max(1e-3, hat.flight);
      else if (st === MONSTER_STATE.EMERGE) k = 1 - left / Math.max(1e-3, this.hunter?.emergeSeconds ?? 1);
      k = clamp(k, 0, 1);
      const dying = st === MONSTER_STATE.DYING;
      if (dying && k > cfg.shrinkFrom) size *= 1 - smooth((k - cfg.shrinkFrom) / (1 - cfg.shrinkFrom));
      if (size <= 1e-3) continue;
      const hp = this.huntPose(m, type, st, k, _hp);   // [C107] lift / pitch / thrust (all 0 in Defense)
      if (hp.hide) continue;   // [C112] under the ground / the sea (signature move)

      // off screen: skip (bounding sphere around the body)
      if (camera) {
        _sphere.center.set(x, size * 0.5 + hp.lift, z);
        _sphere.radius = size * cfg.frustumMargin;
        if (!_frustum.intersectsSphere(_sphere)) continue;
      }
      drawn++;
      const dx = x - camX, dy = size * 0.5 - camY, dz = z - camZ;
      const detail = !camera || dx * dx + dy * dy + dz * dz <= lod2;

      // pose per bone
      if (st === MONSTER_STATE.BITE_HOLD) {
        // [C109] chewing: the attack pose swings between chewMin and 1 at chewHz; the head twitches (pinJitter's pitch;
        // the turn is the simulation's yaw) rising over the time the mech has been held (its downed seconds)
        const pv = this.hv?.pin;
        const ck = frozen || !pv ? 1 : pv.chewMin + (1 - pv.chewMin) * (0.5 + 0.5 * Math.sin(time * TAU * pv.chewHz + slot));
        this.pose(fam, MONSTER_STATE.ATTACK, ck, 0, this.phase[slot], slot, frozen);
        if (this.pin && !frozen) {
          const o = m.strikeTarget >= 0 ? sim.mechs[m.strikeTarget] : null;
          const held = o && o.downed > 0 ? o.downed : 0;
          _poseX[BONE_INDEX.head] += pinJitter(this.pin.jitter, m.id, sim.tick * tickDt + now, held, _jit).pitch;
        }
      } else this.pose(fam, st, k, st === MONSTER_STATE.LEAP ? 0 : walk, this.phase[slot], slot, frozen);

      // root: position, facing, death fall (forward) and sink, size (stretched sideways to the type radius)
      // [C107] + the Monster Hunter lift (leap arc, crouch, rise), pitch in a leap and the bite's thrust
      _root.makeRotationY(yaw);
      if (dying) {
        const f = smooth(k);
        _root.multiply(_t.makeRotationX(-cfg.collapseDeg * DEG_TO_RAD * f));
        _root.setPosition(x, -cfg.sinkShare * m.height * f * f + hp.lift, z);
      } else {
        if (hp.tilt !== 0) _root.multiply(_t.makeRotationX(hp.tilt));
        _root.setPosition(x - Math.sin(yaw) * hp.fwd, hp.lift, z - Math.cos(yaw) * hp.fwd);
      }
      if (st === MONSTER_STATE.EMERGE && !frozen && this.effects && this.rng && this.hv
        && this.rng.next() < this.hv.emergeDrops * (getRenderSettings().effectScale ?? 1) * dt) {   // [C107] drops while
        // it rises (x the effect density scale)
        const rr = m.radius;
        this.effects.splat(x + (this.rng.next() - 0.5) * 2 * rr, this.hv.fxHeight, z + (this.rng.next() - 0.5) * 2 * rr, 1,
          this.splashColor, Math.max(0.5, m.height / cfg.fxRefHeight));   // [C115 review] its real size
      }
      const w = size * (mf ? this.widthModel[m.type] : this.width[m.type]);
      _root.multiply(_s.makeScale(w * hp.sw, size * hp.sy, w * hp.sw));   // [C112] sw / sy: a rolling ball (1 otherwise)
      for (let i = 0; i < fam.bones.length; i++) {
        const bn = fam.bones[i];
        const bi = bn.index;
        _e.set(_poseX[bi], _poseR[bi], _poseZ[bi]);   // [C119] _poseR = yaw (0 for every gait but animal / human)
        _t.makeRotationFromEuler(_e);
        _t.setPosition(bn.rel[0], bn.rel[1] + _poseY[bi], bn.rel[2]);
        _frames[bi].multiplyMatrices(bn.parent === ROOT ? _root : _frames[bn.parent], _t);
      }

      // colours of this monster
      const pal = this.palette[m.type][m.tier] ?? this.palette[m.type][0];
      const flash = m.hitTick >= 0 && !dying && (sim.tick - m.hitTick) * tickDt + now < cfg.flashSeconds;
      const warnK = st === MONSTER_STATE.WINDUP ? smooth(k) * pulse
        : st === MONSTER_STATE.ATTACK ? 1 : st === MONSTER_STATE.RECOVER ? 1 - smooth(k) : 0;
      const grow = 1 + cfg.growShare * (st === MONSTER_STATE.WINDUP ? smooth(k) : st === MONSTER_STATE.ATTACK ? 1 - k : 0);
      const dieK = dying ? smooth(k) * cfg.dieDarkShare : 0;
      const growth = tier.growth;

      if (mf) this.drawModel(mf, slot, this.palette[m.type][m.tier] ? m.tier : 0, pal, detail, warnK, flash, dieK);
      for (let i = 0; i < fam.parts.length; i++) {   // procedural pieces (none on a model family)
        const p = fam.parts[i];
        if (p.tier > growth || (p.detail && !detail)) continue;
        const bt = this.batches[p.batch];
        if (bt.n >= bt.cap) continue;
        _m.multiplyMatrices(_frames[p.bone], p.local);
        if (p.grow && grow !== 1) _m.multiply(_s.makeScale(grow, grow, grow));
        bt.mesh.setMatrixAt(bt.n, _m);
        _c.copy(p.color ?? pal[p.role]);
        if (p.glow) { if (warnK > 0) _c.lerp(this.warnColor, warnK); }
        else if (flash) _c.lerp(this.flashColor, cfg.flashShare);
        if (dieK > 0) _c.lerp(this.dieColor, dieK);
        bt.mesh.setColorAt(bt.n, _c);
        bt.n++;
      }

      if (blobsOn && nb < this.capacity) {
        const r = m.radius * bc.share * (size / Math.max(1e-3, m.height));
        _m.makeScale(r, 1, r);
        _m.setPosition(x, bc.lift, z);
        this.blobs.setMatrixAt(nb++, _m);
      }

      // area strike warning (boss): sector of the reach, filling during the wind-up
      const warn = this.warnByType[m.type];
      if (warn && !dying && (st === MONSTER_STATE.WINDUP || st === MONSTER_STATE.ATTACK) && warn.n < cfg.warn.max) {
        const reach = m.radius + type.attack.range;
        const fill = st === MONSTER_STATE.WINDUP ? Math.max(0.02, k) : 1;
        _t.makeRotationY(yaw);
        _m.makeScale(reach * fill, 1, reach * fill).premultiply(_t);
        _m.setPosition(x, cfg.warn.lift, z);
        warn.fill.setMatrixAt(warn.n, _m);
        _m.makeScale(reach, 1, reach).premultiply(_t);
        _m.setPosition(x, cfg.warn.lift * 1.5, z);
        warn.edge.setMatrixAt(warn.n, _m);
        warn.n++;
      }
    }

    for (let b = 0; b < this.batches.length; b++) {
      const bt = this.batches[b];
      bt.mesh.count = bt.n;
      if (bt.n) { bt.mesh.instanceMatrix.needsUpdate = true; bt.mesh.instanceColor.needsUpdate = true; }
    }
    for (let f = 0; f < this.modelFams.length; f++) {   // [C80]
      const md = this.modelFams[f].model;
      let any = false;
      for (let l = 0; l < md.lods.length; l++) {
        const L = md.lods[l];
        L.mesh.count = L.n;
        if (L.n) { L.a.needsUpdate = true; L.b.needsUpdate = true; any = true; }
      }
      if (any) md.tex.needsUpdate = true;
    }
    this.blobs.count = nb;
    if (nb) this.blobs.instanceMatrix.needsUpdate = true;
    const wp = 0.6 + 0.4 * Math.sin(time * TAU * cfg.warn.pulseHz);
    this.warnFillMat.opacity = cfg.warn.fillOpacity * wp;
    for (let w = 0; w < this.warnByType.length; w++) {
      const warn = this.warnByType[w];
      if (!warn) continue;
      warn.fill.count = warn.n;
      warn.edge.count = warn.n;
      if (warn.n) { warn.fill.instanceMatrix.needsUpdate = true; warn.edge.instanceMatrix.needsUpdate = true; }
    }
    this.drawn = drawn;
    if (this.weakMesh?.visible) this.updateWeakSpots();
    this.sigView?.update(dt, alpha, frozen);   // [C112] tentacles, second heads, cracks, trails
    this.rangedView?.update(dt, alpha, frozen);   // [C113] pools, balls, columns, flyers, beams, roar, flash
  }

  /**
   * [C61] Debug / QA (console: steelMenCrew.arena.view.monsters.showWeakSpots(true)): draws every living monster's weak
   * spots as see-through balls straight from the simulation state (sim position / yaw, rest pose - exactly what
   * raycast.js tests, not the animated body). One InstancedMesh, made on first use, freed by dispose().
   */
  showWeakSpots(on = true) {
    if (on && !this.weakMesh) {
      const c = this.cfg.weakSpotDebug;
      let most = 0;
      for (const t of this.def.types) most = Math.max(most, t.weakSpots?.length ?? 0);
      this.weakGeo = new THREE.SphereGeometry(1, c.segments, Math.max(2, c.segments >> 1));
      this.weakMat = new THREE.MeshBasicMaterial({ color: c.color, transparent: true, opacity: c.opacity, depthWrite: false, depthTest: false });
      this.weakCap = Math.max(1, most * this.capacity);
      this.weakMesh = new THREE.InstancedMesh(this.weakGeo, this.weakMat, this.weakCap);
      this.weakMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.weakMesh.frustumCulled = false;
      this.weakMesh.count = 0;
      this.weakMesh.renderOrder = c.renderOrder;
      this.scene.add(this.weakMesh);
    }
    if (this.weakMesh) this.weakMesh.visible = !!on;
    return !!on;
  }

  /** [C61] Refills the debug balls (only while shown) */
  updateWeakSpots() {
    const mesh = this.weakMesh;
    const def = this.def;
    const list = this.sim.monsters.list;
    let n = 0;
    for (let slot = 0; slot < list.length; slot++) {
      const m = list[slot];
      if (!m.alive) continue;
      const type = def.types[m.type];
      const spots = type?.weakSpots;
      if (!spots) continue;
      const tier = def.tiers[m.tier];
      for (let k = 0; k < spots.length && n < this.weakCap; k++) {
        weakSpotCenter(m, type, tier, k, _ws);
        _m.makeScale(_ws.r, _ws.r, _ws.r);
        _m.setPosition(_ws.x, _ws.y, _ws.z);
        mesh.setMatrixAt(n++, _m);
      }
    }
    mesh.count = n;
    if (n) mesh.instanceMatrix.needsUpdate = true;
  }

  /**
   * [C80] One monster of a model family: its bone matrices (_frames x the inverse pivot) into its texture row, one
   * instance in the LOD mesh (LOD0 near, the last LOD beyond the graphics LOD distance)
   */
  drawModel(mf, slot, tierIdx, pal, detail, warnK, flash, dieK) {
    const md = mf.model;
    const off = slot * BONES * 16;
    for (let i = 0; i < mf.bones.length; i++) {
      const bn = mf.bones[i];
      _m.multiplyMatrices(_frames[bn.index], bn.inv);
      _m.toArray(md.data, off + bn.index * 16);
    }
    const L = md.lods[detail ? 0 : md.lods.length - 1];
    if (L.n >= this.capacity) return;
    const skin = pal[ROLE.skin];
    L.a.setXYZW(L.n, skin.r, skin.g, skin.b, dieK);
    L.b.setXYZW(L.n, slot, tierIdx, warnK, flash ? this.cfg.flashShare : 0);
    L.n++;
  }

  /** Bone rotations (_poseX / _poseZ, rad) and the body bob (_poseY, unit heights) for one monster */
  pose(fam, st, k, walk, phase, slot, frozen) {
    _poseX.fill(0); _poseZ.fill(0); _poseY.fill(0); _poseR.fill(0);
    const sw = Math.sin(phase);
    const a = fam.anim;
    const B = BONE_INDEX;
    // walk cycle
    if (fam.animal) {
      if (walk > 0) this.animalPose(fam, walk, phase);   // [C119] gait 'animal' with leg chains
    } else if (walk > 0) {
      const leg = sw * fam.legSwing * walk;
      _poseX[B.legL] = leg; _poseX[B.legR] = -leg;
      _poseX[B.legBL] = -leg; _poseX[B.legBR] = leg;      // quad: diagonal pairs (legL + legBR, legR + legBL)
      if (!fam.quad) { _poseX[B.legBL] = 0; _poseX[B.legBR] = 0; }
      const arm = sw * fam.armSwing * walk;
      _poseX[B.armL] = -arm; _poseX[B.armR] = arm;
      _poseY[B.body] = Math.abs(Math.cos(phase)) * a.bob * walk;
      _poseZ[B.body] = sw * fam.sway * walk;
      _poseX[B.body] = -fam.lean * walk;
      _poseX[B.head] = Math.sin(phase * 2) * fam.lean * 0.3 * walk;
      _poseZ[B.tail] = sw * fam.tailSway * walk;
      if (fam.human) {   // [C119] the torso turns with the arm swing (right arm forward = right shoulder forward), the
        // head holds the course; the legs hang from the root, so the hips stay square
        const tw = sw * fam.human.twist * walk;
        _poseR[B.body] = tw;
        _poseR[B.head] = -tw * fam.human.headYaw;
      }
    }
    if (!frozen) {   // a standing monster sways a little; the tail never stops
      _poseZ[B.body] += Math.sin(this.time * TAU * IDLE_SWAY_HZ + slot) * IDLE_SWAY_DEG * DEG_TO_RAD * (1 - walk);
      _poseZ[B.tail] += Math.sin(this.time * TAU * IDLE_SWAY_HZ * 2 + slot) * fam.tailSway * 0.5;
      if (fam.flapDeg > 0) {   // [C111] wings beat all the time (a flyer), left and right opposite
        const fl = Math.sin(this.time * TAU * fam.flapHz + slot) * fam.flapDeg;
        _poseZ[B.armL] -= fl; _poseZ[B.armR] += fl;
      }
    }
    // [C111] leap pose: k = share of the flight; eases in over leapInShare, out over the last leapOutShare
    if (st === MONSTER_STATE.LEAP && fam.leapX) {
      const cfg = this.cfg;
      const w = smooth(clamp(k / cfg.leapInShare, 0, 1)) * smooth(clamp((1 - k) / cfg.leapOutShare, 0, 1));
      if (w > 0) {
        for (let i = 0; i < BONES; i++) { _poseX[i] += fam.leapX[i] * w; _poseZ[i] += fam.leapZ[i] * w; }
      }
    }
    // attack poses on top
    let wX = 0, aX = 0;   // weights of the windup / attack pose
    if (st === MONSTER_STATE.WINDUP) wX = smooth(k);
    else if (st === MONSTER_STATE.ATTACK) { const e = easeOut(k); wX = 1 - e; aX = e; }
    else if (st === MONSTER_STATE.RECOVER) aX = 1 - smooth(k);
    if (wX === 0 && aX === 0) return;
    const trem = st === MONSTER_STATE.WINDUP && !frozen
      ? Math.sin(this.time * TAU * TREMBLE_HZ + slot) * TREMBLE_DEG * DEG_TO_RAD * wX : 0;
    for (let i = 0; i < BONES; i++) {
      const px = fam.windX[i] * wX + fam.attX[i] * aX;
      const pz = fam.windZ[i] * wX + fam.attZ[i] * aX;
      if (px === 0 && pz === 0) continue;
      _poseX[i] += px + trem;
      _poseZ[i] += pz;
    }
  }

  /**
   * [C119] Gait 'animal' (adds to _poseX / _poseY / _poseZ / _poseR): every paw has its own phase in the cycle
   * (DEFENSE_VIEW.animalGait.offsets, walk -> trot -> gallop by the walk share); in stance the toe point slides back
   * on the ground by duty x stride (= the ground the body covers meanwhile: no sliding) with the paw flat, behind the
   * hip the heel lifts when the leg would be too short; in the swing the paw lifts on an arc and folds. A two-bone IK
   * (hip -> knee -> paw pivot, in the side plane) turns leg and shin; the paw bone gets the rest. On top: body bob,
   * spine roll / side flex, gallop rock, head nod against the bob and turned back against the spine, tail sway, sac
   * wobble. Scalars only (no allocation). Copy for the review frames: monster_common.animal_review_pose (Python).
   */
  animalPose(fam, walk, phase) {
    const an = this.animalGaitOf(fam.animal, walk);
    const gc = this.cfg.animalGait;
    const B = BONE_INDEX;
    const g1 = an.g1, g2 = an.g2;
    const fade = smooth(clamp(walk / gc.fadeWalk, 0, 1));
    const c = phase / TAU;
    const duty = mix3(an.duty, g1, g2);
    const stride = mix3(an.stride, g1, g2) * lerp(gc.strideMin, 1, walk);
    const amp = duty * stride * 0.5 * fade;
    const lift = mix3(an.lift, g1, g2) * fade;
    const heel = gc.heelLiftDeg * DEG_TO_RAD;
    for (let i = 0; i < an.legs.length; i++) {
      const L = an.legs[i];
      const off = mix3(L.off, g1, g2);
      const s = c - off - Math.floor(c - off);
      let fy, fz, rho;
      if (s < duty) {   // stance: toe point on the ground, forward -> back
        fy = 0; fz = L.fz - amp + 2 * amp * (s / duty); rho = 0;
      } else {          // swing: up on an arc, back -> forward, paw folded
        const v = (s - duty) / (1 - duty);
        const sv = Math.sin(Math.PI * v);
        fy = lift * sv; fz = L.fz + amp - 2 * amp * smooth(v); rho = L.fold * sv * fade;
      }
      // paw pivot = toe point - the paw vector turned by rho (the paw rolls over its toe)
      let cr = Math.cos(rho), sr = Math.sin(rho);
      let hy = fy - (L.oy * cr - L.oz * sr), hz = fz - (L.oy * sr + L.oz * cr);
      const lmax = (L.L1 + L.L2) * gc.reach;
      if (fz > L.pz && Math.hypot(hy - L.py, hz - L.pz) > lmax) {   // behind the hip, out of reach: lift the heel
        let lo = heel, hi = 0;
        for (let it = 0; it < gc.heelSteps; it++) {
          const mid = 0.5 * (lo + hi);
          const cm = Math.cos(rho + mid), sm = Math.sin(rho + mid);
          const ty = fy - (L.oy * cm - L.oz * sm), tz = fz - (L.oy * sm + L.oz * cm);
          if (Math.hypot(ty - L.py, tz - L.pz) > lmax) hi = mid; else lo = mid;
        }
        rho += lo;
        cr = Math.cos(rho); sr = Math.sin(rho);
        hy = fy - (L.oy * cr - L.oz * sr); hz = fz - (L.oy * sr + L.oz * cr);
      }
      // two-bone IK hip -> paw pivot (knee on its rest side)
      const dy = hy - L.py, dz = hz - L.pz;
      const d = clamp(Math.hypot(dy, dz), Math.abs(L.L1 - L.L2) + 1e-4, lmax);
      const ph = Math.atan2(-dz, -dy);
      const a1 = ph + L.bend * Math.acos(clamp((L.L1 * L.L1 + d * d - L.L2 * L.L2) / (2 * L.L1 * d), -1, 1));
      const ky = L.py - L.L1 * Math.cos(a1), kz = L.pz - L.L1 * Math.sin(a1);
      const a2 = Math.atan2(-(hz - kz), -(hy - ky));
      const d1 = a1 - L.a1r, d2 = a2 - L.a2r;
      _poseX[L.leg] += d1;
      _poseX[L.shin] += d2 - d1;
      _poseX[L.paw] += rho - d2;
    }
    // body: bob at every footfall pair (walk / trot: twice per cycle, gallop: once), roll, side flex, gallop rock
    const w2 = TAU * 2 * c, w1 = TAU * c;
    const beat = (1 - g2) * Math.cos(w2) + g2 * Math.cos(w1);
    _poseY[B.body] += -an.bob * fade * (1 + 2 * g2) * (0.5 + 0.5 * beat);
    _poseZ[B.body] += an.roll * fade * Math.sin(w1) * (1 - g2);
    const yaw = an.yaw * fade * Math.sin(w1) * (1 - g2);
    _poseR[B.body] += yaw;
    _poseX[B.body] += -fam.lean * walk + an.pitch * g2 * fade * Math.sin(w1);
    _poseX[B.head] += an.headNod * fade * beat;   // + = head up while the body dips: the head stays steady
    _poseR[B.head] += -yaw * an.headYaw;
    _poseR[B.tail] += an.tailYaw * fade * Math.sin(w1 - 1);
    _poseX[B.tail] += an.tailLift * g2 * fade;
    if (an.armSwing) {   // an upright torso on four legs (Colossus): the arms swing once per cycle, opposite each other
      const arm = an.armSwing * fade * Math.sin(w1);
      _poseX[B.armL] += -arm; _poseX[B.armR] += arm;
    }
    if (an.sac) {
      _poseY[B.sac] += an.sac.bob * fade * Math.cos(w2 - an.sac.lag);
      _poseZ[B.sac] += an.sac.roll * fade * Math.sin(w1 - an.sac.lag);
    }
  }

  dispose() {
    this.disposed = true;   // [C80] model families: a model still loading is dropped when it arrives
    this.sigView?.dispose();   // [C112]
    this.sigView = null;
    this.rangedView?.dispose();   // [C113]
    this.rangedView = null;
    for (const mf of this.modelFams) {
      for (const L of mf.model.lods) { this.scene.remove(L.mesh); L.mesh.dispose(); }
      mf.model.mat.dispose();
      mf.model.tex.dispose();
    }
    this.modelFams.length = 0;
    this.typeModel.fill(null);
    this.models.dispose();   // the merged LOD geometries (with their instance attributes)
    for (const b of this.batches) { this.scene.remove(b.mesh); b.mesh.dispose(); }
    this.batches.length = 0;
    for (const key of Object.keys(this.geometries)) this.geometries[key].dispose();
    this.geometries = {};
    this.litMat.dispose();
    this.glowMat.dispose();
    this.scene.remove(this.blobs);
    this.blobs.dispose();
    this.blobGeo.dispose();
    this.blobMat.dispose();
    for (const w of this.warnByType) {
      if (!w) continue;
      this.scene.remove(w.fill, w.edge);
      w.fill.dispose(); w.edge.dispose();
      w.fillGeo.dispose(); w.edgeGeo.dispose();
    }
    this.warnFillMat.dispose();
    this.warnEdgeMat.dispose();
    if (this.weakMesh) {   // [C61] debug balls
      this.scene.remove(this.weakMesh);
      this.weakMesh.dispose(); this.weakGeo.dispose(); this.weakMat.dispose();
      this.weakMesh = null;
    }
  }
}
