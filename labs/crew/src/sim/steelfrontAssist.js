// STEEL MEN: Crew - Steelfront assists (block C148): who damaged a body lately, for the assist money of steelfront.js awardKill.
// User 2026-12-17: 'abych dostával peníze za asistence z větší dálky, protože když střílím sniperkou, tak mi to nepíše, že
// bych něco dostával' - a mech that damaged an enemy mech / a wave tank / a jungle camp monster within money.assistSeconds
// before its death, and is not its killer, is paid the assist money at ANY distance (nearby = within nearbyRadius without
// damage stays; one mech gets one of the two per kill, the higher).
//
// Leaf module (no imports): damage.js (mechs, every hit incl. one a shield took - C147), monsters.js (camp monsters) and
// vehicles.js damageVehicle (wave tanks, [C148 r2] also in the killing tick) note hits; steelfront.js
// awardKill reads them and clears the body's record.
//
//   noteMechHit(sim, victim, attacker)        damage.js damageMech (Steelfront, attacker >= 0 of another team)
//   noteVehicleHit(sim, poolIndex, attacker)  vehicles.js damageVehicle (a wave tank, v.index = pool index)
//   noteMonsterHit(sim, slot, attacker)       monsters.js damageMonster (a jungle camp monster, m.camp >= 0)
//   assistBodyOf(sim, kind, index)            body id of a mech / vehicle / monster (BODY kinds)
//   markAssisters(sim, body, windowTicks, killer, team) -> count; A.mark[i] = 1 for every such mech of `team`
//   clearBody(sim, body), resetAssist(sim), hashAssist(sim, add)
//
// Store (sim.steelfront.assist, allocated on the first note / reset when the pools are known; sizes never change in a
// match): per body ASSIST_SLOTS entries { who (mech index, -1 empty), tick (sim.tick of its last hit) }, a new attacker
// takes an empty entry or the oldest one. Body ids: mechs 0..n-1, then the vehicle pool, then the monster pool.
// Deterministic (ticks only), no allocation per tick.

/** Attackers remembered per body (the newest win; a body is rarely hit by more mechs within assistSeconds) */
export const ASSIST_SLOTS = 4;

/** Body kinds of assistBodyOf */
export const BODY = Object.freeze({ MECH: 0, VEHICLE: 1, MONSTER: 2 });

const NONE = -1;

/** The store of sim (created / resized when the pools are known); null outside Steelfront */
function storeOf(sim) {
  const S = sim.steelfront;
  if (!S) return null;
  const nMech = sim.mechs.length;
  const nVeh = sim.vehicles?.list?.length ?? 0;
  const nMon = sim.monsters?.list?.length ?? 0;
  let A = S.assist;
  if (A && A.nMech === nMech && A.nVeh === nVeh && A.nMon === nMon) return A;
  const total = nMech + nVeh + nMon;
  A = {
    nMech, nVeh, nMon,
    who: new Int16Array(total * ASSIST_SLOTS).fill(NONE),
    tick: new Int32Array(total * ASSIST_SLOTS),
    mark: new Uint8Array(nMech),   // scratch of markAssisters (cleared by its reader, awardKill)
  };
  S.assist = A;
  return A;
}

/** Body id of a mech / vehicle pool index / monster pool slot (-1 = outside the store) */
export function assistBodyOf(sim, kind, index) {
  const A = storeOf(sim);
  if (!A || !(index >= 0)) return NONE;
  if (kind === BODY.MECH) return index < A.nMech ? index : NONE;
  if (kind === BODY.VEHICLE) return index < A.nVeh ? A.nMech + index : NONE;
  return index < A.nMon ? A.nMech + A.nVeh + index : NONE;
}

function note(sim, body, attacker) {
  const A = sim.steelfront.assist;
  if (body < 0 || !(attacker >= 0) || attacker >= A.nMech) return;
  const base = body * ASSIST_SLOTS;
  // the attacker's own entry, else an empty one, else the oldest
  let same = NONE, empty = NONE, old = base;
  for (let k = 0; k < ASSIST_SLOTS; k++) {
    const j = base + k;
    const w = A.who[j];
    if (w === attacker) { same = j; break; }
    if (w === NONE) { if (empty < 0) empty = j; continue; }
    if (A.who[old] === NONE || A.tick[j] < A.tick[old]) old = j;
  }
  const pick = same >= 0 ? same : empty >= 0 ? empty : old;
  A.who[pick] = attacker;
  A.tick[pick] = sim.tick;
}

/** A hit of mech `attacker` on mech `victim` (any damage, a shield's too) */
export function noteMechHit(sim, victim, attacker) {
  if (!sim.steelfront) return;
  note(sim, assistBodyOf(sim, BODY.MECH, victim), attacker);
}

/** A hit of mech `attacker` on the vehicle of pool index `index` (a wave tank) */
export function noteVehicleHit(sim, index, attacker) {
  if (!sim.steelfront) return;
  note(sim, assistBodyOf(sim, BODY.VEHICLE, index), attacker);
}

/** A hit of mech `attacker` on the monster in pool slot `slot` (a jungle camp monster / boss) */
export function noteMonsterHit(sim, slot, attacker) {
  if (!sim.steelfront) return;
  note(sim, assistBodyOf(sim, BODY.MONSTER, slot), attacker);
}

/**
 * Marks (A.mark[i] = 1) every mech of team `team`, not the killer, that hit `body` within windowTicks before now. Returns
 * how many; the caller (awardKill) pays and clears the marks.
 */
export function markAssisters(sim, body, windowTicks, killer, team) {
  const A = storeOf(sim);
  if (!A || body < 0 || team < 0) return 0;
  const base = body * ASSIST_SLOTS;
  let n = 0;
  for (let k = 0; k < ASSIST_SLOTS; k++) {
    const w = A.who[base + k];
    if (w === NONE || w === killer || sim.tick - A.tick[base + k] > windowTicks) continue;
    if (sim.mechs[w].team !== team || A.mark[w] === 1) continue;
    A.mark[w] = 1;
    n++;
  }
  return n;
}

/** The body died / came back: its attackers are forgotten */
export function clearBody(sim, body) {
  const A = sim.steelfront?.assist;
  if (!A || body < 0) return;
  A.who.fill(NONE, body * ASSIST_SLOTS, (body + 1) * ASSIST_SLOTS);
}

/**
 * Round start: nobody hit anybody. [C148 r2] Creates the store here (ArenaSim.reset runs after every pool exists), so a
 * tick never allocates it (storeOf in a tick only reads, unless a pool size changed).
 */
export function resetAssist(sim) {
  const A = storeOf(sim);
  if (!A) return;
  A.who.fill(NONE);
  A.tick.fill(0);
  A.mark.fill(0);
}

/** State hash part (hashSteelfront): the remembered attackers and their ticks */
export function hashAssist(sim, add) {
  const A = sim.steelfront?.assist;
  if (!A) return;
  for (let j = 0; j < A.who.length; j++) if (A.who[j] !== NONE) { add(j); add(A.who[j]); add(A.tick[j]); }
}
