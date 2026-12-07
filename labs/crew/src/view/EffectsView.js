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

import * as THREE from 'three';
import { lerp } from '../sim/math.js';
import { WEAPON_KIND } from '../sim/world.js';
import { DEFENSE_FX } from '../config.js';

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

// scratch
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _d = new THREE.Vector3();
const _c = new THREE.Color();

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

    // own shots from the arm's barrel (block C10): mount of each side by the sign of its sim muzzle x
    this.ownOffsets = null;
    this.ownCos = 1; this.ownSin = 0; this.ownX = 0; this.ownZ = 0; this.convergeM = 1;
    const mounts = sim.player.def.mounts;
    this.leftMount = Math.max(0, mounts.findIndex((m) => m.muzzle.x < 0));
    this.rightMount = Math.max(0, mounts.findIndex((m) => m.muzzle.x >= 0));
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
    return d;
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

  clear() {
    this.sparkCount = 0;
    this.sparks.count = 0;
    this.playerTracers.count = 0;
    this.enemyTracers.count = 0;
    this.playerMissiles.count = 0;
    this.enemyMissiles.count = 0;
    this.playerBeams.count = 0;
    this.enemyBeams.count = 0;
    this.beamSparkAcc = 0;
    const d = this.defense;
    if (d) {
      d.acid.count = 0; d.plasma.count = 0;
      d.splatCount = 0; d.splat.count = 0;
      d.smokeCount = 0; d.smoke.count = 0;
    }
  }

  update(dt, alpha) {
    this.updateTracers(alpha);
    this.updateBeams(dt);
    this.updateSparks(dt);
    if (this.defense) this.updateDefense(dt);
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
      }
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
    this.scene.remove(this.playerTracers, this.enemyTracers, this.sparks, this.playerMissiles, this.enemyMissiles,
      this.playerBeams, this.enemyBeams);
    this.playerTracers.dispose();
    this.enemyTracers.dispose();
    this.sparks.dispose();
    for (const m of [this.playerMissiles, this.enemyMissiles, this.playerBeams, this.enemyBeams]) m.dispose();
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
      this.defense = null;
    }
  }
}
