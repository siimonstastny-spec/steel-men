// Steel Men – [A6] match announcements of the local player (Announcer.js), one instance per match.
//   mech/vehicle/crewReady, researchComplete   Production.addCompleteListener (item of the local team)
//   buildingComplete               a local building turned complete since the last poll
//   baseUnderAttack                [Z1] a finished local building lost HP since the last poll
//   unitsUnderAttack / harvesterUnderAttack   [Z1][Z4] a local unit (harvester) lost HP since the last poll
//   [Z4] allyUnderAttack, unitLost / buildingLost / crewLost, unitPromoted, repairComplete, superweaponReady /
//   Detected / LaunchOwn / LaunchEnemy (superweapons 'warning'), stealthDetected, oreDepleted, supplyIncoming,
//   victory / defeat / allyDefeated / playerDefeated (opts.match); sounds jumpJet / cloakOn of visible units.
// Cooldowns, classes and sounds are data (data/sounds.json → announcements). Presentation only: reads the world, never
// writes it, no world.rng – the simulation and its hash cannot change.
// The world is polled every SOUND_HOOKS.pollIntervalSec of real time from update(dt) (main.js render loop); when more
// than SOUND_HOOKS.silentTickGap ticks passed between two polls (hidden tab pump, fast-forward) the changes are only
// taken as the new baseline, so a catch-up never fires a burst of stale announcements.
import { SOUND_HOOKS } from '../config.js';
import { announce } from './Announcer.js';
import { play } from './Sound.js';
import { localTeam } from '../core/LocalPlayer.js';
import { areAllies } from '../game/Alliances.js';

const at = { position: null }; // reused announce() options

/** announce() with the place of a unit (kept only as x / z by the Announcer) */
function announceAt(id, unit) {
  at.position = unit?.position ?? null;
  announce(id, at);
  at.position = null;
}

const gone = (u) => u.removed || u.destroyed || u.dead;

/** Current HP of a unit or building; a mech sums its parts (no allocation) */
function hpOf(u) {
  if (!u.parts) return u.hp ?? 0;
  let sum = 0;
  for (const key in u.parts) sum += u.parts[key]?.hp ?? 0;
  return sum;
}

// [Z4] per-unit flags of the last poll (GameSounds.flags)
const F_FLIGHT = 1, F_CLOAKED = 2, F_VISIBLE = 4, F_DETECTED = 8, F_REPAIRING = 16;
const isCrewUnit = (u) => !u.isMech && !u.isVehicle && !u.isStructure;
const strikePos = { x: 0, z: 0 }; // reused position of a superweapon strike
const swPlay = { position: null, delay: 0 }; // [SW1-W2] reused play() options of the superweapon sounds

export class GameSounds {
  /**
   * @param {object} opts
   * @param {object} opts.world        World (reads units, tick, fog, superweapons, supplyLast)
   * @param {object} [opts.production] Production (addCompleteListener); default world.production
   * @param {object} [opts.match]      [Z4] Match (reads result, eliminated) for victory / defeat / eliminations
   */
  constructor({ world, production = world?.production ?? null, match = null }) {
    this.world = world;
    this.match = match;
    this.hp = new Map();          // local unit / building -> HP at the last poll
    this.allyHp = new Map();      // [Z4] allied finished building -> HP
    this.building = new Set();    // local buildings not complete at the last poll
    this.flags = new Map();       // [Z4] any unit -> F_* bits (flight, cloak, visibility, repair)
    this.ranks = new Map();       // [Z4] local crew / vehicle -> rank at the last poll
    this.swState = new Map();     // [Z4] local superweapon building -> charge state
    this.swSeen = new Set();      // [Z4] hostile superweapon buildings already announced
    this.harvestOf = new Map();   // [Z4] local harvester -> deposit it mined
    this.depleted = new Set();    // [Z4] deposits whose depletion was announced
    this.eliminated = new Set();  // [Z4] teams whose elimination was announced
    this.resultSeen = false;
    this.supplyTick = undefined;  // [Z4] world.supplyLast[local team] at the last poll
    this.timer = 0;
    this.onAttacked = null;       // [C1-attackFlash] optional (kind: 'building' | 'harvester' | 'unit', unit) => void
    this.lastTick = world?.tick ?? 0;
    this.primed = false;          // the first poll only records the baseline
    this.unlisten = production?.addCompleteListener?.((item) => this.#onComplete(item)) ?? null;
    this.unlistenSw = world?.superweapons?.on?.('warning', (e) => this.#onStrike(e)) ?? null; // [Z4]
    // [SW1-W2] warhead sounds: launch (from the building), descent (falling), impact (explosion, heard far away)
    this.unlistenSwFx = [
      this.#listenSw('launch', (e) => this.#onSwLaunch(e)),
      this.#listenSw('descent', (e) => this.#onSwDescent(e)),
      this.#listenSw('impact', (e) => this.#onSwImpact(e)),
    ];
    this.objectiveStates = new Map(); // [Z4] campaign objective id -> last announced state
    this.scenario = world?.scenario ?? null;
    this.onObjective = (e) => this.#onObjective(e);
    this.scenario?.on?.('objective', this.onObjective);
  }

  /** [Z4] campaign objective changed (Scenario 'objective' event; progress-only events are ignored) */
  #onObjective(e) {
    if (!e?.id) return;
    const before = this.objectiveStates.get(e.id);
    if (before === e.state) return;
    this.objectiveStates.set(e.id, e.state);
    const id = SOUND_HOOKS.objectiveEvents[e.state];
    if (id) announce(id);
  }

  #onComplete(item) {
    if (item?.team !== localTeam()) return;
    const name = SOUND_HOOKS.productionEvents[item.kind];
    if (name) announce(name);
  }

  /** [Z4] superweapon launch warning: allied launch = own, any other = enemy */
  #onStrike(e) {
    const s = e?.strike;
    const team = localTeam();
    if (!s || team == null || team < 0) return;
    strikePos.x = s.x; strikePos.z = s.z;
    at.position = strikePos;
    announce(areAllies(team, s.team) ? 'superweaponLaunchOwn' : 'superweaponLaunchEnemy', at);
    at.position = null;
  }

  /** [SW1-W2] subscribes to a superweapon event; an event the simulation does not have (yet) is skipped. Returns the unsubscribe or null */
  #listenSw(type, fn) {
    try { return this.world?.superweapons?.on?.(type, fn) ?? null; } catch { return null; }
  }

  /** [SW1-W2] A live event: not the first poll, not a replay / hidden-tab catch-up (many ticks since the last poll), not a spectator */
  #swLive() {
    const world = this.world;
    const team = localTeam();
    if (!world || !this.primed || team == null || team < 0) return false;
    return (world.tick ?? 0) - this.lastTick <= SOUND_HOOKS.superweapon.liveTickGap;
  }

  /** [SW1-W2] play() of a superweapon sound event at a point (delay in s) */
  #swSound(event, position, delay) {
    swPlay.position = position;
    swPlay.delay = delay;
    play(event, swPlay);
    swPlay.position = null;
  }

  /** [SW1-W2] launch: silent for a building the local player does not see (like #visible) */
  #onSwLaunch(e) {
    if (!e?.from || !this.#swLive()) return;
    const team = localTeam();
    const seen = areAllies(team, e.team) || (this.world.fog?.isPointVisible?.(e.from.x, e.from.z) ?? true);
    if (seen) this.#swSound(SOUND_HOOKS.superweapon.launch, e.from, 0);
  }

  /** [SW1-W2] the warhead appears above the target and falls */
  #onSwDescent(e) {
    if (!e?.at || !this.#swLive()) return;
    this.#swSound(SOUND_HOOKS.superweapon.descent, e.at, 0);
  }

  /** [SW1-W2] explosion: the events are global (no distance falloff, no fog), only the pan follows the point */
  #onSwImpact(e) {
    if (!e?.at || !this.#swLive()) return;
    const table = SOUND_HOOKS.superweapon.impact;
    const list = table[e.kind] ?? table.default;
    for (let i = 0; i < list.length; i++) this.#swSound(list[i][0], e.at, list[i][1]);
  }

  /** [Z4] seen by the local player (own units always) */
  #visible(u, team) {
    if (u.team === team) return true;
    try { return this.world.fog?.isVisible?.(u) ?? true; } catch { return true; }
  }

  /** Call every rendered frame with the real frame time (s) */
  update(dt) {
    if (!this.world) return;
    this.timer -= dt;
    if (this.timer > 0) return;
    this.timer = SOUND_HOOKS.pollIntervalSec;
    this.#poll();
  }

  #poll() {
    const world = this.world;
    const tick = world.tick ?? 0;
    const canAnnounce = this.primed && tick - this.lastTick <= SOUND_HOOKS.silentTickGap;
    this.lastTick = tick;
    this.primed = true;
    const team = localTeam();
    if (team == null || team < 0) return; // spectator: no announcements
    let attackedBuilding = null;
    let attackedUnit = null;
    let attackedHarvester = null;
    let attackedAlly = null;
    let finished = null;
    let promoted = null;
    let repaired = null;
    let swReady = null;
    let swDetected = null;
    let detected = null;
    for (const u of world.units) {
      if (gone(u)) continue;
      const prev = this.#effects(u, team, canAnnounce); // flags of the last poll (updated to now)
      if (u.team !== team) {
        if (u.isStructure && u.complete && areAllies(team, u.team)) { // [Z4] allied building lost HP
          const hp = hpOf(u);
          const before = this.allyHp.get(u);
          if (before !== undefined && before - hp >= SOUND_HOOKS.attackMinHpLoss) attackedAlly ??= u;
          this.allyHp.set(u, hp);
        }
        if (u.isStructure && u.superweapon && !areAllies(team, u.team) && !this.swSeen.has(u) && this.#visible(u, team)) {
          this.swSeen.add(u);
          swDetected ??= u;
        }
        const f = this.flags.get(u) ?? 0;
        if ((f & F_DETECTED) && !this.#reportedDetect.has(u)) {
          this.#reportedDetect.add(u);
          detected ??= u;
        }
        continue;
      }
      const hp = hpOf(u);
      const before = this.hp.get(u);
      if (before !== undefined && before - hp >= SOUND_HOOKS.attackMinHpLoss) {
        if (u.isStructure) { if (u.complete) attackedBuilding ??= u; }
        else if (u.harvester) attackedHarvester ??= u;
        else attackedUnit ??= u;
      }
      this.hp.set(u, hp);
      if (u.rank !== undefined && !u.isStructure) { // [Z4] crew / vehicle rank went up
        const idx = u.rank?.index ?? -1; // rankFor builds a new object each time: compare the index
        const r = this.ranks.get(u);
        if (r !== undefined && idx > r) promoted ??= u;
        this.ranks.set(u, idx);
      }
      if (u.harvester) { // [Z4] remember the deposit a harvester mines (its order may clear when it runs dry)
        const d = u.order?.type === 'harvest' ? u.order.deposit : null;
        if (d) this.harvestOf.set(u, d);
      }
      if (u.isMech && (prev & F_REPAIRING) && !u.repairing && !u.damaged) repaired ??= u; // [Z4] field repair ended, mech intact
      if (!u.isStructure) continue;
      if (u.superweapon) { // [Z4]
        const st = u.superweapon.state;
        const was = this.swState.get(u);
        if (was !== undefined && was !== st && st === SOUND_HOOKS.superweaponReadyState) swReady ??= u;
        this.swState.set(u, st);
      }
      if (!u.complete) this.building.add(u);
      else if (this.building.delete(u)) finished ??= u;
    }
    // forget what left the world (or changed hands) – Map / Set deletion while iterating is safe
    let lostUnit = null, lostBuilding = null, lostCrew = null;
    const out = this.#teamOut(team); // surrender / disconnect / elimination removes everything: no burst of losses
    for (const u of this.hp.keys()) {
      if (!gone(u) && u.team === team) continue;
      // [Z4] destroyed, not boarded / sold / captured; [UPR2-W4] nor a wall segment rebuilt into a gate (upgradeGate: .upgraded)
      if (!out && u.team === team && (u.destroyed || u.dead) && !u.upgraded) {
        if (u.isStructure) lostBuilding ??= u;
        else if (isCrewUnit(u)) { if (!u.inside) lostCrew ??= u; } // a crew inside a mech: the mech's loss is reported
        else lostUnit ??= u;
      }
      this.hp.delete(u);
    }
    for (const u of this.building) if (gone(u) || u.team !== team) this.building.delete(u);
    for (const u of this.allyHp.keys()) if (gone(u) || !areAllies(team, u.team)) this.allyHp.delete(u);
    for (const u of this.ranks.keys()) if (gone(u) || u.team !== team) this.ranks.delete(u);
    for (const u of this.swState.keys()) if (gone(u) || u.team !== team) this.swState.delete(u);
    for (const u of this.swSeen) if (gone(u)) this.swSeen.delete(u);
    for (const u of this.flags.keys()) if (gone(u)) this.flags.delete(u);
    for (const u of this.#reportedDetect) if (gone(u) || !u.cloaked) this.#reportedDetect.delete(u);
    let depleted = null;
    for (const v of this.harvestOf.keys()) { // keys(): no [key, value] entry arrays
      if (gone(v) || v.team !== team) { this.harvestOf.delete(v); continue; }
      const d = this.harvestOf.get(v);
      if (d.depleted && !this.depleted.has(d)) { this.depleted.add(d); depleted ??= d; }
    }
    const supply = world.supplyLast?.[team];
    const supplied = this.supplyTick !== undefined && supply !== undefined && supply !== this.supplyTick;
    this.supplyTick = supply;
    if (!canAnnounce) return; // match changes stay pending until a poll may announce them
    const matchEvent = this.#matchEvent(team);
    // announcements are heard wherever the camera is; the place feeds the "jump to the last alert" key
    if (this.onAttacked) { // [C1-attackFlash] optional listener (kind, unit); only live polls, never a catch-up
      if (attackedBuilding) this.onAttacked('building', attackedBuilding);
      else if (attackedHarvester) this.onAttacked('harvester', attackedHarvester);
      else if (attackedUnit) this.onAttacked('unit', attackedUnit);
    }
    if (finished) announceAt('buildingComplete', finished);
    if (attackedBuilding) announceAt('baseUnderAttack', attackedBuilding);
    if (attackedHarvester) announceAt('harvesterUnderAttack', attackedHarvester);
    if (attackedUnit) announceAt('unitsUnderAttack', attackedUnit);
    if (attackedAlly) announceAt('allyUnderAttack', attackedAlly);
    if (lostBuilding) announceAt(SOUND_HOOKS.lostBuilding, lostBuilding);
    if (lostUnit) announceAt(SOUND_HOOKS.lostUnit, lostUnit);
    if (lostCrew) announceAt(SOUND_HOOKS.lostCrew, lostCrew);
    if (promoted) announceAt('unitPromoted', promoted);
    if (repaired) announceAt('repairComplete', repaired);
    if (swReady) announceAt('superweaponReady', swReady);
    if (swDetected) announceAt('superweaponDetected', swDetected);
    if (detected) announceAt('stealthDetected', detected);
    if (depleted) announceAt('oreDepleted', depleted);
    if (supplied) announce('supplyIncoming');
    if (matchEvent) announce(matchEvent);
  }

  #reportedDetect = new Set(); // [Z4] hostile cloaked units whose detection was announced

  /**
   * [Z4] Sounds of one unit's state changes since the last poll (jump jet start, cloak on / off) and its flags.
   * Hostile units: a cloaked unit that becomes visible marks F_DETECTED (stealthDetected in #poll).
   */
  #effects(u, team, canAnnounce) {
    const before = this.flags.get(u);
    const visible = this.#visible(u, team);
    let f = 0;
    if (u.inFlight) f |= F_FLIGHT;
    if (u.cloaked) f |= F_CLOAKED;
    if (visible) f |= F_VISIBLE;
    if (u.repairing) f |= F_REPAIRING;
    if (u.cloaked && visible && u.team !== team && !areAllies(team, u.team)) f |= F_DETECTED;
    this.flags.set(u, f);
    if (before === undefined || !canAnnounce) return before ?? 0;
    const seen = visible || (before & F_VISIBLE);
    if ((f & F_FLIGHT) && !(before & F_FLIGHT) && seen) play(SOUND_HOOKS.jumpSound, { position: u.position });
    if ((f & F_CLOAKED) !== (before & F_CLOAKED) && seen) play(SOUND_HOOKS.cloakSound, { position: u.position });
    return before;
  }

  /** [Z4] The team dropped out of the match (eliminated, surrendered, disconnected) */
  #teamOut(team) {
    const m = this.match;
    return Boolean(m && (m.eliminated?.has?.(team) || m.surrendered?.has?.(team) || m.disconnected?.has?.(team)));
  }

  /** [Z4] Announcement of a match change since the last poll (one per poll), or null */
  #matchEvent(team) {
    const m = this.match;
    if (!m) return null;
    if (m.result && !this.resultSeen) {
      this.resultSeen = true;
      const winners = m.result.winners;
      return winners?.includes?.(team) ? 'victory' : 'defeat';
    }
    if (!m.eliminated || this.resultSeen) return null;
    for (const t of m.eliminated) {
      if (this.eliminated.has(t)) continue;
      this.eliminated.add(t);
      if (t === team) { this.resultSeen = true; return 'defeat'; } // the later match result must not repeat it
      if (m.disconnected?.has?.(t)) return 'playerDisconnected'; // [MP-LEAVE] the player left the match
      if (m.surrendered?.has?.(t)) return 'playerLeft';         // gave up
      return areAllies(team, t) ? 'allyDefeated' : 'playerDefeated';
    }
    return null;
  }

  dispose() {
    this.unlisten?.();
    this.unlisten = null;
    this.unlistenSw?.();
    this.unlistenSw = null;
    for (const off of this.unlistenSwFx) off?.();   // [SW1-W2]
    this.unlistenSwFx.length = 0;
    this.scenario?.off?.('objective', this.onObjective);
    this.scenario = null;
    this.objectiveStates.clear();
    this.hp.clear();
    this.allyHp.clear();
    this.building.clear();
    this.flags.clear();
    this.ranks.clear();
    this.swState.clear();
    this.swSeen.clear();
    this.harvestOf.clear();
    this.depleted.clear();
    this.eliminated.clear();
    this.#reportedDetect.clear();
    this.world = null;
    this.match = null;
  }
}
