// STEEL MEN: Crew - projectiles (tracers) and impact sparks, drawn in batches (InstancedMesh): one draw call per
// tracer colour (player side / hostile) and one for all sparks. Tracers interpolate between simulation ticks; sparks
// are purely visual and use the view's own PRNG (repeatable, nothing feeds back into the simulation). Spark count
// follows the graphics effect density.
// Block C4: missiles (thick bodies, one batch per side), laser beams (one box per arm with the beam on, from the sim's
// beam start / end of the tick, one batch per side) and sparks where a beam touches something.
// Block C10: the player's own shots start at the barrel of the cockpit arm (viewmodel), not at the simulation's muzzle
// (off screen): setOwnMuzzles gives the per-mount offset (viewmodel muzzle - sim muzzle) each frame; an own tracer /
// missile carries that offset fading to zero over `convergeM` of flight, an own laser beam starts at the barrel.

// Block C25 (Defense, only when sim.world.defense exists): monster projectiles (acid / plasma blobs, one batch each),
// coloured particles (`splat`: ichor of hit / dying monsters, portal and fire glow - per-instance colour, one batch) and
// smoke puffs (`smoke`: the damaged building, boss slam dust - soft camera-facing discs that rise, grow and fade, one
// batch). Counts follow the effect density.
// [C132] Fluid of the Monster Hunter giants (DEFENSE_FX.fluid, data view.fluid; called by MonstersView): `fluidHit`
// (drops stretched along their speed, gravity; plain and additive-glow batch; lava + sparks / smoke), `fluidBubbles`
// (on the water), `fluidPool` (a soft disc on the ground / water growing and fading; one batch, own shader).

import * as THREE from 'three';
import { lerp } from '../sim/math.js';
import { WEAPON_KIND } from '../sim/world.js';
import { DEFENSE_FX, AUX_FX, WEAPON_FX } from '../config.js';
import { WeaponFx } from './fx/WeaponFx.js';
import { STEELFRONT_VIEW } from '../config/steelfront.js';
import { groundAt } from '../sim/barriers.js';   // [C123 round 2] a spent shot lands on the bunker floor too

// [C88] Weapon effects from the RTS GLB models (src/view/fx/WeaponFx.js, `weaponFx`): a mech projectile, an arm beam
// drawn by it is not drawn as a box here; everything it does not draw (no effect entry, model still loading, effect
// density minimal) keeps the look of before. ArenaView feeds it the events (flashes, impacts, EMP) and asks burstWith
// for the sparks beside a GLB effect.

// [C85 fix] Torso / legs slot weapons: ray traces (short-lived boxes in the laser colour of the side, one batch per
// side) and the EMP ring (flat ring growing to the blast radius and fading, additive, one batch), AUX_FX; counts follow
// the effect density like the sparks. ArenaView calls auxRay / empRing from the AUX_FIRE / EMP_BLAST events.

const Z_AXIS = new THREE.Vector3(0, 0, 1);

// [C25] smoke puff: a quad built in view space around the instance position (always faces the camera), size = the
// instance scale; instanceColor r = opacity share (fade in / out), g = the puff's own pattern seed (0..1)
const SMOKE_VERT = /* glsl */ `
varying vec2 vUv;
varying float vFade;
varying float vSeed;
void main() {
  vUv = uv;
  vFade = instanceColor.r;
  vSeed = instanceColor.g * 6.2831853;
  vec4 mv = modelViewMatrix * vec4(instanceMatrix[3].xyz, 1.0);
  float s = length(instanceMatrix[0].xyz);
  float c = cos(vSeed), n = sin(vSeed);
  vec2 p = position.xy * s;
  mv.xy += vec2(p.x * c - p.y * n, p.x * n + p.y * c);
  gl_Position = projectionMatrix * mv;
}`;
const SMOKE_FRAG = /* glsl */ `
uniform vec3 uColor;
uniform float uOpacity;
uniform float uSoft;
uniform float uLumps;
varying vec2 vUv;
varying float vFade;
varying float vSeed;
void main() {
  vec2 d = vUv - 0.5;
  float r = length(d) * 2.0;
  float a = 1.0 - smoothstep(uSoft, 1.0, r);
  a *= a;
  float lump = sin(d.x * 9.0 + vSeed) * sin(d.y * 8.0 - vSeed * 1.7) * 0.5 + 0.5;
  a *= 1.0 - uLumps * lump;
  a *= uOpacity * vFade;
  if (a < 0.004) discard;
  gl_FragColor = vec4(uColor, a);
  #include <colorspace_fragment>
}`;

// [C132] fluid pool: a flat disc (CircleGeometry on the XZ plane, radius 1) scaled per instance; instanceColor = colour,
// aPool = (opacity share, pattern seed 0..1): soft, lumpy edge, darker rim, unlit
const POOL_VERT = /* glsl */ `
attribute vec2 aPool;
varying vec2 vP;
varying vec3 vCol;
varying vec2 vPool;
void main() {
  vP = position.xz;
  vCol = instanceColor;
  vPool = aPool;
  gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
}`;
const POOL_FRAG = /* glsl */ `
uniform float uOpacity;
uniform float uLumps;
varying vec2 vP;
varying vec3 vCol;
varying vec2 vPool;
void main() {
  float s = vPool.y * 6.2831853;
  float ang = atan(vP.y, vP.x);
  float edge = 1.0 - uLumps * (0.5 + 0.5 * sin(ang * 5.0 + s) * sin(ang * 3.0 - s * 1.7));
  float r = length(vP) / edge;
  float a = (1.0 - smoothstep(0.82, 1.0, r)) * uOpacity * vPool.x;
  if (a < 0.004) discard;
  vec3 c = vCol * mix(1.0, 0.6, smoothstep(0.55, 1.0, r));
  gl_FragColor = vec4(c, a);
  #include <colorspace_fragment>
}`;

/** [C132] Fluid kinds (data view.fluid.kind) -> index used by EffectsView.fluidHit */
export const FLUID_KIND = Object.freeze({ blood: 0, ichor: 1, glowInk: 2, lava: 3 });

// scratch
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _d = new THREE.Vector3();
const _c = new THREE.Color();
const _mz = new THREE.Vector3();   // [C121] animated muzzle of another mech (MechsView.muzzleWorld)

export class EffectsView {
  /**
   * @param {THREE.Scene} scene
   * @param {object} sim           ArenaSim
   * @param {object} cfg           ARENA_FX
   * @param {number} effectScale   graphics effect density multiplier (Graphics.effectScale())
   * @param {object} rng           the view's PRNG (sim/Rng.js instance, never the simulation's)
   */
  constructor(scene, sim, cfg, effectScale, rng) {
    this.scene = scene;
    this.sim = sim;
    this.cfg = cfg;
    this.rng = rng;
    const cap = sim.projectiles.list.length;
    this.tracerGeo = new THREE.BoxGeometry(1, 1, 1);
    this.playerMat = new THREE.MeshBasicMaterial({ color: cfg.tracerColor.player });
    this.enemyMat = new THREE.MeshBasicMaterial({ color: cfg.tracerColor.enemy });
    this.playerTracers = this.instanced(this.tracerGeo, this.playerMat, cap);
    this.enemyTracers = this.instanced(this.tracerGeo, this.enemyMat, cap);
    this.lengthByKind = [];
    this.lengthByKind[WEAPON_KIND.projectile] = cfg.tracerLength.projectile;
    this.lengthByKind[WEAPON_KIND.rapid] = cfg.tracerLength.rapid;
    // missiles (block C4)
    this.missilePlayerMat = new THREE.MeshBasicMaterial({ color: cfg.missileColor.player });
    this.missileEnemyMat = new THREE.MeshBasicMaterial({ color: cfg.missileColor.enemy });
    this.playerMissiles = this.instanced(this.tracerGeo, this.missilePlayerMat, cap);
    this.enemyMissiles = this.instanced(this.tracerGeo, this.missileEnemyMat, cap);
    // laser beams: at most one per arm of every mech
    let arms = 0;
    for (const m of sim.mechs) arms += m.arms.length;
    this.laserPlayerMat = new THREE.MeshBasicMaterial({ color: cfg.laserColor.player });
    this.laserEnemyMat = new THREE.MeshBasicMaterial({ color: cfg.laserColor.enemy });
    this.playerBeams = this.instanced(this.tracerGeo, this.laserPlayerMat, Math.max(1, arms));
    this.enemyBeams = this.instanced(this.tracerGeo, this.laserEnemyMat, Math.max(1, arms));
    this.beamSparkAcc = 0;   // fractional sparks carried between frames

    const sparks = Math.max(cfg.sparksMin, Math.round(cfg.sparksMax * effectScale));
    this.sparkCap = sparks;
    this.sparkScale = effectScale;
    this.sparkGeo = new THREE.BoxGeometry(1, 1, 1);
    this.sparkMat = new THREE.MeshBasicMaterial({ color: cfg.sparkColor });
    this.sparks = this.instanced(this.sparkGeo, this.sparkMat, sparks);
    this.sp = new Float32Array(sparks * 3);   // positions
    this.sv = new Float32Array(sparks * 3);   // velocities
    this.sl = new Float32Array(sparks);       // life left (s)
    this.sparkCount = 0;

    // [C25] Defense: monster projectiles, coloured particles, smoke
    this.defense = sim.world?.defense ? this.buildDefense(DEFENSE_FX, cap, effectScale) : null;

    // [C85 fix] slot weapon ray traces (start, end, life, side) and EMP rings (centre, radius, life)
    const A = AUX_FX;
    this.auxCfg = A;
    this.rayCap = Math.max(A.rayMin, Math.round(A.rayMax * effectScale));
    this.rayPlayer = this.instanced(this.tracerGeo, this.laserPlayerMat, this.rayCap);
    this.rayEnemy = this.instanced(this.tracerGeo, this.laserEnemyMat, this.rayCap);
    this.rayPos = new Float32Array(this.rayCap * 6);
    this.rayLife = new Float32Array(this.rayCap);
    this.rayMine = new Uint8Array(this.rayCap);
    this.rayCount = 0;
    this.empCap = Math.max(A.empMin, Math.round(A.empMax * effectScale));
    this.empGeo = new THREE.RingGeometry(1 - A.empRingWidth, 1, A.empSegments);
    this.empGeo.rotateX(-Math.PI / 2);   // flat on the ground
    this.empMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, depthWrite: false,
      blending: THREE.AdditiveBlending, side: THREE.DoubleSide });
    this.empMesh = this.instanced(this.empGeo, this.empMat, this.empCap);
    for (let i = 0; i < this.empCap; i++) this.empMesh.setColorAt(i, _c.setRGB(0, 0, 0));   // instanceColor before the first draw
    this.empMesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    this.empColor = new THREE.Color(A.empColor);
    this.empPos = new Float32Array(this.empCap * 4);   // x, y, z, radius
    this.empLife = new Float32Array(this.empCap);
    this.empCount = 0;

    // [C123] Steelfront: projectiles that flew past their (reduced) range fall without damage (EV.SHOT_SPENT -> spentShot)
    this.spent = sim.world?.steelfront ? this.buildSpent(STEELFRONT_VIEW.spent, effectScale) : null;

    // [C88] GLB weapon effects (loads the models only when the effect density draws them)
    this.weaponFx = new WeaponFx(scene, sim);

    // own shots from the arm's barrel (block C10): mount of each side by the sign of its sim muzzle x
    this.ownOffsets = null;
    this.ownCos = 1; this.ownSin = 0; this.ownX = 0; this.ownZ = 0; this.convergeM = 1;
    const mounts = sim.player.def.mounts;
    this.leftMount = Math.max(0, mounts.findIndex((m) => m.muzzle.x < 0));
    this.rightMount = Math.max(0, mounts.findIndex((m) => m.muzzle.x >= 0));
    // [C121] other mechs' shots from their animated barrel (setMuzzleSource)
    this.muzzleSrc = null;
    this.otherConvergeM = 1;
  }

  /**
   * [C121] Source of animated muzzles of the other mechs: src.muzzleWorld(mechIndex, armIndex, out) -> false when not drawn
   * (MechsView). Their young tracers (straight shots; missiles keep the sim point) are offset from the sim spawn point to the barrel,
   * meeting the true path after convergeM of flight (as own shots). null = sim muzzle (as before C121).
   */
  setMuzzleSource(src, convergeM) {
    this.muzzleSrc = src ?? null;
    this.otherConvergeM = Math.max(1e-3, convergeM);
  }

  /**
   * [C121] Offset of another mech's straight shot at (x, y, z) (convergence share f): animated barrel - sim spawn point,
   * x f, into _mz. The arm = the mount on the spawn point's side of the owner's torso (as the own shots). False = none.
   */
  otherMuzzleOffset(p, x, y, z, f) {
    const mech = this.sim.mechs[p.owner];
    if (!mech || !mech.alive) return false;
    const yaw = mech.legYaw + mech.twist;
    const lateral = (p.sx - mech.x) * Math.cos(yaw) - (p.sz - mech.z) * Math.sin(yaw);   // + = right of the torso
    const arms = mech.arms;   // sim arms (mounts with a weapon; index = MechsView's arm index)
    let arm = -1;
    for (let i = 0; i < arms.length && arm < 0; i++) if ((arms[i].mount.muzzle.x < 0) === (lateral < 0)) arm = i;
    if (arm < 0 || !this.muzzleSrc.muzzleWorld(p.owner, arm, _mz)) return false;
    const h = Math.hypot(p.vx, p.vz);
    const sy = h > 1e-6 ? y - p.vy * (Math.hypot(x - p.sx, z - p.sz) / h) : y;   // spawn height of a straight shot
    _mz.set((_mz.x - p.sx) * f, (_mz.y - sy) * f, (_mz.z - p.sz) * f);
    return true;
  }

  /**
   * Own barrel offsets for this frame (ArenaView): offsets = Float32Array(mounts x 3), viewmodel muzzle - sim muzzle
   * (world m); the player's torso yaw and position decide which arm a tracer left (side of its spawn point).
   */
  setOwnMuzzles(offsets, torsoYaw, x, z, convergeM) {
    this.ownOffsets = offsets;
    this.ownCos = Math.cos(torsoYaw);
    this.ownSin = Math.sin(torsoYaw);
    this.ownX = x;
    this.ownZ = z;
    this.convergeM = Math.max(1e-3, convergeM);
  }

  instanced(geo, mat, cap) {
    const m = new THREE.InstancedMesh(geo, mat, cap);
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    m.count = 0;
    m.frustumCulled = false;
    this.scene.add(m);
    return m;
  }

  /** [C123] Pool of falling spent projectiles (cfg = STEELFRONT_VIEW.spent; count x the effect density, at least 1) */
  buildSpent(cfg, effectScale) {
    const cap = Math.max(1, Math.round(cfg.max * effectScale));
    const mat = new THREE.MeshBasicMaterial({ color: cfg.color });
    return { cfg, cap, mat, mesh: this.instanced(this.sparkGeo, mat, cap),
      pos: new Float32Array(cap * 3), vel: new Float32Array(cap * 3), life: new Float32Array(cap),
      ground: new Float32Array(cap),   // (round 2) floor under the end point (a bunker's sunken floor / ramp: groundAt)
      count: 0 };
  }

  /**
   * [C123] A projectile past its range (EV.SHOT_SPENT: end x / y / z, velocity u = vx, c = vy, v = vz) falls under gravity
   * with STEELFRONT_VIEW.spent.speedShare of its speed, a few sparks where it lands; nothing outside Steelfront / pool full
   */
  spentShot(x, y, z, vx, vy, vz) {
    const s = this.spent;
    if (!s || s.count >= s.cap) return;
    const k = s.count++;
    const sh = s.cfg.speedShare;
    s.pos[k * 3] = x; s.pos[k * 3 + 1] = y; s.pos[k * 3 + 2] = z;
    s.vel[k * 3] = vx * sh; s.vel[k * 3 + 1] = vy * sh; s.vel[k * 3 + 2] = vz * sh;
    s.life[k] = s.cfg.maxSeconds;
    s.ground[k] = groundAt(this.sim.world.arena, x, z);
  }

  updateSpent(dt) {
    const s = this.spent;
    const c = s.cfg;
    let i = 0;
    while (i < s.count) {
      s.life[i] -= dt;
      s.vel[i * 3 + 1] -= c.gravity * dt;
      s.pos[i * 3] += s.vel[i * 3] * dt;
      s.pos[i * 3 + 1] += s.vel[i * 3 + 1] * dt;
      s.pos[i * 3 + 2] += s.vel[i * 3 + 2] * dt;
      const landed = s.pos[i * 3 + 1] <= s.ground[i];
      if (landed || s.life[i] <= 0) {
        if (landed) this.burst(s.pos[i * 3], s.ground[i], s.pos[i * 3 + 2], c.puffSparks);
        const last = --s.count;   // swap-remove
        if (i !== last) {
          for (let a = 0; a < 3; a++) { s.pos[i * 3 + a] = s.pos[last * 3 + a]; s.vel[i * 3 + a] = s.vel[last * 3 + a]; }
          s.life[i] = s.life[last];
          s.ground[i] = s.ground[last];
        }
        continue;
      }
      _m.makeScale(c.size, c.size, c.size);
      _m.setPosition(s.pos[i * 3], s.pos[i * 3 + 1], s.pos[i * 3 + 2]);
      s.mesh.setMatrixAt(i, _m);
      i++;
    }
    s.mesh.count = s.count;
    if (s.count) s.mesh.instanceMatrix.needsUpdate = true;
  }

  /** [C25] Pools of the Defense mode (cfg = DEFENSE_FX, cap = projectile pool size) */
  buildDefense(cfg, cap, effectScale) {
    const d = { cfg };
    d.blobGeo = new THREE.IcosahedronGeometry(0.5, 0);
    d.acidMat = new THREE.MeshBasicMaterial({ color: cfg.acidColor });
    d.plasmaMat = new THREE.MeshBasicMaterial({ color: cfg.plasmaColor });
    d.acid = this.instanced(d.blobGeo, d.acidMat, cap);
    d.plasma = this.instanced(d.blobGeo, d.plasmaMat, cap);
    // coloured particles (ichor / glow): position, velocity, life, size per particle; colour in the instance colour
    const n = Math.max(cfg.ichorMin, Math.round(cfg.ichorMax * effectScale));
    d.splatMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    d.splat = this.instanced(this.sparkGeo, d.splatMat, n);
    for (let i = 0; i < n; i++) d.splat.setColorAt(i, _c.setRGB(1, 1, 1));   // instanceColor exists before the first draw
    d.splat.instanceColor.setUsage(THREE.DynamicDrawUsage);
    d.splatCap = n;
    d.splatCount = 0;
    d.pp = new Float32Array(n * 3);
    d.pv = new Float32Array(n * 3);
    d.pl = new Float32Array(n);
    d.ps = new Float32Array(n);
    d.pc = new Float32Array(n * 3);
    // smoke
    const s = Math.max(cfg.smokeMin, Math.round(cfg.smokeMax * effectScale));
    d.smokeGeo = new THREE.PlaneGeometry(1, 1);
    d.smokeMat = new THREE.ShaderMaterial({
      uniforms: {
        uColor: { value: new THREE.Color(cfg.smokeColor) },
        uOpacity: { value: cfg.smokeOpacity },
        uSoft: { value: cfg.smokeSoftEdge },
        uLumps: { value: cfg.smokeLumps },
      },
      vertexShader: SMOKE_VERT, fragmentShader: SMOKE_FRAG, transparent: true, depthWrite: false,
    });
    d.smoke = this.instanced(d.smokeGeo, d.smokeMat, s);
    for (let i = 0; i < s; i++) d.smoke.setColorAt(i, _c.setRGB(0, 0, 0));   // instanceColor exists before the first draw
    d.smoke.instanceColor.setUsage(THREE.DynamicDrawUsage);
    d.sr = new Float32Array(s);   // pattern seed per puff
    d.smokeCap = s;
    d.smokeCount = 0;
    d.sp = new Float32Array(s * 3);
    d.sv = new Float32Array(s * 3);
    d.sl = new Float32Array(s);
    d.ss = new Float32Array(s);
    if (cfg.fluid) this.buildFluid(d, cfg.fluid, effectScale);   // [C132]
    return d;
  }

  /**
   * [C132] Fluid of the Monster Hunter giants (DEFENSE_FX.fluid): drops (one pool, two batches: plain / additive glow)
   * and pools on the ground (one batch, own shader). Counts x the effect density.
   */
  buildFluid(d, F, effectScale) {
    const n = Math.max(F.dropMin, Math.round(F.dropMax * effectScale));
    d.dropGeo = new THREE.IcosahedronGeometry(0.5, F.dropDetail);   // [C132 QA V1] rounder drops
    d.dropMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    d.dropGlowMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, depthWrite: false,
      blending: THREE.AdditiveBlending });
    d.drops = this.instanced(d.dropGeo, d.dropMat, n);
    d.dropsGlow = this.instanced(d.dropGeo, d.dropGlowMat, n);
    for (const mesh of [d.drops, d.dropsGlow]) {
      for (let i = 0; i < n; i++) mesh.setColorAt(i, _c.setRGB(1, 1, 1));   // instanceColor before the first draw
      mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    }
    d.dropCap = n;
    d.dropCount = 0;
    d.dp = new Float32Array(n * 3);   // position
    d.dv = new Float32Array(n * 3);   // velocity
    d.dl = new Float32Array(n);       // life left (s)
    d.dL = new Float32Array(n);       // life at birth
    d.ds = new Float32Array(n);       // size
    d.dg = new Float32Array(n);       // gravity
    d.dy = new Float32Array(n);       // floor (dies there)
    d.dc = new Float32Array(n * 3);   // colour (linear)
    d.dk = new Float32Array(n);       // [C132 QA V1] halo strength (glow, 0 = none): an additive halo round the core
    // pools
    const p = Math.max(F.poolMin, Math.round(F.poolMax * effectScale));
    d.poolGeo = new THREE.CircleGeometry(1, F.poolSegments).rotateX(-Math.PI / 2);
    d.poolMat = new THREE.ShaderMaterial({
      uniforms: { uOpacity: { value: F.poolOpacity }, uLumps: { value: F.poolLumps } },
      vertexShader: POOL_VERT, fragmentShader: POOL_FRAG, transparent: true, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    });
    d.poolAttr = new THREE.InstancedBufferAttribute(new Float32Array(p * 2), 2);
    d.poolAttr.setUsage(THREE.DynamicDrawUsage);
    d.poolGeo.setAttribute('aPool', d.poolAttr);
    d.pools = this.instanced(d.poolGeo, d.poolMat, p);
    for (let i = 0; i < p; i++) d.pools.setColorAt(i, _c.setRGB(0, 0, 0));
    d.pools.instanceColor.setUsage(THREE.DynamicDrawUsage);
    d.pools.renderOrder = -1;
    d.poolCap = p;
    d.poolCount = 0;
    d.qp = new Float32Array(p * 3);   // centre
    d.qr = new Float32Array(p);       // full radius
    d.qa = new Float32Array(p);       // age (s)
    d.qg = new Float32Array(p);       // grow time (s)
    d.ql = new Float32Array(p);       // whole life (s)
    d.qs = new Float32Array(p);       // pattern seed
    d.qc = new Float32Array(p * 3);   // colour
    d.fluidCfg = F;
  }

  /**
   * [C132] Drops of a fluid (internal): n (already scaled) at (x, y, z), going out along (dx, dz) (0, 0 = all round) with
   * the spread; colour (THREE.Color, copied), glow 0..1 (>= glowFrom: additive), size, speed, up, gravity, life, floor y
   */
  addDrops(x, y, z, n, color, glow, glowFrom, size, speed, up, gravity, life, floorY, dx, dz) {
    const d = this.defense;
    const F = d.fluidCfg;
    const rng = this.rng;
    const halo = glow >= glowFrom ? glow : 0;
    // [C132 QA V1] the core keeps the fluid's colour (normal blend, brightest channel capped at coreMax: no clipping to
    // white over the bright Venus sky); glowing fluid lights up with a weaker additive halo round it (updateFluid)
    const top = Math.max(color.r, color.g, color.b, 1e-3);
    const gain = Math.min(1 + halo * F.coreGain, F.coreMax / top);
    for (let i = 0; i < n; i++) {
      if (d.dropCount >= d.dropCap) return;
      const k = d.dropCount++;
      const out = speed * (0.4 + rng.next() * 0.6);
      const sp = speed * F.spreadShare;
      d.dp[k * 3] = x; d.dp[k * 3 + 1] = y; d.dp[k * 3 + 2] = z;
      d.dv[k * 3] = dx * out + (rng.next() - 0.5) * 2 * sp;
      d.dv[k * 3 + 1] = up * (0.3 + rng.next());
      d.dv[k * 3 + 2] = dz * out + (rng.next() - 0.5) * 2 * sp;
      d.dl[k] = d.dL[k] = life * (0.5 + rng.next() * 0.5);
      d.ds[k] = size * (0.5 + rng.next() * 0.9);
      d.dg[k] = gravity;
      d.dy[k] = floorY;
      d.dc[k * 3] = color.r * gain; d.dc[k * 3 + 1] = color.g * gain; d.dc[k * 3 + 2] = color.b * gain;
      d.dk[k] = halo;
    }
  }

  /**
   * [C132] A spray of fluid at a hit: n drops (x the effect density) at (x, y, z) going out along (dx, dz) (unit, from the
   * body; 0, 0 = all round), fluid = { color: THREE.Color, kind: FLUID_KIND, glow 0..1 }, sizeMul x the drop size.
   * Lava adds sparks and a smoke puff (sparks / smoke = their counts). floorY = where the drops die (ground / water).
   */
  fluidHit(x, y, z, n, fluid, sizeMul = 1, dx = 0, dz = 0, floorY = 0, sparks = 0, smoke = 0, glowFrom = 0.3) {
    const d = this.defense;
    if (!d?.fluidCfg) return;
    const F = d.fluidCfg;
    const count = Math.max(1, Math.round(n * this.sparkScale));
    const sq = Math.sqrt(sizeMul);
    this.addDrops(x, y, z, count, fluid.color, fluid.glow, glowFrom, F.dropSize * sizeMul, F.dropSpeed * sq,
      F.dropUp * sq, F.dropGravity, F.dropSeconds, floorY, dx, dz);
    if (fluid.kind === FLUID_KIND.lava) {
      if (sparks > 0) this.burst(x, y, z, sparks);
      if (smoke > 0) this.smoke(x, y, z, smoke, sizeMul);
    }
  }

  /** [C132] n bubbles (x the effect density) bursting on the water at (x, y, z) over a radius r (m), sizeMul x their size */
  fluidBubbles(x, y, z, n, r, sizeMul = 1) {
    const d = this.defense;
    if (!d?.fluidCfg) return;
    const F = d.fluidCfg;
    const count = Math.max(1, Math.round(n * this.sparkScale));
    _c.setHex(F.bubbleColor);
    for (let i = 0; i < count; i++) {
      const a = this.rng.next() * Math.PI * 2, rr = Math.sqrt(this.rng.next()) * r;
      this.addDrops(x + Math.cos(a) * rr, y, z + Math.sin(a) * rr, 1, _c, 0, 1, F.bubbleSize * sizeMul, 0,
        F.bubbleUp * Math.sqrt(sizeMul), F.bubbleGravity, F.bubbleSeconds, y - 1, 0, 0);
    }
  }

  /**
   * [C132] A pool of fluid at (x, y, z) growing to radius r over growSeconds, staying seconds in all (fading out over
   * DEFENSE_FX.fluid.poolFadeSeconds at the end); color THREE.Color (copied), glow 0..1. The oldest pool gives way.
   */
  fluidPool(x, y, z, r, color, glow, growSeconds, seconds) {
    const d = this.defense;
    if (!d?.fluidCfg || !(r > 0) || !(seconds > 0)) return;
    const F = d.fluidCfg;
    let k = d.poolCount;
    if (k >= d.poolCap) {   // the oldest (largest age share) makes room
      k = 0;
      for (let i = 1; i < d.poolCount; i++) if (d.qa[i] / d.ql[i] > d.qa[k] / d.ql[k]) k = i;
    } else d.poolCount++;
    const gain = Math.min(1 + glow * F.poolGlowGain,   // [C132 QA V1] brightest channel capped (no white pools)
      F.coreMax / Math.max(color.r, color.g, color.b, 1e-3));
    d.qp[k * 3] = x; d.qp[k * 3 + 1] = y; d.qp[k * 3 + 2] = z;
    d.qr[k] = r; d.qa[k] = 0; d.qg[k] = Math.max(1e-3, growSeconds); d.ql[k] = seconds; d.qs[k] = this.rng.next();
    d.qc[k * 3] = color.r * gain; d.qc[k * 3 + 1] = color.g * gain; d.qc[k * 3 + 2] = color.b * gain;
  }

  /** [C132] Drops and pools of this frame (swap-remove of the dead ones) */
  updateFluid(dt) {
    const d = this.defense;
    const F = d.fluidCfg;
    const dp = d.dp, dv = d.dv, dl = d.dl;
    let i = 0, np = 0, ng = 0;
    while (i < d.dropCount) {
      dl[i] -= dt;
      dv[i * 3 + 1] -= d.dg[i] * dt;
      dp[i * 3] += dv[i * 3] * dt;
      dp[i * 3 + 1] += dv[i * 3 + 1] * dt;
      dp[i * 3 + 2] += dv[i * 3 + 2] * dt;
      if (dl[i] <= 0 || dp[i * 3 + 1] < d.dy[i]) {
        const last = --d.dropCount;
        if (i !== last) {
          for (let a = 0; a < 3; a++) { dp[i * 3 + a] = dp[last * 3 + a]; dv[i * 3 + a] = dv[last * 3 + a]; d.dc[i * 3 + a] = d.dc[last * 3 + a]; }
          dl[i] = dl[last]; d.dL[i] = d.dL[last]; d.ds[i] = d.ds[last]; d.dg[i] = d.dg[last]; d.dy[i] = d.dy[last];
          d.dk[i] = d.dk[last];
        }
        continue;
      }
      const vx = dv[i * 3], vy = dv[i * 3 + 1], vz = dv[i * 3 + 2];
      const speed = Math.sqrt(vx * vx + vy * vy + vz * vz);
      const size = d.ds[i] * Math.min(1, dl[i] / (d.dL[i] * 0.4));
      _p.set(dp[i * 3], dp[i * 3 + 1], dp[i * 3 + 2]);
      if (speed > 1e-3) { _d.set(vx / speed, vy / speed, vz / speed); _q.setFromUnitVectors(Z_AXIS, _d); } else _q.identity();
      _s.set(size, size, size * (1 + speed * F.dropStretch));
      _m.compose(_p, _q, _s);
      _c.setRGB(d.dc[i * 3], d.dc[i * 3 + 1], d.dc[i * 3 + 2]);
      d.drops.setMatrixAt(np, _m); d.drops.setColorAt(np++, _c);   // [C132 QA V1] every drop: a coloured core
      if (d.dk[i] > 0) {   // glowing fluid: + a bigger, weaker additive halo (colour x glow x haloShare)
        _s.multiplyScalar(F.haloScale);
        _m.compose(_p, _q, _s);
        _c.multiplyScalar(d.dk[i] * F.haloShare);
        d.dropsGlow.setMatrixAt(ng, _m); d.dropsGlow.setColorAt(ng++, _c);
      }
      i++;
    }
    d.drops.count = np;
    d.dropsGlow.count = ng;
    if (np) { d.drops.instanceMatrix.needsUpdate = true; d.drops.instanceColor.needsUpdate = true; }
    if (ng) { d.dropsGlow.instanceMatrix.needsUpdate = true; d.dropsGlow.instanceColor.needsUpdate = true; }

    const pa = d.poolAttr.array;
    i = 0;
    while (i < d.poolCount) {
      d.qa[i] += dt;
      if (d.qa[i] >= d.ql[i]) {
        const last = --d.poolCount;
        if (i !== last) {
          for (let a = 0; a < 3; a++) { d.qp[i * 3 + a] = d.qp[last * 3 + a]; d.qc[i * 3 + a] = d.qc[last * 3 + a]; }
          d.qr[i] = d.qr[last]; d.qa[i] = d.qa[last]; d.qg[i] = d.qg[last]; d.ql[i] = d.ql[last]; d.qs[i] = d.qs[last];
        }
        continue;
      }
      const g = Math.min(1, d.qa[i] / d.qg[i]);
      const r = d.qr[i] * (1 - (1 - g) * (1 - g));   // fast at first, slowing (it spreads)
      _m.makeScale(r, 1, r);
      _m.setPosition(d.qp[i * 3], d.qp[i * 3 + 1], d.qp[i * 3 + 2]);
      d.pools.setMatrixAt(i, _m);
      d.pools.setColorAt(i, _c.setRGB(d.qc[i * 3], d.qc[i * 3 + 1], d.qc[i * 3 + 2]));
      pa[i * 2] = Math.min(1, (d.ql[i] - d.qa[i]) / F.poolFadeSeconds);
      pa[i * 2 + 1] = d.qs[i];
      i++;
    }
    d.pools.count = d.poolCount;
    if (d.poolCount) { d.pools.instanceMatrix.needsUpdate = true; d.pools.instanceColor.needsUpdate = true; d.poolAttr.needsUpdate = true; }
  }

  /**
   * [C25] n coloured particles at (x, y, z) (n x the effect density): ichor of monsters, portal / fire glow.
   * color = THREE.Color (copied), sizeMul / speedMul scale the particle and its spread (a boss bursts bigger)
   */
  splat(x, y, z, n, color, sizeMul = 1, speedMul = sizeMul) {
    const d = this.defense;
    if (!d) return;
    const c = d.cfg;
    const rng = this.rng;
    const count = Math.max(1, Math.round(n * this.sparkScale));
    const speed = c.ichorSpeed * Math.sqrt(speedMul);
    for (let i = 0; i < count; i++) {
      if (d.splatCount >= d.splatCap) return;
      const k = d.splatCount++;
      d.pp[k * 3] = x; d.pp[k * 3 + 1] = y; d.pp[k * 3 + 2] = z;
      d.pv[k * 3] = (rng.next() - 0.5) * 2 * speed;
      d.pv[k * 3 + 1] = c.ichorUp * (0.4 + rng.next()) * Math.sqrt(speedMul);
      d.pv[k * 3 + 2] = (rng.next() - 0.5) * 2 * speed;
      d.pl[k] = c.ichorSeconds * (0.5 + rng.next() * 0.5);
      d.ps[k] = c.ichorSize * sizeMul * (0.6 + rng.next() * 0.8);
      d.pc[k * 3] = color.r; d.pc[k * 3 + 1] = color.g; d.pc[k * 3 + 2] = color.b;
    }
  }

  /** [C25] n smoke puffs at (x, y, z) (n x the effect density, at least one) */
  smoke(x, y, z, n, sizeMul = 1) {
    const d = this.defense;
    if (!d) return;
    const c = d.cfg;
    const rng = this.rng;
    const count = Math.max(1, Math.round(n * this.sparkScale));
    for (let i = 0; i < count; i++) {
      if (d.smokeCount >= d.smokeCap) return;
      const k = d.smokeCount++;
      d.sp[k * 3] = x; d.sp[k * 3 + 1] = y; d.sp[k * 3 + 2] = z;
      d.sv[k * 3] = (rng.next() - 0.5) * 2 * c.smokeDrift;
      d.sv[k * 3 + 1] = c.smokeRise * (0.6 + rng.next() * 0.8);
      d.sv[k * 3 + 2] = (rng.next() - 0.5) * 2 * c.smokeDrift;
      d.sl[k] = c.smokeSeconds * (0.6 + rng.next() * 0.4);
      d.ss[k] = c.smokeSize * sizeMul * (0.7 + rng.next() * 0.6);
      d.sr[k] = rng.next();
    }
  }

  /** [C25] Coloured particles and smoke of this frame (swap-remove of the dead ones, like the sparks) */
  updateDefense(dt) {
    const d = this.defense;
    const c = d.cfg;
    const pp = d.pp, pv = d.pv, pl = d.pl, ps = d.ps, pc = d.pc;
    let i = 0;
    while (i < d.splatCount) {
      pl[i] -= dt;
      if (pl[i] <= 0) {
        const last = --d.splatCount;
        if (i !== last) {
          for (let a = 0; a < 3; a++) { pp[i * 3 + a] = pp[last * 3 + a]; pv[i * 3 + a] = pv[last * 3 + a]; pc[i * 3 + a] = pc[last * 3 + a]; }
          pl[i] = pl[last]; ps[i] = ps[last];
        }
        continue;
      }
      pv[i * 3 + 1] -= c.ichorGravity * dt;
      pp[i * 3] += pv[i * 3] * dt;
      pp[i * 3 + 1] = Math.max(0, pp[i * 3 + 1] + pv[i * 3 + 1] * dt);
      pp[i * 3 + 2] += pv[i * 3 + 2] * dt;
      const size = ps[i] * Math.min(1, pl[i] / (c.ichorSeconds * 0.4));
      _m.makeScale(size, size, size);
      _m.setPosition(pp[i * 3], pp[i * 3 + 1], pp[i * 3 + 2]);
      d.splat.setMatrixAt(i, _m);
      d.splat.setColorAt(i, _c.setRGB(pc[i * 3], pc[i * 3 + 1], pc[i * 3 + 2]));
      i++;
    }
    d.splat.count = d.splatCount;
    if (d.splatCount) { d.splat.instanceMatrix.needsUpdate = true; d.splat.instanceColor.needsUpdate = true; }

    const sp = d.sp, sv = d.sv, sl = d.sl, ss = d.ss, sr = d.sr;
    i = 0;
    while (i < d.smokeCount) {
      sl[i] -= dt;
      if (sl[i] <= 0) {
        const last = --d.smokeCount;
        if (i !== last) {
          for (let a = 0; a < 3; a++) { sp[i * 3 + a] = sp[last * 3 + a]; sv[i * 3 + a] = sv[last * 3 + a]; }
          sl[i] = sl[last]; ss[i] = ss[last]; sr[i] = sr[last];
        }
        continue;
      }
      sp[i * 3] += sv[i * 3] * dt;
      sp[i * 3 + 1] += sv[i * 3 + 1] * dt;
      sp[i * 3 + 2] += sv[i * 3 + 2] * dt;
      const t = 1 - sl[i] / c.smokeSeconds;                 // 0 at birth .. ~1 at the end
      const size = ss[i] * c.smokeQuadScale * (1 + c.smokeGrow * t);   // keeps growing; fades out instead of shrinking
      const fade = Math.min(1, t / c.smokeFadeIn) * Math.min(1, sl[i] / (c.smokeSeconds * c.smokeFadeOut));
      _m.makeScale(size, size, size);
      _m.setPosition(sp[i * 3], sp[i * 3 + 1], sp[i * 3 + 2]);
      d.smoke.setMatrixAt(i, _m);
      d.smoke.setColorAt(i, _c.setRGB(fade, sr[i], 0));
      i++;
    }
    d.smoke.count = d.smokeCount;
    if (d.smokeCount) { d.smoke.instanceMatrix.needsUpdate = true; d.smoke.instanceColor.needsUpdate = true; }
  }

  /** [C85 fix] A slot ray's trace from (sx, sy, sz) to (ex, ey, ez); mine = the player's side (laser colour) */
  auxRay(sx, sy, sz, ex, ey, ez, mine) {
    if (this.rayCount >= this.rayCap) return;
    const k = this.rayCount++;
    const p = this.rayPos;
    p[k * 6] = sx; p[k * 6 + 1] = sy; p[k * 6 + 2] = sz; p[k * 6 + 3] = ex; p[k * 6 + 4] = ey; p[k * 6 + 5] = ez;
    this.rayLife[k] = this.auxCfg.raySeconds;
    this.rayMine[k] = mine ? 1 : 0;
  }

  /** [C85 fix] An EMP blast's ring at (x, y, z) growing to `radius` m */
  empRing(x, y, z, radius) {
    if (this.empCount >= this.empCap || !(radius > 0)) return;
    const k = this.empCount++;
    const p = this.empPos;
    p[k * 4] = x; p[k * 4 + 1] = y; p[k * 4 + 2] = z; p[k * 4 + 3] = radius;
    this.empLife[k] = this.auxCfg.empSeconds;
  }

  /** [C85 fix] Ray traces and EMP rings of this frame (swap-remove of the dead ones, like the sparks) */
  updateAux(dt) {
    const A = this.auxCfg;
    const rp = this.rayPos, rl = this.rayLife, rm = this.rayMine;
    let i = 0, np = 0, ne = 0;
    while (i < this.rayCount) {
      rl[i] -= dt;
      if (rl[i] <= 0) {
        const last = --this.rayCount;
        if (i !== last) {
          for (let a = 0; a < 6; a++) rp[i * 6 + a] = rp[last * 6 + a];
          rl[i] = rl[last]; rm[i] = rm[last];
        }
        continue;
      }
      const o = i * 6;
      _d.set(rp[o + 3] - rp[o], rp[o + 4] - rp[o + 1], rp[o + 5] - rp[o + 2]);
      const len = _d.length();
      if (len > 0) {
        _d.multiplyScalar(1 / len);
        _p.set((rp[o] + rp[o + 3]) * 0.5, (rp[o + 1] + rp[o + 4]) * 0.5, (rp[o + 2] + rp[o + 5]) * 0.5);
        _q.setFromUnitVectors(Z_AXIS, _d);
        const w = A.rayWidth * Math.min(1, rl[i] / A.raySeconds);   // thins out as it fades
        _s.set(w, w, len);
        _m.compose(_p, _q, _s);
        if (rm[i]) this.rayPlayer.setMatrixAt(np++, _m); else this.rayEnemy.setMatrixAt(ne++, _m);
      }
      i++;
    }
    this.rayPlayer.count = np;
    this.rayEnemy.count = ne;
    if (np) this.rayPlayer.instanceMatrix.needsUpdate = true;
    if (ne) this.rayEnemy.instanceMatrix.needsUpdate = true;

    const ep = this.empPos, el = this.empLife;
    i = 0;
    while (i < this.empCount) {
      el[i] -= dt;
      if (el[i] <= 0) {
        const last = --this.empCount;
        if (i !== last) {
          for (let a = 0; a < 4; a++) ep[i * 4 + a] = ep[last * 4 + a];
          el[i] = el[last];
        }
        continue;
      }
      const fade = el[i] / A.empSeconds;          // 1 at the blast .. 0
      const r = ep[i * 4 + 3] * (1 - fade * fade); // grows fast, slows at the edge
      _m.makeScale(r, 1, r);
      _m.setPosition(ep[i * 4], ep[i * 4 + 1], ep[i * 4 + 2]);
      this.empMesh.setMatrixAt(i, _m);
      this.empMesh.setColorAt(i, _c.copy(this.empColor).multiplyScalar(fade));   // additive: black = invisible
      i++;
    }
    this.empMesh.count = this.empCount;
    if (this.empCount) { this.empMesh.instanceMatrix.needsUpdate = true; this.empMesh.instanceColor.needsUpdate = true; }
  }

  /** n sparks at (x, y, z) (n is scaled by the effect density) */
  burst(x, y, z, n) {
    const c = this.cfg;
    const count = Math.max(1, Math.round(n * this.sparkScale));
    for (let i = 0; i < count; i++) {
      if (this.sparkCount >= this.sparkCap) return;
      const k = this.sparkCount++;
      this.sp[k * 3] = x; this.sp[k * 3 + 1] = y; this.sp[k * 3 + 2] = z;
      const rng = this.rng;
      this.sv[k * 3] = (rng.next() - 0.5) * c.sparkSpread * c.sparkSpeed;
      this.sv[k * 3 + 1] = c.sparkUp * (c.sparkUpMinShare + rng.next());
      this.sv[k * 3 + 2] = (rng.next() - 0.5) * c.sparkSpread * c.sparkSpeed;
      this.sl[k] = c.sparkSeconds * (c.sparkLifeMinShare + rng.next() * (1 - c.sparkLifeMinShare));
    }
  }

  /**
   * [C88] Sparks beside an effect: n (as burst) when no GLB effect was drawn, n x WEAPON_FX.sparksWithGlb when it was
   * (none when that share rounds to 0)
   */
  burstWith(x, y, z, n, glb) {
    if (!glb) { this.burst(x, y, z, n); return; }
    const k = Math.round(n * WEAPON_FX.sparksWithGlb);
    if (k > 0) this.burst(x, y, z, k);
  }

  clear() {
    this.weaponFx.clear();   // [C88]
    this.sparkCount = 0;
    this.sparks.count = 0;
    this.playerTracers.count = 0;
    this.enemyTracers.count = 0;
    this.playerMissiles.count = 0;
    this.enemyMissiles.count = 0;
    this.playerBeams.count = 0;
    this.enemyBeams.count = 0;
    this.beamSparkAcc = 0;
    this.rayCount = 0; this.rayPlayer.count = 0; this.rayEnemy.count = 0;   // [C85 fix]
    this.empCount = 0; this.empMesh.count = 0;
    if (this.spent) { this.spent.count = 0; this.spent.mesh.count = 0; }   // [C123]
    const d = this.defense;
    if (d) {
      d.acid.count = 0; d.plasma.count = 0;
      d.splatCount = 0; d.splat.count = 0;
      d.smokeCount = 0; d.smoke.count = 0;
      if (d.fluidCfg) {   // [C132]
        d.dropCount = 0; d.drops.count = 0; d.dropsGlow.count = 0;
        d.poolCount = 0; d.pools.count = 0;
      }
    }
  }

  update(dt, alpha) {
    this.weaponFx.begin(dt);   // [C88]
    this.updateTracers(alpha);
    this.updateBeams(dt);
    this.updateSparks(dt);
    this.updateAux(dt);   // [C85 fix]
    if (this.defense) this.updateDefense(dt);
    if (this.defense?.fluidCfg) this.updateFluid(dt);   // [C132]
    if (this.spent) this.updateSpent(dt);   // [C123]
    this.weaponFx.end();       // [C88] GLB items, flames, held beam flashes, clip pool
  }

  /** Laser beams of every mech (sim arm.beam* of the last tick) + sparks at the beam ends */
  updateBeams(dt) {
    const c = this.cfg;
    const mechs = this.sim.mechs;
    const myTeam = this.sim.player.team;
    const me = this.sim.playerIndex;
    const off = this.ownOffsets;
    let np = 0, ne = 0;
    this.beamSparkAcc += c.laserSparksPerSec * dt;
    const sparks = Math.floor(this.beamSparkAcc);
    let sparked = false;
    for (let i = 0; i < mechs.length; i++) {
      const m = mechs[i];
      for (let k = 0; k < m.arms.length; k++) {
        const a = m.arms[k];
        if (!a.beamOn) continue;
        let bsx = a.beamSX, bsy = a.beamSY, bsz = a.beamSZ;
        if (i === me && off) {   // own beam starts at the arm's barrel
          const o = a.mount.index * 3;
          bsx += off[o]; bsy += off[o + 1]; bsz += off[o + 2];
        }
        _d.set(a.beamX - bsx, a.beamY - bsy, a.beamZ - bsz);
        const len = _d.length();
        if (len <= 0) continue;
        // [C88] GLB beam (+ held flash / impact): the sparks stay, the box not
        if (this.weaponFx.armBeam(i, k, i === me, bsx, bsy, bsz, a.beamX, a.beamY, a.beamZ, a.beamHit >= 0)) {
          if (sparks > 0 && a.beamHit >= 0) { this.burst(a.beamX, a.beamY, a.beamZ, sparks); sparked = true; }
          continue;
        }
        _d.multiplyScalar(1 / len);
        _p.set((bsx + a.beamX) * 0.5, (bsy + a.beamY) * 0.5, (bsz + a.beamZ) * 0.5);
        _q.setFromUnitVectors(Z_AXIS, _d);
        _s.set(c.laserWidth, c.laserWidth, len);
        _m.compose(_p, _q, _s);
        if (m.team === myTeam) this.playerBeams.setMatrixAt(np++, _m);
        else this.enemyBeams.setMatrixAt(ne++, _m);
        if (sparks > 0 && a.beamHit >= 0) { this.burst(a.beamX, a.beamY, a.beamZ, sparks); sparked = true; }
      }
    }
    if (sparks > 0) this.beamSparkAcc -= sparks;
    if (!sparked && this.beamSparkAcc > 1) this.beamSparkAcc = 1;   // no beam on a body: do not save up a burst
    this.playerBeams.count = np;
    this.enemyBeams.count = ne;
    if (np) this.playerBeams.instanceMatrix.needsUpdate = true;
    if (ne) this.enemyBeams.instanceMatrix.needsUpdate = true;
  }

  updateTracers(alpha) {
    const pool = this.sim.projectiles;
    const c = this.cfg;
    const myTeam = this.sim.player.team;
    const meIndex = this.sim.playerIndex;
    const off = this.ownOffsets;
    const dfx = this.defense;
    let np = 0, ne = 0, mp = 0, me = 0, na = 0, npl = 0;
    for (let i = 0; i < pool.count; i++) {
      const p = pool.list[i];
      const speed = Math.sqrt(p.vx * p.vx + p.vy * p.vy + p.vz * p.vz);
      if (speed <= 0) continue;
      _d.set(p.vx / speed, p.vy / speed, p.vz / speed);
      // [C25] monster projectiles: glowing blobs of their own colour, centred on the projectile
      if (dfx && (p.kind === WEAPON_KIND.acid || p.kind === WEAPON_KIND.plasma)) {
        const acid = p.kind === WEAPON_KIND.acid;
        const dc = dfx.cfg;
        const len = acid ? dc.acidLength : dc.plasmaLength;
        const w = acid ? dc.acidWidth : dc.plasmaWidth;
        _p.set(lerp(p.px, p.x, alpha), lerp(p.py, p.y, alpha), lerp(p.pz, p.z, alpha));
        _q.setFromUnitVectors(Z_AXIS, _d);
        _s.set(w, w, len);
        _m.compose(_p, _q, _s);
        if (acid) dfx.acid.setMatrixAt(na++, _m); else dfx.plasma.setMatrixAt(npl++, _m);
        this.weaponFx.track(p);   // [C88 review V3] its hits: no mech weapon's GLB impact
        continue;
      }
      const missile = p.kind === WEAPON_KIND.missile;
      // mech weapons by kind; turret shots (owner -1) have their own length
      const len = missile ? c.missileLength
        : p.owner >= 0 ? this.lengthByKind[p.kind] ?? c.tracerLength.projectile : c.tracerLength.enemy;
      const w = missile ? c.missileWidth : c.tracerWidth;
      let x = lerp(p.px, p.x, alpha), y = lerp(p.py, p.y, alpha), z = lerp(p.pz, p.z, alpha);
      if (off && p.owner === meIndex) {
        // own shot: from the arm's barrel, meeting the true path after convergeM of flight
        const f = 1 - Math.hypot(x - p.sx, z - p.sz) / this.convergeM;
        if (f > 0) {
          const lateral = (p.sx - this.ownX) * this.ownCos - (p.sz - this.ownZ) * this.ownSin;   // + = right of the torso
          const o = (lateral < 0 ? this.leftMount : this.rightMount) * 3;
          x += off[o] * f; y += off[o + 1] * f; z += off[o + 2] * f;
        }
      } else if (this.muzzleSrc && !missile && p.owner >= 0 && p.owner !== meIndex) {
        // [C121] another mech's shot: from its animated barrel (view only; the sim path is unchanged)
        const f = 1 - Math.hypot(x - p.sx, z - p.sz) / this.otherConvergeM;
        if (f > 0 && this.otherMuzzleOffset(p, x, y, z, f)) { x += _mz.x; y += _mz.y; z += _mz.z; }
      }
      if (this.weaponFx.projectile(p, x, y, z, _d.x, _d.y, _d.z, speed)) continue;   // [C88] GLB model (or flame: hidden)
      _p.set(x - _d.x * len * 0.5, y - _d.y * len * 0.5, z - _d.z * len * 0.5);
      _q.setFromUnitVectors(Z_AXIS, _d);
      _s.set(w, w, len);
      _m.compose(_p, _q, _s);
      const mine = p.team === myTeam;
      if (missile) {
        if (mine) this.playerMissiles.setMatrixAt(mp++, _m); else this.enemyMissiles.setMatrixAt(me++, _m);
      } else if (mine) this.playerTracers.setMatrixAt(np++, _m);
      else this.enemyTracers.setMatrixAt(ne++, _m);
    }
    this.playerTracers.count = np;
    this.enemyTracers.count = ne;
    this.playerMissiles.count = mp;
    this.enemyMissiles.count = me;
    if (np) this.playerTracers.instanceMatrix.needsUpdate = true;
    if (ne) this.enemyTracers.instanceMatrix.needsUpdate = true;
    if (mp) this.playerMissiles.instanceMatrix.needsUpdate = true;
    if (me) this.enemyMissiles.instanceMatrix.needsUpdate = true;
    if (dfx) {
      dfx.acid.count = na;
      dfx.plasma.count = npl;
      if (na) dfx.acid.instanceMatrix.needsUpdate = true;
      if (npl) dfx.plasma.instanceMatrix.needsUpdate = true;
    }
  }

  updateSparks(dt) {
    const c = this.cfg;
    const sp = this.sp, sv = this.sv, sl = this.sl;
    let i = 0;
    while (i < this.sparkCount) {
      sl[i] -= dt;
      if (sl[i] <= 0) {
        // swap-remove with the last spark
        const last = --this.sparkCount;
        if (i !== last) {
          sp[i * 3] = sp[last * 3]; sp[i * 3 + 1] = sp[last * 3 + 1]; sp[i * 3 + 2] = sp[last * 3 + 2];
          sv[i * 3] = sv[last * 3]; sv[i * 3 + 1] = sv[last * 3 + 1]; sv[i * 3 + 2] = sv[last * 3 + 2];
          sl[i] = sl[last];
        }
        continue;
      }
      sv[i * 3 + 1] -= c.sparkGravity * dt;
      sp[i * 3] += sv[i * 3] * dt;
      sp[i * 3 + 1] = Math.max(0, sp[i * 3 + 1] + sv[i * 3 + 1] * dt);
      sp[i * 3 + 2] += sv[i * 3 + 2] * dt;
      const size = c.sparkSize * Math.min(1, sl[i] / (c.sparkSeconds * c.sparkFadeShare));
      _m.makeScale(size, size, size);
      _m.setPosition(sp[i * 3], sp[i * 3 + 1], sp[i * 3 + 2]);
      this.sparks.setMatrixAt(i, _m);
      i++;
    }
    this.sparks.count = this.sparkCount;
    if (this.sparkCount) this.sparks.instanceMatrix.needsUpdate = true;
  }

  dispose() {
    this.weaponFx.dispose();   // [C88] (the shared model library stays for the next arena)
    this.scene.remove(this.playerTracers, this.enemyTracers, this.sparks, this.playerMissiles, this.enemyMissiles,
      this.playerBeams, this.enemyBeams);
    this.playerTracers.dispose();
    this.enemyTracers.dispose();
    this.sparks.dispose();
    for (const m of [this.playerMissiles, this.enemyMissiles, this.playerBeams, this.enemyBeams]) m.dispose();
    // [C85 fix] ray traces share tracerGeo and the laser materials (disposed here); the EMP ring has its own
    this.scene.remove(this.rayPlayer, this.rayEnemy, this.empMesh);
    for (const m of [this.rayPlayer, this.rayEnemy, this.empMesh]) m.dispose();
    this.empGeo.dispose();
    this.empMat.dispose();
    if (this.spent) {   // [C123] (shares sparkGeo, disposed below)
      this.scene.remove(this.spent.mesh);
      this.spent.mesh.dispose();
      this.spent.mat.dispose();
      this.spent = null;
    }
    for (const m of [this.missilePlayerMat, this.missileEnemyMat, this.laserPlayerMat, this.laserEnemyMat]) m.dispose();
    this.tracerGeo.dispose();
    this.sparkGeo.dispose();
    this.playerMat.dispose();
    this.enemyMat.dispose();
    this.sparkMat.dispose();
    const d = this.defense;
    if (d) {   // [C25] (the splat batch shares sparkGeo, disposed above)
      this.scene.remove(d.acid, d.plasma, d.splat, d.smoke);
      for (const m of [d.acid, d.plasma, d.splat, d.smoke]) m.dispose();
      for (const m of [d.acidMat, d.plasmaMat, d.splatMat, d.smokeMat]) m.dispose();
      d.blobGeo.dispose();
      d.smokeGeo.dispose();
      if (d.fluidCfg) {   // [C132]
        this.scene.remove(d.drops, d.dropsGlow, d.pools);
        for (const m of [d.drops, d.dropsGlow, d.pools]) m.dispose();
        for (const m of [d.dropMat, d.dropGlowMat, d.poolMat]) m.dispose();
        d.dropGeo.dispose();
        d.poolGeo.dispose();
      }
      this.defense = null;
    }
  }
}
