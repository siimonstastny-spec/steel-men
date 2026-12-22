// Steel Men – [NM2] abilities of the NM1 parts that act on the bearer or its allies (simulation, deterministic):
//   commandAura { radius, accuracy, attackSpeed }  allied mechs / vehicles in radius: + accuracy, attack speed × (1 + attackSpeed)
//                                                  (the strongest aura counts, auras never add up) – recomputed in Auras.recompute
//   stability { knockbackResist, accuracy }        knockback already in StatusEffects; + accuracy of the bearer's own weapons
//   reactor { attackSpeedPerSecond, max, coolPerSecond, coolDelay, stages }  heat while the bearer fights: attack speed
//                                                  × (1 + reactorHeat); coolDelay s after its last attack it cools down
// Derived fields are set by refreshNm2Abilities (ModularMech.#refreshStats, Vehicle.load / applyResearch) from the unit's
// composed stats.abilities – never per tick. Data names no faction or part: fusions inherit the abilities.
// docs/roadmap/new-parts-stats.md (M9–M11), docs/notes/nm2-sim.md.
import { SIM } from '../config.js';
import { areAllies } from './Alliances.js';
import { powered } from './Shields.js';

const BEARERS = []; // scratch: command aura bearers of one recompute (cleared afterwards)

/**
 * Derives the NM2 ability fields of a mech or vehicle from unit.stats.abilities. Without the abilities every field is
 * neutral (null / 0), so units without new parts behave exactly as before.
 */
export function refreshNm2Abilities(unit) {
  let aura = null, harpoon = null, reactor = null, blink = null, stability = 0;
  const list = unit.stats?.abilities ?? [];
  for (let i = 0; i < list.length; i++) {
    const a = list[i];
    if (a.type === 'commandAura') { if (!aura || (a.radius ?? 0) > (aura.radius ?? 0)) aura = a; }
    else if (a.type === 'harpoon') { if (!harpoon || (a.range ?? 0) > (harpoon.range ?? 0)) harpoon = a; }
    else if (a.type === 'reactor') { if (!reactor || (a.max ?? 0) > (reactor.max ?? 0)) reactor = a; }
    else if (a.type === 'blink') { if (!blink || (a.range ?? 0) > (blink.range ?? 0)) blink = a; }
    else if (a.type === 'stability') stability += a.accuracy ?? 0;
  }
  unit.commandAura = aura;
  unit.harpoonAbility = harpoon;
  unit.reactorAbility = reactor;
  unit.blinkAbility = blink;
  unit.stabilityAccuracy = stability;
  if (!reactor) unit.reactorHeat = 0;
  if (harpoon && !unit.harpoon) unit.harpoon = { target: null, t: 0, cooldown: 0, acc: 0 }; // once per unit (Harpoon.js)
  if (!harpoon && unit.harpoon?.target) { // the harpoon part is gone (swap): let go at once
    const t = unit.harpoon.target;
    t.harpoonedBy = null; t.harpoonHeldTick = -1; t.moveSlow = 1;
    unit.harpoon.target = null;
  }
}

/** [NM2] Speed factor of a unit held by a harpoon (Movement.terrainSpeed); 1 = free */
export function harpoonSlow(unit) {
  const held = unit.harpoonHeldTick;
  return held !== undefined && unit.world && held >= unit.world.tick - 1 ? (unit.moveSlow ?? 1) : 1;
}

/** Attack speed multiplier of a unit's weapons now: command aura × reactor heat (1 = none) */
export function attackSpeedMul(unit) {
  const aura = unit.auraAttackSpeed ?? 0;
  const heat = unit.reactorHeat ?? 0;
  return aura === 0 && heat === 0 ? 1 : (1 + aura) * (1 + heat);
}

/** Can this unit bear an aura now: alive, on the map, a mech powered by its crew / a vehicle with its crew */
function auraActive(u) {
  if (u.isMech) return powered(u) && !u.inside;
  return !u.dead && !u.removed && !u.crewless;
}

/**
 * Recomputes auraAccuracy / auraAttackSpeed of every mech and vehicle (Auras.recompute, every AURAS.recomputeTicks).
 * The strongest value of each kind among the allied bearers in radius (centre distance) counts, a bearer counts for
 * itself too. Deterministic: world.mechs / world.vehicles order, no allocation.
 */
export function recomputeCommandAuras(world) {
  const bearers = BEARERS;
  bearers.length = 0;
  for (let i = 0; i < world.mechs.length; i++) { const m = world.mechs[i]; if (m.commandAura && !m.destroyed && auraActive(m)) bearers.push(m); }
  for (let i = 0; i < world.vehicles.length; i++) { const v = world.vehicles[i]; if (v.commandAura && auraActive(v)) bearers.push(v); }
  applyAuras(world.mechs, bearers);
  applyAuras(world.vehicles, bearers);
  bearers.length = 0; // no references to removed units kept
}

function applyAuras(list, bearers) {
  for (let i = 0; i < list.length; i++) {
    const u = list[i];
    let acc = 0, speed = 0;
    if (bearers.length && !u.destroyed && !u.removed) {
      for (let k = 0; k < bearers.length; k++) {
        const b = bearers[k];
        const a = b.commandAura;
        if (!areAllies(b.team, u.team)) continue;
        const dx = u.position.x - b.position.x;
        const dz = u.position.z - b.position.z;
        const r = a.radius ?? 0;
        if (dx * dx + dz * dz > r * r) continue;
        if ((a.accuracy ?? 0) > acc) acc = a.accuracy;
        if ((a.attackSpeed ?? 0) > speed) speed = a.attackSpeed;
      }
    }
    if (u.auraAccuracy !== undefined || acc !== 0) u.auraAccuracy = acc;
    if (u.auraAttackSpeed !== undefined || speed !== 0) u.auraAttackSpeed = speed;
  }
}

/**
 * Reactor heat of one tick (ModularMech.update / CombatVehicle.update): while the unit attacked within coolDelay s
 * (lastAttackTick) the heat grows by attackSpeedPerSecond, up to max; afterwards it falls by coolPerSecond.
 * unit.reactorStage = 0 … stages (glow stage for the visual).
 */
export function tickReactor(unit, dt) {
  const a = unit.reactorAbility;
  if (!a) return;
  const world = unit.world;
  const last = unit.lastAttackTick ?? -Infinity;
  const fighting = world && world.tick - last <= (a.coolDelay ?? 0) * SIM.tickRate;
  const max = a.max ?? 0;
  const heat = unit.reactorHeat ?? 0;
  unit.reactorHeat = fighting ? Math.min(max, heat + (a.attackSpeedPerSecond ?? 0) * dt) : Math.max(0, heat - (a.coolPerSecond ?? 0) * dt);
  const stages = a.stages ?? 0;
  unit.reactorStage = max > 0 && stages > 0 ? Math.min(stages, Math.floor((unit.reactorHeat / max) * stages)) : 0;
}
