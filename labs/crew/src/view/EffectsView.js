// STEEL MEN: Crew - projectiles (tracers) and impact sparks, drawn in batches (InstancedMesh): one draw call per
// tracer colour (player side / hostile) and one for all sparks. Tracers interpolate between simulation ticks; sparks
// are purely visual and use the view's own PRNG (repeatable, nothing feeds back into the simulation). Spark count
// follows the graphics effect density.
// Block C4: missiles (thick bodies, one batch per side), laser beams (one box per arm with the beam on, from the sim's
// beam start / end of the tick, one batch per side) and sparks where a beam touches something.
// Block C10: the player's own shots start at the barrel of the cockpit arm (viewmodel), not at the simulation's muzzle
// (off screen): setOwnMuzzles gives the per-mount offset (viewmodel muzzle - sim muzzle) each frame; an own tracer /
// missile carries that offset fading to zero over `convergeM` of flight, an own laser beam starts at the barrel.

import * as THREE from 'three';
import { lerp } from '../sim/math.js';
import { WEAPON_KIND } from '../sim/world.js';

const Z_AXIS = new THREE.Vector3(0, 0, 1);

// scratch
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _d = new THREE.Vector3();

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
  }

  update(dt, alpha) {
    this.updateTracers(alpha);
    this.updateBeams(dt);
    this.updateSparks(dt);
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
    let np = 0, ne = 0, mp = 0, me = 0;
    for (let i = 0; i < pool.count; i++) {
      const p = pool.list[i];
      const speed = Math.sqrt(p.vx * p.vx + p.vy * p.vy + p.vz * p.vz);
      if (speed <= 0) continue;
      _d.set(p.vx / speed, p.vy / speed, p.vz / speed);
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
  }
}
