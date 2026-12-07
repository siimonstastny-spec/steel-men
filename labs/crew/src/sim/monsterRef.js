// STEEL MEN: Crew - references to monsters (block C24) for code that otherwise only knows mech indexes: a mech's lock
// target (mech.lockTarget) and a missile's homing target (projectile.target) hold MONSTER_LOCK + monster id for a monster
// (mech indexes stay below it, so a HUD comparing them with mech indexes never matches). The id is unique per round, so a
// reused pool slot never inherits a lock. Leaf module (no simulation imports): pure reads, no allocation.

/** Lock / homing targets at or above this are monsters: MONSTER_LOCK + monster id */
export const MONSTER_LOCK = 1024;

/** The target value refers to a monster */
export const isMonsterRef = (target) => target >= MONSTER_LOCK;

/** The monster id of a monster reference */
export const monsterIdOf = (target) => target - MONSTER_LOCK;

/** Pool slot of the living monster with this id, or -1 (gone, dying, or no monsters in this simulation) */
export function monsterSlot(sim, id) {
  const pool = sim.monsters;
  if (!pool) return -1;
  const list = pool.list;
  for (let i = 0; i < list.length; i++) {
    const m = list[i];
    if (m.alive && m.id === id) return i;
  }
  return -1;
}

/** Height a mech aims / locks / homes at on a monster (its centre, rules.defense.aimHeightShare) */
export const monsterAimY = (sim, m) => m.height * sim.rules.defense.aimHeightShare;
