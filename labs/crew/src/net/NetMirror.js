// STEEL MEN: Crew - the client's picture of a network match (block C7, phase B). A real ArenaSim built from the same
// match and data as the host's, but never stepped: every frame its state is overwritten from the network - the own
// mech from the prediction (ClientPredictor), the other mechs and the projectiles from the interpolation
// (ClientSession.sample), discrete state (HP, heat, ammo, shield, lock, stats, round result) from the snapshots and the
// events from the event queue. So the arena's view, HUD, sounds and overlays read it exactly like a local simulation
// (sim.player = the own mech, sim.playerIndex = its index, sim.events = this frame's events).
// Pure (no three.js, DOM or clock).
//
//   const mirror = new NetMirror({ balance, arena, match, rules, me });
//   commandSource: fill cmd; mirror.predict(cmd, tick);
//   each frame, after client.update(dt):  const changed = mirror.update(client, dt);   // true = a new round began
//   mirror.sim  -> ArenaView / Hud / ArenaAudio / PauseOverlay;  mirror.alpha -> view interpolation of the own mech

import { ArenaSim, PHASE, RESULT } from '../sim/ArenaSim.js';
import { EV } from '../sim/events.js';
import { createInterpState } from './ClientSession.js';
import { ClientPredictor } from './ClientPredictor.js';
import { applyMechExtras, quantizeCommand } from './protocol.js';

export class NetMirror {
  /**
   * @param {{ balance: object, arena: object, match: object, rules: object, me: number }} o
   *   match = matchFromStart(...) (the host's roster), me = own mech index (start payload)
   */
  constructor({ balance, arena, match, rules, me }) {
    const sim = new ArenaSim({ balance, arena, match, rules, seed: 0 });   // no brains: never stepped
    if (me < 0 || me >= sim.mechs.length) throw new Error('net client: own mech not in the match');
    this.sim = sim;
    this.me = me;
    this.#bindPlayer();
    this.myTeam = sim.player.team;
    this.interp = createInterpState();
    this.predictor = new ClientPredictor({ world: sim.world, rules, mechs: sim.mechs, me });
    this.round = -1;
    this.seq = -1;
    this.alpha = 0;
    this.onEvent = (e) => this.#pushEvent(e);   // bound once: drainEvents runs every frame
  }

  #bindPlayer() {
    const sim = this.sim;
    sim.playerIndex = this.me;
    sim.player = sim.mechs[this.me];
    sim.stats = sim.player.stats;
    sim.stats.ticks = 0;
  }

  /** New round: everything back at the spawns */
  reset() {
    this.sim.reset(0);
    this.#bindPlayer();
    this.predictor.reset();
    this.seq = -1;
    this.alpha = 0;
  }

  /** Own command for a tick (ClientSession commandSource): rounded like the wire, then predicted */
  predict(cmd, tick) {
    quantizeCommand(cmd);
    if (this.sim.phase === PHASE.OVER) return;   // host tick frozen: the own mech stays where the round ended
    this.predictor.step(cmd, tick);
  }

  /**
   * Per drawn frame after client.update(dt): reconcile with a new snapshot, then write the picture into the sim.
   * Returns true when the host started a new round (the caller resets its view / HUD / controller).
   */
  update(client, dt) {
    const sim = this.sim;
    sim.events.clear();
    let newRound = false;
    if (client.round !== this.round) {
      if (this.round >= 0) { this.reset(); newRound = true; }
      this.round = client.round;
    }
    const snap = client.latest;
    if (!snap) return newRound;
    if (client.snapshotSeq !== this.seq) {
      this.seq = client.snapshotSeq;
      this.predictor.reconcile(snap, client);
      this.#applyRound(snap);
    }
    this.predictor.update(dt);
    this.alpha = client.tickAlpha;
    const interp = this.interp;
    if (client.sample(interp)) {
      const n = Math.min(sim.mechs.length, interp.mechCount);
      for (let i = 0; i < n; i++) {
        const m = sim.mechs[i];
        if (i === this.me) continue;
        const o = interp.mechs[i];
        m.x = m.prevX = o.x; m.z = m.prevZ = o.z;
        m.legYaw = m.prevLegYaw = o.legYaw; m.twist = m.prevTwist = o.twist; m.pitch = m.prevPitch = o.pitch;
        m.speed = o.speed; m.strafeSpeed = o.strafeSpeed;
        applyDiscrete(o.snap, m);
      }
      this.#applyProjectiles(interp);
    }
    if (this.me < snap.mechCount) applyDiscrete(snap.mechs[this.me], sim.player);
    this.predictor.writeTo(sim.player);
    client.drainEvents(this.onEvent);
    return newRound;
  }

  /** Round state and per-mech stats from the newest snapshot (result from the own team's side) */
  #applyRound(snap) {
    const sim = this.sim;
    sim.tick = snap.tick;
    sim.phase = snap.phase ? PHASE.OVER : PHASE.PLAYING;
    sim.winnerTeam = snap.winnerTeam;
    sim.result = snap.winnerTeam < 0 ? RESULT.NONE : (snap.winnerTeam === this.myTeam ? RESULT.WIN : RESULT.LOSE);
    sim.endTimer = snap.endTimer;
    const n = Math.min(sim.mechs.length, snap.mechCount);
    for (let i = 0; i < n; i++) {
      const from = snap.mechs[i].stats, to = sim.mechs[i].stats;
      to.shots = from.shots; to.hits = from.hits; to.kills = from.kills; to.partsDestroyed = from.partsDestroyed;
      to.damageDealt = from.damageDealt; to.damageTaken = from.damageTaken;
    }
    sim.stats.ticks = snap.tick;
  }

  #applyProjectiles(interp) {
    const pool = this.sim.projectiles;
    const n = Math.min(interp.projCount, pool.list.length);
    for (let i = 0; i < n; i++) {
      const s = interp.projectiles[i];
      const p = pool.list[i];
      p.x = p.px = s.x; p.y = p.py = s.y; p.z = p.pz = s.z;
      p.vx = s.vx; p.vy = s.vy; p.vz = s.vz;
      p.kind = s.kind; p.owner = s.owner; p.team = s.team; p.id = s.id;
      p.life = 1; p.target = -1;
    }
    pool.count = n;
  }

  #pushEvent(src) {
    const e = this.sim.events.push(src.type, src.a, src.b, src.c, src.x, src.y, src.z);
    if (!e) return false;   // buffer full: the rest stays queued for the next frame
    e.d = src.d; e.u = src.u; e.v = src.v; e.f = src.f;
    // ROUND_END.a is the host's result (mech 0's side): sounds and HUD need the own team's
    if (src.type === EV.ROUND_END) e.a = src.b === this.myTeam ? RESULT.WIN : RESULT.LOSE;
    return true;
  }

  /** Mean / max own-mech prediction error and correction counts (debug, tests) */
  predictionStats() {
    return { ...this.predictor.stats, meanError: this.predictor.meanError };
  }
}

/** Discrete (not interpolated) state of a decoded snapshot mech into a simulation mech */
function applyDiscrete(s, m) {
  if (!s) return;
  m.alive = s.alive;
  m.overheated = s.overheated;
  m.sprinting = s.sprinting;
  m.heat = s.heat;
  m.mobility = s.mobility;
  m.turnShare = s.turnShare;
  const np = Math.min(s.partCount, m.partHp.length);
  let hp = 0;
  for (let i = 0; i < np; i++) {
    const v = s.partHp[i];
    m.partHp[i] = v;
    if (v > 0) hp += v;
  }
  m.hp = hp;
  const na = Math.min(s.armCount, m.arms.length);
  for (let i = 0; i < na; i++) {
    const a = m.arms[i], b = s.arms[i];
    a.alive = b.alive; a.trigger = b.trigger; a.ammo = b.ammo; a.reloadTimer = b.reloadTimer; a.cooldown = b.cooldown;
    a.firedTick = b.firedTick;
    a.beamOn = b.beamOn; a.beamHit = b.beamHit;
    if (b.beamOn) {
      a.beamSX = b.beamSX; a.beamSY = b.beamSY; a.beamSZ = b.beamSZ;
      a.beamX = b.beamX; a.beamY = b.beamY; a.beamZ = b.beamZ;
    }
  }
  m.deathTick = s.deathTick;
  m.killer = s.killer;
  m.lastHitTick = s.lastHitTick;
  applyMechExtras(s, m);
}
