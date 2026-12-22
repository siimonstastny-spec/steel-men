// Steel Men – [NM2] M3 harpoon (ability 'harpoon' of a part, e.g. the Harpoon torso; simulation, deterministic).
// { range, breakRange, duration, cooldown, damagePerSecond { physical, energy }, slowFactor, pullSpeed, pullRefMass }
// A recharged carrier (crewed, not stunned, attacks allowed; a passive one only under an attack order) shoots by itself
// at the nearest enemy ground mech / vehicle within `range` (edge distance) that it sees, with a clear line, that no
// harpoon holds yet (ties: lower eid). Held: damagePerSecond (in NM2.harpoon.tickInterval steps, Combat.dealDamage), the
// target's speed × slowFactor (unit.moveSlow, Movement.terrainSpeed), pulled towards the carrier at
// pullSpeed × min(1, pullRefMass / target mass) (obstacles stop the pull). It breaks when the gap exceeds breakRange,
// after `duration`, when either dies / leaves the map, or when the carrier is stunned; then `cooldown` (× cooling legs).
// Buildings, aircraft and crews are never caught. State for the visual / hash: carrier.harpoon { target, t, cooldown },
// target.harpoonedBy. docs/roadmap/new-parts-stats.md, docs/notes/nm2-sim.md.
import { NM2 } from '../config.js';
import { isTargetable, areEnemies, edgeDistance, clearShot, canEngage, dealDamage } from './Combat.js';
import { attacksAllowed } from './PreBuild.js';
import { powered } from './Shields.js';

const DAMAGE = { physical: 0, energy: 0 }; // scratch: one damage step (dealDamage reads it at once)
const IGNORE = [null];                     // scratch: [pulled unit] for the obstacle query
const TO = { x: 0, z: 0 };                 // scratch: where the pull moves the target

/** One tick of every harpoon (World.update, after the units moved). No allocation. */
export function updateHarpoons(world, dt) {
  const mechs = world.mechs;
  for (let i = 0; i < mechs.length; i++) if (mechs[i].harpoonAbility) step(world, mechs[i], dt);
  const vehicles = world.vehicles;
  for (let i = 0; i < vehicles.length; i++) if (vehicles[i].harpoonAbility) step(world, vehicles[i], dt);
}

function carrierUp(c) {
  if (c.isMech) return powered(c) && !c.inFlight && !c.status?.disabled;
  return !c.dead && !c.status?.disabled;
}

function step(world, c, dt) {
  const h = c.harpoon;
  const a = c.harpoonAbility;
  if (h.target) {
    hold(world, c, h, a, dt);
    return;
  }
  if (h.cooldown > 0) { h.cooldown = Math.max(0, h.cooldown - dt); return; }
  if (!carrierUp(c) || c.destroyed || !attacksAllowed(world) || c.scnUnarmed === true) return;
  if (c.behaviour === 'passive' && c.order?.type !== 'attack') return;
  const target = pick(world, c, a.range ?? 0);
  if (!target) return;
  h.target = target;
  h.t = 0;
  h.acc = 0;
  target.harpoonedBy = c; // visual (chain end); validity = harpoonHeldTick (isHeld)
  target.harpoonHeldTick = world.tick;
  target.moveSlow = a.slowFactor ?? NM2.harpoon.defaultSlowFactor;
  world.stealth?.noteFired(c);
  if (c.isMech) c.lastAttackTick = world.tick;
  if (canEngage(target, c)) target.lastAttacker = c; // the caught unit fights back
}

// Nearest free enemy ground mech / vehicle in range (edge distance), seen, clear line; ties: lower eid (list order)
function pick(world, c, range) {
  let best = null;
  let bestD = Infinity;
  const lists = PICK_LISTS;
  lists[0] = world.mechs; lists[1] = world.vehicles;
  for (let l = 0; l < lists.length; l++) {
    const list = lists[l];
    for (let i = 0; i < list.length; i++) {
      const u = list[i];
      if (!catchable(u) || !areEnemies(c, u) || isHeld(world, u)) continue;
      const d = edgeDistance(c, u);
      if (d > range || d > bestD) continue;
      if (d === bestD && best && (u.eid ?? 0) > (best.eid ?? 0)) continue;
      if (world.stealth?.hiddenFrom(c.team, u) || !world.canSee(c, u) || !clearShot(world, c, u)) continue;
      best = u; bestD = d;
    }
  }
  lists[0] = lists[1] = null;
  return best;
}
const PICK_LISTS = [null, null];

/**
 * Is a unit held by some harpoon now? (Held = a harpoon ticked it in this or the previous tick: a carrier that vanished
 * from the world without releasing – a destroyed vehicle – frees its target one tick later by itself.)
 */
export const isHeld = (world, u) => u.harpoonHeldTick !== undefined && u.harpoonHeldTick >= world.tick - 1;

/** A ground mech with its crew (a crewless one is a static obstacle) or a ground vehicle, alive on the map */
function catchable(u) {
  if (!isTargetable(u) || u.airborne || u.inFlight) return false;
  if (u.isMech) return Boolean(u.crew) && !u.bay;
  return u.isVehicle === true;
}

function hold(world, c, h, a, dt) {
  const t = h.target;
  h.t += dt;
  if (c.destroyed || c.removed || !carrierUp(c) || !catchable(t) || h.t >= (a.duration ?? 0)
    || edgeDistance(c, t) > (a.breakRange ?? Infinity)) {
    release(h, a);
    return;
  }
  t.harpoonHeldTick = world.tick; // slow (Movement) and "already held" (pick) read it
  // damage in steps
  const dps = a.damagePerSecond;
  if (dps) {
    const interval = NM2.harpoon.tickInterval;
    h.acc += dt;
    while (h.acc >= interval) {
      h.acc -= interval;
      DAMAGE.physical = (dps.physical ?? 0) * interval;
      DAMAGE.energy = (dps.energy ?? 0) * interval;
      dealDamage(c, t, DAMAGE, c.position);
      if (!isTargetable(t)) { release(h, a); return; }
    }
  }
  pull(world, c, t, a, dt);
}

// Moves the target towards the carrier (never through an obstacle, never closer than NM2.harpoon.minGap)
function pull(world, c, t, a, dt) {
  const speed = (a.pullSpeed ?? 0) * Math.min(1, (a.pullRefMass ?? NM2.harpoon.defaultPullRefMass) / Math.max(1, t.stats?.mass ?? 1));
  if (!(speed > 0)) return;
  const dx = c.position.x - t.position.x;
  const dz = c.position.z - t.position.z;
  const dist = Math.hypot(dx, dz);
  const gap = dist - (c.radius ?? 0) - (t.radius ?? 0);
  if (gap <= NM2.harpoon.minGap || dist <= 0) return;
  const move = Math.min(speed * dt, gap - NM2.harpoon.minGap);
  TO.x = t.position.x + (dx / dist) * move;
  TO.z = t.position.z + (dz / dist) * move;
  const nav = world.nav;
  const limit = nav.half - t.radius;
  if (Math.abs(TO.x) > limit || Math.abs(TO.z) > limit) return;
  IGNORE[0] = t;
  const clear = nav.segmentClear(t.position, TO, nav.shapesFor(t.radius, IGNORE, false, t));
  IGNORE[0] = null;
  if (!clear) return;
  t.position.x = TO.x;
  t.position.z = TO.z;
  if (t.isVehicle && typeof t.snapToGround === 'function') t.snapToGround();
  else t.position.y = world.heightAt(TO.x, TO.z);
  if (t.order) { // [NM2 QA] as the knockback slide: the position jumped – plan again, restart the "stuck" check
    t.order.nav = null;
    t.order.best = undefined;
  }
}

function release(h, a) {
  const t = h.target;
  if (t) {
    t.harpoonedBy = null;
    t.harpoonHeldTick = -1;
    t.moveSlow = 1;
  }
  h.target = null;
  h.t = 0;
  h.acc = 0;
  h.cooldown = a.cooldown ?? 0;
}

/** Ends a carrier's harpoon at once (part swap / death handled by the tick; the console helper may call it) */
export function releaseHarpoon(c) {
  if (c.harpoon?.target) release(c.harpoon, c.harpoonAbility ?? {});
}
