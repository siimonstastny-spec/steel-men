// STEEL MEN: Crew - projectile pool of the simulation. Active projectiles are packed at the front of `list`
// (0 .. count-1, swap-remove), every object keeps its previous position for the view's interpolation.
// Each tick a projectile moves by v * dt and its path segment is cast against the world (hits inside one tick are exact).

import { castSegment, createHit } from './raycast.js';
import { groundAt } from './barriers.js';   // [C68] sunken bunker floor / ramps
import { isMonsterRef, monsterIdOf, monsterSlot, monsterAimY, isVehicleRef, vehicleOfRef } from './monsterRef.js';
import { hiddenFrom } from './activeAbilities.js';   // [C86] a cloaked target is not homed on
import { proximityBurst } from './aircraft.js';   // [C97] splash shots burst near an enemy aircraft (flak)
import { EV } from './events.js';   // [C123] SHOT_SPENT

const EPS = 1e-6;
const SLERP_MIN_SIN = 1e-3;   // below this sin(angle) (target ~straight behind) the missile turns about a fixed normal axis

/**
 * Missile guidance for one tick: speed up towards maxSpeed; with a living target turn the velocity towards the target's
 * core at most turnRate x dt (rotation in the plane of the two directions). A destroyed target = it flies on straight.
 */
function steerMissile(sim, p, dt) {
  let speed = Math.sqrt(p.vx * p.vx + p.vy * p.vy + p.vz * p.vz);
  if (speed < EPS) return;
  let ux = p.vx / speed, uy = p.vy / speed, uz = p.vz / speed;
  if (p.target >= 0) {
    // a mech index, or a monster (block C24: MONSTER_LOCK + id, monsterRef.js) - aimed at its centre
    let t = null, ty = 0;
    if (isMonsterRef(p.target)) {
      const slot = monsterSlot(sim, monsterIdOf(p.target));
      if (slot >= 0) { t = sim.monsters.list[slot]; ty = monsterAimY(sim, t); }
    } else if (isVehicleRef(p.target)) {   // [C95] a campaign vehicle (VEHICLE_LOCK + index): its aimY over its ground
      t = vehicleOfRef(sim, p.target);
      if (t && t.alive && !t.offstage) ty = t.y + t.def.aimY; else t = null;
    } else {
      t = sim.mechs[p.target];
      // [C68] floor / ramp; [C86] + height over the ground (a jump, a roof)
      if (t && t.alive) ty = t.def.aimY + groundAt(sim.world.arena, t.x, t.z) + t.alt; else t = null;
    }
    if (!t) p.target = -1;
    else if (!isMonsterRef(p.target) && hiddenFrom(t, p.team)) {
      // [C86] a cloaked target: the missile flies on straight (keeps the target - guided again once it is seen)
    } else {
      let dx = t.x - p.x, dy = ty - p.y, dz = t.z - p.z;
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (d > EPS) {
        dx /= d; dy /= d; dz /= d;
        const cos = Math.max(-1, Math.min(1, ux * dx + uy * dy + uz * dz));
        const angle = Math.acos(cos);
        const maxTurn = p.turnRate * dt;
        if (angle <= maxTurn) { ux = dx; uy = dy; uz = dz; }
        else if (angle > EPS) {
          const s = Math.sin(angle);
          if (s < SLERP_MIN_SIN) {
            // target (almost) straight behind: the plane of u and d is undefined - turn about any axis normal to u
            // (the horizontal one, or world X when u is vertical): rotate u towards w = axis x u by maxTurn
            let ax = -uz, az = ux;   // u x Y (horizontal, normal to u)
            let al = Math.sqrt(ax * ax + az * az), ay = 0;
            if (al < EPS) { ax = 1; ay = 0; az = 0; al = 1; }
            ax /= al; ay /= al; az /= al;
            const wx = ay * uz - az * uy, wy = az * ux - ax * uz, wz = ax * uy - ay * ux;
            const c = Math.cos(maxTurn), sn = Math.sin(maxTurn);
            ux = ux * c + wx * sn; uy = uy * c + wy * sn; uz = uz * c + wz * sn;
          } else {
            // slerp from u towards d by maxTurn
            const a = Math.sin(angle - maxTurn) / s, b = Math.sin(maxTurn) / s;
            ux = ux * a + dx * b; uy = uy * a + dy * b; uz = uz * a + dz * b;
          }
          // keep u a unit vector (rounding near the poles would let the speed run away)
          const l = Math.sqrt(ux * ux + uy * uy + uz * uz);
          if (l > EPS) { ux /= l; uy /= l; uz /= l; }
        }
      }
    }
  }
  if (p.accel > 0 && speed < p.maxSpeed) speed = Math.min(p.maxSpeed, speed + p.accel * dt);
  p.vx = ux * speed; p.vy = uy * speed; p.vz = uz * speed;
}

export class ProjectilePool {
  constructor(capacity) {
    this.list = new Array(capacity);
    for (let i = 0; i < capacity; i++) {
      this.list[i] = {
        x: 0, y: 0, z: 0, px: 0, py: 0, pz: 0, vx: 0, vy: 0, vz: 0,
        life: 0, team: 0, owner: -1, damage: 0, kind: 0, id: 0,
        sx: 0, sz: 0,   // where it was fired from (damage direction in the HUD)
        // missiles (block C4): homing target mech (-1 = straight), turn rate (rad/s), acceleration up to maxSpeed
        target: -1, turnRate: 0, accel: 0, maxSpeed: 0,
        drain: 0,       // block C24: monster projectiles - share of the damage an arm shield loses when it blocks it
        // block C83: damage kind (DAMAGE_KIND of abilities.js, set by the shooter after spawn; 0 = physical) and
        // reflected = sent back by a deflector (abilities.js reflectProjectile: never deflected again, no accuracy hit)
        dmgKind: 0, reflected: false,
        // block C85 (auxWeapons.js): splash radius (m, 0 = none; ArenaSim.onProjectileHit -> auxSplash) and gravity
        // (m/s², 0 = straight; the howitzer's ballistic shell)
        splash: 0, gravity: 0,
        // block C97: fired / dropped by a campaign aircraft (campaign.js raidHit: a raid objective's zone loses integrity)
        air: false,
        // block C88, VISUAL ONLY (never read by the simulation, not in the hash, not on the wire): the weapon object that
        // fired it (ArenaSim.fireProjectile, auxWeapons.js spawnShot; null = unknown) and the shot id it belongs to
        // (fxId === id: a network client's mirrored pool reuses the objects without these fields)
        fx: null, fxId: 0,
        // [C113] a Monster Hunter ranged signature's effect (RSIG of monsterSig.js, 0 = none: monsterRanged.js
        // rangedProjectileHit) and its monster (slot, id, type, body scale); set by monsterRanged.js after spawn
        rfx: 0, rfxSlot: -1, rfxId: 0, rfxType: 0, rfxScale: 1,
      };
    }
    this.count = 0;
    this.nextId = 1;     // unique id per shot (view: a fresh shot vs. a moved one after swap-remove)
    this.dropped = 0;    // shots lost to a full pool (debug)
    this.hit = createHit();
    // [C123] true = a shot whose life ran out sends EV.SHOT_SPENT (Steelfront: steelfront.js createSteelfront); false
    // everywhere else (no event: other modes' event streams stay as they were)
    this.spentEvents = false;
  }

  clear() { this.count = 0; }

  /**
   * Spawns a projectile at (x, y, z) with velocity (vx, vy, vz); returns it or null when the pool is full.
   * team = shooter's team (never hits its own team), owner = shooter mech index (-1 = a target / turret).
   */
  spawn(x, y, z, vx, vy, vz, life, team, owner, damage, kind) {
    if (this.count >= this.list.length) { this.dropped++; return null; }
    const p = this.list[this.count++];
    p.x = x; p.y = y; p.z = z; p.px = x; p.py = y; p.pz = z;
    p.vx = vx; p.vy = vy; p.vz = vz;
    p.life = life; p.team = team; p.owner = owner; p.damage = damage; p.kind = kind;
    p.sx = x; p.sz = z;
    p.target = -1; p.turnRate = 0; p.accel = 0; p.maxSpeed = 0;
    p.drain = 0;
    p.dmgKind = 0; p.reflected = false;   // block C83
    p.splash = 0; p.gravity = 0;          // block C85
    p.air = false;                        // block C97
    p.fx = null; p.fxId = 0;              // block C88 (visual only)
    p.rfx = 0; p.rfxSlot = -1; p.rfxId = 0; p.rfxType = 0; p.rfxScale = 1;   // [C113]
    p.id = this.nextId++;
    return p;
  }

  remove(i) {
    const last = --this.count;
    if (i !== last) {
      const tmp = this.list[i];
      this.list[i] = this.list[last];
      this.list[last] = tmp;
    }
  }

  /**
   * One tick: move, cast, resolve hits through sim.onProjectileHit (block C83: it returns true when the projectile goes on -
   * deflected back from the hit point - else it is removed)
   */
  step(sim, dt) {
    const hit = this.hit;
    let i = 0;
    while (i < this.count) {
      const p = this.list[i];
      p.px = p.x; p.py = p.y; p.pz = p.z;
      if (p.accel > 0 || p.target >= 0) steerMissile(sim, p, dt);
      if (p.gravity > 0) p.vy -= p.gravity * dt;   // block C85: ballistic shell
      const nx = p.x + p.vx * dt;
      const ny = p.y + p.vy * dt;
      const nz = p.z + p.vz * dt;
      // ahead (C61): a head inside a monster's box beyond this tick's end still counts (no lost head shot per tick)
      const struck = castSegment(sim, p.x, p.y, p.z, nx, ny, nz, p.team, hit, true);
      // [C113] Monster Hunter swarm flyers in the way (before what it struck): they take the shot (monsterRanged.js
      // shootFlyers through the pool: no import here). Off / no flyers: flyerCount 0, nothing is tested
      const rfx = sim.monsters ? sim.monsters.fx : null;
      if (rfx && rfx.flyerCount > 0 && rfx.hitFlyer
        && rfx.hitFlyer(sim, p, struck ? hit.x : nx, struck ? hit.y : ny, struck ? hit.z : nz)) {
        this.remove(i);
        continue;
      }
      if (struck) {
        p.x = hit.x; p.y = hit.y; p.z = hit.z;
        if (sim.onProjectileHit(p, hit) === true) { i++; continue; }   // C83: deflected, flies back next tick
        this.remove(i);
        continue;
      }
      // [C97] proximity fuse: a straight splash shot passing an enemy aircraft bursts there (campaign aircraft only)
      if (p.splash > 0 && sim.vehicles && sim.vehicles.airCount > 0 && proximityBurst(sim, p, nx, ny, nz, hit)) {
        p.x = hit.x; p.y = hit.y; p.z = hit.z;
        if (sim.onProjectileHit(p, hit) === true) { i++; continue; }
        this.remove(i);
        continue;
      }
      p.x = nx; p.y = ny; p.z = nz;
      p.life -= dt;
      if (p.life <= 0) {
        // [C123] Steelfront: the shot reached its (reduced) range - SHOT_SPENT for the view (falls to the ground, no damage)
        if (this.spentEvents) {
          const e = sim.events.push(EV.SHOT_SPENT, p.kind, p.team, p.vy, p.x, p.y, p.z);
          if (e) { e.d = p.owner; e.u = p.vx; e.v = p.vz; }
        }
        this.remove(i);
        continue;
      }
      i++;
    }
  }
}
