// STEEL MEN: Crew - the client's picture of a network match (block C7, phase B). A real ArenaSim built from the same
// match and data as the host's, but never stepped: every frame its state is overwritten from the network - the own
// mech from the prediction (ClientPredictor), the other mechs and the projectiles from the interpolation
// (ClientSession.sample), discrete state (HP, heat, ammo, shield, lock, stats, round result) from the snapshots and the
// events from the event queue. So the arena's view, HUD, sounds and overlays read it exactly like a local simulation
// (sim.player = the own mech, sim.playerIndex = its index, sim.events = this frame's events).
// Block C7c: own shots predicted by ClientPredictor become FIRE events at once (muzzle flash, recoil, sound); the
// host's FIRE of the same arm close to that tick (NET_PREDICT.shotMatchTicks) is dropped, an unmatched one plays
// late as before (a shot the prediction missed).
// [C85 fix] Own torso / legs slot shots (ClientPredictor shot index < 0) become AUX_FIRE events at once the same way;
// the host's matching AUX_FIRE is not dropped but passed on with EV_FLAG.SHOWN (it alone knows the ray end and the
// shell's flight time / landing point: views draw those, the muzzle sparks and the sound are skipped).
// Pure (no three.js, DOM or clock).
//
//   const mirror = new NetMirror({ balance, arena, match, rules, me, seed });   // seed = start payload's (C45)
//   commandSource: fill cmd; mirror.predict(cmd, tick);
//   each frame, after client.update(dt):  const changed = mirror.update(client, dt);   // true = a new round began
//   mirror.sim  -> ArenaView / Hud / ArenaAudio / PauseOverlay;  mirror.alpha -> view interpolation of the own mech
//   mirror.onBeforeReset = (sim) => ...   // [C26] last look at a round before the host's next round resets the mirror

import { ArenaSim, PHASE, RESULT } from '../sim/ArenaSim.js';
import { EV, EV_FLAG } from '../sim/events.js';
import { auxWeaponOf } from '../sim/auxWeapons.js';   // [C85 fix] predicted slot shots
import { seedFrom } from '../sim/Rng.js';
import { MONSTER_STATE } from '../sim/monsters.js';
import { SIG, sigHidden, anySigEnabled } from '../sim/monsterSig.js';   // [C112] the import-free part, [C113] anySigEnabled
import { DEFENSE_PHASE, huntScale, huntLeapScale, huntPace } from '../sim/defense.js';   // [C115] huntScale: wave monster size, [C134] huntPace
import { mirrorDefenseLift } from '../sim/defenseLift.js';   // [C75]
import { mirrorReinforce } from '../sim/reinforce.js';   // [C67] team deathmatch
import { mirrorSteelfront } from '../sim/steelfront.js';   // [C123] Steelfront structures / money
import { mirrorShop } from '../sim/steelfrontShop.js';     // [C126] Steelfront assembly (zones, loadouts)
import { mirrorVehicles } from '../sim/vehicles.js';       // [C124] Steelfront tank waves (interpolated like the mechs)
import { mirrorJungle } from '../sim/steelfrontJungle.js'; // [C125] Steelfront jungle camps / boss dens (protocol v38)
import { clamp } from '../sim/math.js';
import { mirrorCrystals } from '../sim/crystals.js';         // [C74] points, crystals
import { mirrorStructures } from '../sim/structures.js';     // [C74] structures (boxes join the mirror's obstacles)
import { mirrorUpgrades } from '../sim/upgrades.js';         // [C78] own upgrade levels, levels open
import { createInterpState } from './ClientSession.js';
import { ClientPredictor, auxShotIndex, auxSlotOfShot } from './ClientPredictor.js';
import { applyAuxSlots, applyMechExtras, applyActive, quantizeCommand } from './protocol.js';
import { NET_PREDICT } from '../config/net.js';

const mirrorPace = { speedMul: 1, coolMul: 1 };   // [C134] huntPace scratch (no allocation per snapshot)

export class NetMirror {
  /**
   * @param {{ balance: object, arena: object, match: object, rules: object, me: number, seed?: number|string }} o
   *   match = matchFromStart(...) (the host's roster), me = own mech index (start payload), seed = the start payload's
   *   seed [C45]: the spawn zones are rolled like the host's (the first snapshot does not move the own mech). Later
   *   rounds reset with the seed their snapshots carry (client.roundSeed).
   */
  constructor({ balance, arena, match, rules, me, seed = 0 }) {
    this.seed = seedFrom(seed);   // [C45] uint32 seed of the round the mirror shows
    const sim = new ArenaSim({ balance, arena, match, rules, seed: this.seed });   // no brains: never stepped
    if (me < 0 || me >= sim.mechs.length) throw new Error('net client: own mech not in the match');
    this.sim = sim;
    this.me = me;
    this.#bindPlayer();
    this.myTeam = sim.player.team;
    this.interp = createInterpState();
    // [C57] read-only clock of the other mechs' drawn state for the view (MechsView -> ArmTracker): drawnTick = render
    // clock in ticks, sampleTick = tick of the snapshot their arms come from. sim.tick is the NEWEST snapshot's tick and
    // mirror.alpha the own prediction's clock - neither fits the interpolated (older) mechs.
    this.view = { valid: false, drawnTick: 0, sampleTick: 0, ownTick: 0 };   // [C113 round 2] ownTick: the predictor's tick
    sim.netView = this.view;
    this.predictor = new ClientPredictor({ world: sim.world, rules, mechs: sim.mechs, me });
    if (sim.reinforce) this.predictor.setChoices(sim.reinforce.defs[me]);   // [C67] own loadout choices
    this.round = -1;
    this.seq = -1;
    this.alpha = 0;
    this.onEvent = (e) => this.#pushEvent(e);   // bound once: drainEvents runs every frame
    this.onShot = (arm, tick, x, y, z) => this.#pushShot(arm, tick, x, y, z);
    // predicted shots waiting for the host's FIRE (arm, command tick, age in s)
    const q = NET_PREDICT.shotQueue;
    this.pendArm = new Int8Array(q);
    this.pendTick = new Int32Array(q);
    this.pendAge = new Float64Array(q);
    this.pendCount = 0;
    this.shotStats = { predicted: 0, confirmed: 0, unmatchedHost: 0, expired: 0 };
    // [C26] called with the sim right before a new round of the host wipes it (the client still sees the old round's
    // stats: Arena takes the Defense result of a game the host restarted mid-way, so its rewards are not lost)
    this.onBeforeReset = null;
  }

  #bindPlayer() {
    const sim = this.sim;
    sim.playerIndex = this.me;
    sim.player = sim.mechs[this.me];
    sim.stats = sim.player.stats;
    sim.stats.ticks = 0;
  }

  /** New round: everything back at the spawns ([C45] rolled with the round's uint32 seed, as on the host) */
  reset(seed = this.seed) {
    this.seed = seed >>> 0;
    this.sim.reset(this.seed);
    this.#bindPlayer();
    this.predictor.reset();
    this.seq = -1;
    this.pendCount = 0;
    this.alpha = 0;
    this.view.valid = false;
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
    const roundSeed = client.roundSeed;   // [C45] -1 = no snapshot of this round yet
    if (client.round !== this.round) {
      if (this.round >= 0) {
        this.onBeforeReset?.(sim);   // [C26] the old round's picture is still here (Arena keeps the Defense result)
        this.reset(roundSeed >= 0 ? roundSeed : this.seed);
        newRound = true;
      }
      this.round = client.round;
    }
    // [C45] safety: the round's seed differs from the one the mirror was built with (start payload) - same spawns as the host
    // (the caller resets its view / HUD / controller like for a new round: the spawns moved)
    if (!newRound && roundSeed >= 0 && roundSeed !== this.seed) { this.reset(roundSeed); newRound = true; }
    const snap = client.latest;
    if (!snap) return newRound;
    if (client.snapshotSeq !== this.seq) {
      this.seq = client.snapshotSeq;
      // [C74] the snapshot's structures first: the replay runs against the boxes of the snapshot's tick (a wall built or
      // demolished at S blocks / frees the own mech in the replay of S+1.. as on the host)
      const b = snap.defense.present ? snap.defense.build : null;
      if (sim.structures && b && b.present) mirrorStructures(sim, b);
      // [C78] own upgrade levels before the replay too (the predicted copy cools / fires with the host's factors)
      if (sim.upgrades && b && b.present) mirrorUpgrades(sim, b, this.predictor.mech);
      this.predictor.reconcile(snap, client);
      this.#applyRound(snap);
    }
    this.predictor.update(dt);
    this.alpha = client.tickAlpha;
    const interp = this.interp;
    if (client.sample(interp)) {
      this.view.valid = true;
      this.view.drawnTick = interp.tick;
      this.view.sampleTick = interp.sampleTick;
      const n = Math.min(sim.mechs.length, interp.mechCount);
      for (let i = 0; i < n; i++) {
        const m = sim.mechs[i];
        if (i === this.me) continue;
        const o = interp.mechs[i];
        m.x = m.prevX = o.x; m.z = m.prevZ = o.z;
        m.legYaw = m.prevLegYaw = o.legYaw; m.twist = m.prevTwist = o.twist; m.pitch = m.prevPitch = o.pitch;
        m.speed = o.speed; m.strafeSpeed = o.strafeSpeed;
        applyDiscrete(o.snap, m);
        m.alt = m.prevAlt = o.alt;   // [C86] interpolated height over the ground (after applyActive's snapshot value)
      }
      this.#applyProjectiles(interp);
      if (sim.monsters) this.#applyMonsters(interp);
      if (sim.vehicles?.waves) this.#applyVehicles(client);   // [C124]
    }
    if (this.me < snap.mechCount) applyDiscrete(snap.mechs[this.me], sim.player);
    this.predictor.writeTo(sim.player);
    this.view.ownTick = this.predictor.tick;   // [C113 round 2] the own cockpit's sway runs on the predicted clock (ArenaView)
    this.predictor.drainShots(this.onShot);   // own shots first: they are the newest input
    client.drainEvents(this.onEvent);
    this.#agePending(dt, client.renderTime / client.dtSim);   // after the drain: a long frame must not expire a shot
                                                              // whose host FIRE drains in this same call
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
      to.targetsDestroyed = from.targetsDestroyed; to.partsLegs = from.partsLegs;   // [C15] pilot XP of a client
      to.partsTorso = from.partsTorso; to.partsArm = from.partsArm;
      to.partsLost = from.partsLost;   // [C33] achievements of a client (protocol v10)
    }
    sim.stats.ticks = snap.tick;
    if (sim.defense && snap.defense.present) this.#applyDefense(snap.defense);
    if (sim.reinforce && snap.tdm.present) {   // [C67] reinforcements, respawn / ride state, loadout of every mech
      mirrorReinforce(sim, snap.tdm);
      this.predictor.useChoice(sim.reinforce.choice[this.me]);
    }
    if (sim.steelfront) mirrorSteelfront(sim, snap.steelfront);   // [C123] structures, exposed cores, money (protocol v30)
    if (sim.jungle && snap.steelfront.present) mirrorJungle(sim, snap.steelfront.jungle);   // [C125] camps / bosses (v38)
    // [C126] assembly zones, loadouts / inventory (protocol v33): a changed own loadout = the prediction takes the new
    // definition (the rebuilt mech is reinforce.js's only loadout choice, as on the host)
    if (sim.shop && snap.steelfront.present && mirrorShop(sim, snap.steelfront.shop, this.me)) {
      this.predictor.setChoices(sim.reinforce ? sim.reinforce.defs[this.me] : [sim.player.def]);
    }
  }

  /** [C26] Waves, building, respawn timers, monster stats (all mechs; kills per type / tier only the own one) */
  #applyDefense(d) {
    const sim = this.sim;
    const def = sim.defense, core = sim.core;
    def.wave = d.wave; def.phase = d.active ? DEFENSE_PHASE.ACTIVE : DEFENSE_PHASE.BREAK; def.timer = d.timer;
    def.toSpawn = d.toSpawn; def.bossToSpawn = d.bossToSpawn; def.waveTotal = d.waveTotal; def.waveBosses = d.waveBosses;
    def.spawned = d.spawned; def.killed = d.killed; def.killedTotal = d.killedTotal;
    def.alive = d.alive; def.bossAlive = d.bossAlive;
    def.openPortals = d.openPortals; def.openMask = d.openMask | 0;   // [C24] same int as the host's (bit p = portal p)
    def.readyMask = d.readyMask; def.readyHumans = d.readyHumans;     // [C79] 'ready' of the first countdown (HUD)
    const wd = sim.world.defense;
    if (d.hunt && wd && wd.hunter && wd.sigForce !== d.sigForce) {   // [C112] the host's dev switch (view / HUD / sigActive)
      wd.sigForce = d.sigForce;
      wd.sigOn = d.sigForce || anySigEnabled(wd.types);   // [C113] + the ranged signatures
    }
    if (d.hunt && wd && wd.hunter) this.#applyRangedFx(d);   // [C113] v28: zones, flyers (statuses: per mech below)
    if (core) {   // [C105] Monster Hunter has no building (the snapshot carries placeholder bytes)
      core.hp = d.coreHp; core.alive = d.coreAlive; core.hitTick = d.coreHitTick; core.destroyedTick = d.coreDestroyedTick;
    }
    const n = Math.min(sim.mechs.length, d.mechCount);
    for (let i = 0; i < n && i < def.respawnTick.length; i++) def.respawnTick[i] = d.respawnTick[i];
    for (let i = 0; i < n; i++) {
      const from = d.mech[i], m = sim.mechs[i], to = m.stats;
      m.protect = from.protect;
      // [C109] knock-down (v25; the own mech's downed / pinnedBy come from the predictor after this, writeTo): pinShare =
      // the release progress for the HUD (client-only field; the host's HUD reads monsters.js pinProgress)
      m.downed = from.downed; m.pinnedBy = from.pinnedBy; m.pinShare = from.pinProgress;
      m.pulledBy = from.pulledBy ?? -1;   // [C112] dragged by tentacles (v27; the own mech's: the predictor, writeTo)
      // [C113] ranged signatures' statuses (v28; 0 / 1 without FX_ON; the own mech's: the predictor, writeTo)
      m.slowT = from.slowT; m.slowMul = from.slowMul; m.lockT = from.lockT;
      m.blind = from.blind; m.blindT = from.blindT; m.ink = from.ink; m.inkT = from.inkT; m.sway = from.sway; m.swayT = from.swayT;
      if (!from.statsPresent) continue;   // [C78 QA] others' stats only at the statsDue cadence (protocol v18)
      to.monsterKills = from.monsterKills; to.bossKills = from.bossKills; to.monsterDamage = from.monsterDamage;
      to.monsterXp = from.monsterXp; to.monsterCredits = from.monsterCredits; to.deaths = from.deaths;
      to.monsterKillsMelee = from.monsterKillsMelee;   // [C33] (protocol v10)
    }
    mirrorDefenseLift(sim, d);   // [C75] rides / bays of the defenders' bunker lift (protocol v17)
    const own = sim.player.stats;
    if (own.monsterKillsByType) {
      const nt = Math.min(d.typeCount, own.monsterKillsByType.length);
      for (let i = 0; i < nt; i++) own.monsterKillsByType[i] = d.killsByType[i];
    }
    if (own.monsterKillsByTier) {
      const nr = Math.min(d.tierCount, own.monsterKillsByTier.length);
      for (let i = 0; i < nr; i++) own.monsterKillsByTier[i] = d.killsByTier[i];
    }
    // [C74] own points, crystals (structures: before the predictor's replay, update())
    if (d.build.present && sim.crystals) mirrorCrystals(sim, d.build);
  }

  /**
   * [C113] Zones / flyers of the ranged signatures (v28) into the mirror's pool sim.monsters.fx (same pool slots as the
   * host's; the view and the bots read it). Not interpolated: the view smooths the flyers. The mirror never shoots flyers
   * down itself (hitFlyer off: the host decides, FLYER_DOWN events).
   */
  #applyRangedFx(d) {
    const fx = this.sim.monsters ? this.sim.monsters.fx : null;
    if (!fx) return;
    fx.hitFlyer = null;
    const zs = fx.zones, fs = fx.flyers;
    for (let k = 0; k < zs.length; k++) zs[k].active = false;
    for (let k = 0; k < fs.length; k++) fs[k].active = false;
    fx.zoneCount = 0; fx.flyerCount = 0;
    if (!d.fx) return;
    for (let i = 0; i < d.zoneCount; i++) {
      const s = d.zones[i];
      if (s.k >= zs.length) continue;
      const z = zs[s.k];   // its monster may be gone (kind / place / timers carry the look): no monster slot on the wire
      z.active = true; z.kind = s.kind; z.id = s.id; z.x = s.x; z.z = s.z; z.r = s.r; z.t = s.t; z.dur = s.dur;
      z.sx = s.sx; z.sz = s.sz; z.slot = -1; z.mid = 0;
      fx.zoneCount++;
    }
    for (let i = 0; i < d.flyerCount; i++) {
      const s = d.flyers[i];
      if (s.k >= fs.length) continue;
      const f = fs[s.k];
      if (f.id !== s.id) { f.px = s.x; f.py = s.y; f.pz = s.z; } else { f.px = f.x; f.py = f.y; f.pz = f.z; }
      f.active = true; f.id = s.id; f.x = s.x; f.y = s.y; f.z = s.z; f.hp = s.hp; f.maxHp = 1; f.target = s.target;
      fx.flyerCount++;
    }
  }

  /**
   * [C26] Interpolated monsters into the mirror's pool (same slots as the host's). Fields the view needs that do not
   * travel (radius, height, boss, speed...) come from the type / tier data; a new id in a slot = a new monster (spawn
   * tick / portal / last hit from its events). [C115] Monster Hunter size: huntScale(type, the wave) - the wave's type
   * itself travels in the monster record, the HUD computes the coming one from the round seed (defense.js huntWaveType).
   */
  #applyMonsters(interp) {
    const pool = this.sim.monsters;
    const list = pool.list;
    const def = this.sim.world.defense;
    const snapTick = this.sim.tick;
    let active = 0;
    for (let i = 0; i < list.length; i++) {
      const m = list[i];
      const o = i < interp.monsterCount ? interp.monsters[i] : null;
      if (!o || !o.active) {
        if (m.active) { m.active = false; m.alive = false; }
        continue;
      }
      const s = o.snap;
      if (m.id !== o.id || !m.active) {
        m.id = o.id;
        m.spawnTick = snapTick; m.hitTick = -1; m.lastHitBy = -1; m.portal = -1;
        m.type = -1;   // forces the type fields below
      }
      if (m.type !== s.type || m.tier !== s.tier) {
        const t = def.types[s.type], tier = def.tiers[s.tier];
        m.type = s.type; m.tier = s.tier;
        if (t) {
          // [C115] Monster Hunter size by the wave (waves.scale): a pure function of its type and the wave (the snapshot's,
          // applied before the interpolated monsters - a new monster is seen in its own wave), as the host's spawnHunt;
          // no wire change. Defense / no waves.scale: 1.
          // [C125] a Steelfront jungle: its type's fixed size (the bosses' data height; steelfrontJungle.js typeScale)
          const sc = def.hunter ? huntScale(def, s.type, this.sim.defense.wave) : def.typeScale ? def.typeScale[s.type] : 1;
          m.scale = sc;
          m.leapScale = def.hunter ? huntLeapScale(def, sc) : def.typeLeapScale ? def.typeLeapScale[s.type] : 1;
          m.boss = t.boss; m.heavy = t.heavy; m.radius = t.radius * sc; m.height = t.height * sc;
          m.speed = t.speed * (tier ? tier.speed : 1);
          // [C134] Monster Hunter pace by the wave (huntPace, a pure function as huntScale; the view's walk cycle reads it)
          if (def.hunter) m.speed *= huntPace(def, this.sim.defense.wave, mirrorPace).speedMul;
          m.damage = t.attack.damage * (tier ? tier.damage : 1);
        }
      }
      m.active = true;
      m.state = o.state;
      m.alive = o.state !== MONSTER_STATE.DYING;
      m.timer = o.timer;
      m.x = m.prevX = o.x; m.z = m.prevZ = o.z; m.yaw = m.prevYaw = o.yaw;
      m.hp = s.hp; m.maxHp = s.maxHp;
      // [C107] Monster Hunter (v23): height over the ground (raycast hit box) and the attack of the wind-up / leap (the view
      // draws the leap's arc from it and the interpolated timer: smooth between snapshots)
      m.y = s.y ?? 0; m.atk = s.atk ?? -1;
      m.sig = s.sig ?? 0;   // [C112] signature phase (v27; the view / HUD / bots read it, sigHidden: no push)
      const tt = def.types[m.type];   // high in a leap it pushes no mech (as the host's stepLeap: the client's prediction)
      if (tt) m.heavy = tt.heavy && m.y <= this.sim.rules.mech.height && !sigHidden(m);
      if (o.state === MONSTER_STATE.WALK) m.target = s.target;
      else m.strikeTarget = s.target;
      // [C112] its move's mech (body moves only: the snapshot's target is the body's; the second head's mech comes with its
      // MONSTER_SIG event, HunterSigView keeps it)
      m.sigTarget = m.sig !== 0 && m.sig < SIG.HEADS_WIND && o.state !== MONSTER_STATE.WALK ? s.target : -1;
      active++;
    }
    pool.active = active;
    pool.nextId = interp.defense ? interp.defense.nextId : pool.nextId;
  }

  /** [C26] Event facts of a monster that the snapshot does not carry (keyed by slot + id) */
  #monsterEvent(src) {
    const pool = this.sim.monsters;
    if (!pool || src.a < 0 || src.a >= pool.list.length) return;
    const m = pool.list[src.a];
    if (m.id !== src.u) return;   // the slot holds another monster by now (or not yet this one)
    if (src.type === EV.MONSTER_SPAWN) { m.spawnTick = src.tick; m.portal = src.d; }
    else if (src.type === EV.HIT_MONSTER) { m.hitTick = src.tick; m.lastHitBy = src.d; }
  }

  /**
   * [C124] Steelfront wave units: the two snapshots of the client's ring around its render clock (as ClientSession.sample
   * picks them for the mechs; read only), interpolated by vehicles.js mirrorVehicles. At / past the newest snapshot the
   * units hold its pose (no extrapolation: tanks are slow).
   */
  #applyVehicles(client) {
    const ring = client.ring;
    const count = client.count;
    if (!ring || count === 0 || client.newest < 0) return;
    const n = ring.length;
    const rt = client.renderTime, dtSim = client.dtSim;
    const newest = ring[client.newest];
    let a = newest, b = newest, alpha = 1;
    if (rt < newest.tick * dtSim) {
      for (let k = 1; k < count; k++) {
        const prev = ring[(client.newest - k + n) % n];
        if (prev.tick * dtSim <= rt) { a = prev; break; }
        b = prev; a = prev;
      }
      const ta = a.tick * dtSim, tb = b.tick * dtSim;
      alpha = a !== b && tb > ta ? clamp((rt - ta) / (tb - ta), 0, 1) : 1;
    }
    mirrorVehicles(this.sim, a === b ? null : a.steelfront.veh, b.steelfront.veh, alpha);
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

  /** A predicted own shot -> FIRE event now + a pending record for the host's confirmation */
  #pushShot(arm, tick, x, y, z) {
    const slot = auxSlotOfShot(arm);   // [C85 fix] < 0 = an arm; else a torso / legs slot shot -> AUX_FIRE
    const e = slot < 0 ? this.sim.events.push(EV.FIRE, arm, this.me, 0, x, y, z)
      : this.sim.events.push(EV.AUX_FIRE, slot, this.me, 0, x, y, z);
    if (!e) return false;   // buffer full: next frame
    if (slot >= 0) {   // c / u / v (ray end, flight time): only the host's event knows them
      e.d = auxWeaponOf(this.sim.player, slot)?.behavior ?? 0;
      e.f = EV_FLAG.PREDICTED;
    }
    this.shotStats.predicted++;
    const q = this.pendArm.length;
    if (this.pendCount >= q) this.#removePending(0);   // full: the oldest is forgotten
    const k = this.pendCount++;
    this.pendArm[k] = arm; this.pendTick[k] = tick; this.pendAge[k] = 0;
    return true;
  }

  /** Forgets predicted shots the host did not fire: the render clock passed their tick + the match window (its FIRE
   * would have drained by now), or they are older than shotConfirmSeconds (cap) */
  #agePending(dt, renderTick) {
    const limit = NET_PREDICT.shotConfirmSeconds;
    const win = NET_PREDICT.shotMatchTicks;
    for (let k = this.pendCount - 1; k >= 0; k--) {
      this.pendAge[k] += dt > 0 ? dt : 0;
      if (this.pendAge[k] > limit || this.pendTick[k] + win < renderTick) { this.#removePending(k); this.shotStats.expired++; }
    }
  }

  /** Removes pending record k keeping the order (oldest first) */
  #removePending(k) {
    for (let i = k + 1; i < this.pendCount; i++) {
      this.pendArm[i - 1] = this.pendArm[i]; this.pendTick[i - 1] = this.pendTick[i]; this.pendAge[i - 1] = this.pendAge[i];
    }
    this.pendCount--;
  }

  /** The host fired the own arm at `tick`: true when a predicted shot of that arm matches (the event is dropped) */
  #confirmShot(arm, tick) {
    const win = NET_PREDICT.shotMatchTicks;
    for (let k = 0; k < this.pendCount; k++) {
      if (this.pendArm[k] === arm && Math.abs(this.pendTick[k] - tick) <= win) {
        this.#removePending(k);
        this.shotStats.confirmed++;
        return true;
      }
    }
    this.shotStats.unmatchedHost++;
    return false;
  }

  #pushEvent(src) {
    if (src.type === EV.FIRE && src.b === this.me && this.#confirmShot(src.a, src.tick)) return true;   // shown already
    // [C85 fix] the own slot shot shown by the prediction: passed on marked SHOWN (ray end / shell flight only)
    // (matched only once the event is in: a full buffer retries next frame with the pending record intact)
    const e = this.sim.events.push(src.type, src.a, src.b, src.c, src.x, src.y, src.z);
    if (!e) return false;   // buffer full: the rest stays queued for the next frame
    const shown = src.type === EV.AUX_FIRE && src.b === this.me && this.#confirmShot(auxShotIndex(src.a), src.tick);
    e.d = src.d; e.u = src.u; e.v = src.v; e.f = shown ? src.f | EV_FLAG.SHOWN : src.f;
    if (src.type === EV.MONSTER_SPAWN || src.type === EV.HIT_MONSTER) this.#monsterEvent(src);
    // ROUND_END.a is the host's result (mech 0's side): sounds and HUD need the own team's
    if (src.type === EV.ROUND_END) e.a = src.b === this.myTeam ? RESULT.WIN : RESULT.LOSE;
    return true;
  }

  /** Mean / max own-mech prediction error and correction counts (debug, tests) */
  predictionStats() {
    return { ...this.predictor.stats, meanError: this.predictor.meanError,
      shots: { ...this.shotStats, recovered: this.predictor.shotsRecovered } };
  }
}

/** Discrete (not interpolated) state of a decoded snapshot mech into a simulation mech */
function applyDiscrete(s, m) {
  if (!s) return;
  m.alive = s.alive;
  m.overheated = s.overheated;
  m.sprinting = s.sprinting;
  m.servicing = s.servicing === true;   // [C60] service at the building (protocol v14, M_SERVICING): sparks, HUD
  // [C74] building / repairing (M_WORKING): other mechs only know "working" (1); the own mech's kind and slot come
  // from the predictor (writeTo, after this)
  if (!s.working) { m.work = 0; m.workSlot = -1; } else if (!(m.work > 0)) m.work = 1;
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
  const ns = Math.min(s.armShieldCount, m.armShieldHp.length);   // arm shields (block C8): HUD only
  for (let i = 0; i < ns; i++) m.armShieldHp[i] = s.armShieldHp[i];
  // [C108] raised shields (protocol v24): view of other mechs, HUD; shieldRaise = the highest, as stepShieldRaise sets it
  if (m.shieldUp) {
    let top = 0;
    for (let i = 0; i < ns; i++) { const r = s.shieldUp[i]; m.shieldUp[i] = r; if (r > top) top = r; }
    m.shieldRaise = top;
  }
  const na = Math.min(s.armCount, m.arms.length);
  for (let i = 0; i < na; i++) {
    const a = m.arms[i], b = s.arms[i];
    a.alive = b.alive; a.trigger = b.trigger; a.ammo = b.ammo; a.reloadTimer = b.reloadTimer; a.cooldown = b.cooldown;
    a.firedTick = b.firedTick;
    a.raise = b.raise; a.raiseIdle = b.raiseIdle; a.swingTimer = b.swingTimer; a.raiseShot = b.raiseShot;   // [C13] arm pose (view)
    a.meleeVariant = b.meleeVariant;   // [C121] melee variant (view: the same clip variant as the host's hit type)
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
  applyAuxSlots(s, m);   // [C85] torso / legs slots (HUD: ammo, cooldown, volley; view: firedTick)
  applyActive(s, m);     // [C86] height, running jump / charge, cloak (view, HUD; the own mech: the predictor's after)
}
