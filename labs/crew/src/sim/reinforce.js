// STEEL MEN: Crew - team deathmatch (block C67): team reinforcements, the respawn queue and the arrival by lift (every
// mech its own bay of its team's bunker). ArenaSim calls it when match.tdm is set (balance.modes.<id> with
// `reinforcements`, match.js tdmRules; bunkers: world.arena.bunkers, world.js prepareBunkers):
//   createReinforce(sim)          once (constructor): state below, every mech's loadout choices prepared (no build later)
//   resetReinforce(sim)           round start: reinforcements full, every mech waits startDelay, then rides up
//   stepReinforce(sim, dt, cmd)   end of every tick: choices from the commands, deaths, bays, rides, queue, round end
//   tdmTimeWinner(sim)            the team that wins on the time limit (ArenaSim.decideByTime)
//   hashReinforce(sim, add)       state hash part
// Pure simulation: deterministic (sim.rng only for the bots' loadout picks), no allocation per tick.
//
// Rules (docs/blocks/C67.md kap. 2):
// - A destroyed mech costs its team one reinforcement (never below 0). Had the team any left (before the cost), the mech
//   comes back after respawnDelay, whole, with the loadout picked last (command `loadoutChoice` = index into
//   match.mechs[i].choices; bots with autoChoice pick by sim.rng at their death, or by their brain's command - C69 counter pick). None left: the mech is out (watches).
// - Arrival (match.tdm.arrival, table ARRIVALS - only 'lift' now): the mech waits in a FIFO queue (death tick, then mech
//   index) for a free bay of its team. A bay is free when nobody rides it, its cooldown after the last mech left is over
//   and no living mech stands on it (centre closer than the bay radius). Pick: the first free bay after the one this
//   team used last (round robin, fixed order - no rng, so the main rng sequence does not depend on the bays).
// - During the ride (liftSeconds) the mech stands in its bay with alive = false and mech.arriving = s left: it does not
//   move, fire, cannot be hit or locked (raycast / lock / AI skip non-living mechs). The bay stays taken while the mech
//   stands on it and liftCooldown after it left. At the top: alive, protect s of damage protection (ends with its
//   first shot), MECH_RESPAWN.
// - [C123] rules.unlimited (Steelfront, balance unlimitedReinforcements): a destroyed mech always comes back after the delay
//   (no reinforcement counted, no REINFORCEMENT_LOST), no team is ever out (the round is decided by steelfront.js).
// - A team is out once it has no reinforcements left and every mech of it is out. One team left = it wins (several
//   teams drop out one by one). The view hides a mech that never arrived this round (!alive, deathTick < 0, not riding).
//
// sim.reinforce = {
//   rules,          // match.tdm (tdmRules)
//   left[t],        // reinforcements of team t (Int32Array)
//   state[i],       // REINF.* of mech i
//   readyTick[i],   // DOWN: tick at which mech i may take a bay
//   orderTick[i],   // queue key: its death tick (round start: 0)
//   rideTicks[i],   // ARRIVING: ticks of the ride left
//   bayOf[i],       // bay mech i rides / stands on (-1 none)
//   choice[i],      // loadout index mech i plays now; next[i] = the one for its next arrival
//   bayMech[t][b],  // mech in / on bay b of team t (-1 none); bayFree[t][b] = tick its cooldown ends
//   lastBay[t],     // bay team t used last (round robin)
//   out[t],         // 1 = team t is out
// }

import { EV } from './events.js';
import { createMech } from './mech.js';
import { restoreMech } from './defense.js';   // the respawn shared with the Defense mode
import { ARRIVAL } from './match.js';
import { botActiveChoice } from './activeAbilities.js';   // [C86 review] bots keep their ability set on every choice
import { botAuxChoice } from './auxWeapons.js';   // [C86 fix] ... and their C85 slot set

/** sim.reinforce.state[i] */
export const REINF = Object.freeze({ ACTIVE: 0, DOWN: 1, QUEUED: 2, ARRIVING: 3, OUT: 4 });

const NONE = -1;

/** Ticks of s (whole ticks, at least 0) */
const ticksOf = (sim, s) => Math.max(0, Math.round(s * sim.hz));

/**
 * Ways of arrival (match.tdm.arrival -> { place(sim, i) -> place index or -1, rideTicks(sim) }): a new one (drop pod...)
 * adds an entry here; the reinforcement rules above stay as they are.
 */
const ARRIVALS = Object.freeze({
  [ARRIVAL.LIFT]: { place: freeBay, rideTicks: (sim) => ticksOf(sim, sim.reinforce.rules.liftSeconds) },
});

/** Sets up the state (ArenaSim constructor, match.tdm set) and prepares every mech's loadout choices */
export function createReinforce(sim) {
  const rules = sim.match.tdm;
  const n = sim.mechs.length;
  const bunkers = sim.world.arena.bunkers;
  const teams = bunkers.length;
  const defs = [];
  const arms = [];
  const auto = [];
  for (let i = 0; i < n; i++) {
    const m = sim.mechs[i];
    const e = sim.match.mechs[i];
    const ids = Array.isArray(e?.choices) && e.choices.length > 0 ? e.choices : [null];
    const d = [m.def];
    const a = [m.arms];
    for (let k = 1; k < ids.length; k++) {
      // [C86 review] a bot's slot set (prepareAuxWorld variant, C85) / ability set (prepareActiveWorld variant) = m.def
      // stays with it on every choice
      const def = botActiveChoice(sim.world.act, m.def, botAuxChoice(m.def, sim.world.mechs[ids[k]] ?? m.def));
      d.push(def);
      a.push(createMech({ ...m.spawn, def }, i).arms);   // same body shape: only the arms differ
    }
    defs.push(d);
    arms.push(a);
    auto.push(e?.autoChoice === true);
    m.arriving = 0;   // s of the lift ride left (view: the mech rises out of its bay)
  }
  sim.reinforce = {
    rules,
    arrival: ARRIVALS[rules.arrival] ?? ARRIVALS[ARRIVAL.LIFT],
    teams,
    left: new Int32Array(teams),
    state: new Int8Array(n),
    readyTick: new Int32Array(n),
    orderTick: new Int32Array(n),
    rideTicks: new Int32Array(n),
    bayOf: new Int16Array(n),
    choice: new Uint8Array(n),
    next: new Uint8Array(n),
    shown: new Uint8Array(n),   // 1 = rode up at least once this round (the view hides a mech before its first ride)
    tried: new Int32Array(n),   // queue pass stamp (no allocation per tick)
    pass: 0,
    bayMech: bunkers.map((b) => new Int16Array(b.bays.length)),
    bayFree: bunkers.map((b) => new Int32Array(b.bays.length)),
    lastBay: new Int16Array(teams),
    out: new Uint8Array(teams),
    defs,
    arms,
    auto,
    delayTicks: ticksOf(sim, rules.respawnDelay),
    startTicks: ticksOf(sim, rules.startDelay),
    cooldownTicks: ticksOf(sim, rules.liftCooldown),
  };
}

/** Round start (after the mechs were reset): full reinforcements, every mech waits startDelay for its first ride */
export function resetReinforce(sim) {
  const r = sim.reinforce;
  r.left.fill(r.rules.reinforcements);
  r.out.fill(0);
  r.lastBay.fill(NONE);
  for (let t = 0; t < r.teams; t++) { r.bayMech[t].fill(NONE); r.bayFree[t].fill(0); }
  r.pass = 0;
  r.tried.fill(0);
  r.shown.fill(0);
  for (let i = 0; i < sim.mechs.length; i++) {
    const m = sim.mechs[i];
    applyChoice(sim, i, 0);
    r.next[i] = 0;
    if (r.auto[i]) pickBotChoice(sim, i);
    m.alive = false;   // in the bunker below ground until its first ride (deathTick -1: the view hides it)
    m.arriving = 0;
    r.state[i] = REINF.DOWN;
    r.readyTick[i] = sim.tick + r.startTicks;
    r.orderTick[i] = 0;
    r.rideTicks[i] = 0;
    r.bayOf[i] = NONE;
  }
  startQueued(sim);   // startDelay 0: the first rides start at once
}

/** Loadout k of mech i becomes its body (the prepared definition and arms; only while it is not in play) */
function applyChoice(sim, i, k) {
  const r = sim.reinforce;
  const d = r.defs[i];
  const c = k >= 0 && k < d.length ? k : 0;
  const m = sim.mechs[i];
  m.def = d[c];
  m.spawn.def = d[c];
  m.arms = r.arms[i][c];
  r.choice[i] = c;
}

/** A bot's next loadout: any of its choices by sim.rng (one roll only when it has more than one) */
function pickBotChoice(sim, i) {
  const r = sim.reinforce;
  const n = r.defs[i].length;
  r.next[i] = n > 1 ? sim.rng.int(n) : 0;
}

/**
 * The lift (ARRIVALS.lift.place): the first free bay of mech i's team after the one used last, or -1. Free = nobody
 * rides it, its cooldown is over and no living mech stands on it.
 */
function freeBay(sim, i) {
  const r = sim.reinforce;
  const team = sim.mechs[i].team;
  const bunker = sim.world.arena.bunkers[team];
  const bays = bunker.bays;
  const n = bays.length;
  const rr = bunker.radius * bunker.radius;
  for (let k = 1; k <= n; k++) {
    const b = (r.lastBay[team] + k + n) % n;
    if (r.bayMech[team][b] !== NONE || sim.tick < r.bayFree[team][b]) continue;
    const bay = bays[b];
    let blocked = false;
    for (let j = 0; j < sim.mechs.length && !blocked; j++) {
      const o = sim.mechs[j];
      if (!o.alive) continue;
      const dx = o.x - bay.x, dz = o.z - bay.z;
      if (dx * dx + dz * dz < rr) blocked = true;
    }
    if (!blocked) return b;
  }
  return NONE;
}

/** Mech i starts its ride in bay b: the chosen loadout, whole, standing in the bay, not yet in play (LIFT_START) */
function startArrival(sim, i, b) {
  const r = sim.reinforce;
  const m = sim.mechs[i];
  const team = m.team;
  applyChoice(sim, i, r.next[i]);
  const bay = sim.world.arena.bunkers[team].bays[b];
  const s = m.spawn;
  s.x = bay.x; s.z = bay.z; s.yaw = bay.yaw;
  restoreMech(sim, i);   // whole at the bay, same round statistics (as a Defense respawn)
  m.alive = false;
  r.state[i] = REINF.ARRIVING;
  r.shown[i] = 1;
  r.bayOf[i] = b;
  r.bayMech[team][b] = i;
  r.lastBay[team] = b;
  r.rideTicks[i] = r.arrival.rideTicks(sim);
  m.arriving = r.rideTicks[i] * sim.dt;
  sim.brains[i]?.reset(sim);
  sim.events.push(EV.LIFT_START, i, team, b, bay.x, 0, bay.z);
  if (r.rideTicks[i] === 0) finishArrival(sim, i);
}

/** Mech i reached the top: in play, protect s of damage protection (MECH_RESPAWN) */
function finishArrival(sim, i) {
  const r = sim.reinforce;
  const m = sim.mechs[i];
  r.state[i] = REINF.ACTIVE;
  r.rideTicks[i] = 0;
  m.arriving = 0;
  m.alive = true;
  m.protect = r.rules.protect;
  sim.events.push(EV.MECH_RESPAWN, i, 0, m.protect, m.x, 0, m.z);
}

/** Queued mechs (FIFO: death tick, then index) take the free bays of their teams */
function startQueued(sim) {
  const r = sim.reinforce;
  const n = sim.mechs.length;
  for (let i = 0; i < n; i++) {
    if (r.state[i] === REINF.DOWN && sim.tick >= r.readyTick[i]) r.state[i] = REINF.QUEUED;
  }
  const stamp = ++r.pass;
  for (;;) {
    let best = NONE;
    for (let i = 0; i < n; i++) {
      if (r.state[i] !== REINF.QUEUED || r.tried[i] === stamp) continue;
      if (best < 0 || r.orderTick[i] < r.orderTick[best]) best = i;
    }
    if (best < 0) return;
    r.tried[best] = stamp;
    const b = r.arrival.place(sim, best);
    if (b >= 0) startArrival(sim, best, b);
  }
}

/** Bay of mech i is free again (it left the platform or was destroyed): taken for liftCooldown more */
function releaseBay(sim, i) {
  const r = sim.reinforce;
  const b = r.bayOf[i];
  if (b < 0) return;
  const team = sim.mechs[i].team;
  if (r.bayMech[team][b] === i) {
    r.bayMech[team][b] = NONE;
    r.bayFree[team][b] = sim.tick + r.cooldownTicks;
  }
  r.bayOf[i] = NONE;
}

/** A mech destroyed this tick: one reinforcement less (if any), back after respawnDelay - else out */
function registerDeath(sim, i) {
  const r = sim.reinforce;
  const m = sim.mechs[i];
  const t = m.team;
  m.stats.deaths++;
  releaseBay(sim, i);
  if (r.rules.unlimited) {   // [C123] Steelfront: always back after the delay, nothing is counted (no REINFORCEMENT_LOST)
    r.state[i] = REINF.DOWN;
    r.readyTick[i] = sim.tick + r.delayTicks;
    r.orderTick[i] = m.deathTick >= 0 ? m.deathTick : sim.tick;
    if (r.auto[i]) pickBotChoice(sim, i);
  } else if (r.left[t] > 0) {
    r.left[t]--;
    r.state[i] = REINF.DOWN;
    r.readyTick[i] = sim.tick + r.delayTicks;
    r.orderTick[i] = m.deathTick >= 0 ? m.deathTick : sim.tick;
    if (r.auto[i]) pickBotChoice(sim, i);
    sim.events.push(EV.REINFORCEMENT_LOST, t, r.left[t], i);
  } else {
    r.state[i] = REINF.OUT;
  }
}

/**
 * One tick (end of ArenaSim.step, after projectiles): loadout choices from the commands, spawn protection, deaths,
 * bays left, rides, the queue, the round end. Nothing changes after the round was decided (rides freeze).
 */
export function stepReinforce(sim, dt, playerCmd = null) {
  const r = sim.reinforce;
  const mechs = sim.mechs;
  const n = mechs.length;
  for (let i = 0; i < n; i++) {
    const m = mechs[i];
    // the loadout for the next arrival (players: any time, applied only at the next ride); [C69] a bot's brain sends
    // its counter pick the same way (-1 / none = keep the random pick of pickBotChoice; no extra rng use here)
    const c = sim.commandFor(i, playerCmd).loadoutChoice;
    if (Number.isInteger(c) && c >= 0 && c < r.defs[i].length) r.next[i] = c;
    // spawn protection: runs out, or ends with the mech's first shot / beam
    if (m.protect > 0) {
      let fired = false;
      for (let k = 0; k < m.arms.length; k++) {
        const a = m.arms[k];
        if (a.firedTick === sim.tick || a.beamOn) { fired = true; break; }
      }
      m.protect = fired ? 0 : (m.protect > dt ? m.protect - dt : 0);
    }
  }
  if (sim.winnerTeam >= 0) return;
  for (let i = 0; i < n; i++) if (r.state[i] === REINF.ACTIVE && !mechs[i].alive) registerDeath(sim, i);
  // a mech that walked off its platform frees the bay (taken liftCooldown more)
  for (let i = 0; i < n; i++) {
    const b = r.bayOf[i];
    if (b < 0 || r.state[i] !== REINF.ACTIVE) continue;
    const m = mechs[i];
    const bunker = sim.world.arena.bunkers[m.team];
    const bay = bunker.bays[b];
    const dx = m.x - bay.x, dz = m.z - bay.z;
    if (dx * dx + dz * dz >= bunker.radius * bunker.radius) releaseBay(sim, i);
  }
  for (let i = 0; i < n; i++) {
    if (r.state[i] !== REINF.ARRIVING) continue;
    if (--r.rideTicks[i] <= 0) finishArrival(sim, i);
    else mechs[i].arriving = r.rideTicks[i] * dt;
  }
  startQueued(sim);
  checkTeams(sim);
}

/** Teams out (no reinforcements, every mech out): TEAM_OUT once each; one team left (or none) decides the round */
function checkTeams(sim) {
  const r = sim.reinforce;
  if (r.rules.unlimited) return;   // [C123] Steelfront: no team drops out (the main building decides: steelfront.js)
  const mechs = sim.mechs;
  let inPlay = 0, lastIn = NONE;
  for (let t = 0; t < r.teams; t++) {
    if (!r.out[t]) {
      let out = r.left[t] === 0;
      for (let i = 0; i < mechs.length && out; i++) if (mechs[i].team === t && r.state[i] !== REINF.OUT) out = false;
      if (out) {
        r.out[t] = 1;
        sim.events.push(EV.TEAM_OUT, t);
      }
    }
    if (!r.out[t]) { inPlay++; lastIn = t; }
  }
  if (inPlay > 1) return;
  if (inPlay === 1) { sim.decide(lastIn); return; }
  // nobody left (the last mechs of the last teams fell on the same tick): the team of the mech destroyed last
  let last = NONE;
  for (let i = 0; i < mechs.length; i++) if (last < 0 || mechs[i].deathTick > mechs[last].deathTick) last = i;
  sim.decide(last >= 0 ? mechs[last].team : 0);
}

/**
 * The time limit ran out: among the teams still in play the one with more reinforcements, then more mechs in play
 * (standing or riding up), then more HP of its standing mechs, then more damage dealt, then the lower team id.
 */
export function tdmTimeWinner(sim) {
  const r = sim.reinforce;
  const mechs = sim.mechs;
  let best = NONE, bAlive = 0, bHp = 0, bDmg = 0;
  for (let t = 0; t < r.teams; t++) {
    if (r.out[t]) continue;
    let alive = 0, hp = 0, dmg = 0;
    for (let i = 0; i < mechs.length; i++) {
      const m = mechs[i];
      if (m.team !== t) continue;
      dmg += m.stats.damageDealt;
      if (m.alive) { alive++; hp += m.hp; } else if (r.state[i] === REINF.ARRIVING) { alive++; hp += m.hp; }
    }
    const better = best < 0 || r.left[t] > r.left[best]
      || (r.left[t] === r.left[best] && (alive > bAlive
        || (alive === bAlive && (hp > bHp || (hp === bHp && dmg > bDmg)))));
    if (better) { best = t; bAlive = alive; bHp = hp; bDmg = dmg; }
  }
  return best >= 0 ? best : 0;
}

// ---- reads for the HUD / respawn screen / tests (no state change, no allocation)

/** Reinforcements left of team t (-1 = not a reinforcement match) */
export const reinforcementsLeft = (sim, t) => (sim.reinforce && t >= 0 && t < sim.reinforce.teams ? sim.reinforce.left[t] : -1);

/** REINF state of mech i (-1 = not a reinforcement match) */
export const reinforceState = (sim, i) => (sim.reinforce ? sim.reinforce.state[i] : -1);

/** s until mech i may take a bay (DOWN), 0 while it waits for one (QUEUED) or rides, -1 = in play / out / no TDM */
export function reinforceSeconds(sim, i) {
  const r = sim.reinforce;
  if (!r) return -1;
  const s = r.state[i];
  if (s === REINF.DOWN) return Math.max(0, (r.readyTick[i] - sim.tick) * sim.dt);
  return s === REINF.QUEUED ? 0 : -1;
}

/** Loadout choices of mech i (count) and the current / next pick */
export const loadoutChoiceCount = (sim, i) => (sim.reinforce ? sim.reinforce.defs[i].length : 1);
export const loadoutChoiceNext = (sim, i) => (sim.reinforce ? sim.reinforce.next[i] : 0);
export const loadoutChoiceNow = (sim, i) => (sim.reinforce ? sim.reinforce.choice[i] : 0);

/**
 * Is mech i on the field (view: draw it)? false = in a team deathmatch before its first ride of the round (it waits
 * below ground); a wreck or a riding mech counts as shown. Always true outside the team deathmatch, except [C92] a
 * campaign unit not spawned yet (mech.offstage, src/sim/campaign.js).
 */
export const mechShown = (sim, i) => (!sim.reinforce || sim.reinforce.shown[i] === 1) && sim.mechs[i]?.offstage !== true;   // [C92] campaign units not spawned yet

/**
 * Network mirror (NetMirror): puts mech i into the loadout the host reports (its prepared definition and arms). The
 * mirror runs the same match, so the choices are the host's.
 */
export function mirrorLoadoutChoice(sim, i, k) {
  if (sim.reinforce && sim.reinforce.choice[i] !== k) applyChoice(sim, i, k);
}

/**
 * Network mirror: writes the host's reinforcement state of a decoded snapshot section (protocol.js readTdm) into the
 * mirror (never stepped): reinforcements, out teams, per mech state, ride, bay, loadout, protection, deaths.
 */
export function mirrorReinforce(sim, d) {
  const r = sim.reinforce;
  if (!r || !d.present) return;
  const teams = Math.min(r.teams, d.teams);
  for (let t = 0; t < teams; t++) { r.left[t] = d.left[t]; r.out[t] = (d.outMask >> t) & 1; }
  const n = Math.min(sim.mechs.length, d.mechCount);
  for (let i = 0; i < n; i++) {
    const m = sim.mechs[i];
    const s = d.state[i];
    r.state[i] = s;
    r.shown[i] = d.shown[i];
    r.bayOf[i] = d.bay[i];
    r.rideTicks[i] = s === REINF.ARRIVING ? d.timer[i] : 0;
    r.readyTick[i] = s === REINF.DOWN ? sim.tick + d.timer[i] : sim.tick;
    m.arriving = r.rideTicks[i] * sim.dt;
    m.protect = d.protect[i];
    m.stats.deaths = d.deaths[i];
    mirrorLoadoutChoice(sim, i, d.choice[i]);
  }
  // bays (BunkerView: platforms, rings) from the mechs' bays: a bay its mech left cools down from now (the host started its
  // cooldown at most a snapshot earlier - close enough for the look; no protocol field)
  for (let t = 0; t < r.teams; t++) {
    const bm = r.bayMech[t];
    for (let b = 0; b < bm.length; b++) {
      const mi = bm[b];
      if (mi >= 0 && (r.bayOf[mi] !== b || sim.mechs[mi].team !== t)) { bm[b] = NONE; r.bayFree[t][b] = sim.tick + r.cooldownTicks; }
    }
  }
  for (let i = 0; i < n; i++) {
    const b = r.bayOf[i];
    const bm = r.bayMech[sim.mechs[i].team];
    if (b >= 0 && bm && b < bm.length) bm[b] = i;
  }
}

/** Adds the state to a state hash (ArenaSim.stateHash's add) */
export function hashReinforce(sim, add) {
  const r = sim.reinforce;
  for (let t = 0; t < r.teams; t++) {
    add(r.left[t]); add(r.out[t]); add(r.lastBay[t]);
    const bm = r.bayMech[t], bf = r.bayFree[t];
    for (let b = 0; b < bm.length; b++) { add(bm[b]); add(bf[b]); }
  }
  for (let i = 0; i < r.state.length; i++) {
    add(r.state[i]); add(r.readyTick[i]); add(r.orderTick[i]); add(r.rideTicks[i]); add(r.bayOf[i]);
    add(r.choice[i]); add(r.next[i]); add(r.shown[i]);
  }
}
