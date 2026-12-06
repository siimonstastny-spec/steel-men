// STEEL MEN: Crew - the arena simulation (future host / server module). Fixed step (rules.sim.hz), deterministic
// (own seeded Rng, no Math.random, no clock), no three.js, DOM or input devices: it imports nothing outside src/sim
// and gets its data (balance.json, the arena layout, the resolved match), rules (ARENA_SIM, MECH_SHAPE, TARGET_SHAPES,
// ARENA_AI) and the AI brain factory (src/ai) from the caller.
// State changes only through commands: one per mech per tick (sim.commands[i]); the local player's comes with
// step(cmd), AI mechs get theirs from their brain inside the tick. The view reads the state (and prev* fields for
// interpolation) and the per-tick events (sim.events) right after each step.
//
//   const match = resolveMatch(balance, 'duel', { enemies: 2, difficulty: 'medium' });
//   const sim = new ArenaSim({ balance, arena, match, rules, seed, createBrain });
//   sim.step(command);          // one tick (see mech.js for the command shape); null = mech 0 uses its brain, if any
//   sim.reset(seed);            // new round
//   sim.stateHash();            // uint32 over the whole state (determinism checks)
//
// Mechs: sim.mechs[] (0 = the local player, also sim.player); targets: sim.targets[] (test arena).
// Brains: createBrain(sim, mech) -> { reset(sim), think(sim, cmd, dt), hash(add) } for every AI mech (and for mech 0
// too with autoPlayer: true - AI vs. AI tests). Brains think in mech order before any body moves (fixed order).

import { Rng } from './Rng.js';
import { buildWorld } from './world.js';
import { EventBuffer, EV, SURFACE } from './events.js';
import { ProjectilePool } from './projectiles.js';
import { createHit } from './raycast.js';
import { createCommand, clearCommand, createMech, resetMech, stepMechBody, stepMechWeapons } from './mech.js';
import { createTargets, resetTarget, stepTargets, damageTarget } from './targets.js';
import { damageMech } from './damage.js';
import { resolveMatch, MODE, RESULT } from './match.js';

export const PHASE = Object.freeze({ PLAYING: 'playing', OVER: 'over' });
export { MODE, RESULT };

const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;
const HASH_SCALE = 1000;   // state hash quantisation (mm, mrad)

export class ArenaSim {
  /**
   * @param {{ balance: object, arena: object, match?: object, rules: { sim, mech, targets, ai },
   *           seed?: number|string, createBrain?: (sim: ArenaSim, mech: object) => object, autoPlayer?: boolean }} opts
   *   arena = parsed data/arenas/<id>.json; match = resolveMatch(...) (default: the balance's default mode)
   */
  constructor({ balance, arena, match = null, rules, seed = 0, createBrain = null, autoPlayer = false }) {
    this.rules = rules;
    this.hz = rules.sim.hz;
    this.dt = 1 / rules.sim.hz;
    this.match = match ?? resolveMatch(balance);
    this.world = buildWorld(balance, arena, this.match, rules);
    this.rng = new Rng(seed);
    this.events = new EventBuffer(rules.sim.maxEvents);
    this.projectiles = new ProjectilePool(rules.sim.maxProjectiles);
    this.scratchHit = createHit();
    this.mechs = this.world.arena.mechSpawns.map((spawn, i) => createMech(spawn, i));
    this.playerIndex = 0;
    this.player = this.mechs[0];
    this.commands = this.mechs.map(() => createCommand());
    this.targets = createTargets(this.world);
    this.stats = { shots: 0, hits: 0, kills: 0, damageTaken: 0, damageDealt: 0, partsDestroyed: 0, ticks: 0 };
    this.tick = 0;
    this.phase = PHASE.PLAYING;
    this.result = RESULT.NONE;
    this.endTimer = 0;
    this.seed = seed;
    // brains need a difficulty level (world.difficulty null = balance without ai levels: AI mechs stand still)
    this.brains = this.mechs.map((m) => ((m.spawn.ai || (autoPlayer && m === this.player)) && createBrain
      && this.world.difficulty ? createBrain(this, m) : null));
    this.reset(seed);
  }

  /** Starts a new round (same arena) with a seed */
  reset(seed = this.seed) {
    this.seed = seed;
    this.rng.seed(seed);
    this.tick = 0;
    this.phase = PHASE.PLAYING;
    this.result = RESULT.NONE;
    this.endTimer = 0;
    this.events.clear();
    this.projectiles.clear();
    for (let i = 0; i < this.mechs.length; i++) { resetMech(this.mechs[i]); clearCommand(this.commands[i]); }
    for (let i = 0; i < this.targets.length; i++) resetTarget(this.targets[i]);
    for (let i = 0; i < this.brains.length; i++) this.brains[i]?.reset(this);
    const s = this.stats;
    s.shots = 0; s.hits = 0; s.kills = 0; s.damageTaken = 0; s.damageDealt = 0; s.partsDestroyed = 0; s.ticks = 0;
  }

  /**
   * One fixed tick. playerCmd drives mech 0 (null = its brain or the command already in sim.commands[0]); AI mechs
   * get their commands from their brains, other mechs use sim.commands[i] as set by the caller (network later).
   */
  step(playerCmd = null) {
    this.events.clear();
    if (this.phase !== PHASE.PLAYING) return;
    const dt = this.dt;
    this.tick++;
    this.stats.ticks++;
    const mechs = this.mechs;
    // 1. decisions on last tick's state (fixed order)
    for (let i = 0; i < mechs.length; i++) {
      const brain = this.brains[i];
      if (brain && !(i === this.playerIndex && playerCmd)) brain.think(this, this.commands[i], dt);
    }
    // 2. bodies, 3. targets, 4. weapons, 5. projectiles
    for (let i = 0; i < mechs.length; i++) stepMechBody(this, mechs[i], this.commandFor(i, playerCmd), dt);
    stepTargets(this, dt);
    for (let i = 0; i < mechs.length; i++) stepMechWeapons(this, mechs[i], this.commandFor(i, playerCmd), dt);
    this.projectiles.step(this, dt);
    // round end: the decided round runs on for the mode's delay (wrecks fall), then the phase turns over
    if (this.result !== RESULT.NONE) {
      this.endTimer -= dt;
      if (this.endTimer <= 0) this.phase = PHASE.OVER;
    }
  }

  commandFor(i, playerCmd) {
    return i === this.playerIndex && playerCmd ? playerCmd : this.commands[i];
  }

  /** Decides the round once: the player destroyed = lose; duel with no enemy standing = win (called by damage.js) */
  checkRoundEnd() {
    if (this.result !== RESULT.NONE) return;
    const p = this.player;
    let result = RESULT.NONE;
    if (!p.alive) result = RESULT.LOSE;
    else if (this.match.winOnNoEnemies && this.enemiesAlive() === 0) result = RESULT.WIN;
    if (result === RESULT.NONE) return;
    this.result = result;
    this.endTimer = this.match.roundEndDelay;
    this.events.push(EV.ROUND_END, result);
  }

  /** Living mechs hostile to the player */
  enemiesAlive() {
    let n = 0;
    const team = this.player.team;
    for (let i = 0; i < this.mechs.length; i++) {
      const m = this.mechs[i];
      if (m.alive && m.team !== team) n++;
    }
    return n;
  }

  /** Mechs hostile to the player at the start of the round */
  enemiesTotal() {
    let n = 0;
    for (let i = 0; i < this.mechs.length; i++) if (this.mechs[i].team !== this.player.team) n++;
    return n;
  }

  /** Triangular roll in (-1, 1) from rules.sim.spreadSigmas uniform rolls */
  spreadRoll() {
    const n = this.rules.sim.spreadSigmas;
    let sum = 0;
    for (let i = 0; i < n; i++) sum += this.rng.next();
    return (sum - n / 2) / (n / 2);
  }

  /**
   * Spawns a weapon's projectile from (x, y, z) towards direction (dx, dy, dz) (any length), with the weapon's spread.
   * team = shooter's team, owner = shooter mech index (-1 = a target / turret).
   */
  fireProjectile(x, y, z, dx, dy, dz, weapon, team, owner) {
    let yaw = Math.atan2(-dx, -dz);
    let pitch = Math.atan2(dy, Math.sqrt(dx * dx + dz * dz));
    if (weapon.spread > 0) {
      yaw += this.spreadRoll() * weapon.spread;
      pitch += this.spreadRoll() * weapon.spread;
    }
    const cp = Math.cos(pitch);
    const v = weapon.projectileSpeed;
    this.projectiles.spawn(x, y, z, -Math.sin(yaw) * cp * v, Math.sin(pitch) * v, -Math.cos(yaw) * cp * v,
      weapon.life, team, owner, weapon.damage, weapon.kind);
  }

  /** Called by the projectile pool when a projectile hits something */
  onProjectileHit(p, hit) {
    const ev = this.events;
    const byPlayer = p.owner === this.playerIndex;
    if (hit.surface === SURFACE.TARGET) {
      const t = this.targets[hit.index];
      const killed = damageTarget(this, t, hit.zone, p.damage, p.owner);
      if (byPlayer) {
        this.stats.hits++;
        if (killed) this.stats.kills++;
      }
      const e = ev.push(EV.HIT_TARGET, hit.index, hit.zone, p.damage, hit.x, hit.y, hit.z);
      if (e) e.d = p.owner;
      return;
    }
    if (hit.surface === SURFACE.MECH) {
      if (byPlayer) this.stats.hits++;
      damageMech(this, this.mechs[hit.index], hit.zone, p.damage, p.owner, p.sx, p.sz, hit.x, hit.y, hit.z);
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
    add(this.tick);
    h = Math.imul(h ^ (this.rng.state | 0), FNV_PRIME);
    for (const p of this.mechs) {
      add(p.x); add(p.z); add(p.legYaw); add(p.twist); add(p.pitch); add(p.speed); add(p.strafeSpeed); add(p.heat);
      add(p.alive ? 1 : 0);
      for (let i = 0; i < p.partHp.length; i++) add(p.partHp[i]);
      for (const a of p.arms) { add(a.cooldown); add(a.ammo); add(a.reloadTimer); add(a.alive ? 1 : 0); }
    }
    for (const b of this.brains) if (b) b.hash(add);
    add(this.result); add(this.endTimer);
    for (const t of this.targets) {
      add(t.x); add(t.z); add(t.yaw); add(t.aimYaw); add(t.alive ? 1 : 0); add(t.respawnTimer); add(t.fireCooldown);
      for (let i = 0; i < t.zoneHp.length; i++) add(t.zoneHp[i]);
    }
    const pr = this.projectiles;
    add(pr.count);
    for (let i = 0; i < pr.count; i++) { const q = pr.list[i]; add(q.x); add(q.y); add(q.z); add(q.life); }
    const s = this.stats;
    add(s.shots); add(s.hits); add(s.kills); add(s.damageTaken); add(s.damageDealt); add(s.partsDestroyed);
    return h >>> 0;
  }
}
