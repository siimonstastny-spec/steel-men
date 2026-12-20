// Steel Men – [A9-F3] superweapons (docs/notes/a9-f3-superweapons.md, docs/roadmap/05-research-t2.md 2d).
// A finished structure with a stats `superweapon` block charges for `chargeTime` s, drawing `chargeEnergyPerSecond`
// (without the energy the charge stands still: 'stalled'), then it is 'ready'. The command launchSuperweapon
// (commands/superweaponCommands.js) fires it at any point of the map: everybody gets a warning at once, the impact
// comes `warningTime` s later, then the building charges again ('cooldown' between launch and impact).
// One superweapon per team in total (Stats.superweaponLimit, buildCommands.checkRules).
//
// [SW1] (docs/notes/sw1-w1.md) The warning circle around the ordered point is `warningRadiusFactor` × the destruction
// radius; the real impact point is drawn by world.rng at launch, anywhere the destruction circle fits inside the warning
// circle. It stays secret (private #plans, no field of the strike tells it) until the 'descent' event. Damage falls from
// 100 % in the centre to `edgeDamageFactor` at the edge. A weapon with `residue` leaves a radiation zone behind.
// A building destroyed after the launch does not stop the strike.
//
// Simulation (deterministic): world.superweapons.update(dt) runs every tick after Economy.update (charge energy; the
// power-off of buildings, `unpowerStructures`, overrides Economy's structure.powered); strikes are kept in launch order.
// State of a building: structure.superweapon = { charge (s), ratio 0..1, state } (created by Structure.setup).
//
// Events (visual / UI only – never change the simulation from a listener; payload objects are reused: copy what you keep):
//   on('warning', fn)  launch tick   { strike }  (strike: see activeStrikes)
//   on('launch', fn)   launch tick   { kind, race, team, source (eid), from: Vector3, ascentTime, seed }   (no target!)
//   on('descent', fn)  descentTick   { kind, race, team, at: Vector3, fallTime, radius (destruction), seed }
//   on('impact', fn)   impactTick    { kind, race, team, at: Vector3, radius (destruction), seed }
//   on() returns an unsubscribe function. Residues have no event: read activeResidues() (also right after a restore).
import * as THREE from 'three';
import { getStats, superweaponLimit, DAMAGE_TYPES } from '../data/Stats.js';
import { dealDamage } from './Combat.js';
import { statusOf } from './StatusEffects.js';
import { SUPERWEAPON, RESEARCH_A9, SIM } from '../config.js';
import './commands/superweaponCommands.js'; // registers the launch command wherever the system exists

/** Charge states (also the `state` handed to procModel.setCharge, docs/notes/b3-common.md) */
export const SW_STATE = Object.freeze({ charging: 'charging', stalled: 'stalled', ready: 'ready', cooldown: 'cooldown' });

/** Initial charge state of a superweapon building (Structure.setup) */
export function createChargeState() {
  return { charge: 0, ratio: 0, state: SW_STATE.charging };
}

/** Is this structure (stats) a superweapon? */
export const isSuperweaponStructure = (s) => Boolean(s?.stats?.superweapon);

/** Lobby / settings value → boolean (missing or anything but false = on) */
export const superweaponsFromSettings = (settings) => settings?.[RESEARCH_A9.superweaponsSetting] !== false;

/** [SW1] Radius of the warning circle of a `superweapon` data block (UI targeting, AI); the destruction radius is def.radius */
export const warningRadius = (def) => (def?.radius ?? 0) * (def?.warningRadiusFactor ?? 1);

const SW_STATES = Object.values(SW_STATE); // index = number of the state in the hash

// Reused event payloads (no allocation per event; listeners copy what they keep)
const WARNING_EVENT = { strike: null };
const LAUNCH_EVENT = { kind: '', race: '', team: 0, source: 0, from: new THREE.Vector3(), ascentTime: 0, seed: 0 };
const DESCENT_EVENT = { kind: '', race: '', team: 0, at: new THREE.Vector3(), fallTime: 0, radius: 0, seed: 0 };
const IMPACT_EVENT = { kind: '', race: '', team: 0, at: new THREE.Vector3(), radius: 0, seed: 0 };
const SCALED = { physical: 0, energy: 0 }; // scaleDamage result – Combat reads it at once, never keeps it

export class Superweapons {
  /** @param {import('./World.js').World} world */
  constructor(world) {
    this.world = world;
    // Public part of the strikes between launch and impact, launch order (activeStrikes); x, z, radius = warning circle
    this.strikes = [];
    this.nextStrikeId = 1;
    // [SW1] Radiation zones in creation order, waiting ones included (activeResidues)
    this.residues = [];
    this.listeners = { warning: new Set(), launch: new Set(), descent: new Set(), impact: new Set() };
  }

  // [SW1] Secret part of each strike: strike id -> { def, x, z (real impact point), descended }
  #plans = new Map();
  // [SW1] Damage part of each residue: residue id -> { source (eid), attacker (stand-in once the building is gone), interval (ticks), damage (per hit) }
  #doses = new Map();

  // ---------- events ----------

  /** Subscribes to 'warning' | 'launch' | 'descent' | 'impact'; returns the unsubscribe function */
  on(type, fn) {
    const set = this.listeners[type];
    if (!set) throw new Error(`Superweapons: unknown event '${type}'`);
    set.add(fn);
    return () => set.delete(fn);
  }

  #emit(type, payload) {
    for (const fn of this.listeners[type]) {
      try { fn(payload); } catch (err) { console.error(`[Superweapons] ${type} listener failed`, err); }
    }
  }

  // ---------- queries (UI F4a, AI F4b) ----------

  /** Match option: superweapons exist (Research.superweaponsEnabled is the one place reading world.settings) */
  get enabled() {
    const r = this.world.research;
    return r?.superweaponsEnabled ? r.superweaponsEnabled() : this.world.settings?.[RESEARCH_A9.superweaponsSetting] !== false;
  }

  /** The team's superweapon building (finished or not, alive), or null */
  buildingOf(team) {
    for (const s of this.world.structures) {
      if (s.team === team && !s.dead && !s.removed && s.stats?.superweapon) return s;
    }
    return null;
  }

  /** Number of the team's superweapon buildings (finished or not) – limit check */
  countOf(team) {
    let n = 0;
    for (const s of this.world.structures) if (s.team === team && !s.dead && !s.removed && s.stats?.superweapon) n++;
    return n;
  }

  /** May the team place another superweapon? (Stats.superweaponLimit, buildings under construction count) */
  canBuildMore(team) { return this.countOf(team) < superweaponLimit(); }

  /** { state, ratio, charge, chargeTime } of a superweapon building, or null */
  stateOf(structure) {
    const sw = structure?.superweapon;
    if (!sw) return null;
    return { state: sw.state, ratio: sw.ratio, charge: sw.charge, chargeTime: structure.stats.superweapon.chargeTime };
  }

  /** The team's finished superweapon is ready to launch */
  isReady(team) {
    const s = this.buildingOf(team);
    return Boolean(s && this.canLaunch(s));
  }

  /** Can this building be launched now (finished, alive, ready, option on)? */
  canLaunch(structure) {
    return Boolean(this.enabled && structure && !structure.dead && !structure.removed && structure.complete
      && !structure.status?.poweredOff && structure.superweapon?.state === SW_STATE.ready); // [A9] switched off (unpowerStructures) = no launch
  }

  /** New match: no strike or residue survives and ids start over (deterministic per match) */
  reset() {
    this.#clear();
    this.nextStrikeId = 1;
  }

  #clear() {
    this.strikes.length = 0;
    this.residues.length = 0;
    this.#plans.clear();
    this.#doses.clear();
  }

  /**
   * Strikes on the way (warning running), launch order (always the same array). Read-only objects:
   * { id, kind, race, team, source, x, z, radius, launchTick, descentTick, impactTick, seed } – seconds left: timeLeft(strike).
   * [SW1] x, z, radius = the warning circle; the real impact point is not in here.
   */
  activeStrikes() { return this.strikes; }

  /**
   * [SW1] Radiation zones, creation order (always the same array). Read-only objects:
   * { id (= id of its strike), kind, race, team, x, z, radius, startTick, endTick, seed }.
   * A zone waits until startTick (not harmful yet) and is removed in endTick.
   */
  activeResidues() { return this.residues; }

  /** [SW1] First zone that is harmful now and whose circle (+ margin) contains the point, or null. No allocation. */
  residueAt(x, z, margin = 0) {
    const tick = this.world.tick;
    for (const r of this.residues) {
      if (tick < r.startTick || tick >= r.endTick) continue;
      const reach = r.radius + margin;
      const dx = x - r.x;
      const dz = z - r.z;
      if (dx * dx + dz * dz <= reach * reach) return r;
    }
    return null;
  }

  /** Seconds until a strike hits */
  timeLeft(strike) { return Math.max(0, (strike.impactTick - this.world.tick) / this.#tickRate()); }

  /**
   * First active strike whose warning circle (+ margin) contains the point, or null (AI: units run out of it).
   * No allocation.
   */
  threatAt(x, z, margin = 0) {
    for (const s of this.strikes) {
      const r = s.radius + margin;
      const dx = x - s.x;
      const dz = z - s.z;
      if (dx * dx + dz * dz <= r * r) return s;
    }
    return null;
  }

  // ---------- launch (only from the launchSuperweapon command) ----------

  /**
   * Fires a ready superweapon at (x, z) = centre of the warning circle. Called by the command executor only (deterministic).
   * @returns {object|null} the strike
   */
  launch(structure, x, z) {
    if (!this.canLaunch(structure)) return null;
    const def = structure.stats.superweapon;
    const tick = this.world.tick;
    const rate = this.#tickRate();
    const warnTicks = Math.max(1, Math.round(def.warningTime * rate));
    const descentTicks = Math.min(warnTicks, Math.max(0, Math.round((def.descentTime ?? 0) * rate)));
    const strike = {
      id: this.nextStrikeId++,
      kind: structure.unitId,
      race: structure.race,
      team: structure.team,
      source: structure.eid,
      x, z,
      radius: warningRadius(def),
      launchTick: tick,
      descentTick: tick + warnTicks - descentTicks,
      impactTick: tick + warnTicks,
      seed: structure.eid * SUPERWEAPON.seedEidFactor + tick, // visual only; known at launch, so never the impact point
    };
    this.strikes.push(strike);
    this.#plans.set(strike.id, this.#pickImpact(def, x, z));
    const sw = structure.superweapon;
    sw.charge = 0;
    sw.ratio = 0;
    sw.state = SW_STATE.cooldown;
    structure.onSuperweaponLaunch?.();
    WARNING_EVENT.strike = strike;
    this.#emit('warning', WARNING_EVENT);
    WARNING_EVENT.strike = null;
    const e = LAUNCH_EVENT;
    e.kind = strike.kind; e.race = strike.race; e.team = strike.team; e.source = strike.source;
    e.from.set(structure.position.x, structure.position.y + (structure.bodyHeight ?? 0) * SUPERWEAPON.launchHeightFactor, structure.position.z);
    e.ascentTime = def.ascentTime ?? 0;
    e.seed = strike.seed;
    this.#emit('launch', e);
    return strike;
  }

  /**
   * [SW1] Draws the real impact point: uniform in the disc around (x, z) in which the destruction circle still lies inside
   * the warning circle, then cut to the map. Rejection sampling instead of sin / cos (the same on every engine); (x, z)
   * is inside the map, so the cut only moves the point closer to the centre.
   */
  #pickImpact(def, x, z) {
    const rng = this.world.rng;
    const spread = Math.max(0, warningRadius(def) - (def.radius ?? 0));
    let dx = 0;
    let dz = 0;
    if (spread > 0) {
      do {
        dx = rng.range(-1, 1);
        dz = rng.range(-1, 1);
      } while (dx * dx + dz * dz > 1);
    }
    const half = this.world.nav?.half ?? Infinity;
    return {
      def,
      x: Math.max(-half, Math.min(half, x + dx * spread)),
      z: Math.max(-half, Math.min(half, z + dz * spread)),
      descended: false,
    };
  }

  // ---------- per tick ----------

  update(dt) {
    const world = this.world;
    const eco = world.economy;
    for (const s of world.structures) {
      // `unpowerStructures`: a hit building stays without power (overrides Economy's structure.powered of this tick)
      const st = s.status;
      if (st && st.powerOffTimer > 0) {
        st.tickPowerOff(dt);
        if (!s.dead) s.powered = false;
      }
      const sw = s.superweapon;
      if (!sw || s.dead || s.removed || !s.complete) continue;
      if (sw.state === SW_STATE.cooldown) {
        if (!this.#hasStrikeFrom(s.eid)) sw.state = SW_STATE.charging; // impact done: charge again
        else continue;
      }
      if (sw.state === SW_STATE.ready) continue;
      const def = s.stats.superweapon;
      const need = (def.chargeEnergyPerSecond ?? 0) * dt;
      if (need > 0 && eco?.accounts?.[s.team]) {
        if (eco.amount(s.team, 'energy') < need) { sw.state = SW_STATE.stalled; continue; }
        eco.add(s.team, 'energy', -need, 'spend');
        if (eco.drainAcc) eco.drainAcc[s.team] += need; // shown in the energy flow of the next tick
      }
      sw.charge = Math.min(def.chargeTime, sw.charge + dt);
      sw.ratio = def.chargeTime > 0 ? sw.charge / def.chargeTime : 1;
      sw.state = sw.charge >= def.chargeTime ? SW_STATE.ready : SW_STATE.charging;
    }
    const tick = world.tick;
    if (this.strikes.length) {
      for (const strike of this.strikes) {
        if (tick < strike.descentTick) continue;
        const plan = this.#plans.get(strike.id);
        if (!plan.descended) this.#descend(strike, plan);
      }
      // Impacts in launch order; a strike is removed before its effects run (a listener sees the final list)
      for (let i = this.#firstDue(tick); i >= 0; i = this.#firstDue(tick)) {
        const strike = this.strikes.splice(i, 1)[0];
        const plan = this.#plans.get(strike.id);
        this.#plans.delete(strike.id);
        this.#impact(strike, plan);
      }
    }
    if (this.residues.length) this.#tickResidues(tick);
  }

  /**
   * [SW1] Mixes the superweapon state into World.stateHash: buildings (state, charge), strikes with their secret impact
   * point, residues. Mixes nothing in a match without any of them. `pos` / `val` = rounding of the world hash.
   */
  hashInto(mix, pos, val) {
    for (const s of this.world.structures) {
      const sw = s.superweapon;
      if (!sw) continue;
      mix(s.eid ?? -1);
      mix(SW_STATES.indexOf(sw.state));
      mix(val(sw.charge));
    }
    for (const strike of this.strikes) {
      const plan = this.#plans.get(strike.id);
      mix(strike.id);
      mix(strike.source);
      mix(pos(strike.x));
      mix(pos(strike.z));
      mix(strike.impactTick);
      mix(pos(plan.x));
      mix(pos(plan.z));
    }
    for (const r of this.residues) {
      mix(r.id);
      mix(pos(r.x));
      mix(pos(r.z));
      mix(r.startTick);
      mix(r.endTick);
    }
  }

  /** Drops strikes, residues and listeners (match thrown away); the buildings keep their own state */
  dispose() {
    this.#clear();
    for (const set of Object.values(this.listeners)) set.clear();
  }

  #firstDue(tick) {
    for (let i = 0; i < this.strikes.length; i++) if (tick >= this.strikes[i].impactTick) return i;
    return -1;
  }

  #hasStrikeFrom(eid) {
    for (const s of this.strikes) if (s.source === eid) return true;
    return false;
  }

  #tickRate() { return SIM.tickRate; }

  /** The warhead appears above its target: from now on everybody may know where it falls */
  #descend(strike, plan) {
    plan.descended = true;
    const e = DESCENT_EVENT;
    e.kind = strike.kind; e.race = strike.race; e.team = strike.team;
    e.at.set(plan.x, this.world.heightAt(plan.x, plan.z), plan.z);
    e.fallTime = this.timeLeft(strike);
    e.radius = plan.def.radius ?? 0;
    e.seed = strike.seed;
    this.#emit('descent', e);
  }

  // ---------- impact ----------

  /** @param {{ def: object, x: number, z: number }} plan  the real impact point and the weapon data at launch */
  #impact(strike, plan) {
    const world = this.world;
    const def = plan.def;
    const r = def.radius ?? 0;
    const e = IMPACT_EVENT;
    e.kind = strike.kind; e.race = strike.race; e.team = strike.team;
    e.at.set(plan.x, world.heightAt(plan.x, plan.z), plan.z);
    e.radius = r;
    e.seed = strike.seed;
    this.#emit('impact', e);
    // Damage credited to the building (XP / attacker); it may be gone already – the team stays the launcher's
    const attacker = world.entityById(strike.source) ?? { team: strike.team };
    for (const m of world.mechs) {
      if (m.destroyed || m.removed) continue;
      const d = unitDistance(m, plan);
      if (d <= r) hitUnit(world, attacker, m, def, falloff(def, d));
    }
    for (const v of world.vehicles) {
      if (v.destroyed || v.removed) continue;
      const d = unitDistance(v, plan);
      if (d <= r) hitUnit(world, attacker, v, def, falloff(def, d));
    }
    for (const c of world.crews) {
      if (c.dead || c.removed || c.inside) continue;
      const d = unitDistance(c, plan);
      if (d <= r) hitUnit(world, attacker, c, def, falloff(def, d));
    }
    for (const s of world.structures) {
      if (s.dead || s.removed) continue;
      const d = structureDistance(s, plan);
      if (d <= r) hitStructure(attacker, s, def, falloff(def, d));
    }
    if (def.residue) this.#addResidue(strike, plan, def.residue);
  }

  // ---------- [SW1] residue (radiation) ----------

  #addResidue(strike, plan, spec) {
    const rate = this.#tickRate();
    const interval = Math.max(1, Math.round(spec.tickInterval * rate));
    const startTick = this.world.tick + Math.max(0, Math.round((spec.delay ?? 0) * rate));
    this.residues.push({
      id: strike.id,
      kind: strike.kind,
      race: strike.race,
      team: strike.team,
      x: plan.x,
      z: plan.z,
      radius: spec.radius ?? 0,
      startTick,
      endTick: startTick + Math.max(1, Math.round(spec.duration * rate)),
      seed: strike.seed,
    });
    const damage = {};
    for (const t of DAMAGE_TYPES) damage[t] = ((spec.damagePerSecond?.[t] ?? 0) * interval) / rate;
    this.#doses.set(strike.id, { source: strike.source, attacker: { team: strike.team }, interval, damage });
  }

  /** Zones in creation order; each gives a dose every `interval` ticks from startTick on (overlap: #irradiate), until endTick */
  #tickResidues(tick) {
    for (let i = 0; i < this.residues.length;) {
      const r = this.residues[i];
      if (tick >= r.endTick) {
        this.residues.splice(i, 1);
        this.#doses.delete(r.id);
        continue;
      }
      const dose = this.#doses.get(r.id);
      if (tick >= r.startTick && (tick - r.startTick) % dose.interval === 0) this.#irradiate(i, dose, tick);
      i++;
    }
  }

  /**
   * One dose of zone `index` for every unit in it (all teams): mechs, ground vehicles, crews on foot; no aircraft, no
   * buildings. Overlapping zones do not add up: a unit gets only the doses of the oldest active zone it stands in.
   */
  #irradiate(index, dose, tick) {
    const world = this.world;
    const attacker = world.entityById(dose.source) ?? dose.attacker;
    for (const m of world.mechs) {
      if (!m.destroyed && !m.removed && this.#dosedBy(m, index, tick)) dealDamage(attacker, m, dose.damage, null, true);
    }
    for (const v of world.vehicles) {
      if (!v.destroyed && !v.removed && !v.airborne && this.#dosedBy(v, index, tick)) dealDamage(attacker, v, dose.damage, null, true);
    }
    for (const c of world.crews) {
      if (!c.dead && !c.removed && !c.inside && this.#dosedBy(c, index, tick)) dealDamage(attacker, c, dose.damage, null, true);
    }
  }

  /** Is zone `index` the oldest active one the unit stands in? (ended zones before it are already removed) */
  #dosedBy(u, index, tick) {
    const r = this.residues[index];
    if (unitDistance(u, r) > r.radius) return false;
    for (let i = 0; i < index; i++) {
      const older = this.residues[i];
      if (tick >= older.startTick && unitDistance(u, older) <= older.radius) return false;
    }
    return true;
  }
}

// ---------- effects of one impact ----------

/** Edge distance (XZ) from a point { x, z } to a unit's circle */
function unitDistance(u, p) {
  return Math.max(0, Math.hypot(u.position.x - p.x, u.position.z - p.z) - (u.radius ?? 0));
}

/** Distance (XZ) from a point { x, z } to a building's footprint box (world axes) */
function structureDistance(s, p) {
  const f = s.footprint;
  if (!f) return unitDistance(s, p);
  const dx = Math.max(0, Math.abs(p.x - s.position.x) - f.halfX);
  const dz = Math.max(0, Math.abs(p.z - s.position.z) - f.halfZ);
  return Math.hypot(dx, dz);
}

/** [SW1] Share of the damage at edge distance d: 1 in the centre, linearly down to edgeDamageFactor at the radius */
function falloff(def, d) {
  return def.radius > 0 ? 1 + ((def.edgeDamageFactor ?? 1) - 1) * (d / def.radius) : 1;
}

function hasDamage(dmg) {
  if (!dmg) return false;
  for (const t in dmg) if (dmg[t] > 0) return true;
  return false;
}

/** `share` = falloff of the damage; a mech takes it with its whole body (not one random part) */
function hitUnit(world, attacker, unit, def, share) {
  if (hasDamage(def.damage)) dealDamage(attacker, unit, scaleDamage(def.damage, share), null, true);
  if (def.stunUnits > 0 && !unit.destroyed && !unit.removed && !unit.inside) {
    statusOf(unit, world).stun(def.stunUnits, def.stunUnits); // a superweapon stun is longer than rules.effects.stunMaxDuration
  }
}

function hitStructure(attacker, s, def, share) {
  const world = s.world;
  if (def.destroysWalls && isWallPart(s.stats)) { s.destroy(); return; }
  if (hasDamage(def.damage)) dealDamage(attacker, s, scaleDamage(def.damage, share * (def.structureDamageFactor ?? 1)), null);
  if (def.structureHpFraction > 0 && !s.dead) {
    // Loses this share of its max HP whatever its armour: raw damage = wanted HP × (scale + armour) / scale
    // [FP1] ÷ the race's damageTaken (Stats.applyArmor multiplies by it after armour), so resistance does not change it
    const scale = getStats().rules.armorScale ?? 1;
    const armor = Math.max(0, s.stats?.armor?.physical ?? 0);
    const taken = s.stats?.armor?.damageTaken?.physical ?? 1;
    const raw = (s.maxHp * def.structureHpFraction * (scale + armor)) / scale;
    dealDamage(attacker, s, { physical: taken > 0 ? raw / taken : raw }, null);
  }
  if (def.unpowerStructures > 0 && !s.dead && world) {
    statusOf(s, world).powerOff(def.unpowerStructures);
    s.powered = false;
  }
}

/** Wall posts, wall segments and gates (data flags: placement 'wall', gateUpgrade, gate) */
const isWallPart = (stats) => Boolean(stats && (stats.placement === 'wall' || stats.gateUpgrade || stats.gate));

/** Damage × k in the shared scratch object (valid until the next call) */
function scaleDamage(dmg, k) {
  for (const t of DAMAGE_TYPES) SCALED[t] = (dmg[t] ?? 0) * k;
  return SCALED;
}
