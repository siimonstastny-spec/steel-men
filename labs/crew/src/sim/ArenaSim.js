// STEEL MEN: Crew - the arena simulation (future host / server module). Fixed step (rules.sim.hz), deterministic
// (own seeded Rng, no Math.random, no clock), no three.js, DOM or input devices: it imports nothing outside src/sim
// and gets its data (balance.json) and rules (ARENA_SIM, MECH_SHAPE, TARGET_SHAPES) from the caller.
// State changes only through step(command). The view reads the state (and prev* fields for interpolation) and the
// per-tick events (sim.events) right after each step.
//
//   const sim = new ArenaSim({ balance, rules: { sim: ARENA_SIM, mech: MECH_SHAPE, targets: TARGET_SHAPES }, seed });
//   sim.step(command);          // one tick (see player.js for the command shape)
//   sim.reset(seed);            // new round
//   sim.stateHash();            // uint32 over the whole state (determinism checks)

import { Rng } from './Rng.js';
import { buildWorld } from './world.js';
import { EventBuffer, EV, SURFACE } from './events.js';
import { ProjectilePool } from './projectiles.js';
import { createHit, OWNER } from './raycast.js';
import { createPlayer, resetPlayer, stepPlayerBody, stepPlayerWeapons } from './player.js';
import { createTargets, resetTarget, stepTargets, damageTarget } from './targets.js';

export const PHASE = Object.freeze({ PLAYING: 'playing', OVER: 'over' });

const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;
const HASH_SCALE = 1000;   // state hash quantisation (mm, mrad)

export class ArenaSim {
  /**
   * @param {{ balance: object, rules: { sim: object, mech: object, targets: object }, seed?: number|string }} opts
   */
  constructor({ balance, rules, seed = 0 }) {
    this.rules = rules;
    this.hz = rules.sim.hz;
    this.dt = 1 / rules.sim.hz;
    this.world = buildWorld(balance, rules);
    this.rng = new Rng(seed);
    this.events = new EventBuffer(rules.sim.maxEvents);
    this.projectiles = new ProjectilePool(rules.sim.maxProjectiles);
    this.scratchHit = createHit();
    this.player = createPlayer(this.world);
    this.targets = createTargets(this.world);
    this.stats = { shots: 0, hits: 0, kills: 0, damageTaken: 0, ticks: 0 };
    this.tick = 0;
    this.phase = PHASE.PLAYING;
    this.seed = seed;
    this.reset(seed);
  }

  /** Starts a new round (same arena) with a seed */
  reset(seed = this.seed) {
    this.seed = seed;
    this.rng.seed(seed);
    this.tick = 0;
    this.phase = PHASE.PLAYING;
    this.events.clear();
    this.projectiles.clear();
    resetPlayer(this.player, this.world);
    for (let i = 0; i < this.targets.length; i++) resetTarget(this.targets[i]);
    const s = this.stats;
    s.shots = 0; s.hits = 0; s.kills = 0; s.damageTaken = 0; s.ticks = 0;
  }

  /** One fixed tick driven by the player's command */
  step(cmd) {
    this.events.clear();
    if (this.phase !== PHASE.PLAYING) return;
    const dt = this.dt;
    this.tick++;
    this.stats.ticks++;
    stepPlayerBody(this, cmd, dt);
    stepTargets(this, dt);
    stepPlayerWeapons(this, cmd, dt);
    this.projectiles.step(this, dt);
  }

  /** Triangular roll in (-1, 1) from rules.sim.spreadSigmas uniform rolls */
  spreadRoll() {
    const n = this.rules.sim.spreadSigmas;
    let sum = 0;
    for (let i = 0; i < n; i++) sum += this.rng.next();
    return (sum - n / 2) / (n / 2);
  }

  /** Spawns a weapon's projectile from (x, y, z) towards direction (dx, dy, dz) (any length), with the weapon's spread */
  fireProjectile(x, y, z, dx, dy, dz, weapon, owner) {
    let yaw = Math.atan2(-dx, -dz);
    let pitch = Math.atan2(dy, Math.sqrt(dx * dx + dz * dz));
    if (weapon.spread > 0) {
      yaw += this.spreadRoll() * weapon.spread;
      pitch += this.spreadRoll() * weapon.spread;
    }
    const cp = Math.cos(pitch);
    const v = weapon.projectileSpeed;
    this.projectiles.spawn(x, y, z, -Math.sin(yaw) * cp * v, Math.sin(pitch) * v, -Math.cos(yaw) * cp * v,
      weapon.life, owner, weapon.damage, weapon.kind);
  }

  /** Called by the projectile pool when a projectile hits something */
  onProjectileHit(p, hit) {
    const ev = this.events;
    if (hit.surface === SURFACE.TARGET) {
      const t = this.targets[hit.index];
      const killed = damageTarget(this, t, hit.zone, p.damage);
      if (p.owner === OWNER.PLAYER) {
        this.stats.hits++;
        if (killed) this.stats.kills++;
      }
      ev.push(EV.HIT_TARGET, hit.index, hit.zone, p.damage, hit.x, hit.y, hit.z);
      return;
    }
    if (hit.surface === SURFACE.PLAYER) {
      const pl = this.player;
      pl.hp -= p.damage;
      this.stats.damageTaken += p.damage;
      ev.push(EV.PLAYER_HIT, 0, 0, p.damage, hit.x, hit.y, hit.z);
      if (pl.hp <= 0 && pl.alive) {
        pl.hp = 0;
        pl.alive = false;
        this.phase = PHASE.OVER;
        ev.push(EV.PLAYER_DESTROYED);
      }
      return;
    }
    ev.push(EV.IMPACT, hit.surface, 0, 0, hit.x, hit.y, hit.z);
  }

  /** Accuracy 0..1 of the round so far */
  accuracy() { return this.stats.shots > 0 ? this.stats.hits / this.stats.shots : 0; }

  /** Seconds played this round */
  roundSeconds() { return this.stats.ticks * this.dt; }

  /** Number of targets currently standing */
  targetsAlive() {
    let n = 0;
    for (let i = 0; i < this.targets.length; i++) if (this.targets[i].alive) n++;
    return n;
  }

  /** uint32 hash over the simulation state (quantised): two runs with the same seed and commands must match */
  stateHash() {
    let h = FNV_OFFSET;
    const add = (v) => { h = Math.imul(h ^ (Math.round(v * HASH_SCALE) | 0), FNV_PRIME); };
    const p = this.player;
    add(this.tick);
    h = Math.imul(h ^ (this.rng.state | 0), FNV_PRIME);
    add(p.x); add(p.z); add(p.legYaw); add(p.twist); add(p.pitch); add(p.speed); add(p.hp); add(p.heat);
    for (const a of p.arms) { add(a.cooldown); add(a.ammo); add(a.reloadTimer); }
    for (const t of this.targets) {
      add(t.x); add(t.z); add(t.yaw); add(t.aimYaw); add(t.alive ? 1 : 0); add(t.respawnTimer); add(t.fireCooldown);
      for (let i = 0; i < t.zoneHp.length; i++) add(t.zoneHp[i]);
    }
    const pr = this.projectiles;
    add(pr.count);
    for (let i = 0; i < pr.count; i++) { const q = pr.list[i]; add(q.x); add(q.y); add(q.z); add(q.life); }
    const s = this.stats;
    add(s.shots); add(s.hits); add(s.kills); add(s.damageTaken);
    return h >>> 0;
  }
}
