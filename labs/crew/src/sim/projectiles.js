// STEEL MEN: Crew - projectile pool of the simulation. Active projectiles are packed at the front of `list`
// (0 .. count-1, swap-remove), every object keeps its previous position for the view's interpolation.
// Each tick a projectile moves by v * dt and its path segment is cast against the world (hits inside one tick are exact).

import { castSegment, createHit } from './raycast.js';

export class ProjectilePool {
  constructor(capacity) {
    this.list = new Array(capacity);
    for (let i = 0; i < capacity; i++) {
      this.list[i] = {
        x: 0, y: 0, z: 0, px: 0, py: 0, pz: 0, vx: 0, vy: 0, vz: 0,
        life: 0, team: 0, owner: -1, damage: 0, kind: 0, id: 0,
        sx: 0, sz: 0,   // where it was fired from (damage direction in the HUD)
      };
    }
    this.count = 0;
    this.nextId = 1;     // unique id per shot (view: a fresh shot vs. a moved one after swap-remove)
    this.dropped = 0;    // shots lost to a full pool (debug)
    this.hit = createHit();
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

  /** One tick: move, cast, resolve hits through sim.onProjectileHit */
  step(sim, dt) {
    const hit = this.hit;
    let i = 0;
    while (i < this.count) {
      const p = this.list[i];
      p.px = p.x; p.py = p.y; p.pz = p.z;
      const nx = p.x + p.vx * dt;
      const ny = p.y + p.vy * dt;
      const nz = p.z + p.vz * dt;
      if (castSegment(sim, p.x, p.y, p.z, nx, ny, nz, p.team, hit)) {
        p.x = hit.x; p.y = hit.y; p.z = hit.z;
        sim.onProjectileHit(p, hit);
        this.remove(i);
        continue;
      }
      p.x = nx; p.y = ny; p.z = nz;
      p.life -= dt;
      if (p.life <= 0) { this.remove(i); continue; }
      i++;
    }
  }
}
