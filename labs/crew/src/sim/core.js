// STEEL MEN: Crew - the building of the Defense mode (block C24): an obstacle of the world (world.arena.obstacles[
// core.obstacle], so it blocks movement, shots and sight) with HP. Only monsters damage it (their strikes and
// projectiles; mech shots hit it as a plain obstacle). Destroyed = the round is lost for everybody (the mode cannot be
// won): sim.decide(TEAM.MONSTERS) -> sim.result = RESULT.LOSE, PHASE.OVER after match.roundEndDelay.
//
// sim.core = { x, z, w, d, h, minX, maxX, minZ, maxZ, obstacle, hp, maxHp, alive, hitTick, destroyedTick }

import { EV } from './events.js';
import { TEAM } from './world.js';

/** The building's state from world.defense.core */
export function createCore(def) {
  const core = {
    x: def.x, z: def.z, w: def.w, d: def.d, h: def.h,
    minX: def.minX, maxX: def.maxX, minZ: def.minZ, maxZ: def.maxZ,
    obstacle: def.obstacle,   // index into world.arena.obstacles
    hp: def.hp, maxHp: def.hp,
    alive: true,
    hitTick: -1,              // last tick it took damage (view flash)
    destroyedTick: -1,
  };
  return core;
}

export function resetCore(core) {
  core.hp = core.maxHp;
  core.alive = true;
  core.hitTick = -1;
  core.destroyedTick = -1;
}

/**
 * Damage to the building from a monster (slot; -1 = a monster projectile) at the hit point. Returns true when this
 * destroyed it. A decided round is final (nothing hurts it any more).
 */
export function damageCore(sim, amount, slot, hx, hy, hz) {
  const core = sim.core;
  if (!core || !core.alive || !(amount > 0) || sim.winnerTeam >= 0) return false;
  const applied = amount < core.hp ? amount : core.hp;
  core.hp -= applied;
  core.hitTick = sim.tick;
  sim.events.push(EV.CORE_HIT, Math.floor(core.hp), slot, applied, hx, hy, hz);
  if (core.hp > 0) return false;
  core.hp = 0;
  core.alive = false;
  core.destroyedTick = sim.tick;
  sim.events.push(EV.CORE_DESTROYED, sim.defense.wave, 0, 0, core.x, core.h / 2, core.z);
  sim.decide(TEAM.MONSTERS);
  return true;
}
