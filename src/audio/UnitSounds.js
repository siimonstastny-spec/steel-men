// Steel Men – [Z5] sounds of moving units near the listener (presentation only, one instance per match):
//   engines   moving vehicles: a loop per vehicle by stats mobility.movementType (data unitSounds.engines), the nearest
//             unitSounds.maxEngines; a harvesting drill truck plays unitSounds.drill.event instead (or on top)
//   steps     the nearest unitSounds.steps.maxMechs walking mechs: one step per stride (interval from the speed and the
//             legs' walk animation reference speed), heavier mech = lower pitch
//   servo     a mech near the listener turns noticeably or switches its attack target (throttled per mech)
// Everything comes from data/sounds.json → unitSounds (event names, caps, thresholds). Reads the world, never writes it,
// no world.rng, no allocation in update (fixed slot pools, own nearest-N selection). Hostile units the local player
// cannot see stay silent (no information through the fog). Loops: Loops.js (cap AUDIO.maxLoops, fades, mute).
import { AUDIO, MECH } from '../config.js';
import { play, soundData, listenerPosition, isAudioRunning } from './Sound.js';
import { startLoop, stopLoop } from './Loops.js';
import { localTeam } from '../core/LocalPlayer.js';
import { areAllies } from '../game/Alliances.js';

const loopOpts = { position: null }; // reused startLoop options
const stepOpts = { position: null, rate: 1 }; // reused play options

/** Engine / drill loop of one vehicle (pooled) */
class LoopSlot {
  constructor() { this.unit = null; this.handle = null; this.event = null; this.keep = false; }
}

/** Step timer of one walking mech (pooled) */
class StepSlot {
  constructor() { this.unit = null; this.timer = 0; this.keep = false; }
}

/** Fixed-size "N nearest" selection without sorting or allocation */
class Nearest {
  constructor(capacity) { this.units = new Array(capacity).fill(null); this.d2 = new Float64Array(capacity); this.count = 0; this.cap = capacity; }
  reset(cap) { for (let i = 0; i < this.count; i++) this.units[i] = null; this.count = 0; this.cap = Math.min(cap, this.units.length); }
  offer(u, d2) {
    if (this.cap <= 0) return;
    let i = this.count;
    if (i === this.cap) { if (d2 >= this.d2[i - 1]) return; i--; } else this.count++;
    while (i > 0 && this.d2[i - 1] > d2) { this.units[i] = this.units[i - 1]; this.d2[i] = this.d2[i - 1]; i--; }
    this.units[i] = u; this.d2[i] = d2;
  }
}

export class UnitSounds {
  /** @param {{ world: object }} opts World (reads vehicles, mechs, fog) */
  constructor({ world }) {
    this.world = world;
    this.timer = 0;
    const cap = AUDIO.unitSoundSlots;
    this.loops = [];
    for (let i = 0; i < cap; i++) this.loops.push(new LoopSlot());
    this.steps = [];
    for (let i = 0; i < cap; i++) this.steps.push(new StepSlot());
    this.nearVehicles = new Nearest(cap);
    this.nearMechs = new Nearest(cap);
    // WeakMaps: mechs that leave the world are dropped by the GC (no clean-up loop, no iterator per scan)
    this.servoYaw = new WeakMap();    // mech -> yaw at its last servo sound (or first sight)
    this.servoTarget = new WeakMap(); // mech -> attack target at the last check
    this.servoMs = new WeakMap();     // mech -> ms (performance.now, UI only) of its last servo sound
  }

  /** Call every rendered frame with the real frame time (s) */
  update(dt) {
    if (!this.world) return;
    const cfg = soundData()?.unitSounds;
    if (!cfg) return;
    this.#stepTimers(dt, cfg);
    this.timer -= dt;
    if (this.timer > 0) return;
    this.timer = 1 / (cfg.updateHz > 0 ? cfg.updateHz : AUDIO.unitSoundDefaultHz);
    try { this.#scan(cfg); } catch (err) { console.warn('[sound] unit sounds failed', err); }
  }

  /** Hostile units the local player does not see make no sound */
  #audible(u, team) {
    if (u.team === team || areAllies(team, u.team)) return true;
    try { return this.world.fog?.isVisible?.(u) ?? true; } catch { return true; }
  }

  #scan(cfg) {
    const L = listenerPosition();
    const team = localTeam();
    const max2 = AUDIO.maxDistance * AUDIO.maxDistance;
    const nv = this.nearVehicles, nm = this.nearMechs;
    nv.reset(cfg.maxEngines ?? 0);
    nm.reset(cfg.steps?.maxMechs ?? 0);
    const running = isAudioRunning() && L;
    if (running) {
      const minEngine = cfg.engineMinSpeed ?? 0;
      const vehicles = this.world.vehicles ?? [];
      for (let i = 0; i < vehicles.length; i++) {
        const v = vehicles[i];
        if (v.removed || v.destroyed || v.dead || !v.position) continue;
        const harvesting = cfg.drill && v.activity === cfg.drill.activity;
        if (!harvesting && !((v.speed ?? 0) > minEngine) && !cfg.idle) continue;
        const dx = v.position.x - L.x, dz = v.position.z - L.z;
        const d2 = dx * dx + dz * dz;
        if (d2 >= max2 || !this.#audible(v, team)) continue;
        // [NM3-W2] a walking vehicle (mobility.chassis == steps.vehicleChassis, the Crab) steps like a mech instead of a motor loop
        if (cfg.steps?.vehicleChassis && v.stats?.mobility?.chassis === cfg.steps.vehicleChassis) {
          if ((v.speed ?? 0) > (cfg.steps.minSpeed ?? 0)) nm.offer(v, d2);
          continue;
        }
        nv.offer(v, d2);
      }
      const minStep = cfg.steps?.minSpeed ?? 0;
      const servoMax2 = (cfg.servo?.maxDistance ?? 0) ** 2;
      const mechs = this.world.mechs ?? [];
      for (let i = 0; i < mechs.length; i++) {
        const m = mechs[i];
        if (m.removed || m.destroyed || !m.position) continue;
        const dx = m.position.x - L.x, dz = m.position.z - L.z;
        const d2 = dx * dx + dz * dz;
        if (d2 >= max2) continue;
        if (!this.#audible(m, team)) continue;
        if (m.inFlight || m.bay || (m.boardTimer ?? 0) > 0) continue; // no steps, no servo
        if (d2 < servoMax2) this.#servo(m, cfg.servo);
        if ((m.speed ?? 0) > minStep && !m.hopping) nm.offer(m, d2);
      }
    }
    this.#assignLoops(cfg, nv);
    this.#assignSteps(nm);
  }

  /** Loop event of a vehicle, or null */
  #loopEvent(v, cfg) {
    if (cfg.drill && v.activity === cfg.drill.activity) return cfg.drill.event;
    return cfg.engines?.[v.stats?.mobility?.movementType] ?? cfg.engines?.default ?? null;
  }

  #assignLoops(cfg, near) {
    const slots = this.loops;
    for (let i = 0; i < slots.length; i++) slots[i].keep = false;
    for (let k = 0; k < near.count; k++) {
      const v = near.units[k];
      const event = this.#loopEvent(v, cfg);
      if (!event) continue;
      let slot = null;
      for (let i = 0; i < slots.length; i++) if (slots[i].unit === v) { slot = slots[i]; break; }
      if (slot && slot.event !== event) { stopLoop(slot.handle); slot.handle = null; slot.event = null; }
      if (!slot) for (let i = 0; i < slots.length; i++) if (!slots[i].unit) { slot = slots[i]; break; }
      if (!slot) break;
      slot.unit = v;
      slot.keep = true;
      if (slot.handle === null) {
        loopOpts.position = v.position; // kept by reference: the loop follows the vehicle
        slot.handle = startLoop(event, loopOpts);
        loopOpts.position = null;
        slot.event = slot.handle === null ? null : event;
        if (slot.handle === null) { slot.unit = null; slot.keep = false; }
      }
    }
    for (let i = 0; i < slots.length; i++) {
      const s = slots[i];
      if (s.keep || !s.unit) continue;
      if (s.handle !== null) stopLoop(s.handle);
      s.unit = null; s.handle = null; s.event = null;
    }
  }

  #assignSteps(near) {
    const slots = this.steps;
    for (let i = 0; i < slots.length; i++) slots[i].keep = false;
    for (let k = 0; k < near.count; k++) {
      const m = near.units[k];
      let slot = null;
      for (let i = 0; i < slots.length; i++) if (slots[i].unit === m) { slot = slots[i]; break; }
      if (!slot) {
        for (let i = 0; i < slots.length; i++) if (!slots[i].unit) { slot = slots[i]; break; }
        if (!slot) break;
        slot.unit = m;
        slot.timer = Math.random() * AUDIO.unitStepStartJitter; // two mechs starting together do not step in unison
      }
      slot.keep = true;
    }
    for (let i = 0; i < slots.length; i++) if (!slots[i].keep) slots[i].unit = null;
  }

  /** Every frame: step timers of the selected mechs */
  #stepTimers(dt, cfg) {
    const S = cfg.steps;
    if (!S?.event) return;
    for (let i = 0; i < this.steps.length; i++) {
      const slot = this.steps[i];
      const m = slot.unit;
      if (!m) continue;
      if (m.removed || m.destroyed || m.inFlight || m.hopping || !((m.speed ?? 0) > (S.minSpeed ?? 0))) { slot.unit = null; continue; }
      slot.timer -= dt;
      if (slot.timer > 0) continue;
      // one stride at the legs' walk-animation reference speed lasts S.intervalAtRef s; faster walking = shorter
      const ref = m.moveAnimRef > 0 ? m.moveAnimRef : MECH.walkAnimRefSpeed;
      slot.timer = Math.max(S.minInterval ?? 0, (S.intervalAtRef ?? 0) * ref / m.speed);
      stepOpts.position = m.position;
      stepOpts.rate = stepRate(m, S);
      play(S.event, stepOpts);
      stepOpts.position = null;
    }
  }

  /** Servo whine when a mech turns past the threshold or switches its attack target (throttled per mech) */
  #servo(m, S) {
    if (!S?.event) return;
    const yaw = m.rotation?.y ?? 0;
    const target = m.order?.type === 'attack' ? m.order.target ?? null : null;
    const lastYaw = this.servoYaw.get(m);
    const lastTarget = this.servoTarget.get(m);
    this.servoTarget.set(m, target);
    if (lastYaw === undefined) { this.servoYaw.set(m, yaw); return; }
    const d = Math.atan2(Math.sin(yaw - lastYaw), Math.cos(yaw - lastYaw));
    const turned = Math.abs(d) >= (S.yawThreshold ?? Infinity);
    const retarget = target !== null && lastTarget !== undefined && target !== lastTarget;
    if (!turned && !retarget) return;
    this.servoYaw.set(m, yaw);
    const now = performance.now();
    const last = this.servoMs.get(m);
    if (last !== undefined && now - last < (S.cooldownMs ?? 0)) return;
    this.servoMs.set(m, now);
    stepOpts.position = m.position;
    stepOpts.rate = 1;
    play(S.event, stepOpts);
    stepOpts.position = null;
  }

  /** Debug: { engines, steppers } */
  stats() {
    let engines = 0, steppers = 0;
    for (let i = 0; i < this.loops.length; i++) if (this.loops[i].handle !== null) engines++;
    for (let i = 0; i < this.steps.length; i++) if (this.steps[i].unit) steppers++;
    return { engines, steppers };
  }

  dispose() {
    for (let i = 0; i < this.loops.length; i++) {
      const s = this.loops[i];
      if (s.handle !== null) stopLoop(s.handle);
      s.unit = null; s.handle = null; s.event = null;
    }
    for (let i = 0; i < this.steps.length; i++) this.steps[i].unit = null;
    this.nearVehicles.reset(0);
    this.nearMechs.reset(0);
    this.servoYaw = new WeakMap();
    this.servoTarget = new WeakMap();
    this.servoMs = new WeakMap();
    this.world = null;
  }
}

/** Step pitch: (massRef / mech mass) ^ massExponent, clamped (mass = sum of the parts' stats mass) */
function stepRate(m, S) {
  if (!(S.massRef > 0)) return 1;
  let mass = 0;
  const parts = m.parts;
  if (parts) for (const key in parts) mass += parts[key]?.stats?.mass ?? 0;
  if (!(mass > 0)) return 1;
  const r = Math.pow(S.massRef / mass, S.massExponent ?? 0);
  return Math.min(S.maxRate ?? r, Math.max(S.minRate ?? r, r));
}
